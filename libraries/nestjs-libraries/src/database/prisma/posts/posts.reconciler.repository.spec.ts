import { PostsRepository } from './posts.repository';

jest.mock('@gitroom/nestjs-libraries/database/prisma/prisma.service', () => ({
  PrismaRepository: jest.fn(),
}));

describe('PostsRepository reconciliation queries', () => {
  const post = { findMany: jest.fn(), updateMany: jest.fn() };
  const repository = new PostsRepository(
    { model: { post } } as any,
    null,
    null,
    null,
    null,
    null
  );
  beforeEach(() => jest.clearAllMocks());

  it('selects only active QUEUE roots in stable publish-date order with a bounded batch', () => {
    repository.getQueuedRootsForReconciliation();
    expect(post.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          state: 'QUEUE',
          deletedAt: null,
          parentPostId: null,
          releaseId: null,
          releaseURL: null,
        },
        orderBy: [{ publishDate: 'asc' }, { id: 'asc' }],
        take: 200,
      })
    );
  });
  it('excludes posts that already have a provider release marker', () => {
    repository.searchForMissingThreeHoursPosts();
    expect(post.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ releaseId: null, releaseURL: null }),
      })
    );
  });

  it('marks errors only if still QUEUE and not rescheduled or deleted', () => {
    const publishDate = new Date();
    repository.markMissedQueuedPost(
      'post',
      publishDate,
      'Please review and reschedule'
    );
    expect(post.updateMany).toHaveBeenCalledWith({
      where: { id: 'post', state: 'QUEUE', deletedAt: null, publishDate },
      data: { state: 'ERROR', error: 'Please review and reschedule' },
    });
  });
});
