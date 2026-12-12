import { spawn } from 'node:child_process'
import { writeFileSync, mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
let dir = mkdtempSync(join(tmpdir(), 'onlypost-'))
let file = join(dir, 'OnlyPost', 'agent.json')
import { mkdirSync, readdirSync, copyFileSync } from 'node:fs'
let exe = resolve(process.argv[2])
const old = resolve(process.argv[3])
const root = join(dir, 'OnlyPost')
mkdirSync(root)
let app
async function start(interrupt = false) {
  app = spawn(exe, ['--enable-agent'], {
    cwd: dir,
    windowsHide: true,
    env: {
      ...process.env,
      LOCALAPPDATA: dir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0',
      WEBVIEW2_USER_DATA_FOLDER: join(dir, 'webview'),
    },
  })
  for (let i = 0; i < 1200; i++) {
    if (
      interrupt &&
      readdirSync(root).some((n) => n.startsWith('migration-') && n.endsWith('.tmp'))
    ) {
      await stop()
      return
    }
    if (app.signalCode || app.exitCode !== null) throw Error('app exit ' + app.exitCode)
    try {
      const cfg = JSON.parse(readFileSync(file))
      if (cfg.token !== globalThis.last) {
        globalThis.last = cfg.token
        return cfg
      }
    } catch {}
    await pause(interrupt ? 2 : 100)
  }
  throw Error('app start timeout')
}
async function connect(
  ready = 'typeof receive==="function" && document.getElementById("list").textContent.length>0',
) {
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
        socket.send(
          JSON.stringify({
            id: ++seq,
            method: 'Runtime.evaluate',
            params: { expression, returnByValue: true },
          }),
        )
        for (;;) {
          const [msg] = await once(socket, 'message')
          const v = JSON.parse(msg.data)
          if (v.id === seq) {
            if (v.result.exceptionDetails)
              throw Error(v.result.exceptionDetails.exception.description)
            return v.result.result.value
          }
        }
      }
      if (await run(ready)) return run
      socket.close()
    } catch {}
    await pause(100)
  }
  throw Error('WebView not ready')
}
async function stop() {
  if (app?.exitCode === null && !app.signalCode) {
    const exit = once(app, 'exit')
    app.kill()
    await exit
  }
}
let cfg
async function call(name, args = {}, expected = 200) {
  const r = await fetch(cfg.baseUrl + '/v1/tools' + (name ? '/' + name : ''), {
    headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' },
    ...(name ? { method: 'POST', body: JSON.stringify(args) } : {}),
  })
  const data = await r.json()
  assert.equal(r.status, expected, JSON.stringify(data))
  return name ? data.result : data.tools
}

