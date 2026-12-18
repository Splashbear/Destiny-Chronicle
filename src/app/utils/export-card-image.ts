/**
 * Reusable DOM-card-to-PNG exporter (copies to clipboard when supported,
 * otherwise falls back to downloading a PNG). Shared by Guardian Anniversary Card
 * and future shareable cards.
 */
export async function exportCardElementToPng(
  element: HTMLElement,
  downloadBasename: string
): Promise<'copied' | 'downloaded'> {
  const html2canvas = (await import('html2canvas')).default;
  const scale = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const canvas = await html2canvas(element, {
    backgroundColor: '#0f172a',
    useCORS: true,
    scale,
    scrollX: 0,
    scrollY: 0,
    ignoreElements: (el: Element) => el.hasAttribute('data-card-export-ignore'),
  } as any);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b: Blob | null) => {
      if (b) resolve(b);
      else reject(new Error('Failed to render card PNG'));
    }, 'image/png');
  });

  const canCopy =
    typeof navigator !== 'undefined' &&
    !!navigator.clipboard &&
    typeof navigator.clipboard.write === 'function' &&
    typeof ClipboardItem !== 'undefined';

  if (canCopy) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return 'copied';
    } catch {
      // Clipboard write may be denied (e.g. non-secure context or browser policy); fall back to download.
    }
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${downloadBasename}.png`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return 'downloaded';
}
