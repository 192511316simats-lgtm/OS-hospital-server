import path from 'node:path';
import {
  analyzeHistoricalTrend,
  computeConnectionStatus,
  computeServerOverallStatus,
  computeServerTypeCoverage,
  deduplicateHistoryPoints,
  detectNetworkAnomaly,
  evaluateResourceSeverity,
  isSafeServiceName,
  normalizeServiceStatus,
  parseAndValidateCsv,
  round2,
  shouldRecordThresholdAlert,
  summarizeSourcesHealth,
} from '../src/lib/monitoringLogic.ts';
import type {
  ActivityLogRecord,
  DashboardPayload,
  DataSource,
  DemoServiceStatus,
  DetectionType,
  HostMetrics,
  MetricHistoryPoint,
  ProcessRecord,
  ReportSummary,
  ResourceType,
  ServerRecord,
  ServiceRecord,
  Severity,
  TrendInsight,
} from '../src/lib/types.ts';
import {
  claimPendingRecoveryCommands,
  completeRecoveryCommand,
  enqueueRecoveryCommand,
  getActivityLogs,
  getAlertCounts,
  getAlerts,
  getAllServiceStatuses,
  getCsvImportHistory,
  getDatabase,
  getExistingCsvMetricKeys,
  getImportedHistoryForServer,
  getImportedMetricsStats,
  getLatestImportedPerServer,
  getLatestLiveAgentReadings,
  getLiveAgentHistory,
  getLiveAndImportedReportAverages,
  getPersistedConditionSeverity,
  getRegisteredServerById,
  getRegisteredServers,
  getServiceById,
  getSimulatedServers,
  initializeDemoDataset,
  insertActivityLog,
  insertAlert,
  insertLiveAgentReading,
  insertRecoveryHistory,
  recordCsvImportBatch,
  replaceLiveAgentProcesses,
  resetDemoDataset,
  updateRegisteredServerHeartbeat,
  updateServiceStatusById,
  updateSimulatedServerMetrics,
  upsertPersistedConditionSeverity,
  upsertServiceStatus,
} from './database.ts';
import { collectHostMetrics, initializeSystemMonitor } from './systemMonitor.ts';

let latestMonitorHost: HostMetrics | null = null;
const activeDemoTimers = new Map<number, NodeJS.Timeout>();

function recordAlertOnTransition(input: {
  timestamp: string;
  serverId: string;
  serverName: string;
  dataSource: DataSource;
  detectionType: DetectionType;
  resourceType: ResourceType;
  usageValue: string;
  severity: Severity;
  description: string;
}): boolean {
  const prevSeverity = getPersistedConditionSeverity(
    input.serverId,
    input.dataSource,
    input.detectionType,
    input.resourceType,
  );

  if (!shouldRecordThresholdAlert(prevSeverity, input.severity)) {
    upsertPersistedConditionSeverity({
      serverId: input.serverId,
      serverName: input.serverName,
      dataSource: input.dataSource,
      detectionType: input.detectionType,
      resourceType: input.resourceType,
      severity: input.severity,
      updatedAt: input.timestamp,
    });
    return false;
  }

  insertAlert({
    timestamp: input.timestamp,
    serverId: input.serverId,
    serverName: input.serverName,
    dataSource: input.dataSource,
    detectionType: input.detectionType,
    resourceType: input.resourceType,
    usageValue: input.usageValue,
    severity: input.severity,
    description: input.description,
  });

  upsertPersistedConditionSeverity({
    serverId: input.serverId,
    serverName: input.serverName,
    dataSource: input.dataSource,
    detectionType: input.detectionType,
    resourceType: input.resourceType,
    severity: input.severity,
    updatedAt: input.timestamp,
  });

  return true;
}

