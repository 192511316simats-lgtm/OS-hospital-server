import { useCallback, useEffect, useState } from 'react';
import { formatTimestamp } from '../lib/formatters';
import { formatNetworkRate } from '../lib/monitoringLogic';
import type { ReportSummary } from '../lib/types';
import { StatusBadge } from './StatusBadge';

export function ReportsView() {
  const [report, setReport] = useState<ReportSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadReport = useCallback(async () => {
    try {
      const res = await fetch('/api/reports/summary');
      if (!res.ok) throw new Error('Failed to load report.');
      const json = (await res.json()) as ReportSummary;
      setReport(json);
      setError(null);
    } catch {
      setError('Unable to generate system monitoring report.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  function handleExportCsv() {
    const link = document.createElement('a');
    link.href = '/api/logs/export';
    link.download = `hospital-system-report-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-md p-8 text-center text-xs text-slate-500">
        Generating source-separated hospital infrastructure report...
      </div>
    );
  }

  if (error || !report) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-md p-4 text-xs text-red-800">
        {error ?? 'Report unavailable.'}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header Card */}
      <div className="bg-white border border-slate-200 rounded-md p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Hospital Infrastructure Health & Multi-Source Telemetry Report
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
            Generated {formatTimestamp(report.generatedAt)} · Strictly Separated by Data Source
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadReport()}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded whitespace-nowrap"
          >
            Refresh Report
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded whitespace-nowrap"
          >
            Download Audit CSV
          </button>
        </div>
      </div>

      {/* 3-Column Source-Separated Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-md p-4">
          <div className="flex items-center justify-between pb-2 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">
              1. Live Agent & CSV Coverage
            </h3>
          </div>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex justify-between">
              <dt className="text-slate-500">Registered Live Servers</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900">
                {report.summary.registeredServersCount}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Connected / Disconnected Agents</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900">
                {report.summary.connectedLiveAgentsCount} / {report.summary.disconnectedLiveAgentsCount}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">CSV Imported Servers</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900">
                {report.summary.importedServersCount}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">CSV Imported Telemetry Rows</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900">
                {report.summary.importedRecordsCount}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Simulated Demo Servers</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900">
                {report.summary.demoServersCount} ({report.summary.demoEnabled ? 'Loaded' : 'Empty'})
              </dd>
            </div>
          </dl>
        </div>

        <div className="bg-white border border-slate-200 rounded-md p-4">
          <h3 className="text-sm font-semibold text-slate-900 pb-2 border-b border-slate-200">
            2. Alert Distribution (All Sources)
          </h3>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex justify-between">
              <dt className="text-slate-500">Total Alerts Logged</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900">
                {report.alertCounts.total}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Unread Alerts</dt>
              <dd className="font-mono tabular-nums font-medium text-orange-700">
                {report.alertCounts.unread}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Critical / Warning / Normal</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900">
                {report.alertCounts.critical} / {report.alertCounts.warning} / {report.alertCounts.normal}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Live Agent Alerts</dt>
              <dd className="font-mono tabular-nums font-medium text-blue-800">
                {report.alertCounts.bySource.liveAgent}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">CSV Import / Demo Alerts</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900">
                {report.alertCounts.bySource.csvImport} / {report.alertCounts.bySource.demoSimulation}
              </dd>
            </div>
          </dl>
        </div>

        <div className="bg-white border border-slate-200 rounded-md p-4">
          <h3 className="text-sm font-semibold text-slate-900 pb-2 border-b border-slate-200">
            3. Service Recovery Summary
          </h3>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex justify-between">
              <dt className="text-slate-500">Live / Imported Services Tracked</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900">
                {report.serviceStats.actualTotal}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Actual Active / Failed</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900">
                {report.serviceStats.actualActive} / {report.serviceStats.actualFailed}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Demo Simulated Services</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900">
                {report.serviceStats.demoTotal}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Demo Active / Failed</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900">
                {report.serviceStats.demoActive} / {report.serviceStats.demoFailed}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Total Recoveries Logged</dt>
              <dd className="font-mono tabular-nums font-medium text-green-700">
                {report.serviceStats.totalRecoveriesLogged}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      {/* Live Agent Averages */}
      <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            Live Agent Telemetry Averages (Per Server)
          </h3>
          <StatusBadge label="Live Agent" />
        </div>
        {report.liveAveragesByServer.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-slate-500">
            No live agent samples recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Server</th>
                  <th className="px-4 py-2.5 text-right">Samples</th>
                  <th className="px-4 py-2.5 text-right">Avg CPU</th>
                  <th className="px-4 py-2.5 text-right">Avg Memory</th>
                  <th className="px-4 py-2.5 text-right">Avg Disk</th>
                  <th className="px-4 py-2.5 text-right">Avg Network</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {report.liveAveragesByServer.map((row) => (
                  <tr key={row.serverId} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5">
                      <span className="font-medium text-slate-900">{row.serverName}</span>{' '}
                      <span className="font-mono text-slate-500">({row.serverId})</span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono">{row.sampleCount}</td>
                    <td className="px-4 py-2.5 text-right font-mono">{row.avgCpu.toFixed(1)}%</td>
                    <td className="px-4 py-2.5 text-right font-mono">{row.avgMemory.toFixed(1)}%</td>
                    <td className="px-4 py-2.5 text-right font-mono">{row.avgDisk.toFixed(2)}%</td>
                    <td className="px-4 py-2.5 text-right font-mono whitespace-nowrap">
                      ↓ {formatNetworkRate(row.avgNetDown)} · ↑ {formatNetworkRate(row.avgNetUp)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Imported CSV Averages */}
      <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            CSV Imported Dataset Averages (Per Server)
          </h3>
          <StatusBadge label="CSV Import" />
        </div>
        {report.importedAveragesByServer.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-slate-500">
            No CSV monitoring datasets imported yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Server</th>
                  <th className="px-4 py-2.5 text-right">Rows</th>
                  <th className="px-4 py-2.5 text-right">Avg CPU</th>
                  <th className="px-4 py-2.5 text-right">Avg Memory</th>
                  <th className="px-4 py-2.5 text-right">Avg Disk</th>
                  <th className="px-4 py-2.5 text-right">Avg Network</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {report.importedAveragesByServer.map((row) => (
                  <tr key={row.serverId} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5">
                      <span className="font-medium text-slate-900">{row.serverName}</span>{' '}
                      <span className="font-mono text-slate-500">({row.serverId})</span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono">{row.sampleCount}</td>
                    <td className="px-4 py-2.5 text-right font-mono">{row.avgCpu.toFixed(1)}%</td>
                    <td className="px-4 py-2.5 text-right font-mono">{row.avgMemory.toFixed(1)}%</td>
                    <td className="px-4 py-2.5 text-right font-mono">{row.avgDisk.toFixed(2)}%</td>
                    <td className="px-4 py-2.5 text-right font-mono whitespace-nowrap">
                      ↓ {formatNetworkRate(row.avgNetDown)} · ↑ {formatNetworkRate(row.avgNetUp)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Recent Activity Summary Table */}
      <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">
            Recent Incident & Control Audit Summary
          </h3>
        </div>
        {report.recentLogs.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-slate-500">
            No activity records logged yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Log ID</th>
                  <th className="px-4 py-2.5">Timestamp</th>
                  <th className="px-4 py-2.5">Event Type</th>
                  <th className="px-4 py-2.5">Source</th>
                  <th className="px-4 py-2.5">Target</th>
                  <th className="px-4 py-2.5">Severity</th>
                  <th className="px-4 py-2.5">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {report.recentLogs.slice(0, 10).map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {log.logCode}
                    </td>
                    <td className="px-4 py-2 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {formatTimestamp(log.timestamp)}
                    </td>
                    <td className="px-4 py-2 text-slate-800 whitespace-nowrap">
                      {log.eventType}
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap">
                      {log.dataSource === 'System' ? (
                        <span className="text-slate-500">System</span>
                      ) : (
                        <StatusBadge label={log.dataSource} />
                      )}
                    </td>
                    <td className="px-4 py-2 font-medium text-slate-900 whitespace-nowrap">
                      {log.targetName}
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap">
                      <StatusBadge label={log.severity} />
                    </td>
                    <td className="px-4 py-2 text-slate-700 whitespace-nowrap">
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
