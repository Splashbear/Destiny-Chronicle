/**
 * Cheap identity of an archive root: the name, size and mtime of every
 * `mid_bucket=*\/instances.parquet`. It changes whenever a bucket file is added, removed, rewritten
 * or resized, so anything derived from a root's contents (its instance-id range, a pre-built
 * instance index) can be reused across restarts only while the fingerprint still matches.
 *
 * It is a few hundred `stat` calls (no parquet is opened), so it is safe to recompute often.
 */
import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';

export const ROOT_BUCKET_PREFIX = 'mid_bucket=';
export const ROOT_BUCKET_FILE = 'instances.parquet';

/** Fingerprint of a root, or null when it has no bucket files / cannot be read (treated as unknown). */
export async function fingerprintRoot(root: string): Promise<string | null> {
  let names: string[];
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    names = entries
      .filter((e) => e.isDirectory() && e.name.startsWith(ROOT_BUCKET_PREFIX))
      .map((e) => e.name)
      .sort();
  } catch {
    return null;
  }
  const lines: string[] = [];
  for (let i = 0; i < names.length; i += 32) {
    const chunk = await Promise.all(
      names.slice(i, i + 32).map(async (name) => {
        try {
          const st = await fs.stat(path.join(root, name, ROOT_BUCKET_FILE));
          return `${name}|${st.size}|${st.mtimeMs}`;
        } catch {
          return null;
        }
      })
    );
    for (const line of chunk) if (line) lines.push(line);
  }
  if (!lines.length) return null;
  return createHash('sha1').update(lines.join('\n')).digest('hex');
}
