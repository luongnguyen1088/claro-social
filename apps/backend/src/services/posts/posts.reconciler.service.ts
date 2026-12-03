import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { randomUUID } from 'crypto';
import { TemporalService } from 'nestjs-temporal-core';
import { WorkflowNotFoundError } from '@temporalio/client';
import { PostsRepository } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.repository';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { postWorkflowOptions } from '@gitroom/nestjs-libraries/temporal/post.workflow.options';

const LOCK_KEY = 'posts:reconciler:lock';
const LOCK_MS = 240_000;
const RELEASE_LOCK = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;
const RENEW_LOCK = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;

@Injectable()
export class PostsReconcilerService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(PostsReconcilerService.name);
  private startupTimer?: ReturnType<typeof setTimeout>;
  private running = false;
  private destroyed = false;
  private after?: { id: string; publishDate: Date };

  constructor(
    private readonly posts: PostsRepository,
    private readonly temporal: TemporalService
  ) {}

  private enabled() {
    return (
      process.env.POST_RECONCILER_ENABLED !== 'false' &&
      process.env.RUN_CRON !== 'false' &&
      !process.env.MCP_ONLY
    );
  }

  onApplicationBootstrap() {
    if (this.enabled()) {
      this.startupTimer = setTimeout(() => void this.reconcile(true), 20_000);
      this.startupTimer.unref();
    }
  }

  onModuleDestroy() {
    this.destroyed = true;
    clearTimeout(this.startupTimer);
  }

  @Cron('*/5 * * * *')
  async handleCronTick() {
    await this.reconcile();
  }

  async reconcile(startup = false): Promise<void> {
    if (!this.enabled() || this.running || this.destroyed) return;
    // The development MockRedis has no distributed lock semantics.
    if (typeof ioRedis.eval !== 'function') {
      if (startup)
        this.logger.warn('Post reconciliation requires Redis; skipped');
      return;
    }
    this.running = true;
    const owner = randomUUID();
    let locked = false;
    let recovered = 0;
    let errored = 0;
    try {
      locked =
        (await ioRedis.set(LOCK_KEY, owner, 'PX', LOCK_MS, 'NX')) === 'OK';
      if (!locked) return;
      const raw = this.temporal.client.getRawClient();
      if (!raw) {
        this.logger.warn(
          'Post reconciliation skipped: Temporal client unavailable'
        );
        return;
      }
      const configuredGrace = Number(
        process.env.POST_RECONCILER_OVERDUE_GRACE_MINUTES ?? 120
      );
      const graceMinutes =
        Number.isFinite(configuredGrace) && configuredGrace >= 0
          ? configuredGrace
          : 120;
      const candidates = await this.posts.getQueuedRootsForReconciliation(
        this.after
      );
      for (const post of candidates) {
        if (this.destroyed) break;
        // Stop if another replica acquired an expired lease while an RPC was pending.
        if (!(await ioRedis.eval(RENEW_LOCK, 1, LOCK_KEY, owner, LOCK_MS)))
          break;
        try {
          await raw.workflow.getHandle(`post_${post.id}`).describe();
          // Existing closed workflows are deliberately left for manual review too.
          // Only an explicit not-found result permits recovery.
        } catch (error) {
          if (!(error instanceof WorkflowNotFoundError)) {
            this.logger.warn(
              `Post ${post.id}: Temporal describe failed; skipped`
            );
            continue;
          }
          try {
            // Recurring posts can have a live child with a suffixed workflowId.
            const executions = raw.workflow.list({
              query: `postId="${post.id}" AND ExecutionStatus="Running"`,
            });
            let hasRunningWorkflow = false;
            for await (const execution of executions) {
              hasRunningWorkflow = true;
              break;
            }
            if (hasRunningWorkflow) continue;
            if (
              this.destroyed ||
              !(await ioRedis.eval(RENEW_LOCK, 1, LOCK_KEY, owner, LOCK_MS))
            )
              break;
            if (
              Date.now() - post.publishDate.getTime() >
              graceMinutes * 60_000
            ) {
              const result = await this.posts.markMissedQueuedPost(
                post.id,
                post.publishDate,
                `This post missed its publish window by more than ${graceMinutes} minutes because its Temporal workflow is missing (possibly after a server restart or migration). Please review and reschedule it manually.`
              );
              errored += result.count;
            } else {
              await raw.workflow.start('postWorkflowV112', {
                ...postWorkflowOptions(
                  post.integration.providerIdentifier
                    .split('-')[0]
                    .toLowerCase(),
                  post.id,
                  post.organizationId
                ),
                // Never terminate a workflow created concurrently by normal scheduling.
                workflowIdConflictPolicy: 'FAIL',
              });
              recovered++;
            }
          } catch (error) {
            this.logger.warn(
              `Post ${post.id}: recovery failed; left unchanged for retry`
            );
          }
        }
      }
      const last = candidates[candidates.length - 1];
      this.after =
        candidates.length === 200
          ? { id: last.id, publishDate: last.publishDate }
          : undefined;
      if (startup || recovered || errored) {
        this.logger.log(
          `Post reconciliation${startup ? ' startup' : ''} completed: checked=${
            candidates.length
          }, recovered=${recovered}, errored=${errored}`
        );
      }
    } catch (error) {
      this.logger.warn(
        'Post reconciliation unavailable; will retry on the next tick'
      );
    } finally {
      if (locked) {
        try {
          await ioRedis.eval(RELEASE_LOCK, 1, LOCK_KEY, owner);
        } catch {
          this.logger.warn(
            'Post reconciliation lock release failed; lease will expire'
          );
        }
      }
      this.running = false;
    }
  }
}
