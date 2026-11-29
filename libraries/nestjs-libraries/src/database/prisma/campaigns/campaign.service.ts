import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { isIP } from 'node:net';
import { CampaignRepository } from './campaign.repository';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { isBlockedIp } from '@gitroom/nestjs-libraries/dtos/webhooks/webhook.url.validator';
import type { CreatePostDto } from '@gitroom/nestjs-libraries/dtos/posts/create.post.dto';
import type { AllProvidersSettings } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/all.providers.settings';

const CAMPAIGN_FIELDS = [
  'name', 'notePrompt', 'postingTime', 'postingTimes', 'scheduleDays',
  'channels', 'publishMode', 'isActive', 'recycleMedia', 'brandVoice',
  'language', 'hashtags', 'ctaStyle', 'contentLength', 'forbiddenWords',
  'platformRules', 'copywritingFramework',
  'mediaSource', 'aiImagePrompt', 'sourceCampaignId',
];
const DEFAULT_TIMES = ['11:45', '19:45'];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const IMAGE_EXTENSION = /^https?:\/\/[^/?#]+\/[^?#]*\.(png|jpe?g|webp|gif)(?:[?#]|$)/i;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const STUDIO_MODES = [
  'poll_or_quote', 'poll_or_quote', 'sku_lifestyle', 'poll_or_quote',
  'concept_mockup', 'poll_or_quote', 'sku_lifestyle',
] as const;
const STUDIO_DIRECTIONS = {
  sku_lifestyle: 'Style the reference cotton oversized T-shirt in a lifestyle scene.',
  concept_mockup: 'Design a cotton oversized T-shirt concept mockup.',
  poll_or_quote: 'Design a social poll or quote graphic about the campaign theme with minimal, legible text.',
};

type ImageBuffer = { buffer: Buffer; mime: string; dataUrl: string };
type StudioBrief = {
  conceptTitle: string;
  visualType: string;
  imagePrompt: string;
  captionHint: string;
};

function vietnamWeekday(date = new Date()) {
  return new Date(date.getTime() + 7 * 3600 * 1000).getUTCDay();
}

function isHttpImage(media: { url?: unknown; type?: string }) {
  return typeof media.url === 'string' && /^https?:\/\//i.test(media.url) &&
    (media.type === 'image' || IMAGE_EXTENSION.test(media.url));
}

