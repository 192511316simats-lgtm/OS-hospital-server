#!/usr/bin/env python3
"""
Standalone Python Flask Backend for:
INTELLIGENT HOSPITAL SERVER RESOURCE MONITORING AND AUTOMATED SERVICE MANAGEMENT SYSTEM

Shares the exact SQLite schema (data/hospital_monitor.db) and REST API contract
with the Vite/Express runtime so the project can also be run directly via Flask:
  pip install -r flask_backend/requirements.txt
  python3 flask_backend/app.py
"""

from __future__ import annotations

import csv
import hashlib
import hmac
import io
import json
import math
import os
import re
import secrets
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from flask import Flask, Response, jsonify, request, send_from_directory

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
DB_PATH = DATA_DIR / "hospital_monitor.db"
DIST_DIR = BASE_DIR / "dist"
TEMPLATE_CSV_PATH = BASE_DIR / "templates" / "monitoring_template.csv"

HOSPITAL_SERVER_TYPES = [
    "Hospital Information System (HIS) Server",
    "Laboratory Server",
    "Pharmacy Server",
    "Billing Server",
    "Medical Imaging Server",
]

THRESHOLDS = {
    "CPU": {"warning": 70.0, "critical": 90.0},
    "Memory": {"warning": 75.0, "critical": 90.0},
    "Disk": {"warning": 80.0, "critical": 90.0},
}

REQUIRED_CSV_COLUMNS = [
    "server_id",
    "server_name",
    "server_type",
    "timestamp",
    "cpu_usage",
    "memory_usage",
    "disk_usage",
    "network_upload",
    "network_download",
    "service_status",
]

PROTECTED_SERVICES = {
    "init",
    "systemd",
    "systemd-journald",
    "systemd-udevd",
    "sshd",
    "ssh",
    "dbus",
    "kernel",
    "launchd",
    "wininit",
    "csrss",
    "lsass",
    "services",
    "smss",
}

