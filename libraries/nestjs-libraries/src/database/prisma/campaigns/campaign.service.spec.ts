import { Logger, NotFoundException } from '@nestjs/common';
import type { CampaignRepository } from './campaign.repository';
import type { IntegrationService } from '../integrations/integration.service';
import type { PostsService } from '../posts/posts.service';
import { CampaignService } from './campaign.service';

jest.mock('./campaign.repository', () => ({ CampaignRepository: jest.fn() }));
jest.mock('@gitroom/nestjs-libraries/database/prisma/posts/posts.service', () => ({ PostsService: jest.fn() }));
jest.mock('@gitroom/nestjs-libraries/database/prisma/integrations/integration.service', () => ({ IntegrationService: jest.fn() }));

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
