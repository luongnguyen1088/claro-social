'use client';

import dynamic from 'next/dynamic';
import type { ComponentProps, ReactNode } from 'react';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { copilotEnabled } from './copilot.enabled';

const CopilotKit = dynamic(() =>
  import('@copilotkit/react-core').then((module) => module.CopilotKit)
);
const CopilotPopup = dynamic(
  () => import('@copilotkit/react-ui').then((module) => module.CopilotPopup),
  { ssr: false }
);
const CopilotTextarea = dynamic(
  () =>
    import('@copilotkit/react-textarea').then(
      (module) => module.CopilotTextarea
    ),
  { ssr: false }
);

export function OptionalCopilot({ children }: { children: ReactNode }) {
  const { backendUrl } = useVariables();
  if (!copilotEnabled) return <>{children}</>;

  return (
    <CopilotKit
      credentials="include"
      runtimeUrl={backendUrl + '/copilot/chat'}
      useSingleEndpoint={true}
      showDevConsole={false}
    >
      {children}
    </CopilotKit>
  );
}

export function OptionalCopilotPopup(
  props: ComponentProps<typeof CopilotPopup>
) {
  return copilotEnabled ? <CopilotPopup {...props} /> : null;
}

export function OptionalCopilotTextarea(
  props: ComponentProps<typeof CopilotTextarea>
) {
  if (copilotEnabled) return <CopilotTextarea {...props} />;

  const { className, value, onChange, placeholder } = props;
  return (
    <textarea
      className={`block w-full ${className || ''}`}
      value={value ?? ''}
      onChange={onChange}
      placeholder={placeholder}
    />
  );
}
