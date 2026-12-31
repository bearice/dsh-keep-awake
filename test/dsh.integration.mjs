import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createServer, request as httpRequest } from 'node:http'

// Point at an installed @deepseek-ai/dsh package. No live user profile is loaded.
const host = process.env.DSH_TEST_HOST
assert.ok(host, 'Set DSH_TEST_HOST to an installed @deepseek-ai/dsh directory')
const packageFile = (name) => join(host, 'node_modules', '@deepseek-ai', name, 'lib/index.js')
const { boot, loadOptionalPatches } = await import(pathToFileURL(packageFile('dsh-app-boot')))
const release = JSON.parse(await readFile(join(host, 'package.json'), 'utf8')).version

test(`real DSH ${release}: settings persistence, activity, schedules and teardown`, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keep-awake-test-'))
  const home = join(dir, 'home')
  await mkdir(home)
  const patchPath = join(dir, 'cordis.patch.yml')
  const configPath = join(dir, 'cordis.yml')
  const routes = new Map()
  const agents = []
  const scheduled = []
  let catalogReads = 0
  let hasSchedule = true
  let ctx
  const server = createServer((req, res) => {
    const route = routes.get(req.url)
    if (route) void route(req, res)
    else { res.statusCode = 404; res.end() }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const origin = `http://127.0.0.1:${server.address().port}`
  const request = async (section, revision) => {
    const response = await fetch(origin + '/dsh-keep-awake/' + (section ? 'config' : 'state'), section ? {
      method: 'PUT', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ section, revision }),
      signal: AbortSignal.timeout(5000),
    } : { signal: AbortSignal.timeout(5000) })
    return { status: response.status, ...await response.json() }
  }
  // Raw client: unlike fetch, it adds no Origin or Sec-Fetch-* headers of its own.
  const putWith = (headers, section) => new Promise((ok, fail) => {
    const req = httpRequest(origin + '/dsh-keep-awake/config', {
      method: 'PUT', headers: { 'content-type': 'application/json', ...headers }, timeout: 5000,
    }, res => {
      res.resume()
      res.on('end', () => ok(res.statusCode))
    })
    req.on('timeout', () => req.destroy(new Error('request timed out')))
    req.on('error', fail)
    req.end(JSON.stringify({ section }))
  })
  const rows = [
    ...['cordis-plugin-timer', 'dsh-config-editor', 'dsh-settings', 'dsh-jobs-local'].map(name => ({ id: name, name: pathToFileURL(packageFile(name)).href })),
    { id: 'dsh-keep-awake', name: pathToFileURL(resolve('lib/index.js')).href, config: { graceMs: 1000 } },
  ]
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'keep-awake-test', private: true, dsh: { profile: { bundles: [] } } }))
  await writeFile(configPath, '[]')
  await writeFile(patchPath, JSON.stringify([{ insert: rows }]))
  const start = async () => boot('keep-awake-test', configPath, loadOptionalPatches('keep-awake-test', patchPath), root => {
    root.provide('profileContext', { name: 'test', dir, home, patchPath, installAnchor: host, cwd: dir, startedBundles: [], overlayPaths: [], runtimeVersion: release })
    root.provide('webServer', { register({ path, handler }) { routes.set(path, handler); return () => routes.delete(path) } })
    root.provide('agents', { list: () => agents })
    if (hasSchedule) root.provide('schedule', { catalog: async () => { catalogReads++; return scheduled } })
  })
  try {
    ctx = await start()
    let state = await request()
    assert.equal(state.persistent, true)
    assert.equal(state.settingsEntryId, 'dsh-keep-awake')
    assert.equal(state.scheduleHold, false)
    assert.equal(state.scheduleService, true, 'availability is reported while scheduleHold is off')
    assert.equal(catalogReads, 0, 'tasks are not read while scheduleHold is off')
    assert.equal(ctx.settings.describe().find(r => r.ns === state.settingsEntryId).autoGenerate, false)
    const entry = [...ctx.loader.entries()].find(e => e.options.id === 'dsh-keep-awake')
    const fiber = entry.fiber
    const revision = state.revision
    state = await request({ graceMs: 1000, preventDisplaySleep: true }, revision)
    assert.equal(state.status, 200)
    assert.equal(state.preventDisplaySleep, true)
    assert.equal(entry.fiber, fiber, 'volatile update must not remount')
    assert.equal((await request({ graceMs: 2000 }, revision)).status, 409)
    assert.equal((await request({ unknown: true })).status, 400)
    assert.match(await readFile(patchPath, 'utf8'), /preventDisplaySleep/)
    // DSH Desktop forwards with Origin and Sec-Fetch-Site both stripped (#2).
    assert.equal(await putWith({}, { manualHold: true }), 200)
    assert.equal((await request()).manualHold, true)
    assert.equal(await putWith({ 'sec-fetch-site': 'same-origin' }, { manualHold: false }), 200)
    assert.equal((await request()).manualHold, false)
    for (const headers of [
      { origin: 'http://evil.example' },
      { origin: 'null' },
      { origin: 'http://evil.example', 'sec-fetch-site': 'same-origin' },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
      { host: 'evil.example' },
    ]) {
      assert.equal(await putWith(headers, { manualHold: true }), 403, JSON.stringify(headers))
    }
    assert.equal((await request()).manualHold, false)
    agents.push({ sessionId: 'controlled-agent', status: 'running' })
    state = await request()
    assert.equal(state.runningAgents, 1)
    assert.equal(state.active, true)
    assert.equal(state.helperState, 'on')
    agents.length = 0
    assert.ok((await request()).graceRemainingMs > 0)
    await new Promise(r => setTimeout(r, 1200))
    assert.equal((await request()).helperState, 'off')
    const detach = ctx.jobs.attachController('keep-awake-test')
    let finish
    const done = new Promise(r => { finish = r })
    ctx.jobs.start({ kind: 'command', label: 'controlled background job', run: () => ({ done, cancel() { finish({ status: 'killed' }) } }) })
    assert.equal((await request()).liveJobs, 1)
    finish({ status: 'completed' })
    await new Promise(r => setTimeout(r, 10))
    assert.equal((await request()).liveJobs, 0)
    detach()
    scheduled.push({ status: 'active', scheduledAt: '2030-01-01T00:00:00Z' }, { status: 'paused' })
    state = await request({ scheduleHold: true })
    assert.equal(state.pendingSchedules, 1)
    assert.equal(state.nextDueAt, Date.parse('2030-01-01T00:00:00Z'))
    assert.equal(state.active, true)
    await request({ enabled: false })
    assert.equal((await request()).helperState, 'off')
    await ctx.fiber.dispose()
    ctx = undefined
    assert.equal(routes.size, 0)
    ctx = await start()
    state = await request()
    assert.equal(state.enabled, false)
    assert.equal(state.preventDisplaySleep, true)
    assert.equal(state.scheduleHold, true)
    state = await request({ enabled: true, manualHold: true })
    const helperPid = state.helperPid
    assert.equal(typeof helperPid, 'number')
    await ctx.fiber.dispose()
    ctx = undefined
    await new Promise(r => setTimeout(r, 100))
    assert.throws(() => process.kill(helperPid, 0), { code: 'ESRCH' })
    assert.equal(routes.size, 0)
    hasSchedule = false
    ctx = await start()
    assert.equal((await request()).scheduleService, false)
  } catch (error) {
    console.error(error)
    throw error
  } finally {
    await ctx?.fiber.dispose()
    server.closeAllConnections()
    await new Promise(r => server.close(r))
    await rm(dir, { recursive: true, force: true })
  }
})
