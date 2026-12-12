import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
const localRequire = createRequire(new URL('./target/protocol-test/package.json', import.meta.url))
export async function verifyProtocols(ui, pick) {
  const { WebSocketServer } = localRequire('ws')
  const { Server } = localRequire('socket.io')
  let log = []
  const srv = createServer(async (req, res) => {
    let body = ''
    for await (const b of req) body += b
    const v = JSON.parse(body)
    log.push([v.method, req.headers['mcp-session-id']])
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Mcp-Session-Id', 'loopback')
    if (v.method === 'notifications/initialized') {
      res.writeHead(202)
      res.end()
      return
    }
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: v.id,
        result:
          v.method === 'initialize'
            ? {
                protocolVersion: '2025-03-26',
                capabilities: {},
                serverInfo: { name: 'sample', version: '1' },
              }
            : { tools: [{ name: 'local-test-tool' }] },
      }),
    )
  })
  const socketServer = new Server(srv, { transports: ['websocket'] })
  socketServer.on('connection', (s) => s.on('check', (x) => s.emit('seen', x)))
  const ws = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  ws.on('connection', (s) => s.on('message', (d) => s.send('ack:' + d.toString())))
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  try {
    for (const name of ['WebSocket', 'Socket.IO', 'MCP']) {
      await pick(name)
      let url =
        name === 'WebSocket'
          ? 'ws://127.0.0.1:' + ws.address().port
          : 'http://127.0.0.1:' + srv.address().port
      await ui(
        "document.getElementById('protoUrl').value='" +
          url +
          "';document.getElementById('protoConnect').click()",
      )
      for (let i = 0; i < 40; i++) {
        await pause(75)
        if (await ui("!document.getElementById('confirm').disabled")) break
      }
      assert.ok(
        await ui("!document.getElementById('confirm').disabled"),
        await ui("document.getElementById('protoLog').textContent"),
      )
      if (name === 'Socket.IO') await ui("document.getElementById('protoEvent').value='check'")
      await ui(
        "document.getElementById('protoMessage').value=" +
          JSON.stringify(name === 'MCP' ? '{"method":"tools/list"}' : '"ping"') +
          ";document.getElementById('confirm').click()",
      )
      await pause(350)
      const text = await ui("document.getElementById('protoLog').textContent")
      assert.ok(
        text.includes(name === 'WebSocket' ? 'ack:' : name === 'Socket.IO' ? 'seen' : 'local-test-tool'),
        text,
      )
      await ui("document.getElementById('cancel').click()")
      await pause(120)
      console.log('PASS loopback ' + name)
    }
    assert.deepEqual(log, [
      ['initialize', undefined],
      ['notifications/initialized', 'loopback'],
      ['tools/list', 'loopback'],
    ])
  } finally {
    ws.clients.forEach((s) => s.terminate())
    ws.close()
    socketServer.close()
    srv.close()
  }
}