function analyzeServerTelemetry(params: {
  serverId: string;
  serverName: string;
  dataSource: DataSource;
  timestamp: string;
  cpuUsage: number;
  memoryUsage: number;
  diskUsage: number;
  networkUpload: number;
  networkDownload: number;
  serviceStatus?: DemoServiceStatus;
  serviceName?: string;
  history: MetricHistoryPoint[];
}): void {
  // 1. Threshold Analysis (CPU, Memory, Disk)
  const thresholdChecks: Array<{
    type: 'CPU' | 'Memory' | 'Disk';
    value: number;
  }> = [
    { type: 'CPU', value: params.cpuUsage },
    { type: 'Memory', value: params.memoryUsage },
    { type: 'Disk', value: params.diskUsage },
  ];

  for (const check of thresholdChecks) {
    const nextSeverity = evaluateResourceSeverity(check.type, check.value);
    const usageStr =
      check.type === 'Disk' ? `${check.value.toFixed(2)}%` : `${check.value.toFixed(1)}%`;
    const description =
      nextSeverity === 'Normal'
        ? `[${params.dataSource}] ${check.type} usage on ${params.serverName} returned to normal operating range (${usageStr}).`
        : `[${params.dataSource}] ${check.type} usage on ${params.serverName} crossed ${nextSeverity.toLowerCase()} threshold at ${usageStr}.`;

    const recorded = recordAlertOnTransition({
      timestamp: params.timestamp,
      serverId: params.serverId,
      serverName: params.serverName,
      dataSource: params.dataSource,
      detectionType: 'Threshold Rule',
      resourceType: check.type,
      usageValue: usageStr,
      severity: nextSeverity,
      description,
    });

    if (recorded) {
      insertActivityLog({
        timestamp: params.timestamp,
        eventType: 'Threshold Alert',
        targetName: `${params.serverName} (${params.serverId})`,
        dataSource: params.dataSource,
        severity: nextSeverity,
        description,
        actionTaken: 'Threshold evaluation',
        result: `${nextSeverity} (${usageStr})`,
      });
    }
  }

  // 2. Network Anomaly Detection (on historical series excluding current timestamp)
  const priorHistory = params.history.filter((p) => p.timestamp < params.timestamp);
  const priorNetTotals = priorHistory.map((p) => p.netUploadKbps + p.netDownloadKbps);
  const netResult = detectNetworkAnomaly(
    priorNetTotals,
    params.networkUpload,
    params.networkDownload,
  );
  const netUsageStr = `${netResult.observedTotalKbps.toFixed(1)} KB/s`;
  const netDesc = netResult.isAnomaly
    ? `[${params.dataSource}] ${netResult.reason}`
    : `[${params.dataSource}] Network throughput on ${params.serverName} returned to baseline (${netUsageStr}).`;

  const netRecorded = recordAlertOnTransition({
    timestamp: params.timestamp,
    serverId: params.serverId,
    serverName: params.serverName,
    dataSource: params.dataSource,
    detectionType: 'Network Anomaly',
    resourceType: 'Network',
    usageValue: netUsageStr,
    severity: netResult.severity,
    description: netDesc,
  });

  if (netRecorded) {
    insertActivityLog({
      timestamp: params.timestamp,
      eventType: 'Network Anomaly',
      targetName: `${params.serverName} (${params.serverId})`,
      dataSource: params.dataSource,
      severity: netResult.severity,
      description: netDesc,
      actionTaken: 'Rolling baseline network check',
      result: `${netResult.severity} (${netUsageStr})`,
    });
  }

  // 3. Genuine Historical Trend Analysis (Linear Regression Predictive Warning)
  if (params.dataSource !== 'Demo Simulation' && params.history.length >= 5) {
    const recentWindow = params.history.slice(-10);
    for (const resource of ['CPU', 'Memory', 'Disk'] as const) {
      const series = recentWindow.map((p) => ({
        timestamp: p.timestamp,
        value:
          resource === 'CPU'
            ? p.cpuPercent
            : resource === 'Memory'
              ? p.memoryPercent
              : p.diskPercent,
      }));
      const trend = analyzeHistoricalTrend(series, resource);
      const nextTrendSeverity: Severity = trend.hasTrendWarning ? 'Warning' : 'Normal';
      const trendDesc = trend.hasTrendWarning
        ? `[${params.dataSource}] Predictive trend on ${params.serverName} ${resource}: ${trend.summary}`
        : `[${params.dataSource}] ${resource} growth trend on ${params.serverName} stabilized (${trend.slopePerMin}%/min).`;

      const trendRecorded = recordAlertOnTransition({
        timestamp: params.timestamp,
        serverId: params.serverId,
        serverName: params.serverName,
        dataSource: params.dataSource,
        detectionType: 'Predictive Trend',
        resourceType: resource,
        usageValue: `${trend.slopePerMin >= 0 ? '+' : ''}${trend.slopePerMin}%/min`,
        severity: nextTrendSeverity,
        description: trendDesc,
      });

      if (trendRecorded) {
        insertActivityLog({
          timestamp: params.timestamp,
          eventType: 'Predictive Alert',
          targetName: `${params.serverName} (${params.serverId})`,
          dataSource: params.dataSource,
          severity: nextTrendSeverity,
          description: trendDesc,
          actionTaken: 'Linear regression trend check',
          result: trend.hasTrendWarning
            ? `Projected breach in ~${trend.projectedMinutesToCritical}m`
            : 'Stabilized',
        });
      }
    }
  }

  // 4. Service Failure Detection (when service_status provided, e.g., CSV or Live Agent)
  if (params.serviceStatus) {
    const svcSeverity: Severity =
      params.serviceStatus === 'Failed' || params.serviceStatus === 'Inactive'
        ? 'Critical'
        : params.serviceStatus === 'Degraded' || params.serviceStatus === 'Recovering'
          ? 'Warning'
          : 'Normal';
    const svcLabel = params.serviceName ?? `${params.serverName} Primary Service`;
    const svcDesc =
      svcSeverity === 'Normal'
        ? `[${params.dataSource}] ${svcLabel} on ${params.serverName} reported ${params.serviceStatus}.`
        : `[${params.dataSource}] Service failure/degradation detected for ${svcLabel} on ${params.serverName} (${params.serviceStatus}).`;

    recordAlertOnTransition({
      timestamp: params.timestamp,
      serverId: params.serverId,
      serverName: params.serverName,
      dataSource: params.dataSource,
      detectionType: 'Service Failure',
      resourceType: 'Service',
      usageValue: params.serviceStatus,
      severity: svcSeverity,
      description: svcDesc,
    });
  }
}

export async function initializeMonitoringEngine(): Promise<void> {
  getDatabase();
  await initializeSystemMonitor();
  try {
    latestMonitorHost = await collectHostMetrics();
  } catch {
    latestMonitorHost = null;
  }

  insertActivityLog({
    timestamp: new Date().toISOString(),
    eventType: 'System',
    targetName: 'Central Monitoring Server',
    dataSource: 'System',
    severity: 'Normal',
    description:
      'Hospital server monitoring backend initialized (Live Agent API, CSV Import, Controlled Demo Mode).',
    actionTaken: 'Initialize multi-source telemetry store',
    result: 'Ready',
  });
}

export async function getMonitorHostDiagnostics(): Promise<HostMetrics> {
  latestMonitorHost = await collectHostMetrics();
  return latestMonitorHost;
}

// ============================================================
// METHOD A: LIVE AGENT INGESTION
// ============================================================

export interface AgentMetricsPayload {
  server_id: string;
  timestamp?: string;
  hostname?: string;
  platform?: string;
  uptime_seconds?: number;
  cpu_usage: number;
  memory_usage: number;
  memory_used_mb?: number;
  memory_total_mb?: number;
  disk_usage: number;
  disk_used_gb?: number;
  disk_total_gb?: number;
  network_upload: number;
  network_download: number;
  availability?: string;
  supports_recovery?: boolean;
  processes?: Array<{
    pid: number;
    name: string;
    cpu_percent: number;
    memory_percent: number;
    state?: string;
  }>;
  services?: Array<{
    name: string;
    status: string;
    details?: string;
  }>;
}

