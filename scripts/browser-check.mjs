// Optional E2E test. Always create a fresh local workspace and an ephemeral browser.
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'

const record = process.argv.includes('--record')
const out = 'runs/browser'
await mkdir(out, { recursive: true })
const port = await new Promise((resolve) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const value = server.address().port
    server.close(() => resolve(value))
  })
})
const base = 'http://127.0.0.1:' + port
const tmp = await mkdtemp(join(tmpdir(), 'vs-browser-'))
const password = crypto.randomUUID()
const server = spawn(process.execPath, ['dist/main.js'], {
  env: {
    ...process.env,
    SERVICE: 'local',
    DATA_DIR: tmp,
    PORT: String(port),
    ADMIN_PASSWORD: password,
  },
  stdio: ['ignore', 'ignore', 'inherit'],
})
let browser, page
const errors = []
const viewport = { width: 1440, height: 1000 }
const pause = (seconds) => sleep(record ? seconds * 1000 : 200)
const button = (name) => page.getByRole('button', { name, exact: true })
const shot = (name) => page.screenshot({ path: out + '/' + name + '.png', fullPage: true })
const tab = (name) => page.locator('nav').getByText(name, { exact: true }).click()
async function upload(file, tracked = false) {
  await button('Upload media').click()
  await page.locator('input[type=file]').setInputFiles(file)
  if (tracked) await page.getByLabel('Track vehicles').check()
  await pause(3)
  const response = page.waitForResponse((r) => r.url().includes('/api/upload') && r.status() === 202)
  await button('Run detection').click()
  const source = await (await response).json()
  await page.locator('.boundary').first().waitFor({ timeout: 60000 })
  assert.equal(await page.getByLabel('Media source').inputValue(), source.id)
  return source.id
}
async function logout() {
  await button('Account menu').click()
  await button('Sign out').click()
  await button('Viewer').waitFor()
}
async function setup(options = {}) {
  const ctx = await browser.newContext({ viewport, ...options })
  page = await ctx.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(base)
  await page.getByText('System online').waitFor()
  await page.locator('.boundary').first().waitFor()
  return ctx
}
try {
  for (let i = 0; i < 60; i++) {
    if (
      await fetch(base + '/health')
        .then((r) => r.ok)
        .catch(() => false)
    )
      break
    await sleep(500)
  }
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || 'chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  })
  const ctx = await setup(record ? { recordVideo: { dir: out, size: viewport } } : {})
  const video = page.video()
  await page.getByText('Recorded replay', { exact: false }).waitFor()
  await pause(5)
  await shot('dashboard')
  await button('Pause').click()
  const slider = page.getByLabel('Video position')
  await slider.fill('3')
  await pause(2)
  assert.ok(Math.abs(Number(await slider.inputValue()) - 3) < 0.3)
  await button('Filter detections').click()
  await page.getByText(/Retained range 40/).waitFor()
  await page.locator('.filters select').selectOption('car')
  await page.locator('.filters input').fill('65')
  await pause(3)
  await button('Apply').click()
  await page.locator('.boundary').first().waitFor()
  assert.ok((await page.locator('.event div b').allTextContents()).every((label) => label === 'Car'))
  await button('Play').click()
  await pause(3)
  console.log('Replay, seek, filter')
  await tab('Alerts')
  await page.locator('.notifications select').selectOption('car')
  await page.locator('.notifications input').fill('10')
  await page
    .getByText(/Below inference cutoff/)
    .first()
    .waitFor()
  await pause(4)
  await button('Save rule').click()
  await button('Delete rule').first().waitFor()
  await pause(2)
  await tab('Dashboard')
  await upload('tests/traffic.jpg')
  await pause(4)
  console.log('Image and rule')
  const source = await upload('frontend/public/highway.mp4', true)
  await page.locator('.paths polyline').first().waitFor({ timeout: 60000 })
  await pause(7)
  await button('Pause').click()
  await slider.fill('2')
  await page.locator('.paths polyline').first().waitFor()
  await pause(3)
  await shot('tracking')
  await page.getByLabel('Show tracks').uncheck()
  assert.equal(await page.locator('.paths').count(), 0)
  await pause(2)
  await page.getByLabel('Show tracks').check()
  const pending = page.waitForEvent('download')
  await page.getByTitle('Save snapshot').click()
  const png = await readFile(await (await pending).path())
  assert.equal(png.subarray(1, 4).toString(), 'PNG')
  assert.ok(png.length > 10000)
  await pause(2)
  console.log('Tracking, toggle, PNG')
  await button('View history').click()
  await page.locator('tbody tr').first().waitFor()
  assert.equal(await page.getByLabel('History source').inputValue(), source)
  await pause(4)
  await page.locator('.toolbar button').last().click()
  await page.getByText('Page 2', { exact: false }).waitFor()
  await pause(2)
  await button('Inspect frame').first().click()
  await page.locator('.boundary').first().waitFor()
  await pause(3)
  await tab('Analytics')
  assert.equal(await page.getByLabel('Media source').inputValue(), source)
  await page.locator('.recharts-surface').first().waitFor()
  await pause(5)
  await tab('Alerts')
  await page.locator('.notice').filter({ hasText: 'highway.mp4' }).first().waitFor()
  await pause(5)
  await button('Mark all read').click()
  await tab('Dashboard')
  await pause(4)
  await ctx.close()
  if (video) {
    await video.saveAs(out + '/walkthrough.webm')
    await video.delete()
  }
  console.log('History, analytics, matching alert')
  const checks = await setup()
  const captured = page.waitForResponse((r) => r.url().includes('/api/camera/') && r.status() === 200)
  await button('Start camera').click()
  assert.ok(Array.isArray((await (await captured).json()).boxes))
  await page.getByTitle('Stop camera').click()
  await page.getByText(/Camera stopped/).waitFor()
  await logout()
  await button('Viewer').click()
  await page.getByLabel('Media source').waitFor()
  assert.equal(await button('Upload media').count(), 0)
  assert.equal(await button('Start camera').count(), 0)
  await tab('Alerts')
  assert.equal(await button('Save rule').count(), 0)
  await logout()
  await page.getByLabel('Email').fill('admin@visionstream.local')
  await page.getByLabel('Password').fill(password)
  await button('Sign in').click()
  await button('Upload media').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByLabel('Media source').selectOption(source)
  await page.locator('.paths polyline').first().waitFor()
  await shot('mobile')
  for (const name of ['Dashboard', 'History', 'Analytics', 'Alerts']) {
    await tab(name)
    await sleep(450)
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      name + ' overflows',
    )
  }
  await checks.close()
  assert.deepEqual(errors, [])
  console.log('Synthetic camera, roles, password login, mobile, no page errors')
} catch (error) {
  if (page && !page.isClosed()) await shot('failure')
  throw error
} finally {
  await browser?.close()
  if (server.exitCode === null)
    await new Promise((resolve) => {
      server.once('exit', resolve)
      server.kill()
    })
  await rm(tmp, { recursive: true, force: true, maxRetries: 3 })
}
