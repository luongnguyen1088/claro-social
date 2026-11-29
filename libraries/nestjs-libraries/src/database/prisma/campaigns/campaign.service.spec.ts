import { Logger, NotFoundException } from '@nestjs/common';
import type { CampaignRepository } from './campaign.repository';
import type { IntegrationService } from '../integrations/integration.service';
import type { PostsService } from '../posts/posts.service';
import { CampaignService } from './campaign.service';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';

jest.mock('./campaign.repository', () => ({ CampaignRepository: jest.fn() }));
jest.mock('@gitroom/nestjs-libraries/database/prisma/posts/posts.service', () => ({ PostsService: jest.fn() }));
jest.mock('@gitroom/nestjs-libraries/database/prisma/integrations/integration.service', () => ({ IntegrationService: jest.fn() }));
jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: { createStorage: jest.fn() },
}));

describe('CampaignService', () => {
  const now = new Date('2026-11-30T02:00:00Z'); // Monday, 09:00 in Vietnam
  const nextRun = new Date('2026-11-30T03:00:00Z');
  const campaign = {
    id: 'campaign',
    organizationId: 'org',
    name: 'Campaign',
    channels: '["channel"]',
    postingTime: '10:00',
    postingTimes: '["17:00","10:00"]',
    scheduleDays: '[1]',
    failureCount: 2,
    recycleMedia: false,
  };
  const media = { id: 'media', url: 'https://example.com/media.mp4' };
  const integration = { id: 'channel', providerIdentifier: 'youtube' };

  const repo = {
    getCampaign: jest.fn(),
    createCampaign: jest.fn(),
    updateCampaign: jest.fn(),
    deleteCampaign: jest.fn(),
    changeActive: jest.fn(),
    getCampaignMedia: jest.fn(),
    addMedia: jest.fn(),
    deleteMedia: jest.fn(),
    touchMedia: jest.fn(),
    recycleMediaFromOriginal: jest.fn(),
    createRun: jest.fn(),
    getDueCampaigns: jest.fn(),
    tryLockCampaign: jest.fn(),
    unlockCampaign: jest.fn(),
  };
  const posts = { createPost: jest.fn() };
  const integrations = { getIntegrationsList: jest.fn() };
  let service: CampaignService;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers().setSystemTime(now);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    repo.getCampaign.mockResolvedValue(campaign);
    repo.getCampaignMedia.mockResolvedValue([media]);
    repo.updateCampaign.mockResolvedValue(campaign);
    repo.changeActive.mockResolvedValue(campaign);
    repo.getDueCampaigns.mockResolvedValue([campaign]);
    repo.tryLockCampaign.mockResolvedValue(true);
    posts.createPost.mockResolvedValue([{ postId: 'post', integration }]);
    integrations.getIntegrationsList.mockResolvedValue([integration]);
    service = new CampaignService(
      repo as unknown as CampaignRepository,
      posts as unknown as PostsService,
      integrations as unknown as IntegrationService
    );
    jest.spyOn(service, 'generateCaptionWithAI').mockResolvedValue({ title: 'Title', content: 'Caption' });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  describe('generateCaptionWithAI', () => {
    const originalEnv = process.env;
    let fetchMock: jest.SpiedFunction<typeof fetch>;

    const completion = (content: string) => new Response(JSON.stringify({
      choices: [{ message: { content } }],
    }));
    const imageUrl = 'https://example.com/media.PNG?token=abc#preview';
    const imageMedia = { ...media, url: imageUrl };
    const imageResponse = () => new Response(Uint8Array.of(1, 2, 3));
    const caption = { title: 'Image title', content: 'Image caption' };
    const requestBody = (callIndex: number) =>
      JSON.parse(fetchMock.mock.calls[callIndex][1]!.body as string);

    beforeEach(() => {
      jest.mocked(service.generateCaptionWithAI).mockRestore();
      fetchMock = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('Unexpected fetch'));
      process.env = { ...originalEnv };
      delete process.env.FOSTA_AI_URL;
      delete process.env.FOSTA_API_KEY;
      delete process.env.FOSTA_AI_MODEL;
      delete process.env.FOSTA_AI_VISION_MODEL;
      delete process.env.OPENAI_API_KEY;
      delete process.env.CAMPAIGN_OPENAI_MODEL;
      delete process.env.CAMPAIGN_OPENAI_VISION_MODEL;
    });

    afterEach(() => {
      process.env = originalEnv;
    });

    it('uses Fosta first and normalizes and truncates its title', async () => {
      process.env.OPENAI_API_KEY = 'test-openai-key';
      const timeout = jest.spyOn(AbortSignal, 'timeout');
      const title = `Video ${'x'.repeat(94)}`;
      fetchMock.mockResolvedValueOnce(completion(JSON.stringify({
        title: `  Video\n${'x'.repeat(110)}  `,
        content: 'Fosta caption',
      })));

      await expect(service.generateCaptionWithAI(campaign, media)).resolves.toEqual({
        title,
        content: 'Fosta caption',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith('https://codex.fosta.app/v1/chat/completions', expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer sk-fosta-internal' }),
        signal: timeout.mock.results[0].value,
      }));
      expect(timeout).toHaveBeenCalledWith(45_000);
      expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string).model).toBe('gpt-6-sol');
    });

    it.each([
      [imageMedia, imageResponse, 'image/png'],
      [{ ...media, type: 'image', url: 'https://example.com/asset' },
        () => new Response(Uint8Array.of(1, 2, 3), { headers: { 'content-type': 'image/webp' } }),
        'image/webp'],
    ] as const)('sends image media as a data URL to Fosta Vision (%j)', async (item, response, mime) => {
      const timeout = jest.spyOn(AbortSignal, 'timeout');
      fetchMock.mockResolvedValueOnce(response()).mockResolvedValueOnce(completion(JSON.stringify(caption)));

      await expect(service.generateCaptionWithAI(campaign, item)).resolves.toEqual(caption);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(timeout).toHaveBeenNthCalledWith(1, 10_000);
      expect(fetchMock).toHaveBeenNthCalledWith(1, item.url, { signal: timeout.mock.results[0].value });
      expect(fetchMock.mock.calls[1][0]).toBe('https://codex.fosta.app/v1/chat/completions');
      expect(requestBody(1).model).toBe('gpt-6-luna');
      expect(requestBody(1).messages[1]).toEqual({
        role: 'user',
        content: [
          { type: 'text', text: expect.any(String) },
          { type: 'image_url', image_url: { url: `data:${mime};base64,AQID` } },
        ],
      });
    });

    it.each([
      ['non-image content type', () => Promise.resolve(new Response('html', { headers: { 'content-type': 'text/html' } }))],
      ['HTTP error', () => Promise.resolve(new Response(null, { status: 404 }))],
      ['rejected download', () => Promise.reject(new Error('Download failed'))],
    ] as const)('uses text-only Fosta after an image download with %s', async (_reason, download) => {
      fetchMock.mockImplementationOnce(download).mockResolvedValueOnce(completion(JSON.stringify(caption)));

      await expect(service.generateCaptionWithAI(campaign, imageMedia)).resolves.toEqual(caption);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(requestBody(1).model).toBe('gpt-6-sol');
      expect(requestBody(1).messages[1].content).toEqual(expect.any(String));
    });

    it.each([true, false])('uses text-only Fosta for an oversized image (content-length present: %s)', async (hasLength) => {
      const size = 8 * 1024 * 1024 + 1;
      const response = new Response(null, {
        headers: hasLength ? { 'content-length': String(size) } : undefined,
      });
      const readBody = jest.spyOn(response, 'arrayBuffer').mockResolvedValue(new ArrayBuffer(size));
      fetchMock.mockResolvedValueOnce(response).mockResolvedValueOnce(completion(JSON.stringify(caption)));

      await expect(service.generateCaptionWithAI(campaign, imageMedia)).resolves.toEqual(caption);
      expect(readBody).toHaveBeenCalledTimes(hasLength ? 0 : 1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(requestBody(1).model).toBe('gpt-6-sol');
      expect(requestBody(1).messages[1].content).toEqual(expect.any(String));
    });

    it('uses OpenAI Vision after Fosta Vision fails', async () => {
      process.env.OPENAI_API_KEY = 'test-openai-key';
      process.env.FOSTA_AI_VISION_MODEL = 'custom-fosta-vision';
      process.env.CAMPAIGN_OPENAI_VISION_MODEL = 'custom-openai-vision';
      fetchMock.mockResolvedValueOnce(imageResponse())
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(completion(JSON.stringify(caption)));

      await expect(service.generateCaptionWithAI(campaign, imageMedia)).resolves.toEqual(caption);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls[2][0]).toBe('https://api.openai.com/v1/chat/completions');
      expect(requestBody(1).model).toBe('custom-fosta-vision');
      expect(requestBody(2).model).toBe('custom-openai-vision');
      expect(requestBody(2).messages[1].content).toEqual(requestBody(1).messages[1].content);
    });

    it('uses text-only Fosta after Vision fails without an OpenAI key', async () => {
      fetchMock.mockResolvedValueOnce(imageResponse())
        .mockResolvedValueOnce(completion('{}'))
        .mockResolvedValueOnce(completion(JSON.stringify(caption)));

      await expect(service.generateCaptionWithAI(campaign, imageMedia)).resolves.toEqual(caption);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(requestBody(2).model).toBe('gpt-6-sol');
      expect(requestBody(2).messages[1].content).toEqual(requestBody(1).messages[1].content[0].text);
    });

    it('uses default copy after trying both Vision providers and then both text providers', async () => {
      process.env.OPENAI_API_KEY = 'test-openai-key';
      process.env.CAMPAIGN_OPENAI_MODEL = 'custom-openai-model';
      fetchMock.mockResolvedValueOnce(imageResponse());

      await expect(service.generateCaptionWithAI(campaign, imageMedia)).resolves.toEqual({
        title: campaign.name,
        content: `${campaign.name}\n\n`,
      });
      expect(fetchMock.mock.calls.slice(1).map(([url], index) => [url, requestBody(index + 1).model])).toEqual([
        ['https://codex.fosta.app/v1/chat/completions', 'gpt-6-luna'],
        ['https://api.openai.com/v1/chat/completions', 'custom-openai-model'],
        ['https://codex.fosta.app/v1/chat/completions', 'gpt-6-sol'],
        ['https://api.openai.com/v1/chat/completions', 'custom-openai-model'],
      ]);
    });

    it.each([
      ['HTTP error', () => new Response(null, { status: 503 })],
      ['empty completion', () => completion('')],
      ['invalid JSON', () => completion('{')],
      ['missing caption fields', () => completion('{}')],
    ] as const)('uses OpenAI after a Fosta %s', async (_reason, fostaResponse) => {
      process.env.OPENAI_API_KEY = 'test-openai-key';
      const caption = { title: 'OpenAI title', content: 'OpenAI caption' };
      fetchMock.mockResolvedValueOnce(fostaResponse()).mockResolvedValueOnce(completion(JSON.stringify(caption)));

      await expect(service.generateCaptionWithAI(campaign, media)).resolves.toEqual(caption);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://api.openai.com/v1/chat/completions', expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer test-openai-key' }),
        signal: expect.any(AbortSignal),
      }));
      expect(JSON.parse(fetchMock.mock.calls[1][1]!.body as string).model).toBe('gpt-4.1-mini');
    });

    it.each([undefined, '', 'sk-proj-'])('uses default copy when the OpenAI key is %p', async (key) => {
      if (key !== undefined) process.env.OPENAI_API_KEY = key;
      fetchMock.mockRejectedValueOnce(new Error('Fosta unavailable'));

      await expect(service.generateCaptionWithAI({ ...campaign, hashtags: '#learning' }, {
        ...media,
        name: 'Lesson video',
      })).resolves.toEqual({ title: 'Lesson video', content: 'Lesson video\n\n#learning' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('uses the campaign name when both requests fail and the media title is too short', async () => {
      process.env.OPENAI_API_KEY = 'test-openai-key';
      process.env.CAMPAIGN_OPENAI_MODEL = 'custom-model';
      fetchMock.mockRejectedValue(new Error('Upstream unavailable'));

      await expect(service.generateCaptionWithAI(campaign, { ...media, name: ' x ' })).resolves.toEqual({
        title: campaign.name,
        content: `${campaign.name}\n\n`,
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(JSON.parse(fetchMock.mock.calls[1][1]!.body as string).model).toBe('custom-model');
    });

    it('uses the default title when the AI and campaign titles are too short', async () => {
      fetchMock.mockResolvedValueOnce(completion(JSON.stringify({ title: '🎥', content: 'Caption' })));

      await expect(service.generateCaptionWithAI({ ...campaign, name: ' x ' }, media)).resolves.toEqual({
        title: 'Video chia sẻ',
        content: 'Caption',
      });
    });
  });

  describe('campaign writes', () => {
    it('whitelists create fields and serializes array and schedule values', async () => {
      await service.createCampaign('org', {
        name: 'Campaign',
        channels: ['channel'],
        platformRules: ['rule'],
        postingTimes: '17:00, 10:00',
        scheduleDays: '[1,7,"2",2.5]',
        isActive: false,
        id: 'injected',
        organizationId: 'other-org',
        lastPostedAt: now,
        nextRunAt: now,
        media: [],
      });

      expect(repo.createCampaign).toHaveBeenCalledWith('org', {
        name: 'Campaign',
        channels: '["channel"]',
        platformRules: '["rule"]',
        postingTime: '17:00',
        postingTimes: '["17:00","10:00"]',
        scheduleDays: '[1]',
        isActive: false,
        nextRunAt: nextRun,
      });
    });

    it('whitelists update fields and uses saved weekdays for a times-only update', async () => {
      await service.updateCampaign('org', 'campaign', {
        channels: ['new-channel'],
        platformRules: null,
        postingTimes: '["08:00"]',
        organizationId: 'other-org',
        failureCount: 99,
        lockedAt: now,
      });

      expect(repo.getCampaign).toHaveBeenCalledWith('org', 'campaign');
      expect(repo.updateCampaign).toHaveBeenCalledWith('org', 'campaign', {
        channels: '["new-channel"]',
        platformRules: null,
        postingTime: '08:00',
        postingTimes: '["08:00"]',
        nextRunAt: new Date('2026-12-07T01:00:00Z'),
      });
    });

    it('uses saved times for a days-only update', async () => {
      await service.updateCampaign('org', 'campaign', { scheduleDays: [2] });
      expect(repo.updateCampaign).toHaveBeenCalledWith('org', 'campaign', {
        scheduleDays: '[2]',
        nextRunAt: new Date('2026-12-01T03:00:00Z'),
      });
    });

    it('keeps serialized fields and accepts null channels', async () => {
      await service.updateCampaign('org', 'campaign', {
        channels: '["channel"]',
        platformRules: '["rule"]',
      });
      expect(repo.updateCampaign).toHaveBeenLastCalledWith('org', 'campaign', {
        channels: '["channel"]',
        platformRules: '["rule"]',
      });
      await service.updateCampaign('org', 'campaign', { channels: null });
      expect(repo.updateCampaign).toHaveBeenLastCalledWith('org', 'campaign', { channels: null });
      expect(repo.getCampaign).not.toHaveBeenCalled();
    });

    it('recalculates the schedule when activating through either entry point', async () => {
      await service.updateCampaign('org', 'campaign', { isActive: true });
      expect(repo.updateCampaign).toHaveBeenCalledWith('org', 'campaign', { isActive: true, nextRunAt: nextRun });
      await service.changeActive('org', 'campaign', true);
      expect(repo.changeActive).toHaveBeenCalledWith('org', 'campaign', true, nextRun);
    });

    it('returns NotFoundException when scoped mutations have no target', async () => {
      repo.updateCampaign.mockResolvedValue(null);
      repo.deleteCampaign.mockResolvedValue(null);
      repo.changeActive.mockResolvedValue(null);

      await expect(service.updateCampaign('other-org', 'campaign', { name: 'Updated' })).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.deleteCampaign('other-org', 'campaign')).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.changeActive('other-org', 'campaign', false)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects a schedule update before writing if the campaign is missing', async () => {
      repo.getCampaign.mockResolvedValue(null);
      await expect(service.updateCampaign('other-org', 'campaign', { postingTimes: ['10:00'] })).rejects.toBeInstanceOf(NotFoundException);
      expect(repo.updateCampaign).not.toHaveBeenCalled();
    });
  });

  describe('calculateNextRun', () => {
    it('chooses the earliest upcoming valid slot from unsorted times', () => {
      expect(service.calculateNextRun(['17:00', '08:00', '10:00', '10:00', '09:60'], [1], now)).toEqual(nextRun);
    });

    it('uses the Vietnam weekday across UTC midnight', () => {
      const sundayUtc = new Date('2026-11-29T18:00:00Z');
      expect(service.calculateNextRun(['02:00'], [1], sundayUtc)).toEqual(new Date('2026-11-29T19:00:00Z'));
    });

    it('checks the same weekday in the following week', () => {
      expect(service.calculateNextRun(['08:00'], [1], now)).toEqual(new Date('2026-12-07T01:00:00Z'));
    });

    it.each([
      { slots: ['24:00', '10:60', '9:30', '12:30junk'], days: [1] },
      { slots: [], days: [1] },
      { slots: ['10:00'], days: [] },
    ])('falls back by two hours for $slots on $days', ({ slots, days }) => {
      expect(service.calculateNextRun(slots, days, now)).toEqual(new Date('2026-11-30T04:00:00Z'));
    });
  });

  describe('media ownership', () => {
    it('permits writes after a scoped lookup', async () => {
      await service.addMedia('org', 'campaign', { url: media.url });
      await service.deleteMedia('org', 'campaign', 'media');
      expect(repo.getCampaign).toHaveBeenNthCalledWith(1, 'org', 'campaign');
      expect(repo.getCampaign).toHaveBeenNthCalledWith(2, 'org', 'campaign');
      expect(repo.addMedia).toHaveBeenCalledWith('campaign', { url: media.url });
      expect(repo.deleteMedia).toHaveBeenCalledWith('campaign', 'media');
    });

    it('rejects writes when the campaign is outside the organization', async () => {
      repo.getCampaign.mockResolvedValue(null);
      await expect(service.addMedia('other-org', 'campaign', { url: media.url })).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.deleteMedia('other-org', 'campaign', 'media')).rejects.toBeInstanceOf(NotFoundException);
      expect(repo.getCampaign).toHaveBeenCalledWith('other-org', 'campaign');
      expect(repo.addMedia).not.toHaveBeenCalled();
      expect(repo.deleteMedia).not.toHaveBeenCalled();
    });
  });

  describe('runCampaign', () => {
    it.each([
      ['youtube', 100, { type: 'public', selfDeclaredMadeForKids: 'no', tags: [] }],
      ['tiktok', 90, {
        privacy_level: 'PUBLIC_TO_EVERYONE',
        duet: true,
        stitch: true,
        comment: true,
        autoAddMusic: 'no',
        video_made_with_ai: false,
        brand_content_toggle: false,
        brand_organic_toggle: false,
        content_posting_method: 'DIRECT_POST',
      }],
      ['facebook', 100, { tags: [], subreddit: [] }],
    ] as const)('builds settings for %s', async (providerIdentifier, maxLength, settings) => {
      integrations.getIntegrationsList.mockResolvedValue([{ ...integration, providerIdentifier }]);
      jest.mocked(service.generateCaptionWithAI).mockResolvedValue({ title: 'x'.repeat(120), content: 'Caption' });

      await service.runCampaign('campaign', 'org');

      expect(posts.createPost.mock.calls[0][1].posts[0].settings).toEqual({
        __type: providerIdentifier,
        title: 'x'.repeat(maxLength),
        ...settings,
      });
    });

    it.each([
      { recycleMedia: true, operation: 'touchMedia', unused: 'deleteMedia' },
      { recycleMedia: false, operation: 'deleteMedia', unused: 'touchMedia' },
    ] as const)('advances media and records the post with recycleMedia=$recycleMedia', async ({ recycleMedia, operation, unused }) => {
      repo.getCampaign.mockResolvedValue({ ...campaign, recycleMedia });

      await expect(service.runCampaign('campaign', 'org')).resolves.toMatchObject({ success: true, nextRunAt: nextRun });
      expect(repo[operation]).toHaveBeenCalledWith('campaign', 'media');
      expect(repo[unused]).not.toHaveBeenCalled();
      expect(repo.createRun).toHaveBeenCalledWith('campaign', expect.objectContaining({ postizPostId: 'post' }));
      expect(repo.unlockCampaign).toHaveBeenCalledWith('campaign', nextRun, 0, true);
    });

    it('rejects a campaign outside the organization', async () => {
      repo.getCampaign.mockResolvedValue(null);
      await expect(service.runCampaign('campaign', 'other-org')).rejects.toBeInstanceOf(NotFoundException);
      expect(repo.getCampaign).toHaveBeenCalledWith('other-org', 'campaign');
      expect(repo.getCampaignMedia).not.toHaveBeenCalled();
    });

    it('returns EMPTY_MEDIA without creating a post', async () => {
      repo.getCampaignMedia.mockResolvedValue([]);
      await expect(service.runCampaign('campaign', 'org')).resolves.toEqual({ success: false, reason: 'EMPTY_MEDIA' });
      expect(posts.createPost).not.toHaveBeenCalled();
    });

    it('returns NO_CHANNELS without creating a post or consuming media', async () => {
      integrations.getIntegrationsList.mockResolvedValue([{ ...integration, id: 'other-channel' }]);
      await expect(service.runCampaign('campaign', 'org')).resolves.toEqual({ success: false, reason: 'NO_CHANNELS' });
      expect(posts.createPost).not.toHaveBeenCalled();
      expect(repo.deleteMedia).not.toHaveBeenCalled();
      expect(repo.touchMedia).not.toHaveBeenCalled();
    });
  });

  describe('AI Image Studio', () => {
    const originalEnv = process.env;
    const studio = {
      ...campaign,
      mediaSource: 'ai_studio',
      aiImagePrompt: 'Retro typography',
      sourceCampaignId: 'source',
      recycleMedia: true,
    };
    const brief = {
      conceptTitle: 'Weekend tee',
      visualType: 'Apparel',
      imagePrompt: 'Soft daylight',
      captionHint: 'Ask how readers would style it',
    };
    const imageData = 'iVBORw0KGgo=';
    const dataUrl = `data:image/png;base64,${imageData}`;
    const uploadedUrl = 'https://example.com/generated.png';
    const fosta = 'https://codex.fosta.app/v1';
    const completion = (value: unknown) =>
      Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
    const image = () => Response.json({ data: [{ b64_json: imageData }] });
    const passed = () => completion({ pass: true, reason: '' });
    const uploadSimple = jest.fn();
    let fetchMock: jest.SpiedFunction<typeof fetch>;

    function jsonRequest(index: number) {
      return JSON.parse(fetchMock.mock.calls[index][1]!.body as string);
    }

    function expectNoQueueChanges() {
      expect(repo.recycleMediaFromOriginal).not.toHaveBeenCalled();
      expect(repo.touchMedia).not.toHaveBeenCalled();
      expect(repo.deleteMedia).not.toHaveBeenCalled();
    }

    beforeEach(() => {
      process.env = {
        ...originalEnv,
        FOSTA_API_KEY: 'test-key',
        FOSTA_AI_URL: '',
        FOSTA_AI_BRIEF_MODEL: '',
        FOSTA_AI_IMAGE_MODEL: '',
        FOSTA_AI_VISION_MODEL: '',
      };
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      repo.getCampaign.mockResolvedValue(studio);
      fetchMock = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('Unexpected fetch'));
      uploadSimple.mockResolvedValue(uploadedUrl);
      jest.mocked(UploadFactory.createStorage).mockReturnValue(
        { uploadSimple } as ReturnType<typeof UploadFactory.createStorage>
      );
    });

    afterEach(() => {
      process.env = originalEnv;
    });

    it.each(['2026-11-30T18:00:00Z', '2026-12-04T18:00:00Z'])(
      'edits a source SKU on Vietnam Tuesday or Saturday (%s UTC)',
      async (date) => {
        jest.setSystemTime(new Date(date));
        repo.getCampaign.mockResolvedValueOnce(studio).mockResolvedValueOnce({ id: 'source' });
        const sku = { id: 'sku', name: 'Retro Tee', url: 'https://example.com/sku.png' };
        repo.getCampaignMedia.mockResolvedValue([{ ...media, type: 'video' }, sku]);
        jest.mocked(service.generateCaptionWithAI).mockRestore();
        fetchMock.mockResolvedValueOnce(new Response(Buffer.from(imageData, 'base64'), {
          headers: { 'content-type': 'image/png' },
        })).mockResolvedValueOnce(completion(brief))
          .mockResolvedValueOnce(image())
          .mockResolvedValueOnce(passed())
          .mockResolvedValueOnce(completion({ title: 'Studio title', content: 'Studio caption' }));

        await expect(service.runCampaign('campaign', 'org')).resolves.toMatchObject({ success: true });

        expect(repo.getCampaign).toHaveBeenCalledWith('org', 'source');
        expect(repo.getCampaignMedia.mock.calls).toEqual([['source']]);
        expect(fetchMock.mock.calls[0][0]).toBe(sku.url);
        expect(jsonRequest(1)).toMatchObject({ model: 'gpt-6-luna' });
        expect(JSON.parse(jsonRequest(1).messages[1].content)).toMatchObject({
          mode: 'sku_lifestyle', skuName: sku.name, direction: studio.aiImagePrompt,
        });
        const [url, request] = fetchMock.mock.calls[2];
        expect(url).toBe(`${fosta}/images/edits`);
        expect(request?.body).toBeInstanceOf(FormData);
        const form = request!.body as FormData;
        expect(form.get('model')).toBe('gpt-image-2');
        expect(form.get('size')).toBe('1024x1024');
        expect(form.get('prompt')).toContain('Preserve the exact shirt print and color');
        expect(await (form.get('image') as Blob).arrayBuffer()).toEqual(
          Uint8Array.from(Buffer.from(imageData, 'base64')).buffer
        );
        expect(uploadSimple).toHaveBeenCalledWith(dataUrl);
        const captionRequest = jsonRequest(4);
        expect(captionRequest.model).toBe('gpt-6-luna');
        expect(captionRequest.messages[1].content).toEqual([
          { type: 'text', text: expect.stringContaining(brief.captionHint) },
          { type: 'image_url', image_url: { url: dataUrl } },
        ]);
        expect(posts.createPost.mock.calls[0][1].posts[0].value[0]).toMatchObject({
          content: 'Studio caption',
          image: [{ name: brief.conceptTitle, path: uploadedUrl }],
        });
        expect(repo.createRun).toHaveBeenCalledWith('campaign', expect.objectContaining({ mediaUrl: uploadedUrl }));
        expectNoQueueChanges();
      }
    );

    it.each([
      ['2026-12-03T02:00:00Z', 'concept_mockup'],
      ['2026-12-06T02:00:00Z', 'poll_or_quote'],
    ])('generates the %s Vietnam studio slot as %s', async (date, mode) => {
      jest.setSystemTime(new Date(date));
      fetchMock.mockResolvedValueOnce(completion(brief)).mockResolvedValueOnce(image()).mockResolvedValueOnce(passed());

      await expect(service.runCampaign('campaign', 'org')).resolves.toMatchObject({ success: true });

      expect(JSON.parse(jsonRequest(0).messages[1].content)).toMatchObject({ mode });
      expect(fetchMock.mock.calls[1][0]).toBe(`${fosta}/images/generations`);
      expect(jsonRequest(1)).toEqual({
        model: 'gpt-image-2', size: '1024x1024', prompt: expect.stringContaining(brief.imagePrompt),
      });
      expect(repo.getCampaignMedia).not.toHaveBeenCalled();
      expectNoQueueChanges();
    });

    it.each([
      ['', '', 'gpt-6-luna'],
      ['', 'vision-model', 'vision-model'],
      ['brief-model', 'vision-model', 'brief-model'],
    ])('resolves the Creative Brief model (%s, %s) to %s', async (briefModel, visionModel, expected) => {
      process.env.FOSTA_AI_BRIEF_MODEL = briefModel;
      process.env.FOSTA_AI_VISION_MODEL = visionModel;
      process.env.FOSTA_AI_MODEL = 'caption-model';
      fetchMock.mockResolvedValueOnce(completion(brief))
        .mockResolvedValueOnce(image()).mockResolvedValueOnce(passed());

      await expect(service.runCampaign('campaign', 'org')).resolves.toMatchObject({ success: true });

      expect(jsonRequest(0).model).toBe(expected);
      expect(jsonRequest(2).model).toBe(visionModel || 'gpt-6-luna');
    });

    it.each(['TimeoutError', 'AbortError'])('retries a legacy image model after %s', async (errorName) => {
      process.env.FOSTA_AI_IMAGE_MODEL = 'gpt-image-1.5';
      fetchMock.mockResolvedValueOnce(completion(brief))
        .mockRejectedValueOnce(new DOMException('Image request interrupted', errorName))
        .mockResolvedValueOnce(image()).mockResolvedValueOnce(passed());

      await expect(service.runCampaign('campaign', 'org')).resolves.toMatchObject({ success: true });

      expect(jsonRequest(1).model).toBe('gpt-image-1.5');
      expect(jsonRequest(2)).toEqual({ ...jsonRequest(1), model: 'gpt-image-2' });
      expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.objectContaining({
        imageModel: 'gpt-image-1.5', retryImageModel: 'gpt-image-2', errorName,
      }));
      expect(uploadSimple).toHaveBeenCalledWith(dataUrl);
    });

    it.each([
      ['request error', new Error('Image service unavailable')],
      ['timeout', new DOMException('Image request timed out', 'TimeoutError')],
    ])('uses the first image when the QA correction fails (%s)', async (_scenario, error) => {
      fetchMock.mockResolvedValueOnce(completion(brief)).mockResolvedValueOnce(image())
        .mockResolvedValueOnce(completion({ pass: false, reason: 'Correct the misspelled text' }))
        .mockRejectedValueOnce(error);

      await expect(service.runCampaign('campaign', 'org')).resolves.toMatchObject({ success: true });

      expect(jsonRequest(3).prompt).toContain('Correct the misspelled text');
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.objectContaining({
        message: expect.stringContaining('Using the first image'),
      }));
      expect(uploadSimple).toHaveBeenCalledTimes(1);
      expect(uploadSimple).toHaveBeenCalledWith(dataUrl);
      expect(posts.createPost).toHaveBeenCalledTimes(1);
    });

    it('retries one QA rejection and records the failed cron run when the retry is rejected', async () => {
      repo.getDueCampaigns.mockResolvedValue([studio]);
      const rejected = () => completion({ pass: false, reason: 'Correct the misspelled text' });
      fetchMock.mockResolvedValueOnce(completion(brief))
        .mockResolvedValueOnce(image()).mockResolvedValueOnce(rejected())
        .mockResolvedValueOnce(image()).mockResolvedValueOnce(rejected());

      await expect(service.tickCron()).resolves.toMatchObject({
        results: [{ status: 'ERROR', error: expect.stringContaining('Vision QA rejected the retry') }],
      });
      expect(fetchMock.mock.calls.filter(([url]) => url === `${fosta}/images/generations`)).toHaveLength(2);
      expect(jsonRequest(3).prompt).toContain('Correct the misspelled text');
      expect(uploadSimple).not.toHaveBeenCalled();
      expect(posts.createPost).not.toHaveBeenCalled();
      expect(repo.unlockCampaign).toHaveBeenCalledWith('campaign', nextRun, 3, false);
      expect(repo.createRun).toHaveBeenCalledWith('campaign', {
        status: 'failed', errorMessage: expect.stringContaining('Vision QA rejected the retry'),
      });
    });

    it('continues when Vision does not return a QA decision', async () => {
      fetchMock.mockResolvedValueOnce(completion(brief))
        .mockResolvedValueOnce(image()).mockResolvedValueOnce(completion('Unavailable'));

      await expect(service.runCampaign('campaign', 'org')).resolves.toMatchObject({ success: true });
      expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('no usable decision'));
      expect(uploadSimple).toHaveBeenCalledWith(dataUrl);
      expect(posts.createPost).toHaveBeenCalledTimes(1);
    });

    it('falls back to a concept when the source has no images and downloads a URL-only result', async () => {
      jest.setSystemTime(new Date('2026-12-01T02:00:00Z'));
      repo.getCampaign.mockResolvedValueOnce(studio).mockResolvedValueOnce({ id: 'source' });
      repo.getCampaignMedia.mockResolvedValue([media]);
      const resultUrl = 'https://example.com/result.png';
      fetchMock.mockResolvedValueOnce(completion(brief))
        .mockResolvedValueOnce(Response.json({ data: [{ url: resultUrl }] }))
        .mockResolvedValueOnce(new Response(Buffer.from(imageData, 'base64'), {
          headers: { 'content-type': 'image/png' },
        }))
        .mockResolvedValueOnce(passed());

      await expect(service.runCampaign('campaign', 'org')).resolves.toMatchObject({ success: true });

      expect(JSON.parse(jsonRequest(0).messages[1].content).mode).toBe('concept_mockup');
      expect(fetchMock.mock.calls[1][0]).toBe(`${fosta}/images/generations`);
      expect(fetchMock.mock.calls[2][0]).toBe(resultUrl);
      expect(uploadSimple).toHaveBeenCalledWith(dataUrl);
      expectNoQueueChanges();
    });

    it('preserves studio fields in campaign writes', async () => {
      const { mediaSource, aiImagePrompt, sourceCampaignId } = studio;
      const fields = { mediaSource, aiImagePrompt, sourceCampaignId };

      await service.createCampaign('org', { name: studio.name, ...fields });
      await service.updateCampaign('org', 'campaign', fields);

      expect(repo.createCampaign).toHaveBeenCalledWith('org', expect.objectContaining(fields));
      expect(repo.updateCampaign).toHaveBeenCalledWith('org', 'campaign', fields);
    });
  });

  describe('tickCron', () => {
    it('skips the campaign if it cannot acquire the atomic lock', async () => {
      repo.tryLockCampaign.mockResolvedValue(false);
      await expect(service.tickCron()).resolves.toEqual({ time: '09:00', processed: 0, results: [] });
      expect(repo.getDueCampaigns).toHaveBeenCalledWith('09:00', now);
      expect(repo.tryLockCampaign).toHaveBeenCalledWith('campaign', now);
      expect(repo.getCampaign).not.toHaveBeenCalled();
      expect(repo.unlockCampaign).not.toHaveBeenCalled();
    });

    it('advances and unlocks a skipped run without changing its failure count or last post time', async () => {
      repo.getCampaignMedia.mockResolvedValue([]);
      await expect(service.tickCron()).resolves.toMatchObject({
        processed: 1,
        results: [{ status: 'SKIPPED', success: false, reason: 'EMPTY_MEDIA' }],
      });
      expect(repo.unlockCampaign).toHaveBeenCalledWith('campaign', nextRun, 2, false);
    });

    it('advances and unlocks a failed run and increments the failure count', async () => {
      posts.createPost.mockRejectedValue(new Error('Post creation failed'));
      await expect(service.tickCron()).resolves.toMatchObject({
        processed: 1,
        results: [{ status: 'ERROR', error: 'Post creation failed' }],
      });
      expect(repo.unlockCampaign).toHaveBeenCalledWith('campaign', nextRun, 3, false);
    });
  });
});
