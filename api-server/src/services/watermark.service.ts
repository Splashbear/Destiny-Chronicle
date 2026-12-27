import * as fs from 'fs/promises';
import { CoverageWatermark } from '../types/lean-activity.types';
import { logger } from '../utils/logger';

/**
 * Service for managing coverage watermark that determines which activities
 * are available in the archive vs need to be fetched from live Bungie API.
 */
export class WatermarkService {
  private watermark: CoverageWatermark | null = null;
  private watermarkPath: string;

  constructor(watermarkPath: string) {
    this.watermarkPath = watermarkPath;
  }

  /**
   * Reload the watermark without dropping the previous value.
   * A failed read or parse leaves the last good watermark in place.
   * Returns true only when max_instance_id changed.
   */
  async reload(): Promise<boolean> {
    if (!this.watermarkPath) return false;
    try {
      const content = await fs.readFile(this.watermarkPath, 'utf-8');
      const next = JSON.parse(content) as CoverageWatermark;
      const previous = this.watermark?.max_instance_id ?? '';
      const changed = previous !== (next.max_instance_id ?? '');
      this.watermark = next;
      if (changed) {
        logger.info('Watermark loaded', {
          max_instance_id: next.max_instance_id,
          as_of: next.as_of,
        });
      }
      return changed;
    } catch (error) {
      logger.warn('Failed to reload watermark; keeping the previous watermark', {
        error,
        path: this.watermarkPath,
      });
      return false;
    }
  }

  /**
   * Load watermark from disk.
   */
  async load(): Promise<void> {
    if (!this.watermarkPath) {
      logger.warn('Watermark path not configured - all requests will use live Bungie API');
      return;
    }

    try {
      const content = await fs.readFile(this.watermarkPath, 'utf-8');
      this.watermark = JSON.parse(content) as CoverageWatermark;
      logger.info('Watermark loaded', {
        max_instance_id: this.watermark.max_instance_id,
        as_of: this.watermark.as_of,
      });
    } catch (error) {
      logger.warn('Failed to load watermark', { error, path: this.watermarkPath });
      this.watermark = null;
    }
  }

  /**
   * Check if an instance ID is covered by the archive.
   */
  isCovered(instanceId: string): boolean {
    if (!this.watermark || !instanceId || instanceId.trim() === '') {
      return false;
    }

    try {
      const id = BigInt(instanceId);
      const max = BigInt(this.watermark.max_instance_id);
      return id <= max;
    } catch {
      logger.warn('Invalid instance ID for watermark check', { instanceId });
      return false;
    }
  }

  /**
   * Get current watermark info.
   */
  getWatermark(): CoverageWatermark | null {
    return this.watermark;
  }

  /**
   * Gap lean is complete below 10B. Compact above that has holes, so Bungie
   * catch-up must not stop at a player's newest archived instance id.
   * max_instance_id stays the high-water mark of rows that exist.
   */
  completeBelowIid(): string {
    const fromFile = this.watermark?.archive_complete_below_iid;
    if (fromFile && /^\d+$/.test(String(fromFile))) return String(fromFile);
    const fromEnv = process.env.ARCHIVE_COMPLETE_BELOW_IID || '';
    if (/^\d+$/.test(fromEnv)) return fromEnv;
    return '10000000000';
  }
}
