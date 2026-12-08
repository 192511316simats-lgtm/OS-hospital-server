import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildActivityLogsCsv,
  isSafeServiceName,
  normalizeServerType,
} from './src/lib/monitoringLogic.ts';
import {
  acknowledgeAlert,
  acknowledgeAllAlerts,
  deleteRegisteredServer,
  getActiveConditions,
  getActivityLogs,
  getAlertCounts,
  getAlerts,
  getAllServiceStatuses,
  getCsvImportHistory,
  getImportedMetrics,
  getLiveAgentProcesses,
  getRecoveryHistory,
  getRegisteredServerById,
  getRegisteredServers,
  insertActivityLog,
  registerServer,
  rotateRegisteredServerToken,
  updateServerRecoveryAuthorization,
  verifyAgentCredentials,
} from './server/database.ts';
import {
  getDashboardPayload,
  getReportSummary,
  handleAgentCommandResult,
  importCsvMonitoringData,
  ingestLiveAgentMetrics,
  initializeDemoMode,
  initializeMonitoringEngine,
  performServiceActionById,
  resetDemoMode,
  simulateDemoServerLoad,
  type AgentMetricsPayload,
  type ServiceAction,
} from './server/monitoringEngine.ts';
import { collectRunningProcesses } from './server/systemMonitor.ts';

const PORT = Number(process.env.PORT) || 3000;

function extractBearerToken(req: express.Request): string {
  const auth = req.header('authorization') ?? '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return (req.header('x-agent-token') ?? '').trim();
}

