import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdtemp, readFile, realpath, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename, dirname, join, resolve, sep} from 'node:path'
import {parseArgs, promisify} from 'node:util'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {readPack} from '../pack.mjs'

const {values: {live}} = parseArgs({options: {live: {type: 'boolean'}}})
const studio = resolve(import.meta.dirname, '..')
const skel = JSON.parse(await readFile(join(studio, '../playground/data/soma_skeleton.json'), 'utf8'))
const temp = await realpath(tmpdir())
const workspace = await mkdtemp(join(temp, 'motionbricks-mcp-'))
const transport = new StdioClientTransport({
  command: process.execPath, args: [join(studio, 'mcp.mjs')],
  // Run outside the repository to exercise editor/host launchers.
  cwd: temp, env: {MOTIONBRICKS_HOME: workspace}, stderr: 'pipe'
})
const client = new Client({name: 'motionbricks-test', version: '1.0.0'})
const errors = []
client.onerror = e => errors.push(e.message)
transport.stderr.on('data', data => process.stderr.write(data))

async function call(name, args = {}, {fail = false, image = false} = {}) {
  const response = await client.callTool({name, arguments: args}, undefined, {timeout: 180000})
  if (fail) {
    assert.equal(response.isError, true, 'Expected rejection for ' + name + ' ' + JSON.stringify(args).slice(0, 120))
    assert.ok(response.content[0]?.text)
    return
  }
  assert.ok(!response.isError, name + ' failed. ' + response.content[0]?.text)
  const data = response.structuredContent
  if (image) {
    const png = response.content.find(item => item.type === 'image')
    assert.equal(png?.mimeType, 'image/png')
    assert.ok(!JSON.stringify(data).includes('iVBORw0KGgo'))
    return Buffer.from(png.data, 'base64')
  }
  assert.deepEqual(JSON.parse(response.content[0].text), data)
  return data
}

async function discover() {
  assert.equal(client.getServerVersion().name, 'motionbricks-studio')
  assert.match(client.getInstructions(), /list_motions/)
  const {tools} = await client.listTools()
  assert.deepEqual(tools.map(t => t.name).sort(), [
    'studio_status', 'list_motions', 'describe_rig', 'inspect_motion', 'create_pose', 'create_motion',
    'compose_motion', 'export_pack', 'preview_motion', 'capture_view', 'generate_gait', 'generate_transition'
  ].sort())
  for (const t of tools) {
    assert.equal(t.inputSchema.type, 'object')
    assert.equal(t.inputSchema.additionalProperties, false)
    assert.equal(t.annotations.openWorldHint, false)
    assert.ok(t.title && t.description)
  }
  const {resources} = await client.listResources()
  assert.deepEqual(resources.map(r => r.name).sort(), ['library', 'rig', 'status'])
  for (const {uri} of resources) {
    const {contents: [content]} = await client.readResource({uri})
    assert.equal(content.uri, uri)
    assert.equal(content.mimeType, 'application/json')
    assert.ok(JSON.parse(content.text))
  }
  const {prompts} = await client.listPrompts()
  assert.deepEqual(prompts.map(p => p.name).sort(), ['motion_pack', 'pose_study'])
  for (const {name} of prompts) {
    const {messages} = await client.getPrompt({name, arguments: {brief: 'Quiet turn'}})
    assert.match(messages[0].content.text, /Quiet turn/)
    assert.equal(messages[0].role, 'user')
  }
}

async function invalidInputs() {
  const before = await call('list_motions')
  for (const [name, args] of [
    ['studio_status', {unsupported: true}],
    ['list_motions', {query: 'x'.repeat(129)}],
    ['inspect_motion', {id: '../private'}],
    ['inspect_motion', {id: 'idle', frame: -1}],
    ['inspect_motion', {id: 'missing-motion'}],
    ['create_pose', {name: 'Bad root', root: [0, 0, 3]}],
    ['create_pose', {name: 'Missing angle', rotations: [{joint: 'Head'}]}],
    ['create_pose', {name: 'Unknown joint', rotations: [{joint: 'NotAJoint', x: 5}]}],
    ['create_pose', {name: 'Unknown axis', rotations: [{joint: 'Head', x: 10, a: 2}]}],
    ['create_motion', {name: 'Bad keys', base: 'idle', keyframes: [{frame: 0}, {frame: 0}]}],
    ['create_motion', {name: 'Too fast', base: 'walk', speed: 4}],
    ['compose_motion', {name: 'Bad range', segments: [{id: 'idle', from: 3, to: 1}]}],
    ['preview_motion', {id: 'idle', view: 'unknown'}],
    ['preview_motion', {id: 'idle'}],
    ['capture_view', {}],
    ['capture_view', {path: './arbitrary.png'}],
    ['generate_transition', {name: 'Bad source', from: 'idle', to: 'wave', fromFrame: 601}],
    ['generate_gait', {name: 'Bad pace', preset: 'gait_forward_walk', values: [12, 100, 0, 0, 0, 100]}],
    ['export_pack', {name: 'Bad format', ids: ['idle', 'walk'], format: 'bvh'}],
    ['export_pack', {name: '../escaped', ids: ['idle']}],
    ['export_pack', {name: 'Unsafe path', ids: ['idle'], path: '../../outside'}]
  ]) await call(name, args, {fail: true})
  assert.deepEqual(await call('list_motions'), before)
}

