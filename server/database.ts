import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  computeConnectionStatus,
  isSafeServiceName,
  round2,
  type ValidCsvMetricRow,
} from '../src/lib/monitoringLogic.ts';
import type {
  ActiveConditionRecord,
  ActivityLogRecord,
  AlertCounts,
  AlertRecord,
  CsvImportHistoryRecord,
  DataSource,
  DemoServiceStatus,
  DetectionType,
  EventType,
  HospitalServerType,
  ImportedMetricRecord,
  LiveAgentReading,
  MetricHistoryPoint,
  ProcessRecord,
  RecoveryHistoryRecord,
  RegisteredServerRecord,
  ResourceType,
  ServiceRecord,
  Severity,
} from '../src/lib/types.ts';

export interface SimulatedServerRow {
  serverId: string;
  name: string;
  role: string;
  linkedService: string;
  cpuPercent: number;
  memoryPercent: number;
  diskPercent: number;
  netUploadKbps: number;
  netDownloadKbps: number;
  simulatedLoadMode: 'Normal' | 'Warning' | 'Critical';
  updatedAt: string;
}

export interface RecoveryCommandRow {
  id: number;
  commandCode: string;
  serverId: string;
  serviceName: string;
  action: 'restart' | 'start';
  status: 'Pending' | 'Dispatched' | 'Succeeded' | 'Failed' | 'Rejected';
  requestedAt: string;
  completedAt: string | null;
  resultMessage: string | null;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'hospital_monitor.db');

let dbInstance: DatabaseSync | null = null;

export function hashAgentToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function generateAgentToken(): { token: string; tokenHash: string; tokenPrefix: string } {
  const token = `hsm_${crypto.randomBytes(24).toString('hex')}`;
  return {
    token,
    tokenHash: hashAgentToken(token),
    tokenPrefix: token.slice(0, 10),
  };
}

function getColumnNames(db: DatabaseSync, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function openHealthyDatabase(): DatabaseSync {
  const tryOpen = () => {
    const db = new DatabaseSync(DB_PATH);
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA journal_mode = DELETE;');
    db.exec('PRAGMA synchronous = FULL;');
    db.exec('PRAGMA foreign_keys = ON;');
    const check = db.prepare('PRAGMA quick_check;').get() as { quick_check?: string } | undefined;
    if (check?.quick_check !== 'ok') {
      throw new Error(`SQLite quick_check failed: ${check?.quick_check ?? 'unknown'}`);
    }
    return db;
  };

  try {
    return tryOpen();
  } catch (err) {
    console.warn('SQLite integrity issue detected on startup; rescuing readable tables:', err);
    const rescuedTables: Array<{ name: string; sql: string; rows: Record<string, unknown>[] }> = [];
    try {
      const broken = new DatabaseSync(DB_PATH);
      const tables = broken
        .prepare(
          `SELECT name, sql FROM sqlite_master
           WHERE type = 'table' AND name NOT IN ('sqlite_sequence')`,
        )
        .all() as Array<{ name: string; sql: string | null }>;
      for (const tbl of tables) {
        if (!tbl.sql) continue;
        try {
          const rows = broken.prepare(`SELECT * FROM "${tbl.name}"`).all() as Record<string, unknown>[];
          rescuedTables.push({ name: tbl.name, sql: tbl.sql, rows });
        } catch {
          // Skip unreadable corrupted table
        }
      }
      broken.close();
    } catch {
      // Unreadable header; recreate clean DB
    }

    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const target = `${DB_PATH}${suffix}`;
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
    }

    const fresh = new DatabaseSync(DB_PATH);
    fresh.exec('PRAGMA busy_timeout = 5000;');
    fresh.exec('PRAGMA journal_mode = DELETE;');
    fresh.exec('PRAGMA synchronous = FULL;');

    for (const tbl of rescuedTables) {
      try {
        fresh.exec(tbl.sql);
        if (tbl.rows.length > 0) {
          const cols = Object.keys(tbl.rows[0]);
          const placeholders = cols.map(() => '?').join(', ');
          const insert = fresh.prepare(
            `INSERT OR IGNORE INTO "${tbl.name}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${placeholders})`,
          );
          for (const r of tbl.rows) {
            insert.run(...(cols.map((c) => r[c]) as Array<string | number | null | bigint | Uint8Array>));
          }
        }
      } catch {
        // Schema will be recreated below
      }
    }
    fresh.exec('PRAGMA foreign_keys = ON;');
    return fresh;
  }
}

