import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { promisify } from 'node:util';
import {
  computeCpuDeltaPercent,
  computeDiskStatsFromStatfs,
  computeNetworkRatesKbps,
  parseProcMeminfo,
  parseProcNetDev,
  parseProcStatSnapshot,
  parsePsOutput,
  round1,
  round2,
  type CpuCounterSnapshot,
  type NetworkCounterSnapshot,
} from '../src/lib/monitoringLogic.ts';
import type { HostMetrics, ProcessRecord } from '../src/lib/types.ts';

const execFileAsync = promisify(execFile);

let prevCpuSnapshot: CpuCounterSnapshot | null = null;
let prevNetSnapshot: NetworkCounterSnapshot | null = null;

function readDiskStats(): { diskPercent: number; diskUsedGb: number; diskFreeGb: number; diskTotalGb: number } {
  try {
    const stat = fs.statfsSync('/');
    return computeDiskStatsFromStatfs({
      bsize: Number(stat.bsize),
      blocks: Number(stat.blocks),
      bfree: Number(stat.bfree),
      bavail: Number(stat.bavail),
    });
  } catch {
    return { diskPercent: 0, diskUsedGb: 0, diskFreeGb: 0, diskTotalGb: 0 };
  }
}

export async function initializeSystemMonitor(): Promise<void> {
  try {
    const procStat = await fs.promises.readFile('/proc/stat', 'utf8');
    prevCpuSnapshot = parseProcStatSnapshot(procStat);
  } catch {
    prevCpuSnapshot = null;
  }

  try {
    const netDev = await fs.promises.readFile('/proc/net/dev', 'utf8');
    prevNetSnapshot = parseProcNetDev(netDev, Date.now());
  } catch {
    prevNetSnapshot = null;
  }

  // Short warm-up window so the first API read produces a real delta measurement
  await new Promise((resolve) => setTimeout(resolve, 150));
}

export async function collectHostMetrics(): Promise<HostMetrics> {
  const nowMs = Date.now();
  const timestamp = new Date(nowMs).toISOString();

  // CPU % from /proc/stat delta
  let cpuPercent = 0;
  try {
    const procStat = await fs.promises.readFile('/proc/stat', 'utf8');
    const currCpu = parseProcStatSnapshot(procStat);
    if (prevCpuSnapshot) {
      cpuPercent = computeCpuDeltaPercent(prevCpuSnapshot, currCpu);
    }
    prevCpuSnapshot = currCpu;
  } catch {
    const load1 = os.loadavg()[0] ?? 0;
    const cores = Math.max(1, os.cpus().length);
    cpuPercent = round1(Math.min(100, (load1 / cores) * 100));
  }

  // Memory from /proc/meminfo (fallback to os.totalmem/os.freemem)
  let memoryTotalMb = Math.round(os.totalmem() / (1024 * 1024));
  let memoryAvailableMb = Math.round(os.freemem() / (1024 * 1024));
  let memoryUsedMb = Math.max(0, memoryTotalMb - memoryAvailableMb);
  let memoryPercent = memoryTotalMb > 0 ? round1((memoryUsedMb / memoryTotalMb) * 100) : 0;

  try {
    const meminfoText = await fs.promises.readFile('/proc/meminfo', 'utf8');
    const parsedMem = parseProcMeminfo(meminfoText);
    if (parsedMem) {
      memoryTotalMb = parsedMem.totalMb;
      memoryAvailableMb = parsedMem.availableMb;
      memoryUsedMb = parsedMem.usedMb;
      memoryPercent = parsedMem.memoryPercent;
    }
  } catch {
    // fallback already populated
  }

  // Disk usage via fs.statfsSync('/')
  const disk = readDiskStats();

  // Network rates via /proc/net/dev delta
  let netUploadKbps = 0;
  let netDownloadKbps = 0;
  try {
    const netDevText = await fs.promises.readFile('/proc/net/dev', 'utf8');
    const currNet = parseProcNetDev(netDevText, nowMs);
    if (prevNetSnapshot) {
      const rates = computeNetworkRatesKbps(prevNetSnapshot, currNet);
      netUploadKbps = rates.uploadKbps;
      netDownloadKbps = rates.downloadKbps;
    }
    prevNetSnapshot = currNet;
  } catch {
    netUploadKbps = 0;
    netDownloadKbps = 0;
  }

  const cpus = os.cpus();
  let cpuModel = cpus[0]?.model ?? '';
  if (!cpuModel || cpuModel.toLowerCase() === 'unknown') {
    try {
      const cpuinfo = await fs.promises.readFile('/proc/cpuinfo', 'utf8');
      const match = cpuinfo.match(/^model name\s*:\s*(.+)$/m);
      if (match?.[1]?.trim()) {
        cpuModel = match[1].trim();
      }
    } catch {
      // ignore
    }
  }
  if (!cpuModel || cpuModel.toLowerCase() === 'unknown') {
    cpuModel = `${os.arch()} Linux Host Processor`;
  }

  return {
    timestamp,
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()} (${os.arch()})`,
    uptimeSeconds: Math.floor(os.uptime()),
    cpuCores: cpus.length || 1,
    cpuModel,
    loadAverage1m: round2(os.loadavg()[0] ?? 0),
    cpuPercent,
    memoryPercent,
    memoryUsedMb,
    memoryAvailableMb,
    memoryTotalMb,
    diskPercent: disk.diskPercent,
    diskUsedGb: disk.diskUsedGb,
    diskFreeGb: disk.diskFreeGb,
    diskTotalGb: disk.diskTotalGb,
    netUploadKbps,
    netDownloadKbps,
  };
}

export async function collectRunningProcesses(limit = 50): Promise<ProcessRecord[]> {
  try {
    const { stdout } = await execFileAsync(
      'ps',
      ['-eo', 'pid,comm,%cpu,%mem,stat', '--sort=-%cpu', '--no-headers'],
      { timeout: 2500, maxBuffer: 1024 * 512 },
    );
    const parsed = parsePsOutput(stdout);
    const safeLimit = Math.min(Math.max(1, limit), 150);
    return parsed.slice(0, safeLimit);
  } catch {
    // Safe fallback to current Node process info only if ps is unavailable
    const mem = process.memoryUsage();
    const totalMem = os.totalmem() || 1;
    return [
      {
        pid: process.pid,
        name: 'node',
        cpuPercent: 0.1,
        memoryPercent: round1((mem.rss / totalMem) * 100),
        state: 'R',
      },
    ];
  }
}
