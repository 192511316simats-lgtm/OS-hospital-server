import {
  HOSPITAL_SERVER_TYPES,
  type ActivityLogRecord,
  type DemoServiceStatus,
  type HospitalServerType,
  type MetricHistoryPoint,
  type ProcessRecord,
  type RegisteredServerRecord,
  type ResourceType,
  type ServerHealthStatus,
  type ServerRecord,
  type ServerTypeCoverage,
  type Severity,
  type SourceSeparatedSummary,
} from './types.ts';

export interface CpuCounterSnapshot {
  idle: number;
  total: number;
}

export interface NetworkCounterSnapshot {
  rxBytes: number;
  txBytes: number;
  timestampMs: number;
}

export interface MeminfoParsed {
  totalMb: number;
  availableMb: number;
  usedMb: number;
  memoryPercent: number;
}

export const THRESHOLDS = {
  CPU: { warning: 70, critical: 90 },
  Memory: { warning: 75, critical: 90 },
  Disk: { warning: 80, critical: 90 },
} as const;

export const AGENT_STALE_MS = 20_000;

export const REQUIRED_CSV_COLUMNS = [
  'server_id',
  'server_name',
  'server_type',
  'timestamp',
  'cpu_usage',
  'memory_usage',
  'disk_usage',
  'network_upload',
  'network_download',
  'service_status',
] as const;

const PROTECTED_SYSTEM_SERVICES = new Set([
  'init',
  'systemd',
  'systemd-journald',
  'systemd-udevd',
  'sshd',
  'ssh',
  'dbus',
  'kernel',
  'launchd',
  'wininit',
  'csrss',
  'lsass',
  'services',
  'smss',
]);