export function getDatabase(): DatabaseSync {
  if (dbInstance) return dbInstance;

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  const db = openHealthyDatabase();

  db.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS metrics_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      cpu_percent REAL NOT NULL,
      memory_percent REAL NOT NULL,
      memory_used_mb REAL NOT NULL,
      memory_total_mb REAL NOT NULL,
      disk_percent REAL NOT NULL,
      disk_used_gb REAL NOT NULL,
      disk_total_gb REAL NOT NULL,
      net_upload_kbps REAL NOT NULL,
      net_download_kbps REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS simulated_servers (
      name TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      linked_service TEXT NOT NULL,
      cpu_percent REAL NOT NULL,
      memory_percent REAL NOT NULL,
      disk_percent REAL NOT NULL,
      net_upload_kbps REAL NOT NULL,
      net_download_kbps REAL NOT NULL,
      simulated_load_mode TEXT NOT NULL DEFAULT 'Normal',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS services (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      server_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Active',
      last_checked TEXT NOT NULL,
      recovery_status TEXT NOT NULL DEFAULT 'Healthy',
      auto_recovery_enabled INTEGER NOT NULL DEFAULT 1,
      simulate_failure_next INTEGER NOT NULL DEFAULT 0,
      failure_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      alert_code TEXT NOT NULL UNIQUE,
      timestamp TEXT NOT NULL,
      server_id TEXT NOT NULL DEFAULT 'UNSPECIFIED',
      server_name TEXT NOT NULL,
      data_source TEXT NOT NULL DEFAULT 'Demo Simulation',
      detection_type TEXT NOT NULL DEFAULT 'Threshold Rule',
      resource_type TEXT NOT NULL,
      usage_value TEXT NOT NULL,
      severity TEXT NOT NULL,
      description TEXT NOT NULL,
      acknowledged INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      log_code TEXT NOT NULL UNIQUE,
      timestamp TEXT NOT NULL,
      event_type TEXT NOT NULL,
      target_name TEXT NOT NULL,
      data_source TEXT NOT NULL DEFAULT 'System',
      severity TEXT NOT NULL,
      description TEXT NOT NULL,
      action_taken TEXT NOT NULL,
      result TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS registered_servers (
      server_id TEXT PRIMARY KEY,
      server_name TEXT NOT NULL,
      server_type TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      token_prefix TEXT NOT NULL,
      supports_recovery INTEGER NOT NULL DEFAULT 0,
      authorized_recovery_enabled INTEGER NOT NULL DEFAULT 0,
      authorized_services_json TEXT NOT NULL DEFAULT '[]',
      hostname TEXT,
      platform TEXT,
      last_seen_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS live_agent_readings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      cpu_usage REAL NOT NULL,
      memory_usage REAL NOT NULL,
      memory_used_mb REAL NOT NULL DEFAULT 0,
      memory_total_mb REAL NOT NULL DEFAULT 0,
      disk_usage REAL NOT NULL,
      disk_used_gb REAL NOT NULL DEFAULT 0,
      disk_total_gb REAL NOT NULL DEFAULT 0,
      network_upload REAL NOT NULL,
      network_download REAL NOT NULL,
      availability TEXT NOT NULL DEFAULT 'Online',
      received_at TEXT NOT NULL,
      UNIQUE(server_id, timestamp),
      FOREIGN KEY(server_id) REFERENCES registered_servers(server_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS live_agent_processes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id TEXT NOT NULL,
      pid INTEGER NOT NULL,
      name TEXT NOT NULL,
      cpu_percent REAL NOT NULL,
      memory_percent REAL NOT NULL,
      state TEXT NOT NULL,
      sampled_at TEXT NOT NULL,
      UNIQUE(server_id, pid),
      FOREIGN KEY(server_id) REFERENCES registered_servers(server_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS csv_imports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      import_code TEXT NOT NULL UNIQUE,
      filename TEXT NOT NULL,
      uploaded_at TEXT NOT NULL,
      total_rows INTEGER NOT NULL,
      accepted_rows INTEGER NOT NULL,
      rejected_rows INTEGER NOT NULL,
      duplicate_rows INTEGER NOT NULL,
      status TEXT NOT NULL,
      error_summary TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS imported_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      import_id INTEGER NOT NULL,
      server_id TEXT NOT NULL,
      server_name TEXT NOT NULL,
      server_type TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      cpu_usage REAL NOT NULL,
      memory_usage REAL NOT NULL,
      disk_usage REAL NOT NULL,
      network_upload REAL NOT NULL,
      network_download REAL NOT NULL,
      service_status TEXT NOT NULL,
      imported_at TEXT NOT NULL,
      UNIQUE(server_id, timestamp),
      FOREIGN KEY(import_id) REFERENCES csv_imports(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS service_statuses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id TEXT NOT NULL,
      server_name TEXT NOT NULL,
      service_name TEXT NOT NULL,
      data_source TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Active',
      recovery_mode TEXT NOT NULL DEFAULT 'Manual Only',
      recovery_status TEXT NOT NULL DEFAULT 'Healthy',
      auto_recovery_enabled INTEGER NOT NULL DEFAULT 0,
      simulate_failure_next INTEGER NOT NULL DEFAULT 0,
      failure_count INTEGER NOT NULL DEFAULT 0,
      last_checked TEXT NOT NULL,
      UNIQUE(server_id, service_name, data_source)
    );

    CREATE TABLE IF NOT EXISTS recovery_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recovery_code TEXT NOT NULL UNIQUE,
      timestamp TEXT NOT NULL,
      server_id TEXT NOT NULL,
      server_name TEXT NOT NULL,
      service_name TEXT NOT NULL,
      data_source TEXT NOT NULL,
      recovery_type TEXT NOT NULL,
      action_taken TEXT NOT NULL,
      authorized_by TEXT NOT NULL,
      result TEXT NOT NULL,
      details TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recovery_commands (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      command_code TEXT NOT NULL UNIQUE,
      server_id TEXT NOT NULL,
      service_name TEXT NOT NULL,
      action TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending',
      requested_at TEXT NOT NULL,
      completed_at TEXT,
      result_message TEXT,
      FOREIGN KEY(server_id) REFERENCES registered_servers(server_id) ON DELETE CASCADE
    );
  `);

  migrateExistingTables(db);
  cleanupDuplicateRecords(db);
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_metrics_history_timestamp
    ON metrics_history(timestamp);
  `);
  migrateLegacyDemoServices(db);

  dbInstance = db;
  return db;
}

function migrateExistingTables(db: DatabaseSync): void {
  const alertCols = getColumnNames(db, 'alerts');
  if (!alertCols.has('server_id')) {
    db.exec(`ALTER TABLE alerts ADD COLUMN server_id TEXT NOT NULL DEFAULT 'LEGACY-DEMO';`);
  }
  if (!alertCols.has('data_source')) {
    db.exec(`ALTER TABLE alerts ADD COLUMN data_source TEXT NOT NULL DEFAULT 'Demo Simulation';`);
  }
  if (!alertCols.has('detection_type')) {
    db.exec(`ALTER TABLE alerts ADD COLUMN detection_type TEXT NOT NULL DEFAULT 'Threshold Rule';`);
  }

  const logCols = getColumnNames(db, 'activity_logs');
  if (!logCols.has('data_source')) {
    db.exec(`ALTER TABLE activity_logs ADD COLUMN data_source TEXT NOT NULL DEFAULT 'System';`);
  }

  // Upgrade active_conditions schema cleanly to include (server_id, data_source, detection_type, resource_type)
  const existingTables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'active_conditions'`)
    .get() as { name: string } | undefined;

  if (!existingTables) {
    db.exec(`
      CREATE TABLE active_conditions (
        server_id TEXT NOT NULL,
        server_name TEXT NOT NULL,
        data_source TEXT NOT NULL,
        detection_type TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        severity TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (server_id, data_source, detection_type, resource_type)
      );
    `);
  } else {
    const condCols = getColumnNames(db, 'active_conditions');
    if (!condCols.has('server_id') || !condCols.has('data_source') || !condCols.has('detection_type')) {
      const legacyRows = db
        .prepare(`SELECT server_name, resource_type, severity, updated_at FROM active_conditions`)
        .all() as Array<{
        server_name: string;
        resource_type: string;
        severity: string;
        updated_at: string;
      }>;

      db.exec(`DROP TABLE active_conditions;`);
      db.exec(`
        CREATE TABLE active_conditions (
          server_id TEXT NOT NULL,
          server_name TEXT NOT NULL,
          data_source TEXT NOT NULL,
          detection_type TEXT NOT NULL,
          resource_type TEXT NOT NULL,
          severity TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (server_id, data_source, detection_type, resource_type)
        );
      `);
      const insertStmt = db.prepare(`
        INSERT OR IGNORE INTO active_conditions (
          server_id, server_name, data_source, detection_type, resource_type, severity, updated_at
        ) VALUES (?, ?, 'Demo Simulation', 'Threshold Rule', ?, ?, ?)
      `);
      for (const row of legacyRows) {
        insertStmt.run(
          `DEMO-${row.server_name.toUpperCase().replace(/[^A-Z0-9]+/g, '-')}`,
          row.server_name,
          row.resource_type,
          row.severity,
          row.updated_at,
        );
      }
    }
  }
}

function migrateLegacyDemoServices(db: DatabaseSync): void {
  const demoServicesCount = (
    db.prepare(`SELECT COUNT(*) AS c FROM service_statuses WHERE data_source = 'Demo Simulation'`).get() as {
      c: number;
    }
  ).c;

  if (demoServicesCount > 0) return;

  const legacyServices = db
    .prepare(
      `SELECT name, server_name, status, last_checked, recovery_status, auto_recovery_enabled, simulate_failure_next, failure_count
       FROM services ORDER BY id ASC`,
    )
    .all() as Array<{
    name: string;
    server_name: string;
    status: string;
    last_checked: string;
    recovery_status: string;
    auto_recovery_enabled: number;
    simulate_failure_next: number;
    failure_count: number;
  }>;

  if (legacyServices.length === 0) return;

  const insertSvc = db.prepare(`
    INSERT OR IGNORE INTO service_statuses (
      server_id, server_name, service_name, data_source, status, recovery_mode,
      recovery_status, auto_recovery_enabled, simulate_failure_next, failure_count, last_checked
    ) VALUES (?, ?, ?, 'Demo Simulation', ?, 'Simulated Only', ?, ?, ?, ?, ?)
  `);

  for (const row of legacyServices) {
    const serverId = `DEMO-${row.server_name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/-+/g, '-')}`;
    insertSvc.run(
      serverId,
      row.server_name,
      row.name,
      row.status,
      row.recovery_status,
      row.auto_recovery_enabled,
      row.simulate_failure_next,
      row.failure_count,
      row.last_checked,
    );
  }
}

function cleanupDuplicateRecords(db: DatabaseSync): void {
  db.exec(`
    DELETE FROM metrics_history
    WHERE id NOT IN (
      SELECT MIN(id) FROM metrics_history GROUP BY timestamp
    );
  `);

  db.exec(`
    UPDATE metrics_history
    SET disk_percent = ROUND((disk_used_gb * 100.0) / disk_total_gb, 2)
    WHERE disk_percent = 0 AND disk_used_gb > 0 AND disk_total_gb > 0;
  `);

  const allAlerts = db
    .prepare(
      `SELECT id, server_id, data_source, detection_type, resource_type, severity, description
       FROM alerts ORDER BY id ASC`,
    )
    .all() as Array<{
    id: number;
    server_id: string;
    data_source: string;
    detection_type: string;
    resource_type: string;
    severity: string;
    description: string;
  }>;

  const lastByKey = new Map<string, { severity: string; description: string }>();
  const duplicateAlertIds: number[] = [];
  for (const row of allAlerts) {
    const key = `${row.server_id}::${row.data_source}::${row.detection_type}::${row.resource_type}`;
    const prev = lastByKey.get(key);
    if (prev && prev.severity === row.severity && prev.description === row.description) {
      duplicateAlertIds.push(row.id);
    } else {
      lastByKey.set(key, { severity: row.severity, description: row.description });
    }
  }
  const delAlert = db.prepare(`DELETE FROM alerts WHERE id = ?`);
  for (const id of duplicateAlertIds) {
    delAlert.run(id);
  }
}

export function getSetting(key: string): string | null {
  const db = getDatabase();
  const row = db.prepare(`SELECT value FROM app_settings WHERE key = ?`).get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function setSetting(key: string, value: string): void {
  const db = getDatabase();
  db.prepare(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}

// ============================================================
// METHOD A: REGISTERED SERVERS & LIVE AGENT TELEMETRY
// ============================================================

export function registerServer(input: {
  serverId: string;
  serverName: string;
  serverType: HospitalServerType;
  authorizedRecoveryEnabled: boolean;
  authorizedServices: string[];
}): { server: RegisteredServerRecord; agentToken: string } {
  const db = getDatabase();
  const now = new Date().toISOString();
  const { token, tokenHash, tokenPrefix } = generateAgentToken();
  const cleanServices = Array.from(
    new Set(input.authorizedServices.map((s) => s.trim()).filter(isSafeServiceName)),
  );

  db.prepare(
    `INSERT INTO registered_servers (
      server_id, server_name, server_type, token_hash, token_prefix,
      supports_recovery, authorized_recovery_enabled, authorized_services_json,
      hostname, platform, last_seen_at, created_at
    ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL, NULL, NULL, ?)`,
  ).run(
    input.serverId,
    input.serverName,
    input.serverType,
    tokenHash,
    tokenPrefix,
    input.authorizedRecoveryEnabled ? 1 : 0,
    JSON.stringify(cleanServices),
    now,
  );

  const server = getRegisteredServerById(input.serverId)!;
  return { server, agentToken: token };
}

export function getRegisteredServers(): RegisteredServerRecord[] {
  const db = getDatabase();
  const nowMs = Date.now();
  const rows = db
    .prepare(
      `SELECT server_id, server_name, server_type, token_prefix, supports_recovery,
              authorized_recovery_enabled, authorized_services_json, hostname, platform,
              last_seen_at, created_at
       FROM registered_servers ORDER BY created_at ASC`,
    )
    .all() as Array<{
    server_id: string;
    server_name: string;
    server_type: HospitalServerType;
    token_prefix: string;
    supports_recovery: number;
    authorized_recovery_enabled: number;
    authorized_services_json: string;
    hostname: string | null;
    platform: string | null;
    last_seen_at: string | null;
    created_at: string;
  }>;

  return rows.map((row) => ({
    serverId: row.server_id,
    serverName: row.server_name,
    serverType: row.server_type,
    tokenPrefix: row.token_prefix,
    connectionStatus: computeConnectionStatus(row.last_seen_at, nowMs),
    supportsRecovery: row.supports_recovery === 1,
    authorizedRecoveryEnabled: row.authorized_recovery_enabled === 1,
    authorizedServices: JSON.parse(row.authorized_services_json || '[]') as string[],
    hostname: row.hostname,
    platform: row.platform,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
  }));
}

export function getRegisteredServerById(serverId: string): RegisteredServerRecord | null {
  const db = getDatabase();
  const row = db
    .prepare(
      `SELECT server_id, server_name, server_type, token_prefix, supports_recovery,
              authorized_recovery_enabled, authorized_services_json, hostname, platform,
              last_seen_at, created_at
       FROM registered_servers WHERE server_id = ?`,
    )
    .get(serverId) as
    | {
        server_id: string;
        server_name: string;
        server_type: HospitalServerType;
        token_prefix: string;
        supports_recovery: number;
        authorized_recovery_enabled: number;
        authorized_services_json: string;
        hostname: string | null;
        platform: string | null;
        last_seen_at: string | null;
        created_at: string;
      }
    | undefined;

  if (!row) return null;
  return {
    serverId: row.server_id,
    serverName: row.server_name,
    serverType: row.server_type,
    tokenPrefix: row.token_prefix,
    connectionStatus: computeConnectionStatus(row.last_seen_at),
    supportsRecovery: row.supports_recovery === 1,
    authorizedRecoveryEnabled: row.authorized_recovery_enabled === 1,
    authorizedServices: JSON.parse(row.authorized_services_json || '[]') as string[],
    hostname: row.hostname,
    platform: row.platform,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
  };
}

export function verifyAgentCredentials(serverId: string, rawToken: string): RegisteredServerRecord | null {
  const db = getDatabase();
  const row = db
    .prepare(`SELECT server_id, token_hash FROM registered_servers WHERE server_id = ?`)
    .get(serverId) as { server_id: string; token_hash: string } | undefined;
  if (!row) return null;

  const providedHash = Buffer.from(hashAgentToken(rawToken), 'hex');
  const expectedHash = Buffer.from(row.token_hash, 'hex');
  if (providedHash.length !== expectedHash.length) return null;
  if (!crypto.timingSafeEqual(providedHash, expectedHash)) return null;

  return getRegisteredServerById(serverId);
}

export function rotateRegisteredServerToken(serverId: string): string | null {
  const db = getDatabase();
  const { token, tokenHash, tokenPrefix } = generateAgentToken();
  const res = db
    .prepare(`UPDATE registered_servers SET token_hash = ?, token_prefix = ? WHERE server_id = ?`)
    .run(tokenHash, tokenPrefix, serverId);
  return res.changes > 0 ? token : null;
}

export function updateServerRecoveryAuthorization(
  serverId: string,
  authorizedRecoveryEnabled: boolean,
  authorizedServices: string[],
): RegisteredServerRecord | null {
  const db = getDatabase();
  const cleanServices = Array.from(
    new Set(authorizedServices.map((s) => s.trim()).filter(isSafeServiceName)),
  );
  const res = db
    .prepare(
      `UPDATE registered_servers
       SET authorized_recovery_enabled = ?, authorized_services_json = ?
       WHERE server_id = ?`,
    )
    .run(authorizedRecoveryEnabled ? 1 : 0, JSON.stringify(cleanServices), serverId);
  if (res.changes === 0) return null;
  return getRegisteredServerById(serverId);
}

export function deleteRegisteredServer(serverId: string): boolean {
  const db = getDatabase();
  const res = db.prepare(`DELETE FROM registered_servers WHERE server_id = ?`).run(serverId);
  if (res.changes > 0) {
    db.prepare(`DELETE FROM service_statuses WHERE server_id = ? AND data_source = 'Live Agent'`).run(
      serverId,
    );
    db.prepare(`DELETE FROM active_conditions WHERE server_id = ? AND data_source = 'Live Agent'`).run(
      serverId,
    );
    return true;
  }
  return false;
}

export function updateRegisteredServerHeartbeat(input: {
  serverId: string;
  hostname: string;
  platform: string;
  supportsRecovery: boolean;
  lastSeenAt: string;
}): void {
  const db = getDatabase();
  db.prepare(
    `UPDATE registered_servers
     SET hostname = ?, platform = ?, supports_recovery = ?, last_seen_at = ?
     WHERE server_id = ?`,
  ).run(
    input.hostname,
    input.platform,
    input.supportsRecovery ? 1 : 0,
    input.lastSeenAt,
    input.serverId,
  );
}

export function insertLiveAgentReading(input: {
  serverId: string;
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
}): boolean {
  const db = getDatabase();
  const res = db
    .prepare(
      `INSERT OR IGNORE INTO live_agent_readings (
        server_id, timestamp, cpu_usage, memory_usage, memory_used_mb, memory_total_mb,
        disk_usage, disk_used_gb, disk_total_gb, network_upload, network_download,
        availability, received_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.serverId,
      input.timestamp,
      input.cpuUsage,
      input.memoryUsage,
      input.memoryUsedMb,
      input.memoryTotalMb,
      input.diskUsage,
      input.diskUsedGb,
      input.diskTotalGb,
      input.networkUpload,
      input.networkDownload,
      input.availability,
      input.receivedAt,
    );

  // Retain latest 500 readings per registered server
  db.prepare(
    `DELETE FROM live_agent_readings
     WHERE server_id = ? AND id NOT IN (
       SELECT id FROM live_agent_readings WHERE server_id = ? ORDER BY timestamp DESC, id DESC LIMIT 500
     )`,
  ).run(input.serverId, input.serverId);

  return Number(res.changes) > 0;
}

export function getLatestLiveAgentReadings(): Map<string, LiveAgentReading> {
  const db = getDatabase();
  const rows = db
    .prepare(
      `SELECT r.id, r.server_id, s.server_name, s.server_type, r.timestamp,
              r.cpu_usage, r.memory_usage, r.memory_used_mb, r.memory_total_mb,
              r.disk_usage, r.disk_used_gb, r.disk_total_gb,
              r.network_upload, r.network_download, r.availability, r.received_at
       FROM live_agent_readings r
       INNER JOIN registered_servers s ON s.server_id = r.server_id
       INNER JOIN (
         SELECT server_id, MAX(id) AS max_id
         FROM live_agent_readings
         GROUP BY server_id
       ) latest ON r.id = latest.max_id`,
    )
    .all() as Array<{
    id: number;
    server_id: string;
    server_name: string;
    server_type: HospitalServerType;
    timestamp: string;
    cpu_usage: number;
    memory_usage: number;
    memory_used_mb: number;
    memory_total_mb: number;
    disk_usage: number;
    disk_used_gb: number;
    disk_total_gb: number;
    network_upload: number;
    network_download: number;
    availability: string;
    received_at: string;
  }>;

  const map = new Map<string, LiveAgentReading>();
  for (const row of rows) {
    map.set(row.server_id, {
      id: row.id,
      serverId: row.server_id,
      serverName: row.server_name,
      serverType: row.server_type,
      timestamp: row.timestamp,
      cpuUsage: row.cpu_usage,
      memoryUsage: row.memory_usage,
      memoryUsedMb: row.memory_used_mb,
      memoryTotalMb: row.memory_total_mb,
      diskUsage: row.disk_usage,
      diskUsedGb: row.disk_used_gb,
      diskTotalGb: row.disk_total_gb,
      networkUpload: row.network_upload,
      networkDownload: row.network_download,
      availability: row.availability,
      receivedAt: row.received_at,
      dataSource: 'Live Agent',
    });
  }
  return map;
}

export function getLiveAgentHistory(serverId: string, limit = 40): MetricHistoryPoint[] {
  const db = getDatabase();
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 250);
  const rows = db
    .prepare(
      `SELECT id, timestamp, cpu_usage, memory_usage, disk_usage, network_upload, network_download
       FROM (
         SELECT id, timestamp, cpu_usage, memory_usage, disk_usage, network_upload, network_download
         FROM live_agent_readings
         WHERE server_id = ?
         ORDER BY timestamp DESC, id DESC
         LIMIT ?
       )
       ORDER BY timestamp ASC, id ASC`,
    )
    .all(serverId, safeLimit) as Array<{
    id: number;
    timestamp: string;
    cpu_usage: number;
    memory_usage: number;
    disk_usage: number;
    network_upload: number;
    network_download: number;
  }>;

  return rows.map((row) => ({
    id: row.id,
    timestamp: row.timestamp,
    cpuPercent: row.cpu_usage,
    memoryPercent: row.memory_usage,
    diskPercent: row.disk_usage,
    netUploadKbps: row.network_upload,
    netDownloadKbps: row.network_download,
  }));
}

export function replaceLiveAgentProcesses(
  serverId: string,
  processes: ProcessRecord[],
  sampledAt: string,
): void {
  const db = getDatabase();
  db.prepare(`DELETE FROM live_agent_processes WHERE server_id = ?`).run(serverId);
  const insertProc = db.prepare(
    `INSERT OR IGNORE INTO live_agent_processes (server_id, pid, name, cpu_percent, memory_percent, state, sampled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const proc of processes.slice(0, 120)) {
    insertProc.run(
      serverId,
      proc.pid,
      proc.name,
      proc.cpuPercent,
      proc.memoryPercent,
      proc.state,
      sampledAt,
    );
  }
}

export function getLiveAgentProcesses(serverId: string, search = '', limit = 80): ProcessRecord[] {
  const db = getDatabase();
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 150);
  const trimmed = search.trim();
  const rows = (
    trimmed
      ? db
          .prepare(
            `SELECT pid, name, cpu_percent, memory_percent, state
             FROM live_agent_processes
             WHERE server_id = ? AND (LOWER(name) LIKE ? OR CAST(pid AS TEXT) LIKE ?)
             ORDER BY cpu_percent DESC, pid ASC LIMIT ?`,
          )
          .all(serverId, `%${trimmed.toLowerCase()}%`, `%${trimmed}%`, safeLimit)
      : db
          .prepare(
            `SELECT pid, name, cpu_percent, memory_percent, state
             FROM live_agent_processes
             WHERE server_id = ?
             ORDER BY cpu_percent DESC, pid ASC LIMIT ?`,
          )
          .all(serverId, safeLimit)
  ) as Array<{
    pid: number;
    name: string;
    cpu_percent: number;
    memory_percent: number;
    state: string;
  }>;

  return rows.map((r) => ({
    pid: r.pid,
    name: r.name,
    cpuPercent: r.cpu_percent,
    memoryPercent: r.memory_percent,
    state: r.state,
  }));
}

// ============================================================
// METHOD B: CSV IMPORT & IMPORTED METRICS
// ============================================================

export function getExistingCsvMetricKeys(): Set<string> {
  const db = getDatabase();
  const rows = db.prepare(`SELECT server_id, timestamp FROM imported_metrics`).all() as Array<{
    server_id: string;
    timestamp: string;
  }>;
  return new Set(rows.map((r) => `${r.server_id}::${r.timestamp}::CSV Import`));
}

export function recordCsvImportBatch(input: {
  filename: string;
  uploadedAt: string;
  totalRows: number;
  acceptedRows: ValidCsvMetricRow[];
  rejectedCount: number;
  duplicateCount: number;
  status: 'Accepted' | 'Partial' | 'Rejected';
  errorSummary: string;
}): CsvImportHistoryRecord {
  const db = getDatabase();
  const tempCode = `IMP-TMP-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const res = db
    .prepare(
      `INSERT INTO csv_imports (
        import_code, filename, uploaded_at, total_rows, accepted_rows,
        rejected_rows, duplicate_rows, status, error_summary
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      tempCode,
      input.filename,
      input.uploadedAt,
      input.totalRows,
      input.acceptedRows.length,
      input.rejectedCount,
      input.duplicateCount,
      input.status,
      input.errorSummary,
    );

  const importId = Number(res.lastInsertRowid);
  const importCode = `IMP-${String(1000 + importId)}`;
  db.prepare(`UPDATE csv_imports SET import_code = ? WHERE id = ?`).run(importCode, importId);

  const insertMetric = db.prepare(`
    INSERT OR IGNORE INTO imported_metrics (
      import_id, server_id, server_name, server_type, timestamp,
      cpu_usage, memory_usage, disk_usage, network_upload, network_download,
      service_status, imported_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const row of input.acceptedRows) {
    insertMetric.run(
      importId,
      row.serverId,
      row.serverName,
      row.serverType,
      row.timestamp,
      row.cpuUsage,
      row.memoryUsage,
      row.diskUsage,
      row.networkUpload,
      row.networkDownload,
      row.serviceStatus,
      input.uploadedAt,
    );
  }

  return {
    id: importId,
    importCode,
    filename: input.filename,
    uploadedAt: input.uploadedAt,
    totalRows: input.totalRows,
    acceptedRows: input.acceptedRows.length,
    rejectedRows: input.rejectedCount,
    duplicateRows: input.duplicateCount,
    status: input.status,
    errorSummary: input.errorSummary,
  };
}

export function getCsvImportHistory(limit = 50): CsvImportHistoryRecord[] {
  const db = getDatabase();
  const rows = db
    .prepare(
      `SELECT id, import_code, filename, uploaded_at, total_rows, accepted_rows,
              rejected_rows, duplicate_rows, status, error_summary
       FROM csv_imports ORDER BY id DESC LIMIT ?`,
    )
    .all(limit) as Array<{
    id: number;
    import_code: string;
    filename: string;
    uploaded_at: string;
    total_rows: number;
    accepted_rows: number;
    rejected_rows: number;
    duplicate_rows: number;
    status: 'Accepted' | 'Partial' | 'Rejected';
    error_summary: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    importCode: r.import_code,
    filename: r.filename,
    uploadedAt: r.uploaded_at,
    totalRows: r.total_rows,
    acceptedRows: r.accepted_rows,
    rejectedRows: r.rejected_rows,
    duplicateRows: r.duplicate_rows,
    status: r.status,
    errorSummary: r.error_summary,
  }));
}

export function getImportedMetrics(limit = 200, serverId?: string): ImportedMetricRecord[] {
  const db = getDatabase();
  const safeLimit = Math.min(Math.max(1, limit), 500);
  const rows = (
    serverId
      ? db
          .prepare(
            `SELECT id, import_id, server_id, server_name, server_type, timestamp,
                    cpu_usage, memory_usage, disk_usage, network_upload, network_download,
                    service_status, imported_at
             FROM imported_metrics WHERE server_id = ?
             ORDER BY timestamp DESC, id DESC LIMIT ?`,
          )
          .all(serverId, safeLimit)
      : db
          .prepare(
            `SELECT id, import_id, server_id, server_name, server_type, timestamp,
                    cpu_usage, memory_usage, disk_usage, network_upload, network_download,
                    service_status, imported_at
             FROM imported_metrics
             ORDER BY timestamp DESC, id DESC LIMIT ?`,
          )
          .all(safeLimit)
  ) as Array<{
    id: number;
    import_id: number;
    server_id: string;
    server_name: string;
    server_type: HospitalServerType;
    timestamp: string;
    cpu_usage: number;
    memory_usage: number;
    disk_usage: number;
    network_upload: number;
    network_download: number;
    service_status: DemoServiceStatus;
    imported_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    importId: r.import_id,
    serverId: r.server_id,
    serverName: r.server_name,
    serverType: r.server_type,
    timestamp: r.timestamp,
    cpuUsage: r.cpu_usage,
    memoryUsage: r.memory_usage,
    diskUsage: r.disk_usage,
    networkUpload: r.network_upload,
    networkDownload: r.network_download,
    serviceStatus: r.service_status,
    importedAt: r.imported_at,
    dataSource: 'CSV Import',
  }));
}

