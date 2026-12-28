import { z } from 'zod';
import { definePlugin } from './plugins.js';
const key = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
const query = z.strictObject({ key });
const text = z.string().max(2048);
const record = z.strictObject({ key, title: z.string().max(100), done: z.boolean() });
const scope = (ctx) => `${ctx.environment}:${ctx.artifactId}`;

// These intentionally narrow adapters expose no SQL, arbitrary paths, raw model
// handles, provider URLs, credentials or general-purpose fetch to a builder.
export function TextFiles({ get, put }) {
  return definePlugin({
    name: 'files',
    description:
      'Read and replace named UTF-8 text snippets (up to 2,048 characters), not arbitrary files or paths. Host scopes storage to this artifact.',
    methods: {
      get: { input: query, output: text.nullable(), handler: ({ key }, ctx) => get(scope(ctx), key, ctx) },
      put: {
        input: z.strictObject({ key, text }),
        output: z.boolean(),
        handler: async ({ key, text }, ctx) => {
          await put(scope(ctx), key, text, ctx);
          return true;
        },
      },
    },
  });
}
export function R2Files({ binding }) {
  return TextFiles({
    async get(prefix, key) {
      const obj = await binding.get(`${prefix}/${key}.txt`);
      if (!obj) return null;
      if (obj.size > 8192) throw Error('Too large.');
      return obj.text();
    },
    put: (prefix, key, text) => binding.put(`${prefix}/${key}.txt`, text),
  });
}
export function Records({ list, upsert }) {
  return definePlugin({
    name: 'db',
    description:
      'Structured tasks scoped to the app. List the first 30 by key or replace one by key. No raw SQL.',
    methods: {
      list: {
        input: z.strictObject({}),
        output: z.array(record).max(30),
        handler: (_, ctx) => list(scope(ctx), ctx),
      },
      upsert: {
        input: record,
        output: record,
        handler: async (row, ctx) => {
          await upsert(scope(ctx), row, ctx);
          return row;
        },
      },
    },
  });
}
export const D1_SCHEMA =
  'CREATE TABLE IF NOT EXISTS artifact_tasks (scope TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, done INTEGER NOT NULL, PRIMARY KEY(scope,id))';
export function D1Records({ binding }) {
  return Records({
    async list(prefix) {
      const { results } = await binding
        .prepare('SELECT id,title,done FROM artifact_tasks WHERE scope=? ORDER BY id LIMIT 30')
        .bind(prefix)
        .all();
      return results.map(({ id, title, done }) => ({ key: id, title, done: !!done }));
    },
    upsert: (prefix, row) =>
      binding
        .prepare(
          'INSERT INTO artifact_tasks (scope,id,title,done) VALUES (?,?,?,?) ON CONFLICT(scope,id) DO UPDATE SET title=excluded.title,done=excluded.done',
        )
        .bind(prefix, row.key, row.title, Number(row.done))
        .run(),
  });
}
export function Model({
  generate,
  description = 'Request a short text completion from the configured host model.',
}) {
  return definePlugin({
    name: 'ai',
    description,
    methods: {
      generate: {
        input: z.strictObject({ prompt: z.string().min(1).max(1024) }),
        output: z.string().max(4096),
        handler: ({ prompt }, ctx) => generate(prompt, ctx),
      },
    },
  });
}
