import { useState } from 'react';
import { formatTimestamp } from '../lib/formatters';
import type { ActiveConditionRecord, AlertCounts, AlertRecord, DataSource } from '../lib/types';
import { StatusBadge } from './StatusBadge';

interface AlertsViewProps {
  alerts: AlertRecord[];
  counts: AlertCounts;
  activeConditions: ActiveConditionRecord[];
  onRefresh: () => Promise<void>;
}

export function AlertsView({
  alerts,
  counts,
  activeConditions,
  onRefresh,
}: AlertsViewProps) {
  const [severityFilter, setSeverityFilter] = useState<'All' | 'Normal' | 'Warning' | 'Critical'>('All');
  const [sourceFilter, setSourceFilter] = useState<'All' | DataSource>('All');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [ackingId, setAckingId] = useState<number | null>(null);
  const [ackingAll, setAckingAll] = useState(false);

  const filtered = alerts.filter((alert) => {
    if (severityFilter !== 'All' && alert.severity !== severityFilter) return false;
    if (sourceFilter !== 'All' && alert.dataSource !== sourceFilter) return false;
    if (unreadOnly && alert.acknowledged) return false;
    return true;
  });

  const activeBreaches = activeConditions.filter((c) => c.severity !== 'Normal');

  async function handleAcknowledge(id: number) {
    setAckingId(id);
    try {
      await fetch(`/api/alerts/${id}/acknowledge`, { method: 'POST' });
      await onRefresh();
    } finally {
      setAckingId(null);
    }
  }

  async function handleAcknowledgeAll() {
    setAckingAll(true);
    try {
      await fetch('/api/alerts/acknowledge-all', { method: 'POST' });
      await onRefresh();
    } finally {
      setAckingAll(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Threshold & Detection Rules Reference */}
      <div className="bg-white border border-slate-200 rounded-md p-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Independent Alerting, Anomaly & Predictive Analysis Engine
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Analyzes Live Agent, CSV Import, and Demo Simulation independently. Alerts are recorded strictly on state transitions.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="border border-slate-200 rounded px-3 py-1.5 bg-slate-50">
              <span className="text-slate-500">Total: </span>
              <span data-testid="total-alerts-count" className="font-mono tabular-nums font-bold text-slate-900">
                {counts.total}
              </span>
            </div>
            <div className="border border-orange-200 rounded px-3 py-1.5 bg-orange-50">
              <span className="text-orange-800">Unread: </span>
              <span data-testid="unread-alerts-count" className="font-mono tabular-nums font-bold text-orange-900">
                {counts.unread}
              </span>
            </div>
            <div className="border border-slate-200 rounded px-3 py-1.5 bg-white font-mono text-slate-700">
              Live: {counts.bySource.liveAgent} · CSV: {counts.bySource.csvImport} · Demo: {counts.bySource.demoSimulation}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 mt-3 text-xs">
          <div className="border border-slate-200 rounded p-3 bg-slate-50/60">
            <p className="font-semibold text-slate-800">Threshold Rules</p>
            <p className="font-mono tabular-nums text-slate-600 mt-1">
              CPU ≥70/90% · Mem ≥75/90% · Disk ≥80/90%
            </p>
          </div>
          <div className="border border-slate-200 rounded p-3 bg-slate-50/60">
            <p className="font-semibold text-slate-800">Predictive Trend Analysis</p>
            <p className="text-slate-600 mt-1">
              Linear regression (≥5 points, slope ≥+1.5%/min, R² ≥0.65, ≤30m to 90%)
            </p>
          </div>
          <div className="border border-slate-200 rounded p-3 bg-slate-50/60">
            <p className="font-semibold text-slate-800">Network Anomaly</p>
            <p className="text-slate-600 mt-1">
              3-sigma rolling baseline spike or ≥50 MB/s bandwidth saturation
            </p>
          </div>
          <div className="border border-slate-200 rounded p-3 bg-slate-50/60">
            <p className="font-semibold text-slate-800">Service Failure</p>
            <p className="text-slate-600 mt-1">
              Triggered when OS or imported service status reports Failed / Inactive
            </p>
          </div>
        </div>
      </div>

      {/* Current Active Alert State */}
      <div className="bg-white border border-slate-200 rounded-md p-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-slate-200">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Current Active Alert State
            </h3>
            <p className="text-xs text-slate-500">
              Active abnormal conditions per server, data source, and detection engine
            </p>
          </div>
          <span
            data-testid="active-conditions-count"
            className="text-xs font-mono tabular-nums font-semibold text-slate-700"
          >
            {activeBreaches.length} active breach{activeBreaches.length === 1 ? '' : 'es'}
          </span>
        </div>

        {activeBreaches.length === 0 ? (
          <div className="pt-3 flex items-center justify-between text-xs text-slate-600">
            <span>All currently tracked server resources, trends, and services are Normal.</span>
            <StatusBadge label="Normal" />
          </div>
        ) : (
          <div className="pt-3 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
            {activeBreaches.map((cond) => (
              <div
                key={`${cond.serverId}-${cond.dataSource}-${cond.detectionType}-${cond.resourceType}`}
                className="border border-slate-200 rounded p-2.5 flex items-start justify-between gap-2 bg-slate-50/50"
              >
                <div>
                  <p className="font-semibold text-slate-900">{cond.serverName}</p>
                  <p className="text-slate-600 mt-0.5">
                    {cond.detectionType} · {cond.resourceType}
                  </p>
                  <div className="mt-1">
                    <StatusBadge label={cond.dataSource} />
                  </div>
                </div>
                <StatusBadge label={cond.severity} />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Filter Bar + Historical Ledger */}
      <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Alert History & Transition Ledger
            </h3>
            <p className="text-xs text-slate-500">
              Showing {filtered.length} alerts · {counts.unread} unread of {counts.total} total
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="alert-source-filter" className="sr-only">
              Filter alerts by data source
            </label>
            <select
              id="alert-source-filter"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value as 'All' | DataSource)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded text-slate-800"
            >
              <option value="All">Source: All</option>
              <option value="Live Agent">Live Agent</option>
              <option value="CSV Import">CSV Import</option>
              <option value="Demo Simulation">Demo Simulation</option>
            </select>

            <div className="flex items-center gap-1.5" role="group" aria-label="Filter alerts by severity">
              {(['All', 'Critical', 'Warning', 'Normal'] as const).map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => setSeverityFilter(level)}
                  className={`px-3 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap ${
                    severityFilter === level
                      ? 'bg-blue-700 text-white border-blue-700'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {level}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setUnreadOnly((prev) => !prev)}
              aria-pressed={unreadOnly}
              className={`px-3 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap ${
                unreadOnly
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              Unread Only
            </button>

            <button
              type="button"
              disabled={ackingAll || counts.unread === 0}
              onClick={() => void handleAcknowledgeAll()}
              className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded disabled:opacity-40 whitespace-nowrap"
            >
              Acknowledge All
            </button>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-slate-500">
            No alerts match the selected filter criteria.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Alert ID</th>
                  <th className="px-4 py-2.5">Date & Time</th>
                  <th className="px-4 py-2.5">Server</th>
                  <th className="px-4 py-2.5">Data Source</th>
                  <th className="px-4 py-2.5">Detection</th>
                  <th className="px-4 py-2.5">Resource</th>
                  <th className="px-4 py-2.5 text-right">Observed</th>
                  <th className="px-4 py-2.5">Severity</th>
                  <th className="px-4 py-2.5">Description</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {filtered.map((alert) => (
                  <tr key={alert.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {alert.alertCode}
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {formatTimestamp(alert.timestamp)}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <div className="font-medium text-slate-900">{alert.serverName}</div>
                      <div className="font-mono text-slate-500">{alert.serverId}</div>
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
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                      {alert.usageValue}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <StatusBadge label={alert.severity} />
                    </td>
                    <td className="px-4 py-2.5 text-slate-700 min-w-[220px]">{alert.description}</td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {alert.acknowledged ? (
                        <span className="text-slate-400">Acknowledged</span>
                      ) : (
                        <button
                          type="button"
                          disabled={ackingId === alert.id}
                          onClick={() => void handleAcknowledge(alert.id)}
                          aria-label={`Acknowledge alert ${alert.alertCode}`}
                          className="px-2.5 py-1 text-xs font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded"
                        >
                          Acknowledge
                        </button>
                      )}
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
