import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { Questions, Reply } from './questions';
import { offerHelp, type Help, type Question } from './state';
import { addressProblem } from './terms';

const help: Help = {
  available: true, included: false, on: false, terms: 1, waitsFor: ['Sam'], usedThisMonth: 0,
  setup: { version: 1, service: 'anthropic', pays: 'own', model: 'example', questionsAMonth: 300 },
};
const question: Question = {
  id: 'one', at: '2026-12-01T12:00:00Z', state: 'answered', text: 'Tomorrow?', lookedAt: [], suggestions: [],
};

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('offers help only with a setup and a missing or outdated decision, never after a no', () => {
  expect(offerHelp(help)).toBe(true);
  expect(offerHelp({ ...help, yours: 'old' })).toBe(true);
  expect(offerHelp({ ...help, yours: 'no' })).toBe(false);
  expect(offerHelp({ ...help, yours: 'yes' })).toBe(false);
  expect(offerHelp({ ...help, available: false })).toBe(false);
  const unconfigured = { ...help };
  delete unconfigured.setup;
  expect(offerHelp(unconfigured)).toBeFalsy();
});

it('keeps the entire answer as text, including addresses, tags and Markdown', () => {
  const answer = '<img src="/picture"><a href="/change">tap</a> [tap](/change) https://example.test';
  const { container } = render(<Reply question={{ ...question, answer }} />);
  expect(container).toHaveTextContent(answer);
  expect(container.querySelector('a, img')).toBeNull();
});

it('a custom service cannot stand in for one with a child data restriction', () => {
  expect(addressProblem('https://api.openai.com/v1')).toBeTruthy();
  expect(addressProblem('https://API.OpenAI.com.:443/')).toBeTruthy();
  expect(addressProblem('https://generativelanguage.googleapis.com/v1')).toBeTruthy();
  expect(addressProblem('https://us-central1-aiplatform.googleapis.com/v1')).toBeTruthy();
  expect(addressProblem('https://api.example.test/v1')).toBeUndefined();
});

it('sends a question once even when the form submits twice before the next paint', async () => {
  const sent: Request[] = [];
  vi.stubGlobal('fetch', (request: Request) => {
    if (request.method === 'GET') return Promise.resolve(Response.json({ questions: [] }));
    sent.push(request);
    return Promise.resolve(Response.json({ ...question, answer: 'OK' }));
  });
  const cache = new QueryClient();
  try {
    render(<QueryClientProvider client={cache}><Questions /></QueryClientProvider>);
    const field = screen.getByRole<HTMLInputElement>('textbox');
    if (field.form) field.form.scrollIntoView = vi.fn();
    fireEvent.change(field, { target: { value: question.text } });
    await waitFor(() => { expect(field.form?.querySelector('button')).toBeEnabled(); });
    act(() => {
      field.form?.requestSubmit();
      field.form?.requestSubmit();
    });
    await screen.findByText('OK');
    expect(sent[0]?.headers.get('Idempotency-Key')).toBeTruthy();
    expect(sent).toHaveLength(1);
  } finally {
    cache.clear();
  }
});
