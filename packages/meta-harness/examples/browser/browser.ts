import { openDemo } from '../session.ts'

const log = document.querySelector<HTMLElement>('#log')!
const form = document.querySelector('form')!
const input = document.querySelector('input')!
const submit = form.querySelector('button')!
const actions = document.querySelector('nav')!
const status = document.querySelector<HTMLElement>('#status')!

/** Append one line as text so a queued message cannot introduce HTML.
 * @param text Terminal output. @param tone Display role.
 */
function line(text: string, tone: string) {
  const row = document.createElement('p')
  row.className = tone
  row.textContent = text
  log.append(row)
  log.scrollTop = log.scrollHeight
}

/** Color the CLI's plain output without exposing control sequences.
 * @param parts Fragments from one terminal line.
 */
function write(...parts: string[]) {
  const text = parts.join(' ')
  const tone = text.startsWith('mock') ? 'mock' : text.includes('↳') ? 'tool'
    : /[!↻]|\/allow/.test(text) ? 'alert' : 'metrics'
  line(text, tone)
}

/** Attach one suggested command to the current session.
 * @param command CLI command or message. @param label Button caption.
 */
function suggest(command: string, label: string) {
  const button = document.createElement('button')
  button.textContent = label
  button.title = command
  button.onclick = () => void run(command)
  actions.append(button)
}

const session = await openDemo(write, (_, text) => text)

/** Drive the real approval and queue APIs, then offer only valid next steps.
 * @param command User input or a suggested action.
 */
async function run(command: string) {
  submit.disabled = true
  input.readOnly = true
  actions.replaceChildren()
  status.textContent = 'Running…'
  line('you  › ' + command, 'you')
  try {
    await session.turn(command)
  } catch (error) {
    line(error instanceof Error ? error.message : 'Command failed', 'alert')
  }
  const { runId, items } = await session.state()
  const count = items.length
  const state = runId ? 'Awaiting approval' : count ? 'On hold' : 'Ready'
  status.textContent = state + (count ? ' · ' + count + ' queued' : '')
  if (runId) {
    suggest('/allow', 'Allow once')
    suggest('/deny', 'Decline')
    suggest('Check the calendar again', 'Queue follow-up')
    suggest('/stop', 'Stop')
  } else if (count) {
    suggest('/resume', 'Resume queue')
  } else {
    suggest('Plan my day', 'Plan my day')
    suggest('/ask', 'Request approval')
    suggest('/retry', 'Simulate disconnect')
    suggest('/repair', 'Repair tool call')
  }
  if (count) suggest('/send 1', 'Send first now')
  suggest('/help', 'Help')
  input.placeholder = runId ? 'Queue a follow-up' : count ? 'Try /edit 1 New message' : 'Ask about tasks'
  input.disabled = false
  input.readOnly = false
  submit.disabled = false
}

form.addEventListener('submit', event => {
  event.preventDefault()
  const command = input.value.trim()
  if (!command || submit.disabled) return
  input.value = ''
  input.focus()
  void run(command)
})
document.querySelector('#reset')!.addEventListener('click', () => location.reload())
await run('Plan my day')
