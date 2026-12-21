import { spawn } from 'node:child_process'
import { writeFileSync, mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { mkdirSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const exe = resolve(process.argv[2])
const label = process.argv[3]
assert.match(label, /^(old|new|trial)$/)
mkdirSync('target/baseline', { recursive: true })
const samples = Number(process.argv[4] || 20)
for (const count of [1000, 10000]) {
  const dir = mkdtempSync(join(tmpdir(), 'onlypost-'))
  const file = join(dir, 'OnlyPost', 'agent.json')
  let app
  async function start() {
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
    for (let i = 0; i < 600; i++) {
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
    for (let i = 0; i < 600; i++) {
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
        if (await run('typeof receive==="function" && t?.data?.id==="r0"')) return run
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

  const root = join(dir, 'OnlyPost')
  mkdirSync(root)
  const requests = Array.from({ length: count }, (_, i) => ({
    id: 'r' + i,
    name: '请求 ' + i,
    group: '目录/' + Math.floor(i / 100),
    method: 'POST',
    url: '/demo/' + i,
    headers: 'Content-Type: application/json',
    body: JSON.stringify({ data: 'a'.repeat(i % 10 ? 20 : 4096) }),
    extra: {
      module: 'M' + Math.floor(i / 1000),
      bodyModel: 'DTO',
      cases: [{ name: 'default', query: 'a=1' }],
    },
  }))
  const resources = Array.from({ length: count / 1000 }, (_, i) => ({
    module: 'M' + i,
    name: 'DTO',
    kind: '数据模型',
    content: '{"type":"object"}',
  }))
  const input = JSON.stringify({ requests, settings: { resources } })
  writeFileSync(join(root, 'workspace-v2.json'), input)
  const out = {
    label,
    count,
    bytes: Buffer.byteLength(input),
    startup: [],
    list: [],
    get: [],
    update: [],
    batch: [],
  }
  function counters() {
    return JSON.parse(
      execFileSync('python', ['perf-counters.py', String(app.pid)], { encoding: 'utf8' }),
    )
  }
  const now = () => performance.now()
  try {
    if (process.argv.includes('--switch')) {
      cfg = await start()
      const run = await connect()
      async function waitFor(condition) {
        for (let i = 0; i < 500; i++) {
          if (await run(condition)) return
          await pause(10)
        }
        throw Error('switch timeout: ' + condition)
      }
      await waitFor('!pending.size')
      await run(
        "showProjects();$('newProject').click();$('projectName').value='Empty';$('confirm').click()",
      )
      await waitFor("projects[0].name==='Empty' && !db.length && $('projectHome').hidden")
      const times = { count, toPopulated: [], toEmpty: [] }
      for (let i = 0; i < samples; i++) {
        for (const populated of [true, false]) {
          await run('showProjects()')
          const t0 = now()
          await run("document.querySelectorAll('.openProject')[1].click()")
          await waitFor(
            populated
              ? "projects[0].id==='default' && t?.data.id==='r0' && db.length===" +
                  count +
                  ' && !pending.size'
              : "projects[0].name==='Empty' && !t?.data.id && !db.length && !pending.size",
          )
          times[populated ? 'toPopulated' : 'toEmpty'].push(+(now() - t0).toFixed(2))
        }
      }
      assert.ok(!existsSync(join(root, 'projects.db')) && !existsSync(join(root, 'projects')))
      writeFileSync('target/' + label + count + '-switch.json', JSON.stringify(times))
      console.log('PASS project switching', times)
      continue
    }
    if (process.argv.includes('--writes')) {
      cfg = await start()
      await connect()
      const size = (f) => (existsSync(join(root, f)) ? statSync(join(root, f)).size : 0)
      const walBefore = size('only-post.db-wal')
      const mainBefore = size('only-post.db')
      let jsonWrites = 0
      for (let i = 0; i < samples; i++) {
        const name = 'edited' + i
        await call('update_request', { id: 'r1', name })
        if (label === 'old') {
          const file = readFileSync(join(root, 'workspace-v2.json'))
          assert.equal(JSON.parse(file).requests[0].name, name)
          jsonWrites += file.length
        }
      }
      const walGrowth = size('only-post.db-wal') - walBefore
      const mainGrowth = size('only-post.db') - mainBefore
      if (label !== 'old')
        assert.equal(readFileSync(join(root, 'workspace-v2.json'), 'utf8'), input)
      const usage = { label, count, samples, jsonWrites, walGrowth, mainGrowth }
      writeFileSync('target/' + label + count + '-writes.json', JSON.stringify(usage))
      console.log(usage)
      continue
    }
    let ui
    for (let k = 0; k < 4; k++) {
      const t0 = now()
      cfg = await start()
      ui = await connect()
      out.startup.push(Math.round(now() - t0))
      if (k < 3) await stop()
    }
    console.log(label, count, 'startup', out.startup)
    const catalog = await call('')
    assert.equal(catalog.length, 42)
    const record = { catalog, row: await call('get_request', { id: 'r1' }) }
    await ui(
      'window.bytes=0;window.messages=0;window.originalReceive=receive;receive=(m,...rest)=>{bytes+=new TextEncoder().encode(JSON.stringify(m)).length;messages++;originalReceive(m,...rest)}',
    )
    const elapsed = async (key, fn, n = samples) => {
      await pause(250)
      await ui('bytes=0;messages=0')
      let before = counters()
      for (let i = 0; i < n; i++) {
        let start = now()
        await fn(i)
        out[key].push(+(now() - start).toFixed(2))
        if (label === 'old') {
          for (
            let j = 0;
            j < 500 && (await ui('messages')) < (i + 1) * (key === 'batch' ? 2 : 1);
            j++
          )
            await pause(20)
        }
      }
      await pause(300)
      const after = counters()
      out[key + 'Cost'] = {
        ipc: await ui('bytes'),
        messages: await ui('messages'),
        written: after.write - before.write,
        ...after,
      }
      console.log(label, count, key, out[key], out[key + 'Cost'])
    }
    await elapsed('list', async () => assert.equal((await call('list_requests')).length, count))
    await elapsed('get', async (i) =>
      assert.equal((await call('get_request', { id: 'r' + i })).id, 'r' + i),
    )
    await elapsed('update', (i) => call('update_request', { id: 'r1', name: 'edited' + i }))
    record.edited = await call('get_request', { id: 'r1' })
    await elapsed(
      'batch',
      async (i) => {
        const document = { openapi: '3.1.0', info: { title: 'batch', version: '1' }, paths: {} }
        for (let j = 0; j < 100; j++)
          document.paths['/demo/' + j] = {
            post: {
              operationId: 'p' + j,
              summary: 'v' + i + '_' + j,
              responses: { 200: { description: 'ok' } },
            },
          }
        const { previewId } = await call('preview_changes', { document, module: 'M0' })
        await call('apply_changes', { previewId })
      },
      5,
    )
    record.doc = await call('export_openapi', { module: 'M0' })
    const base = 'target/baseline/check-' + count + '.json'
    if (label === 'old') writeFileSync(base, JSON.stringify(record))
    else assert.deepEqual(record, JSON.parse(readFileSync(base)))
    out.sizes = Object.fromEntries(
      ['only-post.db', 'only-post.db-wal', 'workspace-v2.json'].map((f) => [
        f,
        existsSync(join(root, f)) ? statSync(join(root, f)).size : 0,
      ]),
    )
    writeFileSync('target/' + label + count + '.json', JSON.stringify(out))
  } finally {
    await stop()
  }
}
