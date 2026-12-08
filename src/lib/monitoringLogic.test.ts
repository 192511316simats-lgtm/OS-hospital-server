import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeHistoricalTrend,
  buildActivityLogsCsv,
  computeConnectionStatus,
  computeCpuDeltaPercent,
  computeDiskStatsFromStatfs,
  computeNetworkRatesKbps,
  computeServerOverallStatus,
  computeServerTypeCoverage,
  deduplicateHistoryPoints,
  detectNetworkAnomaly,
  evaluateResourceSeverity,
  formatNetworkRate,
  isSafeServiceName,
  normalizeServerType,
  normalizeServiceStatus,
  parseAndValidateCsv,
  parseProcMeminfo,
  parseProcNetDev,
  parseProcStatSnapshot,
  parsePsOutput,
  shouldPersistHistoryPoint,
  shouldRecordThresholdAlert,
  summarizeSourcesHealth,
} from './monitoringLogic.ts';

test('evaluateResourceSeverity applies exact CPU, Memory, and Disk thresholds', () => {
  assert.equal(evaluateResourceSeverity('CPU', 69.9), 'Normal');
  assert.equal(evaluateResourceSeverity('CPU', 70), 'Warning');
  assert.equal(evaluateResourceSeverity('CPU', 89.9), 'Warning');
  assert.equal(evaluateResourceSeverity('CPU', 90), 'Critical');

  assert.equal(evaluateResourceSeverity('Memory', 74.9), 'Normal');
  assert.equal(evaluateResourceSeverity('Memory', 75), 'Warning');
  assert.equal(evaluateResourceSeverity('Memory', 89.9), 'Warning');
  assert.equal(evaluateResourceSeverity('Memory', 90), 'Critical');

  assert.equal(evaluateResourceSeverity('Disk', 79.9), 'Normal');
  assert.equal(evaluateResourceSeverity('Disk', 80), 'Warning');
  assert.equal(evaluateResourceSeverity('Disk', 89.9), 'Warning');
  assert.equal(evaluateResourceSeverity('Disk', 90), 'Critical');
});

test('shouldRecordThresholdAlert prevents duplicate alerts on unchanged conditions', () => {
  assert.equal(shouldRecordThresholdAlert(undefined, 'Normal'), false);
  assert.equal(shouldRecordThresholdAlert(undefined, 'Warning'), true);
  assert.equal(shouldRecordThresholdAlert('Warning', 'Warning'), false);
  assert.equal(shouldRecordThresholdAlert('Warning', 'Critical'), true);
  assert.equal(shouldRecordThresholdAlert('Critical', 'Critical'), false);
  assert.equal(shouldRecordThresholdAlert('Critical', 'Normal'), true);
  assert.equal(shouldRecordThresholdAlert('Normal', 'Normal'), false);
});

test('server type normalization, service safety allowlist, and connection status work accurately', () => {
  assert.equal(
    normalizeServerType('his'),
    'Hospital Information System (HIS) Server',
  );
  assert.equal(normalizeServerType('Pharmacy Server'), 'Pharmacy Server');
  assert.equal(normalizeServerType('Unknown Node'), null);

  assert.equal(normalizeServiceStatus('running'), 'Active');
  assert.equal(normalizeServiceStatus('crashed'), 'Failed');
  assert.equal(normalizeServiceStatus('nonsense'), null);

  assert.equal(isSafeServiceName('hospital-his'), true);
  assert.equal(isSafeServiceName('sshd'), false);
  assert.equal(isSafeServiceName('systemd'), false);
  assert.equal(isSafeServiceName('bad;cmd'), false);

  const now = Date.parse('2026-12-02T12:00:30.000Z');
  assert.equal(computeConnectionStatus(null, now), 'Disconnected');
  assert.equal(computeConnectionStatus('2026-12-02T12:00:20.000Z', now), 'Connected');
  assert.equal(computeConnectionStatus('2026-12-02T12:00:00.000Z', now), 'Disconnected');

  const coverage = computeServerTypeCoverage([
    { serverType: 'Pharmacy Server', connectionStatus: 'Connected' },
    { serverType: 'Billing Server', connectionStatus: 'Disconnected' },
  ]);
  assert.equal(coverage.length, 5);
  assert.equal(coverage.find((c) => c.serverType === 'Pharmacy Server')?.status, 'Connected');
  assert.equal(coverage.find((c) => c.serverType === 'Billing Server')?.status, 'Disconnected');
  assert.equal(coverage.find((c) => c.serverType === 'Laboratory Server')?.status, 'Not Registered');
});

