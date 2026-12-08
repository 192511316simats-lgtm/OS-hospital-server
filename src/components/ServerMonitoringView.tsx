import { useState } from 'react';
import { formatTimestamp } from '../lib/formatters';
import { formatNetworkRate } from '../lib/monitoringLogic';
import type { ServerRecord, ServerTypeCoverage } from '../lib/types';
import { StatusBadge } from './StatusBadge';

interface ServerMonitoringViewProps {
  coverage: ServerTypeCoverage[];
  liveServers: ServerRecord[];
  importedServers: ServerRecord[];
  demoServers: ServerRecord[];
  onRefresh: () => Promise<void>;
}

export function ServerMonitoringView({
  coverage,
  liveServers,
  importedServers,
  demoServers,
  onRefresh,
}: ServerMonitoringViewProps) {
  const [busyServer, setBusyServer] = useState<string | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function handleSimulateLoad(
    serverName: string,
    mode: 'Normal' | 'Warning' | 'Critical',
  ) {
    setBusyServer(serverName);
    setFeedback(null);
    try {
      const res = await fetch('/api/servers/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverName, mode }),
      });
      const json = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        setFeedback(json.error ?? 'Failed to update simulated server profile.');
      } else {
        setFeedback(json.message ?? `Updated ${serverName} to ${mode}.`);
        await onRefresh();
      }
    } catch {
      setFeedback('Network error updating simulated server profile.');
    } finally {
      setBusyServer(null);
    }
  }

  async function handleDemoControl(endpoint: '/api/demo/init' | '/api/demo/reset') {
    setDemoBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(endpoint, { method: 'POST' });
      const json = (await res.json()) as { message?: string };
      if (json.message) setFeedback(json.message);
      await onRefresh();
    } finally {
      setDemoBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="bg-slate-50 border border-slate-200 rounded-md p-4">
        <h2 className="text-sm font-semibold text-slate-900">
          Multi-Source Hospital Server Monitoring
        </h2>
        <p className="text-xs text-slate-600 mt-1 leading-relaxed">
          Monitoring records are strictly separated by data collection source: <span className="font-semibold">Live Agent</span> (authenticated Python psutil agents), <span className="font-semibold">CSV Import</span> (manually uploaded datasets), and <span className="font-semibold">Demo Simulation</span> (optional controlled demonstration profiles).
        </p>
      </div>

      {/* Coverage Strip */}
      <section className="bg-white border border-slate-200 rounded-md p-4">
        <h3 className="text-sm font-semibold text-slate-900 mb-3">
          Hospital Server Type Registration & Connection Status
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {coverage.map((c) => (
            <div key={c.serverType} className="border border-slate-200 rounded p-3 space-y-1.5">
              <p className="text-xs font-semibold text-slate-800">{c.serverType}</p>
              <StatusBadge label={c.status} />
              <p className="text-[11px] text-slate-500 font-mono">
                {c.connectedCount}/{c.registeredCount} connected
              </p>
            </div>
          ))}
        </div>
      </section>

      {feedback && (
        <div className="bg-blue-50 border border-blue-200 rounded-md px-4 py-2.5 text-xs text-blue-900">
          {feedback}
        </div>
      )}

      {/* 1. Actual Connected Servers */}
      <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              1. Actual Registered & Connected Servers ({liveServers.length})
            </h3>
            <p className="text-xs text-slate-500">
              Real OS telemetry pushed by authenticated Python agents
            </p>
          </div>
          <StatusBadge label="Live Agent" />
        </div>

        {liveServers.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No live servers registered or connected. Register a server in Server Registration to stream live metrics.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Server Name</th>
                  <th className="px-4 py-2.5">Connection</th>
                  <th className="px-4 py-2.5 text-right">CPU</th>
                  <th className="px-4 py-2.5 text-right">Memory</th>
                  <th className="px-4 py-2.5 text-right">Disk</th>
                  <th className="px-4 py-2.5 text-right">Network</th>
                  <th className="px-4 py-2.5">Health</th>
                  <th className="px-4 py-2.5">Last Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {liveServers.map((server) => (
                  <tr key={server.serverId} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{server.name}</div>
                      <div className="text-slate-500 font-mono">
                        {server.serverId} · {server.role}
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <StatusBadge label={server.connectionStatus} />
                    </td>
                    <td className="px-4 py-3 text-right font-mono">
                      {server.connectionStatus === 'Connected' ? `${server.cpuPercent.toFixed(1)}%` : '—'}
                    </td>
                    <td className="px-4 py-3 text-right font-mono">
                      {server.connectionStatus === 'Connected' ? `${server.memoryPercent.toFixed(1)}%` : '—'}
                    </td>
                    <td className="px-4 py-3 text-right font-mono">
                      {server.connectionStatus === 'Connected' ? `${server.diskPercent.toFixed(2)}%` : '—'}
                    </td>
                    <td className="px-4 py-3 text-right font-mono whitespace-nowrap">
                      {server.connectionStatus === 'Connected' ? (
                        <>
                          <div>↓ {formatNetworkRate(server.netDownloadKbps)}</div>
                          <div className="text-slate-500">↑ {formatNetworkRate(server.netUploadKbps)}</div>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <StatusBadge label={server.status} />
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-500 whitespace-nowrap">
                      {formatTimestamp(server.lastUpdated)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 2. Imported CSV Monitoring Records */}
      <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              2. Imported Monitoring Snapshots ({importedServers.length})
            </h3>
            <p className="text-xs text-slate-500">
              Latest imported reading per server from manually uploaded CSV batches
            </p>
          </div>
          <StatusBadge label="CSV Import" />
        </div>

        {importedServers.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No CSV monitoring data imported yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Server Name</th>
                  <th className="px-4 py-2.5 text-right">CPU</th>
                  <th className="px-4 py-2.5 text-right">Memory</th>
                  <th className="px-4 py-2.5 text-right">Disk</th>
                  <th className="px-4 py-2.5 text-right">Network</th>
                  <th className="px-4 py-2.5">Service</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {importedServers.map((server) => (
                  <tr key={server.serverId} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{server.name}</div>
                      <div className="text-slate-500 font-mono">
                        {server.serverId} · {server.serverType}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono">{server.cpuPercent.toFixed(1)}%</td>
                    <td className="px-4 py-3 text-right font-mono">{server.memoryPercent.toFixed(1)}%</td>
                    <td className="px-4 py-3 text-right font-mono">{server.diskPercent.toFixed(2)}%</td>
                    <td className="px-4 py-3 text-right font-mono whitespace-nowrap">
                      <div>↓ {formatNetworkRate(server.netDownloadKbps)}</div>
                      <div className="text-slate-500">↑ {formatNetworkRate(server.netUploadKbps)}</div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <StatusBadge label={server.linkedServiceStatus} />
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <StatusBadge label={server.status} />
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-500 whitespace-nowrap">
                      {formatTimestamp(server.lastUpdated)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 3. Controlled Simulated Demo Servers */}
      <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                3. Simulated Demo Servers ({demoServers.length})
              </h3>
              <span className="px-1.5 py-0.5 text-[10px] font-semibold border rounded bg-amber-50 text-amber-800 border-amber-200">
                SIMULATED
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Controlled static profiles for demonstration only; never mixed with actual or imported data
            </p>
          </div>
          <div className="flex items-center gap-2">
            {demoServers.length === 0 ? (
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void handleDemoControl('/api/demo/init')}
                className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded"
              >
                Load Controlled Demo Servers
              </button>
            ) : (
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void handleDemoControl('/api/demo/reset')}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
              >
                Reset Demo Records
              </button>
            )}
          </div>
        </div>

        {demoServers.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Demo dataset is currently empty. Click "Load Controlled Demo Servers" when demonstrating simulated scenarios.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Server Name</th>
                  <th className="px-4 py-2.5 text-right">CPU</th>
                  <th className="px-4 py-2.5 text-right">Memory</th>
                  <th className="px-4 py-2.5 text-right">Disk</th>
                  <th className="px-4 py-2.5 text-right">Network</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Simulated Test Load</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {demoServers.map((server) => (
                  <tr key={server.serverId} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900">{server.name}</span>
                        <StatusBadge label="Demo Simulation" />
                      </div>
                      <div className="text-slate-500 mt-0.5">{server.role}</div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono">{server.cpuPercent.toFixed(1)}%</td>
                    <td className="px-4 py-3 text-right font-mono">{server.memoryPercent.toFixed(1)}%</td>
                    <td className="px-4 py-3 text-right font-mono">{server.diskPercent.toFixed(2)}%</td>
                    <td className="px-4 py-3 text-right font-mono whitespace-nowrap">
                      <div>↓ {formatNetworkRate(server.netDownloadKbps)}</div>
                      <div className="text-slate-500">↑ {formatNetworkRate(server.netUploadKbps)}</div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <StatusBadge label={server.status} />
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        {(['Normal', 'Warning', 'Critical'] as const).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            disabled={busyServer === server.name}
                            onClick={() => void handleSimulateLoad(server.name, mode)}
                            className={`px-2 py-1 text-xs rounded border transition-colors whitespace-nowrap ${
                              server.simulatedLoadMode === mode
                                ? 'bg-blue-700 text-white border-blue-700'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            {mode}
                          </button>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