export function getLatestImportedPerServer(): ImportedMetricRecord[] {
  const db = getDatabase();
  const rows = db
    .prepare(
      `SELECT m.id, m.import_id, m.server_id, m.server_name, m.server_type, m.timestamp,
              m.cpu_usage, m.memory_usage, m.disk_usage, m.network_upload, m.network_download,
              m.service_status, m.imported_at
       FROM imported_metrics m
       INNER JOIN (
         SELECT server_id, MAX(timestamp) AS max_ts
         FROM imported_metrics
         GROUP BY server_id
       ) latest ON m.server_id = latest.server_id AND m.timestamp = latest.max_ts
       ORDER BY m.server_name ASC`,
    )
    .all() as Array<{
    id: number;
    import_id: number;
    server_id: string;
    server_name: string;
    server_type: HospitalServerType;
    timestamp: string;
    cpu_usage: number;
    memory_usage: number;
    disk_usage: number;
    network_upload: number;
    network_download: number;
    service_status: DemoServiceStatus;
    imported_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    importId: r.import_id,
    serverId: r.server_id,
    serverName: r.server_name,
    serverType: r.server_type,
    timestamp: r.timestamp,
    cpuUsage: r.cpu_usage,
    memoryUsage: r.memory_usage,
    diskUsage: r.disk_usage,
    networkUpload: r.network_upload,
    networkDownload: r.network_download,
    serviceStatus: r.service_status,
    importedAt: r.imported_at,
    dataSource: 'CSV Import',
  }));
}

