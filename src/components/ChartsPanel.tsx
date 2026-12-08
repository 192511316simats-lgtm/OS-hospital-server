import {
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Legend,
  LinearScale,
  LineElement,
  PointElement,
  Title,
  Tooltip,
  type ChartOptions,
} from 'chart.js';
import { Bar, Line } from 'react-chartjs-2';
import { formatShortTime } from '../lib/formatters';
import { deduplicateHistoryPoints } from '../lib/monitoringLogic';
import type { DataSource, MetricHistoryPoint } from '../lib/types';

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Title,
  Tooltip,
  Legend,
);

interface ChartsPanelProps {
  serverName: string;
  dataSource: DataSource;
  history: MetricHistoryPoint[];
  latestDiskPercent: number;
}

const baseLineOptions: ChartOptions<'line'> = {
  responsive: true,
  maintainAspectRatio: false,
  animation: { duration: 0 },
  interaction: { mode: 'index', intersect: false },
  plugins: {
    legend: {
      display: true,
      position: 'top',
      align: 'end',
      labels: {
        boxWidth: 10,
        boxHeight: 10,
        color: '#334155',
        font: { family: 'Public Sans, sans-serif', size: 12 },
      },
    },
  },
  scales: {
    x: {
      grid: { color: '#f1f5f9' },
      ticks: { color: '#64748b', maxTicksLimit: 7, font: { size: 11 } },
    },
    y: {
      beginAtZero: true,
      min: 0,
      grid: { color: '#f1f5f9' },
      ticks: { color: '#64748b', font: { size: 11 } },
    },
  },
};

function EmptyChartState({ title, source }: { title: string; source: DataSource }) {
  return (
    <div className="h-56 flex flex-col items-center justify-center text-center px-4 bg-slate-50/50 border border-dashed border-slate-200 rounded">
      <p className="text-sm font-medium text-slate-700">{title}</p>
      <p className="text-xs text-slate-500 mt-1 max-w-xs">
        Waiting for at least 2 distinct stored samples from {source} to render historical trends.
      </p>
    </div>
  );
}

export function ChartsPanel({
  serverName,
  dataSource,
  history,
  latestDiskPercent,
}: ChartsPanelProps) {
  const uniqueHistory = deduplicateHistoryPoints(history);
  const hasHistory = uniqueHistory.length >= 2;
  const labels = uniqueHistory.map((point) => formatShortTime(point.timestamp));
  const latest = uniqueHistory[uniqueHistory.length - 1];

  const cpuChartData = {
    labels,
    datasets: [
      {
        label: 'CPU Usage (%)',
        data: uniqueHistory.map((p) => p.cpuPercent),
        borderColor: '#1d4ed8',
        backgroundColor: '#1d4ed8',
        borderWidth: 2,
        pointRadius: 2,
        tension: 0,
      },
    ],
  };

  const memoryChartData = {
    labels,
    datasets: [
      {
        label: 'Memory Usage (%)',
        data: uniqueHistory.map((p) => p.memoryPercent),
        borderColor: '#0f172a',
        backgroundColor: '#0f172a',
        borderWidth: 2,
        pointRadius: 2,
        tension: 0,
      },
    ],
  };

  const networkChartData = {
    labels,
    datasets: [
      {
        label: 'Download (KB/s)',
        data: uniqueHistory.map((p) => p.netDownloadKbps),
        borderColor: '#2563eb',
        backgroundColor: '#2563eb',
        borderWidth: 2,
        pointRadius: 2,
        tension: 0,
      },
      {
        label: 'Upload (KB/s)',
        data: uniqueHistory.map((p) => p.netUploadKbps),
        borderColor: '#64748b',
        backgroundColor: '#64748b',
        borderWidth: 2,
        pointRadius: 2,
        tension: 0,
      },
    ],
  };

  const diskPct = latest ? latest.diskPercent : latestDiskPercent;
  const diskChartData = {
    labels: ['Used (%)', 'Available (%)'],
    datasets: [
      {
        label: `${serverName} Disk Allocation`,
        data: [diskPct, Math.max(0, Number((100 - diskPct).toFixed(2)))],
        backgroundColor: ['#1d4ed8', '#cbd5e1'],
        borderColor: ['#1e40af', '#94a3b8'],
        borderWidth: 1,
        barThickness: 42,
      },
    ],
  };

  const percentLineOptions: ChartOptions<'line'> = {
    ...baseLineOptions,
    scales: {
      ...baseLineOptions.scales,
      y: {
        beginAtZero: true,
        min: 0,
        suggestedMax: 100,
        grid: { color: '#f1f5f9' },
        ticks: {
          color: '#64748b',
          font: { size: 11 },
          callback: (value) => `${value}%`,
        },
      },
    },
  };

  const diskBarOptions: ChartOptions<'bar'> = {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 0 },
    plugins: { legend: { display: false } },
    scales: {
      x: { grid: { display: false }, ticks: { color: '#334155', font: { size: 12 } } },
      y: {
        beginAtZero: true,
        max: 100,
        grid: { color: '#f1f5f9' },
        ticks: {
          color: '#64748b',
          font: { size: 11 },
          callback: (value) => `${value}%`,
        },
      },
    },
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div className="bg-white border border-slate-200 rounded-md p-4">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              CPU Usage History — {serverName}
            </h3>
            <p className="text-xs text-slate-500">Source: {dataSource}</p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-600">
            {uniqueHistory.length} samples
          </span>
        </div>
        {hasHistory ? (
          <div className="h-56" data-testid="chart-cpu-history">
            <Line data={cpuChartData} options={percentLineOptions} />
          </div>
        ) : (
          <EmptyChartState title="CPU Usage History" source={dataSource} />
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-md p-4">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Memory Usage History — {serverName}
            </h3>
            <p className="text-xs text-slate-500">Source: {dataSource}</p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-600">
            {latest ? `${latest.memoryPercent.toFixed(1)}% latest` : '—'}
          </span>
        </div>
        {hasHistory ? (
          <div className="h-56" data-testid="chart-memory-history">
            <Line data={memoryChartData} options={percentLineOptions} />
          </div>
        ) : (
          <EmptyChartState title="Memory Usage History" source={dataSource} />
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-md p-4">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Disk Usage Breakdown — {serverName}
            </h3>
            <p className="text-xs text-slate-500">Source: {dataSource}</p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-600">
            {diskPct.toFixed(2)}% used
          </span>
        </div>
        <div className="h-56" data-testid="chart-disk-usage">
          <Bar data={diskChartData} options={diskBarOptions} />
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-md p-4">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Network Traffic History — {serverName}
            </h3>
            <p className="text-xs text-slate-500">Source: {dataSource}</p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-600">
            {latest
              ? `Down ${latest.netDownloadKbps.toFixed(1)} · Up ${latest.netUploadKbps.toFixed(1)} KB/s`
              : '—'}
          </span>
        </div>
        {hasHistory ? (
          <div className="h-56" data-testid="chart-network-traffic">
            <Line data={networkChartData} options={baseLineOptions} />
          </div>
        ) : (
          <EmptyChartState title="Network Traffic History" source={dataSource} />
        )}
      </div>
    </div>
  );
}
