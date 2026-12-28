import { z } from 'zod';
import { definePlugin } from './plugins.js';
const key = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
const snapshot = z.object({ value: z.int(), version: z.int().nonnegative() });
const event = z.object({ id: z.int().positive(), text: z.string().min(1).max(100) });
const scope = (ctx) => `${ctx.environment}:${ctx.artifactId}`;

// A single synchronous transition (or one DO storage transaction) prevents
// two increments from losing one another. Deliberately no generic JS reducer.
function apply(data, operation, args) {
  if (operation === 'recent') return { events: data.events };
  if (operation === 'publish') {
    const item = { id: ++data.sequence, text: args.text };
    data.events = [...data.events, item].slice(-16);
    return item;
  }
  const id = 'counter:' + args.key;
  const current = data.counters[id] ?? { value: 0, version: 0 };
  if (operation === 'get') return current;
  if (operation !== 'increment' || (!data.counters[id] && Object.keys(data.counters).length >= 32))
    throw Error('Counter limit.');
  return (data.counters[id] = snapshot.parse({
    value: current.value + args.delta,
    version: current.version + 1,
  }));
}
const initial = () => ({ counters: {}, sequence: 0, events: [] });
function memory() {
  const scopes = new Map();
  return (operation, args, ctx) => {
    const id = scope(ctx);
    if (!scopes.has(id)) scopes.set(id, initial());
    return apply(scopes.get(id), operation, args);
  };
}
function durable(binding) {
  return async (operation, args, ctx) => {
    const stub = binding.get(binding.idFromName(scope(ctx)));
    const response = await stub.fetch('https://internal.invalid/command', {
      method: 'POST',
      body: JSON.stringify({ operation, args }),
    });
    if (!response.ok) throw Error('Coordination failed.');
    return response.json();
  };
}
const operations = {
  get: z.strictObject({ key }),
  increment: z.strictObject({ key, delta: z.int().min(-100).max(100) }),
  recent: z.strictObject({}),
  publish: z.strictObject({ text: event.shape.text }),
};
export class ArtifactCoordinator {
  constructor(state) {
    this.storage = state.storage;
  }
  async fetch(request) {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const { operation, args } = await request.json();
    if (!Object.hasOwn(operations, operation) || !operations[operation].safeParse(args).success)
      return new Response(null, { status: 400 });
    const result = await this.storage.transaction(async (tx) => {
      const state = (await tx.get('state')) ?? initial();
      const output = apply(state, operation, args);
      if (operation === 'increment' || operation === 'publish') await tx.put('state', state);
      return output;
    });
    return Response.json(result);
  }
}
function counters(invoke, where) {
  return definePlugin({
    name: 'state',
    description: `Atomic counters shared per artifact and environment. ${where} useCounter(key) returns [value, add, {loading,error}] and refreshes every 1.4 seconds. add(delta) is an atomic increment, not an exactly-once transaction across retries.`,
    methods: {
      get: { input: operations.get, output: snapshot, handler: (args, ctx) => invoke('get', args, ctx) },
      increment: {
        input: operations.increment,
        output: snapshot,
        handler: (args, ctx) => invoke('increment', args, ctx),
      },
    },
  });
}
function stream(invoke, where) {
  return definePlugin({
    name: 'events',
    description: `A shared recent-event feed. ${where} subscribe(handler, onError?) polls every 1.6 seconds, replays up to 16 recent events and returns an unsubscribe function. Not durable delivery.`,
    methods: {
      recent: {
        input: operations.recent,
        output: z.object({ events: z.array(event).max(16) }),
        handler: (args, ctx) => invoke('recent', args, ctx),
      },
      publish: {
        input: operations.publish,
        output: event,
        handler: (args, ctx) => invoke('publish', args, ctx),
      },
    },
  });
}
export const CoordinatedState = () => counters(memory(), 'In-process only; resets on restart.');
export const Events = () => stream(memory(), 'In-process only; resets on restart.');
export const DurableState = ({ binding }) => counters(durable(binding), 'Backed by a Durable Object.');
export const DurableEvents = ({ binding }) => stream(durable(binding), 'Backed by a Durable Object.');
