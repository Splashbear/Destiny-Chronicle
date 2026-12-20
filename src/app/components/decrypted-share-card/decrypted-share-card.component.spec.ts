import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DecryptedShareCardComponent } from './decrypted-share-card.component';
import type { AnniversaryFirst } from '../anniversary-celebration-banner/anniversary-celebration-banner.component';

describe('DecryptedShareCardComponent export', () => {
  let fixture: ComponentFixture<DecryptedShareCardComponent>;
  let originalClipboard: PropertyDescriptor | undefined;
  let written: Blob | undefined;

  const memory = {
    first: {} as any,
    type: 'guardian-first',
    activityName: 'Vault of Glass',
    year: 2021,
    yearsAgo: 5,
    game: 'D2',
    completionDate: '2021-05-22T18:00:00Z',
    dateLabel: 'May 22, 2021',
    fireteamNames: ['Alpha', 'Bravo'],
  } as AnniversaryFirst;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [DecryptedShareCardComponent] }).compileComponents();
    originalClipboard = Object.getOwnPropertyDescriptor(Navigator.prototype, 'clipboard');
    written = undefined;
    Object.defineProperty(Navigator.prototype, 'clipboard', {
      configurable: true,
      get: () => ({
        write: async (items: ClipboardItem[]) => {
          written = await items[0].getType('image/png');
        },
      }),
    });
    fixture = TestBed.createComponent(DecryptedShareCardComponent);
    fixture.componentRef.setInput('open', true);
    fixture.componentRef.setInput('memory', memory);
    fixture.componentRef.setInput('memories', [memory]);
    fixture.detectChanges();
  });

  afterEach(() => {
    if (originalClipboard) Object.defineProperty(Navigator.prototype, 'clipboard', originalClipboard);
  });

  it('shows Copy card and Download PNG buttons', () => {
    const labels = Array.from(fixture.nativeElement.querySelectorAll('.dsc-btn')).map((b: any) =>
      b.textContent.trim()
    );
    expect(labels).toEqual(['Copy card', 'Download PNG', 'Close']);
  });

  it('Copy card puts a 1200x630 PNG on the clipboard', async () => {
    await fixture.componentInstance.copyPng();
    fixture.detectChanges();

    expect(written).toBeTruthy();
    expect(written!.type).toBe('image/png');
    expect(written!.size).toBeGreaterThan(1000);
    const dims = await createImageBitmap(written!);
    expect(dims.width).toBe(1200);
    expect(dims.height).toBe(630);
    expect(fixture.componentInstance.copyLabel).toBe('Copied card');
    expect(document.querySelectorAll('iframe').length).toBe(0);
  });
});
