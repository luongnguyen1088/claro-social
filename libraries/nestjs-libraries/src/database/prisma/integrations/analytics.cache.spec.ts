import type { Organization } from '@prisma/client';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { IntegrationService } from './integration.service';
import { PostsService } from '../posts/posts.service';

jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { get: jest.fn(), set: jest.fn() },
}));
jest.mock('@gitroom/nestjs-libraries/integrations/social.abstract', () => ({
  RefreshToken: class extends Error {},
}));
jest.mock('./integration.repository', () => ({}));
jest.mock(
  '@gitroom/nestjs-libraries/integrations/integration.manager',
  () => ({})
);
jest.mock(
  '@gitroom/nestjs-libraries/integrations/refresh.integration.service',
  () => ({})
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service',
  () => ({})
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.repository',
  () => ({})
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/media/media.service',
  () => ({})
);
jest.mock(
  '@gitroom/nestjs-libraries/short-linking/short.link.service',
  () => ({})
);
jest.mock('@gitroom/nestjs-libraries/openai/openai.service', () => ({}));
jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: { createStorage: () => ({}) },
}));
jest.mock(
  '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher',
  () => ({})
);
jest.mock('@gitroom/helpers/utils/strip.html.validation', () => ({}));
jest.mock('@gitroom/helpers/utils/sanitize.post.content', () => ({}));

describe('Analytics Redis cache', () => {
  const org = { id: 'org' } as Organization;
  const analytics = [{ label: 'Views', data: [] }];
  const getIntegrationById = jest.fn();
  const getPostById = jest.fn();
  const provider = {
    analytics: jest.fn(),
    postAnalytics: jest.fn(),
    resolveReleaseId: jest.fn(),
  };
  const manager = { getSocialIntegration: jest.fn().mockReturnValue(provider) };
  const refresh = jest.fn();
  const integrations = new IntegrationService(
    { getIntegrationById } as unknown as ConstructorParameters<
      typeof IntegrationService
    >[0],
    undefined,
    manager as unknown as ConstructorParameters<typeof IntegrationService>[2],
    undefined,
    { refresh } as unknown as ConstructorParameters<
      typeof IntegrationService
    >[4],
    undefined
  );
  const posts = new PostsService(
    { getPostById } as unknown as ConstructorParameters<typeof PostsService>[0],
    manager as unknown as ConstructorParameters<typeof PostsService>[1],
    integrations,
    undefined,
    undefined,
    undefined,
    undefined,
    { refresh } as unknown as ConstructorParameters<typeof PostsService>[7]
  );
  const previousNodeEnv = process.env.NODE_ENV;
  const integrationKey = 'integration:org:channel:7';
  const postKey = 'post-analytics:org:post:7:release';

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NODE_ENV = 'production';
    const integration = {
      type: 'social',
      providerIdentifier: 'provider',
      internalId: 'account',
      token: 'expired',
      tokenExpiration: new Date(0),
    };
    getIntegrationById.mockResolvedValue(integration);
    getPostById.mockResolvedValue({
      id: 'post',
      releaseId: 'release',
      integration,
    });
    jest.mocked(ioRedis.get).mockResolvedValue(null);
    refresh.mockResolvedValue({ accessToken: 'refreshed' });
    provider.analytics.mockResolvedValue(analytics);
    provider.postAnalytics.mockResolvedValue(analytics);
    provider.resolveReleaseId.mockResolvedValue(undefined);
  });

  afterEach(() => {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });

  it('returns integration and post cache hits without refreshing or calling providers', async () => {
    jest.mocked(ioRedis.get).mockResolvedValue(JSON.stringify(analytics));

    await expect(
      integrations.checkAnalytics(org, 'channel', '7')
    ).resolves.toEqual(analytics);
    await expect(posts.checkPostAnalytics(org.id, 'post', 7)).resolves.toEqual(
      analytics
    );
    expect(ioRedis.get).toHaveBeenNthCalledWith(1, integrationKey);
    expect(ioRedis.get).toHaveBeenNthCalledWith(2, postKey);
    expect(getIntegrationById).toHaveBeenCalledWith(org.id, 'channel');
    expect(getPostById).toHaveBeenCalledWith('post', org.id);
    expect(refresh).not.toHaveBeenCalled();
    expect(manager.getSocialIntegration).not.toHaveBeenCalled();
    expect(ioRedis.set).not.toHaveBeenCalled();
  });

  it('refreshes expired tokens on cache misses and writes both results for 900 seconds', async () => {
    await expect(
      integrations.checkAnalytics(org, 'channel', '7')
    ).resolves.toEqual(analytics);
    await expect(posts.checkPostAnalytics(org.id, 'post', 7)).resolves.toEqual(
      analytics
    );
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(provider.analytics).toHaveBeenCalledWith('account', 'refreshed', 7);
    expect(provider.postAnalytics).toHaveBeenCalledWith(
      'account',
      'refreshed',
      'release',
      7
    );
    expect(ioRedis.set).toHaveBeenNthCalledWith(
      1,
      integrationKey,
      JSON.stringify(analytics),
      'EX',
      900
    );
    expect(ioRedis.set).toHaveBeenNthCalledWith(
      2,
      postKey,
      JSON.stringify(analytics),
      'EX',
      900
    );
  });

  it('retries a provider refresh error only once', async () => {
    provider.analytics.mockRejectedValue(
      new RefreshToken('provider', '{}', '', 'expired')
    );

    await expect(
      integrations.checkAnalytics(org, 'channel', '7')
    ).resolves.toEqual([]);
    expect(provider.analytics).toHaveBeenCalledTimes(2);
    expect(ioRedis.get).toHaveBeenCalledTimes(1);
    expect(ioRedis.set).not.toHaveBeenCalled();
  });

  it('does not cache analytics for a release that is still pending', async () => {
    provider.resolveReleaseId.mockResolvedValue({ pending: true });

    await expect(posts.checkPostAnalytics(org.id, 'post', 7)).resolves.toEqual(
      analytics
    );
    expect(ioRedis.set).not.toHaveBeenCalled();
  });
});
