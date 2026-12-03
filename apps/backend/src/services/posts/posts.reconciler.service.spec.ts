import { Logger } from '@nestjs/common';
import { WorkflowNotFoundError } from '@temporalio/client';
import { PostsReconcilerService } from './posts.reconciler.service';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/posts/posts.repository',
  () => ({ PostsRepository: jest.fn() })
);
jest.mock('nestjs-temporal-core', () => ({ TemporalService: jest.fn() }));
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { set: jest.fn(), eval: jest.fn() },
}));

describe('PostsReconcilerService', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  const post = {
    id: 'root',
    organizationId: 'org',
    publishDate: new Date(now.getTime() + 60_000),
    integration: { providerIdentifier: 'youtube' },
  };
  let service: PostsReconcilerService;
  const posts = {
    getQueuedRootsForReconciliation: jest.fn(),
    markMissedQueuedPost: jest.fn(),
  };
  const workflow = { getHandle: jest.fn(), start: jest.fn(), list: jest.fn() };
  const describeWorkflow = jest.fn();
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers().setSystemTime(now);
    delete process.env.POST_RECONCILER_ENABLED;
    delete process.env.POST_RECONCILER_OVERDUE_GRACE_MINUTES;
    delete process.env.MCP_ONLY;
    delete process.env.RUN_CRON;
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    (ioRedis.set as jest.Mock).mockResolvedValue('OK');
    (ioRedis.eval as jest.Mock).mockResolvedValue(1);
    posts.getQueuedRootsForReconciliation.mockResolvedValue([post]);
    posts.markMissedQueuedPost.mockResolvedValue({ count: 1 });
    workflow.getHandle.mockReturnValue({ describe: describeWorkflow });
    workflow.list.mockImplementation(async function* () {});
    describeWorkflow.mockRejectedValue(
      new WorkflowNotFoundError('missing', 'post_root', undefined)
    );
    service = new PostsReconcilerService(
      posts as any,
      { client: { getRawClient: () => ({ workflow }) } } as any
    );
  });
  afterEach(() => {
    service.onModuleDestroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  it('skips a RUNNING workflow', async () => {
    describeWorkflow.mockResolvedValue({ status: { name: 'RUNNING' } });
    await service.reconcile();
    expect(workflow.getHandle).toHaveBeenCalledWith('post_root');
    expect(workflow.start).not.toHaveBeenCalled();
    expect(posts.markMissedQueuedPost).not.toHaveBeenCalled();
  });
  it('re-enqueues a missing future workflow with the normal payload', async () => {
    await service.reconcile();
    expect(workflow.start).toHaveBeenCalledWith(
      'postWorkflowV112',
      expect.objectContaining({
        workflowId: 'post_root',
        taskQueue: 'main',
        workflowIdConflictPolicy: 'FAIL',
        args: [{ taskQueue: 'youtube', postId: 'root', organizationId: 'org' }],
      })
    );
    expect(posts.markMissedQueuedPost).not.toHaveBeenCalled();
  });
  it('re-enqueues within grace using the workflow immediate overdue-date contract', async () => {
    posts.getQueuedRootsForReconciliation.mockResolvedValue([
      { ...post, publishDate: new Date(now.getTime() - 120 * 60_000) },
    ]);
    await service.reconcile();
    expect(workflow.start).toHaveBeenCalledTimes(1);
    expect(workflow.start.mock.calls[0][1].args[0].postNow).toBeUndefined();
    expect(posts.markMissedQueuedPost).not.toHaveBeenCalled();
  });
  it('marks posts beyond grace for manual review without publishing', async () => {
    const publishDate = new Date(now.getTime() - 121 * 60_000);
    posts.getQueuedRootsForReconciliation.mockResolvedValue([
      { ...post, publishDate },
    ]);
    await service.reconcile();
    expect(posts.markMissedQueuedPost).toHaveBeenCalledWith(
      'root',
      publishDate,
      expect.stringMatching(
        /more than 120 minutes.*Temporal workflow is missing.*reschedule/
      )
    );
    expect(workflow.start).not.toHaveBeenCalled();
  });
  it('does not mutate posts during transient Temporal errors', async () => {
    describeWorkflow.mockRejectedValue(new Error('UNAVAILABLE'));
    await service.reconcile();
    expect(posts.markMissedQueuedPost).not.toHaveBeenCalled();
    expect(workflow.start).not.toHaveBeenCalled();
  });
  it('skips when another replica holds the Redis lock', async () => {
    (ioRedis.set as jest.Mock).mockResolvedValue(null);
    await service.reconcile();
    expect(posts.getQueuedRootsForReconciliation).not.toHaveBeenCalled();
    expect(ioRedis.eval).not.toHaveBeenCalled();
  });
  it('protects a running recurring child when the canonical workflow is missing', async () => {
    workflow.list.mockImplementation(async function* () {
      yield { workflowId: 'post_root_repeat' };
    });
    await service.reconcile();
    expect(workflow.start).not.toHaveBeenCalled();
    expect(posts.markMissedQueuedPost).not.toHaveBeenCalled();
  });
  it('does not recover when the running-workflow lookup fails', async () => {
    workflow.list.mockImplementation(async function* () {
      throw new Error('UNAVAILABLE');
    });
    await service.reconcile();
    expect(workflow.start).not.toHaveBeenCalled();
    expect(posts.markMissedQueuedPost).not.toHaveBeenCalled();
  });
  it('stops when the lock lease is lost', async () => {
    (ioRedis.eval as jest.Mock).mockResolvedValue(0);
    await service.reconcile();
    expect(workflow.getHandle).not.toHaveBeenCalled();
  });
  it('advances past a full batch and wraps after the final batch', async () => {
    const batch = Array.from({ length: 200 }, (_, index) => ({
      ...post,
      id: `post-${index}`,
    }));
    posts.getQueuedRootsForReconciliation
      .mockResolvedValueOnce(batch)
      .mockResolvedValueOnce([]);
    describeWorkflow.mockResolvedValue({ status: { name: 'RUNNING' } });
    await service.reconcile();
    await service.reconcile();
    await service.reconcile();
    expect(posts.getQueuedRootsForReconciliation.mock.calls).toEqual([
      [undefined],
      [{ id: 'post-199', publishDate: post.publishDate }],
      [undefined],
    ]);
  });
  it('leaves existing closed workflows for manual review', async () => {
    describeWorkflow.mockResolvedValue({ status: { name: 'COMPLETED' } });
    await service.reconcile();
    expect(workflow.start).not.toHaveBeenCalled();
    expect(posts.markMissedQueuedPost).not.toHaveBeenCalled();
  });
  it('does not mark a post ERROR when starting its workflow fails', async () => {
    workflow.start.mockRejectedValueOnce(new Error('UNAVAILABLE'));
    await service.reconcile();
    expect(posts.markMissedQueuedPost).not.toHaveBeenCalled();
  });
  it('honors the configured grace', async () => {
    process.env.POST_RECONCILER_OVERDUE_GRACE_MINUTES = '10';
    posts.getQueuedRootsForReconciliation.mockResolvedValue([
      { ...post, publishDate: new Date(now.getTime() - 11 * 60_000) },
    ]);
    await service.reconcile();
    expect(posts.markMissedQueuedPost).toHaveBeenCalledWith(
      'root',
      expect.any(Date),
      expect.stringContaining('10 minutes')
    );
  });
  it('honors the enable toggle and cleans up the startup timer', async () => {
    process.env.POST_RECONCILER_ENABLED = 'false';
    await service.handleCronTick();
    expect(ioRedis.set).not.toHaveBeenCalled();
    delete process.env.POST_RECONCILER_ENABLED;
    service.onApplicationBootstrap();
    service.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(20_000);
    expect(ioRedis.set).not.toHaveBeenCalled();
  });
  it('runs startup reconciliation after a nonblocking delay and releases its own lock', async () => {
    service.onApplicationBootstrap();
    expect(ioRedis.set).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(20_000);
    expect(ioRedis.set).toHaveBeenCalledWith(
      'posts:reconciler:lock',
      expect.any(String),
      'PX',
      240_000,
      'NX'
    );
    const owner = (ioRedis.set as jest.Mock).mock.calls[0][1];
    expect(ioRedis.eval).toHaveBeenLastCalledWith(
      expect.stringContaining("redis.call('del'"),
      1,
      'posts:reconciler:lock',
      owner
    );
  });
});
