import type { Request, Response } from 'express';
import type { Organization } from '@prisma/client';
import { CopilotController } from './copilot.controller';

jest.mock('@copilotkit/runtime', () => ({}));
jest.mock('@ag-ui/mastra', () => ({}));
jest.mock('@mastra/core/di', () => ({}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service',
  () => ({})
);
jest.mock('@gitroom/nestjs-libraries/chat/mastra.service', () => ({}));

describe('CopilotController with no OpenAI key', () => {
  const key = process.env.OPENAI_API_KEY;
  const mastra = jest.fn();
  const controller = new CopilotController(undefined, {
    mastra,
  } as unknown as ConstructorParameters<typeof CopilotController>[1]);

  afterEach(() => {
    if (key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = key;
    mastra.mockClear();
  });

  it.each([undefined, '', '  '])(
    'ends both responses with 503 JSON when the key is %p',
    async (value) => {
      if (value === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = value;

      const req = {} as Request;
      const json = jest.fn();
      const status = jest.fn().mockReturnValue({ json });
      const res = { status } as unknown as Response;

      controller.chatAgent(req, res);
      await controller.agent(req, res, {} as Organization);

      expect(status.mock.calls).toEqual([[503], [503]]);
      expect(json.mock.calls).toEqual([
        [{ error: 'Copilot disabled: OPENAI_API_KEY is not configured' }],
        [{ error: 'Copilot disabled: OPENAI_API_KEY is not configured' }],
      ]);
      expect(mastra).not.toHaveBeenCalled();
    }
  );
});