export function getImportedMetricsStats(): { totalCount: number; latestTimestamp: string | null } {
  const db = getDatabase();
  const row = db
    .prepare(`SELECT COUNT(*) AS totalCount, MAX(timestamp) AS latestTimestamp FROM imported_metrics`)
    .get() as { totalCount: number; latestTimestamp: string | null };
  return row;
}

export function getImportedHistoryForServer(serverId: string, limit = 60): MetricHistoryPoint[] {
  const db = getDatabase();
  const rows = db
    .prepare(
      `SELECT id, timestamp, cpu_usage, memory_usage, disk_usage, network_upload, network_download
       FROM (
         SELECT id, timestamp, cpu_usage, memory_usage, disk_usage, network_upload, network_download
         FROM imported_metrics
         WHERE server_id = ?
         ORDER BY timestamp DESC, id DESC
         LIMIT ?
       )
       ORDER BY timestamp ASC, id ASC`,
    )
    .all(serverId, limit) as Array<{
    id: number;
    timestamp: string;
    cpu_usage: number;
    memory_usage: number;
    disk_usage: number;
    network_upload: number;
    network_download: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    timestamp: r.timestamp,
    cpuPercent: r.cpu_usage,
    memoryPercent: r.memory_usage,
    diskPercent: r.disk_usage,
    netUploadKbps: r.network_upload,
    netDownloadKbps: r.network_download,
  }));
}