export function ingestLiveAgentMetrics(
  serverId: string,
  payload: AgentMetricsPayload,
): {
  ok: boolean;
  duplicate: boolean;
  error?: string;
  pendingCommands: Array<{ commandCode: string; serviceName: string; action: 'restart' | 'start' }>;
} {
  const regServer = getRegisteredServerById(serverId);
  if (!regServer) {
    return { ok: false, duplicate: false, error: 'Server is Not Registered.', pendingCommands: [] };
  }

  const cpuUsage = Number(payload.cpu_usage);
  const memoryUsage = Number(payload.memory_usage);
  const diskUsage = Number(payload.disk_usage);
  const networkUpload = Number(payload.network_upload);
  const networkDownload = Number(payload.network_download);

  if (
    !Number.isFinite(cpuUsage) ||
    cpuUsage < 0 ||
    cpuUsage > 100 ||
    !Number.isFinite(memoryUsage) ||
    memoryUsage < 0 ||
    memoryUsage > 100 ||
    !Number.isFinite(diskUsage) ||
    diskUsage < 0 ||
    diskUsage > 100 ||
    !Number.isFinite(networkUpload) ||
    networkUpload < 0 ||
    !Number.isFinite(networkDownload) ||
    networkDownload < 0
  ) {
    return {
      ok: false,
      duplicate: false,
      error: 'Invalid metric ranges (percentages must be 0-100, network rates >= 0).',
      pendingCommands: [],
    };
  }

  const nowIso = new Date().toISOString();
  const parsedTs = payload.timestamp ? Date.parse(payload.timestamp) : NaN;
  const readingTimestamp = Number.isFinite(parsedTs)
    ? new Date(parsedTs).toISOString()
    : nowIso;

  updateRegisteredServerHeartbeat({
    serverId,
    hostname: typeof payload.hostname === 'string' && payload.hostname.trim() ? payload.hostname.trim() : regServer.hostname ?? regServer.serverName,
    platform: typeof payload.platform === 'string' && payload.platform.trim() ? payload.platform.trim() : regServer.platform ?? 'Unknown OS',
    supportsRecovery: Boolean(payload.supports_recovery),
    lastSeenAt: nowIso,
  });

  const inserted = insertLiveAgentReading({
    serverId,
    timestamp: readingTimestamp,
    cpuUsage: round2(cpuUsage),
    memoryUsage: round2(memoryUsage),
    memoryUsedMb: Math.max(0, Number(payload.memory_used_mb ?? 0) || 0),
    memoryTotalMb: Math.max(0, Number(payload.memory_total_mb ?? 0) || 0),
    diskUsage: round2(diskUsage),
    diskUsedGb: round2(Math.max(0, Number(payload.disk_used_gb ?? 0) || 0)),
    diskTotalGb: round2(Math.max(0, Number(payload.disk_total_gb ?? 0) || 0)),
    networkUpload: round2(networkUpload),
    networkDownload: round2(networkDownload),
    availability: typeof payload.availability === 'string' && payload.availability.trim() ? payload.availability.trim() : 'Online',
    receivedAt: nowIso,
  });

  if (Array.isArray(payload.processes)) {
    const cleanProcs: ProcessRecord[] = [];
    const seenPids = new Set<number>();
    for (const p of payload.processes) {
      const pid = Number(p.pid);
      if (!Number.isInteger(pid) || pid <= 0 || seenPids.has(pid)) continue;
      seenPids.add(pid);
      cleanProcs.push({
        pid,
        name: String(p.name ?? 'unknown').slice(0, 64),
        cpuPercent: round2(Math.max(0, Number(p.cpu_percent) || 0)),
        memoryPercent: round2(Math.max(0, Number(p.memory_percent) || 0)),
        state: String(p.state ?? 'S').slice(0, 12),
      });
    }
    replaceLiveAgentProcesses(serverId, cleanProcs, readingTimestamp);
  }

  let worstServiceStatus: DemoServiceStatus = 'Active';
  if (Array.isArray(payload.services)) {
    const refreshedReg = getRegisteredServerById(serverId)!;
    for (const svc of payload.services) {
      const svcName = String(svc.name ?? '').trim();
      if (!svcName) continue;
      const normStatus = normalizeServiceStatus(String(svc.status ?? 'Unknown')) ?? 'Unknown';
      if (normStatus === 'Failed' || normStatus === 'Inactive') worstServiceStatus = normStatus;
      else if (normStatus === 'Degraded' && worstServiceStatus === 'Active') worstServiceStatus = 'Degraded';

      const canRecover =
        refreshedReg.supportsRecovery &&
        refreshedReg.authorizedRecoveryEnabled &&
        refreshedReg.authorizedServices.includes(svcName) &&
        isSafeServiceName(svcName);

      upsertServiceStatus({
        serverId,
        serverName: regServer.serverName,
        serviceName: svcName,
        dataSource: 'Live Agent',
        status: normStatus,
        recoveryMode: canRecover ? 'Authorized Agent' : 'Manual Only',
        recoveryStatus:
          normStatus === 'Active'
            ? 'Healthy'
            : canRecover
              ? 'Authorized Agent Ready'
              : 'Manual Intervention Required',
        lastChecked: readingTimestamp,
      });

      const svcSeverity: Severity =
        normStatus === 'Failed' || normStatus === 'Inactive'
          ? 'Critical'
          : normStatus === 'Degraded'
            ? 'Warning'
            : 'Normal';

      recordAlertOnTransition({
        timestamp: readingTimestamp,
        serverId,
        serverName: regServer.serverName,
        dataSource: 'Live Agent',
        detectionType: 'Service Failure',
        resourceType: 'Service',
        usageValue: `${svcName}: ${normStatus}`,
        severity: svcSeverity,
        description:
          svcSeverity === 'Normal'
            ? `[Live Agent] Service ${svcName} on ${regServer.serverName} is Active.`
            : `[Live Agent] Service ${svcName} on ${regServer.serverName} reported ${normStatus}.`,
      });
    }
  }

  if (inserted) {
    const history = getLiveAgentHistory(serverId, 20);
    analyzeServerTelemetry({
      serverId,
      serverName: regServer.serverName,
      dataSource: 'Live Agent',
      timestamp: readingTimestamp,
      cpuUsage: round2(cpuUsage),
      memoryUsage: round2(memoryUsage),
      diskUsage: round2(diskUsage),
      networkUpload: round2(networkUpload),
      networkDownload: round2(networkDownload),
      serviceStatus: payload.services?.length ? worstServiceStatus : undefined,
      history,
    });
  }

  const pendingCommands = claimPendingRecoveryCommands(serverId).map((cmd) => ({
    commandCode: cmd.commandCode,
    serviceName: cmd.serviceName,
    action: cmd.action,
  }));

  return { ok: true, duplicate: !inserted, pendingCommands };
}

