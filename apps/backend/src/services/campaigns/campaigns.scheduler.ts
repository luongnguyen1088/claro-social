import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CampaignService } from '@gitroom/nestjs-libraries/database/prisma/campaigns/campaign.service';

/**
 * Periodically executes due auto-post campaigns inside the backend process.
 */
@Injectable()
export class CampaignsSchedulerService {
  private readonly logger = new Logger(CampaignsSchedulerService.name);
  private isTickRunning = false;

  constructor(private readonly _campaignService: CampaignService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async handleCronTick(): Promise<void> {
    if (process.env.MCP_ONLY || process.env.RUN_CRON === 'false') {
      return;
    }
    if (this.isTickRunning) {
      return;
    }

    this.isTickRunning = true;
    try {
      const summary = await this._campaignService.tickCron();
      if (summary.processed > 0) {
        this.logger.log(
          `Processed ${summary.processed} due campaign(s) at ${summary.time}`
        );
      }
    } catch (err: any) {
      this.logger.error(`Campaign cron tick failed: ${err?.message || err}`);
    } finally {
      this.isTickRunning = false;
    }
  }
}
