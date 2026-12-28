# @side-labs/meta-harness

An ESM library for applications built on Pi Durable. The host picks storage, model configuration, extensions and authorization. Pi owns admission, transcripts, tool tasks, recovery and compaction. Each harness opens one single-writer session with one or more conversations.

[Try the agent in your browser](https://aryan-mann.github.io/side-labs/#meta-harness) · [Download 0.0.1](https://github.com/aryan-mann/side-labs/releases/tag/meta-harness-v0.0.1)

## Try a local conversation

Use Node 22.19+ with the four peer packages pinned to 1.5.2 (`@earendil-works/chord`, `pi-ai`, `pi-durable` and `pi-schema`, all under the same scope). The archive contains code and types. The consumer supplies Pi, so its native types and runtime registry remain shared. Install the local archive and its peers together.

```sh
pnpm add --save-exact /path/to/side-labs-meta-harness-0.0.2.tgz \
  @earendil-works/chord@1.5.2 @earendil-works/pi-ai@1.5.2 \
  @earendil-works/pi-durable@1.5.2 @earendil-works/pi-schema@1.5.2
```

```ts
import { AgentHarness, BACKGROUND_CONTEXT } from "@side-labs/meta-harness"
import { nodeSqlite } from "@side-labs/meta-harness/node"
import { createTestModels } from "@side-labs/meta-harness/testing"

const storage = nodeSqlite("./session.sqlite", { prefix: "assistant_" })
const app = await AgentHarness.open(storage, createTestModels())
try {
  await app.resume()
  const chat = await app.root()
  const ticket = await chat.enqueue("Hello", "request-1")
  console.log(await ticket.wait(BACKGROUND_CONTEXT))
} finally {
  await app.close()
}
```

The example runs offline. Production hosts supply `agent`, `models`, `extensions` and any `settings` directly. Bind guards and resolve identity before resuming. Persist each request ID in the caller before submitting. Retrying the same ID and content returns the original submission. A changed payload is rejected.

## Tool activity labels

Install `createToolIntent(tools)` first in `extensions`, ahead of policy hooks. Include all registered model tools, including deferred tools, and reinstall the extension if the catalog changes. The plugin wraps registrations by name without making any hidden tools available. Omit it to leave schemas untouched.

```ts
const extensions = [createToolIntent(tools), defineExtension({ name: "app", tools })]
```

A model calls `lookup({ intent: "Checking Friday’s availability", day: "Friday" })`. Only the model sees `intent` as required. The transcript keeps the original call; argument repair, policy and execution receive `{ day: "Friday" }`. Missing or malformed synthetic labels do not block the operation. Nested calls need no label. Render `toolIntent(call) ?? presentTool(call)` as plain text; never use a label as evidence of permission or success. `toolIntent(call.arguments)` also works.

Use object schemas with a free top-level `intent` property. If a tool already declares a string `usage`, the extension asks for that field instead. The tool still owns its validation and receives the value unchanged. Override `reuseFields` if `usage` means something else in your catalog. Pass the same options to `toolIntent(call, options)` when customizing fields.

Pi codemode stays raw JavaScript. The model is instructed to include `// @intent: Checking availability` first, after any `// @options:` line. The extension removes that comment before the script reaches policy or execution. Other raw grammars are left alone because their syntax may not allow comments.

The defaults are `createToolIntent(tools, { required: "model-only", reuseFields: ["usage"], preserveGrammar: true })`. To retain the former behavior, use `{ required: "strict", reuseFields: [], preserveGrammar: false }`: unlabeled direct calls get a correctable error and grammar tools use JSON. The options are independent.

## Bring your own storage

| Provider passed to `AgentHarness.open` | Import | Lifetime |
| --- | --- | --- |
| `memoryStorage` | main | Fresh volatile memory on every open |
| `nodeSqlite(path, options)` | `/node` | SQLite file, optional table prefix, WAL and busy settings |
| `nodeJsonl(directory)` | `/node` | Single-writer append log, fsync enabled by default |
| `sqliteStorage(connect, { prefix })` | `/sqlite` | Host SQLite connection or exclusive lease |
| `durableObjectSqlite(storage)` | `/cloudflare` | Object-local SQLite. Use the alarm adapter below in a Worker |
| A Pi `Storage` or `StorageProvider` | main | Host-defined |

The provider is a function that takes a cancellation context and returns a fresh Pi store, synchronously or asynchronously. This avoids a second persistence protocol. A store must provide atomic commits, ordered durable receipts, monotonically minted IDs, cursor scans and consistent reads after commit. Run the storage conformance suite in `/testing` against any new backend. The [storage tests](https://github.com/aryan-mann/side-labs/blob/main/packages/meta-harness/test/storage.test.ts) demonstrate the contract.

For a SQLite driver implement `SqliteDatabase` from `/sqlite` and pass a connection factory. The driver serializes transactions, rolls back rejected callbacks and releases the lease on close. Pi creates its own tables. A stable prefix isolates those tables from application data. Changing it selects a different session.

```ts
import type { StorageProvider } from "@side-labs/meta-harness"
import { sqliteStorage, type SqliteDatabase } from "@side-labs/meta-harness/sqlite"

declare function acquire(signal?: AbortSignal): Promise<SqliteDatabase>
const storage: StorageProvider = sqliteStorage(
  context => acquire(context.abortSignal),
  { prefix: "assistant_" }
)
```

A provider owns partial resources until it returns. After handoff the harness owns the store and closes it even on startup failure. Make close idempotent. Never share one live store or open two writers for the same session. Reopen with the same task names, versions, provider configuration and authorization hooks. A database shared with a host app does not make separate application writes atomic with Pi. Persist a stable intent and reconcile using its request ID when crossing stores.

## Durable Objects

Call `openCloudflareHarness(ctx, options)` from the object's initialization barrier. It reserves recovery alarms before admission, defaults to SQLite on that object, awaits `options.initialize(harness)` before replay, and resumes existing work. Forward native `alarm()` to the returned session's `alarm()`. Pass an optional `options.storage` provider to replace persistence while retaining alarm handling. Forward fatal aborts to the object context. Give this adapter exclusive ownership of the alarm. Authenticate before choosing the object. See [the Worker fixture](https://github.com/aryan-mann/side-labs/tree/main/packages/meta-harness/examples/cloudflare).

## Conversation and tool behavior

- `send` requires idle, `steer` requires active, and `enqueue` starts now or queues for the next run. `withdraw` addresses one queued receipt. Plain `stop()` uses Pi’s conversation abort. Use an explicit queue policy to target the observed run and keep drafts.
- `watch` exposes a current view plus live changes. Stop the watch on disconnect. The session continues independently. `close` preserves unfinished durable work for reopen.
- `defineHostTool` requires authorization and a replay policy. Recheck authority even on retries. Deduplicate external effects using the stable task identity. `executeToolBatch` overlaps only explicitly safe reads, respects serial barriers and preserves original result positions. Classify every call that can suspend a run as serial.
- `createRunLimits`, `createApprovals`, `createScheduler`, `createConversationSettings` and `createHistoryImport` are opt-in. Install extension hooks before open and bind before resume. The sample scheduler defaults to 1,000 live keys per conversation and archives completed identities. Application schedulers can stay outside the library.
- `/testing` provides scripted models, seed-based `loopPlan` and `createLoopFixture` with host-injected synthetic tools. Give each conversation its own fixture. No live credentials are needed.

## Optional conversation controls

From the repository root, run `pnpm run demo:meta-harness` on Node.js 24. Add `--demo` for a scripted walkthrough. You can also run `bun packages/meta-harness/examples/bun.ts` after building.

Try `/ask`, type two follow-ups, then `/edit 1 New direction`, `/stop` and `/resume`. Try `/send 2` while waiting to interrupt with the second draft. The example uses synthetic data and memory storage.

```ts
const { runId, items } = await chat.queue.snapshot()
await chat.stop({ queue: "hold", runId })
if (items.length) {
  await chat.queue.edit(items[0], "Revised text")
  await chat.queue.resume("resume-1")
}
```

Read the displayed snapshot once. Pass its run ID and original items back on actions. A stale run or edited selection rejects. `queue.reorder(items, ids)` reorders the chosen positions. `queue.send(runId, items, requestId)` places the selection as one user message in displayed order, retaining images and the first entry’s metadata. Other selected receipts settle as combined. `queue.interrupt(runId, content, requestId)` places a correction first. Unselected input stays in Pi for later boundaries. Retry the identical command with the same ID. Either operation refuses to bypass a queued write or protected entry.

The explicit stop policies cancel the captured generation and compactions. Hold leaves input in the native inbox through restart until a new admission or resume. Discard also withdraws editable input. Plain `stop()` is broader and clears all queued input in the ordinary ownership scope. Only untagged user input is editable by default. Supply a pure `isDraft` predicate for a host’s own user metadata. Treat raw handles and the control APIs as trusted host code, and authenticate and authorize every caller before invoking them.

Use `createQueueControls(engine, conversation, options)` to adopt the same helpers from a native host. Serialize controls per conversation. Interrupting a running task and placing a replacement are separate commits. Cancellation can complete even if placement fails. Refresh the snapshot on conflict. Background work remains independent.

## Transaction hooks

`conversationCreated(tx, record)` runs for every new conversation or fork. `createConversation({ init })` additionally runs `init(tx, id)` after applying the selected agent. Use the initializer to link a product record in a Pi document. Pi requires submission before table writes, so first-turn delivery uses two commits. Save the pending input with a stable request ID during initialization, submit it after creation and remove that pending record in `onAdmitted`. On reopen, retry any pending delivery with the same ID.

`beforeAdmission(tx, request)` checks a fresh submission and `onAdmitted(tx, receipt)` can write a host receipt in the same commit. They receive detached drafts and conversation IDs. A throw rolls back placement. Exact retries reuse the original receipt without repeating the hooks. Recheck access before serving a retry. A selective send uses a native continue draft. Authorize the selection separately before calling it. Direct native submissions bypass these helpers. For a custom commit, call `app.beforeWork()` before entering, then `chat.submitIn(tx, draft)` before any table write. Only use transaction reads inside a commit. Other stores require separate reconciliation.

## Dynamic extensions and tool permissions

```ts
const permissions = createToolPermissions({ authorize })
const registry = createExtensionRegistry(sources, installed => {
  const tools = installed.flatMap(source => source.tools ?? [])
  return [createToolIntent(tools), ...installed, permissions.forTools(tools)]
})
const app = await AgentHarness.open(storage, { agent, models, registry })
const approvals = permissions.bind(app.engine, () => app.beforeWork())
await app.resume()
```

A host can also supply its existing Pi registry. Use either a registry or an initial extensions list. The optional registry above validates a complete candidate before publishing it once. Recompose catalog-dependent extensions in the callback. `registry.capture(source)` supplies an abort signal and `assertCurrent()` for an in-memory registration. Replacement or removal revokes it even if the same object returns later. Use `app.install(source)` and `app.uninstall(source)` inside the host's reload barrier. Stop new admissions and drain affected tasks first. A registry change cannot revoke a side effect already underway.

`authorize({ name, args, conversationId, taskId }, phase, context)` returns `{ kind: "deny" }`, `{ kind: "allow", revision }` or `{ kind: "ask", revision, summary, ttlMs }`. Keep summaries safe for display. Include account, permissions and implementation identity in a stable revision. Reevaluate the same rule at initial, after-approval and execution phases. Safe replay checks execution authority again. Use `approvals.list` and `approvals.decide` for user decisions. Install this guard last, cover nested tools too and enforce its selection in the host. Do not let callers configure agents that omit it. Use the simpler `createApprovals` when tools already enforce execution policy themselves.

## Background work and control

Use `createSubagents({run,publish,maxActive})` for bounded analysis. Install the extension, then bind each service to the engine and its recovery guard before resume. Start with a stable request ID. A message uses a fresh request ID and the preceding child task ID in `previous`. The follow-up waits for the exact result, including across restart. Call `result`, `stop` or `wait` with one authorized conversation and explicit IDs. Only an explicit join waits for child completion. Children receive only the instruction and previous result. The host supplies replay-safe execution, authorization, credentials, timeout and cancellation. A crash before checkpointing the answer can repeat generation.

For scheduled work, a host with a separate product outbox can supply `deliver` for one-shot and poll schedules. Use the request ID as a durable delivery key and revalidate the current owner. Resolve after durable acceptance, or return a future timestamp to defer. Delivery errors retry at most five times after the first attempt. The default interval path uses native Pi submission and settlement. The optional started, cancelled and progress callbacks must tolerate replay. Expose only passive summaries via `summarizeWork`.

Use `approvalFingerprint` for human actions, binding account, run, target revision and exact arguments. The built-in approval extension checks the policy again after a decision. Supply a stable policy revision that changes on revocation. Keep external effect deduplication at the destination.

Use `queueOrder` and `amendInbox` inside the native control transaction alongside a durable host projection. A stale selection or protected item rejects. `historyWindow` cuts an ordered candidate page at group boundaries with a byte target, allowing an oversized first group. `phaseTimer` emits only phase, duration and outcome. Use fixed, content-free phase labels.

## Build and verify

Identify local builds by the version in `package.json` and the SHA-256 digest of the packed archive. The download link above points to the published release, which can lag the source.

From the Side Labs root run `pnpm install --frozen-lockfile`, `pnpm run check`, `pnpm test` and `pnpm run pack:meta-harness`. The archive is written to `release/`. For focused library and Worker tests run `pnpm run test:meta-harness`. Test the independent consumer with `node --test tests/meta-harness.test.mjs` after building.

## Progressive discovery

Pass only an already authorized catalog of toolName, label and group to `searchToolCatalog`. The zero-based offset pages ranked matches. `selectToolContracts` resolves exact names and then bounded shell patterns. Supply a stable catalog order, enforce host-specific argument and output budgets, and load full schemas only on demand. Discovery must never start authentication.

Use `details.toolDiscovery = {kind:"list"}` on a successful catalog response. Attach `await descriptionMarker(contracts, origin)` to the same field only when the model received the full descriptions. Recompute and compare every live revision before executing a batch. Use a non-secret connector identity for origin. A match says what the model has seen. The host must still check current permissions and approvals.

Call `readDiscovery(engine, conversationId, names, context)` before a dependent operation with the registered list and describe names. It advances a conversation-scoped Pi index over unseen committed entries, conservatively forgetting evidence after head changes and context edits. Nested orchestration can use `recordNestedDiscovery` and pass the outer turn ID to the read. Nested evidence stays within that scope. Arm recovery before these operations.

## Prompt and queue

Use `promptSections(keys, render)` to derive multiple untagged sections from one authorized snapshot per Pi prompt preparation. Put mutable context last. Return undefined for removed sections. Pi may keep prior text if a renderer fails, so gate provider access separately. `stableToolOrder` sorts already visible tools and `promptUsage` counts Pi's normalized cache counters once. Provider sessions and KV storage remain provider-owned.

Use one `createCommandQueue()` per execution owner. Serialize short control and admission calls only. On open, run `recoverQueue({source, known, load, admit})` inside initialize before resume. On alarms use `alarm(repair)`. Supply an ordered iterable of durable host IDs and a scoped snapshot of native receipts. Load only missing content, in bounded parallel groups. Admit it in order with stable request IDs and commit the receipt together with Pi submission. Stop on error, refresh known IDs and retry. The host owns pause and release policy. `withdrawQueued` distinguishes placement from withdrawal and refuses missing receipts. Use `receiptArchive` to store compact terminal identities transactionally while dropping payloads from the active document.

Run `pnpm --filter @side-labs/meta-harness run profile` from the root. The local synthetic workloads measure incremental discovery over SQLite, simulated prompt-cache writes, a dropped queue acknowledgement and concurrent tool loops. Timings include the local runtime and exclude network and real model latency.

### Optional host hooks

Wrap a Pi provider with `guardProvider(provider, { idleMs, maxMs, observer })` before registering it. It cancels a silent transport and emits one retryable attempt failure. Native retry settings are the only retry budget. A host abort stays an abort. Use `withStreamFaults` from the testing entry for scripted stalls, unexpected aborts, errors and disconnects. Register `observeHarness(observer)` for native validation, tool and repeated generation attempts. `createObserver(...sinks)` fans out scalar samples best effort. Hooks can replay and are unsuitable for billing.

For a waitable tool, freeze `waitDeadlines(mode, now, lifetimeMs, graceMs)` with the immutable call and request IDs. Persist async requests detached. Run `createWaits({transition, deliver, acknowledge}).advance(...)` on admission, signal and wake. Sleep durably until wakeAt or return the terminal answer or single pending receipt. A transition must compare and set only pending requests and return the winner. Retain detached requests through expiry. Run flush from a host outbox on answer or expiry, deferring during unrelated human gates. Reauthorize the original scope and deduplicate by request ID before acknowledging. Never treat a late event as permission.

`createArtifacts` accepts a scoped get/put store. Capture before truncating text, keep the receipt in the transcript, and expose bounded read pages to an authorized host tool or sandbox. Enforce aggregate quotas, deletion and cleanup in storage. Offsets are JS string units, sizes are UTF-8 bytes. No raw values are included in metrics.
