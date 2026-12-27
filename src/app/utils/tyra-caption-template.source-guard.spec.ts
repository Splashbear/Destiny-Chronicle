/**
 * Node source guard. Karma cannot bundle fs/path, so this spec runs under test:utils.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';

describe('Today Tyra caption template', () => {
  it('binds tappable/activated when tip.tap is set', () => {
    const html = readFileSync(
      resolve('src/app/features/activities/activities-tab.component.html'),
      'utf8'
    );
    expect(html).toContain('[tappable]="!!tip.tap"');
    expect(html).toContain('(activated)="tyra.activateInsightTap(tip.tap)"');
  });
});