export function round1(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function isSafeServiceName(name: string): boolean {
  const trimmed = name.trim();
  if (!/^[a-zA-Z0-9_.-]{2,64}$/.test(trimmed)) return false;
  return !PROTECTED_SYSTEM_SERVICES.has(trimmed.toLowerCase());
}

export function normalizeServerType(raw: string): HospitalServerType | null {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  for (const canonical of HOSPITAL_SERVER_TYPES) {
    if (canonical.toLowerCase() === cleaned) return canonical;
  }
  if (cleaned === 'his' || cleaned === 'his server' || cleaned === 'hospital his server') {
    return 'Hospital Information System (HIS) Server';
  }
  if (cleaned === 'lab' || cleaned === 'lab server') {
    return 'Laboratory Server';
  }
  if (cleaned === 'pharmacy') return 'Pharmacy Server';
  if (cleaned === 'billing') return 'Billing Server';
  if (cleaned === 'imaging' || cleaned === 'pacs server' || cleaned === 'radiology server') {
    return 'Medical Imaging Server';
  }
  return null;
}

export function normalizeServiceStatus(raw: string): DemoServiceStatus | null {
  const cleaned = raw.trim().toLowerCase();
  switch (cleaned) {
    case 'active':
    case 'running':
    case 'up':
    case 'healthy':
      return 'Active';
    case 'inactive':
    case 'stopped':
    case 'down':
      return 'Inactive';
    case 'failed':
    case 'error':
    case 'crashed':
      return 'Failed';
    case 'recovering':
    case 'restarting':
      return 'Recovering';
    case 'degraded':
    case 'warning':
      return 'Degraded';
    case 'unknown':
      return 'Unknown';
    default:
      return null;
  }
}

export function evaluateResourceSeverity(
  resourceType: Exclude<ResourceType, 'Service' | 'Network'>,
  usagePercent: number,
): Severity {
  const safeVal = Number.isFinite(usagePercent) ? usagePercent : 0;
  const limits = THRESHOLDS[resourceType];
  if (safeVal >= limits.critical) return 'Critical';
  if (safeVal >= limits.warning) return 'Warning';
  return 'Normal';
}

export function computeServerOverallStatus(
  cpuPercent: number,
  memoryPercent: number,
  diskPercent: number,
  serviceStatus: DemoServiceStatus = 'Active',
): Exclude<ServerHealthStatus, 'Disconnected'> {
  const severities: Severity[] = [
    evaluateResourceSeverity('CPU', cpuPercent),
    evaluateResourceSeverity('Memory', memoryPercent),
    evaluateResourceSeverity('Disk', diskPercent),
  ];

  if (
    severities.includes('Critical') ||
    serviceStatus === 'Failed' ||
    serviceStatus === 'Inactive'
  ) {
    return 'Critical';
  }
  if (
    severities.includes('Warning') ||
    serviceStatus === 'Recovering' ||
    serviceStatus === 'Degraded'
  ) {
    return 'Warning';
  }
  return 'Active';
}

export function computeConnectionStatus(
  lastSeenAt: string | null,
  nowMs = Date.now(),
  staleMs = AGENT_STALE_MS,
): 'Connected' | 'Disconnected' {
  if (!lastSeenAt) return 'Disconnected';
  const lastMs = Date.parse(lastSeenAt);
  if (!Number.isFinite(lastMs)) return 'Disconnected';
  return nowMs - lastMs <= staleMs ? 'Connected' : 'Disconnected';
}

export function computeServerTypeCoverage(
  registeredServers: Pick<RegisteredServerRecord, 'serverType' | 'connectionStatus'>[],
): ServerTypeCoverage[] {
  return HOSPITAL_SERVER_TYPES.map((serverType) => {
    const matches = registeredServers.filter((s) => s.serverType === serverType);
    const connectedCount = matches.filter((s) => s.connectionStatus === 'Connected').length;
    const status =
      matches.length === 0
        ? 'Not Registered'
        : connectedCount > 0
          ? 'Connected'
          : 'Disconnected';
    return {
      serverType,
      registeredCount: matches.length,
      connectedCount,
      status,
    };
  });
}

export function detectNetworkAnomaly(
  priorTotalsKbps: number[],
  currentUploadKbps: number,
  currentDownloadKbps: number,
): {
  isAnomaly: boolean;
  severity: Severity;
  baselineMeanKbps: number;
  observedTotalKbps: number;
  reason: string;
} {
  const observedTotalKbps = round2(Math.max(0, currentUploadKbps) + Math.max(0, currentDownloadKbps));

  if (observedTotalKbps >= 51200) {
    return {
      isAnomaly: true,
      severity: 'Critical',
      baselineMeanKbps: priorTotalsKbps.length
        ? round2(priorTotalsKbps.reduce((a, b) => a + b, 0) / priorTotalsKbps.length)
        : 0,
      observedTotalKbps,
      reason: `High network bandwidth saturation detected (${observedTotalKbps.toFixed(1)} KB/s combined throughput >= 50 MB/s).`,
    };
  }

  if (priorTotalsKbps.length < 5) {
    return {
      isAnomaly: false,
      severity: 'Normal',
      baselineMeanKbps: priorTotalsKbps.length
        ? round2(priorTotalsKbps.reduce((a, b) => a + b, 0) / priorTotalsKbps.length)
        : 0,
      observedTotalKbps,
      reason: 'Within baseline',
    };
  }

  const mean = priorTotalsKbps.reduce((a, b) => a + b, 0) / priorTotalsKbps.length;
  const variance =
    priorTotalsKbps.reduce((acc, val) => acc + (val - mean) ** 2, 0) / priorTotalsKbps.length;
  const stdDev = Math.sqrt(variance);
  const dynamicThreshold = Math.max(500, mean + 3 * Math.max(stdDev, 25));

  if (observedTotalKbps > dynamicThreshold && observedTotalKbps > mean * 2.5) {
    const severity: Severity =
      observedTotalKbps >= 5000 && observedTotalKbps > mean * 5 ? 'Critical' : 'Warning';
    return {
      isAnomaly: true,
      severity,
      baselineMeanKbps: round2(mean),
      observedTotalKbps,
      reason: `Network throughput spike (${observedTotalKbps.toFixed(1)} KB/s) exceeded 3-sigma rolling baseline (${round2(mean)} KB/s).`,
    };
  }

  return {
    isAnomaly: false,
    severity: 'Normal',
    baselineMeanKbps: round2(mean),
    observedTotalKbps,
    reason: 'Within baseline',
  };
}

export function analyzeHistoricalTrend(
  points: Array<{ timestamp: string; value: number }>,
  resourceType: 'CPU' | 'Memory' | 'Disk',
): {
  hasTrendWarning: boolean;
  slopePerMin: number;
  rSquared: number;
  projectedMinutesToCritical: number | null;
  summary: string;
} {
  const criticalThreshold = THRESHOLDS[resourceType].critical;

  if (points.length < 5) {
    return {
      hasTrendWarning: false,
      slopePerMin: 0,
      rSquared: 0,
      projectedMinutesToCritical: null,
      summary: 'Insufficient samples (minimum 5 chronological readings required).',
    };
  }

  const sorted = [...points]
    .map((p) => ({ ms: Date.parse(p.timestamp), value: p.value }))
    .filter((p) => Number.isFinite(p.ms) && Number.isFinite(p.value))
    .sort((a, b) => a.ms - b.ms);

  if (sorted.length < 5) {
    return {
      hasTrendWarning: false,
      slopePerMin: 0,
      rSquared: 0,
      projectedMinutesToCritical: null,
      summary: 'Insufficient valid timestamps for linear regression.',
    };
  }

  const startMs = sorted[0].ms;
  const spanMinutes = (sorted[sorted.length - 1].ms - startMs) / 60000;
  if (spanMinutes < 0.1) {
    return {
      hasTrendWarning: false,
      slopePerMin: 0,
      rSquared: 0,
      projectedMinutesToCritical: null,
      summary: 'Sampling window too short for trend projection.',
    };
  }

  const xs = sorted.map((p) => (p.ms - startMs) / 60000);
  const ys = sorted.map((p) => p.value);
  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;

  let ssXX = 0;
  let ssXY = 0;
  let ssYY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    ssXX += dx * dx;
    ssXY += dx * dy;
    ssYY += dy * dy;
  }

  if (ssXX === 0) {
    return {
      hasTrendWarning: false,
      slopePerMin: 0,
      rSquared: 0,
      projectedMinutesToCritical: null,
      summary: 'Flat time series.',
    };
  }

  const slope = ssXY / ssXX;
  const rSquared = ssYY === 0 ? 0 : Math.min(1, Math.max(0, (ssXY * ssXY) / (ssXX * ssYY)));
  const latestValue = ys[ys.length - 1];

  if (latestValue >= criticalThreshold) {
    return {
      hasTrendWarning: false,
      slopePerMin: round2(slope),
      rSquared: round2(rSquared),
      projectedMinutesToCritical: 0,
      summary: `Already at or above critical threshold (${latestValue.toFixed(1)}%).`,
    };
  }

  const projectedMinutes = slope > 0 ? round1((criticalThreshold - latestValue) / slope) : null;

  if (
    slope >= 1.5 &&
    rSquared >= 0.65 &&
    projectedMinutes !== null &&
    projectedMinutes > 0 &&
    projectedMinutes <= 30
  ) {
    return {
      hasTrendWarning: true,
      slopePerMin: round2(slope),
      rSquared: round2(rSquared),
      projectedMinutesToCritical: projectedMinutes,
      summary: `Sustained upward slope (+${round2(slope)}%/min, R²=${round2(rSquared)}) projects ${criticalThreshold}% critical breach in ~${projectedMinutes} min.`,
    };
  }

  return {
    hasTrendWarning: false,
    slopePerMin: round2(slope),
    rSquared: round2(rSquared),
    projectedMinutesToCritical: projectedMinutes !== null && projectedMinutes > 0 ? projectedMinutes : null,
    summary:
      slope > 0
        ? `Gradual slope (+${round2(slope)}%/min, R²=${round2(rSquared)}); no imminent 30m critical breach.`
        : `Stable or decreasing trend (${round2(slope)}%/min).`,
  };
}

