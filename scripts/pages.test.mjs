import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import test from 'node:test'

process.env.PLAYWRIGHT_BROWSERS_PATH ??= '0'
const { chromium } = await import('@playwright/test')
const base = 'https://aryan-mann.github.io/side-labs/'
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.pdf': 'application/pdf', '.txt': 'text/plain' }

/** Serve the built tree at the actual project subpath without starting a server.
 * @param route Browser request intercepted for local verification.
 */
async function localAsset(route) {
  const { pathname } = new URL(route.request().url())
  const relative = pathname.slice('/side-labs/'.length) + (pathname.endsWith('/') ? 'index.html' : '')
  const body = await readFile('release/pages/' + relative)
  await route.fulfill({ body, contentType: types[extname(relative)] })
}

test('playgrounds work below the Pages base, preserve edits and keep all data in the browser', { timeout: 60000 }, async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1120, height: 850 } })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('response', response => { if (response.status() >= 400) errors.push(response.url()) })
  await page.route('**/*', route => {
    const request = route.request()
    if (request.method() !== 'GET' || !request.url().startsWith(base)) {
      errors.push(request.method() + ' ' + request.url())
      return route.abort()
    }
    return process.env.SIDE_LABS_LIVE === '1' ? route.continue() : localAsset(route)
  })
  await page.goto(base)
  const editor = page.frameLocator('iframe[name="block-editor"]')
  await editor.locator('[contenteditable="true"]').first().press('Home')
  await page.keyboard.type('Saved edit ')
  await editor.getByText(/Saved edit/).first().waitFor()
  await editor.locator('img').first().waitFor()
  // Visibility alone does not guarantee the remote gallery has finished loading.
  const loaded = await editor.locator('img').evaluateAll(async images => {
    await Promise.all(images.map(image => image.decode()))
    return images.filter(image => image.naturalWidth > 0).length
  })
  assert.equal(loaded, 3)

  await page.locator('[href="#annotate"]').click()
  const reader = page.frameLocator('iframe[name="annotate"]')
  await reader.locator('canvas').first().waitFor()
  await reader.getByRole('button', { name: 'Next', exact: true }).click()
  await reader.getByRole('button', { name: /page 2 of 3/i }).waitFor()
  await page.locator('[href="#block-editor"]').click()
  await editor.getByText(/Saved edit/).first().waitFor()

  await page.locator('[href="#meta-harness"]').click()
  const terminal = page.frameLocator('iframe[name="meta-harness"]')
  const log = terminal.getByRole('log')
  await log.getByText(/tool executions 3/).waitFor()
  await terminal.getByText('Request approval').click()
  await terminal.getByText('Queue follow-up').click()
  await terminal.getByText(/Awaiting approval.*1 queued/).waitFor()
  await terminal.getByText('Allow once').click()
  await log.getByText(/save_plan \(simulated\)/).first().waitFor()
  await terminal.getByText('Simulate disconnect').click()
  await log.getByText(/retrying generation/).waitFor()
  await log.getByText(/tool executions 1/).last().waitFor()

  await page.setViewportSize({ width: 360, height: 800 })
  for (const name of ['block-editor', 'annotate', 'meta-harness']) {
    await page.locator('[href="#' + name + '"]').click()
    const frame = page.frameLocator('iframe[name="' + name + '"]')
    await frame.locator('body').waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.ok(await frame.locator('body').evaluate(() => document.documentElement.scrollWidth <= innerWidth), name)
  }
  await page.goto(base + '#meta-harness')
  await page.reload()
  await log.getByText(/tool executions 3/).waitFor()
  assert.equal(await page.locator('iframe').count(), 1)
  assert.deepEqual(errors, [])
})