test('detectNetworkAnomaly distinguishes baseline traffic from 3-sigma spikes and saturation', () => {
  const baseline = [100, 110, 95, 105, 112, 98];
  const normal = detectNetworkAnomaly(baseline, 40, 75);
  assert.equal(normal.isAnomaly, false);
  assert.equal(normal.severity, 'Normal');

  const spike = detectNetworkAnomaly(baseline, 800, 1400);
  assert.equal(spike.isAnomaly, true);
  assert.equal(spike.severity, 'Warning');

  const saturated = detectNetworkAnomaly(baseline, 20000, 35000);
  assert.equal(saturated.isAnomaly, true);
  assert.equal(saturated.severity, 'Critical');
});

test('analyzeHistoricalTrend detects genuine linear upward trends and ignores flat series', () => {
  const rising = [
    { timestamp: '2026-12-02T10:00:00Z', value: 40 },
    { timestamp: '2026-12-02T10:01:00Z', value: 46 },
    { timestamp: '2026-12-02T10:02:00Z', value: 52 },
    { timestamp: '2026-12-02T10:03:00Z', value: 58 },
    { timestamp: '2026-12-02T10:04:00Z', value: 64 },
  ];
  const risingResult = analyzeHistoricalTrend(rising, 'CPU');
  assert.equal(risingResult.hasTrendWarning, true);
  assert.equal(risingResult.slopePerMin, 6);
  assert.equal(risingResult.rSquared, 1);
  assert.ok((risingResult.projectedMinutesToCritical ?? 99) < 10);

  const flat = rising.map((p) => ({ timestamp: p.timestamp, value: 42 }));
  const flatResult = analyzeHistoricalTrend(flat, 'CPU');
  assert.equal(flatResult.hasTrendWarning, false);
});

test('parseAndValidateCsv accepts valid rows, skips duplicates, and rejects malformed rows', () => {
  const csv = [
    'server_id,server_name,server_type,timestamp,cpu_usage,memory_usage,disk_usage,network_upload,network_download,service_status',
    'SRV-HIS-01,Primary HIS,Hospital Information System (HIS) Server,2026-12-02T10:00:00Z,42.5,58.0,51.2,120,340,Active',
    'SRV-HIS-01,Primary HIS,Hospital Information System (HIS) Server,2026-12-02T10:00:00Z,43.0,58.0,51.2,120,340,Active',
    'SRV-LAB-01,Lab Node,Laboratory Server,2026-12-02T10:05:00Z,145,50,40,10,20,Active',
    'SRV-PHARM-01,Pharmacy Node,Pharmacy Server,2026-12-02T10:10:00Z,76.0,62.0,45.0,80,190,Failed',
  ].join('\n');

  const existing = new Set<string>(['SRV-EXISTING::2026-12-02T09:00:00.000Z::CSV Import']);
  const parsed = parseAndValidateCsv(csv, existing);
  assert.equal(parsed.validFile, true);
  assert.equal(parsed.acceptedRows.length, 2);
  assert.equal(parsed.duplicateRows.length, 1);
  assert.equal(parsed.rejectedRows.length, 1);

  const badHeader = parseAndValidateCsv('server_id,cpu_usage\nSRV-1,20', existing);
  assert.equal(badHeader.validFile, false);
});

test('computeDiskStatsFromStatfs preserves 2-decimal precision for large disks', () => {
  const disk = computeDiskStatsFromStatfs({
    bsize: 4096,
    blocks: 132077103,
    bfree: 132011836,
    bavail: 132011836,
  });
  assert.equal(disk.diskTotalGb, 503.83);
  assert.equal(disk.diskUsedGb, 0.25);
  assert.equal(disk.diskFreeGb, 503.59);
  assert.equal(disk.diskPercent, 0.05);
});

test('summarizeSourcesHealth keeps Live Agent, CSV Import, and Demo Simulation strictly separate', () => {
  assert.equal(computeServerOverallStatus(40, 50, 60, 'Active'), 'Active');
  assert.equal(computeServerOverallStatus(72, 50, 60, 'Active'), 'Warning');
  assert.equal(computeServerOverallStatus(40, 50, 60, 'Inactive'), 'Critical');
  assert.equal(computeServerOverallStatus(91, 50, 60, 'Active'), 'Critical');

  const summary = summarizeSourcesHealth({
    registeredServers: [
      {
        serverId: 'SRV-HIS-01',
        serverName: 'HIS Primary',
        serverType: 'Hospital Information System (HIS) Server',
        tokenPrefix: 'hsm_abcd',
        connectionStatus: 'Connected',
        supportsRecovery: false,
        authorizedRecoveryEnabled: false,
        authorizedServices: [],
        hostname: 'his-01',
        platform: 'linux',
        lastSeenAt: '2026-12-02T10:00:00Z',
        createdAt: '2026-12-02T09:00:00Z',
      },
      {
        serverId: 'SRV-LAB-01',
        serverName: 'Lab Host',
        serverType: 'Laboratory Server',
        tokenPrefix: 'hsm_efgh',
        connectionStatus: 'Disconnected',
        supportsRecovery: false,
        authorizedRecoveryEnabled: false,
        authorizedServices: [],
        hostname: null,
        platform: null,
        lastSeenAt: null,
        createdAt: '2026-12-02T09:00:00Z',
      },
    ],
    liveServers: [
      {
        serverId: 'SRV-HIS-01',
        name: 'HIS Primary',
        serverType: 'Hospital Information System (HIS) Server',
        role: 'HIS',
        dataSource: 'Live Agent',
        connectionStatus: 'Connected',
        cpuPercent: 45,
        memoryPercent: 52,
        diskPercent: 30,
        netUploadKbps: 12,
        netDownloadKbps: 34,
        status: 'Active',
        linkedService: 'his-api',
        linkedServiceStatus: 'Active',
        lastUpdated: '2026-12-02T10:00:00Z',
      },
    ],
    importedServers: [],
    importedRecordsCount: 0,
    importedLatestTimestamp: null,
    demoServers: [],
  });

  assert.equal(summary.registeredServersCount, 2);
  assert.equal(summary.connectedLiveAgentsCount, 1);
  assert.equal(summary.disconnectedLiveAgentsCount, 1);
  assert.equal(summary.liveHealthyCount, 1);
  assert.equal(summary.demoEnabled, false);
  assert.equal(summary.demoServersCount, 0);
});