// ============================================================
// METHOD C: CONTROLLED DEMO MODE (OPTIONAL, RESETTABLE)
// ============================================================

export function initializeDemoDataset(): void {
  const db = getDatabase();
  const now = new Date().toISOString();
  setSetting('demo_cleared', '0');

  const insertSim = db.prepare(`
    INSERT OR IGNORE INTO simulated_servers (
      name, role, linked_service, cpu_percent, memory_percent, disk_percent,
      net_upload_kbps, net_download_kbps, simulated_load_mode, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Normal', ?)
  `);

  const demoServers: Array<[string, string, string, number, number, number, number, number]> = [
    ['Hospital HIS Server (Demo)', 'Hospital Information System (HIS) Server', 'Patient Record Service (Demo)', 38.4, 54.0, 44.5, 42.0, 96.5],
    ['Laboratory Server (Demo)', 'Laboratory Server', 'Laboratory Service (Demo)', 34.2, 52.1, 48.0, 28.4, 64.2],
    ['Pharmacy Server (Demo)', 'Pharmacy Server', 'Pharmacy Service (Demo)', 28.4, 46.8, 41.2, 18.2, 42.5],
    ['Billing Server (Demo)', 'Billing Server', 'Billing Service (Demo)', 24.0, 43.5, 37.6, 15.6, 36.8],
    ['Medical Imaging Server (Demo)', 'Medical Imaging Server', 'Medical Imaging Service (Demo)', 42.6, 61.3, 58.4, 84.5, 192.4],
  ];

  for (const row of demoServers) {
    insertSim.run(row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7], now);
  }

  const insertSvc = db.prepare(`
    INSERT OR IGNORE INTO service_statuses (
      server_id, server_name, service_name, data_source, status, recovery_mode,
      recovery_status, auto_recovery_enabled, simulate_failure_next, failure_count, last_checked
    ) VALUES (?, ?, ?, 'Demo Simulation', 'Active', 'Simulated Only', 'Healthy', 1, 0, 0, ?)
  `);

  for (const row of demoServers) {
    const serverId = `DEMO-${row[0].toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/-+$/, '')}`;
    insertSvc.run(serverId, row[0], row[2], now);
  }
}

export function resetDemoDataset(): void {
  const db = getDatabase();
  db.exec(`
    DELETE FROM simulated_servers;
    DELETE FROM services;
    DELETE FROM service_statuses WHERE data_source = 'Demo Simulation';
    DELETE FROM alerts WHERE data_source = 'Demo Simulation';
    DELETE FROM active_conditions WHERE data_source = 'Demo Simulation';
  `);
  setSetting('demo_cleared', '1');
}

export function getSimulatedServers(): SimulatedServerRow[] {
  const db = getDatabase();
  const rows = db
    .prepare(
      `SELECT name, role, linked_service, cpu_percent, memory_percent, disk_percent,
              net_upload_kbps, net_download_kbps, simulated_load_mode, updated_at
       FROM simulated_servers ORDER BY name ASC`,
    )
    .all() as Array<{
    name: string;
    role: string;
    linked_service: string;
    cpu_percent: number;
    memory_percent: number;
    disk_percent: number;
    net_upload_kbps: number;
    net_download_kbps: number;
    simulated_load_mode: 'Normal' | 'Warning' | 'Critical';
    updated_at: string;
  }>;

  return rows.map((row) => ({
    serverId: `DEMO-${row.name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/-+$/, '')}`,
    name: row.name,
    role: row.role,
    linkedService: row.linked_service,
    cpuPercent: row.cpu_percent,
    memoryPercent: row.memory_percent,
    diskPercent: row.disk_percent,
    netUploadKbps: row.net_upload_kbps,
    netDownloadKbps: row.net_download_kbps,
    simulatedLoadMode: row.simulated_load_mode,
    updatedAt: row.updated_at,
  }));
}