type ChatUserContent = string | Array<
  { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
>;

@Injectable()
export class CampaignService {
  private readonly logger = new Logger(CampaignService.name);

  constructor(
    private _campaignRepo: CampaignRepository,
    private _postsService: PostsService,
    private _integrationService: IntegrationService
  ) {}

  getCampaigns(orgId: string) {
    return this._campaignRepo.getCampaigns(orgId);
  }

  getCampaign(orgId: string, id: string) {
    return this._campaignRepo.getCampaign(orgId, id);
  }

  async createCampaign(orgId: string, body: Record<string, unknown>) {
    const data = this.sanitizeCampaign(body);
    const times = this.getPostingTimes(data);
    const days = this.getScheduleDays(data.scheduleDays);
    return this._campaignRepo.createCampaign(orgId, {
      ...data,
      postingTime: times[0] ?? null,
      postingTimes: JSON.stringify(times),
      scheduleDays: JSON.stringify(days),
      nextRunAt: this.calculateNextRun(times, days),
      isActive: data.isActive ?? true,
    });
  }

  async updateCampaign(orgId: string, id: string, body: Record<string, unknown>) {
    const data = this.sanitizeCampaign(body);
    const timesChanged = 'postingTimes' in data || 'postingTime' in data;
    const daysChanged = 'scheduleDays' in data;

    if (timesChanged || daysChanged || data.isActive === true) {
      const campaign = await this.requireCampaign(orgId, id);
      const times = this.getPostingTimes(timesChanged ? data : campaign);
      const days = this.getScheduleDays(daysChanged ? data.scheduleDays : campaign.scheduleDays);

      if (timesChanged) {
        data.postingTime = times[0] ?? null;
        data.postingTimes = JSON.stringify(times);
      }
      if (daysChanged) {
        data.scheduleDays = JSON.stringify(days);
      }
      data.nextRunAt = this.calculateNextRun(times, days);
    }

    const campaign = await this._campaignRepo.updateCampaign(orgId, id, data);
    if (!campaign) {
      throw new NotFoundException(`Campaign ${id} not found`);
    }
    return campaign;
  }

  async deleteCampaign(orgId: string, id: string) {
    const campaign = await this._campaignRepo.deleteCampaign(orgId, id);
    if (!campaign) {
      throw new NotFoundException(`Campaign ${id} not found`);
    }
    return campaign;
  }

  async changeActive(orgId: string, id: string, isActive: boolean) {
    const nextRunAt = isActive
      ? this.nextRunForCampaign(await this.requireCampaign(orgId, id))
      : undefined;
    const campaign = await this._campaignRepo.changeActive(orgId, id, isActive, nextRunAt);
    if (!campaign) {
      throw new NotFoundException(`Campaign ${id} not found`);
    }
    return campaign;
  }

  async addMedia(orgId: string, campaignId: string, media: { name?: string; url: string; thumbnail?: string; type?: string }) {
    await this.requireCampaign(orgId, campaignId);
    return this._campaignRepo.addMedia(campaignId, media);
  }

  async deleteMedia(orgId: string, campaignId: string, mediaId: string) {
    await this.requireCampaign(orgId, campaignId);
    return this._campaignRepo.deleteMedia(campaignId, mediaId);
  }

  private async requireCampaign(orgId: string, id: string) {
    const campaign = await this._campaignRepo.getCampaign(orgId, id);
    if (!campaign) {
      throw new NotFoundException(`Campaign ${id} not found`);
    }
    return campaign;
  }

  private sanitizeCampaign(body: Record<string, unknown>): Record<string, unknown> {
    const data = Object.fromEntries(
      CAMPAIGN_FIELDS.filter((field) =>
        Object.prototype.hasOwnProperty.call(body, field) && body[field] !== undefined
      )
        .map((field) => [field, body[field]])
    );
    for (const field of ['channels', 'platformRules']) {
      const value = data[field];
      if (Array.isArray(value)) {
        data[field] = JSON.stringify(value);
      } else if (value !== null && typeof value !== 'string') {
        delete data[field];
      }
    }
    return data;
  }

  private getPostingTimes(schedule: { postingTime?: unknown; postingTimes?: unknown } | Record<string, unknown>) {
    const { postingTimes, postingTime } = schedule;
    const times = this.parseArray(postingTimes)
      ?? (typeof postingTimes === 'string' ? postingTimes.split(',') : null)
      ?? (typeof postingTime === 'string' && postingTime ? [postingTime] : DEFAULT_TIMES);
    return times.filter((time): time is string => typeof time === 'string').map((time) => time.trim());
  }

  private getScheduleDays(value: unknown) {
    return (this.parseArray(value) ?? EVERY_DAY).filter(
      (day): day is number => typeof day === 'number' && Number.isInteger(day) && day >= 0 && day <= 6
    );
  }

  private nextRunForCampaign(campaign: { postingTime?: unknown; postingTimes?: unknown; scheduleDays?: unknown }) {
    return this.calculateNextRun(this.getPostingTimes(campaign), this.getScheduleDays(campaign.scheduleDays));
  }

  calculateNextRun(timesArr: string[], daysArr: number[] = EVERY_DAY, fromDate = new Date()): Date {
    const slots = [...new Set(timesArr.filter((time) =>
      typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
    ))].sort();
    for (let dayOffset = 0; dayOffset < 8; dayOffset++) {
      const candidateDate = new Date(fromDate.getTime() + dayOffset * 24 * 3600 * 1000);
      const vnCandidate = new Date(candidateDate.getTime() + 7 * 3600 * 1000);
      const dayOfWeek = vnCandidate.getUTCDay();

      if (!daysArr.includes(dayOfWeek)) continue;

      for (const timeStr of slots) {
        const [h, m] = timeStr.split(':').map(Number);
        const slotVn = new Date(
          Date.UTC(
            vnCandidate.getUTCFullYear(),
            vnCandidate.getUTCMonth(),
            vnCandidate.getUTCDate(),
            h - 7,
            m,
            0,
            0
          )
        );

        if (slotVn.getTime() > fromDate.getTime() + 60 * 1000) {
          return slotVn;
        }
      }
    }
    return new Date(fromDate.getTime() + 2 * 3600 * 1000);
  }

  async generateCaptionWithAI(
    campaign: any,
    mediaItem: any,
    studio?: { brief: StudioBrief; dataUrl: string }
  ): Promise<{ title: string; content: string }> {
    const fostaUrl = process.env.FOSTA_AI_URL || 'https://codex.fosta.app/v1';
    const fostaKey = process.env.FOSTA_API_KEY || 'sk-fosta-internal';
    const fostaModel = process.env.FOSTA_AI_MODEL || 'gpt-6-sol';
    const fostaVisionModel = process.env.FOSTA_AI_VISION_MODEL || 'gpt-6-luna';
    const openAIModel = process.env.CAMPAIGN_OPENAI_MODEL || 'gpt-4.1-mini';
    const openAIVisionModel = process.env.CAMPAIGN_OPENAI_VISION_MODEL || openAIModel;

    const systemPrompt = `Bạn là Giám đốc Sáng tạo Nội dung Đa kênh (Social Growth Expert).
Nhiệm vụ: Viết bài đăng hấp dẫn theo tiêu chuẩn từng mạng xã hội cho chiến dịch "${campaign.name}".
Yêu cầu:
- Brand Voice: ${campaign.brandVoice || 'Chuyên nghiệp, lôi cuốn, dễ hiểu'}
- Framework: ${campaign.copywritingFramework || 'PAS (Problem - Agitate - Solution)'}
- Độ dài: ${campaign.contentLength || 'Vừa phải'}
- Hashtags: ${campaign.hashtags || '#claro #learning #trending'}
- Tiêu đề YouTube: Ngắn gọn dưới 100 ký tự, có hook kích thích tò mò hoặc nghịch lý toán học/tư duy.
- Không dùng các từ cấm: ${campaign.forbiddenWords || 'none'}
Trả về định dạng JSON:
{
  "title": "Tiêu đề video / bài viết",
  "content": "Nội dung bài viết hoàn chỉnh kèm emoji và hashtags"
}`;

    const mediaPrompt = `Media cần đăng: "${mediaItem?.name || 'Video bài học giá trị'}"
Prompt định hướng của chiến dịch: "${campaign.notePrompt || 'Chia sẻ kiến thức bổ ích'}"`;

    const userPrompt = studio
      ? `${mediaPrompt}\nVisual type: ${studio.brief.visualType}\nCreative angle: ${studio.brief.captionHint}`
      : mediaPrompt;
    const openAIKey = process.env.OPENAI_API_KEY?.trim();
    const fostaEndpoint = `${fostaUrl.replace(/\/+$/, '')}/chat/completions`;
    const requestCaption = async (userContent: ChatUserContent, fostaModel: string, openAIModel: string) => {
      const caption = await this.callChatCompletion(fostaEndpoint, fostaKey, fostaModel, systemPrompt, userContent, this.parseCaption);
      if (caption || !openAIKey || openAIKey === 'sk-proj-') return caption;

      return this.callChatCompletion(
        'https://api.openai.com/v1/chat/completions',
        openAIKey,
        openAIModel,
        systemPrompt,
        userContent,
        this.parseCaption
      );
    };

    let caption = null;
    const dataUrl = studio?.dataUrl ??
      (isHttpImage(mediaItem ?? {}) ? await this.loadImageAsDataUrl(mediaItem.url) : null);
    if (dataUrl) {
      caption = await requestCaption(
        [
          { type: 'text', text: userPrompt },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
        fostaVisionModel,
        openAIVisionModel
      );
    }

    if (!caption) {
      caption = await requestCaption(userPrompt, fostaModel, openAIModel);
    }

    const campaignTitle = this.safeTitle(campaign.name, 100);
    const title = this.safeTitle(caption?.title ?? mediaItem?.name ?? campaign.name, 100, campaignTitle);
    if (!caption) {
      this.logger.warn('AI caption generation failed. Using default campaign copy.');
    }
    return { title, content: caption?.content ?? `${title}\n\n${campaign.hashtags || ''}` };
  }

  private async loadImageAsDataUrl(url: string): Promise<string | null> {
    return (await this.fetchImageBuffer(url))?.dataUrl ?? null;
  }

  private async fetchImageBuffer(url: string, protectDownload = false): Promise<ImageBuffer | null> {
    try {
      if (!/^https?:\/\//i.test(url)) return null;
      const dispatcher = protectDownload ? getSsrfSafeDispatcher() : undefined;
      if (dispatcher) {
        const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
        if (isIP(host) && isBlockedIp(host)) return null;
      }
      const options = {
        signal: AbortSignal.timeout(10_000),
        ...(dispatcher && { dispatcher, redirect: 'error' as const }),
      };
      const response = await fetch(url, options);
      if (!response.ok) return null;

      const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (contentType !== undefined && !contentType.startsWith('image/')) return null;

      const contentLength = response.headers.get('content-length');
      if (contentLength !== null && Number(contentLength) > MAX_IMAGE_BYTES) return null;

      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.byteLength === 0 || buffer.byteLength > MAX_IMAGE_BYTES) return null;

      const extension = IMAGE_EXTENSION.exec(url)?.[1].toLowerCase();
      const mime = contentType ?? `image/${!extension || extension === 'jpg' ? 'jpeg' : extension}`;
      return { buffer, mime, dataUrl: `data:${mime};base64,${buffer.toString('base64')}` };
    } catch {
      return null;
    }
  }

  private parseCaption(value: unknown) {
    const caption = value as { title?: unknown; content?: unknown } | null;
    if (typeof caption?.title !== 'string' || !caption.title.trim() ||
        typeof caption.content !== 'string' || !caption.content.trim()) return null;
    return { title: caption.title, content: caption.content };
  }

  private async callChatCompletion<T>(
    url: string,
    apiKey: string,
    model: string,
    systemPrompt: string,
    userContent: ChatUserContent,
    parse: (value: unknown) => T | null
  ): Promise<T | null> {
    try {
      const response = await fetch(url, {
        method: 'POST',
        signal: AbortSignal.timeout(45_000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent },
          ],
        }),
      });

      if (!response.ok) return null;

      const data = await response.json();
      const message = data?.choices?.[0]?.message?.content;
      if (typeof message !== 'string' || !message.trim()) return null;

      return parse(JSON.parse(message));
    } catch {
      return null;
    }
  }

  private safeTitle(title: string | null | undefined, maxLength: number, fallback = 'Video chia sẻ'): string {
    const normalized = (title ?? '').replace(/\s+/g, ' ').trim();
    const truncated = normalized.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
    return [...truncated].length >= 2 ? truncated : fallback;
  }

  protected uploadGeneratedDataUrl(dataUrl: string): Promise<string> {
    return UploadFactory.createStorage().uploadSimple(dataUrl);
  }

  private async generateStudioMedia(campaign: {
    organizationId: string;
    name: string;
    aiImagePrompt?: string | null;
    sourceCampaignId?: string | null;
  }) {
    const apiKey = process.env.FOSTA_API_KEY?.trim();
    if (!apiKey) throw new Error('FOSTA_API_KEY is required for AI Image Studio');
    const baseUrl = (process.env.FOSTA_AI_URL || 'https://codex.fosta.app/v1').replace(/\/+$/, '');
    const chatUrl = `${baseUrl}/chat/completions`;
    const visionModel = process.env.FOSTA_AI_VISION_MODEL || 'gpt-6-luna';
    const briefModel = process.env.FOSTA_AI_BRIEF_MODEL || visionModel;
    const imageModel = process.env.FOSTA_AI_IMAGE_MODEL || 'gpt-image-2';
    const models = { briefModel, imageModel, visionModel };
    const timeStep = async <T>(step: string, run: () => Promise<T>) => {
      const start = performance.now();
      try {
        return await run();
      } finally {
        this.logger.log({
          message: 'AI Image Studio step finished',
          step,
          ...models,
          elapsedMs: Math.round(performance.now() - start),
        });
      }
    };
    let mode = STUDIO_MODES[vietnamWeekday()];
    let reference: ImageBuffer | null = null;
    let skuName: string | undefined;
    if (mode === 'sku_lifestyle') {
      const { sourceCampaignId } = campaign;
      if (sourceCampaignId && await this._campaignRepo.getCampaign(campaign.organizationId, sourceCampaignId)) {
        const items = await this._campaignRepo.getCampaignMedia(sourceCampaignId);
        const images = items.filter(isHttpImage);
        const start = Math.floor(Math.random() * images.length);
        for (let offset = 0; offset < images.length; offset++) {
          const item = images[(start + offset) % images.length];
          reference = await this.fetchImageBuffer(item.url, true);
          if (reference) {
            skuName = item.name ?? undefined;
            break;
          }
        }
      }
      if (!reference) mode = 'concept_mockup';
    }

    const brief = await timeStep('brief', () => this.callChatCompletion(
      chatUrl,
      apiKey,
      briefModel,
      'You are an art director for a Vietnamese cotton oversize T-shirt & custom DTF printing brand. Return a JSON object with four non-empty strings: conceptTitle, visualType, imagePrompt (detailed English photographic/studio prompt for gpt-image-2; avoid long Vietnamese sentences printed on cloth to prevent typos—use clean illustrations or ultra-short 1-3 word English/A-B labels unless instructed otherwise), captionHint (Vietnamese angle).',
      JSON.stringify({
        campaign: campaign.name,
        direction: campaign.aiImagePrompt,
        mode,
        visualDirection: STUDIO_DIRECTIONS[mode],
        skuName,
      }),
      (value) => {
        const brief = value as StudioBrief | null;
        if (!brief || ![brief.conceptTitle, brief.visualType, brief.imagePrompt, brief.captionHint]
          .every((field) => typeof field === 'string' && field.trim())) return null;
        return brief;
      }
    ));
    if (!brief) throw new Error('AI Image Studio could not generate a creative brief');

    let prompt = `${STUDIO_DIRECTIONS[mode]}\n${brief.imagePrompt}`;
    if (reference) {
      prompt += '\nPreserve the exact shirt print and color from the reference. Change the lifestyle scene.';
    }
    const firstImage = await timeStep('image_attempt_1', () =>
      this.generateStudioImage(baseUrl, apiKey, prompt, reference, imageModel)
    );
    let dataUrl = firstImage;
    const qa = await timeStep('vision_qa_1', () =>
      this.verifyGeneratedImageWithVision(chatUrl, apiKey, mode, firstImage, visionModel)
    );
    if (qa?.pass === false) {
      const retryImage = await timeStep('image_attempt_2', () =>
        this.generateStudioImage(baseUrl, apiKey, `${prompt}\nCorrect these defects: ${qa.reason}`, reference, imageModel)
      ).catch((error: unknown) => {
        this.logger.warn({
          message: 'AI Image Studio second image attempt failed. Using the first image.',
          ...models,
          errorName: error instanceof Error ? error.name : undefined,
        });
        return null;
      });
      if (retryImage) {
        const retryQa = await timeStep('vision_qa_2', () =>
          this.verifyGeneratedImageWithVision(chatUrl, apiKey, mode, retryImage, visionModel)
        );
        if (retryQa?.pass === false) throw new Error(`AI Image Studio Vision QA rejected the retry: ${retryQa.reason}`);
        dataUrl = retryImage;
      }
    }

    const url = await timeStep('upload', () => this.uploadGeneratedDataUrl(dataUrl));
    return { mediaItem: { id: makeId(10), name: brief.conceptTitle, url }, context: { brief, dataUrl } };
  }

  private async generateStudioImage(
    baseUrl: string,
    apiKey: string,
    prompt: string,
    reference: ImageBuffer | null,
    model: string
  ) {
    try {
      return await this.requestStudioImage(baseUrl, apiKey, prompt, reference, model);
    } catch (error) {
      if (model === 'gpt-image-2' || !error || typeof error !== 'object' ||
        !('name' in error) || (error.name !== 'TimeoutError' && error.name !== 'AbortError')) {
        throw error;
      }
      this.logger.warn({
        message: 'AI Image Studio image request timed out or was aborted. Retrying with the default image model.',
        imageModel: model,
        retryImageModel: 'gpt-image-2',
        errorName: error.name,
      });
      return this.requestStudioImage(baseUrl, apiKey, prompt, reference, 'gpt-image-2');
    }
  }

  private async requestStudioImage(
    baseUrl: string,
    apiKey: string,
    prompt: string,
    reference: ImageBuffer | null,
    model: string
  ) {
    const fields = {
      model,
      prompt,
      size: '1024x1024',
    };
    const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` };
    let body: string | FormData;
    if (reference) {
      body = new FormData();
      for (const [name, value] of Object.entries(fields)) body.set(name, value);
      body.set('image', new Blob([new Uint8Array(reference.buffer)], { type: reference.mime }),
        `sku.${reference.mime.split('/')[1]}`);
    } else {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(fields);
    }
    const response = await fetch(`${baseUrl}/images/${reference ? 'edits' : 'generations'}`, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(150_000),
    });
    if (!response.ok) throw new Error(`AI Image Studio image request failed (HTTP ${response.status})`);

    const result = (await response.json())?.data?.[0];
    if (typeof result?.b64_json === 'string' && Buffer.from(result.b64_json, 'base64').length > 0) {
      return `data:image/png;base64,${result.b64_json}`;
    }
    if (typeof result?.url === 'string') {
      const image = await this.fetchImageBuffer(result.url, true);
      if (image) return image.dataUrl;
    }
    throw new Error('AI Image Studio returned no usable image');
  }

  private async verifyGeneratedImageWithVision(
    chatUrl: string,
    apiKey: string,
    mode: typeof STUDIO_MODES[number],
    dataUrl: string,
    visionModel: string
  ) {
    const result = await this.callChatCompletion(
      chatUrl,
      apiKey,
      visionModel,
      'Inspect the generated image for visible defects. Return JSON with a boolean pass and a string reason.',
      [
        {
          type: 'text',
          text: `Expected visual: ${STUDIO_DIRECTIONS[mode]} Reject garbled or misspelled text and deformed fingers or faces. For apparel visuals, reject visibly broken garments or the wrong garment type.`,
        },
        { type: 'image_url', image_url: { url: dataUrl } },
      ],
      (value) => {
        const qa = value as { pass?: unknown; reason?: unknown } | null;
        if (typeof qa?.pass !== 'boolean') return null;
        return {
          pass: qa.pass,
          reason: typeof qa.reason === 'string' && qa.reason.trim() ? qa.reason : 'Fix visible image defects.',
        };
      }
    );
    if (!result) this.logger.warn('AI Image Studio Vision QA returned no usable decision. Continuing with the generated image.');
    return result;
  }

  private buildProviderSettings(providerIdentifier: string, title: string): AllProvidersSettings {
    switch (providerIdentifier) {
      case 'youtube':
        return {
          __type: providerIdentifier,
          title: this.safeTitle(title, 100),
          type: 'public',
          selfDeclaredMadeForKids: 'no',
          tags: [],
        };
      case 'tiktok':
        return {
          __type: providerIdentifier,
          title: this.safeTitle(title, 90),
          privacy_level: 'PUBLIC_TO_EVERYONE',
          duet: true,
          stitch: true,
          comment: true,
          autoAddMusic: 'no',
          video_made_with_ai: false,
          brand_content_toggle: false,
          brand_organic_toggle: false,
          content_posting_method: 'DIRECT_POST',
        };
      default:
        return {
          __type: providerIdentifier,
          title: this.safeTitle(title, 100),
          tags: [],
          subreddit: [],
        } as AllProvidersSettings;
    }
  }

  async runCampaign(campaignId: string, orgId: string) {
    const campaign = await this.requireCampaign(orgId, campaignId);
    const aiStudio = campaign.mediaSource === 'ai_studio';

    let currentMedia: { id: string; name?: string | null; url: string };
    if (!aiStudio) {
      let mediaList = await this._campaignRepo.getCampaignMedia(campaignId);
      if (mediaList.length === 0 && campaign.recycleMedia) {
        await this._campaignRepo.recycleMediaFromOriginal(campaignId);
        mediaList = await this._campaignRepo.getCampaignMedia(campaignId);
      }

      if (mediaList.length === 0) {
        this.logger.warn(`Campaign ${campaign.name} has no media in queue.`);
        return { success: false, reason: 'EMPTY_MEDIA' };
      }
      currentMedia = mediaList[0];
    }

    // Parse target channels (Integration IDs)
    const channelIds = this.parseArray(campaign.channels) ?? [];
    const integrations = await this._integrationService.getIntegrationsList(campaign.organizationId);
    const targetIntegrations = channelIds.length > 0
      ? integrations.filter((i) => channelIds.includes(i.id))
      : integrations;

    if (targetIntegrations.length === 0) {
      this.logger.warn(`Campaign ${campaign.name} has no matching integrations connected.`);
      return { success: false, reason: 'NO_CHANNELS' };
    }

    const studio = aiStudio ? await this.generateStudioMedia(campaign).catch(async (error: unknown) => {
      try {
        await this._campaignRepo.createRun(campaign.id, {
          status: 'failed',
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      } catch {
        this.logger.error(`Could not record failed AI Image Studio run for campaign ${campaign.id}`);
      }
      throw error;
    }) : undefined;
    currentMedia = studio?.mediaItem ?? currentMedia!;
    const generated = studio
      ? await this.generateCaptionWithAI(campaign, currentMedia, studio.context)
      : await this.generateCaptionWithAI(campaign, currentMedia);
    // Schedule or publish through Postiz PostsService
    const postDate = new Date().toISOString();
    const isApproval = campaign.publishMode === 'approval';

    const postPayload: CreatePostDto = {
      date: postDate,
      order: makeId(10),
      shortLink: false,
      type: isApproval ? 'draft' : 'now',
      tags: [],
      posts: targetIntegrations.map((i) => ({
        settings: this.buildProviderSettings(i.providerIdentifier, generated.title),
        group: makeId(10),
        integration: { id: i.id },
        value: [
          {
            id: makeId(10),
            delay: 0,
            content: generated.content,
            image: currentMedia.url
              ? [
                  {
                    id: currentMedia.id,
                    name: currentMedia.name || makeId(10),
                    path: currentMedia.url,
                    organizationId: campaign.organizationId,
                  },
                ]
              : [],
          },
        ],
      })),
    };

    const createdPost = await this._postsService.createPost(campaign.organizationId, postPayload, 'AUTOPOST');

    // Record run log
    await this._campaignRepo.createRun(campaign.id, {
      status: isApproval ? 'awaiting_approval' : 'published',
      content: generated.content,
      mediaUrl: currentMedia.url,
      platforms: JSON.stringify(targetIntegrations.map((i) => i.providerIdentifier)),
      postizPostId: Array.isArray(createdPost)
        ? (createdPost[0]?.postId ?? (createdPost[0] as { id?: string } | undefined)?.id ?? null)
        : ((createdPost as { id?: string } | null)?.id ?? null),
      publishedAt: isApproval ? null : new Date(),
    });

    if (!aiStudio) {
      if (campaign.recycleMedia) {
        await this._campaignRepo.touchMedia(campaign.id, currentMedia.id);
      } else {
        await this._campaignRepo.deleteMedia(campaign.id, currentMedia.id);
      }
    }

    const nextRun = this.nextRunForCampaign(campaign);
    await this._campaignRepo.unlockCampaign(campaign.id, nextRun, 0, true);

    return {
      success: true,
      title: generated.title,
      channelsCount: targetIntegrations.length,
      nextRunAt: nextRun,
    };
  }

  async tickCron() {
    const now = new Date();
    const vnNow = new Date(now.getTime() + 7 * 3600 * 1000);
    const hh = String(vnNow.getUTCHours()).padStart(2, '0');
    const mm = String(vnNow.getUTCMinutes()).padStart(2, '0');
    const currentTime = `${hh}:${mm}`;

    const dueCampaigns = await this._campaignRepo.getDueCampaigns(currentTime, now);
    const results: any[] = [];

    for (const campaign of dueCampaigns) {
      if (!(await this._campaignRepo.tryLockCampaign(campaign.id, now))) {
        continue;
      }
      try {
        const res = await this.runCampaign(campaign.id, campaign.organizationId);
        if (!res.success) {
          await this._campaignRepo.unlockCampaign(
            campaign.id, this.nextRunForCampaign(campaign), campaign.failureCount ?? 0, false
          );
        }
        results.push({ campaign: campaign.name, status: res.success ? 'SUCCESS' : 'SKIPPED', ...res });
      } catch (err: any) {
        this.logger.error(`Error executing campaign ${campaign.name}: ${err.message}`);
        await this._campaignRepo.unlockCampaign(
          campaign.id, this.nextRunForCampaign(campaign), (campaign.failureCount ?? 0) + 1, false
        );
        results.push({ campaign: campaign.name, status: 'ERROR', error: err.message });
      }
    }

    return { time: currentTime, processed: results.length, results };
  }

  private parseArray(val: unknown): unknown[] | null {
    if (Array.isArray(val)) return val;
    if (typeof val !== 'string') return null;
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
}
