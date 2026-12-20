import { exportCardElementToPng } from '../../utils/export-card-image';

describe('exportCardElementToPng', () => {
  let filler: HTMLElement;
  let card: HTMLElement;
  let originalClipboard: PropertyDescriptor | undefined;

  beforeEach(() => {
    // Simulate a heavy page (Played With / Firsts have thousands of rows).
    filler = document.createElement('div');
    for (let i = 0; i < 8000; i++) {
      const row = document.createElement('div');
      row.textContent = `row ${i}`;
      filler.appendChild(row);
    }
    document.body.appendChild(filler);

    card = document.createElement('section');
    card.style.cssText = 'width:320px;height:120px;background:#123456;color:#fff;';
    card.textContent = 'Shared Chronicle test card';
    const ignored = document.createElement('button');
    ignored.setAttribute('data-card-export-ignore', '');
    ignored.textContent = 'Copy';
    card.appendChild(ignored);
    document.body.appendChild(card);

    originalClipboard = Object.getOwnPropertyDescriptor(Navigator.prototype, 'clipboard');
  });

  afterEach(() => {
    filler.remove();
    card.remove();
    if (originalClipboard) Object.defineProperty(Navigator.prototype, 'clipboard', originalClipboard);
  });

  function stubClipboard(write: (items: ClipboardItem[]) => Promise<void>) {
    Object.defineProperty(Navigator.prototype, 'clipboard', {
      configurable: true,
      get: () => ({ write }),
    });
  }

  it('copies a non-empty PNG without leaving helper iframes behind', async () => {
    let blob: Blob | undefined;
    stubClipboard(async items => {
      // Clipboard must receive the item synchronously (promise), not after the render.
      blob = await items[0].getType('image/png');
    });
    const iframesBefore = document.querySelectorAll('iframe').length;

    const started = performance.now();
    const result = await exportCardElementToPng(card, 'test-card');
    const elapsed = performance.now() - started;

    expect(result).toBe('copied');
    expect(blob).toBeTruthy();
    expect(blob!.type).toBe('image/png');
    expect(blob!.size).toBeGreaterThan(200);
    expect(document.querySelectorAll('iframe').length).toBe(iframesBefore);
    expect(elapsed).toBeLessThan(8000);
  });

  it('renders cards whose gradients use modern CSS colors (color(), oklch, color-mix)', async () => {
    // Stock html2canvas 1.4.1 threw "unsupported color function" on these -> "Export failed".
    card.style.background =
      'linear-gradient(135deg, color(srgb 0.1 0.2 0.3 / 0.9), oklch(0.5 0.1 200 / 0.8), color-mix(in srgb, #ff0000 40%, #0000ff))';
    card.style.borderColor = 'oklch(0.7 0.1 80)';
    let blob: Blob | undefined;
    stubClipboard(async items => {
      blob = await items[0].getType('image/png');
    });

    const result = await exportCardElementToPng(card, 'modern-color-card');

    expect(result).toBe('copied');
    expect(blob!.size).toBeGreaterThan(200);
  });

  it('falls back to a download when the clipboard rejects', async () => {
    stubClipboard(async () => {
      throw new DOMException('denied', 'NotAllowedError');
    });
    const clicks: string[] = [];
    const origCreate = document.createElement.bind(document);
    spyOn(document, 'createElement').and.callFake((tag: string, opts?: any) => {
      const el = origCreate(tag, opts);
      if (tag === 'a') {
        (el as HTMLAnchorElement).click = () => {
          clicks.push((el as HTMLAnchorElement).download);
        };
      }
      return el;
    });

    const result = await exportCardElementToPng(card, 'fallback-card');

    expect(result).toBe('downloaded');
    expect(clicks).toEqual(['fallback-card.png']);
  });
});
