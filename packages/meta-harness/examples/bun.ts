// bun examples/bun.ts [--demo | "check my tasks and calendar"]
import { createInterface } from "node:readline"
import { help, openDemo, preview } from "./session.ts"

const color = process.stdout.isTTY && !("NO_COLOR" in process.env)
/** Style a terminal label. @param code ANSI style. @param text Plain text. */
function paint(code: number, text: string) {
	return color ? `\x1b[${code}m${text}\x1b[0m` : text
}
const prompt = paint(36, "you  › ")
const app = await openDemo(console.log, paint)
const { turn } = app

try {
	console.log(paint(1, "meta-harness") + paint(2, "   /   mock provider   /   in memory\n"))
	const arg = process.argv.slice(2).join(" ").trim()
	if (arg) {
		for (const input of arg === "--demo" ? ["Plan my day", "/retry", "/repair", "/loop 42", "/ask", "First idea", "Second idea", "/edit 1 Edited idea", "/stop", "/resume", "/ask", "/allow"] : [arg]) {
			console.log(prompt + input.replace(/[\x00-\x1f\x7f-\x9f]/g, " "))
			await turn(input)
		}
	} else {
		const rl = createInterface({ input: process.stdin, output: process.stdout, prompt })
		try {
			if (rl.terminal) {
				console.log(help + "      /exit   quit\n")
				rl.prompt()
			}
			for await (const line of rl) {
				const input = line.trim()
				if (input === "/exit" || input === "/quit") break
				if (input) {
					try { await turn(input) }
					catch (error) { console.log(paint(33, preview(String(error)))) }
				}
				if (rl.terminal) rl.prompt()
			}
		} finally {
			rl.close()
		}
	}
} finally {
	await app.close()
}