async function until(ui, test) {
  for (let i = 0; i < 120; i++) {
    if (await ui(test)) return
    await pause(50)
  }
  throw Error('timeout: ' + test)
}
try {
  const path = join(root, 'workspace-v2.json')
  writeFileSync(path, '{')
  const failed = start().catch(() => {})
  const errorUI = await connect(
    'document.body.textContent.includes("workspace-v2.json") && document.body.textContent.includes("恢复备份") && !document.getElementById("list")',
  )
  assert.ok(await errorUI('document.body.innerText.includes("workspace-v2.json")'))
  assert.ok(!existsSync(file) && !existsSync(join(root, 'only-post.db')))
  await stop()
  await failed
  const requests = Array.from({ length: 10000 }, (_, i) => ({
    id: 'x' + i,
    method: 'POST',
    name: 'Sample' + i,
    url: '/test/' + i,
    group: 'dir' + Math.floor(i / 100),
    headers: 'X-Test: synthetic',
    body: 'body' + i,
    extra: { custom: true, cases: [{ name: 'a', body: 'case' + i }] },
  }))
  const initial = JSON.stringify({
    requests,
    settings: { unknown: { kept: true }, connections: [{ name: 'local' }] },
  })
  writeFileSync(path, initial)
  await start(true)
  assert.ok(!existsSync(join(root, 'only-post.db')))
  assert.equal(readFileSync(path, 'utf8'), initial)
  cfg = await start()
  const ui = await connect()
  await until(ui, 't?.data.id==="x0"')
  assert.equal((await call('list_requests')).length, 10000)
  assert.equal((await call('get_request', { id: 'x9999' })).body, 'body9999')
  console.log(
    'PASS: visible v2 error, no fallback, process killed during staged migration, restart with 10000 rows',
  )
  const duplicate = spawn(exe, [], {
    cwd: dir,
    windowsHide: true,
    env: { ...process.env, LOCALAPPDATA: dir, WEBVIEW2_USER_DATA_FOLDER: join(dir, 'duplicate') },
  })
  assert.equal((await once(duplicate, 'exit'))[0], 0)
  const response = await fetch(cfg.baseUrl + '/v1/tools/list_requests', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + cfg.token },
    body: ' '.repeat(8388609),
  })
  assert.equal(response.status, 413)
  await response.text()
  await ui("openRow(byId('x801'));openRow(byId('x802'))")
  await until(ui, 't.data.id==="x802"')
  assert.equal(await ui('t.data.body'), 'body802')
  await ui("t.data.body='unsaved';edit();window.confirm=()=>false")
  await call('update_request', { id: 'x802', name: 'new name' })
  await until(ui, 'byId("x802").name==="new name"')
  await ui('save()')
  assert.equal(await ui("t.dirty&&t.data.body==='unsaved'"), true)
  assert.equal((await call('get_request', { id: 'x802' })).body, 'body802')
  await ui("duplicate(byId('x803'))")
  await until(ui, 't.data.body==="body803"')
  assert.equal(await ui('t.data.extra.cases[0].body'), 'case803')
  await ui("moveRequest(byId('x804'),'Moved','Sub')")
  await until(ui, "byId('x804').group==='Sub'")
  const moved = await call('get_request', { id: 'x804' })
  assert.equal(moved.headers, 'X-Test: synthetic')
  assert.equal(moved.extra.custom, true)
  await ui("window.confirm=()=>true;remove(byId('x805'));switchSide('回收站')")
  await until(ui, "cfg.trash[0]?.body==='body805'")
  assert.equal(await ui('cfg.trash[0].extra.cases[0].body'), 'case805')
  await ui("switchSide('接口管理');star(byId('x804'))")
  console.log(
    'PASS: single instance, 8 MiB limit, rapid selection, dirty conflict, duplicate, move, recycle and star',
  )
  for (let i = 0; i < 100; i++) {
    const r = await call('update_request', { id: 'x807', name: 'v' + i })
    assert.equal(r.id, 'x807')
  }
  await until(ui, "byId('x807').name==='v99'")
  assert.equal(await ui('t.data.body'), 'body803')
  await ui("window.saved=null;call('backup_workspace',{},r=>window.saved=r)")
  await until(ui, '!!window.saved')
  const backed = await ui('window.saved.path')
  assert.ok(backed && backed.startsWith(root))
  const backup = join(backed, 'workspace-v2.json')
  const snapshot = JSON.parse(readFileSync(backup))
  assert.equal(snapshot.requests.length, 9999)
  assert.deepEqual(snapshot.settings.stars, ['x804'])
  assert.equal(snapshot.settings.trash[0].body, 'body805')
  assert.ok(snapshot.settings.unknown.kept)
  assert.deepEqual(readdirSync(backed).sort(), ['only-post.db', 'workspace-v2.json'])
  assert.equal(readFileSync(path, 'utf8'), initial)
  await stop()
  cfg = await start()
  assert.equal((await call('get_request', { id: 'x807' })).name, 'v99')
  await stop()
  for (const source of ['only-post.db', 'workspace-v2.json']) {
    dir = mkdtempSync(join(tmpdir(), 'onlypost-restore-'))
    file = join(dir, 'OnlyPost', 'agent.json')
    mkdirSync(join(dir, 'OnlyPost'))
    copyFileSync(join(backed, source), join(dir, 'OnlyPost', source))
    if (source.endsWith('json')) exe = old
    cfg = await start()
    assert.equal((await call('get_request', { id: 'x807' })).name, 'v99')
    assert.deepEqual(await call('get_request', { id: 'x804' }), moved)
    await call('get_request', { id: 'x805' }, 404)
    await stop()
  }
  console.log(
    'PASS: 100 individually acknowledged writes, restart, SQLite backup, restore and old EXE downgrade',
  )
} finally {
  await stop()
}