async function editAndExport() {
  assert.equal((await call('studio_status')).connected, false)
  assert.match(JSON.stringify(await call('describe_rig')), /LeftHandIndex2/)
  assert.match(JSON.stringify(await call('list_motions', {query: 'walk'})), /walk/)
  const {id: pose} = await call('create_pose', {
    name: 'Look out', base: 'idle', frame: 0, rotations: [{joint: 'Head', x: 12}]
  })
  assert.ok(pose)
  const {id: motion} = await call('create_motion', {
    name: 'Look around', base: pose, duration: 2, loop: false,
    keyframes: [{frame: 0}, {frame: 30, rotations: [{joint: 'Head', x: -22}]}, {frame: 60}]
  })
  assert.ok(motion)
  const frame = n => call('inspect_motion', {id: motion, frame: n, joints: ['Head'], jointAxes: true})
  const first = await frame(0), mid = await frame(30), end = await frame(60)
  assert.equal(first.frames, 61)
  assert.equal(first.joints.length, 1)
  const {x, y, z} = first.joints[0].worldAxes
  for (const axis of [x, y, z]) assert.ok(Math.abs(Math.hypot(...axis) - 1) < .00002)
  assert.ok(x[2] > .9 && y[1] > 0 && mid.joints[0].worldAxes.y[1] < 0, 'Head should turn from left to right about local X')
  assert.notDeepEqual(first.joints[0].local, mid.joints[0].local)
  assert.deepEqual(first.joints[0].local, end.joints[0].local)
  const {id: sequence} = await call('compose_motion', {
    name: 'Look twice', segments: [{id: motion}, {id: motion, from: 0, to: 30, transition: .2}]
  })
  assert.ok(sequence)
  const library = await client.readResource({uri: 'motionbricks://studio/library'})
  for (const id of [pose, motion, sequence]) assert.ok(library.contents[0].text.includes(JSON.stringify(id)))
  for (const format of ['zip', 'json', 'glb', 'bvh']) {
    const ids = format === 'bvh' ? [motion] : [pose, motion, sequence]
    const {path} = await call('export_pack', {name: 'Look ' + format, ids, format})
    assert.ok((await realpath(path)).startsWith(workspace + sep))
    const bytes = await readFile(path)
    assert.ok(bytes.length > 100)
    const clips = await readPack(skel, bytes, format)
    assert.equal(clips.length, ids.length)
    assert.equal(clips[ids.indexOf(motion)].frames.length, 61)
  }
  return motion
}

// A second MCP client creates both clips while the first remains active.
// Read its exports and compare mirrored fingertip positions through the API.
async function example() {
  const args = [join(studio, 'mcp/example.mjs'), ...(live ? ['--live'] : [])]
  const {stdout} = await promisify(execFile)(process.execPath, args, {
    cwd: temp, env: {...process.env, MOTIONBRICKS_HOME: workspace}, windowsHide: true, timeout: 60000
  })
  const {right, left, frames, path} = JSON.parse(stdout)
  const {motions} = await call('list_motions', {query: 'Signal'})
  assert.deepEqual(new Set(motions.map(m => m.id)), new Set([right, left]))
  assert.ok((await realpath(path)).startsWith(workspace + sep))
  const pair = await readPack(skel, await readFile(path), 'zip')
  assert.equal(pair.length, 2)
  for (const clip of pair) {
    assert.equal(clip.frames.length, frames)
    assert.deepEqual(clip.frames[0], clip.frames.at(-1))
  }
  for (const frame of [25, 37, 53]) {
    const tip = async (id, side) => {
      const data = await call('inspect_motion', {id, frame, joints: [side + 'HandIndexEnd']})
      return data.joints[0].world
    }
    const [x, y, z] = await tip(right, 'Right')
    const [a, b, c] = await tip(left, 'Left')
    assert.ok(Math.hypot(x - a, y + b, z - c) < .001)
  }
  console.log('Second MCP client created and exported the mirrored Signal pair' + (live ? ' with live playback.' : '.'))
  return {right, left}
}

try {
  await client.connect(transport)
  await discover()
  await invalidInputs()
  const motion = await editAndExport()
  console.log('MCP stdio passed discovery, resources, prompts, validation, editing, composition and four export formats.')
  if (live) {
    const {checkLive} = await import('./live.mjs')
    await checkLive({studio, workspace, motion, call, example})
  } else await example()
  assert.deepEqual(errors, [])
} finally {
  await client.close()
  const dir = await realpath(workspace)
  assert.equal(dirname(dir), temp)
  assert.match(basename(dir), /^motionbricks-mcp-[a-zA-Z0-9]{6}$/)
  await rm(dir, {recursive: true, force: true})
}