export interface ValidCsvMetricRow {
  rowNumber: number;
  serverId: string;
  serverName: string;
  serverType: HospitalServerType;
  timestamp: string;
  cpuUsage: number;
  memoryUsage: number;
  diskUsage: number;
  networkUpload: number;
  networkDownload: number;
  serviceStatus: DemoServiceStatus;
}

export interface CsvParseResult {
  validFile: boolean;
  fileError?: string;
  totalRows: number;
  acceptedRows: ValidCsvMetricRow[];
  rejectedRows: Array<{ rowNumber: number; reason: string }>;
  duplicateRows: Array<{ rowNumber: number; serverId: string; timestamp: string }>;
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function parseAndValidateCsv(
  csvText: string,
  existingKeys: Set<string>,
): CsvParseResult {
  const normalized = csvText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = normalized.split('\n').filter((l) => l.trim().length > 0);

  if (rawLines.length < 2) {
    return {
      validFile: false,
      fileError: 'CSV file must contain a header row and at least one monitoring data row.',
      totalRows: 0,
      acceptedRows: [],
      rejectedRows: [],
      duplicateRows: [],
    };
  }

  const headers = splitCsvLine(rawLines[0]).map((h) => h.toLowerCase());
  const missingCols = REQUIRED_CSV_COLUMNS.filter((col) => !headers.includes(col));
  if (missingCols.length > 0) {
    return {
      validFile: false,
      fileError: `Missing required CSV columns: ${missingCols.join(', ')}.`,
      totalRows: 0,
      acceptedRows: [],
      rejectedRows: [],
      duplicateRows: [],
    };
  }

  const colIndex = new Map<string, number>();
  headers.forEach((h, idx) => {
    if (!colIndex.has(h)) colIndex.set(h, idx);
  });

  const acceptedRows: ValidCsvMetricRow[] = [];
  const rejectedRows: Array<{ rowNumber: number; reason: string }> = [];
  const duplicateRows: Array<{ rowNumber: number; serverId: string; timestamp: string }> = [];
  const seenKeys = new Set(existingKeys);

  for (let i = 1; i < rawLines.length; i++) {
    const rowNumber = i + 1;
    const cells = splitCsvLine(rawLines[i]);
    if (cells.length !== headers.length) {
      rejectedRows.push({
        rowNumber,
        reason: `Column count mismatch (expected ${headers.length}, got ${cells.length}).`,
      });
      continue;
    }

    const getVal = (col: (typeof REQUIRED_CSV_COLUMNS)[number]) =>
      cells[colIndex.get(col) ?? -1] ?? '';

    const serverId = getVal('server_id');
    const serverName = getVal('server_name');
    const serverTypeRaw = getVal('server_type');
    const timestampRaw = getVal('timestamp');
    const cpuRaw = getVal('cpu_usage');
    const memRaw = getVal('memory_usage');
    const diskRaw = getVal('disk_usage');
    const netUpRaw = getVal('network_upload');
    const netDownRaw = getVal('network_download');
    const serviceStatusRaw = getVal('service_status');

    if (!/^[a-zA-Z0-9_-]{2,64}$/.test(serverId)) {
      rejectedRows.push({
        rowNumber,
        reason: 'Invalid server_id (must be 2-64 alphanumeric, underscore, or hyphen characters).',
      });
      continue;
    }
    if (serverName.length < 2 || serverName.length > 120) {
      rejectedRows.push({ rowNumber, reason: 'Invalid server_name length.' });
      continue;
    }

    const serverType = normalizeServerType(serverTypeRaw);
    if (!serverType) {
      rejectedRows.push({
        rowNumber,
        reason: `Unsupported server_type "${serverTypeRaw}".`,
      });
      continue;
    }

    const parsedDate = Date.parse(timestampRaw);
    if (!timestampRaw || !Number.isFinite(parsedDate)) {
      rejectedRows.push({
        rowNumber,
        reason: `Invalid timestamp "${timestampRaw}" (ISO-8601 required).`,
      });
      continue;
    }
    const isoTimestamp = new Date(parsedDate).toISOString();

    const cpuUsage = Number(cpuRaw);
    const memoryUsage = Number(memRaw);
    const diskUsage = Number(diskRaw);
    const networkUpload = Number(netUpRaw);
    const networkDownload = Number(netDownRaw);

    if (
      !Number.isFinite(cpuUsage) ||
      cpuUsage < 0 ||
      cpuUsage > 100 ||
      !Number.isFinite(memoryUsage) ||
      memoryUsage < 0 ||
      memoryUsage > 100 ||
      !Number.isFinite(diskUsage) ||
      diskUsage < 0 ||
      diskUsage > 100
    ) {
      rejectedRows.push({
        rowNumber,
        reason: 'CPU, Memory, and Disk usages must be numbers between 0 and 100.',
      });
      continue;
    }

    if (
      !Number.isFinite(networkUpload) ||
      networkUpload < 0 ||
      !Number.isFinite(networkDownload) ||
      networkDownload < 0
    ) {
      rejectedRows.push({
        rowNumber,
        reason: 'Network upload and download values must be non-negative numbers.',
      });
      continue;
    }

    const serviceStatus = normalizeServiceStatus(serviceStatusRaw);
    if (!serviceStatus) {
      rejectedRows.push({
        rowNumber,
        reason: `Invalid service_status "${serviceStatusRaw}".`,
      });
      continue;
    }

    const dedupKey = `${serverId}::${isoTimestamp}::CSV Import`;
    if (seenKeys.has(dedupKey)) {
      duplicateRows.push({ rowNumber, serverId, timestamp: isoTimestamp });
      continue;
    }
    seenKeys.add(dedupKey);

    acceptedRows.push({
      rowNumber,
      serverId,
      serverName,
      serverType,
      timestamp: isoTimestamp,
      cpuUsage: round2(cpuUsage),
      memoryUsage: round2(memoryUsage),
      diskUsage: round2(diskUsage),
      networkUpload: round2(networkUpload),
      networkDownload: round2(networkDownload),
      serviceStatus,
    });
  }

  return {
    validFile: true,
    totalRows: rawLines.length - 1,
    acceptedRows,
    rejectedRows,
    duplicateRows,
  };
}

export function summarizeSourcesHealth(params: {
  registeredServers: RegisteredServerRecord[];
  liveServers: ServerRecord[];
  importedServers: ServerRecord[];
  importedRecordsCount: number;
  importedLatestTimestamp: string | null;
  demoServers: ServerRecord[];
}): SourceSeparatedSummary {
  const connectedLiveAgentsCount = params.registeredServers.filter(
    (s) => s.connectionStatus === 'Connected',
  ).length;
  const disconnectedLiveAgentsCount = params.registeredServers.length - connectedLiveAgentsCount;

  const liveHealthyCount = params.liveServers.filter(
    (s) => s.connectionStatus === 'Connected' && s.status === 'Active',
  ).length;
  const liveWarningCount = params.liveServers.filter(
    (s) => s.connectionStatus === 'Connected' && s.status === 'Warning',
  ).length;
  const liveCriticalCount = params.liveServers.filter(
    (s) => s.connectionStatus === 'Connected' && s.status === 'Critical',
  ).length;

  const demoActiveCount = params.demoServers.filter((s) => s.status === 'Active').length;
  const demoWarningCount = params.demoServers.filter((s) => s.status === 'Warning').length;
  const demoCriticalCount = params.demoServers.filter((s) => s.status === 'Critical').length;

  return {
    registeredServersCount: params.registeredServers.length,
    connectedLiveAgentsCount,
    disconnectedLiveAgentsCount,
    liveHealthyCount,
    liveWarningCount,
    liveCriticalCount,
    importedServersCount: params.importedServers.length,
    importedRecordsCount: params.importedRecordsCount,
    importedLatestTimestamp: params.importedLatestTimestamp,
    demoEnabled: params.demoServers.length > 0,
    demoServersCount: params.demoServers.length,
    demoActiveCount,
    demoWarningCount,
    demoCriticalCount,
  };
}

export function computeDiskStatsFromStatfs(stat: {
  bsize: number;
  blocks: number;
  bfree: number;
  bavail: number;
}): {
  diskPercent: number;
  diskUsedGb: number;
  diskFreeGb: number;
  diskTotalGb: number;
} {
  const bsize = Number(stat.bsize);
  const totalBytes = Math.max(0, Number(stat.blocks) * bsize);
  const freeBytes = Math.max(0, Number(stat.bfree) * bsize);
  const availBytes = Math.max(0, Number(stat.bavail) * bsize);
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const gb = 1024 * 1024 * 1024;
  const diskTotalGb = round2(totalBytes / gb);
  const diskUsedGb = round2(usedBytes / gb);
  const diskFreeGb = round2(availBytes / gb);
  const diskPercent =
    totalBytes > 0 ? round2(Math.min(100, Math.max(0, (usedBytes / totalBytes) * 100))) : 0;
  return { diskPercent, diskUsedGb, diskFreeGb, diskTotalGb };
}

export function shouldRecordThresholdAlert(
  previousSeverity: Severity | undefined,
  nextSeverity: Severity,
): boolean {
  if (previousSeverity === undefined) {
    return nextSeverity !== 'Normal';
  }
  return previousSeverity !== nextSeverity;
}

export function shouldPersistHistoryPoint(
  lastPoint: Pick<MetricHistoryPoint, 'timestamp'> | null,
  current: { timestamp: string },
  minIntervalMs = 2500,
): boolean {
  if (!lastPoint) return true;
  if (lastPoint.timestamp === current.timestamp) return false;

  const prevMs = Date.parse(lastPoint.timestamp);
  const currMs = Date.parse(current.timestamp);
  if (Number.isFinite(prevMs) && Number.isFinite(currMs)) {
    if (currMs <= prevMs) return false;
    if (currMs - prevMs < minIntervalMs) return false;
  }

  return true;
}

export function deduplicateHistoryPoints(
  points: MetricHistoryPoint[],
): MetricHistoryPoint[] {
  const seenTimestamps = new Set<string>();
  const sorted = [...points].sort((a, b) => {
    const aMs = Date.parse(a.timestamp);
    const bMs = Date.parse(b.timestamp);
    if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
      return aMs - bMs;
    }
    return a.id - b.id;
  });

