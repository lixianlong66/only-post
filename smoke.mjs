import { spawn } from 'node:child_process'
import { writeFileSync, mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
const dir = mkdtempSync(join(tmpdir(), 'onlypost-'))
const file = join(dir, 'OnlyPost', 'agent.json')
const server = createServer(async (req, res) => {
  let data = ''
  for await (const b of req) data += b
  if (req.url === '/delayed') {
    server.emit('inFlight', res)
    return
  }
  if (req.url.startsWith('/api/users/'))
    res.end(
      JSON.stringify({
        code: 0,
        message: 'success',
        data: { id: 1001, name: '张明', enabled: true },
        path: req.url,
      }),
    )
  else res.end(JSON.stringify({ data, method: req.method, header: req.headers['x-test'] }))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const exe = resolve(process.argv[2] || 'target/debug/only-post.exe')
let app
async function start() {
  app = spawn(exe, [], {
    cwd: dir,
    windowsHide: true,
    env: {
      ...process.env,
      LOCALAPPDATA: dir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0',
      WEBVIEW2_USER_DATA_FOLDER: join(dir, 'webview'),
    },
  })
  for (let i = 0; i < 120; i++) {
    if (app.exitCode !== null) throw Error('app exit ' + app.exitCode)
    try {
      const cfg = JSON.parse(readFileSync(file))
      if (cfg.token !== globalThis.last) {
        globalThis.last = cfg.token
        return cfg
      }
    } catch {}
    await pause(100)
  }
  throw Error('app start timeout')
}
async function connect() {
  for (let i = 0; i < 100; i++) {
    try {
      const port = Number(
        readFileSync(join(dir, 'webview', 'EBWebView', 'DevToolsActivePort'), 'utf8').split(
          '\n',
        )[0],
      )
      const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
      const socket = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl)
      await once(socket, 'open')
      let seq = 0
      const run = async (expression) => {
        const capture = expression.startsWith('screenshot')
        socket.send(
          JSON.stringify({
            id: ++seq,
            method: capture ? 'Page.captureScreenshot' : 'Runtime.evaluate',
            params: capture ? { format: 'png' } : { expression, returnByValue: true },
          }),
        )
        for (;;) {
          const [msg] = await once(socket, 'message')
          const v = JSON.parse(msg.data)
          if (v.id === seq) {
            if (capture)
              return writeFileSync(
                expression === 'screenshot-agent' ? 'target/agent.png' : 'target/preview.png',
                Buffer.from(v.result.data, 'base64'),
              )
            if (v.result.exceptionDetails)
              throw Error(v.result.exceptionDetails.exception.description)
            return v.result.result.value
          }
        }
      }
      if (
        await run(
          'typeof receive==="function" && document.getElementById("list").textContent.length>0',
        )
      )
        return run
      socket.close()
    } catch {}
    await pause(100)
  }
  throw Error('WebView not ready')
}
async function stop() {
  if (app?.exitCode === null) {
    const exit = once(app, 'exit')
    app.kill()
    await exit
  }
}
let cfg
async function call(name, args = {}, expected = 200) {
  const r = await fetch(cfg.baseUrl + '/v1/tools' + (name ? '/' + name : ''), {
    headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' },
    ...(name ? { method: 'POST', body: JSON.stringify({ projectId: 'default', ...args }) } : {}),
  })
  const data = await r.json()
  assert.equal(r.status, expected, JSON.stringify(data))
  return name ? data.result : data.tools
}
try {
  cfg = await start()
  const ui = await connect()
  assert.equal(
    await ui("document.querySelector('#rail .logo svg').getBoundingClientRect().width"),
    40,
  )
  assert.equal(await ui("document.querySelectorAll('#rail .brand .monogram path').length"), 3)
  await ui("document.querySelector('#rail .brand').click()")
  const prompt = await ui("document.getElementById('agentPrompt').value")
  assert.ok(prompt.includes('OnlyPost\\agent.json') && !prompt.includes(cfg.token))
  for (const name of [
    'list_requests',
    'get_request',
    'update_request',
    'send_request',
    'preview_changes',
    'apply_changes',
  ])
    assert.ok(prompt.includes(name))
  await ui(
    `window.copiedText='';Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedText=text}}});document.getElementById('copyAgentPrompt').click()`,
  )
  assert.equal(await ui('window.copiedText'), prompt)
  await ui("delete navigator.clipboard;document.getElementById('confirm').click()")
  await pause(250)
  assert.equal(existsSync(file), false)
  await call('list_requests', {}, 401)
  assert.ok(await ui("document.getElementById('agentStatus').textContent.includes('已关闭')"))
  await ui('screenshot-agent')
  await ui("document.getElementById('confirm').click()")
  await pause(250)
  assert.ok(await ui("document.getElementById('agentStatus').textContent.includes('已开启')"))
  await ui("document.getElementById('cancel').click()")
  console.log('PASS: AI prompt content, clipboard handoff, status, revoke and re-enable')
  await call('list_requests', {}, 401)
  cfg = JSON.parse(readFileSync(file))
  globalThis.last = cfg.token
  assert.equal((await fetch(cfg.baseUrl + '/v1/tools')).status, 401)
  assert.ok((await call('')).length >= 40)
  await call('toggle', {}, 404)
  await call('create_request', { url: 'ftp://test' }, 400)
  const { id } = await call('create_request', {
    name: '测试',
    url: 'http://127.0.0.1:' + server.address().port + '/echo',
    method: 'POST',
    headers: 'X-Test: ok',
    body: '中文',
  })
  assert.equal((await call('list_requests')).length, 1)
  await pause(150)
  assert.equal(await ui("document.getElementById('name').value"), '测试')
  await ui(
    "const testInput=document.getElementById('name'); testInput.value='草稿';testInput.dispatchEvent(new Event('input'))",
  )
  await call('update_request', { id, name: '更新' })
  await pause(150)
  assert.equal(await ui('testInput.value'), '草稿')
  assert.ok(await ui("document.getElementById('list').textContent.includes('更新')"))
  console.log('PASS: WebView toggle, revocation, live updates and draft preservation')
  await stop()
  cfg = await start()
  assert.equal((await call('get_request', { id })).name, '更新')
  const ui2 = await connect()
  const out = await call('send_request', { id })
  assert.equal(out.status, '200')
  assert.deepEqual(JSON.parse(out.body), { data: '中文', method: 'POST', header: 'ok' })
  await pause(250)
  assert.ok(await ui2("document.getElementById('out').textContent.includes('中文')"))
  await ui2("document.getElementById('send').click()")
  await pause(450)
  assert.ok(
    await ui2(
      "document.getElementById('stats').textContent.includes('200') && !document.getElementById('send').disabled",
    ),
  )
  await ui2("document.getElementById('config').click()")
  await ui2(
    "document.getElementById('base').value='http://127.0.0.1:" +
      server.address().port +
      "'; document.getElementById('vars').value=JSON.stringify({tenant:'dev'}); document.getElementById('confirm').click()",
  )
  await pause(180)
  const more = []
  for (const [name, method, url, group] of [
    ['查询订单列表', 'GET', '/api/orders', '订单管理'],
    ['删除用户', 'DELETE', '/api/users/{id}', '用户管理'],
    ['修改用户信息', 'PUT', '/api/users/{id}', '用户管理'],
    ['创建用户', 'POST', '/api/users', '用户管理'],
    ['查询用户详情', 'GET', '/api/users/{id}?tenant={{tenant}}', '用户管理'],
  ]) {
    more.push(
      (
        await call('create_request', {
          name,
          method,
          url,
          group,
          headers: 'Accept: application/json',
          extra: {
            path: { id: '1001' },
            status: '已发布',
            params: {
              'Path:id': { type: 'integer', desc: '用户编号' },
              'Query:tenant': { desc: '租户标识' },
            },
            asserts: 'code=0',
            after: 'userId=data.id',
            cases: [
              {
                name: '正常查询',
                path: { id: '1001' },
                query: 'tenant=dev',
                body: '',
                headers: '',
              },
            ],
          },
        })
      ).id,
    )
  }
  await pause(150)
  const last = more.at(-1)
  const resp = await call('send_request', { id: last })
  assert.equal(JSON.parse(resp.body).path, '/api/users/1001?tenant=dev')
  await pause(200)
  await ui2("document.getElementById('send').click()")
  await pause(400)
  assert.equal(await ui2('env().vars.userId'), '1001')
  assert.equal(
    await ui2("document.getElementById('checks').textContent.includes('✓ code = 0')"),
    true,
  )
  await ui2('screenshot')
  await ui2(
    "const fill=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input'))}; const rowInputs=document.querySelectorAll('#detail table:first-of-type tbody tr:nth-child(2) input');fill(rowInputs[1],'q');fill(rowInputs[2],'a b')",
  )
  assert.ok(await ui2("document.getElementById('url').value.includes('q=a+b')"))
  await ui2(
    "document.getElementById('quick').click(); document.querySelector('#tabs .tab:nth-last-child(2)').click()",
  )
  assert.equal(await ui2("val('url').includes('q=a+b')"), true)
  await ui2(
    "t.result=null;document.getElementById('saveCase').click(); document.getElementById('confirm').click()",
  )
  await pause(250)
  assert.equal((await call('get_request', { id: last })).extra.cases.length, 2)
  await ui2("document.querySelector('#modes button:nth-child(3)').click()")
  assert.equal(
    await ui2("document.getElementById('editor').textContent.includes('请求参数')"),
    true,
  )
  await ui2(
    "document.querySelector('#modes button:nth-child(2)').click();fill(document.getElementById('description'),'按编号查询用户');document.getElementById('save').click()",
  )
  await pause(250)
  assert.equal((await call('get_request', { id: last })).extra.description, '按编号查询用户')
  console.log(
    'PASS: environment, relative URL, path, assertions, extraction, query, tabs, cases, docs and editing',
  )
  const delayed = await call('create_request', {
    name: 'delayed',
    url: 'http://127.0.0.1:' + server.address().port + '/delayed',
  })
  const waiting = once(server, 'inFlight')
  const job = call('send_request', delayed)
  const [res] = await waiting
  try {
    await call('update_request', { ...delayed, name: 'during network' })
    assert.equal((await call('get_request', delayed)).name, 'during network')
  } finally {
    res.end('done')
  }
  assert.equal((await job).body, 'done')
  await call('delete_request', delayed)
  await ui2('exportData()')
  await pause(250)
  const exported = await ui2("JSON.parse($('backup').value)")
  assert.ok(
    exported.some((r) => r.extra?.cases?.length === 2 && r.extra.description === '按编号查询用户'),
  )
  assert.ok(exported.some((r) => r.headers === 'X-Test: ok' && r.body === '中文'))
  await ui2(
    "$('dialog').close();runSuite();Array.from(document.querySelectorAll('#suite input')).at(-1).checked=true;$('confirm').click()",
  )
  await pause(650)
  assert.ok(await ui2("!!document.querySelector('#suiteResults .ok')"))
  await ui2("$('dialog').close()")
  console.log('PASS: writes during network I/O, full JSON export and suite execution')
  for (let key of more) await call('delete_request', { id: key })
  await call('delete_request', { id })
  await call('get_request', { id }, 404)
  assert.equal((await call('list_requests')).length, 0)
  console.log('PASS: auth, discovery, invalid input, CRUD, restart, HTTP echo, delete')
  if (process.argv.includes('--openapi')) {
    await (
      await import('./openapi-test.mjs')
    ).verifyOpenApi({ call, ui: ui2, port: server.address().port })
    await stop()
    cfg = await start()
    assert.ok((await call('export_openapi', { module: 'UI模块' })).components.schemas.UserDTO)
    console.log('PASS: OpenAPI restart')
  }
} finally {
  await stop()
  server.close()
}
