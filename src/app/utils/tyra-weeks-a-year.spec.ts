import { weeksAYearPhrase } from './tyra-weeks-a-year';

describe('weeksAYearPhrase', () => {
  it('says nearly every week for a 51 to 53 range', () => {
    const text = weeksAYearPhrase([51, 52, 53]);
    expect(text).toBe('you played nearly every week');
    expect(text).not.toContain('53 weeks');
  });

  it('says every week of the year when every year is 53 weeks', () => {
    const text = weeksAYearPhrase([53, 53, 53]);
    expect(text).toBe('you played every week of the year');
    expect(text).not.toContain('53 weeks');
  });

  it('keeps numbers for a 30 to 40 range', () => {
    expect(weeksAYearPhrase([30, 35, 40])).toBe('you played 30 to 40 weeks a year');
  });

  it('never shows 53 weeks', () => {
    const samples = [
      [51, 52, 53],
      [53, 53, 53],
      [30, 40, 53],
      [47, 50, 53],
      [52, 53, 52],
    ];
    for (const weeks of samples) {
      expect(weeksAYearPhrase(weeks)).not.toContain('53 weeks');
    }
  });
});