export function handleAgentCommandResult(input: {
  serverId: string;
  commandCode: string;
  succeeded: boolean;
  resultMessage: string;
}): { ok: boolean; error?: string } {
  const regServer = getRegisteredServerById(input.serverId);
  if (!regServer) {
    return { ok: false, error: 'Registered server not found.' };
  }

  const completed = completeRecoveryCommand(input);
  if (!completed) {
    return { ok: false, error: 'Recovery command code not found for this server.' };
  }

  const now = new Date().toISOString();
  const matchingSvc = getAllServiceStatuses().find(
    (s) =>
      s.serverId === input.serverId &&
      s.dataSource === 'Live Agent' &&
      s.name === completed.serviceName,
  );

  if (matchingSvc) {
    updateServiceStatusById(matchingSvc.id, {
      status: input.succeeded ? 'Active' : 'Failed',
      lastChecked: now,
      recoveryStatus: input.succeeded ? 'Agent Recovery Verified' : 'Agent Recovery Failed',
      failureCount: input.succeeded ? matchingSvc.failureCount : matchingSvc.failureCount + 1,
    });
  }

  insertRecoveryHistory({
    timestamp: now,
    serverId: input.serverId,
    serverName: regServer.serverName,
    serviceName: completed.serviceName,
    dataSource: 'Live Agent',
    recoveryType: 'Authorized Agent Recovery',
    actionTaken: `Agent ${completed.action} (${completed.commandCode})`,
    authorizedBy: 'Administrator + Server Agent',
    result: input.succeeded ? 'Succeeded' : 'Failed',
    details: input.resultMessage,
  });

  insertActivityLog({
    timestamp: now,
    eventType: 'Auto Recovery',
    targetName: `${completed.serviceName} (${regServer.serverName})`,
    dataSource: 'Live Agent',
    severity: input.succeeded ? 'Normal' : 'Critical',
    description: input.resultMessage,
    actionTaken: `Agent recovery command ${completed.commandCode}`,
    result: input.succeeded ? 'Succeeded' : 'Failed',
  });

  if (input.succeeded) {
    upsertPersistedConditionSeverity({
      serverId: input.serverId,
      serverName: regServer.serverName,
      dataSource: 'Live Agent',
      detectionType: 'Service Failure',
      resourceType: 'Service',
      severity: 'Normal',
      updatedAt: now,
    });
  }

  recordAlertOnTransition({
    timestamp: now,
    serverId: input.serverId,
    serverName: regServer.serverName,
    dataSource: 'Live Agent',
    detectionType: 'Service Recovery',
    resourceType: 'Service',
    usageValue: input.succeeded ? 'Active' : 'Failed',
    severity: input.succeeded ? 'Normal' : 'Critical',
    description: `[Live Agent] ${completed.serviceName} recovery on ${regServer.serverName}: ${input.resultMessage}`,
  });

  return { ok: true };
}

// ============================================================
// METHOD B: CSV IMPORT & VALIDATION
// ============================================================

export function importCsvMonitoringData(filename: string, csvText: string) {
  const safeFilename = path.basename(filename || 'upload.csv').slice(0, 120);
  const existingKeys = getExistingCsvMetricKeys();
  const parsed = parseAndValidateCsv(csvText, existingKeys);

  if (!parsed.validFile) {
    return {
      ok: false as const,
      error: parsed.fileError ?? 'Invalid CSV file.',
    };
  }

  const now = new Date().toISOString();
  const status: 'Accepted' | 'Partial' | 'Rejected' =
    parsed.acceptedRows.length === 0
      ? 'Rejected'
      : parsed.rejectedRows.length > 0 || parsed.duplicateRows.length > 0
        ? 'Partial'
        : 'Accepted';

  const errorPreview = parsed.rejectedRows
    .slice(0, 5)
    .map((e) => `Row ${e.rowNumber}: ${e.reason}`)
    .join(' | ');

  const importRecord = recordCsvImportBatch({
    filename: safeFilename,
    uploadedAt: now,
    totalRows: parsed.totalRows,
    acceptedRows: parsed.acceptedRows,
    rejectedCount: parsed.rejectedRows.length,
    duplicateCount: parsed.duplicateRows.length,
    status,
    errorSummary: errorPreview,
  });

  // Analyze accepted rows chronologically per server
  const byServer = new Map<string, typeof parsed.acceptedRows>();
  for (const row of parsed.acceptedRows) {
    const arr = byServer.get(row.serverId) ?? [];
    arr.push(row);
    byServer.set(row.serverId, arr);
  }

  for (const [serverId, rows] of byServer.entries()) {
    rows.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    const fullHistory = getImportedHistoryForServer(serverId, 200);

    for (const row of rows) {
      upsertServiceStatus({
        serverId: row.serverId,
        serverName: row.serverName,
        serviceName: `${row.serverType} Service`,
        dataSource: 'CSV Import',
        status: row.serviceStatus,
        recoveryMode: 'Manual Only',
        recoveryStatus:
          row.serviceStatus === 'Active' ? 'Healthy (Imported)' : 'Imported Failure (Manual Only)',
        lastChecked: row.timestamp,
      });

      const historyUpToRow = fullHistory.filter((h) => h.timestamp <= row.timestamp);
      analyzeServerTelemetry({
        serverId: row.serverId,
        serverName: row.serverName,
        dataSource: 'CSV Import',
        timestamp: row.timestamp,
        cpuUsage: row.cpuUsage,
        memoryUsage: row.memoryUsage,
        diskUsage: row.diskUsage,
        networkUpload: row.networkUpload,
        networkDownload: row.networkDownload,
        serviceStatus: row.serviceStatus,
        serviceName: `${row.serverType} Service`,
        history: historyUpToRow,
      });
    }
  }

  insertActivityLog({
    timestamp: now,
    eventType: 'CSV Import',
    targetName: safeFilename,
    dataSource: 'CSV Import',
    severity: parsed.acceptedRows.length > 0 ? 'Normal' : 'Warning',
    description: `Imported CSV ${safeFilename}: ${parsed.acceptedRows.length} accepted, ${parsed.rejectedRows.length} rejected, ${parsed.duplicateRows.length} duplicates skipped.`,
    actionTaken: 'Validate & import CSV monitoring batch',
    result: status,
  });

  return {
    ok: true as const,
    importRecord,
    acceptedCount: parsed.acceptedRows.length,
    rejectedCount: parsed.rejectedRows.length,
    duplicateCount: parsed.duplicateRows.length,
    rejectedRows: parsed.rejectedRows.slice(0, 25),
    duplicateRows: parsed.duplicateRows.slice(0, 25),
  };
}

// ============================================================
// METHOD C: CONTROLLED DEMO MODE & SERVICE MANAGEMENT
// ============================================================

