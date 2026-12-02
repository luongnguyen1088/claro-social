import { Metadata } from 'next';
import { Agent } from '@gitroom/frontend/components/agents/agent';
import { copilotEnabled } from '@gitroom/frontend/components/copilot/copilot.enabled';
import { redirect } from 'next/navigation';
export const metadata: Metadata = {
  title: 'Social - Agent',
  description: 'agents',
};
export default async function Layout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (!copilotEnabled) redirect('/launches');
  return <Agent>{children}</Agent>;
}
