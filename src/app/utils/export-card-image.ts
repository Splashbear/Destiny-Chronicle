/**
 * Reusable DOM-card-to-PNG exporter (copies to clipboard when supported,
 * otherwise falls back to downloading a PNG). Shared by Guardian Anniversary Card,
 * Shared Chronicle card, and future shareable cards.
 *
 * Why the isolated iframe: html2canvas clones the ENTIRE owner document before it
 * paints the one element. On Played With / Firsts that is thousands of table rows,
 * which froze the tab ("Page unresponsive") and left no PNG. We render a copy of just
 * the card inside a tiny same-origin iframe that shares the page's stylesheets, so the
 * clone html2canvas makes is a handful of nodes.
 */

const STYLE_LOAD_TIMEOUT_MS = 3000;

function waitForLink(link: HTMLLinkElement): Promise<void> {
  return new Promise(resolve => {
    if (link.sheet) {
      resolve();
      return;
    }
    const done = () => resolve();
    link.addEventListener('load', done, { once: true });
    link.addEventListener('error', done, { once: true });
    setTimeout(done, STYLE_LOAD_TIMEOUT_MS);
  });
}

interface IsolatedCard {
  card: HTMLElement;
  dispose: () => void;
}

/** Copy `element` into an off-screen iframe that carries the page's styles. */
async function mountIsolatedCard(element: HTMLElement): Promise<IsolatedCard> {
  const srcDoc = element.ownerDocument;
  const win = srcDoc.defaultView;
  if (!win) throw new Error('No window for card export');

  // Layout size (offsetWidth/Height ignore CSS transforms such as a mobile preview scale()).
  const rect = {
    width: element.offsetWidth || element.getBoundingClientRect().width,
    height: element.offsetHeight || element.getBoundingClientRect().height,
  };
  const cardWidth = Math.max(1, Math.ceil(rect.width));

  const iframe = srcDoc.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.tabIndex = -1;
  // Viewport-sized so Tailwind breakpoints (sm:/lg:) resolve exactly as on screen.
  // Off-screen (not visibility:hidden) so html2canvas still paints it.
  Object.assign(iframe.style, {
    position: 'fixed',
    left: '-20000px',
    top: '0',
    width: `${Math.max(win.innerWidth, cardWidth)}px`,
    height: `${Math.max(win.innerHeight, Math.ceil(rect.height))}px`,
    border: '0',
    pointerEvents: 'none',
  });
  srcDoc.body.appendChild(iframe);

  const dispose = () => {
    iframe.remove();
  };

  try {
    const idoc = iframe.contentDocument;
    if (!idoc) throw new Error('No iframe document for card export');
    idoc.open();
    idoc.write('<!doctype html><html><head></head><body></body></html>');
    idoc.close();

    // Resolve relative asset URLs (e.g. assets/icons/destiny/destiny.svg) like the page does.
    const base = idoc.createElement('base');
    base.href = srcDoc.baseURI;
    idoc.head.appendChild(base);

    const links: HTMLLinkElement[] = [];
    srcDoc.head.querySelectorAll('style, link[rel="stylesheet"]').forEach(node => {
      const copy = idoc.importNode(node, true);
      idoc.head.appendChild(copy);
      if (copy instanceof HTMLLinkElement) links.push(copy);
    });

    // Theme classes / CSS variables live on <html>/<body>.
    idoc.documentElement.className = srcDoc.documentElement.className;
    const rootStyle = srcDoc.documentElement.getAttribute('style');
    if (rootStyle) idoc.documentElement.setAttribute('style', rootStyle);
    idoc.body.className = srcDoc.body.className;
    idoc.body.style.margin = '0';

    const card = idoc.importNode(element, true) as HTMLElement;
    card.style.width = `${cardWidth}px`;
    card.style.margin = '0';
    card.style.boxShadow = 'none';
    card.style.transform = 'none'; // export at full size even if the on-screen preview is scaled
    idoc.body.appendChild(card);

    await Promise.all(links.map(waitForLink));
    return { card, dispose };
  } catch (err) {
    dispose();
    throw err;
  }
}

/** Let the "Exporting…" label paint before the heavy work starts. */
function nextTask(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 30));
}

export interface ExportCardOptions {
  /** Canvas background behind the card. Default '#0f172a'. */
  backgroundColor?: string;
  /** Pixel ratio. Default min(2, devicePixelRatio). Use 1 for fixed-size images (e.g. 1200×630). */
  scale?: number;
  /** 'auto' (default): copy to clipboard, falling back to download. 'download': always download. */
  mode?: 'auto' | 'download';
}

async function renderCardPng(element: HTMLElement, opts: ExportCardOptions): Promise<Blob> {
  // html2canvas-pro: drop-in fork that understands modern CSS colors (color(srgb …), oklch,
  // color-mix) which Chrome resolves into our card gradients; stock html2canvas 1.4.1 throws
  // "unsupported color function" on them and every export ended in "Export failed".
  const html2canvas = (await import('html2canvas-pro')).default;
  const scale =
    opts.scale ?? (typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1);
  const options = {
    backgroundColor: opts.backgroundColor ?? '#0f172a',
    useCORS: true,
    logging: false,
    scale,
    scrollX: 0,
    scrollY: 0,
    ignoreElements: (el: Element) => el.hasAttribute('data-card-export-ignore'),
  } as any;

  await nextTask();

  let isolated: IsolatedCard | null = null;
  try {
    isolated = await mountIsolatedCard(element);
  } catch {
    isolated = null;
  }
  try {
    // Fallback to the live element only if isolation itself failed.
    const canvas = await html2canvas(isolated ? isolated.card : element, options);
    // Encode BEFORE the iframe is removed: html2canvas-pro creates the canvas in the element's own
    // document, and toBlob() on a canvas whose document was detached never calls back (hang).
    return await canvasToPngBlob(canvas);
  } finally {
    isolated?.dispose();
  }
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b: Blob | null) => {
      if (b) resolve(b);
      else reject(new Error('Failed to render card PNG'));
    }, 'image/png');
  });
}

function downloadBlob(blob: Blob, downloadBasename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${downloadBasename}.png`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Revoke after the browser has started the download.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function exportCardElementToPng(
  element: HTMLElement,
  downloadBasename: string,
  opts: ExportCardOptions = {}
): Promise<'copied' | 'downloaded'> {
  const blobPromise = renderCardPng(element, opts);
  // Avoid an unhandled rejection if the clipboard path consumes it first; real errors
  // are surfaced below when we await the blob.
  blobPromise.catch(() => undefined);

  const canCopy =
    opts.mode !== 'download' &&
    typeof navigator !== 'undefined' &&
    !!navigator.clipboard &&
    typeof navigator.clipboard.write === 'function' &&
    typeof ClipboardItem !== 'undefined';

  if (canCopy) {
    try {
      // Hand the clipboard the PROMISE immediately (inside the click gesture). Awaiting the
      // render first lets Chrome expire the user activation and reject the write.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
      return 'copied';
    } catch {
      // Clipboard denied (policy / insecure context / lost activation): fall back to download.
    }
  }

  const blob = await blobPromise;
  downloadBlob(blob, downloadBasename);
  return 'downloaded';
}
