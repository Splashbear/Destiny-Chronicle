import {
  nextScrollDepthBuckets,
  scrollPercent,
  viewportClass,
  ScrollDepthBucket
} from './scroll-depth';

describe('scroll-depth helpers', () => {
  describe('scrollPercent', () => {
    it('returns 0 for empty or invalid heights', () => {
      expect(scrollPercent(0, 800, 0)).toBe(0);
      expect(scrollPercent(0, 800, -1)).toBe(0);
      expect(scrollPercent(NaN, 800, 2000)).toBe(0);
    });

    it('returns 100 when content fits in the viewport (short tab)', () => {
      expect(scrollPercent(0, 900, 800)).toBe(100);
      expect(scrollPercent(0, 900, 900)).toBe(100);
    });

    it('computes percent from scrollTop + viewport / scrollHeight', () => {
      expect(scrollPercent(0, 500, 2000)).toBe(25);
      expect(scrollPercent(500, 500, 2000)).toBe(50);
      expect(scrollPercent(1000, 500, 2000)).toBe(75);
      expect(scrollPercent(1500, 500, 2000)).toBe(100);
    });

    it('clamps above 100', () => {
      expect(scrollPercent(2000, 500, 2000)).toBe(100);
    });
  });

  describe('nextScrollDepthBuckets', () => {
    it('fires nothing below 25', () => {
      expect(nextScrollDepthBuckets(0, new Set())).toEqual([]);
      expect(nextScrollDepthBuckets(24.9, new Set())).toEqual([]);
    });

    it('fires each bucket once in order', () => {
      const fired = new Set<ScrollDepthBucket>();
      expect(nextScrollDepthBuckets(25, fired)).toEqual([25]);
      fired.add(25);
      expect(nextScrollDepthBuckets(50, fired)).toEqual([50]);
      fired.add(50);
      expect(nextScrollDepthBuckets(75, fired)).toEqual([75]);
      fired.add(75);
      expect(nextScrollDepthBuckets(100, fired)).toEqual([100]);
      fired.add(100);
      expect(nextScrollDepthBuckets(100, fired)).toEqual([]);
    });

    it('emits every crossed threshold when jumping ahead', () => {
      expect(nextScrollDepthBuckets(100, new Set())).toEqual([25, 50, 75, 100]);
      expect(nextScrollDepthBuckets(60, new Set([25]))).toEqual([50]);
    });

    it('fires 100 for a fully visible short page', () => {
      const percent = scrollPercent(0, 900, 700);
      expect(percent).toBe(100);
      expect(nextScrollDepthBuckets(percent, new Set())).toEqual([25, 50, 75, 100]);
    });
  });

  describe('viewportClass', () => {
    it('maps phone and tablet bands; null on desktop', () => {
      expect(viewportClass(375)).toBe('phone');
      expect(viewportClass(430)).toBe('phone');
      expect(viewportClass(767)).toBe('phone');
      expect(viewportClass(768)).toBe('tablet');
      expect(viewportClass(820)).toBe('tablet');
      expect(viewportClass(1024)).toBe('tablet');
      expect(viewportClass(1025)).toBeNull();
      expect(viewportClass(1440)).toBeNull();
    });
  });
});
