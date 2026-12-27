/**
 * Node source guard. Karma cannot bundle fs/path, so this spec runs under test:utils.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';

describe('time story segment click guard', () => {
  it('binds segment selection to click only on native buttons, not hover or focus', () => {
    const html = readFileSync(resolve('src/app/features/time-story/time-story-tab.component.html'), 'utf8');
    const scss = readFileSync(resolve('src/app/features/time-story/time-story-tab.component.scss'), 'utf8');
    const start = html.indexOf('time-story__chart-wrap');
    const end = html.indexOf('time-story__detail', start);
    const chart = html.slice(start, end);
    expect(chart).toContain('type="button"');
    expect(chart).toContain('class="time-story__seg"');
    expect(chart).toContain('(click)="selectSegment(');
    expect(chart).toContain('(mouseenter)="showTooltip(');
    expect(chart).not.toContain('(mouseenter)="selectSegment(');
    expect(chart).not.toContain('(focus)="selectSegment(');
    expect(chart).not.toContain('(pointerenter)');
    expect(scss).toContain('.time-story__seg:focus-visible');
    expect(scss).toContain('.time-story__seg--selected');
    expect(scss).toContain('box-shadow: inset 0 0 0 2px var(--destiny-gold-bright, #e8c36a)');
    expect(scss).not.toMatch(/:focus-visible[^{]*\.time-story__seg--selected/);
    expect(scss).not.toMatch(/--selected[^{]*\.time-story__seg:focus-visible/);
  });
});
