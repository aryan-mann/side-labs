import { DurableObject } from "cloudflare:workers"
import { createConversationSettings, createScheduler } from "@side-labs/meta-harness"
import { type CloudflareHarness, openCloudflareHarness } from "@side-labs/meta-harness/cloudflare"
import { createExampleApi } from "./api.ts"
import { exampleGuards, exampleOptions } from "./composition.ts"

interface Env {
	SESSIONS: DurableObjectNamespace<ExampleSession>
	/** Host-provided secret; no default or unauthenticated fallback. */
	EXAMPLE_TOKEN?: string
}

/** Isolated single-user demo. A production host must derive object IDs from its authenticated tenant/session. */
export class ExampleSession extends DurableObject<Env> {
	private session!: CloudflareHarness
	private api!: Awaited<ReturnType<typeof createExampleApi>>

	/** Reopen under the Durable Object initialization barrier. @param ctx Platform object context. @param env Host bindings. */
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env)
		void ctx.blockConcurrencyWhile(async () => {
			const scheduler = createScheduler()
			const composition = exampleOptions()
			const guards = exampleGuards()
			let services: ReturnType<typeof guards.bind> | undefined
			this.session = await openCloudflareHarness(ctx, {
				...composition,
				extensions: [...(composition.extensions ?? []), ...guards.extensions, scheduler.extension],
				initialize: (harness) => {
					services = guards.bind(harness)
				}
			})
			this.api = await createExampleApi(this.session.harness, scheduler, "Cloudflare scripted demo · no API calls", { ...services, settings: createConversationSettings(this.session.harness, composition.models, { allowedTools: ["clock", "remember", "recall"] }) })
		})
	}
	/** Forward native alarm delivery to the portable host adapter. */
	override async alarm() {
		await this.session.alarm()
	}
	/** Serve this already-authorized isolated session. @param request Forwarded request. */
	override fetch(request: Request) {
		return this.api(request)
	}
}

export default {
	/** Authenticate before resolving any object; no public model/tool execution. @param request Incoming request. @param env Secret and namespace bindings. */
	async fetch(request: Request, env: Env): Promise<Response> {
		if (!env.EXAMPLE_TOKEN || env.EXAMPLE_TOKEN.length < 32) return new Response("Example disabled: configure authentication", { status: 503 })
		if (request.headers.get("authorization") !== `Bearer ${env.EXAMPLE_TOKEN}`) return new Response("Unauthorized", { status: 401 })
		const id = env.SESSIONS.idFromName("isolated-example")
		return env.SESSIONS.get(id).fetch(request)
	}
}
