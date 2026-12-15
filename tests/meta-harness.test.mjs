import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentHarness, BACKGROUND_CONTEXT, defineExtension, defineHostTool, memoryStorage } from '@side-labs/meta-harness';
import { createLoopFixture, createTestModels, fauxToolCall, loopPlan } from '@side-labs/meta-harness/testing';

test('an independent host can run a seeded tool loop and replay the original receipt', { timeout: 15_000 }, async () => {
  const topics = ['receipts', 'shipments', 'stock'];
  const command = 'fixture:loop 50';
  const plan = loopPlan(50, topics);
  const calls = [];
  const loop = createLoopFixture({ topics, read: topic => fauxToolCall('lookup', { topic }) });
  const fixture = createTestModels(Array.from({ length: plan.rounds.length + 1 }, () =>
    context => loop(command, context.messages)));
  const lookup = defineHostTool({
    name: 'lookup',
    description: 'Synthetic lookup',
    parameters: { type: 'object', properties: { topic: { type: 'string' } }, required: ['topic'] },
    executionMode: 'parallel',
    replay: 'safe',
    /** Return only a synthetic result. @param args - Validated fixture input. */
    async execute(args) {
      calls.push(args.topic);
      return { output: [{ type: 'text', text: 'found' }] };
    }
  }, () => ({ allow: true }));
  const instance = await AgentHarness.open(memoryStorage, {
    ...fixture,
    extensions: [defineExtension({ name: 'warehouse', tools: [lookup] })]
  });
  try {
    const chat = await instance.root();
    const ticket = await chat.enqueue(command, 'initial');
    assert.equal((await ticket.wait(BACKGROUND_CONTEXT)).status, 'done');
    const watch = await chat.watch();
    try {
      assert.match(JSON.stringify(watch.value.entries.at(-1)), /errors=0/);
      assert.deepEqual([...calls].sort(), plan.rounds.flat().sort());
      assert.equal((await chat.enqueue(command, 'initial')).id, ticket.id);
      assert.equal(fixture.faux.state.callCount, plan.rounds.length + 1);
    } finally {
      await watch.stop();
    }
  } finally {
    await instance.close();
  }
});
