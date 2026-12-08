import { Menu, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ActivityLogsView } from './components/ActivityLogsView';
import { AlertsView } from './components/AlertsView';
import { DashboardView } from './components/DashboardView';
import { ImportMonitoringDataView } from './components/ImportMonitoringDataView';
import { ProcessMonitoringView } from './components/ProcessMonitoringView';
import { ReportsView } from './components/ReportsView';
import { ServerMonitoringView } from './components/ServerMonitoringView';
import { ServerRegistrationView } from './components/ServerRegistrationView';
import { ServiceManagementView } from './components/ServiceManagementView';
import { Sidebar, type NavSection } from './components/Sidebar';
import { formatTimestamp } from './lib/formatters';
import type {
  ActiveConditionRecord,
  AlertCounts,
  AlertRecord,
  DashboardPayload,
} from './lib/types';

const SECTION_TITLES: Record<NavSection, string> = {
  dashboard: 'Dashboard Overview',
  register: 'Server Registration & Agent Setup',
  servers: 'Server Resource Monitoring',
  import: 'Import Monitoring Data (CSV)',
  processes: 'Process Monitoring',
  alerts: 'Usage Analysis & Alerts',
  services: 'Automated Service Management',
  logs: 'Activity Logs',
  reports: 'System Reports',
};

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [dashboard, setDashboard] = useState<DashboardPayload | null>(null);
  const [allAlerts, setAllAlerts] = useState<AlertRecord[]>([]);
  const [activeConditions, setActiveConditions] = useState<ActiveConditionRecord[]>([]);
  const [alertCounts, setAlertCounts] = useState<AlertCounts>({
    total: 0,
    unread: 0,
    normal: 0,
    warning: 0,
    critical: 0,
    bySource: {
      liveAgent: 0,
      csvImport: 0,
      demoSimulation: 0,
    },
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchMonitoringData = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    try {
      const [dashRes, alertsRes] = await Promise.all([
        fetch('/api/dashboard'),
        fetch('/api/alerts?limit=200'),
      ]);

      if (!dashRes.ok || !alertsRes.ok) {
        throw new Error('Backend monitoring API returned an error.');
      }

      const dashData = (await dashRes.json()) as DashboardPayload;
      const alertsData = (await alertsRes.json()) as {
        alerts: AlertRecord[];
        counts?: AlertCounts;
        activeConditions?: ActiveConditionRecord[];
      };

      setDashboard(dashData);
      setAllAlerts(alertsData.alerts);
      setActiveConditions(alertsData.activeConditions ?? []);
      setAlertCounts(alertsData.counts ?? dashData.alertCounts);
      setError(null);
    } catch {
      setError('Unable to reach backend monitoring service. Retrying automatically.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchMonitoringData(false);
    const interval = setInterval(() => {
      void fetchMonitoringData(false);
    }, 3000);
    return () => clearInterval(interval);
  }, [fetchMonitoringData]);

  const unacknowledgedAlerts = alertCounts.unread;
  const failedServicesCount = dashboard?.failedServicesCount ?? 0;

  return (
    <div className="min-h-screen bg-white text-slate-900 flex">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        unacknowledgedAlerts={unacknowledgedAlerts}
        failedServicesCount={failedServicesCount}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="bg-white border-b border-slate-200 px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-50"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <p className="text-xs text-slate-500 truncate">
                Intelligent Hospital Server Resource Monitoring & Automated Service Management
              </p>
              <h1 className="text-base sm:text-lg font-bold text-slate-900 truncate">
                {SECTION_TITLES[activeSection]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {dashboard && (
              <span className="hidden md:inline text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
                Last sync: {formatTimestamp(dashboard.monitorHost.timestamp)}
              </span>
            )}
            <button
              type="button"
              onClick={() => void fetchMonitoringData(true)}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-blue-700 ${refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {error && (
            <div
              role="alert"
              className="mb-4 bg-red-50 border border-red-200 rounded-md px-4 py-3 text-xs text-red-800"
            >
              {error}
            </div>
          )}

          {loading || !dashboard ? (
            <div className="bg-white border border-slate-200 rounded-md p-10 text-center text-sm text-slate-500">
              Connecting to SQLite telemetry store...
            </div>
          ) : (
            <>
              {activeSection === 'dashboard' && (
                <DashboardView
                  data={dashboard}
                  onNavigate={setActiveSection}
                  onRefresh={() => fetchMonitoringData(true)}
                />
              )}
              {activeSection === 'register' && (
                <ServerRegistrationView
                  registeredServers={dashboard.registeredServers}
                  coverage={dashboard.serverTypeCoverage}
                  onRefresh={() => fetchMonitoringData(true)}
                />
              )}
              {activeSection === 'servers' && (
                <ServerMonitoringView
                  coverage={dashboard.serverTypeCoverage}
                  liveServers={dashboard.liveServers}
                  importedServers={dashboard.importedServers}
                  demoServers={dashboard.demoServers}
                  onRefresh={() => fetchMonitoringData(true)}
                />
              )}
              {activeSection === 'import' && (
                <ImportMonitoringDataView
                  onRefreshDashboard={() => fetchMonitoringData(true)}
                />
              )}
              {activeSection === 'processes' && (
                <ProcessMonitoringView
                  registeredServers={dashboard.registeredServers}
                />
              )}
              {activeSection === 'alerts' && (
                <AlertsView
                  alerts={allAlerts}
                  counts={alertCounts}
                  activeConditions={activeConditions}
                  onRefresh={() => fetchMonitoringData(true)}
                />
              )}
              {activeSection === 'services' && (
                <ServiceManagementView
                  services={dashboard.services}
                  onRefresh={() => fetchMonitoringData(true)}
                />
              )}
              {activeSection === 'logs' && <ActivityLogsView />}
              {activeSection === 'reports' && <ReportsView />}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
