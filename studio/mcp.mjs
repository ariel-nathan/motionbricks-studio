#!/usr/bin/env node
// The optional SDK lives in its own package so the editor stays dependency-free.
try {
  const {start} = await import('./mcp/server.mjs')
  await start()
} catch (error) {
  if (error.code === 'ERR_MODULE_NOT_FOUND' && /@modelcontextprotocol|zod/.test(error.message)) {
    console.error('Install the Studio MCP adapter from the repository root with "npm --prefix studio/mcp ci".')
  } else {
    console.error(error.message)
  }
  process.exitCode = 1
}
