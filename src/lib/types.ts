export type Severity = 'Normal' | 'Warning' | 'Critical';

export type DataSource = 'Live Agent' | 'CSV Import' | 'Demo Simulation';

export type DetectionType =
  | 'Threshold Rule'
  | 'Predictive Trend'
  | 'Network Anomaly'
  | 'Service Failure'
  | 'Service Recovery';

export type ResourceType = 'CPU' | 'Memory' | 'Disk' | 'Network' | 'Service';

export type ServerHealthStatus = 'Active' | 'Warning' | 'Critical' | 'Disconnected';

export type ConnectionStatus = 'Connected' | 'Disconnected' | 'Not Registered';

export type DemoServiceStatus = 'Active' | 'Inactive' | 'Recovering' | 'Failed' | 'Degraded' | 'Unknown';

export type EventType =
  | 'Monitoring'
  | 'Threshold Alert'
  | 'Predictive Alert'
  | 'Network Anomaly'
  | 'Service Control'
  | 'Auto Recovery'
  | 'CSV Import'
  | 'Registration'
  | 'System';

export const HOSPITAL_SERVER_TYPES = [
  'Hospital Information System (HIS) Server',
  'Laboratory Server',
  'Pharmacy Server',
  'Billing Server',
  'Medical Imaging Server',
] as const;

export type HospitalServerType = (typeof HOSPITAL_SERVER_TYPES)[number];

