import 'reflect-metadata';
import { YoutubeProvider } from './youtube.provider';
import { ApplicationFailure } from '@temporalio/common';

jest.mock('googleapis', () => ({ google: {} }));
jest.mock('@gitroom/nestjs-libraries/temporal/temporal.heartbeat', () => ({
  setHeartbeatDetails: jest.fn(),
}));
jest.mock(
  '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher',
  () => ({ getSsrfSafeDispatcher: jest.fn() })
);

describe('YoutubeProvider storage responses', () => {
  const path = 'https://storage.example/video.mp4?token=secret';
  let provider: YoutubeProvider;
  let fetchMock: jest.SpyInstance;
  beforeEach(() => {
    provider = new YoutubeProvider();
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => jest.restoreAllMocks());

  it('reports a HEAD 404 even when the error page has a content-length', async () => {
    fetchMock.mockResolvedValue(
      new Response(null, { status: 404, headers: { 'content-length': '200' } })
    );
    const failure = await provider['youtubeMediaSize'](path).catch(
      (error) => error
    );
    expect(failure).toBeInstanceOf(ApplicationFailure);
    expect(failure).toMatchObject({ type: 'bad_body', nonRetryable: true });
    expect(failure.message).toMatch(/not found.*HTTP 404.*migration/);
    expect(failure.message).not.toContain('secret');
  });
  it('returns the normal HEAD size', async () => {
    fetchMock.mockResolvedValue(
      new Response(null, { status: 200, headers: { 'content-length': '1024' } })
    );
    await expect(provider['youtubeMediaSize'](path)).resolves.toBe(1024);
  });
  it.each([404, 403, 500, 200])(
    'includes HTTP %s in range errors without URL secrets',
    async (status) => {
      fetchMock.mockResolvedValue(new Response('error', { status }));
      const failure = await provider['youtubeChunkStream'](path, 0, 9).catch(
        (error) => error
      );
      expect(failure).toMatchObject({ type: 'bad_body', nonRetryable: true });
      expect(failure.message).toContain(`HTTP ${status}`);
      expect(failure.message).not.toContain('secret');
      if (status === 404)
        expect(failure.message).toMatch(/not found.*migration/);
    }
  );
  it('returns the original stream for a successful byte-range response', async () => {
    const response = new Response('0123456789', { status: 206 });
    fetchMock.mockResolvedValue(response);
    await expect(provider['youtubeChunkStream'](path, 0, 9)).resolves.toBe(
      response.body
    );
    expect(fetchMock).toHaveBeenCalledWith(
      path,
      expect.objectContaining({
        headers: { Range: 'bytes=0-9', 'accept-encoding': 'identity' },
      })
    );
  });
});
