import type {
  ConnectionStatus,
  DataSource,
  DemoServiceStatus,
  ServerHealthStatus,
  Severity,
} from '../lib/types';

type BadgeVariant =
  | Severity
  | ServerHealthStatus
  | DemoServiceStatus
  | ConnectionStatus
  | DataSource
  | 'Healthy'
  | 'Accepted'
  | 'Partial'
  | 'Rejected';

const VARIANT_CLASSES: Record<BadgeVariant, string> = {
  Normal: 'bg-green-50 text-green-700 border-green-200',
  Active: 'bg-green-50 text-green-700 border-green-200',
  Healthy: 'bg-green-50 text-green-700 border-green-200',
  Connected: 'bg-green-50 text-green-700 border-green-200',
  Accepted: 'bg-green-50 text-green-700 border-green-200',
  Warning: 'bg-orange-50 text-orange-700 border-orange-200',
  Recovering: 'bg-orange-50 text-orange-700 border-orange-200',
  Degraded: 'bg-orange-50 text-orange-700 border-orange-200',
  Partial: 'bg-orange-50 text-orange-700 border-orange-200',
  Critical: 'bg-red-50 text-red-700 border-red-200',
  Inactive: 'bg-red-50 text-red-700 border-red-200',
  Failed: 'bg-red-50 text-red-700 border-red-200',
  Disconnected: 'bg-red-50 text-red-700 border-red-200',
  Rejected: 'bg-red-50 text-red-700 border-red-200',
  'Not Registered': 'bg-slate-100 text-slate-600 border-slate-300',
  Unknown: 'bg-slate-100 text-slate-600 border-slate-300',
  'Live Agent': 'bg-blue-50 text-blue-800 border-blue-200',
  'CSV Import': 'bg-slate-100 text-slate-800 border-slate-300',
  'Demo Simulation': 'bg-amber-50 text-amber-800 border-amber-200',
};

export function StatusBadge({ label }: { label: BadgeVariant }) {
  const classes = VARIANT_CLASSES[label] ?? 'bg-slate-50 text-slate-700 border-slate-200';
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 text-xs font-medium border rounded whitespace-nowrap shrink-0 ${classes}`}
    >
      {label}
    </span>
  );
}