  const result: MetricHistoryPoint[] = [];
  for (const point of sorted) {
    if (!point.timestamp || seenTimestamps.has(point.timestamp)) continue;
    seenTimestamps.add(point.timestamp);
    result.push(point);
  }

  return result;
}

export function parseProcStatSnapshot(procStatText: string): CpuCounterSnapshot {
  const firstLine = procStatText
    .split('\n')
    .find((line) => line.startsWith('cpu '));
  if (!firstLine) {
    return { idle: 0, total: 0 };
  }
  const parts = firstLine.trim().split(/\s+/).slice(1).map(Number);
  const idle = (parts[3] ?? 0) + (parts[4] ?? 0);
  const total = parts.reduce((acc, n) => acc + (Number.isFinite(n) ? n : 0), 0);
  return { idle, total };
}

export function computeCpuDeltaPercent(
  prev: CpuCounterSnapshot,
  curr: CpuCounterSnapshot,
): number {
  const totalDelta = curr.total - prev.total;
  const idleDelta = curr.idle - prev.idle;
  if (totalDelta <= 0) return 0;
  const busy = Math.max(0, totalDelta - idleDelta);
  return round1(Math.min(100, Math.max(0, (busy / totalDelta) * 100)));
}

export function parseProcMeminfo(meminfoText: string): MeminfoParsed | null {
  const values: Record<string, number> = {};
  for (const line of meminfoText.split('\n')) {
    const match = line.match(/^(\w+):\s+(\d+)\s+kB/);
    if (match) {
      values[match[1]] = Number(match[2]);
    }
  }
  const totalKb = values.MemTotal;
  if (!totalKb || totalKb <= 0) return null;
  const availableKb =
    values.MemAvailable ??
    (values.MemFree ?? 0) + (values.Buffers ?? 0) + (values.Cached ?? 0);
  const usedKb = Math.max(0, totalKb - availableKb);
  const totalMb = Math.round(totalKb / 1024);
  const availableMb = Math.round(availableKb / 1024);
  const usedMb = Math.max(0, totalMb - availableMb);
  const memoryPercent = round1(Math.min(100, Math.max(0, (usedKb / totalKb) * 100)));
  return { totalMb, availableMb, usedMb, memoryPercent };
}

