// Resolve cURL arguments locally. Never evaluate shell syntax or read @files.
function parseCurlRequest(source) {
  const input = source.trim().replace(/[\\^]\r?\n\s*/g, ' ')
  let args = [],
    word = '',
    quote = '',
    started = false
  for (let i = 0; i < input.length; i++) {
    const c = input[i]
    if (!quote && /\s/.test(c)) {
      if (started) args.push(word)
      word = ''
      started = false
      continue
    }
    started = true
    if (c === quote) {
      quote = ''
      continue
    }
    if (!quote && (c === "'" || c === '"')) {
      quote = c
      continue
    }
    if (c === '\\' && quote !== "'" && (!quote || /["\\$\x60]/.test(input[i + 1] || ''))) {
      if (++i >= input.length) throw Error('命令末尾存在不完整的转义')
      word += input[i]
    } else word += c
  }
  if (quote) throw Error('请补全引号')
  if (started) args.push(word)
  if (!/^curl(?:\.exe)?$/i.test(args.shift())) throw Error('请粘贴以 curl 开头的命令')
  const headers = [],
    data = []
  let url = '',
    method = '',
    asQuery = false,
    json = false
  while (args.length) {
    let arg = args.shift()
    const pair = arg.match(/^(--[\w-]+)=(.*)$/s) || arg.match(/^(-[XHdbA])(.+)$/s)
    if (pair) {
      arg = pair[1]
      args.unshift(pair[2])
    }
    const next = () => {
      if (!args.length) throw Error('缺少 ' + arg + ' 的值')
      return args.shift()
    }
    if (
      [
        '--silent',
        '--compressed',
        '--include',
        '-s',
        '-sS',
        '-i',
        '--show-error',
        '--globoff',
        '-g',
      ].includes(arg)
    )
      continue
    if (arg === '--request' || arg === '-X') method = next().toUpperCase()
    else if (arg === '--head' || arg === '-I') method = 'HEAD'
    else if (arg === '-G' || arg === '--get') asQuery = true
    else if (arg === '--header' || arg === '-H') {
      const h = next()
      if (!h.includes(':') || h.trimStart().startsWith('@')) throw Error('仅支持直接填写的请求头')
      headers.push(h)
    } else if (arg === '-A' || arg === '--user-agent') headers.push('User-Agent: ' + next())
    else if (arg === '-b' || arg === '--cookie') {
      const cookie = next()
      if (!cookie.includes('=')) throw Error('不读取外部 Cookie 文件')
      headers.push('Cookie: ' + cookie)
    } else if (
      ['-d', '--data', '--data-raw', '--data-binary', '--json', '--data-urlencode'].includes(arg)
    ) {
      const body = next()
      if (arg !== '--data-raw' && body.startsWith('@')) throw Error('不读取外部数据文件')
      if (arg === '--json') json = true
      const eq = body.indexOf('=')
      data.push(
        arg !== '--data-urlencode'
          ? body
          : body.slice(0, eq + 1) + encodeURIComponent(body.slice(eq + 1)),
      )
    } else {
      if (arg.startsWith('-') && arg !== '--url') throw Error('暂不支持选项 ' + arg)
      if (url) throw Error('一次只能导入一个 HTTP 请求')
      url = arg === '--url' ? next() : arg
    }
  }
  if (!/^(https?:\/\/|\{\{)/i.test(url)) throw Error('请提供 HTTP(S) 请求地址')
  let body = data.join('&')
  if (asQuery && data.length) {
    url += (url.includes('?') ? '&' : '?') + body
    body = ''
  }
  if (!method) method = data.length && !asQuery ? 'POST' : 'GET'
  if (!/^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)$/.test(method))
    throw Error('暂不支持方法 ' + method)
  if (json && !headers.some((h) => /^accept:/i.test(h))) headers.push('Accept: application/json')
  if (!asQuery && data.length && !headers.some((h) => /^content-type:/i.test(h)))
    headers.push(
      'Content-Type: ' + (json ? 'application/json' : 'application/x-www-form-urlencoded'),
    )
  return {
    name: url.split('?')[0].split('/').filter(Boolean).pop() || '导入请求',
    method,
    url,
    headers: headers.join('\n'),
    body,
  }
}

function importCurl() {
  modal(
    '导入 cURL',
    '<div class="protocol"><p>粘贴一条命令，解析为可编辑的请求草稿。不会执行命令或自动发送。</p>' +
      area('curlInput', '', 11) +
      '</div>',
    () => {
      openRow(parseCurlRequest(val('curlInput')))
      edit()
    },
    '打开草稿',
  )
  $('curlInput').placeholder =
    'curl -X POST https://example.org/api -H "Content-Type: application/json"'
  $('curlInput').focus()
}

function normalizeImportedRequests(source) {
  if (Array.isArray(source)) return source
  const rows = []
  if (source?.paths && (source.openapi || source.swagger)) {
    // Only resolve references in the input document, never fetch linked documents.
    function deref(o) {
      if (!o?.$ref?.startsWith('#/')) return o || {}
      return (
        o.$ref
          .slice(2)
          .split('/')
          .reduce((v, part) => {
            let k = part.replaceAll('~1', '/').replaceAll('~0', '~')
            return v && Object.hasOwn(v, k) ? v[k] : undefined
          }, source) || {}
      )
    }
    function example(schema, depth = 0) {
      if (depth > 6) return null
      const s = deref(schema)
      if (s.example !== undefined) return s.example
      if (s.default !== undefined) return s.default
      if (s.enum?.length) return s.enum[0]
      if (s.properties)
        return Object.fromEntries(
          Object.entries(s.properties).map(([k, x]) => [k, example(x, depth + 1)]),
        )
      if (s.type === 'array') return [example(s.items, depth + 1)]
      if (s.type === 'boolean') return false
      if (['integer', 'number'].includes(s.type)) return 0
      return ''
    }
    for (const [path, item] of Object.entries(source.paths)) {
      for (const [verb, op] of Object.entries(item)) {
        if (!['get', 'post', 'delete', 'head', 'options', 'patch', 'put'].includes(verb)) continue
        const method = verb.toUpperCase(),
          name = op.summary || op.operationId || method + ' ' + path
        let base =
          op.servers?.[0]?.url ||
          item.servers?.[0]?.url ||
          source.servers?.[0]?.url ||
          source.basePath ||
          ''
        if (source.swagger && source.host)
          base = (source.schemes?.[0] || 'https') + '://' + source.host + base
        const q = new URLSearchParams(),
          h = [],
          paths = [],
          params = []
        const content = deref(op.requestBody).content
        let body = ''
        if (content) {
          const mime = content['application/json'] ? 'application/json' : Object.keys(content)[0]
          if (mime) {
            const data = content[mime]
            const value =
              data.example ?? Object.values(data.examples || {})[0]?.value ?? example(data.schema)
            body =
              typeof value === 'string' && !mime.includes('json')
                ? value
                : JSON.stringify(value, null, 2)
            h.push('Content-Type: ' + mime)
          }
        }
        for (const raw of [...(item.parameters || []), ...(op.parameters || [])]) {
          const p = deref(raw),
            v = p.example ?? example(p.schema || p)
          if (p.in === 'body') {
            body = JSON.stringify(v, null, 2)
            h.push('Content-Type: application/json')
            continue
          }
          const title = { header: 'Header', path: 'Path', query: 'Query' }[p.in]
          if (!title || !p.name) continue
          params.push([
            title + ':' + p.name,
            { type: p.schema?.type || p.type || 'string', desc: p.description || '' },
          ])
          if (p.in === 'path') paths.push([p.name, String(v)])
          if (p.in === 'header') h.push(p.name + ': ' + v)
          if (p.in === 'query') q.set(p.name, String(v))
        }
        const expected = Object.keys(op.responses || {}).find((k) => /^2\d\d$/.test(k)) || '200'
        const sample = deref(op.responses?.[expected]).content?.['application/json']?.example
        rows.push({
          name,
          group: op.tags?.[0] || source.info?.title || 'OpenAPI',
          method,
          url: base.replace(/\/$/, '') + path + (q.size ? '?' + q : ''),
          headers: h.join('\n'),
          body,
          extra: {
            description: op.description || '',
            expected,
            example: sample === undefined ? '' : JSON.stringify(sample, null, 2),
            params: Object.fromEntries(params),
            path: Object.fromEntries(paths),
          },
        })
      }
    }
  } else if (Array.isArray(source?.item)) {
    function walk(list, folder, depth = 0) {
      if (depth > 50) throw Error('目录层级过深')
      for (const item of list) {
        if (Array.isArray(item.item)) {
          walk(item.item, [...folder, item.name], depth + 1)
          continue
        }
        const req = item.request
        if (!req) continue
        const url =
          typeof req === 'string' ? req : typeof req.url === 'string' ? req.url : req.url?.raw
        if (!url) continue
        const headers = (req.header || [])
          .filter((x) => !x.disabled)
          .map((x) => x.key + ': ' + x.value)
        let body = req.body?.raw || ''
        if (req.body?.mode === 'urlencoded') {
          body = new URLSearchParams(
            req.body.urlencoded.filter((x) => !x.disabled).map((x) => [x.key, x.value]),
          ).toString()
          if (!headers.some((h) => /^content-type:/i.test(h)))
            headers.push('Content-Type: application/x-www-form-urlencoded')
        }
        if (
          req.body?.options?.raw?.language === 'json' &&
          !headers.some((h) => /^content-type:/i.test(h))
        )
          headers.push('Content-Type: application/json')
        rows.push({
          name: item.name || url,
          group: folder.join('/'),
          method: req.method || 'GET',
          url: url.replace(/\/:([\w-]+)(?=[/?#]|$)/g, '/{$1}'),
          headers: headers.join('\n'),
          body,
          extra: {
            description: typeof req.description === 'string' ? req.description : '',
            path: Object.fromEntries((req.url?.variable || []).map((x) => [x.key, x.value || ''])),
          },
        })
      }
    }
    walk(source.item, [source.info?.name || 'Postman'])
  }
  if (!rows.length)
    throw Error(
      '未找到可导入的接口。支持 Only Post 数组、OpenAPI 3、Swagger 2 或 Postman Collection v2 JSON。',
    )
  return rows
}

function importCenter(target) {
  const module = target?.module,
    folder = target?.folder
  const destination = module ? [module, folder].filter(Boolean).join(' / ') : ''
  modal(
    destination ? '导入接口 · ' + destination : '导入接口',
    '<div class="protocol"><section><input hidden type="file" id="apiFile" accept=".json,application/json"><button type="button" id="pickImport" class="box">选择文件</button><span class="space"></span><button type="button" id="toCurl" class="box">导入 cURL</button></section><p>OpenAPI 3.1 JSON 可同步模型、引用和接口。OpenAPI 3.0、Swagger 2、Postman 和 Only Post JSON 按普通请求导入。</p><div class="pair"><label>目标模块</label><input id="specModule" value="' +
      esc(module || currentModule()) +
      '" list="specModules"><datalist id="specModules">' +
      options(moduleNames()) +
      '</datalist></div><p class="err" id="specError"></p>' +
      area('apiInput', '', 10) +
      '</div>',
    () => {
      const source = JSON.parse(val('apiInput').replace(/^\uFEFF/, ''))
      if (String(source.openapi).startsWith('3.1.')) {
        previewOpenapi(source, module || val('specModule').trim() || currentModule(), folder)
        return false
      }
      const rows = normalizeImportedRequests(source)
      if (module)
        for (const r of rows) {
          if (folder) r.group = folder
          r.extra = { ...r.extra, module, quick: false }
        }
      importData()
      $('backup').value = JSON.stringify(rows, null, 2)
      $('heading').textContent =
        '确认导入 · ' + rows.length + ' 个接口' + (destination ? ' → ' + destination : '')
      return false
    },
    '预览并检查',
  )
  if (module) {
    $('specModule').readOnly = true
    $('toCurl').hidden = true
  }
  const input = $('apiInput')
  input.placeholder = '拖入 JSON 文件，或在这里粘贴 JSON'
  $('pickImport').onclick = () => $('apiFile').click()
  $('apiFile').onchange = (e) => {
    const files = Array.from(e.target.files)
    e.target.value = ''
    if (files.length) readImportFiles(files, input)
  }
  $('toCurl').onclick = importCurl
  bindImportInput(input)
}

function bindImportInput(input) {
  const status = document.createElement('div')
  status.className = 'importStatus'
  status.id = 'importStatus'
  status.setAttribute('role', 'status')
  input.before(status)
  input.classList.add('importArea')
  const hint = () => {
    status.textContent = '可拖入一个 JSON 文件 · 最大 16 MiB'
    status.classList.remove('err')
  }
  input.oninput = hint
  hint()
}

async function readImportFiles(files, input) {
  const status = $('importStatus'),
    button = $('confirm')
  const file = files[0]
  if (!input || !status || button.disabled) return
  const prior = input.value
  button.disabled = true
  status.classList.remove('err')
  try {
    if (files.length !== 1) throw Error('一次只能导入一个文件')
    if (!/\.json$/i.test(file.name) && file.type !== 'application/json')
      throw Error('请拖入 JSON 文件')
    if (file.size > 16 * 1024 * 1024) throw Error('文件超过 16 MiB，请拆分后再导入')
    status.textContent = '正在读取 ' + file.name
    let text
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    } catch {
      throw Error('无法读取文件，请检查文件权限和 UTF-8 编码')
    }
    if (!input.isConnected || !$('dialog').open) return
    if (input.value !== prior) throw Error('内容已编辑，未覆盖当前输入')
    let data
    try {
      data = JSON.parse(text)
    } catch {
      throw Error('无法解析 JSON，请检查文件格式或 UTF-8 编码')
    }
    if (input.id === 'backup' && !Array.isArray(data))
      throw Error('此处需要 Only Post 接口数组，其他格式请用 Ctrl + O')
    if (!data || typeof data !== 'object') throw Error('请选择包含接口定义的 JSON 对象或数组')
    input.value = text
    input.scrollTop = 0
    status.textContent = file.name + ' · ' + Math.ceil(file.size / 1024) + ' KiB'
    if (input.id === 'backup') $('heading').textContent = '确认导入 · ' + data.length + ' 个接口'
    if ($('specError')) $('specError').textContent = ''
  } catch (error) {
    status.classList.add('err')
    status.textContent = error.message
  } finally {
    if (input.isConnected) button.disabled = false
  }
}

// Keep HTML drag-and-drop for the request tree. Only intercept OS file transfers.
function importDrag(e) {
  if (!e.dataTransfer?.types.includes('Files')) return
  e.preventDefault()
  e.stopPropagation()
  const dialog = $('dialog')
  const input = dialog.open ? dialog.querySelector('.importArea') : null
  const allowed = !projectBusy && (!dialog.open || (input && !$('confirm').disabled))
  if (e.type === 'drop') {
    clearImportDrag()
    if (!allowed) return
    if (!dialog.open && !$('projectHome').hidden)
      return projectDialog(null, Array.from(e.dataTransfer.files))
    if (!dialog.open) {
      hideMenu()
      importCenter()
    }
    readImportFiles(Array.from(e.dataTransfer.files), input || $('apiInput'))
  } else {
    e.dataTransfer.dropEffect = allowed ? 'copy' : 'none'
    document.body.classList.toggle('dropImport', !!allowed)
  }
}
function clearImportDrag() {
  document.body.classList.remove('dropImport')
}
for (const event of ['dragenter', 'dragover', 'drop'])
  window.addEventListener(event, importDrag, true)
window.addEventListener(
  'dragleave',
  (e) => {
    if (!e.relatedTarget) clearImportDrag()
  },
  true,
)
window.addEventListener('dragend', clearImportDrag)
window.addEventListener('blur', clearImportDrag)

let connectionsLoaded = false
function protocolNew(kind) {
  const types = ['WebSocket', 'Socket.IO', 'MCP', 'SSE']
  if (!types.includes(kind)) {
    modal('更多请求类型', '<div class="protocol" id="protoTypes"></div>', null, '关闭')
    for (const k of [...types, 'GraphQL', '导入 cURL']) {
      btn(
        $('protoTypes'),
        icon('send') + k,
        () => {
          if (k === '导入 cURL') return importCurl()
          if (k === 'GraphQL') {
            $('dialog').close()
            openRow({
              name: 'GraphQL',
              method: 'POST',
              headers: 'Content-Type: application/json',
              body: JSON.stringify({ query: 'query { __typename }', variables: {} }, null, 2),
              extra: { bodyType: 'GraphQL' },
            })
            edit()
            return
          }
          protocolNew(k)
        },
        'box',
      )
    }
    return
  }
  if (!connectionsLoaded)
    return loadDomain('connections', () => {
      connectionsLoaded = true
      protocolNew(kind)
    })
  const socketIO = kind === 'Socket.IO',
    rpc = kind === 'MCP',
    events = kind === 'SSE'
  const hint = {
    WebSocket: 'ws://localhost:8080/ws',
    'Socket.IO': 'http://localhost:3000/socket.io/',
    MCP: 'http://localhost:8080/mcp',
    SSE: 'http://localhost:8080/events',
  }[kind]
  const info = {
    WebSocket: '发送文本消息，支持 ws 和 wss。关闭面板时断开连接。',
    'Socket.IO': 'Engine.IO v4 · WebSocket 文本传输。填写服务根地址或传输路径，事件参数使用 JSON。',
    MCP: '调试 HTTP MCP 服务。先初始化会话，再列出工具或发送 JSON-RPC。此面板不会启用 AI 控制。',
    SSE: '订阅默认 message 事件。仅支持允许当前 WebView 来源访问的服务。',
  }[kind]
  const presets = {
    初始化: 'initialize',
    列出工具: 'tools/list',
    调用工具: 'tools/call',
    列出资源: 'resources/list',
    列出提示词: 'prompts/list',
    自定义: '',
  }
  let channel = null,
    session = '',
    counter = 0,
    generation = 0,
    ready = false,
    busy = false
  let namespace = '/',
    connectedUrl = '',
    selected = null
  let template =
    '<div class="protocol"><section><select id="protoPick"></select><input id="protoName" placeholder="连接名称"><button type="button" id="protoSave" class="box">保存</button><button type="button" id="protoDelete">删除</button></section>' +
    '<section><input id="protoUrl" placeholder="' +
    hint +
    '"><button type="button" id="protoConnect" class="primary">' +
    (rpc ? '初始化' : '连接') +
    '</button><button type="button" id="protoStop" class="box">断开</button></section><p>' +
    info +
    '</p>'
  if (socketIO)
    template +=
      '<section>命名空间<input id="protoSpace" value="/">事件<input id="protoEvent" value="message"></section>'
  if (rpc)
    template +=
      '<section>请求<select id="protoMethod">' +
      options(Object.keys(presets), '列出工具') +
      '</select><input id="protoAuth" type="password" autocomplete="off" placeholder="可选 Bearer Token（不保存）"></section>'
  if (!events) template += area('protoMessage', rpc ? '' : socketIO ? '{}' : '', 5)
  template +=
    '<section><b>消息记录</b><div class="space"></div><button type="button" id="protoClear">清空</button></section><pre id="protoLog" aria-live="polite"></pre></div>'
  modal(
    kind + ' 调试',
    template,
    () => {
      if (events) return true
      try {
        sendMessage()
      } catch (error) {
        log(error.message)
      }
      return false
    },
    events ? '关闭' : '发送',
  )
  const output = $('protoLog')
  function log(message) {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    output.textContent = (output.textContent + '[' + time + '] ' + message + '\n').slice(-128000)
    output.scrollTop = output.scrollHeight
  }
  function sync() {
    if (!output.isConnected) return
    $('protoConnect').disabled = busy || !!channel || ready
    $('protoStop').disabled = !ready && !channel && !busy
    for (const id of ['protoUrl', 'protoSpace', 'protoAuth'])
      if ($(id)) $(id).disabled = !!channel || busy || ready
    $('confirm').disabled = !events && (!ready || busy)
    $('protoDelete').disabled = !selected
  }
  function stop() {
    generation++
    if (channel) channel.close()
    channel = null
    ready = false
    busy = false
    session = ''
    sync()
  }
  const closeHandler = () => {
    stop()
    if (output.isConnected) $('confirm').disabled = false
  }
  $('dialog').addEventListener('close', closeHandler, { once: true })
  function list() {
    const pick = $('protoPick')
    pick.replaceChildren(new Option('＋ 新建连接', ''))
    cfg.connections.forEach((item, i) => {
      if (item.kind === kind) pick.add(new Option(item.name, String(i)))
    })
    pick.value = selected ? String(cfg.connections.indexOf(selected)) : ''
    sync()
  }
  function load() {
    stop()
    output.textContent = ''
    $('protoName').value = selected?.name || ''
    $('protoUrl').value = selected?.url || ''
    if (socketIO) {
      $('protoSpace').value = selected?.space || '/'
      $('protoEvent').value = selected?.event || 'message'
    }
    if (rpc) $('protoAuth').value = ''
    if ($('protoMessage')) $('protoMessage').value = selected?.message ?? (socketIO ? '{}' : '')
    if (rpc) {
      $('protoMethod').value = selected?.method || '列出工具'
      if (!selected) fillRpc()
    }
    list()
  }
  $('protoPick').onchange = () => {
    selected = val('protoPick') === '' ? null : cfg.connections[Number(val('protoPick'))]
    load()
  }
  click('protoSave', () => {
    const url = val('protoUrl').trim(),
      name = val('protoName').trim() || url
    if (!url) return log('请先填写连接地址')
    const data = { kind, url, name }
    if (socketIO) Object.assign(data, { event: val('protoEvent'), space: val('protoSpace') })
    if (rpc) data.method = val('protoMethod')
    if (!events) data.message = val('protoMessage')
    if (selected) Object.assign(selected, data)
    else {
      selected = data
      cfg.connections.push(selected)
    }
    $('protoName').value = name
    persist('connections')
    list()
    log('已保存到本地 · ' + name)
  })
  click('protoDelete', () => {
    if (!selected || !confirm('删除此连接定义？')) return
    cfg.connections.splice(cfg.connections.indexOf(selected), 1)
    selected = null
    persist('connections')
    load()
  })
  click('protoClear', () => {
    output.textContent = ''
  })
  click('protoStop', () => {
    stop()
    log('已断开')
  })
  function initParams() {
    return {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'Only Post', version: '1.0' },
    }
  }
  function fillRpc() {
    const method = presets[val('protoMethod')]
    const params =
      method === 'initialize'
        ? initParams()
        : method === 'tools/call'
          ? { name: '', arguments: {} }
          : {}
    $('protoMessage').value = JSON.stringify({ method, params }, null, 2)
  }
  if (rpc) $('protoMethod').onchange = fillRpc
  let version = '2025-03-26'
  function requestRpc(method, params = {}, notification = false) {
    if (typeof method !== 'string' || !method.trim()) throw Error('请填写 JSON-RPC 方法')
    const msg = { jsonrpc: '2.0', method, params }
    if (!notification) msg.id = ++counter
    const headers = [
      'Content-Type: application/json',
      'Accept: application/json, text/event-stream',
    ]
    if (session) headers.push('Mcp-Session-Id: ' + session)
    if (method !== 'initialize') headers.push('MCP-Protocol-Version: ' + version)
    if (val('protoAuth')) headers.push('Authorization: Bearer ' + val('protoAuth'))
    const id = generation
    busy = true
    sync()
    log('→ ' + JSON.stringify(msg))
    call(
      'send_request',
      { url: connectedUrl, method: 'POST', body: JSON.stringify(msg), headers: headers.join('\n') },
      (r) => {
        if (id !== generation || !output.isConnected) return
        busy = false
        try {
          if (r.error) throw Error(r.error)
          log('← HTTP ' + r.status + ' ' + r.body)
          if (!/^2/.test(r.status)) throw Error('请求失败')
          if (method === 'initialize') {
            const payload = r.body.trim().startsWith('{')
              ? JSON.parse(r.body)
              : r.body
                  .split(/\r?\n/)
                  .filter((l) => l.startsWith('data:'))
                  .map((l) => JSON.parse(l.slice(5)))
                  .find((o) => o.id === msg.id)
            if (!payload?.result) throw Error('未收到初始化结果')
            session = r.headers.match(/^mcp-session-id:\s*([^\r\n]+)/im)?.[1].trim() || ''
            version = String(payload.result.protocolVersion || '2025-03-26').replace(/[\r\n]/g, '')
            requestRpc('notifications/initialized', {}, true)
          } else if (notification) {
            ready = true
            log('会话已就绪')
            if (val('protoMethod') === '初始化') {
              $('protoMethod').value = '列出工具'
              fillRpc()
            }
          }
        } catch (error) {
          log(error.message)
        }
        sync()
      },
    )
  }
  function sendMessage() {
    if (!ready || busy) return
    const body = val('protoMessage')
    if (rpc) {
      const request = JSON.parse(body)
      requestRpc(request.method, request.params)
      return
    }
    let data = body
    if (socketIO) {
      if (!val('protoEvent').trim()) throw Error('请填写事件名')
      data =
        '42' +
        (namespace === '/' ? '' : namespace + ',') +
        JSON.stringify([val('protoEvent'), JSON.parse(body)])
    }
    channel.send(data)
    log('→ ' + data)
  }
  function connect() {
    const address = val('protoUrl')
      .trim()
      .replace(/\{\{([^{}]+)\}\}/g, (_, key) => {
        if (!Object.hasOwn(env().vars, key.trim())) throw Error('未找到环境变量 ' + key)
        return env().vars[key.trim()]
      })
    const url = new URL(address)
    if (!/^https?:$/.test(url.protocol) && (!/^wss?:$/.test(url.protocol) || rpc || events))
      throw Error('不支持此协议')
    log('正在连接…')
    if (rpc) {
      connectedUrl = url.href
      requestRpc('initialize', initParams())
      return
    }
    if (events) {
      const stream = new EventSource(url.href)
      channel = stream
      stream.onopen = () => {
        if (stream === channel) {
          ready = true
          sync()
          log('已连接')
        }
      }
      stream.onmessage = (e) => {
        if (stream === channel) log('← ' + e.data)
      }
      stream.onerror = () => {
        if (stream === channel) {
          stop()
          log('订阅中断，请检查地址和跨域设置')
        }
      }
      sync()
      return
    }
    if (socketIO) {
      if (url.pathname === '/') url.pathname = '/socket.io/'
      url.searchParams.set('EIO', '4')
      url.searchParams.set('transport', 'websocket')
      namespace = val('protoSpace').trim() || '/'
      if (!namespace.startsWith('/') || namespace.includes(','))
        throw Error('命名空间须以 / 开头且不含逗号')
    }
    if (url.protocol === 'https:') url.protocol = 'wss:'
    if (url.protocol === 'http:') url.protocol = 'ws:'
    const ws = new WebSocket(url.href)
    channel = ws
    sync()
    ws.onopen = () => {
      if (ws === channel) {
        ready = !socketIO
        sync()
        log('WebSocket 已连接')
      }
    }
    ws.onmessage = (e) => {
      if (ws !== channel) return
      if (typeof e.data !== 'string') return log('← 二进制 · ' + e.data.size + ' B')
      const packet = e.data
      if (socketIO) {
        if (packet.startsWith('2')) {
          ws.send('3' + packet.slice(1))
          return
        }
        if (packet.startsWith('0')) ws.send(namespace === '/' ? '40' : '40' + namespace + ',')
        if (packet.startsWith('40')) {
          ready = true
          sync()
          log('命名空间已连接')
        }
        if (packet.startsWith('44') || packet.startsWith('41')) stop()
      }
      log('← ' + packet)
    }
    ws.onclose = (e) => {
      if (channel === ws) {
        stop()
        log('连接关闭 · ' + e.code + ' ' + e.reason)
      }
    }
    ws.onerror = () => {
      if (channel === ws) log('连接错误，请检查地址和服务状态')
    }
  }
  click('protoConnect', () => {
    try {
      connect()
    } catch (error) {
      stop()
      log(error.message)
    }
  })
  load()
}