export function updateSimulatedServerMetrics(
  name: string,
  metrics: {
    cpuPercent: number;
    memoryPercent: number;
    diskPercent: number;
    netUploadKbps: number;
    netDownloadKbps: number;
    simulatedLoadMode: 'Normal' | 'Warning' | 'Critical';
  },
): boolean {
  const db = getDatabase();
  const res = db
    .prepare(
      `UPDATE simulated_servers
       SET cpu_percent = ?, memory_percent = ?, disk_percent = ?,
           net_upload_kbps = ?, net_download_kbps = ?, simulated_load_mode = ?, updated_at = ?
       WHERE name = ?`,
    )
    .run(
      metrics.cpuPercent,
      metrics.memoryPercent,
      metrics.diskPercent,
      metrics.netUploadKbps,
      metrics.netDownloadKbps,
      metrics.simulatedLoadMode,
      new Date().toISOString(),
      name,
    );
  return Number(res.changes) > 0;
}

// ============================================================
// SERVICE STATUSES, COMMANDS & RECOVERY HISTORY
// ============================================================

export function upsertServiceStatus(input: {
  serverId: string;
  serverName: string;
  serviceName: string;
  dataSource: DataSource;
  status: DemoServiceStatus;
  recoveryMode: 'Authorized Agent' | 'Simulated Only' | 'Manual Only';
  recoveryStatus: string;
  lastChecked: string;
}): void {
  const db = getDatabase();
  db.prepare(
    `INSERT INTO service_statuses (
      server_id, server_name, service_name, data_source, status, recovery_mode,
      recovery_status, auto_recovery_enabled, simulate_failure_next, failure_count, last_checked
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)
    ON CONFLICT(server_id, service_name, data_source) DO UPDATE SET
      server_name = excluded.server_name,
      status = excluded.status,
      recovery_mode = excluded.recovery_mode,
      recovery_status = excluded.recovery_status,
      last_checked = excluded.last_checked`,
  ).run(
    input.serverId,
    input.serverName,
    input.serviceName,
    input.dataSource,
    input.status,
    input.recoveryMode,
    input.recoveryStatus,
    input.lastChecked,
  );
}

export function getAllServiceStatuses(): ServiceRecord[] {
  const db = getDatabase();
  const registeredMap = new Map(getRegisteredServers().map((s) => [s.serverId, s]));

  const rows = db
    .prepare(
      `SELECT id, server_id, server_name, service_name, data_source, status,
              recovery_mode, recovery_status, auto_recovery_enabled,
              simulate_failure_next, failure_count, last_checked
       FROM service_statuses
       ORDER BY CASE data_source WHEN 'Live Agent' THEN 0 WHEN 'CSV Import' THEN 1 ELSE 2 END, id ASC`,
    )
    .all() as Array<{
    id: number;
    server_id: string;
    server_name: string;
    service_name: string;
    data_source: DataSource;
    status: DemoServiceStatus;
    recovery_mode: 'Authorized Agent' | 'Simulated Only' | 'Manual Only';
    recovery_status: string;
    auto_recovery_enabled: number;
    simulate_failure_next: number;
    failure_count: number;
    last_checked: string;
  }>;

  return rows.map((row) => {
    const reg = registeredMap.get(row.server_id);
    const canTriggerActualRecovery =
      row.data_source === 'Live Agent' &&
      Boolean(reg) &&
      reg!.connectionStatus === 'Connected' &&
      reg!.supportsRecovery &&
      reg!.authorizedRecoveryEnabled &&
      reg!.authorizedServices.includes(row.service_name);

    return {
      id: row.id,
      serverId: row.server_id,
      serverName: row.server_name,
      name: row.service_name,
      dataSource: row.data_source,
      status: row.status,
      recoveryMode:
        row.data_source === 'Demo Simulation'
          ? 'Simulated Only'
          : canTriggerActualRecovery
            ? 'Authorized Agent'
            : 'Manual Only',
      lastChecked: row.last_checked,
      recoveryStatus: row.recovery_status,
      autoRecoveryEnabled: row.auto_recovery_enabled === 1,
      simulateFailureNext: row.simulate_failure_next === 1,
      failureCount: row.failure_count,
      canTriggerActualRecovery,
    };
  });
}

export function getServiceById(id: number): ServiceRecord | null {
  return getAllServiceStatuses().find((s) => s.id === id) ?? null;
}

export function updateServiceStatusById(
  id: number,
  patch: Partial<{
    status: DemoServiceStatus;
    lastChecked: string;
    recoveryStatus: string;
    autoRecoveryEnabled: boolean;
    simulateFailureNext: boolean;
    failureCount: number;
  }>,
): void {
  const db = getDatabase();
  const current = db
    .prepare(
      `SELECT status, last_checked, recovery_status, auto_recovery_enabled, simulate_failure_next, failure_count
       FROM service_statuses WHERE id = ?`,
    )
    .get(id) as
    | {
        status: DemoServiceStatus;
        last_checked: string;
        recovery_status: string;
        auto_recovery_enabled: number;
        simulate_failure_next: number;
        failure_count: number;
      }
    | undefined;
  if (!current) return;

  db.prepare(
    `UPDATE service_statuses
     SET status = ?, last_checked = ?, recovery_status = ?,
         auto_recovery_enabled = ?, simulate_failure_next = ?, failure_count = ?
     WHERE id = ?`,
  ).run(
    patch.status ?? current.status,
    patch.lastChecked ?? current.last_checked,
    patch.recoveryStatus ?? current.recovery_status,
    patch.autoRecoveryEnabled !== undefined
      ? patch.autoRecoveryEnabled
        ? 1
        : 0
      : current.auto_recovery_enabled,
    patch.simulateFailureNext !== undefined
      ? patch.simulateFailureNext
        ? 1
        : 0
      : current.simulate_failure_next,
    patch.failureCount ?? current.failure_count,
    id,
  );
}

export function insertRecoveryHistory(input: {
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
}): RecoveryHistoryRecord {
  const db = getDatabase();
  const tempCode = `REC-TMP-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const res = db
    .prepare(
      `INSERT INTO recovery_history (
        recovery_code, timestamp, server_id, server_name, service_name,
        data_source, recovery_type, action_taken, authorized_by, result, details
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      tempCode,
      input.timestamp,
      input.serverId,
      input.serverName,
      input.serviceName,
      input.dataSource,
      input.recoveryType,
      input.actionTaken,
      input.authorizedBy,
      input.result,
      input.details,
    );

  const id = Number(res.lastInsertRowid);
  const recoveryCode = `REC-${String(1000 + id)}`;
  db.prepare(`UPDATE recovery_history SET recovery_code = ? WHERE id = ?`).run(recoveryCode, id);

  return {
    id,
    recoveryCode,
    ...input,
  };
}

export function getRecoveryHistory(limit = 50): RecoveryHistoryRecord[] {
  const db = getDatabase();
  const rows = db
    .prepare(
      `SELECT id, recovery_code, timestamp, server_id, server_name, service_name,
              data_source, recovery_type, action_taken, authorized_by, result, details
       FROM recovery_history ORDER BY id DESC LIMIT ?`,
    )
    .all(limit) as Array<{
    id: number;
    recovery_code: string;
    timestamp: string;
    server_id: string;
    server_name: string;
    service_name: string;
    data_source: DataSource;
    recovery_type: 'Simulated Recovery' | 'Authorized Agent Recovery' | 'Manual Recovery';
    action_taken: string;
    authorized_by: string;
    result: string;
    details: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    recoveryCode: r.recovery_code,
    timestamp: r.timestamp,
    serverId: r.server_id,
    serverName: r.server_name,
    serviceName: r.service_name,
    dataSource: r.data_source,
    recoveryType: r.recovery_type,
    actionTaken: r.action_taken,
    authorizedBy: r.authorized_by,
    result: r.result,
    details: r.details,
  }));
}

