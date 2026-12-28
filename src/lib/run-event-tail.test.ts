import { expect, test } from 'bun:test';
import { createRunEventTail, type RunEvent } from './run-events';

const started = (second: string): RunEvent => ({
  id: 'step:1:started',
  type: 'step.started',
  timestamp: `2026-11-28T10:00:${second}.000Z`,
});
const output = (second: string): RunEvent => ({
  id: `out:1:1:${second}`,
  type: 'step.output',
  timestamp: `2026-11-28T10:00:${second}.000Z`,
});

test('the live tail of a run prints a step that runs again, and after the end what was stored late', async () => {
  let stored: RunEvent[] = [];
  const printed: string[] = [];
  const client = {
    get: async (_path: string, query?: Record<string, string>) => ({
      data: stored.filter((e) => e.timestamp > (query?.cursor ?? '')),
      nextCursor: null,
    }),
  };
  const tail = createRunEventTail(client as never, 'exec_1', {
    jsonl: true,
    write: (text) => printed.push(JSON.parse(text).event.timestamp.slice(17, 19)),
  });
  stored = [started('02')];
  await tail.poll();
  stored = [started('50')];
  await tail.poll();
  await tail.poll();
  expect(printed).toEqual(['02', '50']);
  stored = [output('03'), started('50')];
  await tail.poll(true);
  expect(printed).toEqual(['02', '50', '03']);
});

test('the live tail prints output of a failed try once when the run is tried again', async () => {
  let stored: RunEvent[] = [{ ...output('03'), id: 'out:step_1:1:0' }];
  const printed: string[] = [];
  const client = { get: async () => ({ data: stored, nextCursor: null }) };
  const tail = createRunEventTail(client as never, 'exec_1', {
    jsonl: true,
    write: (text) => printed.push(JSON.parse(text).event.timestamp.slice(17, 19)),
  });
  await tail.poll();
  stored = [
    { ...output('03'), id: 'out:step_1~0:1:0' },
    { ...output('40'), id: 'out:step_1:1:0' },
  ];
  await tail.poll();
  await tail.poll(true);
  expect(printed).toEqual(['03', '40']);
});
