import { APP_NAME } from '../../app-name';
import type { Setup } from './state';

/**
 * The number of the words that parents say yes to: `recipient` below, and the page in start.tsx. Whoever changes what they
 * promise raises it here and in cloud/crates/worker/src/household/help.rs. A test there fails when the two differ.
 */
export const TERMS = 1;

export function recipient({ service, host }: { service: Setup['service']; host?: string }): { text: string; link?: string } {
  switch (service) {
    case 'anthropic':
      return {
        text: 'Anthropic, the company that makes Claude. It keeps your question and what was sent with it for about 30 days, then deletes them. What its checks for misuse flag can stay for up to 2 years. It may not train its models on any of it.',
        link: 'https://support.claude.com/en/articles/15425996-data-retention-practices-for-covered-models',
      };
    case 'openai':
      return {
        text: 'OpenAI, the company that makes ChatGPT. The parent who set this up said that OpenAI approved zero data retention for this account, so it shouldn’t keep your question or what was sent with it. It doesn’t train its models on any of it, unless the owner of the account allowed that there.',
        link: 'https://developers.openai.com/api/docs/guides/your-data',
      };
    case 'compatible':
      return { text: `Whoever runs ${host ?? 'the service your family chose'}. ${APP_NAME} doesn’t know how long they keep it or whether they train on it. Read their terms before you say yes.` };
  }
}

export const googleWarning = 'Not for Google’s Gemini: its terms don’t allow apps that children use.';
export const retentionWarning = 'Confirm that OpenAI approved zero data retention for this account, or choose Claude.';

export function addressProblem(address: string) {
  const url = URL.parse(address);
  if (!url || url.protocol !== 'https:' || url.username || url.password) return 'Enter an https address without a username or password.';
  const host = url.hostname.replace(/\.+$/, '');
  // As the server does (NOT_COMPATIBLE in ai.rs): the name itself and everything below it.
  const under = (name: string) => host === name || host.endsWith(`.${name}`);
  if (under('openai.com') || under('openai.azure.com')) return 'For OpenAI, choose OpenAI above.';
  if (under('googleapis.com') || under('gemini.google.com')) return googleWarning;
  return undefined;
}