export function enqueueRecoveryCommand(input: {
  serverId: string;
  serviceName: string;
  action: 'restart' | 'start';
}): RecoveryCommandRow {
  const db = getDatabase();
  const now = new Date().toISOString();
  const tempCode = `CMD-TMP-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const res = db
    .prepare(
      `INSERT INTO recovery_commands (command_code, server_id, service_name, action, status, requested_at)
       VALUES (?, ?, ?, ?, 'Pending', ?)`,
    )
    .run(tempCode, input.serverId, input.serviceName, input.action, now);

  const id = Number(res.lastInsertRowid);
  const commandCode = `CMD-${String(1000 + id)}`;
  db.prepare(`UPDATE recovery_commands SET command_code = ? WHERE id = ?`).run(commandCode, id);

  return {
    id,
    commandCode,
    serverId: input.serverId,
    serviceName: input.serviceName,
    action: input.action,
    status: 'Pending',
    requestedAt: now,
    completedAt: null,
    resultMessage: null,
  };
}

export function claimPendingRecoveryCommands(serverId: string): RecoveryCommandRow[] {
  const db = getDatabase();
  const rows = db
    .prepare(
      `SELECT id, command_code, server_id, service_name, action, status, requested_at, completed_at, result_message
       FROM recovery_commands
       WHERE server_id = ? AND status = 'Pending'
       ORDER BY id ASC`,
    )
    .all(serverId) as Array<{
    id: number;
    command_code: string;
    server_id: string;
    service_name: string;
    action: 'restart' | 'start';
    status: 'Pending' | 'Dispatched' | 'Succeeded' | 'Failed' | 'Rejected';
    requested_at: string;
    completed_at: string | null;
    result_message: string | null;
  }>;

  const markDispatched = db.prepare(
    `UPDATE recovery_commands SET status = 'Dispatched' WHERE id = ?`,
  );
  for (const r of rows) {
    markDispatched.run(r.id);
  }

  return rows.map((r) => ({
    id: r.id,
    commandCode: r.command_code,
    serverId: r.server_id,
    serviceName: r.service_name,
    action: r.action,
    status: 'Dispatched',
    requestedAt: r.requested_at,
    completedAt: r.completed_at,
    resultMessage: r.result_message,
  }));
}

export function completeRecoveryCommand(input: {
  serverId: string;
  commandCode: string;
  succeeded: boolean;
  resultMessage: string;
}): RecoveryCommandRow | null {
  const db = getDatabase();
  const row = db
    .prepare(
      `SELECT id, command_code, server_id, service_name, action, status, requested_at
       FROM recovery_commands WHERE command_code = ? AND server_id = ?`,
    )
    .get(input.commandCode, input.serverId) as
    | {
        id: number;
        command_code: string;
        server_id: string;
        service_name: string;
        action: 'restart' | 'start';
        status: string;
        requested_at: string;
      }
    | undefined;

  if (!row) return null;
  const completedAt = new Date().toISOString();
  const nextStatus = input.succeeded ? 'Succeeded' : 'Failed';
  db.prepare(
    `UPDATE recovery_commands
     SET status = ?, completed_at = ?, result_message = ?
     WHERE id = ?`,
  ).run(nextStatus, completedAt, input.resultMessage, row.id);

  return {
    id: row.id,
    commandCode: row.command_code,
    serverId: row.server_id,
    serviceName: row.service_name,
    action: row.action,
    status: nextStatus,
    requestedAt: row.requested_at,
    completedAt,
    resultMessage: input.resultMessage,
  };
}

// ============================================================
// ALERTS & ACTIVE CONDITIONS
// ============================================================

export function insertAlert(input: {
  timestamp: string;
  serverId: string;
  serverName: string;
  dataSource: DataSource;
  detectionType: DetectionType;
  resourceType: ResourceType;
  usageValue: string;
  severity: Severity;
  description: string;
}): AlertRecord {
  const db = getDatabase();
  const tempCode = `ALT-TMP-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const res = db
    .prepare(
      `INSERT INTO alerts (
        alert_code, timestamp, server_id, server_name, data_source, detection_type,
        resource_type, usage_value, severity, description, acknowledged
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    )
    .run(
      tempCode,
      input.timestamp,
      input.serverId,
      input.serverName,
      input.dataSource,
      input.detectionType,
      input.resourceType,
      input.usageValue,
      input.severity,
      input.description,
    );

  const id = Number(res.lastInsertRowid);
  const alertCode = `ALT-${String(1000 + id)}`;
  db.prepare(`UPDATE alerts SET alert_code = ? WHERE id = ?`).run(alertCode, id);

  return {
    id,
    alertCode,
    timestamp: input.timestamp,
    serverId: input.serverId,
    serverName: input.serverName,
    dataSource: input.dataSource,
    detectionType: input.detectionType,
    resourceType: input.resourceType,
    usageValue: input.usageValue,
    severity: input.severity,
    description: input.description,
    acknowledged: false,
  };
}

export function getAlerts(filters?: {
  severity?: string;
  dataSource?: string;
  limit?: number;
}): AlertRecord[] {
  const db = getDatabase();
  const limit = Math.min(Math.max(1, filters?.limit ?? 100), 300);
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (filters?.severity && ['Normal', 'Warning', 'Critical'].includes(filters.severity)) {
    conditions.push('severity = ?');
    params.push(filters.severity);
  }
  if (
    filters?.dataSource &&
    ['Live Agent', 'CSV Import', 'Demo Simulation'].includes(filters.dataSource)
  ) {
    conditions.push('data_source = ?');
    params.push(filters.dataSource);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT id, alert_code, timestamp, server_id, server_name, data_source, detection_type,
              resource_type, usage_value, severity, description, acknowledged
       FROM alerts ${where} ORDER BY id DESC LIMIT ?`,
    )
    .all(...params) as Array<{
    id: number;
    alert_code: string;
    timestamp: string;
    server_id: string;
    server_name: string;
    data_source: DataSource;
    detection_type: DetectionType;
    resource_type: ResourceType;
    usage_value: string;
    severity: Severity;
    description: string;
    acknowledged: number;
  }>;

  return rows.map((row) => ({
    id: row.id,
    alertCode: row.alert_code,
    timestamp: row.timestamp,
    serverId: row.server_id,
    serverName: row.server_name,
    dataSource: row.data_source,
    detectionType: row.detection_type,
    resourceType: row.resource_type,
    usageValue: row.usage_value,
    severity: row.severity,
    description: row.description,
    acknowledged: row.acknowledged === 1,
  }));
}

export function getPersistedConditionSeverity(
  serverId: string,
  dataSource: DataSource,
  detectionType: DetectionType,
  resourceType: ResourceType,
): Severity | undefined {
  const db = getDatabase();
  const row = db
    .prepare(
      `SELECT severity FROM active_conditions
       WHERE server_id = ? AND data_source = ? AND detection_type = ? AND resource_type = ?`,
    )
    .get(serverId, dataSource, detectionType, resourceType) as { severity: Severity } | undefined;
  return row?.severity;
}

export function upsertPersistedConditionSeverity(input: {
  serverId: string;
  serverName: string;
  dataSource: DataSource;
  detectionType: DetectionType;
  resourceType: ResourceType;
  severity: Severity;
  updatedAt: string;
}): void {
  const db = getDatabase();
  db.prepare(
    `INSERT INTO active_conditions (
      server_id, server_name, data_source, detection_type, resource_type, severity, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(server_id, data_source, detection_type, resource_type)
    DO UPDATE SET server_name = excluded.server_name, severity = excluded.severity, updated_at = excluded.updated_at`,
  ).run(
    input.serverId,
    input.serverName,
    input.dataSource,
    input.detectionType,
    input.resourceType,
    input.severity,
    input.updatedAt,
  );
}

export function getActiveConditions(): ActiveConditionRecord[] {
  const db = getDatabase();
  const rows = db
    .prepare(
      `SELECT server_id, server_name, data_source, detection_type, resource_type, severity, updated_at
       FROM active_conditions
       ORDER BY CASE severity WHEN 'Critical' THEN 0 WHEN 'Warning' THEN 1 ELSE 2 END,
                data_source ASC, server_name ASC`,
    )
    .all() as Array<{
    server_id: string;
    server_name: string;
    data_source: DataSource;
    detection_type: DetectionType;
    resource_type: ResourceType;
    severity: Severity;
    updated_at: string;
  }>;

  return rows.map((row) => ({
    serverId: row.server_id,
    serverName: row.server_name,
    dataSource: row.data_source,
    detectionType: row.detection_type,
    resourceType: row.resource_type,
    severity: row.severity,
    updatedAt: row.updated_at,
  }));
}

