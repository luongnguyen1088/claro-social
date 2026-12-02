'use client';

import { useCopilotAction, useCopilotReadable } from '@copilotkit/react-core';
import type { Integrations } from '@gitroom/frontend/components/launches/calendar.context';

export function CopilotEditorActions({
  content,
  setValue,
}: {
  content: string[];
  setValue: (content: string[]) => void;
}): null {
  useCopilotReadable({
    description: 'Current content of posts',
    value: content,
  });
  useCopilotAction(
    {
      name: 'setPosts',
      description: 'a thread of posts',
      parameters: [
        {
          name: 'content',
          type: 'string[]',
          description: 'a thread of posts',
        },
      ],
      handler: async ({ content }) => {
        setValue(content);
      },
    },
    [setValue]
  );
  return null;
}

export function CopilotPlatformActions({
  integrations,
  isMain,
  handler,
}: {
  integrations: Integrations[];
  isMain: boolean;
  handler: (args: { integrationsId: string[] }) => Promise<void>;
}): null {
  useCopilotReadable({
    description: isMain
      ? 'All available platforms channels'
      : 'Possible platforms channels to edit',
    value: JSON.stringify(integrations),
  });
  useCopilotAction(
    {
      name: isMain ? 'addOrRemovePlatform' : 'setSelectedIntegration',
      description: isMain
        ? 'Add or remove channels to schedule your post to, pass all the ids as array'
        : 'Set selected integrations',
      parameters: [
        {
          name: 'integrationsId',
          type: 'string[]',
          description: 'List of integrations id to set as selected',
          required: true,
        },
      ],
      handler,
    },
    [handler, isMain]
  );
  return null;
}
