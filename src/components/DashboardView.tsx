import { useState } from 'react';
import { formatTimestamp } from '../lib/formatters';
import { evaluateResourceSeverity, formatNetworkRate } from '../lib/monitoringLogic';
import type { DashboardPayload } from '../lib/types';
import { ChartsPanel } from './ChartsPanel';
import type { NavSection } from './Sidebar';
import { StatusBadge } from './StatusBadge';

interface DashboardViewProps {
  data: DashboardPayload;
  onNavigate: (section: NavSection) => void;
  onRefresh: () => Promise<void>;
}

export function DashboardView({ data, onNavigate, onRefresh }: DashboardViewProps) {
  const {
    summary,
    liveServers,
    liveHistoryByServer,
    importedServers,
    importedHistoryByServer,
    demoServers,
    recentAlerts,
    alertCounts,
    trendInsights,
    services,
    failedServicesCount,
  } = data;

  const [selectedChartKey, setSelectedChartKey] = useState<string>('');
  const [demoBusy, setDemoBusy] = useState(false);

  const failedServices = services.filter(
    (s) => s.status === 'Failed' || s.status === 'Inactive',
  );

  // Determine active chart target from Live Agent servers first, then Imported servers
  const chartCandidates = [
    ...liveServers
      .filter((s) => (liveHistoryByServer[s.serverId]?.length ?? 0) > 0)
      .map((s) => ({
        key: `live:${s.serverId}`,
        serverId: s.serverId,
        serverName: s.name,
        dataSource: 'Live Agent' as const,
        history: liveHistoryByServer[s.serverId] ?? [],
        diskPercent: s.diskPercent,
        server: s,
      })),
    ...importedServers.map((s) => ({
      key: `csv:${s.serverId}`,
      serverId: s.serverId,
      serverName: s.name,
      dataSource: 'CSV Import' as const,
      history: importedHistoryByServer[s.serverId] ?? [],
      diskPercent: s.diskPercent,
      server: s,
    })),
  ];

  const activeChartTarget =
    chartCandidates.find((c) => c.key === selectedChartKey) ?? chartCandidates[0] ?? null;

  const connectedLiveServers = liveServers.filter((s) => s.connectionStatus === 'Connected');
  const featuredLiveServer = connectedLiveServers[0] ?? liveServers[0] ?? null;

  async function handleDemoAction(endpoint: '/api/demo/init' | '/api/demo/reset') {
    setDemoBusy(true);
    try {
      await fetch(endpoint, { method: 'POST' });
      await onRefresh();
    } finally {
      setDemoBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {failedServicesCount > 0 && (
        <div
          role="alert"
          className="bg-red-50 border border-red-200 rounded-md p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div>
            <p className="text-sm font-semibold text-red-900">
              Service Attention Required ({failedServicesCount} service
              {failedServicesCount > 1 ? 's' : ''} inactive or failed)
            </p>
            <p className="text-xs text-red-700 mt-0.5">
              Affected: {failedServices.map((s) => `${s.name} [${s.dataSource}]`).join(', ')}.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('services')}
            className="px-3 py-1.5 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded whitespace-nowrap shrink-0"
          >
            Open Service Management
          </button>
        </div>
      )}

      {/* Strictly Separated Source Summary Strip */}
      <section aria-label="Separated Monitoring Sources Summary">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          <div className="bg-white border border-slate-200 rounded-md p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-500">Actual Connected Servers</p>
              <StatusBadge label="Live Agent" />
            </div>
            <p
              data-testid="connected-live-count"
              className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1"
            >
              {summary.connectedLiveAgentsCount}
              <span className="text-sm font-normal text-slate-500">
                {' '}
                / {summary.registeredServersCount} registered
              </span>
            </p>
            <p className="text-xs text-slate-500 mt-1">
              {summary.connectedLiveAgentsCount === 0
                ? 'No live agent currently connected'
                : `${summary.liveHealthyCount} Active · ${summary.liveWarningCount} Warn · ${summary.liveCriticalCount} Crit`}
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-md p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-500">Imported Monitoring Records</p>
              <StatusBadge label="CSV Import" />
            </div>
            <p
              data-testid="imported-servers-count"
              className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1"
            >
              {summary.importedServersCount}
              <span className="text-sm font-normal text-slate-500">
                {' '}
                servers ({summary.importedRecordsCount} rows)
              </span>
            </p>
            <p className="text-xs text-slate-500 mt-1">
              {summary.importedLatestTimestamp
                ? `Latest row ${formatTimestamp(summary.importedLatestTimestamp)}`
                : 'No CSV file imported yet'}
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-md p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-500">Simulated Demo Servers</p>
              <StatusBadge label="Demo Simulation" />
            </div>
            <p
              data-testid="demo-servers-count"
              className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1"
            >
              {summary.demoServersCount}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              {summary.demoEnabled
                ? `SIMULATED: ${summary.demoActiveCount} Active · ${summary.demoWarningCount} Warn · ${summary.demoCriticalCount} Crit`
                : 'Demo mode empty (optional)'}
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-md p-4">
            <p className="text-xs font-medium text-slate-500">Active & Historical Alerts</p>
            <p
              data-testid="dashboard-alerts-count"
              className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1"
            >
              {alertCounts.unread}
              <span className="text-sm font-normal text-slate-500">
                {' '}
                unread / {alertCounts.total} total
              </span>
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Live: {alertCounts.bySource.liveAgent} · CSV: {alertCounts.bySource.csvImport} · Demo: {alertCounts.bySource.demoSimulation}
            </p>
          </div>
        </div>
      </section>

      {/* SECTION 1: ACTUAL CONNECTED SERVERS (LIVE AGENT) */}
      <section aria-label="Actual Connected Servers" className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              1. Actual Connected Servers
            </h2>
            <span className="text-xs text-slate-500">Source: Live Agent</span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('register')}
            className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap self-start sm:self-auto"
          >
            Manage Server Registrations
          </button>
        </div>

        {liveServers.length === 0 ? (
          <div
            data-testid="empty-live-servers"
            className="bg-white border border-dashed border-slate-300 rounded-md p-8 text-center space-y-2"
          >
            <p className="text-sm font-semibold text-slate-800">
              No Live Server Agents Connected
            </p>
            <p className="text-xs text-slate-500 max-w-lg mx-auto">
              Real server telemetry is displayed only after you register a server and run the Python monitoring agent (<code className="font-mono">agent/hospital_agent.py</code>) with its issued Bearer token.
            </p>
            <div className="pt-2 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => onNavigate('register')}
                className="px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded"
              >
                Register a Server
              </button>
              <button
                type="button"
                onClick={() => onNavigate('import')}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
              >
                Import CSV Data
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {featuredLiveServer && featuredLiveServer.connectionStatus === 'Connected' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-md p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-500">
                      CPU ({featuredLiveServer.name})
                    </span>
                    <StatusBadge
                      label={evaluateResourceSeverity('CPU', featuredLiveServer.cpuPercent)}
                    />
                  </div>
                  <p className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-2">
                    {featuredLiveServer.cpuPercent.toFixed(1)}%
                  </p>
                  <p className="text-xs text-slate-500 mt-1">Source: Live Agent</p>
                </div>

                <div className="bg-white border border-slate-200 rounded-md p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-500">Memory Usage</span>
                    <StatusBadge
                      label={evaluateResourceSeverity('Memory', featuredLiveServer.memoryPercent)}
                    />
                  </div>
                  <p className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-2">
                    {featuredLiveServer.memoryPercent.toFixed(1)}%
                  </p>
                  <p className="text-xs text-slate-500 mt-1">Source: Live Agent</p>
                </div>

                <div className="bg-white border border-slate-200 rounded-md p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-500">Disk Usage</span>
                    <StatusBadge
                      label={evaluateResourceSeverity('Disk', featuredLiveServer.diskPercent)}
                    />
                  </div>
                  <p className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-2">
                    {featuredLiveServer.diskPercent.toFixed(2)}%
                  </p>
                  <p className="text-xs text-slate-500 mt-1">Source: Live Agent</p>
                </div>

                <div className="bg-white border border-slate-200 rounded-md p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-500">Network I/O</span>
                    <StatusBadge label={featuredLiveServer.connectionStatus} />
                  </div>
                  <p className="text-sm font-bold text-slate-900 font-mono tabular-nums mt-2">
                    ↓ {formatNetworkRate(featuredLiveServer.netDownloadKbps)}
                  </p>
                  <p className="text-xs font-mono tabular-nums text-slate-600 mt-0.5">
                    ↑ {formatNetworkRate(featuredLiveServer.netUploadKbps)} · Source: Live Agent
                  </p>
                </div>
              </div>
            )}

            <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <th className="px-4 py-2.5">Server</th>
                      <th className="px-4 py-2.5">Source</th>
                      <th className="px-4 py-2.5">Connection</th>
                      <th className="px-4 py-2.5 text-right">CPU</th>
                      <th className="px-4 py-2.5 text-right">Memory</th>
                      <th className="px-4 py-2.5 text-right">Disk</th>
                      <th className="px-4 py-2.5 text-right">Network</th>
                      <th className="px-4 py-2.5">Health</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {liveServers.map((srv) => (
                      <tr key={srv.serverId} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{srv.name}</div>
                          <div className="text-slate-500 font-mono">
                            {srv.serverId} · {srv.serverType}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <StatusBadge label="Live Agent" />
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <StatusBadge label={srv.connectionStatus} />
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono">
                          {srv.connectionStatus === 'Connected' ? `${srv.cpuPercent.toFixed(1)}%` : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono">
                          {srv.connectionStatus === 'Connected' ? `${srv.memoryPercent.toFixed(1)}%` : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono">
                          {srv.connectionStatus === 'Connected' ? `${srv.diskPercent.toFixed(2)}%` : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono whitespace-nowrap">
                          {srv.connectionStatus === 'Connected'
                            ? `↓ ${formatNetworkRate(srv.netDownloadKbps)} · ↑ ${formatNetworkRate(srv.netUploadKbps)}`
                            : '—'}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <StatusBadge label={srv.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* SECTION 2: IMPORTED MONITORING RECORDS (CSV IMPORT) */}
      <section aria-label="Imported Monitoring Records" className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              2. Imported Monitoring Records
            </h2>
            <span className="text-xs text-slate-500">Source: CSV Import</span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('import')}
            className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap self-start sm:self-auto"
          >
            Upload or Inspect CSV Data
          </button>
        </div>

        {importedServers.length === 0 ? (
          <div
            data-testid="empty-imported-servers"
            className="bg-white border border-dashed border-slate-300 rounded-md p-6 text-center text-xs text-slate-500"
          >
            No CSV monitoring files have been imported yet. Use the Import Data page to upload validated CSV metrics.
          </div>
        ) : (
          <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="px-4 py-2.5">Server</th>
                    <th className="px-4 py-2.5">Source</th>
                    <th className="px-4 py-2.5">Snapshot Time</th>
                    <th className="px-4 py-2.5 text-right">CPU</th>
                    <th className="px-4 py-2.5 text-right">Memory</th>
                    <th className="px-4 py-2.5 text-right">Disk</th>
                    <th className="px-4 py-2.5 text-right">Network</th>
                    <th className="px-4 py-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {importedServers.map((srv) => (
                    <tr key={srv.serverId} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900">{srv.name}</div>
                        <div className="text-slate-500 font-mono">
                          {srv.serverId} · {srv.serverType}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <StatusBadge label="CSV Import" />
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                        {formatTimestamp(srv.lastUpdated)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono">{srv.cpuPercent.toFixed(1)}%</td>
                      <td className="px-4 py-2.5 text-right font-mono">{srv.memoryPercent.toFixed(1)}%</td>
                      <td className="px-4 py-2.5 text-right font-mono">{srv.diskPercent.toFixed(2)}%</td>
                      <td className="px-4 py-2.5 text-right font-mono whitespace-nowrap">
                        ↓ {formatNetworkRate(srv.netDownloadKbps)} · ↑ {formatNetworkRate(srv.netUploadKbps)}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <StatusBadge label={srv.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* SECTION 3: SIMULATED DEMO SERVERS (OPTIONAL DEMO MODE) */}
      <section aria-label="Simulated Demo Servers" className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              3. Simulated Demo Servers (Optional College Demo Mode)
            </h2>
            <span className="px-1.5 py-0.5 text-[10px] font-semibold border rounded bg-amber-50 text-amber-800 border-amber-200">
              SIMULATED
            </span>
          </div>

          <div className="flex items-center gap-2">
            {demoServers.length === 0 ? (
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void handleDemoAction('/api/demo/init')}
                className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded"
              >
                Load Controlled Demo Servers
              </button>
            ) : (
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void handleDemoAction('/api/demo/reset')}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
              >
                Reset Demo Records
              </button>
            )}
          </div>
        </div>

        {demoServers.length === 0 ? (
          <div
            data-testid="empty-demo-servers"
            className="bg-white border border-dashed border-slate-300 rounded-md p-6 text-center text-xs text-slate-500"
          >
            No simulated demo servers loaded. Demo mode is optional and kept strictly separate from live and imported data.
          </div>
        ) : (
          <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="px-4 py-2.5">Simulated Node</th>
                    <th className="px-4 py-2.5">Source</th>
                    <th className="px-4 py-2.5 text-right">CPU</th>
                    <th className="px-4 py-2.5 text-right">Memory</th>
                    <th className="px-4 py-2.5 text-right">Disk</th>
                    <th className="px-4 py-2.5 text-right">Network</th>
                    <th className="px-4 py-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {demoServers.map((srv) => (
                    <tr key={srv.serverId} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900">{srv.name}</div>
                        <div className="text-slate-500">{srv.serverType}</div>
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <StatusBadge label="Demo Simulation" />
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono">{srv.cpuPercent.toFixed(1)}%</td>
                      <td className="px-4 py-2.5 text-right font-mono">{srv.memoryPercent.toFixed(1)}%</td>
                      <td className="px-4 py-2.5 text-right font-mono">{srv.diskPercent.toFixed(2)}%</td>
                      <td className="px-4 py-2.5 text-right font-mono whitespace-nowrap">
                        ↓ {formatNetworkRate(srv.netDownloadKbps)} · ↑ {formatNetworkRate(srv.netUploadKbps)}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <StatusBadge label={srv.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Historical Charts & Predictive Trend Analysis */}
      {activeChartTarget && (
        <section aria-label="Historical Telemetry Charts" className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Historical Telemetry & Predictive Trend Charts
              </h2>
              <p className="text-xs text-slate-500">
                Displays actual stored readings per server without mixing data sources
              </p>
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor="chart-server-select" className="text-xs text-slate-600">
                Series:
              </label>
              <select
                id="chart-server-select"
                value={activeChartTarget.key}
                onChange={(e) => setSelectedChartKey(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded text-slate-900"
              >
                {chartCandidates.map((cand) => (
                  <option key={cand.key} value={cand.key}>
                    {cand.serverName} ({cand.dataSource})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <ChartsPanel
            serverName={activeChartTarget.serverName}
            dataSource={activeChartTarget.dataSource}
            history={activeChartTarget.history}
            latestDiskPercent={activeChartTarget.diskPercent}
          />
        </section>
      )}

      {/* Predictive Trend Analysis Insights (Real Linear Regression Only) */}
      {trendInsights.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-md p-4">
          <h3 className="text-sm font-semibold text-slate-900">
            Historical Trend Analysis (Linear Regression)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Calculated exclusively from ≥5 consecutive stored readings (distinct from threshold rules).
          </p>
          <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {trendInsights.slice(0, 6).map((t) => (
              <div
                key={`${t.serverId}-${t.dataSource}-${t.resourceType}`}
                className="border border-slate-200 rounded p-3 flex items-start justify-between gap-3"
              >
                <div>
                  <p className="font-semibold text-slate-900">
                    {t.serverName} · {t.resourceType} ({t.dataSource})
                  </p>
                  <p className="text-slate-600 mt-1">{t.summary}</p>
                </div>
                <StatusBadge label={t.hasTrendWarning ? 'Warning' : 'Normal'} />
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Recent Alerts Table Preview */}
      <section aria-label="Recent Threshold and Service Alerts">
        <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Recent Alerts ({alertCounts.unread} unread · {alertCounts.total} total)
              </h3>
              <p className="text-xs text-slate-500">
                Generated only on new abnormal conditions or severity transitions
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('alerts')}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
            >
              View all alerts
            </button>
          </div>

          {recentAlerts.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-slate-500">
              No threshold breaches, anomalies, or service alerts recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="px-4 py-2.5">Alert ID</th>
                    <th className="px-4 py-2.5">Timestamp</th>
                    <th className="px-4 py-2.5">Server</th>
                    <th className="px-4 py-2.5">Source</th>
                    <th className="px-4 py-2.5">Detection</th>
                    <th className="px-4 py-2.5">Resource</th>
                    <th className="px-4 py-2.5 text-right">Observed</th>
                    <th className="px-4 py-2.5">Severity</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {recentAlerts.slice(0, 6).map((alert) => (
                    <tr key={alert.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono text-slate-700 whitespace-nowrap">
                        {alert.alertCode}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                        {formatTimestamp(alert.timestamp)}
                      </td>
                      <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                        {alert.serverName}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <StatusBadge label={alert.dataSource} />
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                        {alert.detectionType}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                        {alert.resourceType}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-slate-900 whitespace-nowrap">
                        {alert.usageValue}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <StatusBadge label={alert.severity} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
