import { expect, test } from 'bun:test';
import { createRunEventTail } from './run-events';

test('the live progress says how often a retried step was tried', async () => {
  const ended = (step: string, attempt: number) => ({
    id: step,
    type: 'step.success',
    timestamp: '2026-11-28T10:00:03Z',
    metadata: { step, durationMs: 40, attempt },
  });
  let text = '';
  const get = async () => ({ data: [ended('read', 3), ended('score', 1)] });
  await createRunEventTail({ get } as never, 'exec_1', { write: (part) => (text += part) }).poll();
  expect(text).toMatch(/read .*40ms {2}tried 3 times/);
  expect(text.match(/tried/g)).toHaveLength(1);
});