export function initializeDemoMode(): void {
  initializeDemoDataset();
  insertActivityLog({
    timestamp: new Date().toISOString(),
    eventType: 'System',
    targetName: 'Demo Simulation Mode',
    dataSource: 'Demo Simulation',
    severity: 'Normal',
    description: 'Optional simulated hospital demo servers and demo services initialized.',
    actionTaken: 'Initialize Demo Mode',
    result: 'Initialized (5 simulated nodes)',
  });
}

export function resetDemoMode(): void {
  for (const timer of activeDemoTimers.values()) {
    clearTimeout(timer);
  }
  activeDemoTimers.clear();
  resetDemoDataset();
  insertActivityLog({
    timestamp: new Date().toISOString(),
    eventType: 'System',
    targetName: 'Demo Simulation Mode',
    dataSource: 'Demo Simulation',
    severity: 'Normal',
    description: 'All simulated demo server records, demo services, and demo alerts were cleared.',
    actionTaken: 'Reset Demo Mode',
    result: 'Empty State',
  });
}

export function simulateDemoServerLoad(
  serverName: string,
  mode: 'Normal' | 'Warning' | 'Critical',
): { ok: boolean; message: string } {
  const baselines: Record<string, { cpu: number; mem: number; disk: number; up: number; down: number }> = {
    'Hospital HIS Server (Demo)': { cpu: 38.4, mem: 54.0, disk: 44.5, up: 42.0, down: 96.5 },
    'Laboratory Server (Demo)': { cpu: 34.2, mem: 52.1, disk: 48.0, up: 28.4, down: 64.2 },
    'Pharmacy Server (Demo)': { cpu: 28.4, mem: 46.8, disk: 41.2, up: 18.2, down: 42.5 },
    'Billing Server (Demo)': { cpu: 24.0, mem: 43.5, disk: 37.6, up: 15.6, down: 36.8 },
    'Medical Imaging Server (Demo)': { cpu: 42.6, mem: 61.3, disk: 58.4, up: 84.5, down: 192.4 },
    // Support legacy short names if already in table from earlier turn
    'Laboratory Server': { cpu: 34.2, mem: 52.1, disk: 48.0, up: 28.4, down: 64.2 },
    'Pharmacy Server': { cpu: 28.4, mem: 46.8, disk: 41.2, up: 18.2, down: 42.5 },
    'Billing Server': { cpu: 24.0, mem: 43.5, disk: 37.6, up: 15.6, down: 36.8 },
    'Medical Imaging Server': { cpu: 42.6, mem: 61.3, disk: 58.4, up: 84.5, down: 192.4 },
  };

  const base = baselines[serverName];
  if (!base) {
    return { ok: false, message: 'Unknown simulated demo server.' };
  }

  const nextMetrics =
    mode === 'Normal'
      ? {
          cpuPercent: base.cpu,
          memoryPercent: base.mem,
          diskPercent: base.disk,
          netUploadKbps: base.up,
          netDownloadKbps: base.down,
          simulatedLoadMode: mode,
        }
      : mode === 'Warning'
        ? {
            cpuPercent: 78.5,
            memoryPercent: 81.2,
            diskPercent: base.disk,
            netUploadKbps: round2(base.up * 2.1),
            netDownloadKbps: round2(base.down * 2.4),
            simulatedLoadMode: mode,
          }
        : {
            cpuPercent: 94.8,
            memoryPercent: 92.6,
            diskPercent: 91.4,
            netUploadKbps: round2(base.up * 4.0),
            netDownloadKbps: round2(base.down * 4.2),
            simulatedLoadMode: mode,
          };

  const updated = updateSimulatedServerMetrics(serverName, nextMetrics);
  if (!updated) {
    return { ok: false, message: 'Simulated demo server not found. Initialize Demo Mode first.' };
  }

  const simRow = getSimulatedServers().find((s) => s.name === serverName);
  const serverId =
    simRow?.serverId ?? `DEMO-${serverName.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/-+$/, '')}`;
  const now = new Date().toISOString();

  analyzeServerTelemetry({
    serverId,
    serverName,
    dataSource: 'Demo Simulation',
    timestamp: now,
    cpuUsage: nextMetrics.cpuPercent,
    memoryUsage: nextMetrics.memoryPercent,
    diskUsage: nextMetrics.diskPercent,
    networkUpload: nextMetrics.netUploadKbps,
    networkDownload: nextMetrics.netDownloadKbps,
    history: [],
  });

  insertActivityLog({
    timestamp: now,
    eventType: 'Monitoring',
    targetName: serverName,
    dataSource: 'Demo Simulation',
    severity: mode,
    description: `[SIMULATED] Demo profile set to ${mode} on ${serverName}.`,
    actionTaken: `Apply simulated ${mode} load`,
    result: `CPU ${nextMetrics.cpuPercent}%, Mem ${nextMetrics.memoryPercent}%`,
  });

  return { ok: true, message: `${serverName} (SIMULATED) set to ${mode}.` };
}

export type ServiceAction =
  | 'start'
  | 'stop'
  | 'restart'
  | 'crash'
  | 'manual_recover'
  | 'toggle_auto_recovery'
  | 'toggle_failure_mode'
  | 'authorized_recover';

