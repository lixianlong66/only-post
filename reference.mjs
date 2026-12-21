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
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'mock-local' }] }))
  if (req.url === '/api/chat') {
    server.lastNamingRequest = { headers: req.headers, body: JSON.parse(data) }
    return res.end(
      JSON.stringify({
        message: { content: JSON.stringify({ names: ['tenantKey', 'tenant_key'] }) },
      }),
    )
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
                'target/' + expression + '.png',
                Buffer.from(v.result.data, 'base64'),
              )
            if (v.result.exceptionDetails)
              throw Error(v.result.exceptionDetails.exception.description)
            return v.result.result.value
          }
        }
      }
      run.command = async (method, params) => {
        const id = ++seq
        socket.send(JSON.stringify({ id, method, params }))
        for (;;) {
          const [msg] = await once(socket, 'message')
          const v = JSON.parse(msg.data)
          if (v.id !== id) continue
          if (v.error) throw Error(v.error.message)
          return v.result
        }
      }
      run.dropFile = async (files, x = 640, y = 375) => {
        for (const type of ['dragEnter', 'dragOver', 'drop']) {
          const id = ++seq
          socket.send(
            JSON.stringify({
              id,
              method: 'Input.dispatchDragEvent',
              params: {
                type,
                x,
                y,
                data: { items: [], files, dragOperationsMask: 1 },
              },
            }),
          )
          for (;;) {
            const [msg] = await once(socket, 'message')
            const reply = JSON.parse(msg.data)
            if (reply.id !== id) continue
            if (reply.error) throw Error(reply.error.message)
            break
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
// Reproduce the two reference states in an isolated profile. No requests to business systems.
const fixture = 'RBAC 字典项标签管理与查询'
try {
  cfg = await start()
  const ui = await connect()
  const perform = async (text) => ui(text)
  for (const name of [
    'getList-查询系统字典项',
    'getListByType-按类型查询',
    'getTagList-查询候选标签',
    'updateTags-修改字典标签',
    'save-新增字典项',
  ]) {
    await call('create_request', {
      name,
      group: '默认分组',
      url: '/rbac/service/sysDictService/' + name.split('-')[0] + '/0',
      method: 'POST',
      headers: 'Content-Type: application/json\nCookie: local=example',
      body: JSON.stringify({ keyword: '生产' }, null, 2),
      extra: {
        module: fixture,
        after: 'token=data.token',
        bodyType: 'JSON',
        cases: [{ name: '成功' }],
      },
    })
  }
  await pause(250)
  await perform(
    "cfg.env='';document.querySelectorAll('.endpoint')[2].click();[...tabs].filter(x=>x!==t).forEach(x=>close(x));edit();note('')",
  )
  await pause(220)
  console.log(
    await ui(
      "['rail','list','tabs','panels','bodyKinds','bodyBar','body','resize','bottom','note'].map(id=>{let e=document.getElementById(id),r=e.getBoundingClientRect();return [id,r.x,r.y,r.width,r.height,e.scrollWidth]})",
    ),
  )
  assert.ok(
    await ui(
      "document.getElementById('bodyKinds').scrollWidth<=document.getElementById('bodyKinds').clientWidth",
    ),
  )
  await ui('screenshot-body')
  await ui("document.getElementById('add').click()")
  await pause(160)
  await ui('screenshot-menu')
  const actions = await ui(
    "Array.from(document.querySelectorAll('#menu [data-action]'),el=>el.dataset.action)",
  )
  assert.equal(actions.length, 13)
  const pick = async (name) =>
    ui(
      "document.getElementById('add').click();document.querySelector('[data-action=\"" +
        name +
        '"]\').click()',
    )
  for (const name of [
    'WebSocket',
    'Socket.IO',
    'MCP',
    '更多...',
    '数据模型',
    'Markdown',
    '接口目录',
    '模块',
    'AI 自动维护接口和测试',
    '导入',
    '导入 cURL',
  ]) {
    await pick(name)
    await pause(50)
    assert.equal(await ui("document.getElementById('dialog').open"), true, name)
    if (name === '数据模型' || name === 'Markdown') {
      await ui(
        "document.getElementById('resourceName').value='新资源';document.getElementById('confirm').click()",
      )
    } else if (name === '模块') {
      await ui(
        "document.getElementById('answer').value='新模块';document.getElementById('confirm').click()",
      )
    } else await ui("document.getElementById('cancel').click()")
  }
  if (process.argv.includes('--protocols'))
    await (await import('./protocol-test.mjs')).verifyProtocols(ui, pick)
  assert.equal(await ui('cfg.resources.length'), 2)
  await ui(
    "document.querySelector('[data-kind=组件库]').click();[...document.querySelectorAll('.emptyAdd')].find(x=>x.textContent.includes('组件库')).click();document.getElementById('resourceName').value='请求头模板';document.getElementById('confirm').click()",
  )
  assert.equal(await ui('cfg.resources.length'), 3)
  await ui(
    "document.querySelector('.bodyMime').click();document.getElementById('bodyMimeInput').value='application/problem+json';document.getElementById('confirm').click()",
  )
  assert.equal(await ui('bodyContentType(t.data)'), 'application/problem+json')
  await ui("document.querySelector('.bodyDynamic').click()")
  assert.ok(await ui("document.getElementById('menu').textContent.includes('时间戳')"))
  await ui(
    "hideMenu();document.querySelector('.bodyFmt').click();document.querySelector('.bodyWrap').click()",
  )
  assert.equal(await ui('JSON.parse(t.data.body).keyword'), '生产')
  await ui("document.querySelector('.bodyGen').click()")
  assert.equal(await ui('JSON.parse(t.data.body).id'), 1)
  await pick('HTTP 接口')
  assert.equal(await ui('t.mode'), '修改接口')
  await pick('快捷请求')
  assert.equal(await ui('t.data.extra.quick'), true)
  await ui(
    "document.getElementById('name').value='快捷测试';document.getElementById('name').dispatchEvent(new Event('input'));document.getElementById('url').value='/quick';document.getElementById('url').dispatchEvent(new Event('input'));document.getElementById('save').click()",
  )
  await pause(220)
  assert.ok(await ui("db.some(r=>r.extra?.quick&&r.name==='快捷测试')"))
  await pick('导入 cURL')
  await ui(
    "document.getElementById('curlInput').value='curl -X PUT http://localhost:8080/demo';document.getElementById('confirm').click()",
  )
  assert.equal(await ui('t.data.method'), 'PUT')
  await ui("document.querySelector('#modes button:last-child').click()")
  assert.ok(await ui("!!document.getElementById('mockRun')"))
  await ui("document.getElementById('mockRun').click()")
  assert.equal(await ui('t.result.status'), '200')
  const directory = process.argv.includes('--directory')
  if (directory) await ui('saveSidebar(316)')
  const fields = process.argv.includes('--fields')
  if (fields) await (await import('./field-test.mjs')).verifyFields({ ui, call, dir, server })
  await stop()
  cfg = await start()
  const ui2 = await connect()
  if (directory) {
    assert.equal(await ui2("document.querySelector('aside').offsetWidth"), 316)
    await ui2("divider.dispatchEvent(new MouseEvent('dblclick'))")
  }
  if (fields) await (await import('./field-test.mjs')).verifyRestart(ui2)
  assert.ok(
    await ui2(
      "cfg.modules.includes('新模块') && cfg.resources.filter(x=>x.module!=='DropModule').length===3 && db.some(r=>r.extra.quick)",
    ),
  )
  if (process.argv.includes('--directory'))
    await (await import('./directory-test.mjs')).verifyDirectory(ui2, call, dir)
  if (process.argv.includes('--projects')) {
    const test = await import('./project-test.mjs')
    await test.verifyProjects({ ui: ui2, call, dir, file, cfg })
    await stop()
    cfg = await start()
    await test.verifyProjectRestart(await connect(), call, cfg)
  }
  console.log(
    'PASS: two reference states, 13 create actions, body toolbar, module resources, quick save, cURL, Mock panel, restart',
  )
} finally {
  await stop()
  server.close()
}
