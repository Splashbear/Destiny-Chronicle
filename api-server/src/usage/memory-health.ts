import { execFile } from 'child_process';
import { logger } from '../utils/logger';

export interface MemoryHealth {
  memory_rss_mb: number;
  memory_private_mb: number | null;
  memory_commit_used_mb: number | null;
  memory_commit_limit_mb: number | null;
  memory_commit_free_mb: number | null;
  memory_warning: boolean;
}

const CACHE_MS = 45_000;
const WARN_LOG_MS = 15 * 60_000;

let cached: Omit<MemoryHealth, 'memory_rss_mb' | 'memory_warning'> & { at: number } = {
  at: 0,
  memory_private_mb: null,
  memory_commit_used_mb: null,
  memory_commit_limit_mb: null,
  memory_commit_free_mb: null,
};
let refresh: Promise<void> | null = null;
let lastWarnAt = 0;

function warnFreeGiB(): number {
  const n = parseFloat(process.env.PGCR_COMMIT_WARN_FREE_GIB || '4');
  return Number.isFinite(n) && n > 0 ? n : 4;
}

function mb(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}

/** Test hook: replace the cached OS sample without reading the machine. */
export function setMemoryHealthSampleForTest(sample: {
  privateMb?: number | null;
  commitUsedMb?: number | null;
  commitLimitMb?: number | null;
  commitFreeMb?: number | null;
}): void {
  cached = {
    at: Date.now(),
    memory_private_mb: sample.privateMb ?? null,
    memory_commit_used_mb: sample.commitUsedMb ?? null,
    memory_commit_limit_mb: sample.commitLimitMb ?? null,
    memory_commit_free_mb: sample.commitFreeMb ?? null,
  };
}

function refreshOsMemory(): void {
  if (refresh || Date.now() - cached.at < CACHE_MS) return;
  if (process.platform !== 'win32') {
    cached = { ...cached, at: Date.now() };
    return;
  }
  const script =
    `$os = Get-CimInstance Win32_OperatingSystem; ` +
    `$p = Get-Process -Id ${process.pid}; ` +
    '[pscustomobject]@{ freeKb = [int64]$os.FreeVirtualMemory; totalKb = [int64]$os.TotalVirtualMemorySize; privateBytes = [int64]$p.PrivateMemorySize64 } | ConvertTo-Json -Compress';
  refresh = new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 8000, windowsHide: true },
      (error, stdout) => {
        refresh = null;
        if (error) {
          cached = { ...cached, at: Date.now() };
          resolve();
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout)) as {
            freeKb?: number;
            totalKb?: number;
            privateBytes?: number;
          };
          const freeMb = typeof parsed.freeKb === 'number' ? Math.round(parsed.freeKb / 1024) : null;
          const limitMb = typeof parsed.totalKb === 'number' ? Math.round(parsed.totalKb / 1024) : null;
          const usedMb = freeMb != null && limitMb != null ? Math.max(0, limitMb - freeMb) : null;
          cached = {
            at: Date.now(),
            memory_private_mb: typeof parsed.privateBytes === 'number' ? mb(parsed.privateBytes) : null,
            memory_commit_used_mb: usedMb,
            memory_commit_limit_mb: limitMb,
            memory_commit_free_mb: freeMb,
          };
        } catch {
          cached = { ...cached, at: Date.now() };
        }
        resolve();
      }
    );
  });
}

/** Cheap health fields. OS commit values come from a cached background read. */
export function readMemoryHealth(): MemoryHealth {
  refreshOsMemory();
  const rss = mb(process.memoryUsage().rss);
  const freeMb = cached.memory_commit_free_mb;
  const thresholdMb = warnFreeGiB() * 1024;
  const warning = freeMb != null && freeMb < thresholdMb;
  if (warning && Date.now() - lastWarnAt >= WARN_LOG_MS) {
    lastWarnAt = Date.now();
    logger.warn('Commit memory free is below the warning threshold', {
      memory_commit_free_mb: freeMb,
      threshold_mb: thresholdMb,
    });
  }
  return {
    memory_rss_mb: rss,
    memory_private_mb: cached.memory_private_mb,
    memory_commit_used_mb: cached.memory_commit_used_mb,
    memory_commit_limit_mb: cached.memory_commit_limit_mb,
    memory_commit_free_mb: freeMb,
    memory_warning: warning,
  };
}