app = Flask(__name__)


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def get_db() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 5000;")
    conn.execute("PRAGMA journal_mode = DELETE;")
    conn.execute("PRAGMA synchronous = FULL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def init_db() -> None:
    with get_db() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS app_settings (
              key TEXT PRIMARY KEY,
              value TEXT NOT NULL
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
            CREATE TABLE IF NOT EXISTS active_conditions (
              server_id TEXT NOT NULL,
              server_name TEXT NOT NULL,
              data_source TEXT NOT NULL,
              detection_type TEXT NOT NULL,
              resource_type TEXT NOT NULL,
              severity TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              PRIMARY KEY (server_id, data_source, detection_type, resource_type)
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
            """
        )


def hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def is_safe_service(name: str) -> bool:
    cleaned = name.strip()
    if not re.match(r"^[a-zA-Z0-9_.-]{2,64}$", cleaned):
        return False
    return cleaned.lower() not in PROTECTED_SERVICES


def normalize_server_type(raw: str) -> Optional[str]:
    cleaned = raw.strip().lower()
    for canonical in HOSPITAL_SERVER_TYPES:
        if canonical.lower() == cleaned:
            return canonical
    aliases = {
        "his": "Hospital Information System (HIS) Server",
        "his server": "Hospital Information System (HIS) Server",
        "hospital his server": "Hospital Information System (HIS) Server",
        "lab": "Laboratory Server",
        "lab server": "Laboratory Server",
        "pharmacy": "Pharmacy Server",
        "billing": "Billing Server",
        "imaging": "Medical Imaging Server",
        "pacs server": "Medical Imaging Server",
    }
    return aliases.get(cleaned)


def normalize_service_status(raw: str) -> Optional[str]:
    cleaned = raw.strip().lower()
    mapping = {
        "active": "Active",
        "running": "Active",
        "up": "Active",
        "healthy": "Active",
        "inactive": "Inactive",
        "stopped": "Inactive",
        "down": "Inactive",
        "failed": "Failed",
        "error": "Failed",
        "crashed": "Failed",
        "recovering": "Recovering",
        "degraded": "Degraded",
        "warning": "Degraded",
        "unknown": "Unknown",
    }
    return mapping.get(cleaned)


def evaluate_threshold(resource: str, val: float) -> str:
    limits = THRESHOLDS[resource]
    if val >= limits["critical"]:
        return "Critical"
    if val >= limits["warning"]:
        return "Warning"
    return "Normal"


def extract_bearer_token() -> str:
    auth = request.headers.get("Authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return request.headers.get("X-Agent-Token", "").strip()


def verify_agent(db: sqlite3.Connection, server_id: str, raw_token: str) -> Optional[sqlite3.Row]:
    row = db.execute(
        "SELECT * FROM registered_servers WHERE server_id = ?", (server_id,)
    ).fetchone()
    if not row or not raw_token:
        return None
    if hmac.compare_digest(hash_token(raw_token), row["token_hash"]):
        return row
    return None


def record_alert_on_transition(
    db: sqlite3.Connection,
    timestamp: str,
    server_id: str,
    server_name: str,
    data_source: str,
    detection_type: str,
    resource_type: str,
    usage_value: str,
    severity: str,
    description: str,
) -> bool:
    prev = db.execute(
        """SELECT severity FROM active_conditions
           WHERE server_id = ? AND data_source = ? AND detection_type = ? AND resource_type = ?""",
        (server_id, data_source, detection_type, resource_type),
    ).fetchone()

    prev_sev = prev["severity"] if prev else None
    should_insert = (severity != "Normal") if prev_sev is None else (prev_sev != severity)

    db.execute(
        """INSERT INTO active_conditions (
             server_id, server_name, data_source, detection_type, resource_type, severity, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(server_id, data_source, detection_type, resource_type)
           DO UPDATE SET server_name=excluded.server_name, severity=excluded.severity, updated_at=excluded.updated_at""",
        (server_id, server_name, data_source, detection_type, resource_type, severity, timestamp),
    )

    if not should_insert:
        return False

    tmp_code = f"ALT-TMP-{secrets.token_hex(4)}"
    cur = db.execute(
        """INSERT INTO alerts (
             alert_code, timestamp, server_id, server_name, data_source, detection_type,
             resource_type, usage_value, severity, description, acknowledged
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)""",
        (tmp_code, timestamp, server_id, server_name, data_source, detection_type, resource_type, usage_value, severity, description),
    )
    row_id = cur.lastrowid
    db.execute("UPDATE alerts SET alert_code = ? WHERE id = ?", (f"ALT-{1000 + row_id}", row_id))
    return True


def analyze_metrics(
    db: sqlite3.Connection,
    server_id: str,
    server_name: str,
    data_source: str,
    timestamp: str,
    cpu: float,
    mem: float,
    disk: float,
    net_up: float,
    net_down: float,
    history_rows: List[sqlite3.Row],
) -> None:
    for res, val in [("CPU", cpu), ("Memory", mem), ("Disk", disk)]:
        sev = evaluate_threshold(res, val)
        usage_str = f"{val:.2f}%" if res == "Disk" else f"{val:.1f}%"
        desc = (
            f"[{data_source}] {res} usage on {server_name} returned to normal ({usage_str})."
            if sev == "Normal"
            else f"[{data_source}] {res} usage on {server_name} crossed {sev.lower()} threshold at {usage_str}."
        )
        record_alert_on_transition(
            db, timestamp, server_id, server_name, data_source, "Threshold Rule", res, usage_str, sev, desc
        )

    prior_totals = [
        float(r["network_upload"]) + float(r["network_download"])
        for r in history_rows
        if r["timestamp"] < timestamp
    ]
    observed_total = round(max(0.0, net_up) + max(0.0, net_down), 2)
    net_sev = "Normal"
    net_desc = f"[{data_source}] Network throughput on {server_name} normal ({observed_total:.1f} KB/s)."
    if observed_total >= 51200:
        net_sev = "Critical"
        net_desc = f"[{data_source}] High network bandwidth saturation ({observed_total:.1f} KB/s)."
    elif len(prior_totals) >= 5:
        mean = sum(prior_totals) / len(prior_totals)
        std = math.sqrt(sum((x - mean) ** 2 for x in prior_totals) / len(prior_totals))
        if observed_total > max(500.0, mean + 3.0 * max(std, 25.0)) and observed_total > mean * 2.5:
            net_sev = "Critical" if observed_total >= 5000 and observed_total > mean * 5 else "Warning"
            net_desc = f"[{data_source}] Network throughput spike ({observed_total:.1f} KB/s) exceeded 3-sigma baseline ({mean:.1f} KB/s)."

    record_alert_on_transition(
        db,
        timestamp,
        server_id,
        server_name,
        data_source,
        "Network Anomaly",
        "Network",
        f"{observed_total:.1f} KB/s",
        net_sev,
        net_desc,
    )


@app.get("/api/health")
def api_health() -> Response:
    return jsonify({"status": "ok", "runtime": "python-flask-sqlite", "timestamp": utc_now_iso()})


@app.get("/api/servers/registered")
def api_registered_servers() -> Response:
    with get_db() as db:
        rows = db.execute("SELECT * FROM registered_servers ORDER BY created_at ASC").fetchall()
        now_ms = datetime.now(timezone.utc).timestamp() * 1000
        servers = []
        for r in rows:
            last_seen = r["last_seen_at"]
            conn_status = "Disconnected"
            if last_seen:
                try:
                    dt = datetime.fromisoformat(last_seen.replace("Z", "+00:00"))
                    if now_ms - dt.timestamp() * 1000 <= 20000:
                        conn_status = "Connected"
                except ValueError:
                    pass
            servers.append(
                {
                    "serverId": r["server_id"],
                    "serverName": r["server_name"],
                    "serverType": r["server_type"],
                    "tokenPrefix": r["token_prefix"],
                    "connectionStatus": conn_status,
                    "supportsRecovery": bool(r["supports_recovery"]),
                    "authorizedRecoveryEnabled": bool(r["authorized_recovery_enabled"]),
                    "authorizedServices": json.loads(r["authorized_services_json"] or "[]"),
                    "hostname": r["hostname"],
                    "platform": r["platform"],
                    "lastSeenAt": last_seen,
                    "createdAt": r["created_at"],
                }
            )
        return jsonify({"servers": servers})


@app.post("/api/servers/register")
def api_register_server() -> tuple[Response, int] | Response:
    body = request.get_json(silent=True) or {}
    server_id = str(body.get("serverId", "")).strip()
    server_name = str(body.get("serverName", "")).strip()
    server_type = normalize_server_type(str(body.get("serverType", "")))
    if not re.match(r"^[a-zA-Z0-9_-]{3,48}$", server_id):
        return jsonify({"error": "Invalid Server ID format."}), 400
    if len(server_name) < 3:
        return jsonify({"error": "Server Name must be at least 3 characters."}), 400
    if not server_type:
        return jsonify({"error": "Unsupported hospital server type."}), 400

    raw_services = [str(s).strip() for s in (body.get("authorizedServices") or []) if str(s).strip()]
    for svc in raw_services:
        if not is_safe_service(svc):
            return jsonify({"error": f"Blocked unsafe service name: {svc}"}), 400

    raw_token = f"hsm_{secrets.token_hex(24)}"
    now = utc_now_iso()
    with get_db() as db:
        existing = db.execute(
            "SELECT server_id FROM registered_servers WHERE server_id = ?", (server_id,)
        ).fetchone()
        if existing:
            return jsonify({"error": f"Server ID {server_id} already registered."}), 409
        db.execute(
            """INSERT INTO registered_servers (
                 server_id, server_name, server_type, token_hash, token_prefix,
                 supports_recovery, authorized_recovery_enabled, authorized_services_json,
                 created_at
               ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)""",
            (
                server_id,
                server_name,
                server_type,
                hash_token(raw_token),
                raw_token[:10],
                1 if body.get("authorizedRecoveryEnabled") else 0,
                json.dumps(list(dict.fromkeys(raw_services))),
                now,
            ),
        )
        db.commit()
    return jsonify({"agentToken": raw_token, "serverId": server_id}), 201


@app.post("/api/agent/metrics")
def api_agent_metrics() -> tuple[Response, int] | Response:
    body = request.get_json(silent=True) or {}
    server_id = str(body.get("server_id", "")).strip()
    token = extract_bearer_token()
    if not server_id:
        return jsonify({"error": "server_id required"}), 400

    with get_db() as db:
        reg = db.execute("SELECT * FROM registered_servers WHERE server_id = ?", (server_id,)).fetchone()
        if not reg:
            return jsonify({"error": "Not Registered"}), 404
        if not verify_agent(db, server_id, token):
            return jsonify({"error": "Unauthorized"}), 401

        try:
            cpu = float(body["cpu_usage"])
            mem = float(body["memory_usage"])
            disk = float(body["disk_usage"])
            net_up = float(body["network_upload"])
            net_down = float(body["network_download"])
        except (KeyError, TypeError, ValueError):
            return jsonify({"error": "Invalid numeric metrics"}), 400

        if not (0 <= cpu <= 100 and 0 <= mem <= 100 and 0 <= disk <= 100 and net_up >= 0 and net_down >= 0):
            return jsonify({"error": "Metrics out of valid range"}), 400

        now = utc_now_iso()
        ts = str(body.get("timestamp") or now)
        db.execute(
            """UPDATE registered_servers
               SET hostname = ?, platform = ?, supports_recovery = ?, last_seen_at = ?
               WHERE server_id = ?""",
            (
                str(body.get("hostname") or reg["server_name"]),
                str(body.get("platform") or "Unknown"),
                1 if body.get("supports_recovery") else 0,
                now,
                server_id,
            ),
        )
        cur = db.execute(
            """INSERT OR IGNORE INTO live_agent_readings (
                 server_id, timestamp, cpu_usage, memory_usage, memory_used_mb, memory_total_mb,
                 disk_usage, disk_used_gb, disk_total_gb, network_upload, network_download,
                 availability, received_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                server_id,
                ts,
                round(cpu, 2),
                round(mem, 2),
                int(body.get("memory_used_mb") or 0),
                int(body.get("memory_total_mb") or 0),
                round(disk, 2),
                float(body.get("disk_used_gb") or 0),
                float(body.get("disk_total_gb") or 0),
                round(net_up, 2),
                round(net_down, 2),
                str(body.get("availability") or "Online"),
                now,
            ),
        )
        history = db.execute(
            "SELECT * FROM live_agent_readings WHERE server_id = ? ORDER BY timestamp ASC LIMIT 30",
            (server_id,),
        ).fetchall()
        if cur.rowcount > 0:
            analyze_metrics(db, server_id, reg["server_name"], "Live Agent", ts, cpu, mem, disk, net_up, net_down, history)

        cmds = db.execute(
            "SELECT * FROM recovery_commands WHERE server_id = ? AND status = 'Pending' ORDER BY id ASC",
            (server_id,),
        ).fetchall()
        for c in cmds:
            db.execute("UPDATE recovery_commands SET status = 'Dispatched' WHERE id = ?", (c["id"],))
        db.commit()

        return jsonify(
            {
                "ok": True,
                "duplicate": cur.rowcount == 0,
                "commands": [
                    {
                        "commandCode": c["command_code"],
                        "serviceName": c["service_name"],
                        "action": c["action"],
                    }
                    for c in cmds
                ],
            }
        )


@app.get("/api/imports/template")
def api_imports_template() -> Response:
    if TEMPLATE_CSV_PATH.exists():
        return Response(
            TEMPLATE_CSV_PATH.read_text(encoding="utf-8"),
            mimetype="text/csv",
            headers={"Content-Disposition": 'attachment; filename="monitoring_template.csv"'},
        )
    sample = "\r\n".join(
        [
            ",".join(REQUIRED_CSV_COLUMNS),
            "SRV-HIS-01,Primary HIS Node,Hospital Information System (HIS) Server,2026-12-02T10:00:00Z,42.5,58.2,51.0,120.4,340.8,Active",
        ]
    )
    return Response(sample, mimetype="text/csv")


@app.post("/api/imports/csv")
def api_import_csv() -> tuple[Response, int] | Response:
    body = request.get_json(silent=True) or {}
    filename = os.path.basename(str(body.get("filename") or "upload.csv"))
    csv_text = str(body.get("csvContent") or "")
    if not filename.lower().endswith(".csv") or not csv_text.strip():
        return jsonify({"error": "A non-empty .csv file is required."}), 400

    reader = csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff")))
    if not reader.fieldnames:
        return jsonify({"error": "Missing CSV header row."}), 400
    headers = [h.strip().lower() for h in reader.fieldnames]
    missing = [col for col in REQUIRED_CSV_COLUMNS if col not in headers]
    if missing:
        return jsonify({"error": f"Missing required columns: {', '.join(missing)}"}), 400

    accepted: List[Dict[str, Any]] = []
    rejected: List[Dict[str, Any]] = []
    duplicates: List[Dict[str, Any]] = []
    total_rows = 0

    with get_db() as db:
        existing_keys = {
            f"{r['server_id']}::{r['timestamp']}"
            for r in db.execute("SELECT server_id, timestamp FROM imported_metrics").fetchall()
        }
        for idx, raw_row in enumerate(reader, start=2):
            total_rows += 1
            row = {k.strip().lower(): (v or "").strip() for k, v in raw_row.items() if k}
            server_id = row.get("server_id", "")
            server_name = row.get("server_name", "")
            server_type = normalize_server_type(row.get("server_type", ""))
            svc_status = normalize_service_status(row.get("service_status", ""))
            if not re.match(r"^[a-zA-Z0-9_-]{2,64}$", server_id) or not server_name or not server_type or not svc_status:
                rejected.append({"rowNumber": idx, "reason": "Invalid server metadata or service_status."})
                continue
            try:
                ts = datetime.fromisoformat(row["timestamp"].replace("Z", "+00:00")).astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
                cpu = float(row["cpu_usage"])
                mem = float(row["memory_usage"])
                disk = float(row["disk_usage"])
                up = float(row["network_upload"])
                down = float(row["network_download"])
            except Exception:
                rejected.append({"rowNumber": idx, "reason": "Invalid timestamp or numerical field."})
                continue

            if not (0 <= cpu <= 100 and 0 <= mem <= 100 and 0 <= disk <= 100 and up >= 0 and down >= 0):
                rejected.append({"rowNumber": idx, "reason": "Metric out of range."})
                continue

            key = f"{server_id}::{ts}"
            if key in existing_keys:
                duplicates.append({"rowNumber": idx, "serverId": server_id, "timestamp": ts})
                continue
            existing_keys.add(key)
            accepted.append(
                {
                    "serverId": server_id,
                    "serverName": server_name,
                    "serverType": server_type,
                    "timestamp": ts,
                    "cpuUsage": round(cpu, 2),
                    "memoryUsage": round(mem, 2),
                    "diskUsage": round(disk, 2),
                    "networkUpload": round(up, 2),
                    "networkDownload": round(down, 2),
                    "serviceStatus": svc_status,
                }
            )

        if total_rows == 0:
            return jsonify({"error": "CSV file contains no data rows."}), 400

        now = utc_now_iso()
        status = "Rejected" if not accepted else ("Partial" if rejected or duplicates else "Accepted")
        cur = db.execute(
            """INSERT INTO csv_imports (
                 import_code, filename, uploaded_at, total_rows, accepted_rows,
                 rejected_rows, duplicate_rows, status, error_summary
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                f"IMP-TMP-{secrets.token_hex(3)}",
                filename,
                now,
                total_rows,
                len(accepted),
                len(rejected),
                len(duplicates),
                status,
                " | ".join(f"Row {r['rowNumber']}: {r['reason']}" for r in rejected[:5]),
            ),
        )
        import_id = cur.lastrowid
        db.execute("UPDATE csv_imports SET import_code = ? WHERE id = ?", (f"IMP-{1000 + import_id}", import_id))
        for item in accepted:
            db.execute(
                """INSERT OR IGNORE INTO imported_metrics (
                     import_id, server_id, server_name, server_type, timestamp,
                     cpu_usage, memory_usage, disk_usage, network_upload, network_download,
                     service_status, imported_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    import_id,
                    item["serverId"],
                    item["serverName"],
                    item["serverType"],
                    item["timestamp"],
                    item["cpuUsage"],
                    item["memoryUsage"],
                    item["diskUsage"],
                    item["networkUpload"],
                    item["networkDownload"],
                    item["serviceStatus"],
                    now,
                ),
            )
        db.commit()

    return jsonify(
        {
            "ok": True,
            "acceptedCount": len(accepted),
            "rejectedCount": len(rejected),
            "duplicateCount": len(duplicates),
            "rejectedRows": rejected[:25],
            "duplicateRows": duplicates[:25],
        }
    )


@app.get("/", defaults={"path": ""})
@app.get("/<path:path>")
def serve_frontend(path: str) -> Response | tuple[Response, int]:
    if DIST_DIR.exists():
        target = DIST_DIR / path
        if path and target.exists() and target.is_file():
            return send_from_directory(str(DIST_DIR), path)
        return send_from_directory(str(DIST_DIR), "index.html")
    return jsonify({"message": "Build frontend with npm run build to serve via Flask."}), 200


if __name__ == "__main__":
    init_db()
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "5000")), debug=False)
