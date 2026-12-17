// A complete MCP session. No editor imports or direct workspace writes.
// "Make a two-beat greeting, mirror it and package both takes."
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'
import {signal} from './signal.mjs'

const {values: {live}} = parseArgs({options: {live: {type: 'boolean'}}})
const client = new Client({name: 'motionbricks-example', version: '1.0.0'})
const transport = new StdioClientTransport({
  command: process.execPath, args: [fileURLToPath(new URL('../mcp.mjs', import.meta.url))],
  env: process.env.MOTIONBRICKS_HOME ? {MOTIONBRICKS_HOME: process.env.MOTIONBRICKS_HOME} : {}
})
async function call(name, args = {}) {
  const r = await client.callTool({name, arguments: args})
  if (r.isError) throw Error(name + ' failed. ' + r.content[0].text)
  return r.structuredContent
}

async function preview(id) {
  await call('preview_motion', {id, view: 'front', playing: true, frame: 0, skeleton: false})
}

try {
  await client.connect(transport)
  if (live && !(await call('studio_status')).connected) throw Error('Open Studio with live control enabled or omit --live.')
  const right = await call('create_motion', signal)
  if (live) {
    await preview(right.id)
    await delay(right.duration * 1000)
  }
  const left = await call('create_motion', {name: 'Signal left', base: right.id, mirror: true})
  if (live) await preview(left.id)
  const pack = await call('export_pack', {name: 'Signal', ids: [right.id, left.id], format: 'zip'})
  console.log(JSON.stringify({right: right.id, left: left.id, frames: right.frames, path: pack.path}, null, 2))
} finally {
  await client.close()
}