export function getAlertCounts(): AlertCounts {
  const db = getDatabase();
  const row = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         COALESCE(SUM(CASE WHEN acknowledged = 0 THEN 1 ELSE 0 END), 0) AS unread,
         COALESCE(SUM(CASE WHEN severity = 'Normal' THEN 1 ELSE 0 END), 0) AS normal,
         COALESCE(SUM(CASE WHEN severity = 'Warning' THEN 1 ELSE 0 END), 0) AS warning,
         COALESCE(SUM(CASE WHEN severity = 'Critical' THEN 1 ELSE 0 END), 0) AS critical,
         COALESCE(SUM(CASE WHEN data_source = 'Live Agent' THEN 1 ELSE 0 END), 0) AS liveAgent,
         COALESCE(SUM(CASE WHEN data_source = 'CSV Import' THEN 1 ELSE 0 END), 0) AS csvImport,
         COALESCE(SUM(CASE WHEN data_source = 'Demo Simulation' THEN 1 ELSE 0 END), 0) AS demoSimulation
       FROM alerts`,
    )
    .get() as {
    total: number;
    unread: number;
    normal: number;
    warning: number;
    critical: number;
    liveAgent: number;
    csvImport: number;
    demoSimulation: number;
  };

  return {
    total: row.total,
    unread: row.unread,
    normal: row.normal,
    warning: row.warning,
    critical: row.critical,
    bySource: {
      liveAgent: row.liveAgent,
      csvImport: row.csvImport,
      demoSimulation: row.demoSimulation,
    },
  };
}

export function acknowledgeAlert(id: number): boolean {
  const db = getDatabase();
  const res = db.prepare(`UPDATE alerts SET acknowledged = 1 WHERE id = ?`).run(id);
  return Number(res.changes) > 0;
}

export function acknowledgeAllAlerts(): number {
  const db = getDatabase();
  const res = db.prepare(`UPDATE alerts SET acknowledged = 1 WHERE acknowledged = 0`).run();
  return Number(res.changes);
}

// ============================================================
// AUDIT ACTIVITY LOGS & LOCAL HOST DIAGNOSTICS
// ============================================================

export function insertActivityLog(input: {
  timestamp: string;
  eventType: EventType;
  targetName: string;
  dataSource?: DataSource | 'System';
  severity: Severity;
  description: string;
  actionTaken: string;
  result: string;
}): ActivityLogRecord | null {
  const db = getDatabase();
  const source = input.dataSource ?? 'System';

  const latestForTarget = db
    .prepare(
      `SELECT severity, description, action_taken, result
       FROM activity_logs
       WHERE event_type = ? AND target_name = ? AND data_source = ?
       ORDER BY id DESC LIMIT 1`,
    )
    .get(input.eventType, input.targetName, source) as
    | { severity: string; description: string; action_taken: string; result: string }
    | undefined;

  if (
    latestForTarget &&
    latestForTarget.severity === input.severity &&
    latestForTarget.description === input.description &&
    latestForTarget.action_taken === input.actionTaken &&
    latestForTarget.result === input.result
  ) {
    return null;
  }

  const tempCode = `LOG-TMP-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const res = db
    .prepare(
      `INSERT INTO activity_logs (log_code, timestamp, event_type, target_name, data_source, severity, description, action_taken, result)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      tempCode,
      input.timestamp,
      input.eventType,
      input.targetName,
      source,
      input.severity,
      input.description,
      input.actionTaken,
      input.result,
    );

  const id = Number(res.lastInsertRowid);
  const logCode = `LOG-${String(1000 + id)}`;
  db.prepare(`UPDATE activity_logs SET log_code = ? WHERE id = ?`).run(logCode, id);

  return {
    id,
    logCode,
    timestamp: input.timestamp,
    eventType: input.eventType,
    targetName: input.targetName,
    dataSource: source,
    severity: input.severity,
    description: input.description,
    actionTaken: input.actionTaken,
    result: input.result,
  };
}

export function getActivityLogs(filters?: {
  search?: string;
  severity?: string;
  eventType?: string;
  limit?: number;
}): ActivityLogRecord[] {
  const db = getDatabase();
  const limit = Math.min(Math.max(1, filters?.limit ?? 200), 500);
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (filters?.severity && ['Normal', 'Warning', 'Critical'].includes(filters.severity)) {
    conditions.push('severity = ?');
    params.push(filters.severity);
  }

  if (
    filters?.eventType &&
    [
      'Monitoring',
      'Threshold Alert',
      'Predictive Alert',
      'Network Anomaly',
      'Service Control',
      'Auto Recovery',
      'CSV Import',
      'Registration',
      'System',
    ].includes(filters.eventType)
  ) {
    conditions.push('event_type = ?');
    params.push(filters.eventType);
  }

  if (filters?.search && filters.search.trim().length > 0) {
    const term = `%${filters.search.trim()}%`;
    conditions.push(
      '(log_code LIKE ? OR target_name LIKE ? OR description LIKE ? OR action_taken LIKE ? OR result LIKE ?)',
    );
    params.push(term, term, term, term, term);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT id, log_code, timestamp, event_type, target_name, data_source, severity, description, action_taken, result
       FROM activity_logs ${whereClause} ORDER BY id DESC LIMIT ?`,
    )
    .all(...params) as Array<{
    id: number;
    log_code: string;
    timestamp: string;
    event_type: EventType;
    target_name: string;
    data_source: DataSource | 'System';
    severity: Severity;
    description: string;
    action_taken: string;
    result: string;
  }>;

  return rows.map((row) => ({
    id: row.id,
    logCode: row.log_code,
    timestamp: row.timestamp,
    eventType: row.event_type,
    targetName: row.target_name,
    dataSource: row.data_source,
    severity: row.severity,
    description: row.description,
    actionTaken: row.action_taken,
    result: row.result,
  }));
}

export function getLiveAndImportedReportAverages(): {
  liveAverages: Array<{
    serverId: string;
    serverName: string;
    sampleCount: number;
    avgCpu: number;
    avgMemory: number;
    avgDisk: number;
    avgNetDown: number;
    avgNetUp: number;
  }>;
  importedAverages: Array<{
    serverId: string;
    serverName: string;
    sampleCount: number;
    avgCpu: number;
    avgMemory: number;
    avgDisk: number;
    avgNetDown: number;
    avgNetUp: number;
  }>;
} {
  const db = getDatabase();
  const liveRows = db
    .prepare(
      `SELECT r.server_id, s.server_name, COUNT(*) AS sample_count,
              AVG(r.cpu_usage) AS avg_cpu, AVG(r.memory_usage) AS avg_mem,
              AVG(r.disk_usage) AS avg_disk, AVG(r.network_download) AS avg_down,
              AVG(r.network_upload) AS avg_up
       FROM live_agent_readings r
       INNER JOIN registered_servers s ON s.server_id = r.server_id
       GROUP BY r.server_id, s.server_name
       ORDER BY s.server_name ASC`,
    )
    .all() as Array<{
    server_id: string;
    server_name: string;
    sample_count: number;
    avg_cpu: number;
    avg_mem: number;
    avg_disk: number;
    avg_down: number;
    avg_up: number;
  }>;

  const impRows = db
    .prepare(
      `SELECT server_id, MAX(server_name) AS server_name, COUNT(*) AS sample_count,
              AVG(cpu_usage) AS avg_cpu, AVG(memory_usage) AS avg_mem,
              AVG(disk_usage) AS avg_disk, AVG(network_download) AS avg_down,
              AVG(network_upload) AS avg_up
       FROM imported_metrics
       GROUP BY server_id
       ORDER BY server_name ASC`,
    )
    .all() as Array<{
    server_id: string;
    server_name: string;
    sample_count: number;
    avg_cpu: number;
    avg_mem: number;
    avg_disk: number;
    avg_down: number;
    avg_up: number;
  }>;

  return {
    liveAverages: liveRows.map((r) => ({
      serverId: r.server_id,
      serverName: r.server_name,
      sampleCount: r.sample_count,
      avgCpu: round2(r.avg_cpu),
      avgMemory: round2(r.avg_mem),
      avgDisk: round2(r.avg_disk),
      avgNetDown: round2(r.avg_down),
      avgNetUp: round2(r.avg_up),
    })),
    importedAverages: impRows.map((r) => ({
      serverId: r.server_id,
      serverName: r.server_name,
      sampleCount: r.sample_count,
      avgCpu: round2(r.avg_cpu),
      avgMemory: round2(r.avg_mem),
      avgDisk: round2(r.avg_disk),
      avgNetDown: round2(r.avg_down),
      avgNetUp: round2(r.avg_up),
    })),
  };
}