test('shouldPersistHistoryPoint stores one sample per 3s interval and deduplicates bursts', () => {
  const last = {
    timestamp: '2026-11-25T20:00:00.000Z',
    cpuPercent: 12.5,
    memoryPercent: 45.2,
    diskPercent: 0.05,
    netUploadKbps: 1.5,
    netDownloadKbps: 3.4,
  };
  assert.equal(
    shouldPersistHistoryPoint(last, { timestamp: '2026-11-25T20:00:03.000Z' }),
    true,
  );
  assert.equal(
    shouldPersistHistoryPoint(last, { timestamp: '2026-11-25T20:00:00.000Z' }),
    false,
  );
  assert.equal(
    shouldPersistHistoryPoint(last, { timestamp: '2026-11-25T20:00:01.000Z' }),
    false,
  );

  const deduped = deduplicateHistoryPoints([
    { id: 3, ...last, timestamp: '2026-11-25T20:00:06.000Z' },
    { id: 1, ...last },
    { id: 2, ...last },
  ]);
  assert.equal(deduped.length, 2);
});

test('OS parsers extract CPU, meminfo, netdev, and deduplicated PIDs accurately', () => {
  const prevCpu = parseProcStatSnapshot('cpu  100 0 50 850 0 0 0 0 0 0\n');
  const currCpu = parseProcStatSnapshot('cpu  150 0 75 1025 0 0 0 0 0 0\n');
  assert.equal(computeCpuDeltaPercent(prevCpu, currCpu), 30);

  const mem = parseProcMeminfo(
    'MemTotal:       10485760 kB\nMemFree:         4000000 kB\nMemAvailable:    6291456 kB\n',
  );
  assert.ok(mem);
  assert.equal(mem.memoryPercent, 40);

  const net1 = parseProcNetDev(
    'lo: 1000 10 0 0 0 0 0 0 1000 10 0 0 0 0 0 0\neth0: 10240 10 0 0 0 0 0 0 5120 10 0 0 0 0 0 0\n',
    1000,
  );
  const net2 = parseProcNetDev(
    'lo: 9999 10 0 0 0 0 0 0 9999 10 0 0 0 0 0 0\neth0: 20480 10 0 0 0 0 0 0 10240 10 0 0 0 0 0 0\n',
    3000,
  );
  const rates = computeNetworkRatesKbps(net1, net2);
  assert.equal(rates.downloadKbps, 5);
  assert.equal(rates.uploadKbps, 2.5);
  assert.equal(formatNetworkRate(2048), '2.00 MB/s');

  const procs = parsePsOutput(
    '  101 node 4.2 1.8 S\n  101 node 4.2 1.8 S\n  205 nginx 0.5 0.3 R\n',
  );
  assert.equal(procs.length, 2);
});

test('buildActivityLogsCsv includes Data Source and escapes formula prefixes safely', () => {
  const csv = buildActivityLogsCsv([
    {
      id: 1,
      logCode: 'LOG-0001',
      timestamp: '2026-11-25T20:00:00.000Z',
      eventType: 'Service Control',
      targetName: 'Pharmacy Service',
      dataSource: 'Demo Simulation',
      severity: 'Warning',
      description: 'Service stopped, "manual"',
      actionTaken: '=CMD()',
      result: 'Inactive',
    },
  ]);
  assert.ok(csv.includes('Data Source'));
  assert.ok(csv.includes('Demo Simulation'));
  assert.ok(csv.includes('"Service stopped, ""manual"""'));
  assert.ok(csv.includes("'=CMD()"));
});
