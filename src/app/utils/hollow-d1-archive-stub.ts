import { activityDurationSeconds } from './activity-duration-seconds';

function statValue(field: unknown): unknown {
  if (field == null || field === '') return null;
  if (typeof field === 'number' || typeof field === 'string' || typeof field === 'boolean') {
    return field;
  }
  if (typeof field === 'object') {
    const obj = field as { basic?: { value?: unknown }; value?: unknown };
    if (obj.basic && 'value' in obj.basic) return obj.basic.value ?? null;
    if ('value' in obj) return obj.value ?? null;
  }
  return null;
}

function valuesAreEmpty(row: any): boolean {
  const values = row?.values;
  if (values == null) return true;
  if (typeof values !== 'object') return false;
  const keys = Object.keys(values);
  if (keys.length === 0) return true;
  const playFields = [
    'kills',
    'deaths',
    'assists',
    'timePlayedSeconds',
    'secondsPlayed',
    'activityDurationSeconds',
  ];
  return playFields.every((key) => {
    const raw = statValue(values[key]);
    return raw == null || raw === '';
  });
}

/**
 * Hollow D1 archive stub: mode 0, no duration, and an empty PGCR values object.
 * These rows come from the archive and are absent from Bungie activity history.
 * A normal archive row with duration is not a stub.
 */
export function isHollowD1ArchiveStub(row: any): boolean {
  if (!row || row.game !== 'D1') return false;
  const mode = row?.activityDetails?.mode ?? row?.mode;
  if (mode === null || mode === undefined || mode === '' || Number(mode) !== 0) return false;
  if (activityDurationSeconds(row) > 0) return false;
  return valuesAreEmpty(row);
}