function scheduleSimulatedRecovery(service: ServiceRecord): void {
  const existing = activeDemoTimers.get(service.id);
  if (existing) clearTimeout(existing);

  const detectedAt = new Date().toISOString();
  recordAlertOnTransition({
    timestamp: detectedAt,
    serverId: service.serverId,
    serverName: service.serverName,
    dataSource: 'Demo Simulation',
    detectionType: 'Service Failure',
    resourceType: 'Service',
    usageValue: 'Inactive',
    severity: 'Critical',
    description: `[SIMULATED] ${service.name} became unexpectedly inactive on ${service.serverName}.`,
  });

  if (!service.autoRecoveryEnabled) {
    updateServiceStatusById(service.id, {
      status: 'Inactive',
      lastChecked: detectedAt,
      recoveryStatus: 'Manual Intervention Required',
      failureCount: service.failureCount + 1,
    });
    return;
  }

  updateServiceStatusById(service.id, {
    status: 'Recovering',
    lastChecked: detectedAt,
    recoveryStatus: 'Auto-Restarting (Simulated)...',
  });

  const timer = setTimeout(() => {
    activeDemoTimers.delete(service.id);
    const current = getServiceById(service.id);
    if (!current) return;

    const verifiedAt = new Date().toISOString();
    if (current.simulateFailureNext) {
      updateServiceStatusById(current.id, {
        status: 'Failed',
        lastChecked: verifiedAt,
        recoveryStatus: 'Simulated Recovery Failed',
        failureCount: current.failureCount + 1,
      });

      const failDesc = `[SIMULATED] Automatic restart failed for ${current.name}. Manual recovery required.`;
      recordAlertOnTransition({
        timestamp: verifiedAt,
        serverId: current.serverId,
        serverName: current.serverName,
        dataSource: 'Demo Simulation',
        detectionType: 'Service Recovery',
        resourceType: 'Service',
        usageValue: 'Failed',
        severity: 'Critical',
        description: failDesc,
      });

      insertRecoveryHistory({
        timestamp: verifiedAt,
        serverId: current.serverId,
        serverName: current.serverName,
        serviceName: current.name,
        dataSource: 'Demo Simulation',
        recoveryType: 'Simulated Recovery',
        actionTaken: 'Auto-restart attempt (Simulated Failure Mode)',
        authorizedBy: 'Demo Scheduler',
        result: 'Failed',
        details: failDesc,
      });
    } else {
      updateServiceStatusById(current.id, {
        status: 'Active',
        lastChecked: verifiedAt,
        recoveryStatus: 'Auto-Recovered (Simulated)',
      });

      const okDesc = `[SIMULATED] ${current.name} automatically restarted and verified active.`;
      upsertPersistedConditionSeverity({
        serverId: current.serverId,
        serverName: current.serverName,
        dataSource: 'Demo Simulation',
        detectionType: 'Service Failure',
        resourceType: 'Service',
        severity: 'Normal',
        updatedAt: verifiedAt,
      });
      recordAlertOnTransition({
        timestamp: verifiedAt,
        serverId: current.serverId,
        serverName: current.serverName,
        dataSource: 'Demo Simulation',
        detectionType: 'Service Recovery',
        resourceType: 'Service',
        usageValue: 'Active',
        severity: 'Normal',
        description: okDesc,
      });

      insertRecoveryHistory({
        timestamp: verifiedAt,
        serverId: current.serverId,
        serverName: current.serverName,
        serviceName: current.name,
        dataSource: 'Demo Simulation',
        recoveryType: 'Simulated Recovery',
        actionTaken: 'Auto-restart & verify (Simulated)',
        authorizedBy: 'Demo Scheduler',
        result: 'Succeeded',
        details: okDesc,
      });
    }
  }, 1400);

  activeDemoTimers.set(service.id, timer);
}