export interface RegisteredServerRecord {
  serverId: string;
  serverName: string;
  serverType: HospitalServerType;
  tokenPrefix: string;
  connectionStatus: 'Connected' | 'Disconnected';
  supportsRecovery: boolean;
  authorizedRecoveryEnabled: boolean;
  authorizedServices: string[];
  hostname: string | null;
  platform: string | null;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface ServerTypeCoverage {
  serverType: HospitalServerType;
  registeredCount: number;
  connectedCount: number;
  status: ConnectionStatus;
}

export interface LiveAgentReading {
  id: number;
  serverId: string;
  serverName: string;
  serverType: HospitalServerType;
  timestamp: string;
  cpuUsage: number;
  memoryUsage: number;
  memoryUsedMb: number;
  memoryTotalMb: number;
  diskUsage: number;
  diskUsedGb: number;
  diskTotalGb: number;
  networkUpload: number;
  networkDownload: number;
  availability: string;
  receivedAt: string;
  dataSource: 'Live Agent';
}

export interface ImportedMetricRecord {
  id: number;
  importId: number;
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
  importedAt: string;
  dataSource: 'CSV Import';
}

export interface CsvImportHistoryRecord {
  id: number;
  importCode: string;
  filename: string;
  uploadedAt: string;
  totalRows: number;
  acceptedRows: number;
  rejectedRows: number;
  duplicateRows: number;
  status: 'Accepted' | 'Partial' | 'Rejected';
  errorSummary: string;
}

export interface HostMetrics {
  timestamp: string;
  hostname: string;
  platform: string;
  uptimeSeconds: number;
  cpuCores: number;
  cpuModel: string;
  loadAverage1m: number;
  cpuPercent: number;
  memoryPercent: number;
  memoryUsedMb: number;
  memoryAvailableMb: number;
  memoryTotalMb: number;
  diskPercent: number;
  diskUsedGb: number;
  diskFreeGb: number;
  diskTotalGb: number;
  netUploadKbps: number;
  netDownloadKbps: number;
}

export interface ServerRecord {
  serverId: string;
  name: string;
  serverType: string;
  role: string;
  dataSource: DataSource;
  connectionStatus: ConnectionStatus;
  cpuPercent: number;
  memoryPercent: number;
  diskPercent: number;
  netUploadKbps: number;
  netDownloadKbps: number;
  status: ServerHealthStatus;
  linkedService: string;
  linkedServiceStatus: DemoServiceStatus;
  simulatedLoadMode?: 'Normal' | 'Warning' | 'Critical';
  lastUpdated: string;
}

export interface ProcessRecord {
  pid: number;
  name: string;
  cpuPercent: number;
  memoryPercent: number;
  state: string;
}

export interface AlertRecord {
  id: number;
  alertCode: string;
  timestamp: string;
  serverId: string;
  serverName: string;
  dataSource: DataSource;
  detectionType: DetectionType;
  resourceType: ResourceType;
  usageValue: string;
  severity: Severity;
  description: string;
  acknowledged: boolean;
}

export interface ActiveConditionRecord {
  serverId: string;
  serverName: string;
  dataSource: DataSource;
  detectionType: DetectionType;
  resourceType: ResourceType;
  severity: Severity;
  updatedAt: string;
}

export interface ServiceRecord {
  id: number;
  serverId: string;
  serverName: string;
  name: string;
  dataSource: DataSource;
  status: DemoServiceStatus;
  recoveryMode: 'Authorized Agent' | 'Simulated Only' | 'Manual Only';
  lastChecked: string;
  recoveryStatus: string;
  autoRecoveryEnabled: boolean;
  simulateFailureNext: boolean;
  failureCount: number;
  canTriggerActualRecovery: boolean;
}

export interface RecoveryHistoryRecord {
  id: number;
  recoveryCode: string;
  timestamp: string;
  serverId: string;
  serverName: string;
  serviceName: string;
  dataSource: DataSource;
  recoveryType: 'Simulated Recovery' | 'Authorized Agent Recovery' | 'Manual Recovery';
  actionTaken: string;
  authorizedBy: string;
  result: string;
  details: string;
}

export interface ActivityLogRecord {
  id: number;
  logCode: string;
  timestamp: string;
  eventType: EventType;
  targetName: string;
  dataSource: DataSource | 'System';
  severity: Severity;
  description: string;
  actionTaken: string;
  result: string;
}

export interface MetricHistoryPoint {
  id: number;
  timestamp: string;
  cpuPercent: number;
  memoryPercent: number;
  diskPercent: number;
  netUploadKbps: number;
  netDownloadKbps: number;
}

export interface SourceSeparatedSummary {
  registeredServersCount: number;
  connectedLiveAgentsCount: number;
  disconnectedLiveAgentsCount: number;
  liveHealthyCount: number;
  liveWarningCount: number;
  liveCriticalCount: number;
  importedServersCount: number;
  importedRecordsCount: number;
  importedLatestTimestamp: string | null;
  demoEnabled: boolean;
  demoServersCount: number;
  demoActiveCount: number;
  demoWarningCount: number;
  demoCriticalCount: number;
}

export interface AlertCounts {
  total: number;
  unread: number;
  normal: number;
  warning: number;
  critical: number;
  bySource: {
    liveAgent: number;
    csvImport: number;
    demoSimulation: number;
  };
}

export interface TrendInsight {
  serverId: string;
  serverName: string;
  dataSource: DataSource;
  resourceType: 'CPU' | 'Memory' | 'Disk';
  currentValue: number;
  slopePerMin: number;
  rSquared: number;
  projectedMinutesToCritical: number | null;
  hasTrendWarning: boolean;
  summary: string;
}

export interface DashboardPayload {
  summary: SourceSeparatedSummary;
  serverTypeCoverage: ServerTypeCoverage[];
  registeredServers: RegisteredServerRecord[];
  liveServers: ServerRecord[];
  liveHistoryByServer: Record<string, MetricHistoryPoint[]>;
  importedServers: ServerRecord[];
  importedHistoryByServer: Record<string, MetricHistoryPoint[]>;
  recentImportedRecords: ImportedMetricRecord[];
  demoServers: ServerRecord[];
  recentAlerts: AlertRecord[];
  alertCounts: AlertCounts;
  services: ServiceRecord[];
  trendInsights: TrendInsight[];
  failedServicesCount: number;
  monitorHost: HostMetrics;
}

export interface ReportSummary {
  generatedAt: string;
  summary: SourceSeparatedSummary;
  liveAveragesByServer: Array<{
    serverId: string;
    serverName: string;
    sampleCount: number;
    avgCpu: number;
    avgMemory: number;
    avgDisk: number;
    avgNetDown: number;
    avgNetUp: number;
  }>;
  importedAveragesByServer: Array<{
    serverId: string;
    serverName: string;
    sampleCount: number;
    avgCpu: number;
    avgMemory: number;
    avgDisk: number;
    avgNetDown: number;
    avgNetUp: number;
  }>;
  alertCounts: AlertCounts;
  serviceStats: {
    actualTotal: number;
    actualActive: number;
    actualFailed: number;
    demoTotal: number;
    demoActive: number;
    demoFailed: number;
    totalRecoveriesLogged: number;
  };
  recentLogs: ActivityLogRecord[];
}
