import {
  Activity,
  AlertTriangle,
  Cpu,
  FileBarChart2,
  FileText,
  LayoutDashboard,
  Server,
  ServerCog,
  Settings2,
  Upload,
  X,
} from 'lucide-react';

export type NavSection =
  | 'dashboard'
  | 'register'
  | 'servers'
  | 'import'
  | 'processes'
  | 'alerts'
  | 'services'
  | 'logs'
  | 'reports';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  unacknowledgedAlerts: number;
  failedServicesCount: number;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'register', label: 'Server Registration', icon: ServerCog },
  { id: 'servers', label: 'Server Monitoring', icon: Server },
  { id: 'import', label: 'Import Data', icon: Upload },
  { id: 'processes', label: 'Process Monitoring', icon: Cpu },
  { id: 'alerts', label: 'Alerts', icon: AlertTriangle },
  { id: 'services', label: 'Service Management', icon: Settings2 },
  { id: 'logs', label: 'Activity Logs', icon: FileText },
  { id: 'reports', label: 'Reports', icon: FileBarChart2 },
];

export function Sidebar({
  activeSection,
  onSelectSection,
  unacknowledgedAlerts,
  failedServicesCount,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const navContent = (
    <div className="flex flex-col h-full bg-white border-r border-slate-200 w-64">
      <div className="flex items-center justify-between px-5 py-5 border-b border-slate-200">
        <div className="flex items-center gap-2.5">
          <Activity className="w-5 h-5 text-blue-700 shrink-0" aria-hidden="true" />
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            Hospital IT Monitor
          </span>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden p-1.5 text-slate-500 hover:text-slate-900 rounded border border-transparent hover:border-slate-200"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav aria-label="Primary Navigation" className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          const count =
            item.id === 'alerts'
              ? unacknowledgedAlerts
              : item.id === 'services'
                ? failedServicesCount
                : 0;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectSection(item.id);
                onCloseMobile();
              }}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium rounded border transition-colors whitespace-nowrap ${
                isActive
                  ? 'bg-blue-50 text-blue-800 border-blue-200'
                  : 'bg-white text-slate-700 border-transparent hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? 'text-blue-700' : 'text-slate-500'
                  }`}
                  aria-hidden="true"
                />
                <span className="truncate">{item.label}</span>
              </span>
              {count > 0 && (
                <span
                  className={`ml-2 px-1.5 py-0.5 text-xs font-mono tabular-nums rounded border ${
                    item.id === 'services'
                      ? 'bg-red-50 text-red-700 border-red-200'
                      : 'bg-orange-50 text-orange-700 border-orange-200'
                  }`}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="px-4 py-3 border-t border-slate-200 text-xs text-slate-500">
        <p className="font-medium text-slate-700">Operating Systems Project</p>
        <p className="mt-0.5">Live Agent · CSV · Demo · SQLite</p>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block shrink-0 sticky top-0 h-screen">{navContent}</aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/30"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-50 h-full">{navContent}</aside>
        </div>
      )}
    </>
  );
}
