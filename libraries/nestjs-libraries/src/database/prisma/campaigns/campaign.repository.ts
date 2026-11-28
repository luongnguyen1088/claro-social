import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { Injectable } from '@nestjs/common';

@Injectable()
export class CampaignRepository {
  constructor(private _prisma: PrismaRepository<'autoPostCampaign'>) {}

  async getCampaigns(orgId: string) {
    return (this._prisma.model as any).autoPostCampaign.findMany({
      where: {
        organizationId: orgId,
      },
      include: {
        _count: {
          select: { media: true },
        },
        runs: {
          take: 10,
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
  }

  async getCampaign(orgId: string, id: string) {
    return (this._prisma.model as any).autoPostCampaign.findFirst({
      where: {
        id,
        organizationId: orgId,
      },
      include: {
        media: {
          orderBy: { createdAt: 'desc' },
        },
        runs: {
          take: 30,
          orderBy: { createdAt: 'desc' },
        },
      },
    });
  }

  async createCampaign(orgId: string, data: any) {
    return (this._prisma.model as any).autoPostCampaign.create({
      data: {
        ...data,
        organizationId: orgId,
      },
    });
  }

  async updateCampaign(orgId: string, id: string, data: any) {
    const where = { id, organizationId: orgId };
    if (!(await this._prisma.model.autoPostCampaign.findFirst({ where }))) {
      return null;
    }
    return (this._prisma.model as any).autoPostCampaign.update({
      where,
      data,
    });
  }

  async deleteCampaign(orgId: string, id: string) {
    const where = { id, organizationId: orgId };
    if (!(await this._prisma.model.autoPostCampaign.findFirst({ where }))) {
      return null;
    }
    return (this._prisma.model as any).autoPostCampaign.delete({
      where,
    });
  }

  async changeActive(orgId: string, id: string, isActive: boolean, nextRunAt?: Date) {
    return this.updateCampaign(orgId, id, { isActive, nextRunAt });
  }

  async getCampaignMedia(campaignId: string) {
    return (this._prisma.model as any).autoPostCampaignMedia.findMany({
      where: {
        campaignId,
      },
      orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async addMedia(campaignId: string, { name, url, thumbnail, type }: { name?: string; url: string; thumbnail?: string; type?: string }) {
    return (this._prisma.model as any).autoPostCampaignMedia.create({
      data: {
        name,
        url,
        thumbnail,
        type,
        campaignId,
        originalCampaignId: campaignId,
      },
    });
  }

  async touchMedia(campaignId: string, mediaId: string) {
    return (this._prisma.model as any).autoPostCampaignMedia.updateMany({
      where: { id: mediaId, campaignId },
      data: { updatedAt: new Date() },
    });
  }

  async deleteMedia(campaignId: string, mediaId: string) {
    return (this._prisma.model as any).autoPostCampaignMedia.deleteMany({
      where: {
        id: mediaId,
        campaignId,
      },
    });
  }

  async recycleMediaFromOriginal(campaignId: string) {
    const originalMedia = await (this._prisma.model as any).autoPostCampaignMedia.findMany({
      where: {
        originalCampaignId: campaignId,
      },
    });

    if (originalMedia.length === 0) return 0;

    // Move them back into this campaign
    await (this._prisma.model as any).autoPostCampaignMedia.updateMany({
      where: {
        originalCampaignId: campaignId,
      },
      data: {
        campaignId,
      },
    });

    return originalMedia.length;
  }

  async getDueCampaigns(currentTime: string, now: Date) {
    const tenMinutesAgo = new Date(now.getTime() - 10 * 60 * 1000);
    return (this._prisma.model as any).autoPostCampaign.findMany({
      where: {
        isActive: true,
        OR: [
          { lockedAt: null },
          { lockedAt: { lt: tenMinutesAgo } },
        ],
        AND: [
          {
            OR: [
              { nextRunAt: { lte: now } },
              {
                nextRunAt: null,
                postingTime: currentTime,
              },
            ],
          },
        ],
      },
      include: {
        media: {
          take: 1,
          orderBy: { createdAt: 'asc' },
        },
      },
    });
  }

  async tryLockCampaign(id: string, now = new Date()): Promise<boolean> {
    const tenMinutesAgo = new Date(now.getTime() - 10 * 60 * 1000);
    const result = await this._prisma.model.autoPostCampaign.updateMany({
      where: {
        id,
        OR: [{ lockedAt: null }, { lockedAt: { lt: tenMinutesAgo } }],
      },
      data: { lockedAt: now },
    });
    return result.count > 0;
  }

  async unlockCampaign(
    id: string,
    nextRunAt?: Date | null,
    failureCount = 0,
    updateLastPostedAt = true
  ) {
    return (this._prisma.model as any).autoPostCampaign.update({
      where: { id },
      data: {
        lockedAt: null,
        nextRunAt,
        lastPostedAt: updateLastPostedAt ? new Date() : undefined,
        failureCount,
      },
    });
  }

  async createRun(campaignId: string, data: any) {
    return (this._prisma.model as any).autoPostCampaignRun.create({
      data: {
        ...data,
        campaignId,
      },
    });
  }
}