export function parseProcNetDev(
  netDevText: string,
  timestampMs: number,
): NetworkCounterSnapshot {
  let rxBytes = 0;
  let txBytes = 0;

  for (const rawLine of netDevText.split('\n')) {
    const colonIndex = rawLine.indexOf(':');
    if (colonIndex === -1) continue;
    const iface = rawLine.slice(0, colonIndex).trim();
    if (!iface || iface === 'lo') continue;
    const fields = rawLine
      .slice(colonIndex + 1)
      .trim()
      .split(/\s+/)
      .map(Number);
    if (fields.length >= 9) {
      rxBytes += Number.isFinite(fields[0]) ? fields[0] : 0;
      txBytes += Number.isFinite(fields[8]) ? fields[8] : 0;
    }
  }

  return { rxBytes, txBytes, timestampMs };
}

export function computeNetworkRatesKbps(
  prev: NetworkCounterSnapshot,
  curr: NetworkCounterSnapshot,
): { downloadKbps: number; uploadKbps: number } {
  const elapsedSeconds = (curr.timestampMs - prev.timestampMs) / 1000;
  if (elapsedSeconds <= 0.05) {
    return { downloadKbps: 0, uploadKbps: 0 };
  }
  const rxDelta = Math.max(0, curr.rxBytes - prev.rxBytes);
  const txDelta = Math.max(0, curr.txBytes - prev.txBytes);
  return {
    downloadKbps: round2(rxDelta / 1024 / elapsedSeconds),
    uploadKbps: round2(txDelta / 1024 / elapsedSeconds),
  };
}

