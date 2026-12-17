import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'

// Bring up a separate Studio so a test never takes over the user's editor.
async function freePort() {
  const probe = createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const {port} = probe.address()
  probe.close()
  await once(probe, 'close')
  return port
}

async function waitUntil(test, message) {
  const end = Date.now() + 30000
  while (Date.now() < end) {
    if (await test()) return
    await delay(200)
  }
  throw Error(message)
}

export async function checkLive({studio, workspace, motion, call, example}) {
  const port = await freePort(), origin = 'http://127.0.0.1:' + port
  const child = spawn(process.execPath, ['serve.mjs', '--port', String(port)], {
    cwd: studio, env: {...process.env, MOTIONBRICKS_HOME: workspace},
    stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true
  })
  let log = '', browser
  child.stdout.on('data', bytes => {log += bytes})
  try {
    await waitUntil(() => {
      if (child.exitCode !== null) throw Error('Studio exited unexpectedly. ' + log)
      return log.includes(origin)
    }, 'Studio did not start.')
    browser = await chromium.launch({
      ...process.env.CHROMIUM_PATH ? {executablePath: process.env.CHROMIUM_PATH} : {channel: 'chromium'},
      args: ['--enable-gpu']
    })
    const page = await browser.newPage({viewport: {width: 1400, height: 850}})
    const errors = [], fetched = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', req => {
      const url = new URL(req.url())
      if (url.pathname.includes('/web/model/') && req.method() === 'GET') fetched.push(url.pathname)
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) errors.push(url.href)
    })
    await page.goto(origin)
    await page.waitForFunction(() => document.body.dataset.ready === 'true')
    await waitUntil(async () => (await call('studio_status')).connected, 'No Studio tab connected.')
    // The user should be able to paste either configuration from Agents and
    // pause remote control without losing access to headless editing.
    await page.locator('#agents').click()
    const setup = page.locator('#panel pre')
    assert.match(await setup.textContent(), /\[mcp_servers\.motionbricks\]/)
    await page.getByRole('button', {name: 'MCP JSON'}).click()
    const {motionbricks} = JSON.parse(await setup.textContent()).mcpServers
    assert.equal(motionbricks.command, 'node')
    assert.equal(resolve(motionbricks.args[0]), resolve(studio, 'mcp.mjs'))
    assert.equal(resolve(motionbricks.env.MOTIONBRICKS_HOME), workspace)
    const control = page.getByLabel('Allow live control in this tab')
    await control.uncheck()
    await waitUntil(async () => !(await call('studio_status')).connected, 'Studio did not revoke control.')
    await call('capture_view', {}, {fail: true})
    await call('inspect_motion', {id: motion, joints: ['Head']})
    await control.check()
    await page.locator('#close').click()
    await waitUntil(async () => (await call('studio_status')).connected, 'Studio did not reconnect.')
    const captures = []
    for (const [view, frame] of [['front', 0], ['side', 30]]) {
      const state = await call('preview_motion', {id: motion, view, frame, playing: false, skeleton: view === 'side'})
      assert.equal(state.id, motion)
      assert.equal(state.frame, frame)
      assert.equal(state.playing, false)
      assert.equal(state.view, view)
      const png = await call('capture_view', {}, {image: true})
      assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a')
      assert.ok(png.readUInt32BE(16) > 100 && png.readUInt32BE(20) > 100)
      captures.push(png)
    }
    assert.ok(!captures[0].equals(captures[1]))
    const {left} = await example()
    await waitUntil(async () => (await call('studio_status')).active?.id === left, 'Studio did not switch to the mirror.')
    assert.equal(await page.locator('#title').textContent(), 'Signal left')
    assert.equal(await page.locator('#play').getAttribute('aria-label'), 'Pause')
    assert.equal(fetched.filter(p => p.endsWith('.bin')).length, 0, 'Preview should work without loading weights')
    const transition = await call('generate_transition', {name: 'Rise into reach', from: 'idle', to: 'reach', fromFrame: 0, toFrame: 49})
    const gait = await call('generate_gait', {name: 'Easy walk', preset: 'gait_forward_walk', values: [90, 100, 1, 1, 0, 95]})
    for (const saved of [transition, gait]) {
      assert.ok(saved.frames > 4)
      const details = await call('inspect_motion', {id: saved.id, frame: saved.frames - 1, joints: ['Hips']})
      assert.equal(details.frames, saved.frames)
    }
    // Validate actual endpoints after saving and reloading the model output.
    for (const [id, frame, generatedFrame] of [['idle', 0, 0], ['reach', 49, transition.frames - 1]]) {
      const joints = ['Head', 'RightHand']
      const expected = await call('inspect_motion', {id, frame, joints})
      const saved = await call('inspect_motion', {id: transition.id, frame: generatedFrame, joints})
      expected.joints.forEach((joint, i) => {
        assert.ok(joint.local.every((n, k) => Math.abs(n - saved.joints[i].local[k]) < .00001))
      })
    }
    await call('export_pack', {name: 'Live motions', ids: [transition.id, gait.id], format: 'zip'})
    assert.ok(fetched.some(p => p.endsWith('/soma_f16.bin')))
    assert.deepEqual(errors, [])
    await page.close()
    await waitUntil(async () => !(await call('studio_status')).connected, 'Closed Studio tab stayed connected.')
    await call('capture_view', {}, {fail: true})
    console.log('MCP live passed playback, PNG captures, SOMA transition (' + transition.frames + ' frames), gait (' + gait.frames + ' frames) and ZIP export.')
  } finally {
    await browser?.close()
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
  }
}
