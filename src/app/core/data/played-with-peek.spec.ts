import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { PgcrApiService } from './archive-api.service';
import { environment } from '../../../environments/environment';

describe('PgcrApiService.fetchPlayedWithPeek', () => {
  let service: PgcrApiService;
  let httpMock: HttpTestingController;
  const prevUse = environment.useExternalPgcr;
  const prevRoot = environment.pgcrApiRoot;
  const prevPw = environment.enablePlayedWith;

  beforeEach(() => {
    (environment as any).useExternalPgcr = true;
    (environment as any).pgcrApiRoot = '/dc-archive';
    (environment as any).enablePlayedWith = true;
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [PgcrApiService],
    });
    service = TestBed.inject(PgcrApiService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
    (environment as any).useExternalPgcr = prevUse;
    (environment as any).pgcrApiRoot = prevRoot;
    (environment as any).enablePlayedWith = prevPw;
  });

  it('treats 404 as silent null (older API)', async () => {
    const p = service.fetchPlayedWithPeek(['111', '222']);
    const req = httpMock.expectOne(r => r.url.includes('/played-with/peek'));
    expect(req.request.method).toBe('POST');
    req.flush({ error: 'not found' }, { status: 404, statusText: 'Not Found' });
    expect(await p).toBeNull();
  });

  it('returns incomplete without partners', async () => {
    const p = service.fetchPlayedWithPeek(['111', '222']);
    const req = httpMock.expectOne(r => r.url.includes('/played-with/peek'));
    req.flush({ complete: false, partners: [{ membershipId: 'x', displayName: 'Nope' }] });
    const resp = await p;
    expect(resp).toEqual({ complete: false, partners: [], accounts: [] });
  });

  it('returns complete partners when every account is ready', async () => {
    const p = service.fetchPlayedWithPeek(['111', '222']);
    const req = httpMock.expectOne(r => r.url.includes('/played-with/peek'));
    req.flush({
      complete: true,
      partners: [
        {
          membershipId: '99',
          displayName: 'Kaiser#4896',
          activitiesTogether: 12,
          timeTogetherSeconds: 120,
        },
      ],
      accounts: [
        { id: '111', status: 'ready' },
        { id: '222', status: 'ready' },
      ],
    });
    const resp = await p;
    expect(resp?.complete).toBe(true);
    expect(resp?.partners[0].displayName).toBe('Kaiser#4896');
  });

  it('treats network errors as silent null', async () => {
    const p = service.fetchPlayedWithPeek(['111']);
    const req = httpMock.expectOne(r => r.url.includes('/played-with/peek'));
    req.error(new ProgressEvent('error'));
    expect(await p).toBeNull();
  });
});