export function parsePsOutput(psText: string): ProcessRecord[] {
  const byPid = new Map<number, ProcessRecord>();

  for (const rawLine of psText.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)(?:\s+(\S+))?/);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!Number.isInteger(pid) || pid <= 0 || byPid.has(pid)) continue;
    const name = match[2];
    const cpuPercent = round1(Number(match[3]));
    const memoryPercent = round1(Number(match[4]));
    const state = match[5] ?? 'S';

    byPid.set(pid, {
      pid,
      name,
      cpuPercent,
      memoryPercent,
      state,
    });
  }

  return Array.from(byPid.values());
}

export function formatNetworkRate(kbps: number): string {
  if (!Number.isFinite(kbps) || kbps < 0) return '0.0 KB/s';
  if (kbps >= 1024) {
    return `${(kbps / 1024).toFixed(2)} MB/s`;
  }
  return `${kbps.toFixed(1)} KB/s`;
}

export function formatUptime(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '0m';
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function escapeCsvCell(raw: string | number | boolean | null | undefined): string {
  const str = String(raw ?? '');
  const safe = /^[=+\-@]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildActivityLogsCsv(logs: ActivityLogRecord[]): string {
  const headers = [
    'Log ID',
    'Timestamp',
    'Event Type',
    'Server / Service',
    'Data Source',
    'Severity',
    'Description',
    'Action Taken',
    'Result',
  ];
  const rows = logs.map((log) =>
    [
      log.logCode,
      log.timestamp,
      log.eventType,
      log.targetName,
      log.dataSource,
      log.severity,
      log.description,
      log.actionTaken,
      log.result,
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  return [headers.join(','), ...rows].join('\r\n');
}
