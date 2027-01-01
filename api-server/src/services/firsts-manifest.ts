import fs from 'fs';
import os from 'os';
import path from 'path';
import { D2_ACTIVITY_DEFS, type CompactActivityDef } from './firsts-activity-defs';

/**
 * Live Bungie D2 activity definitions for server Guardian Firsts.
 * Mirrors the site's ManifestService: DestinyActivityDefinition from the current
 * manifest version, cached on disk and refreshed when the manifest version changes.
 * If Bungie is unreachable, bundled definitions are used and unknown names are
 * marked provisional instead of "Unknown Activity".
 */

export interface D2DefsResult {
  defs: Readonly<Record<string, CompactActivityDef>>;
  source: 'live' | 'disk' | 'bundled-fallback';
  version: string | null;
  provisional: boolean;
}

const MANIFEST_URL = 'https://www.bungie.net/Platform/Destiny2/Manifest/';
let memory: { version: string; defs: Record<string, CompactActivityDef> } | null = null;
let inflight: Promise<D2DefsResult> | null = null;

function cacheDir(): string {
  return process.env.FIRSTS_MANIFEST_CACHE_DIR || path.join(os.tmpdir(), 'dc-firsts-manifest');
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJsonRetry(url: string): Promise<any> {
  let last = '';
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(url);
      if (res.status === 429 || res.status >= 500) {
        last = 'HTTP ' + res.status;
        await sleep(Math.min(1000 * (attempt + 1), 8000));
        continue;
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (e: any) {
      last = String(e?.message || e);
      if (/HTTP 4[0-9][0-9]/.test(last) && !/HTTP 429/.test(last)) throw e;
      await sleep(Math.min(1000 * (attempt + 1), 8000));
    }
  }
  throw new Error('Bungie manifest request failed: ' + last);
}

export function compactFromManifest(raw: any): Record<string, CompactActivityDef> {
  const table = raw?.DestinyActivityDefinition || raw || {};
  const out: Record<string, CompactActivityDef> = {};
  for (const [hash, def] of Object.entries<any>(table)) {
    const name = def?.displayProperties?.name;
    if (!name) continue;
    const compact: CompactActivityDef = { name: String(name) };
    if (def.activityTypeHash != null) compact.typeHash = Number(def.activityTypeHash);
    if (def.directActivityModeType != null) compact.directMode = Number(def.directActivityModeType);
    if (Array.isArray(def.activityModeTypes)) compact.modeTypes = def.activityModeTypes.map(Number);
    out[String(hash)] = compact;
  }
  return out;
}

function bundledFallback(): D2DefsResult {
  const defs: Record<string, CompactActivityDef> = {};
  for (const [h, d] of Object.entries(D2_ACTIVITY_DEFS)) defs[h] = d;
  return {
    defs: new Proxy(defs, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^[0-9]+$/.test(prop) && !(prop in target)) {
          return { name: 'Provisional Activity ' + prop };
        }
        return Reflect.get(target, prop, receiver);
      },
    }),
    source: 'bundled-fallback',
    version: null,
    provisional: true,
  };
}

function cacheFile(version: string): string {
  return path.join(cacheDir(), 'd2-activity-defs-' + version.replace(/[^A-Za-z0-9._-]/g, '_') + '.json');
}

function readDisk(version: string): Record<string, CompactActivityDef> | null {
  const file = cacheFile(version);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && parsed.version === version && parsed.defs && Object.keys(parsed.defs).length > 0) return parsed.defs;
  } catch {
    return null;
  }
  return null;
}

function writeDisk(version: string, defs: Record<string, CompactActivityDef>): void {
  try {
    fs.mkdirSync(cacheDir(), { recursive: true });
    const file = cacheFile(version);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version, defs }));
    fs.renameSync(tmp, file);
  } catch {
    // Cache is an optimization; a failed write must not fail Firsts.
  }
}

async function load(): Promise<D2DefsResult> {
  try {
    const meta = await fetchJsonRetry(MANIFEST_URL);
    const version = String(meta?.Response?.version ?? '');
    const paths = meta?.Response?.jsonWorldComponentContentPaths ?? {};
    const rel = (paths.en ?? Object.values(paths)[0] ?? {}) as any;
    const defPath = rel?.DestinyActivityDefinition;
    if (!version || !defPath) throw new Error('Manifest metadata missing version or activity path');
    if (memory && memory.version === version) return { defs: memory.defs, source: 'live', version, provisional: false };
    const disk = readDisk(version);
    if (disk) {
      memory = { version, defs: disk };
      return { defs: disk, source: 'disk', version, provisional: false };
    }
    const raw = await fetchJsonRetry('https://www.bungie.net' + defPath);
    const defs = compactFromManifest(raw);
    if (Object.keys(defs).length === 0) throw new Error('Manifest activity definitions empty');
    for (const [h, d] of Object.entries(D2_ACTIVITY_DEFS)) if (!defs[h]) defs[h] = d;
    writeDisk(version, defs);
    memory = { version, defs };
    return { defs, source: 'live', version, provisional: false };
  } catch {
    if (memory) return { defs: memory.defs, source: 'live', version: memory.version, provisional: false };
    return bundledFallback();
  }
}

export async function loadD2ActivityDefs(): Promise<D2DefsResult> {
  if (!inflight) {
    inflight = load().finally(() => {
      inflight = null;
    });
  }
  return inflight;
}
