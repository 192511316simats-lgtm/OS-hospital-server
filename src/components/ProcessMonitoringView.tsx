import { useCallback, useEffect, useState } from 'react';
import type { ConnectionStatus, ProcessRecord, RegisteredServerRecord } from '../lib/types';
import { StatusBadge } from './StatusBadge';

interface ProcessMonitoringViewProps {
  registeredServers: RegisteredServerRecord[];
}

export function ProcessMonitoringView({ registeredServers }: ProcessMonitoringViewProps) {
  const [selectedServerId, setSelectedServerId] = useState<string>(() => {
    const connected = registeredServers.find((s) => s.connectionStatus === 'Connected');
    return connected?.serverId ?? registeredServers[0]?.serverId ?? '__local_monitor__';
  });
  const [processes, setProcesses] = useState<ProcessRecord[]>([]);
  const [sourceLabel, setSourceLabel] = useState<string>('Monitor Host Diagnostics');
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('Connected');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'cpu' | 'memory' | 'pid'>('cpu');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Keep selection valid if a server is deleted or first server gets registered
  useEffect(() => {
    if (
      selectedServerId !== '__local_monitor__' &&
      !registeredServers.some((s) => s.serverId === selectedServerId)
    ) {
      setSelectedServerId(registeredServers[0]?.serverId ?? '__local_monitor__');
    }
  }, [registeredServers, selectedServerId]);

  const loadProcesses = useCallback(async (serverId: string, query: string) => {
    try {
      const params = new URLSearchParams({ limit: '80', serverId });
      if (query.trim()) params.set('search', query.trim());
      const res = await fetch(`/api/processes?${params.toString()}`);
      if (!res.ok) throw new Error('Failed to fetch process list.');
      const json = (await res.json()) as {
        source: string;
        connectionStatus: ConnectionStatus;
        processes: ProcessRecord[];
      };
      setProcesses(json.processes);
      setSourceLabel(json.source);
      setConnectionStatus(json.connectionStatus);
      setError(null);
    } catch {
      setError('Unable to retrieve process telemetry for the selected server.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void loadProcesses(selectedServerId, search);
    const interval = setInterval(() => {
      void loadProcesses(selectedServerId, search);
    }, 3000);
    return () => clearInterval(interval);
  }, [loadProcesses, selectedServerId, search]);

  const sorted = [...processes].sort((a, b) => {
    if (sortBy === 'memory') return b.memoryPercent - a.memoryPercent || a.pid - b.pid;
    if (sortBy === 'pid') return a.pid - b.pid;
    return b.cpuPercent - a.cpuPercent || a.pid - b.pid;
  });

  const isLocalMonitor = selectedServerId === '__local_monitor__';

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-md p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              Server Process Table
            </h2>
            <StatusBadge label={isLocalMonitor ? 'Live Agent' : connectionStatus} />
            <span className="text-xs text-slate-500">({sourceLabel})</span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            {isLocalMonitor
              ? 'Showing diagnostics for the local monitoring container only. Register a hospital server agent to inspect remote hospital server processes.'
              : 'Unique PIDs reported directly by the authenticated Python psutil agent on the selected server.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="process-server-select" className="sr-only">
            Select Server for Process Inspection
          </label>
          <select
            id="process-server-select"
            value={selectedServerId}
            onChange={(e) => setSelectedServerId(e.target.value)}
            className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded text-slate-900 focus:outline-none focus:border-blue-600"
          >
            {registeredServers.map((srv) => (
              <option key={srv.serverId} value={srv.serverId}>
                {srv.serverName} ({srv.serverId}) — {srv.connectionStatus}
              </option>
            ))}
            <option value="__local_monitor__">
              Local Monitor Container (Host Diagnostics)
            </option>
          </select>

          <label htmlFor="process-search" className="sr-only">
            Search processes by name or PID
          </label>
          <input
            id="process-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter PID or process name..."
            className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 w-48"
          />

          <label htmlFor="process-sort" className="sr-only">
            Sort processes
          </label>
          <select
            id="process-sort"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'cpu' | 'memory' | 'pid')}
            className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded text-slate-800 focus:outline-none focus:border-blue-600"
          >
            <option value="cpu">Sort: CPU %</option>
            <option value="memory">Sort: Memory %</option>
            <option value="pid">Sort: PID</option>
          </select>

          <button
            type="button"
            onClick={() => void loadProcesses(selectedServerId, search)}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded whitespace-nowrap"
          >
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-md px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
        {loading ? (
          <div className="px-4 py-10 text-center text-xs text-slate-500">
            Reading process telemetry...
          </div>
        ) : sorted.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-slate-500">
            {!isLocalMonitor && connectionStatus === 'Disconnected'
              ? 'This registered server agent is currently Disconnected and has not sent process data.'
              : 'No running processes match your filter.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">PID</th>
                  <th className="px-4 py-2.5">Process Name</th>
                  <th className="px-4 py-2.5 text-right">CPU (%)</th>
                  <th className="px-4 py-2.5 text-right">Memory (%)</th>
                  <th className="px-4 py-2.5">State</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {sorted.map((proc) => (
                  <tr key={proc.pid} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {proc.pid}
                    </td>
                    <td className="px-4 py-2 font-medium text-slate-900 whitespace-nowrap">
                      {proc.name}
                    </td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                      {proc.cpuPercent.toFixed(1)}%
                    </td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                      {proc.memoryPercent.toFixed(1)}%
                    </td>
                    <td className="px-4 py-2 font-mono text-slate-600 whitespace-nowrap">
                      {proc.state}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