async function startServer(): Promise<void> {
  await initializeMonitoringEngine();

  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', runtime: 'node-express-sqlite', timestamp: new Date().toISOString() });
  });

  app.get('/api/dashboard', async (_req, res) => {
    try {
      const payload = await getDashboardPayload();
      res.json(payload);
    } catch (err) {
      console.error('Dashboard error:', err);
      res.status(500).json({ error: 'Failed to collect dashboard telemetry.' });
    }
  });

  // ============================================================
  // METHOD A: SERVER REGISTRATION & LIVE AGENT AUTHENTICATED API
  // ============================================================

  app.get('/api/servers/registered', (_req, res) => {
    try {
      res.json({ servers: getRegisteredServers() });
    } catch {
      res.status(500).json({ error: 'Failed to fetch registered servers.' });
    }
  });

  app.post('/api/servers/register', (req, res) => {
    const body = req.body as {
      serverId?: unknown;
      serverName?: unknown;
      serverType?: unknown;
      authorizedRecoveryEnabled?: unknown;
      authorizedServices?: unknown;
    } | undefined;

    const serverId = typeof body?.serverId === 'string' ? body.serverId.trim() : '';
    const serverName = typeof body?.serverName === 'string' ? body.serverName.trim() : '';
    const serverTypeRaw = typeof body?.serverType === 'string' ? body.serverType : '';
    const serverType = normalizeServerType(serverTypeRaw);

    if (!/^[a-zA-Z0-9_-]{3,48}$/.test(serverId)) {
      res.status(400).json({
        error: 'Server ID must be 3-48 characters using letters, numbers, hyphens, or underscores.',
      });
      return;
    }
    if (serverName.length < 3 || serverName.length > 100) {
      res.status(400).json({ error: 'Server Name must be between 3 and 100 characters.' });
      return;
    }
    if (!serverType) {
      res.status(400).json({ error: 'Select one of the five supported hospital server types.' });
      return;
    }
    if (getRegisteredServerById(serverId)) {
      res.status(409).json({ error: `Server ID "${serverId}" is already registered.` });
      return;
    }

    const rawServices = Array.isArray(body?.authorizedServices)
      ? body.authorizedServices.map((s) => String(s).trim()).filter(Boolean)
      : [];
    const invalidService = rawServices.find((s) => !isSafeServiceName(s));
    if (invalidService) {
      res.status(400).json({
        error: `Service "${invalidService}" is not permitted in the recovery allowlist (protected OS service or invalid format).`,
      });
      return;
    }

    const result = registerServer({
      serverId,
      serverName,
      serverType,
      authorizedRecoveryEnabled: Boolean(body?.authorizedRecoveryEnabled),
      authorizedServices: rawServices,
    });

    insertActivityLog({
      timestamp: new Date().toISOString(),
      eventType: 'Registration',
      targetName: `${serverName} (${serverId})`,
      dataSource: 'Live Agent',
      severity: 'Normal',
      description: `Registered ${serverType} with ID ${serverId} (token prefix ${result.server.tokenPrefix}...).`,
      actionTaken: 'Register server & issue API token',
      result: 'Registered (Awaiting Agent)',
    });

    res.status(201).json(result);
  });

  app.post('/api/servers/:serverId/rotate-token', (req, res) => {
    const serverId = decodeURIComponent(req.params.serverId || '').trim();
    const token = rotateRegisteredServerToken(serverId);
    if (!token) {
      res.status(404).json({ error: 'Registered server not found.' });
      return;
    }
    insertActivityLog({
      timestamp: new Date().toISOString(),
      eventType: 'Registration',
      targetName: serverId,
      dataSource: 'Live Agent',
      severity: 'Warning',
      description: `Rotated agent authentication token for server ${serverId}.`,
      actionTaken: 'Rotate Agent API Token',
      result: 'New Token Issued',
    });
    res.json({ ok: true, agentToken: token, server: getRegisteredServerById(serverId) });
  });

  app.patch('/api/servers/:serverId/authorization', (req, res) => {
    const serverId = decodeURIComponent(req.params.serverId || '').trim();
    const body = req.body as {
      authorizedRecoveryEnabled?: unknown;
      authorizedServices?: unknown;
    } | undefined;

    const rawServices = Array.isArray(body?.authorizedServices)
      ? body.authorizedServices.map((s) => String(s).trim()).filter(Boolean)
      : [];
    const invalidService = rawServices.find((s) => !isSafeServiceName(s));
    if (invalidService) {
      res.status(400).json({
        error: `Service "${invalidService}" is blocked from recovery allowlist.`,
      });
      return;
    }

    const updated = updateServerRecoveryAuthorization(
      serverId,
      Boolean(body?.authorizedRecoveryEnabled),
      rawServices,
    );
    if (!updated) {
      res.status(404).json({ error: 'Registered server not found.' });
      return;
    }
    insertActivityLog({
      timestamp: new Date().toISOString(),
      eventType: 'Registration',
      targetName: `${updated.serverName} (${serverId})`,
      dataSource: 'Live Agent',
      severity: 'Normal',
      description: `Updated recovery authorization (${updated.authorizedRecoveryEnabled ? 'Enabled' : 'Disabled'}, allowlist: ${updated.authorizedServices.join(', ') || 'None'}).`,
      actionTaken: 'Update Service Recovery Allowlist',
      result: 'Saved',
    });
    res.json({ ok: true, server: updated });
  });

  app.delete('/api/servers/:serverId', (req, res) => {
    const serverId = decodeURIComponent(req.params.serverId || '').trim();
    const deleted = deleteRegisteredServer(serverId);
    if (!deleted) {
      res.status(404).json({ error: 'Registered server not found.' });
      return;
    }
    insertActivityLog({
      timestamp: new Date().toISOString(),
      eventType: 'Registration',
      targetName: serverId,
      dataSource: 'Live Agent',
      severity: 'Warning',
      description: `Removed server registration ${serverId} and revoked its agent token.`,
      actionTaken: 'Unregister Server',
      result: 'Removed',
    });
    res.json({ ok: true });
  });

  app.post('/api/agent/metrics', (req, res) => {
    const body = req.body as AgentMetricsPayload | undefined;
    const serverId = typeof body?.server_id === 'string' ? body.server_id.trim() : '';
    const rawToken = extractBearerToken(req);

    if (!serverId) {
      res.status(400).json({ error: 'server_id is required.' });
      return;
    }
    if (!getRegisteredServerById(serverId)) {
      res.status(404).json({ error: 'Not Registered: server_id is not registered.' });
      return;
    }
    if (!rawToken || !verifyAgentCredentials(serverId, rawToken)) {
      res.status(401).json({ error: 'Unauthorized: Invalid or missing agent token.' });
      return;
    }

    const result = ingestLiveAgentMetrics(serverId, body!);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    res.json({
      ok: true,
      duplicate: result.duplicate,
      commands: result.pendingCommands,
    });
  });

  app.post('/api/agent/command-result', (req, res) => {
    const body = req.body as {
      server_id?: unknown;
      command_code?: unknown;
      succeeded?: unknown;
      result_message?: unknown;
    } | undefined;
    const serverId = typeof body?.server_id === 'string' ? body.server_id.trim() : '';
    const commandCode = typeof body?.command_code === 'string' ? body.command_code.trim() : '';
    const rawToken = extractBearerToken(req);

    if (!serverId || !commandCode || !rawToken || !verifyAgentCredentials(serverId, rawToken)) {
      res.status(401).json({ error: 'Unauthorized agent command report.' });
      return;
    }

    const outcome = handleAgentCommandResult({
      serverId,
      commandCode,
      succeeded: Boolean(body?.succeeded),
      resultMessage: String(body?.result_message ?? 'Completed').slice(0, 300),
    });

    if (!outcome.ok) {
      res.status(404).json({ error: outcome.error });
      return;
    }
    res.json({ ok: true });
  });

  // ============================================================
  // METHOD B: CSV IMPORT ENDPOINTS
  // ============================================================

  app.get('/api/imports/template', (_req, res) => {
    const templatePath = path.resolve(process.cwd(), 'templates', 'monitoring_template.csv');
    if (fs.existsSync(templatePath)) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="monitoring_template.csv"');
      res.send(fs.readFileSync(templatePath, 'utf8'));
      return;
    }
    const fallbackCsv = [
      'server_id,server_name,server_type,timestamp,cpu_usage,memory_usage,disk_usage,network_upload,network_download,service_status',
      'SRV-HIS-01,Primary HIS Node,Hospital Information System (HIS) Server,2026-12-02T10:00:00Z,42.5,58.2,51.0,120.4,340.8,Active',
    ].join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="monitoring_template.csv"');
    res.send(fallbackCsv);
  });

  app.post('/api/imports/csv', (req, res) => {
    const body = req.body as { filename?: unknown; csvContent?: unknown } | undefined;
    const filename = typeof body?.filename === 'string' ? body.filename.trim() : 'upload.csv';
    const csvContent = typeof body?.csvContent === 'string' ? body.csvContent : '';

    if (!filename.toLowerCase().endsWith('.csv')) {
      res.status(400).json({ error: 'Only .csv files are accepted for monitoring data import.' });
      return;
    }
    if (!csvContent.trim()) {
      res.status(400).json({ error: 'Uploaded CSV file is empty.' });
      return;
    }

    const result = importCsvMonitoringData(filename, csvContent);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    res.json(result);
  });

  app.get('/api/imports/history', (_req, res) => {
    try {
      res.json({
        history: getCsvImportHistory(50),
        records: getImportedMetrics(200),
      });
    } catch {
      res.status(500).json({ error: 'Failed to load CSV import history.' });
    }
  });

  // ============================================================
  // METHOD C: CONTROLLED DEMO MODE
  // ============================================================

  app.post('/api/demo/init', (_req, res) => {
    try {
      initializeDemoMode();
      res.json({ ok: true, message: 'Controlled demo servers initialized.' });
    } catch {
      res.status(500).json({ error: 'Failed to initialize demo dataset.' });
    }
  });

  app.post('/api/demo/reset', (_req, res) => {
    try {
      resetDemoMode();
      res.json({ ok: true, message: 'All simulated demo records cleared.' });
    } catch {
      res.status(500).json({ error: 'Failed to clear demo dataset.' });
    }
  });

  app.post('/api/servers/simulate', (req, res) => {
    const body = req.body as { serverName?: unknown; mode?: unknown } | undefined;
    const serverName = typeof body?.serverName === 'string' ? body.serverName.trim() : '';
    const mode = body?.mode;
    if (!serverName || (mode !== 'Normal' && mode !== 'Warning' && mode !== 'Critical')) {
      res.status(400).json({
        error: 'Valid simulated serverName and mode (Normal | Warning | Critical) are required.',
      });
      return;
    }

    const result = simulateDemoServerLoad(serverName, mode);
    if (!result.ok) {
      res.status(400).json({ error: result.message });
      return;
    }
    res.json(result);
  });

  // ============================================================
  // PROCESSES, ALERTS, SERVICES, LOGS & REPORTS
  // ============================================================

  app.get('/api/processes', async (req, res) => {
    try {
      const serverId = typeof req.query.serverId === 'string' ? req.query.serverId.trim() : '';
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const rawLimit = Number(req.query.limit ?? 80);
      const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, rawLimit), 150) : 80;

      if (serverId && serverId !== '__local_monitor__') {
        const reg = getRegisteredServerById(serverId);
        if (!reg) {
          res.status(404).json({ error: 'Registered server not found.' });
          return;
        }
        const processes = getLiveAgentProcesses(serverId, search, limit);
        res.json({
          source: 'Live Agent',
          serverId: reg.serverId,
          serverName: reg.serverName,
          connectionStatus: reg.connectionStatus,
          processes,
          totalCount: processes.length,
        });
        return;
      }

      // Local monitor host container diagnostics (explicitly labeled)
      let processes = await collectRunningProcesses(150);
      if (search) {
        processes = processes.filter(
          (proc) => proc.name.toLowerCase().includes(search) || String(proc.pid).includes(search),
        );
      }
      res.json({
        source: 'Monitor Host Diagnostics',
        serverId: '__local_monitor__',
        serverName: 'Local Monitor Container',
        connectionStatus: 'Connected',
        processes: processes.slice(0, limit),
        totalCount: processes.length,
      });
    } catch {
      res.status(500).json({ error: 'Failed to inspect processes.' });
    }
  });

  app.get('/api/alerts', (req, res) => {
    try {
      const severity = typeof req.query.severity === 'string' ? req.query.severity : undefined;
      const dataSource = typeof req.query.dataSource === 'string' ? req.query.dataSource : undefined;
      const rawLimit = Number(req.query.limit ?? 120);
      const limit = Number.isFinite(rawLimit) ? rawLimit : 120;
      const alerts = getAlerts({ severity, dataSource, limit });
      const counts = getAlertCounts();
      const activeConditions = getActiveConditions();
      res.json({ alerts, counts, activeConditions });
    } catch {
      res.status(500).json({ error: 'Failed to load alerts.' });
    }
  });

  app.post('/api/alerts/acknowledge-all', (_req, res) => {
    try {
      const updated = acknowledgeAllAlerts();
      res.json({ ok: true, updated });
    } catch {
      res.status(500).json({ error: 'Failed to acknowledge alerts.' });
    }
  });

  app.post('/api/alerts/:id/acknowledge', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid alert ID.' });
      return;
    }
    const ok = acknowledgeAlert(id);
    if (!ok) {
      res.status(404).json({ error: 'Alert not found.' });
      return;
    }
    res.json({ ok: true });
  });

  app.get('/api/services', (_req, res) => {
    try {
      res.json({
        services: getAllServiceStatuses(),
        recoveryHistory: getRecoveryHistory(50),
      });
    } catch {
      res.status(500).json({ error: 'Failed to retrieve service statuses.' });
    }
  });

  app.post('/api/services/:id/action', (req, res) => {
    const serviceId = Number(req.params.id);
    const body = req.body as { action?: unknown } | undefined;
    const action = body?.action;
    const validActions: ServiceAction[] = [
      'start',
      'stop',
      'restart',
      'crash',
      'manual_recover',
      'toggle_auto_recovery',
      'toggle_failure_mode',
      'authorized_recover',
    ];

    if (
      !Number.isInteger(serviceId) ||
      serviceId <= 0 ||
      typeof action !== 'string' ||
      !validActions.includes(action as ServiceAction)
    ) {
      res.status(400).json({ error: 'Invalid service ID or action.' });
      return;
    }

    const result = performServiceActionById(serviceId, action as ServiceAction);
    if (!result.ok) {
      res.status(result.statusCode ?? 400).json({ error: result.message });
      return;
    }
    res.json(result);
  });

  app.get('/api/logs', (req, res) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const severity = typeof req.query.severity === 'string' ? req.query.severity : undefined;
      const eventType = typeof req.query.eventType === 'string' ? req.query.eventType : undefined;
      const rawLimit = Number(req.query.limit ?? 200);
      const limit = Number.isFinite(rawLimit) ? rawLimit : 200;

      const logs = getActivityLogs({ search, severity, eventType, limit });
      res.json({ logs });
    } catch {
      res.status(500).json({ error: 'Failed to retrieve activity logs.' });
    }
  });

  app.get('/api/logs/export', (req, res) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const severity = typeof req.query.severity === 'string' ? req.query.severity : undefined;
      const eventType = typeof req.query.eventType === 'string' ? req.query.eventType : undefined;

      const logs = getActivityLogs({ search, severity, eventType, limit: 500 });
      const csv = buildActivityLogsCsv(logs);

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="hospital-activity-logs-${new Date().toISOString().slice(0, 10)}.csv"`,
      );
      res.send(csv);
    } catch {
      res.status(500).json({ error: 'Failed to export CSV logs.' });
    }
  });

  app.get('/api/reports/summary', async (_req, res) => {
    try {
      const report = await getReportSummary();
      res.json(report);
    } catch {
      res.status(500).json({ error: 'Failed to generate system report.' });
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*splat', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: disableHmr ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Hospital Server Monitor running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Hospital Server Monitor:', err);
  process.exit(1);
});
