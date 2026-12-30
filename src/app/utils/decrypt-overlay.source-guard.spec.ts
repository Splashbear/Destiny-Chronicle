/**
 * Node source guard. Karma cannot bundle fs/path, so this spec runs under test:utils.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';

describe('decrypt overlay source guard', () => {
  it('host and pass/unzip styles keep pointer-events off the dossier path', () => {
    const src = readFileSync(
      resolve('src/app/components/decrypt-landing/decrypt-landing.component.ts'),
      'utf8'
    );
    expect(src).toContain(':host {');
    expect(src).toContain('pointer-events: none');
    expect(src).toContain('dc-engram-gate--pass');
    expect(src).toContain('dossierReady');
  });

  it('player-search loading overlay is gated on visible()', () => {
    const html = readFileSync(
      resolve('src/app/components/player-search/player-search.component.html'),
      'utf8'
    );
    expect(html).toContain('@if (decryptLanding.visible() && selectedPlayers.length > 0) {');
  });

  it('activity cards expose data-instance-id for PGCR clicks', () => {
    const html = readFileSync(
      resolve('src/app/features/activities/activities-tab.component.html'),
      'utf8'
    );
    expect(html).toContain('data-instance-id');
  });
});
