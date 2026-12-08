import { useCallback, useEffect, useState } from 'react';
import { formatTimestamp } from '../lib/formatters';
import type { ActivityLogRecord } from '../lib/types';
import { StatusBadge } from './StatusBadge';

export function ActivityLogsView() {
  const [logs, setLogs] = useState<ActivityLogRecord[]>([]);
  const [search, setSearch] = useState('');
  const [severity, setSeverity] = useState('All');
  const [eventType, setEventType] = useState('All');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    try {
      const params = new URLSearchParams({ limit: '200' });
      if (search.trim()) params.set('search', search.trim());
      if (severity !== 'All') params.set('severity', severity);
      if (eventType !== 'All') params.set('eventType', eventType);

      const res = await fetch(`/api/logs?${params.toString()}`);
      if (!res.ok) throw new Error('Failed to fetch logs.');
      const json = (await res.json()) as { logs: ActivityLogRecord[] };
      setLogs(json.logs);
      setError(null);
    } catch {
      setError('Unable to load SQLite activity logs.');
    } finally {
      setLoading(false);
    }
  }, [search, severity, eventType]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  function handleClearFilters() {
    setSearch('');
    setSeverity('All');
    setEventType('All');
  }

  function handleExportCsv() {
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    if (severity !== 'All') params.set('severity', severity);
    if (eventType !== 'All') params.set('eventType', eventType);
    const url = `/api/logs/export?${params.toString()}`;
    const link = document.createElement('a');
    link.href = url;
    link.download = `hospital-activity-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-md p-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              System Activity Logs (SQLite)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Deduplicated audit trail across server registrations, CSV imports, threshold/trend/network alerts, and service recoveries
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="logs-search" className="sr-only">
              Search activity logs
            </label>
            <input
              id="logs-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ID, target, description..."
              className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 w-52"
            />

            <label htmlFor="logs-severity" className="sr-only">
              Filter by severity
            </label>
            <select
              id="logs-severity"
              value={severity}
              onChange={(e) => setSeverity(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded text-slate-800 focus:outline-none focus:border-blue-600"
            >
              <option value="All">Severity: All</option>
              <option value="Normal">Normal</option>
              <option value="Warning">Warning</option>
              <option value="Critical">Critical</option>
            </select>

            <label htmlFor="logs-event-type" className="sr-only">
              Filter by event type
            </label>
            <select
              id="logs-event-type"
              value={eventType}
              onChange={(e) => setEventType(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded text-slate-800 focus:outline-none focus:border-blue-600"
            >
              <option value="All">Event Type: All</option>
              <option value="Registration">Registration</option>
              <option value="CSV Import">CSV Import</option>
              <option value="Threshold Alert">Threshold Alert</option>
              <option value="Predictive Alert">Predictive Alert</option>
              <option value="Network Anomaly">Network Anomaly</option>
              <option value="Service Control">Service Control</option>
              <option value="Auto Recovery">Auto Recovery</option>
              <option value="Monitoring">Monitoring</option>
              <option value="System">System</option>
            </select>

            <button
              type="button"
              onClick={handleClearFilters}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded whitespace-nowrap"
            >
              Clear Filters
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              className="px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded whitespace-nowrap"
            >
              Export CSV
            </button>
          </div>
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
            Loading SQLite activity logs...
          </div>
        ) : logs.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-slate-500">
            No activity log records match your current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Log ID</th>
                  <th className="px-4 py-2.5">Timestamp</th>
                  <th className="px-4 py-2.5">Event Type</th>
                  <th className="px-4 py-2.5">Data Source</th>
                  <th className="px-4 py-2.5">Server / Service</th>
                  <th className="px-4 py-2.5">Severity</th>
                  <th className="px-4 py-2.5">Description</th>
                  <th className="px-4 py-2.5">Action Taken</th>
                  <th className="px-4 py-2.5">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {logs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {log.logCode}
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {formatTimestamp(log.timestamp)}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-800 whitespace-nowrap">
                      {log.eventType}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      {log.dataSource === 'System' ? (
                        <span className="text-slate-500">System</span>
                      ) : (
                        <StatusBadge label={log.dataSource} />
                      )}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                      {log.targetName}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <StatusBadge label={log.severity} />
                    </td>
                    <td className="px-4 py-2.5 text-slate-700 min-w-[200px]">{log.description}</td>
                    <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                      {log.actionTaken}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                      {log.result}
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
