/**
 * Guards against mobile account/year chip taps landing on the wrong layer.
 *
 * Live WebKit probe (destinychronicle.com, iPhone metrics): sticky account chrome
 * failed to stick because `.destiny-bg-shell { overflow-x: hidden }` created scroll
 * containment; with the bar unstuck, taps in the top chip band hit the date input /
 * Today card / anniversary art instead of `.dc-mobile-acct-chip` /
 * `.dc-today-card__chip`. Day-swipe on `.dc-flow-main` also needed elementFromPoint
 * ignore for chip rows. Related history: #168 sticky chrome, #174 unwired
 * data-tyra-year, #175 decrypt overlay (separate path), #177/#178 fireteam.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';

describe('mobile chip tap hit guard', () => {
  it('uses overflow-x: clip on destiny-bg-shell so sticky date/account chrome can stick', () => {
    const src = readFileSync(resolve('src/styles/destiny-components.scss'), 'utf8');
    const shellIdx = src.indexOf('.destiny-bg-shell {');
    expect(shellIdx).toBeGreaterThanOrEqual(0);
    const shell = src.slice(shellIdx, shellIdx + 700);
    expect(shell).toContain('overflow-x: clip');
    expect(shell).not.toMatch(/overflow-x:\s*hidden/);
  });

  it('clips the mobile date input and isolates horizontal chip rows', () => {
    const src = readFileSync(resolve('src/styles/mobile-layout.scss'), 'utf8');
    expect(src).toContain('/* Clip iOS native date-control hit slop');
    expect(src).toContain('touch-action: pan-x');
    const acctIdx = src.indexOf('.dc-mobile-acct-chips {');
    const yearIdx = src.indexOf('.dc-today-card__chips {');
    expect(src.slice(acctIdx, acctIdx + 350)).toContain('z-index: 2');
    expect(src.slice(acctIdx, acctIdx + 350)).toContain('touch-action: pan-x');
    expect(src.slice(yearIdx, yearIdx + 350)).toContain('z-index: 2');
    expect(src.slice(yearIdx, yearIdx + 350)).toContain('touch-action: pan-x');
    const dateIdx = src.indexOf('.dc-mobile-datebar__date {');
    expect(src.slice(dateIdx, dateIdx + 700)).toContain('overflow: hidden');
  });

  it('keeps anniversary ember sparks from capturing taps', () => {
    const src = readFileSync(
      resolve(
        'src/app/components/anniversary-celebration-banner/anniversary-celebration-banner.component.scss'
      ),
      'utf8'
    );
    const emberIdx = src.indexOf('.fireside-hero__ember {');
    expect(src.slice(emberIdx, emberIdx + 200)).toContain('pointer-events: none');
  });

  it('wires data-tyra-year on On This Day year blocks for Tyra tap-focus', () => {
    const src = readFileSync(
      resolve('src/app/features/activities/activities-tab.component.html'),
      'utf8'
    );
    expect(src).toContain('[attr.data-tyra-year]="yearGroup.year"');
    expect(src).toContain('[attr.data-activity-year]');
  });
});
