#!/usr/bin/env python3
"""
Hospital Server Resource Monitoring Agent (Method A: Live Server Agent)

Collects real operating system telemetry via psutil and OS service APIs,
authenticates via Bearer token, pushes metrics to the central monitoring
backend, and optionally executes administrator-allowlisted service restarts.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import re
import socket
import subprocess
import sys
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

try:
    import psutil
except ImportError as exc:
    print(
        "ERROR: psutil is required. Install dependencies with: pip install -r agent/requirements.txt",
        file=sys.stderr,
    )
    raise SystemExit(1) from exc

try:
    import requests
except ImportError:
    requests = None  # Fallback to urllib.request from stdlib
    import urllib.error
    import urllib.request


SAFE_SERVICE_PATTERN = re.compile(r"^[a-zA-Z0-9_.-]{2,64}$")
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
}


def is_safe_service_name(name: str) -> bool:
    trimmed = name.strip()
    if not SAFE_SERVICE_PATTERN.match(trimmed):
        return False
    return trimmed.lower() not in PROTECTED_SERVICES


def check_os_service_status(service_name: str) -> Dict[str, str]:
    """Inspect real service health via OS service manager or running process table."""
    system_name = platform.system().lower()
    if not is_safe_service_name(service_name):
        return {"name": service_name, "status": "Unknown", "details": "Invalid service name"}

    if system_name == "linux":
        try:
            proc = subprocess.run(
                ["systemctl", "is-active", service_name],
                capture_output=True,
                text=True,
                timeout=4,
                shell=False,
            )
            out = proc.stdout.strip().lower()
            if out == "active":
                return {"name": service_name, "status": "Active", "details": "systemctl: active"}
            if out in {"activating", "reloading"}:
                return {"name": service_name, "status": "Recovering", "details": f"systemctl: {out}"}
            if out == "failed":
                return {"name": service_name, "status": "Failed", "details": "systemctl: failed"}
            if out in {"inactive", "dead"}:
                return {"name": service_name, "status": "Inactive", "details": "systemctl: inactive"}
        except FileNotFoundError:
            pass
        except subprocess.SubprocessError:
            pass

    if system_name == "windows":
        try:
            proc = subprocess.run(
                ["sc", "query", service_name],
                capture_output=True,
                text=True,
                timeout=4,
                shell=False,
            )
            text = proc.stdout.upper()
            if "RUNNING" in text:
                return {"name": service_name, "status": "Active", "details": "sc: RUNNING"}
            if "STOPPED" in text:
                return {"name": service_name, "status": "Inactive", "details": "sc: STOPPED"}
        except subprocess.SubprocessError:
            pass

    # Fallback: verify whether a process matching service_name exists via psutil
    target_lower = service_name.lower()
    for p in psutil.process_iter(attrs=["name", "status"]):
        try:
            pname = (p.info.get("name") or "").lower()
            if pname == target_lower or pname.startswith(target_lower):
                pstatus = (p.info.get("status") or "").lower()
                if pstatus == psutil.STATUS_ZOMBIE:
                    return {"name": service_name, "status": "Failed", "details": "Process zombie"}
                return {"name": service_name, "status": "Active", "details": f"Matched process {pname}"}
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue

    return {"name": service_name, "status": "Inactive", "details": "Service/process not found"}


def execute_authorized_recovery(
    service_name: str, action: str, allowed_services: List[str]
) -> Dict[str, Any]:
    """Safely restart an explicitly allowlisted service using shell=False."""
    if not is_safe_service_name(service_name) or service_name not in allowed_services:
        return {
            "succeeded": False,
            "message": f"Rejected on agent: '{service_name}' is not in agent --allowed-services allowlist.",
        }

    if action not in {"restart", "start"}:
        return {"succeeded": False, "message": f"Unsupported recovery action: {action}"}

    system_name = platform.system().lower()
    if system_name == "linux":
        cmd = ["systemctl", action, service_name]
    elif system_name == "windows":
        cmd = ["sc", "start" if action == "start" else "stop", service_name]
    else:
        return {
            "succeeded": False,
            "message": f"Automated OS restart not implemented on {platform.system()}.",
        }

    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=15, shell=False)
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout or "Non-zero exit code").strip()[:240]
            return {"succeeded": False, "message": f"OS service command failed: {err}"}
        if system_name == "windows" and action == "restart":
            subprocess.run(["sc", "start", service_name], capture_output=True, text=True, timeout=15, shell=False)
        status_after = check_os_service_status(service_name)
        ok = status_after["status"] == "Active"
        return {
            "succeeded": ok,
            "message": f"Executed {' '.join(cmd)}; verified status={status_after['status']}.",
        }
    except Exception as exc:
        return {"succeeded": False, "message": f"Recovery execution error: {exc}"}


class NetworkRateTracker:
    def __init__(self) -> None:
        counters = psutil.net_io_counters()
        self.prev_rx = counters.bytes_recv if counters else 0
        self.prev_tx = counters.bytes_sent if counters else 0
        self.prev_ts = time.monotonic()

    def sample_kbps(self) -> tuple[float, float]:
        counters = psutil.net_io_counters()
        now = time.monotonic()
        elapsed = max(0.05, now - self.prev_ts)
        if not counters:
            return 0.0, 0.0
        rx_delta = max(0, counters.bytes_recv - self.prev_rx)
        tx_delta = max(0, counters.bytes_sent - self.prev_tx)
        self.prev_rx = counters.bytes_recv
        self.prev_tx = counters.bytes_sent
        self.prev_ts = now
        down_kbps = round((rx_delta / 1024.0) / elapsed, 2)
        up_kbps = round((tx_delta / 1024.0) / elapsed, 2)
        return up_kbps, down_kbps


def collect_telemetry_payload(
    server_id: str,
    net_tracker: NetworkRateTracker,
    monitored_services: List[str],
    supports_recovery: bool,
) -> Dict[str, Any]:
    cpu_usage = round(psutil.cpu_percent(interval=0.5), 2)
    mem = psutil.virtual_memory()
    disk_path = "C:\\" if platform.system().lower() == "windows" else "/"
    disk = psutil.disk_usage(disk_path)
    up_kbps, down_kbps = net_tracker.sample_kbps()

    processes: List[Dict[str, Any]] = []
    for proc in psutil.process_iter(attrs=["pid", "name", "cpu_percent", "memory_percent", "status"]):
        try:
            info = proc.info
            processes.append(
                {
                    "pid": int(info["pid"]),
                    "name": str(info.get("name") or "unknown")[:64],
                    "cpu_percent": round(float(info.get("cpu_percent") or 0.0), 2),
                    "memory_percent": round(float(info.get("memory_percent") or 0.0), 2),
                    "state": str(info.get("status") or "running")[:12],
                }
            )
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue

    processes.sort(key=lambda p: (p["cpu_percent"], p["memory_percent"]), reverse=True)
    services = [check_os_service_status(svc) for svc in monitored_services]

    return {
        "server_id": server_id,
        "timestamp": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "hostname": socket.gethostname(),
        "platform": f"{platform.system()} {platform.release()} ({platform.machine()})",
        "uptime_seconds": int(max(0, time.time() - psutil.boot_time())),
        "cpu_usage": cpu_usage,
        "memory_usage": round(float(mem.percent), 2),
        "memory_used_mb": round((mem.total - mem.available) / (1024 * 1024)),
        "memory_total_mb": round(mem.total / (1024 * 1024)),
        "disk_usage": round(float(disk.percent), 2),
        "disk_used_gb": round(disk.used / (1024**3), 2),
        "disk_total_gb": round(disk.total / (1024**3), 2),
        "network_upload": up_kbps,
        "network_download": down_kbps,
        "availability": "Online",
        "supports_recovery": supports_recovery,
        "processes": processes[:60],
        "services": services,
    }


def post_json(url: str, token: str, payload: Dict[str, Any], timeout: int = 10) -> Dict[str, Any]:
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {token}",
    }
    if requests is not None:
        resp = requests.post(url, json=payload, headers=headers, timeout=timeout)
        resp.raise_for_status()
        return resp.json()

    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Intelligent Hospital Server Resource Monitoring Agent"
    )
    parser.add_argument("--config", help="Path to JSON configuration file")
    parser.add_argument("--backend-url", help="Central server base URL, e.g. http://192.168.1.10:3000")
    parser.add_argument("--server-id", help="Registered Server ID, e.g. SRV-HIS-01")
    parser.add_argument("--token", help="Agent Bearer token issued during registration (or set AGENT_TOKEN env)")
    parser.add_argument("--interval", type=int, default=5, help="Polling interval in seconds (default: 5)")
    parser.add_argument(
        "--services",
        default="",
        help="Comma-separated OS service names to monitor (e.g. postgresql,nginx)",
    )
    parser.add_argument(
        "--allow-recovery",
        action="store_true",
        help="Opt-in to execute backend-queued restarts ONLY for --allowed-services",
    )
    parser.add_argument(
        "--allowed-services",
        default="",
        help="Comma-separated allowlist of services permitted for automated recovery",
    )
    parser.add_argument("--once", action="store_true", help="Collect and send one telemetry sample then exit")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    cfg: Dict[str, Any] = {}
    if args.config:
        with open(args.config, "r", encoding="utf-8") as fh:
            cfg = json.load(fh)

    backend_url = (args.backend_url or cfg.get("backend_url") or os.environ.get("BACKEND_URL") or "").rstrip("/")
    server_id = args.server_id or cfg.get("server_id") or os.environ.get("SERVER_ID") or ""
    token = args.token or cfg.get("token") or os.environ.get("AGENT_TOKEN") or ""
    interval = max(3, int(args.interval or cfg.get("interval") or 5))

    services_raw = args.services or cfg.get("services") or ""
    monitored_services = (
        [s.strip() for s in services_raw.split(",") if s.strip()]
        if isinstance(services_raw, str)
        else [str(s).strip() for s in services_raw if str(s).strip()]
    )

    allow_recovery = bool(args.allow_recovery or cfg.get("allow_recovery", False))
    allowed_raw = args.allowed_services or cfg.get("allowed_services") or ""
    allowed_services = (
        [s.strip() for s in allowed_raw.split(",") if is_safe_service_name(s)]
        if isinstance(allowed_raw, str)
        else [str(s).strip() for s in allowed_raw if is_safe_service_name(str(s))]
    )

    if not backend_url or not server_id or not token:
        print(
            "ERROR: --backend-url, --server-id, and --token (or config/env) are required.",
            file=sys.stderr,
        )
        return 2

    # Warm up psutil CPU/process baselines
    psutil.cpu_percent(interval=None)
    net_tracker = NetworkRateTracker()
    metrics_url = f"{backend_url}/api/agent/metrics"
    cmd_result_url = f"{backend_url}/api/agent/command-result"

    print(f"Starting Hospital Monitoring Agent for server_id={server_id} -> {metrics_url}")
    while True:
        try:
            payload = collect_telemetry_payload(
                server_id=server_id,
                net_tracker=net_tracker,
                monitored_services=monitored_services,
                supports_recovery=allow_recovery and len(allowed_services) > 0,
            )
            resp = post_json(metrics_url, token, payload)
            print(
                f"[{payload['timestamp']}] Sent CPU={payload['cpu_usage']}% "
                f"RAM={payload['memory_usage']}% Disk={payload['disk_usage']}% "
                f"Up={payload['network_upload']}KB/s Down={payload['network_download']}KB/s"
            )

            for cmd in resp.get("commands") or []:
                cmd_code = str(cmd.get("commandCode") or "")
                svc_name = str(cmd.get("serviceName") or "")
                action = str(cmd.get("action") or "restart")
                if not allow_recovery:
                    outcome = {
                        "succeeded": False,
                        "message": "Agent started without --allow-recovery flag.",
                    }
                else:
                    outcome = execute_authorized_recovery(svc_name, action, allowed_services)

                post_json(
                    cmd_result_url,
                    token,
                    {
                        "server_id": server_id,
                        "command_code": cmd_code,
                        "succeeded": outcome["succeeded"],
                        "result_message": outcome["message"],
                    },
                )
                print(f"Executed recovery command {cmd_code}: {outcome['message']}")

        except Exception as exc:
            print(f"[{datetime.now(timezone.utc).isoformat()}] Telemetry send error: {exc}", file=sys.stderr)

        if args.once:
            break
        time.sleep(interval)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