export function performServiceActionById(
  serviceId: number,
  action: ServiceAction,
): { ok: boolean; statusCode?: number; service?: ServiceRecord; message: string } {
  const svc = getServiceById(serviceId);
  if (!svc) {
    return { ok: false, statusCode: 404, message: 'Service record not found.' };
  }

  const now = new Date().toISOString();

  // Actual authorized recovery for Live Agent services
  if (action === 'authorized_recover') {
    if (svc.dataSource !== 'Live Agent') {
      return {
        ok: false,
        statusCode: 400,
        message: 'Authorized agent recovery applies only to registered Live Agent services.',
      };
    }

    const reg = getRegisteredServerById(svc.serverId);
    if (!reg || reg.connectionStatus !== 'Connected') {
      return {
        ok: false,
        statusCode: 409,
        message: 'Actual recovery blocked: Server agent is currently Disconnected.',
      };
    }
    if (!reg.supportsRecovery) {
      return {
        ok: false,
        statusCode: 403,
        message: 'Actual recovery blocked: Remote agent has not enabled --allow-recovery.',
      };
    }
    if (!reg.authorizedRecoveryEnabled || !reg.authorizedServices.includes(svc.name) || !isSafeServiceName(svc.name)) {
      return {
        ok: false,
        statusCode: 403,
        message: `Actual recovery blocked: Service "${svc.name}" is not explicitly authorized by administrator allowlist.`,
      };
    }

    const cmd = enqueueRecoveryCommand({
      serverId: svc.serverId,
      serviceName: svc.name,
      action: 'restart',
    });

    updateServiceStatusById(svc.id, {
      status: 'Recovering',
      lastChecked: now,
      recoveryStatus: `Queued ${cmd.commandCode} for Agent`,
    });

    insertActivityLog({
      timestamp: now,
      eventType: 'Service Control',
      targetName: `${svc.name} (${svc.serverName})`,
      dataSource: 'Live Agent',
      severity: 'Warning',
      description: `Administrator queued authorized recovery command ${cmd.commandCode} for ${svc.name}.`,
      actionTaken: 'Queue Authorized Agent Recovery',
      result: 'Pending Agent Poll',
    });

    return {
      ok: true,
      service: getServiceById(svc.id) ?? undefined,
      message: `Queued authorized recovery command ${cmd.commandCode} for ${svc.name}. Waiting for agent execution.`,
    };
  }

  // Simulated demo actions are strictly confined to Demo Simulation records
  if (svc.dataSource !== 'Demo Simulation') {
    return {
      ok: false,
      statusCode: 403,
      message:
        svc.dataSource === 'CSV Import'
          ? 'CSV Import service records are historical snapshots and cannot be mutated.'
          : 'Live Agent services cannot be altered with simulated start/stop/crash actions.',
    };
  }

  if (action === 'start' || action === 'restart') {
    const timer = activeDemoTimers.get(svc.id);
    if (timer) {
      clearTimeout(timer);
      activeDemoTimers.delete(svc.id);
    }
    updateServiceStatusById(svc.id, {
      status: 'Active',
      lastChecked: now,
      recoveryStatus: action === 'start' ? 'Healthy (Simulated)' : 'Manual Restart (Simulated)',
      simulateFailureNext: false,
    });
    upsertPersistedConditionSeverity({
      serverId: svc.serverId,
      serverName: svc.serverName,
      dataSource: 'Demo Simulation',
      detectionType: 'Service Failure',
      resourceType: 'Service',
      severity: 'Normal',
      updatedAt: now,
    });
    insertActivityLog({
      timestamp: now,
      eventType: 'Service Control',
      targetName: svc.name,
      dataSource: 'Demo Simulation',
      severity: 'Normal',
      description: `[SIMULATED] ${svc.name} ${action === 'start' ? 'started' : 'restarted'} by operator.`,
      actionTaken: `${action} (Simulated)`,
      result: 'Active',
    });
    return {
      ok: true,
      service: getServiceById(svc.id) ?? undefined,
      message: `${svc.name} (SIMULATED) ${action === 'start' ? 'started' : 'restarted'}.`,
    };
  }

  if (action === 'stop') {
    const timer = activeDemoTimers.get(svc.id);
    if (timer) {
      clearTimeout(timer);
      activeDemoTimers.delete(svc.id);
    }
    updateServiceStatusById(svc.id, {
      status: 'Inactive',
      lastChecked: now,
      recoveryStatus: 'Manual Stop (Simulated)',
    });
    recordAlertOnTransition({
      timestamp: now,
      serverId: svc.serverId,
      serverName: svc.serverName,
      dataSource: 'Demo Simulation',
      detectionType: 'Service Failure',
      resourceType: 'Service',
      usageValue: 'Inactive',
      severity: 'Warning',
      description: `[SIMULATED] ${svc.name} was manually stopped on ${svc.serverName}.`,
    });
    return {
      ok: true,
      service: getServiceById(svc.id) ?? undefined,
      message: `${svc.name} (SIMULATED) stopped.`,
    };
  }

  if (action === 'crash') {
    updateServiceStatusById(svc.id, {
      status: 'Inactive',
      lastChecked: now,
      recoveryStatus: 'Inactive Detected (Simulated)',
    });
    scheduleSimulatedRecovery(svc);
    return {
      ok: true,
      service: getServiceById(svc.id) ?? undefined,
      message: `Simulated crash triggered for ${svc.name}.`,
    };
  }

  if (action === 'manual_recover') {
    const timer = activeDemoTimers.get(svc.id);
    if (timer) {
      clearTimeout(timer);
      activeDemoTimers.delete(svc.id);
    }
    updateServiceStatusById(svc.id, {
      status: 'Active',
      lastChecked: now,
      recoveryStatus: 'Manual Recovery Succeeded (Simulated)',
      simulateFailureNext: false,
    });
    upsertPersistedConditionSeverity({
      serverId: svc.serverId,
      serverName: svc.serverName,
      dataSource: 'Demo Simulation',
      detectionType: 'Service Failure',
      resourceType: 'Service',
      severity: 'Normal',
      updatedAt: now,
    });
    recordAlertOnTransition({
      timestamp: now,
      serverId: svc.serverId,
      serverName: svc.serverName,
      dataSource: 'Demo Simulation',
      detectionType: 'Service Recovery',
      resourceType: 'Service',
      usageValue: 'Active',
      severity: 'Normal',
      description: `[SIMULATED] ${svc.name} restored via Manual Recovery.`,
    });
    insertRecoveryHistory({
      timestamp: now,
      serverId: svc.serverId,
      serverName: svc.serverName,
      serviceName: svc.name,
      dataSource: 'Demo Simulation',
      recoveryType: 'Manual Recovery',
      actionTaken: 'Operator Manual Recovery (Simulated)',
      authorizedBy: 'Operator',
      result: 'Succeeded',
      details: `[SIMULATED] Manual recovery restored ${svc.name} to Active.`,
    });
    return {
      ok: true,
      service: getServiceById(svc.id) ?? undefined,
      message: `${svc.name} (SIMULATED) restored via manual recovery.`,
    };
  }

  if (action === 'toggle_auto_recovery') {
    const nextVal = !svc.autoRecoveryEnabled;
    updateServiceStatusById(svc.id, { autoRecoveryEnabled: nextVal, lastChecked: now });
    return {
      ok: true,
      service: getServiceById(svc.id) ?? undefined,
      message: `Auto-recovery ${nextVal ? 'enabled' : 'disabled'} for ${svc.name} (SIMULATED).`,
    };
  }

  if (action === 'toggle_failure_mode') {
    const nextVal = !svc.simulateFailureNext;
    updateServiceStatusById(svc.id, { simulateFailureNext: nextVal, lastChecked: now });
    return {
      ok: true,
      service: getServiceById(svc.id) ?? undefined,
      message: `Simulated failure mode ${nextVal ? 'armed' : 'cleared'} for ${svc.name}.`,
    };
  }

  return { ok: false, statusCode: 400, message: 'Unsupported action.' };
}

// ============================================================
// PAYLOAD AGGREGATORS (STRICTLY SEPARATED BY DATA SOURCE)
// ============================================================

