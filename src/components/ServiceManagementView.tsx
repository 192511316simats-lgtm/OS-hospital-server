import { useCallback, useEffect, useState } from 'react';
import { formatTimestamp } from '../lib/formatters';
import type { RecoveryHistoryRecord, ServiceRecord } from '../lib/types';
import { StatusBadge } from './StatusBadge';

interface ServiceManagementViewProps {
  services: ServiceRecord[];
  onRefresh: () => Promise<void>;
}

type ServiceActionType =
  | 'start'
  | 'stop'
  | 'restart'
  | 'crash'
  | 'manual_recover'
  | 'toggle_auto_recovery'
  | 'toggle_failure_mode'
  | 'authorized_recover';

export function ServiceManagementView({
  services,
  onRefresh,
}: ServiceManagementViewProps) {
  const [recoveryHistory, setRecoveryHistory] = useState<RecoveryHistoryRecord[]>([]);
  const [busyServiceId, setBusyServiceId] = useState<number | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [optimisticToggles, setOptimisticToggles] = useState<
    Record<number, { autoRecoveryEnabled?: boolean; simulateFailureNext?: boolean }>
  >({});

  const loadRecoveryHistory = useCallback(async () => {
    try {
      const res = await fetch('/api/services');
      if (!res.ok) return;
      const json = (await res.json()) as {
        services: ServiceRecord[];
        recoveryHistory: RecoveryHistoryRecord[];
      };
      setRecoveryHistory(json.recoveryHistory ?? []);
    } catch {
      // Non-fatal: table keeps latest fetched records
    }
  }, []);

  useEffect(() => {
    void loadRecoveryHistory();
  }, [loadRecoveryHistory, services]);

  const effectiveServices = services.map((svc) => ({
    ...svc,
    autoRecoveryEnabled:
      optimisticToggles[svc.id]?.autoRecoveryEnabled ?? svc.autoRecoveryEnabled,
    simulateFailureNext:
      optimisticToggles[svc.id]?.simulateFailureNext ?? svc.simulateFailureNext,
  }));

  const liveServices = effectiveServices.filter((s) => s.dataSource === 'Live Agent');
  const importedServices = effectiveServices.filter((s) => s.dataSource === 'CSV Import');
  const demoServices = effectiveServices.filter((s) => s.dataSource === 'Demo Simulation');
  const failedDemoServices = demoServices.filter((s) => s.status === 'Failed');

  async function runServiceAction(serviceId: number, action: ServiceActionType) {
    const current = effectiveServices.find((s) => s.id === serviceId);
    if (current && action === 'toggle_auto_recovery') {
      setOptimisticToggles((prev) => ({
        ...prev,
        [serviceId]: {
          ...prev[serviceId],
          autoRecoveryEnabled: !current.autoRecoveryEnabled,
        },
      }));
    } else if (current && action === 'toggle_failure_mode') {
      setOptimisticToggles((prev) => ({
        ...prev,
        [serviceId]: {
          ...prev[serviceId],
          simulateFailureNext: !current.simulateFailureNext,
        },
      }));
    }

    setBusyServiceId(serviceId);
    setNotice(null);
    try {
      const res = await fetch(`/api/services/${serviceId}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        setNotice(json.error ?? 'Action failed.');
      } else {
        setNotice(json.message ?? 'Service updated.');
        await Promise.all([onRefresh(), loadRecoveryHistory()]);
        if (action === 'crash') {
          setTimeout(() => {
            void Promise.all([onRefresh(), loadRecoveryHistory()]);
          }, 1700);
        }
      }
    } catch {
      setNotice('Unable to reach service management API.');
    } finally {
      setOptimisticToggles((prev) => {
        const next = { ...prev };
        delete next[serviceId];
        return next;
      });
      setBusyServiceId(null);
    }
  }

  async function handleDemoControl(endpoint: '/api/demo/init' | '/api/demo/reset') {
    setDemoBusy(true);
    setNotice(null);
    try {
      const res = await fetch(endpoint, { method: 'POST' });
      const json = (await res.json()) as { message?: string };
      if (json.message) setNotice(json.message);
      await Promise.all([onRefresh(), loadRecoveryHistory()]);
    } finally {
      setDemoBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Architecture Policy Banner */}
      <div className="bg-slate-50 border border-slate-200 rounded-md p-4">
        <h2 className="text-sm font-semibold text-slate-900">
          Separated Real & Simulated Service Management
        </h2>
        <p className="text-xs text-slate-600 mt-1 leading-relaxed">
          Actual service recovery runs only via an authenticated, connected Live Agent when administrator policy and agent <code className="font-mono">--allow-recovery</code> both permit that specific allowlisted service. Simulated demo actions are strictly confined to Demo Simulation records.
        </p>
      </div>

      {failedDemoServices.length > 0 && (
        <div
          role="alert"
          className="bg-red-50 border border-red-200 rounded-md p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div>
            <p className="text-sm font-semibold text-red-900">
              Simulated Auto-Recovery Failed
            </p>
            <p className="text-xs text-red-700 mt-0.5">
              {failedDemoServices.map((s) => s.name).join(', ')} failed simulated restart verification. Use Manual Recovery below.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void runServiceAction(failedDemoServices[0].id, 'manual_recover')}
            className="px-3 py-1.5 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded whitespace-nowrap shrink-0"
          >
            Recover {failedDemoServices[0].name}
          </button>
        </div>
      )}

      {notice && (
        <div className="bg-blue-50 border border-blue-200 rounded-md px-4 py-2.5 text-xs text-blue-900">
          {notice}
        </div>
      )}

      {/* 1. Actual Live Agent Services */}
      <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              1. Actual Monitored Server Services ({liveServices.length})
            </h3>
            <p className="text-xs text-slate-500">
              Real OS service statuses reported by connected Python monitoring agents
            </p>
          </div>
          <StatusBadge label="Live Agent" />
        </div>

        {liveServices.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No live server services reported yet. Start <code className="font-mono">agent/hospital_agent.py --services ...</code> on a registered server.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Service</th>
                  <th className="px-4 py-2.5">Server</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Recovery Policy</th>
                  <th className="px-4 py-2.5">Last Checked</th>
                  <th className="px-4 py-2.5 text-right">Authorized Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {liveServices.map((svc) => {
                  const isBusy = busyServiceId === svc.id;
                  return (
                    <tr key={svc.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-semibold text-slate-900 whitespace-nowrap">
                        {svc.name}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-medium text-slate-800">{svc.serverName}</div>
                        <div className="font-mono text-slate-500">{svc.serverId}</div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusBadge label={svc.status} />
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-800">{svc.recoveryMode}</div>
                        <div className="text-slate-500">{svc.recoveryStatus}</div>
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-600 whitespace-nowrap">
                        {formatTimestamp(svc.lastChecked)}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {svc.canTriggerActualRecovery ? (
                          <button
                            type="button"
                            disabled={isBusy || svc.status === 'Recovering'}
                            onClick={() => void runServiceAction(svc.id, 'authorized_recover')}
                            className="px-3 py-1.5 text-xs font-medium rounded border border-blue-700 bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-40"
                          >
                            {svc.status === 'Recovering'
                              ? 'Queued for Agent...'
                              : 'Authorized Agent Recovery'}
                          </button>
                        ) : (
                          <span className="text-slate-500">
                            Blocked (Not allowlisted / Disconnected)
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 2. CSV Imported Service Snapshots */}
      {importedServices.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                2. CSV Imported Service Snapshots ({importedServices.length})
              </h3>
              <p className="text-xs text-slate-500">
                Read-only service states parsed from uploaded CSV files
              </p>
            </div>
            <StatusBadge label="CSV Import" />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Service</th>
                  <th className="px-4 py-2.5">Server</th>
                  <th className="px-4 py-2.5">Snapshot Status</th>
                  <th className="px-4 py-2.5">Timestamp</th>
                  <th className="px-4 py-2.5">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {importedServices.map((svc) => (
                  <tr key={svc.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-medium text-slate-900">{svc.name}</td>
                    <td className="px-4 py-2.5 text-slate-700">
                      {svc.serverName} <span className="font-mono text-slate-500">({svc.serverId})</span>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <StatusBadge label={svc.status} />
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                      {formatTimestamp(svc.lastChecked)}
                    </td>
                    <td className="px-4 py-2.5 text-slate-500">{svc.recoveryStatus}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 3. Simulated Demo Services */}
      <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                3. Simulated Demo Services ({demoServices.length})
              </h3>
              <span className="px-1.5 py-0.5 text-[10px] font-semibold border rounded bg-amber-50 text-amber-800 border-amber-200">
                SIMULATED
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Controlled educational sandbox to test crash detection, auto-recovery, failure escalation, and manual recovery
            </p>
          </div>
          <div>
            {demoServices.length === 0 ? (
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void handleDemoControl('/api/demo/init')}
                className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded"
              >
                Load Controlled Demo Services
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

        {demoServices.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No simulated demo services loaded. Click &quot;Load Controlled Demo Services&quot; to test simulated service crashes and recoveries.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Service Name</th>
                  <th className="px-4 py-2.5">Current Status</th>
                  <th className="px-4 py-2.5">Last Checked</th>
                  <th className="px-4 py-2.5">Recovery Status</th>
                  <th className="px-4 py-2.5">Automation & Failure Test</th>
                  <th className="px-4 py-2.5 text-right">Simulated Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {demoServices.map((svc) => {
                  const isBusy = busyServiceId === svc.id;
                  const needsRecovery = svc.status === 'Inactive' || svc.status === 'Failed';

                  return (
                    <tr key={svc.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{svc.name}</div>
                        <div className="text-slate-500 mt-0.5">
                          {svc.serverName} · Simulated
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusBadge label={svc.status} />
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatTimestamp(svc.lastChecked)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-medium text-slate-800">{svc.recoveryStatus}</div>
                        <div className="text-slate-500 font-mono tabular-nums mt-0.5">
                          Failures: {svc.failureCount}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col gap-1.5">
                          <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={svc.autoRecoveryEnabled}
                              disabled={isBusy}
                              onChange={() => void runServiceAction(svc.id, 'toggle_auto_recovery')}
                              className="rounded border-slate-300 text-blue-700"
                            />
                            <span>Auto-Recovery</span>
                          </label>
                          <label className="inline-flex items-center gap-2 text-slate-600 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={svc.simulateFailureNext}
                              disabled={isBusy}
                              onChange={() => void runServiceAction(svc.id, 'toggle_failure_mode')}
                              className="rounded border-slate-300 text-red-700"
                            />
                            <span>Simulate Restart Failure</span>
                          </label>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy || svc.status === 'Active'}
                            onClick={() => void runServiceAction(svc.id, 'start')}
                            className="px-2.5 py-1 text-xs font-medium rounded border border-slate-200 bg-white text-slate-800 hover:bg-slate-50 disabled:opacity-40"
                          >
                            Start
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || svc.status === 'Inactive'}
                            onClick={() => void runServiceAction(svc.id, 'stop')}
                            className="px-2.5 py-1 text-xs font-medium rounded border border-slate-200 bg-white text-slate-800 hover:bg-slate-50 disabled:opacity-40"
                          >
                            Stop
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void runServiceAction(svc.id, 'restart')}
                            className="px-2.5 py-1 text-xs font-medium rounded border border-slate-200 bg-white text-slate-800 hover:bg-slate-50 disabled:opacity-40"
                          >
                            Restart
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || svc.status === 'Recovering'}
                            onClick={() => void runServiceAction(svc.id, 'crash')}
                            className="px-2.5 py-1 text-xs font-medium rounded border border-orange-200 bg-orange-50 text-orange-800 hover:bg-orange-100 disabled:opacity-40"
                          >
                            Simulate Crash
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || !needsRecovery}
                            onClick={() => void runServiceAction(svc.id, 'manual_recover')}
                            className="px-2.5 py-1 text-xs font-medium rounded border border-blue-700 bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-40"
                          >
                            Manual Recovery
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 4. Service Recovery History */}
      <section className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">
            Service Recovery History Ledger ({recoveryHistory.length})
          </h3>
          <p className="text-xs text-slate-500">
            Audit trail distinguishing Authorized Agent Recovery from Simulated Demo Recovery
          </p>
        </div>

        {recoveryHistory.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No service recovery actions have been recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Recovery ID</th>
                  <th className="px-4 py-2.5">Timestamp</th>
                  <th className="px-4 py-2.5">Server</th>
                  <th className="px-4 py-2.5">Service</th>
                  <th className="px-4 py-2.5">Source</th>
                  <th className="px-4 py-2.5">Recovery Type</th>
                  <th className="px-4 py-2.5">Authorized By</th>
                  <th className="px-4 py-2.5">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {recoveryHistory.map((rec) => (
                  <tr key={rec.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono text-slate-700 whitespace-nowrap">
                      {rec.recoveryCode}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                      {formatTimestamp(rec.timestamp)}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                      {rec.serverName}
                    </td>
                    <td className="px-4 py-2.5 text-slate-800 whitespace-nowrap">
                      {rec.serviceName}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <StatusBadge label={rec.dataSource} />
                    </td>
                    <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                      {rec.recoveryType}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                      {rec.authorizedBy}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <StatusBadge label={rec.result === 'Succeeded' ? 'Active' : 'Failed'} />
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
