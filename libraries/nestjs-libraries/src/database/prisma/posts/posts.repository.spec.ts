import { PostsRepository } from './posts.repository';

describe('PostsRepository calendar range', () => {
  const findMany = jest.fn();
  const repository = new PostsRepository(
    { model: { post: { findMany } } } as unknown as ConstructorParameters<
      typeof PostsRepository
    >[0],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined
  );
  const startDate = '2026-11-01T12:00:00Z';
  const endDate = '2026-11-03T12:00:00Z';

  beforeEach(() => findMany.mockReset());

  it('jumps to the first in-window occurrence and includes both endpoints', async () => {
    const publishedAt = new Date('2000-01-01T12:00:00Z');
    findMany.mockResolvedValue([
      { id: 'recurring', publishDate: publishedAt, intervalInDays: 1 },
    ]);
    const posts = await repository.getPosts('org', {
      startDate,
      endDate,
      customer: 'customer',
    });
    expect(posts.map((post) => post.publishDate.toISOString())).toEqual([
      '2026-11-01T12:00:00.000Z',
      '2026-11-02T12:00:00.000Z',
      '2026-11-03T12:00:00.000Z',
    ]);
    expect(
      posts.every(
        (post) => 'actualDate' in post && post.actualDate === publishedAt
      )
    ).toBe(true);
    expect(findMany.mock.calls[0][0].where).toEqual({
      organizationId: 'org',
      publishDate: { lte: new Date(endDate) },
      OR: [
        { publishDate: { gte: new Date(startDate) } },
        { intervalInDays: { gt: 0 } },
      ],
      integration: {
        deletedAt: null,
        organizationId: 'org',
        customerId: 'customer',
      },
      deletedAt: null,
      parentPostId: null,
    });
  });

  it('preserves the recurring time of day and handles non-positive intervals', async () => {
    const publishDate = new Date('2026-11-02T11:00:00Z');
    findMany.mockResolvedValue([
      {
        id: 'recurring',
        publishDate: new Date('2026-10-30T11:00:00Z'),
        intervalInDays: 2,
      },
      { id: 'single', publishDate, intervalInDays: -1 },
    ]);
    const posts = await repository.getPosts('org', {
      startDate,
      endDate,
      customer: undefined,
    });
    expect(
      posts.map((post) => [post.id, post.publishDate.toISOString()])
    ).toEqual([
      ['recurring', '2026-11-03T11:00:00.000Z'],
      ['single', publishDate.toISOString()],
    ]);
  });

  it('skips the query for a reversed range', async () => {
    await expect(
      repository.getPosts('org', {
        startDate: endDate,
        endDate: startDate,
        customer: undefined,
      })
    ).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