export async function getDashboardPayload(): Promise<DashboardPayload> {
  const registeredServers = getRegisteredServers();
  const serverTypeCoverage = computeServerTypeCoverage(registeredServers);
  const latestLiveMap = getLatestLiveAgentReadings();
  const services = getAllServiceStatuses();

  const liveServers: ServerRecord[] = registeredServers.map((reg) => {
    const latest = latestLiveMap.get(reg.serverId);
    const linkedServices = services.filter(
      (s) => s.serverId === reg.serverId && s.dataSource === 'Live Agent',
    );
    const worstSvcStatus: DemoServiceStatus = linkedServices.some(
      (s) => s.status === 'Failed' || s.status === 'Inactive',
    )
      ? 'Failed'
      : linkedServices.some((s) => s.status === 'Degraded' || s.status === 'Recovering')
        ? 'Degraded'
        : linkedServices.length > 0
          ? linkedServices[0].status
          : 'Unknown';

    const connStatus = computeConnectionStatus(reg.lastSeenAt);
    const status =
      connStatus === 'Disconnected'
        ? 'Disconnected'
        : latest
          ? computeServerOverallStatus(
              latest.cpuUsage,
              latest.memoryUsage,
              latest.diskUsage,
              worstSvcStatus,
            )
          : 'Active';

    return {
      serverId: reg.serverId,
      name: reg.serverName,
      serverType: reg.serverType,
      role: reg.hostname ? `${reg.serverType} (${reg.hostname})` : reg.serverType,
      dataSource: 'Live Agent',
      connectionStatus: connStatus,
      cpuPercent: latest?.cpuUsage ?? 0,
      memoryPercent: latest?.memoryUsage ?? 0,
      diskPercent: latest?.diskUsage ?? 0,
      netUploadKbps: latest?.networkUpload ?? 0,
      netDownloadKbps: latest?.networkDownload ?? 0,
      status,
      linkedService: linkedServices.map((s) => s.name).join(', ') || 'None reported',
      linkedServiceStatus: worstSvcStatus,
      lastUpdated: latest?.timestamp ?? reg.lastSeenAt ?? reg.createdAt,
    };
  });

  const liveHistoryByServer: Record<string, MetricHistoryPoint[]> = {};
  for (const reg of registeredServers) {
    liveHistoryByServer[reg.serverId] = deduplicateHistoryPoints(
      getLiveAgentHistory(reg.serverId, 40),
    );
  }

  const latestImported = getLatestImportedPerServer();
  const importedServers: ServerRecord[] = latestImported.map((row) => ({
    serverId: row.serverId,
    name: row.serverName,
    serverType: row.serverType,
    role: `${row.serverType} (CSV Snapshot)`,
    dataSource: 'CSV Import',
    connectionStatus: 'Not Registered',
    cpuPercent: row.cpuUsage,
    memoryPercent: row.memoryUsage,
    diskPercent: row.diskUsage,
    netUploadKbps: row.networkUpload,
    netDownloadKbps: row.networkDownload,
    status: computeServerOverallStatus(
      row.cpuUsage,
      row.memoryUsage,
      row.diskUsage,
      row.serviceStatus,
    ),
    linkedService: `${row.serverType} Service`,
    linkedServiceStatus: row.serviceStatus,
    lastUpdated: row.timestamp,
  }));

  const importedHistoryByServer: Record<string, MetricHistoryPoint[]> = {};
  for (const imp of importedServers) {
    importedHistoryByServer[imp.serverId] = deduplicateHistoryPoints(
      getImportedHistoryForServer(imp.serverId, 40),
    );
  }

  const recentImportedRecords = getLatestImportedPerServer();
  const importedStats = getImportedMetricsStats();

  const simRows = getSimulatedServers();
  const demoServers: ServerRecord[] = simRows.map((row) => {
    const linkedSvc = services.find(
      (s) => s.dataSource === 'Demo Simulation' && s.name === row.linkedService,
    );
    const svcStatus = linkedSvc?.status ?? 'Active';
    return {
      serverId: row.serverId,
      name: row.name,
      serverType: row.role,
      role: `${row.role} [SIMULATED]`,
      dataSource: 'Demo Simulation',
      connectionStatus: 'Not Registered',
      cpuPercent: row.cpuPercent,
      memoryPercent: row.memoryPercent,
      diskPercent: row.diskPercent,
      netUploadKbps: row.netUploadKbps,
      netDownloadKbps: row.netDownloadKbps,
      status: computeServerOverallStatus(
        row.cpuPercent,
        row.memoryPercent,
        row.diskPercent,
        svcStatus,
      ),
      linkedService: row.linkedService,
      linkedServiceStatus: svcStatus,
      simulatedLoadMode: row.simulatedLoadMode,
      lastUpdated: row.updatedAt,
    };
  });

  // Compute genuine trend insights for Live Agent & CSV Import servers with >= 5 points
  const trendInsights: TrendInsight[] = [];
  const collectTrendsFor = (
    serversList: ServerRecord[],
    histMap: Record<string, MetricHistoryPoint[]>,
    source: DataSource,
  ) => {
    for (const srv of serversList) {
      const pts = histMap[srv.serverId] ?? [];
      if (pts.length < 5) continue;
      for (const resType of ['CPU', 'Memory', 'Disk'] as const) {
        const resSeries = pts.slice(-10).map((p) => ({
          timestamp: p.timestamp,
          value:
            resType === 'CPU'
              ? p.cpuPercent
              : resType === 'Memory'
                ? p.memoryPercent
                : p.diskPercent,
        }));
        const analysis = analyzeHistoricalTrend(resSeries, resType);
        const latestVal = resSeries[resSeries.length - 1]?.value ?? 0;
        if (analysis.hasTrendWarning || Math.abs(analysis.slopePerMin) >= 0.5) {
          trendInsights.push({
            serverId: srv.serverId,
            serverName: srv.name,
            dataSource: source,
            resourceType: resType,
            currentValue: latestVal,
            ...analysis,
          });
        }
      }
    }
  };
  collectTrendsFor(liveServers, liveHistoryByServer, 'Live Agent');
  collectTrendsFor(importedServers, importedHistoryByServer, 'CSV Import');

  const summary = summarizeSourcesHealth({
    registeredServers,
    liveServers,
    importedServers,
    importedRecordsCount: importedStats.totalCount,
    importedLatestTimestamp: importedStats.latestTimestamp,
    demoServers,
  });

  const recentAlerts = getAlerts({ limit: 8 });
  const alertCounts = getAlertCounts();
  const failedServicesCount = services.filter(
    (s) => s.status === 'Failed' || s.status === 'Inactive',
  ).length;
  const monitorHost = latestMonitorHost ?? (await getMonitorHostDiagnostics());

  return {
    summary,
    serverTypeCoverage,
    registeredServers,
    liveServers,
    liveHistoryByServer,
    importedServers,
    importedHistoryByServer,
    recentImportedRecords,
    demoServers,
    recentAlerts,
    alertCounts,
    services,
    trendInsights,
    failedServicesCount,
    monitorHost,
  };
}

export async function getReportSummary(): Promise<ReportSummary> {
  const dash = await getDashboardPayload();
  const { liveAverages, importedAverages } = getLiveAndImportedReportAverages();
  const recentLogs: ActivityLogRecord[] = getActivityLogs({ limit: 25 });

  const actualServices = dash.services.filter((s) => s.dataSource !== 'Demo Simulation');
  const demoServices = dash.services.filter((s) => s.dataSource === 'Demo Simulation');

  const db = getDatabase();
  const totalRecoveriesLogged = (
    db.prepare(`SELECT COUNT(*) AS c FROM recovery_history`).get() as { c: number }
  ).c;

  return {
    generatedAt: new Date().toISOString(),
    summary: dash.summary,
    liveAveragesByServer: liveAverages,
    importedAveragesByServer: importedAverages,
    alertCounts: dash.alertCounts,
    serviceStats: {
      actualTotal: actualServices.length,
      actualActive: actualServices.filter((s) => s.status === 'Active').length,
      actualFailed: actualServices.filter((s) => s.status === 'Failed' || s.status === 'Inactive').length,
      demoTotal: demoServices.length,
      demoActive: demoServices.filter((s) => s.status === 'Active').length,
      demoFailed: demoServices.filter((s) => s.status === 'Failed' || s.status === 'Inactive').length,
      totalRecoveriesLogged,
    },
    recentLogs,
  };
}
