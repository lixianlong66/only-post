const $ = (id) => document.getElementById(id),
  esc = (v) =>
    String(v ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
const copy = structuredClone,
  options = (values, current) =>
    values
      .map((x) => '<option ' + (x === current ? 'selected' : '') + '>' + esc(x) + '</option>')
      .join('')
const paths = {
  api: 'M5 3h14v18H5z M9 8h6M9 12h6M9 16h3',
  folder: 'M2 6V4h8l2 3h10v13H2z',
  time: 'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v6l4 2',
  env: 'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5M12 12v10',
  star: 'M12 2l3 7 7 1-5 5 1 7-6-4-6 4 1-7-5-5 7-1z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6',
  filter: 'M3 4h18l-7 8v7l-4 2v-9z',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
  copy: 'M9 9h12v12H9zM5 15H3V3h12v2',
  case: 'M8 3h8M10 3v7L4 20q0 1 2 1h12q2 0 2-1l-6-10V3M8 15h8',
  send: 'M2 11l20-9-8 20-3-9zM11 13L22 2',
  code: 'M7 7l-5 5 5 5M17 7l5 5-5 5M14 3l-4 18',
}
const icon = (k) =>
  solidIcon(k) ||
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="' +
    paths[k] +
    '"/></svg>'
const click = (id, f) => ($(id).onclick = f),
  note = (s) => ($('note').textContent = s),
  val = (id) => $(id).value
function btn(el, label, fn, cls = '', title = '') {
  let b = document.createElement('button')
  b.type = 'button'
  b.innerHTML = label
  b.className = cls
  b.title = title
  b.onclick = (e) => {
    e.stopPropagation()
    hideMenu()
    fn(e)
  }
  el.append(b)
  return b
}
function hideMenu() {
  $('menu').className = ''
  $('menu').hidden = true
}
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#menu')) hideMenu()
})
function menu(e, items) {
  hideMenu()
  let m = $('menu')
  m.replaceChildren()
  m.hidden = false
  for (let [label, fn] of items) btn(m, esc(label), fn)
  let box = e.currentTarget.getBoundingClientRect()
  m.style.left = Math.max(0, Math.min(e.clientX || box.x, innerWidth - m.offsetWidth - 6)) + 'px'
  m.style.top =
    Math.max(0, Math.min(e.clientY || box.bottom, innerHeight - m.offsetHeight - 6)) + 'px'
}
function modal(title, html, fn, label = '确定') {
  $('heading').textContent = title
  $('fields').innerHTML = html
  $('confirm').disabled = false
  $('confirm').textContent = label
  $('dialog').showModal()
  $('form').onsubmit = (e) => {
    e.preventDefault()
    try {
      if (fn?.() !== false) $('dialog').close()
    } catch (err) {
      alert(err.message)
    }
  }
}
const field = (name, id, v = '', placeholder = '') =>
  '<label>' +
  name +
  '<input id="' +
  id +
  '" value="' +
  esc(v) +
  '" placeholder="' +
  esc(placeholder) +
  '"></label>'
const area = (id, v, rows = 7) =>
  '<textarea spellcheck="false" class="code" id="' +
  id +
  '" rows="' +
  rows +
  '">' +
  esc(v) +
  '</textarea>'
function ask(title, v, fn) {
  modal(title, field('名称', 'answer', v), () =>
    val('answer').trim() ? fn(val('answer').trim()) : false,
  )
  $('answer').select()
}
const defaults = {
  env: '开发环境',
  envs: [{ name: '开发环境', base: 'http://localhost:8080', vars: {} }],
  modules: ['默认模块'],
  resources: [],
  connections: [],
  moduleFolders: {},
  folders: [],
  stars: [],
  commonFields: [],
  history: [],
  trash: [],
  debug: true,
  check: true,
}
let cfg = copy(defaults),
  db = [],
  tabs = [],
  t,
  side = '接口管理',
  filter = '',
  fold = new Set(),
  casesOpen = new Set(),
  seq = 0,
  pending = new Map()
const byId = (id) => db.find((r) => r.id === id),
  env = () => cfg.envs.find((x) => x.name === cfg.env) || { base: '', vars: {} }
function call(name, args = {}, cb) {
  let ticket = ++seq
  if (cb) pending.set(ticket, cb)
  window.ipc.postMessage(JSON.stringify({ name, arguments: args, ticket, session: projectSession }))
}
const summaries = new WeakSet()
let selection = 0,
  revision = 0
const loadedModules = new Set()
function loadDomain(key, cb) {
  call('load_domain', { key }, (rows) => {
    if (rows.error) return
    cfg[key] = rows
    cb?.()
  })
}
function withResources(module, cb) {
  if (loadedModules.has(module) || !cfg.resources.some((x) => x.module === module)) return cb()
  call('load_domain', { key: 'resources', module }, (items) => {
    if (items.error) return
    let i = 0
    for (const item of cfg.resources) if (item.module === module) Object.assign(item, items[i++])
    loadedModules.add(module)
    cb()
  })
}
function persist(...keys) {
  const patch = Object.fromEntries(keys.map((key) => [key, cfg[key]]))
  savePatch(patch)
}
function savePatch(patch, module, done, generation = cfg._generation) {
  call('save_settings', { patch, module, _generation: generation }, (res) => {
    if (res.error) {
      call('bootstrap', {}, (data) => {
        if (data.error) return
        loadedModules.clear()
        connectionsLoaded = false
        Object.assign(cfg, copy(defaults), data.settings)
        db = data.rows
        for (const row of db) summaries.add(row)
        revision = data.rev
        if (side === '请求历史' || side === '回收站') switchSide(side)
        draw()
      })
    } else done?.()
  })
}
function detail(r, cb, fail) {
  if (!r) return fail?.({ error: '接口不存在' })
  if (!summaries.has(r)) return cb(r)
  call('detail', { id: r.id }, (res) => {
    if (res.error) return fail?.(res)
    if (byId(r.id)?.rev !== res.rev) return fail?.({ error: '接口已变化，请重试' })
    cb(res.row)
  })
}
function refreshTab(x) {
  const row = byId(x.data.id)
  if (!row || x.dirty || x.saving || row.rev === x.base) return
  detail(row, (full) => {
    if (
      !tabs.includes(x) ||
      x.dirty ||
      x.saving ||
      x.data.id !== row.id ||
      byId(row.id)?.rev !== row.rev
    )
      return
    delete x.Query
    delete x.Headers
    delete x.Cookies
    const busy = x.busy
    Object.assign(x, newTab(full, x.mode), { busy })
    if (!busy) x.result = x.actual = null
    if (x === t) draw()
    else drawTabs()
  })
}
function syncWorkspace(delta, name, ai, result, id) {
  if (delta.rev <= revision) return
  revision = delta.rev
  const { resources, resourceModule, ...settings } = delta.settings
  if (name !== 'save_settings') Object.assign(cfg, settings)
  if (resources) {
    if (name !== 'save_settings') {
      cfg.resources = cfg.resources
        .filter((item) => item.module !== resourceModule)
        .concat(resources)
      loadedModules.delete(resourceModule)
      for (const item of resources) loadedModules.delete(item.module)
    } else if (resourceModule) loadedModules.add(resourceModule)
  }
  for (const row of delta.rows) summaries.add(row)
  const touched = new Set(delta.rows.map((r) => r.id))
  if (delta.deleted) touched.add(delta.deleted)
  if (touched.size) {
    db = db
      .filter((r) => !touched.has(r.id))
      .concat(delta.rows)
      .sort((a, b) => a.pos - b.pos)
    for (const x of [...tabs]) {
      if (!touched.has(x.data.id)) continue
      if (x.data.id === delta.deleted) {
        if (x.dirty && ai) {
          x.data.id = ''
          x.base = null
        } else {
          tabs.splice(tabs.indexOf(x), 1)
          if (t === x) t = tabs.at(-1)
        }
      } else refreshTab(x)
    }
  }
  if (delta.snapshot && side === (delta.snapshot === 'trash' ? '回收站' : '请求历史'))
    loadDomain(delta.snapshot, tree)
  if ((name === 'save_settings' || name === 'push_history') && !touched.size) return
  if (delta.deleted) draw()
  else {
    tree()
    drawTabs()
    if ('env' in settings || 'envs' in settings) {
      $('env').innerHTML = options(
        ['请选择环境', ...cfg.envs.map((e) => e.name)],
        cfg.env || '请选择环境',
      )
      $('env').classList.toggle('unset', !cfg.env)
      $('env').title = env().base
      renderBase()
    }
  }
  if (!t?.dirty) {
    if (ai && (name === 'create_request' || name === 'update_request')) {
      const row = byId(result.id || id)
      if (row && (name === 'create_request' || !t?.data.id || t.data.id === row.id)) {
        if (tabs.length === 1 && !t?.data.id) tabs = []
        openRow(row)
      }
    } else if (name === 'apply_changes' || name === 'import_openapi') {
      const row = db.find((r) => moduleOf(r) === result.module)
      if (row) openRow(row, '接口')
    }
  }
}
function receive({ name, id, result: r, delta, ai, ticket, session }, enabled) {
  if (session && session !== projectSession) return
  $('ai').className = enabled ? 'live' : ''
  $('ai').textContent = 'AI 控制 · ' + (enabled ? '已开启' : '已关闭')
  if (delta) syncWorkspace(delta, name, ai, r, id)
  if (!ai) {
    const cb = pending.get(ticket)
    pending.delete(ticket)
    cb?.(r)
    if (r?.error) note(r.error)
    if (name === 'toggle')
      note(enabled ? 'Agent API 已开启 · %LOCALAPPDATA%\\OnlyPost\\agent.json' : '已关闭 AI 控制')
  } else if (enabled) note('AI · ' + (r?.error || name) + ' ' + (t?.dirty ? '已保留草稿' : ''))
  if ((name === 'run_case' || (ai && name === 'send_request')) && !r.error) {
    const show = (x) => {
      if (!x || x.busy || x.data.id !== id) return
      x.actual = null
      x.result = r
      x.output = 'Body'
      x.assertions =
        name === 'run_case' ? (r.passed ? ['✓ 用例通过'] : r.failures.map((s) => '× ' + s)) : []
      if (x === t) {
        if (!x.dirty) x.mode = '运行'
        draw()
      }
    }
    const x = tabs.find((z) => z.data.id === id)
    if (x) show(x)
    else if (!t?.dirty && byId(id) && !t?.data.id) openRow(byId(id), '运行', show)
  }
}

function newTab(r = {}, mode = '运行') {
  const data = {
    id: '',
    name: '',
    method: 'GET',
    group: '默认分组',
    url: '',
    body: '',
    headers: '',
    ...copy(r),
  }
  data.extra = { status: '开发中', description: '', cases: [], path: {}, ...data.extra }
  data.extra.cases = Array.isArray(data.extra.cases)
    ? data.extra.cases.filter((c) => c && typeof c === 'object')
    : []
  if (!data.extra.params || typeof data.extra.params !== 'object') data.extra.params = {}
  if (!data.extra.path || typeof data.extra.path !== 'object') data.extra.path = {}
  return {
    data,
    mode,
    part: data.body || data.extra.bodyType ? 'Body' : 'Params',
    output: 'Body',
    pretty: true,
    base: byId(r.id)?.rev,
    dirty: false,
    busy: false,
  }
}
function openRow(r, mode, done) {
  if (!r) return
  const intent = ++selection
  const existing = r.id && tabs.find((x) => x.data.id === r.id)
  const finish = (full) => {
    if (intent !== selection) return
    let found = existing || (r.id && tabs.find((x) => x.data.id === r.id))
    if (!found) {
      found = newTab(full, mode || (cfg.debug ? '运行' : '接口'))
      tabs.push(found)
    } else if (mode) found.mode = mode
    select(found)
    done?.(found)
  }
  if (existing) finish(existing.data)
  else detail(r, finish)
}
function select(x) {
  selectedNode = null
  selection++
  t = x
  draw()
}
function close(x) {
  selection++
  if (x.dirty && !confirm('关闭标签并放弃未保存的修改？')) return
  tabs.splice(tabs.indexOf(x), 1)
  if (t === x) t = tabs.at(-1)
  draw()
}
function blank(group = '默认分组', mode = '运行') {
  openRow({ group }, mode)
}
function duplicate(r) {
  if (summaries.has(r)) {
    const intent = ++selection
    return detail(r, (full) => {
      if (selection === intent) duplicate(full)
    })
  }
  openRow({ ...r, id: '', name: (r.name || '未命名') + ' 副本' }, '修改接口')
  edit()
}
function edit() {
  if (t.part === 'Body' && $('bodyKinds')) {
    const b = $('panels').children[1]
    if (b) b.innerHTML = t.data.body ? 'Body <em>1</em>' : 'Body'
  }
  if (!t.dirty) {
    t.dirty = true
    drawTabs()
  }
}
function save(x = t) {
  const r = x.data
  if (!r.name.trim()) {
    ask('保存接口', r.url.split('?')[0].split('/').pop() || '新建接口', (n) => {
      r.name = n
      if (t === x) $('name').value = n
      save(x)
    })
    return
  }
  const expectedRev = byId(r.id)?.rev
  if (r.id && expectedRev !== x.base && !confirm('接口已在其他位置更新，确定覆盖？')) return
  if (x.saving) return
  x.saving = true
  const previous = JSON.stringify(r)
  call(r.id ? 'update_request' : 'create_request', { ...r, expectedRev }, (res) => {
    x.saving = false
    if (res.error) return
    x.dirty = JSON.stringify(r) !== previous
    r.id = res.id
    if (r.extra.quick) casesOpen.add('quick')
    x.base = byId(res.id)?.rev
    if (!x.dirty) {
      delete x.Headers
      delete x.Query
      delete x.Cookies
      const version = x.base
      detail(byId(res.id), (full) => {
        if (x.dirty || x.saving || x.base !== version || !tabs.includes(x)) return
        x.data = newTab(full).data
        if (x === t) draw()
      })
    }
    draw()
    note('已保存 · ' + r.name)
  })
}
function remove(r) {
  if (!r.id || !confirm('将「' + r.name + '」移至回收站？')) return
  call('recycle', {
    id: r.id,
    expectedRev: summaries.has(r) ? r.rev : tabs.find((x) => x.data.id === r.id)?.base,
  })
}
function folderNames() {
  const m = currentModule()
  return [
    ...new Set([
      ...foldersOf(m),
      ...db.filter((r) => moduleOf(r) === m).map((r) => r.group || '默认分组'),
    ]),
  ]
}
function switchSide(s) {
  selectedNode = null
  side = s
  if (s === '请求历史' || s === '回收站') loadDomain(s === '请求历史' ? 'history' : 'trash', tree)
  document.body.classList.remove('compact')
  $('search').value = ''
  tree()
}
function star(r) {
  if (!r.id) return
  cfg.stars = cfg.stars.includes(r.id) ? cfg.stars.filter((v) => v !== r.id) : [...cfg.stars, r.id]
  persist('stars')
  tree()
  $('star').textContent = cfg.stars.includes(t?.data.id) ? '★' : '☆'
}
function tree() {
  const rail = $('rail')
  drawRail(rail)
  $('sideTitle').textContent = side
  $('treeTools').hidden = side !== '接口管理'
  updateTreeTools()
  const list = $('list')
  list.replaceChildren()
  const q = val('search').toLowerCase(),
    match = (r) =>
      [r.name, r.group, r.url, r.method, r.extra?.tags].join(' ').toLowerCase().includes(q)
  function row(html, depth, action, extra, active = false) {
    let el = document.createElement('div')
    el.className = 'row' + (active ? ' active' : '')
    el.style.paddingLeft = 6 + depth * 14 + 'px'
    el.innerHTML = html
    el.onclick = action
    if (extra) {
      btn(el, '•••', (e) => menu(e, extra))
      el.oncontextmenu = (e) => {
        e.preventDefault()
        menu(e, extra)
      }
    }
    list.append(el)
    return el
  }
  if (side === '请求历史' || side === '回收站') {
    const arr = side === '请求历史' ? cfg.history : cfg.trash
    btn(list, '清空' + side, () => {
      if (confirm('确认清空' + side + '？')) {
        arr.length = 0
        persist(side === '请求历史' ? 'history' : 'trash')
        tree()
      }
    })
    arr.forEach((r, i) => {
      if (match(r))
        row(
          method(r) +
            '<span>' +
            esc(r.name || r.url) +
            '</span><small>' +
            esc(r.when || '') +
            '</small>',
          0,
          () => openRow({ ...r, id: '' }, '运行'),
          [
            [
              '移除记录',
              () => {
                arr.splice(i, 1)
                persist(side === '请求历史' ? 'history' : 'trash')
                tree()
              },
            ],
            [
              '恢复为新接口',
              () => {
                openRow({ ...r, id: '' }, '修改接口')
                save()
              },
            ],
          ],
        ).title = r.url
    })
    return
  }
  const rows = db.filter(
    (r) =>
      match(r) &&
      (!filter || r.method === filter || r.extra?.status === filter) &&
      (side !== '我的收藏' || cfg.stars.includes(r.id)) &&
      (side !== '接口用例' || r.extra?.cases?.length),
  )
  drawDirectory(rows, row, match, q)
}
const method = (r) => '<b class="method ' + esc(r.method) + '">' + esc(r.method) + '</b>'
function drawTabs() {
  let bar = $('tabs')
  renderModuleTab()
  bar.replaceChildren()
  for (let x of tabs) {
    let el = document.createElement('div')
    el.className = 'tab' + (t === x ? ' active' : '')
    el.innerHTML = method(x.data) + '<span>' + esc(x.data.name || '快捷请求') + '</span>'
    el.onclick = () => select(x)
    btn(el, x.dirty ? '●' : '×', () => close(x), x.dirty ? 'dirty' : '', '关闭标签')
    bar.append(el)
  }
  bar.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
function environment() {
  const generation = cfg._generation
  let index = cfg.envs.findIndex((e) => e.name === cfg.env)
  function show(i) {
    let item = cfg.envs[i] || { name: '', base: '', vars: {} }
    modal(
      '环境管理',
      '<section><select id="pick">' +
        options([...cfg.envs.map((e) => e.name), '＋ 新建环境'], item.name || '＋ 新建环境') +
        '</select><button type="button" id="dropEnv">删除环境</button></section>' +
        field('环境名称', 'envName', item.name) +
        field('前置 URL', 'base', item.base, 'http://localhost:8080') +
        '<label>变量 · JSON 对象，使用 {{变量名}} 引用' +
        area('vars', JSON.stringify(item.vars, null, 2)) +
        '</label>',
      () => {
        let name = val('envName').trim(),
          base = val('base').trim(),
          vars = JSON.parse(val('vars'))
        if (
          !name ||
          cfg.envs.some((e, j) => j !== i && e.name === name) ||
          !vars ||
          Array.isArray(vars) ||
          typeof vars !== 'object' ||
          Object.values(vars).some((v) => typeof v !== 'string')
        )
          throw Error('请输入唯一环境名，变量值应为字符串')
        if (generation !== cfg._generation) throw Error('设置已更新，请关闭后重新打开环境管理')
        cfg.envs[i] = { ...item, name, base, vars }
        cfg.env = name
        persist('envs', 'env')
        draw()
      },
      '保存并启用',
    )
    $('pick').onchange = () => show($('pick').selectedIndex)
    click('dropEnv', () => {
      if (generation !== cfg._generation) return note('设置已更新，请重新打开环境管理')
      if (cfg.envs[i] && confirm('删除此环境？')) {
        cfg.envs.splice(i, 1)
        cfg.env = cfg.envs[0]?.name || ''
        persist('envs', 'env')
        $('dialog').close()
        draw()
      }
    })
  }
  show(index < 0 ? cfg.envs.length : index)
}
function links(id, items, active, fn) {
  let el = $(id)
  el.replaceChildren()
  for (let [s, count] of items)
    btn(
      el,
      esc(s) + (count ? ' <em>' + count + '</em>' : ''),
      () => fn(s),
      'link' + (s === active ? ' active' : ''),
    )
}
function renderBase() {
  const base = (env().base || '').replace(/\/+$/, '')
  const absolute = /^https?:\/\//i.test(t?.data.url || '')
  const button = $('baseLink')
  button.innerHTML = icon('link') + '<span>' + esc(base || '设置前置 URL') + '</span>'
  button.title = (base || '设置前置 URL') + (absolute ? '（完整地址不使用前置 URL）' : '')
  button.classList.toggle('unused', absolute)
}
function draw() {
  hideFieldPopup()
  tree()
  drawTabs()
  $('env').innerHTML = options(
    ['请选择环境', ...cfg.envs.map((e) => e.name)],
    cfg.env || '请选择环境',
  )
  $('env').title = env().base
  $('env').classList.toggle('unset', !cfg.env)
  $('debugMode').className = cfg.debug ? 'selected' : ''
  $('docMode').className = !cfg.debug ? 'selected' : ''
  const doc = t?.mode === '接口',
    run = t?.mode === '运行'
  $('address').hidden = !t || doc
  $('bottom').hidden = $('resize').hidden = !run
  $('panels').hidden = !t || doc
  $('modes').parentElement.hidden = !t
  $('editor').replaceChildren()
  $('detail').replaceChildren()
  if (!t) {
    let h = $('editor')
    h.innerHTML = '<div class="home"></div>'
    for (let [k, s, f] of [
      ['api', '新建 HTTP 接口', () => blank('默认分组', '修改接口')],
      ['folder', '新建目录', () => editDirectory(currentModule())],
      ['send', '快捷请求', () => blank()],
    ])
      btn(h.firstChild, icon(k) + s, f)
    return
  }
  let r = t.data,
    a = r.extra
  $('upper').scrollTop = 0
  let names = { 调试: '运行', 设计: '修改接口', 文档预览: '接口', 测试用例: '用例', Mock: 'Mock' }
  links(
    'modes',
    Object.keys(names).map((k) => [k]),
    Object.keys(names).find((k) => names[k] === t.mode),
    (s) => {
      t.mode = names[s]
      draw()
    },
  )
  renderBase()
  for (let f of ['name', 'url', 'method']) $(f).value = r[f]
  $('method').style.color = getComputedStyle($('tabs').querySelector('.active .method')).color
  $('star').textContent = cfg.stars.includes(r.id) ? '★' : '☆'
  $('star').disabled = $('del').disabled = !r.id
  $('send').textContent = t.busy ? '发送中…' : '发 送'
  $('send').disabled = t.busy
  $('saveCase').hidden = true
  $('method').className = r.method
  let editor = $('editor')
  if (t.mode === 'Mock') {
    $('address').hidden = $('panels').hidden = true
    mockPanel(editor, r)
    return
  }
  if (doc) {
    editor.innerHTML =
      '<h2 style="margin:18px 0">' +
      esc(r.name || '未命名接口') +
      '　<em>' +
      esc(a.status) +
      '</em></h2><p class="urlDoc">' +
      method(r) +
      esc(r.url || '尚未填写路径') +
      '</p><h3>接口说明</h3><p>' +
      esc(a.description || '暂无说明') +
      '</p><p>目录　' +
      esc(r.group) +
      '　 标签　' +
      esc(a.tags || '—') +
      '</p><h3>请求参数</h3>'
    for (let [title, rows] of [
      ['Query', query(r)],
      ['Path', pathRows(r)],
      ['Header', headerRows(r).filter((x) => x.k.toLowerCase() !== 'cookie')],
      ['Cookie', cookieRows(r)],
    ])
      if (rows.length) grid(editor, title, rows, () => {}, true)
    if (a.operation)
      editor.innerHTML +=
        '<details><summary>OpenAPI 定义与模型引用</summary><pre class="code">' +
        esc(JSON.stringify(a.operation, null, 2)) +
        '</pre></details>'
    if (r.body) editor.innerHTML += '<h3>请求体</h3><pre class="code">' + esc(r.body) + '</pre>'
    editor.innerHTML +=
      '<h3>返回响应　' +
      esc(a.expected || '200') +
      '</h3><pre class="code">' +
      esc(a.example || '暂未添加响应示例') +
      '</pre>'
    return
  }
  if (t.mode === '用例') {
    $('address').hidden = $('panels').hidden = true
    editor.innerHTML = '<h3>接口调试用例</h3>'
    if (!a.cases.length)
      editor.innerHTML +=
        '<div class="empty">' + icon('case') + '暂无用例，运行时可将当前参数保存为用例</div>'
    a.cases.forEach((c, i) => {
      let row = document.createElement('section')
      editor.append(row)
      row.innerHTML = icon('case') + '<span>' + esc(c.name) + '</span><div class="space"></div>'
      if (r.id && !t.dirty)
        btn(row, '执行用例', () => call('run_case', { id: r.id, name: c.name }), 'box')
      btn(row, '载入运行', () => useCase(r, c), 'box')
      btn(row, '删除', () => {
        if (confirm('删除这个用例？')) {
          a.cases.splice(i, 1)
          edit()
          draw()
          save()
        }
      })
    })
    return
  }
  if (!run) {
    editor.innerHTML =
      '<h3>基本信息</h3><div class="pair"><select id="designModule">' +
      options(moduleNames(), moduleOf(r)) +
      '</select><label>接口目录</label><input id="group" list="folders" placeholder="目录 / 子目录"><datalist id="folders">' +
      options(folderNames()) +
      '</datalist><select id="status">' +
      options(['设计中', '开发中', '测试中', '已发布', '将废弃'], a.status) +
      '</select><input id="tags" placeholder="标签，以逗号分隔"></div><div class="pair"><label>接口说明</label><textarea id="description" rows="2" placeholder="添加接口说明"></textarea></div><h3>请求参数</h3>'
    modelEditor(r, editor)
    $('designModule').onchange = () => {
      a.module = val('designModule')
      a.quick = false
      edit()
      draw()
    }
    for (let f of ['group', 'status', 'description', 'tags']) {
      $(f).value = f === 'group' ? r.group : a[f] || ''
      $(f).oninput = () => {
        if (f === 'group') r.group = val(f)
        else a[f] = val(f)
        edit()
      }
    }
  }
  panels()
  if (run) response()
}
const splitOnce = (s, c) => {
  let i = s.indexOf(c)
  return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]
}
const kv = ([k, v]) => ({ k, v, on: true })
function query(r) {
  return [...new URLSearchParams(splitOnce(r.url, '?')[1])].map(kv)
}
function headerRows(r) {
  return r.headers
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      let [k, v] = splitOnce(l, ':')
      return kv([k, v.trim()])
    })
}
function cookieRows(r) {
  return headerRows(r)
    .filter((x) => x.k.toLowerCase() === 'cookie')
    .flatMap((x) => x.v.split(/;\s*/))
    .filter(Boolean)
    .map((x) => kv(splitOnce(x, '=')))
}
function pathRows(r) {
  return [...new Set([...r.url.matchAll(/(?<!\{)\{([^{}]+)\}(?!\})/g)].map((m) => m[1]))].map((k) =>
    kv([k, r.extra.path[k] ?? '']),
  )
}
function header(r, k, v) {
  let rows = headerRows(r).filter((h) => h.k.toLowerCase() !== k.toLowerCase())
  if (v) rows.push({ k, v })
  r.headers = rows.map((h) => h.k + ': ' + h.v).join('\n')
  delete t.Headers
}
const encodeRows = (rows) =>
  new URLSearchParams(rows.map((p) => [p.k, p.v]))
    .toString()
    .replaceAll('%7B%7B', '{{')
    .replaceAll('%7D%7D', '}}')
function panels() {
  hideFieldPopup()
  let r = t.data,
    a = r.extra,
    d = $('detail'),
    part = t.part
  links(
    'panels',
    [
      ['Params', query(r).length + pathRows(r).length],
      ['Body', r.body ? 1 : 0],
      [
        'Headers',
        headerRows(r).filter(
          (h) => !['content-type', 'cookie', 'authorization'].includes(h.k.toLowerCase()),
        ).length,
      ],
      ['Cookies', cookieRows(r).length],
      ['Auth'],
      ['前置操作'],
      ['后置操作', rules(a.after).length + rules(a.asserts).length],
      ['设置'],
      ...(t.mode === '修改接口' ? [['响应定义']] : []),
    ],
    part,
    (s) => {
      t.part = s
      panels()
    },
  )
  if (part === '响应定义' && t.mode === '运行') {
    t.part = 'Params'
    panels()
    return
  }
  d.replaceChildren()
  if (part === 'Params') {
    grid(d, 'Query', (t.Query ??= query(r)), (rows) => {
      let qs = encodeRows(rows)
      $('url').value = r.url = r.url.split('?')[0] + (qs ? '?' + qs : '')
    })
    grid(
      d,
      'Path',
      pathRows(r),
      (rows) => (a.path = Object.fromEntries(rows.map((p) => [p.k, p.v]))),
    )
  } else if (part === 'Headers') {
    grid(d, 'Header', (t.Headers ??= headerRows(r)), (rows) => {
      delete t.Cookies
      r.headers = rows.map((p) => p.k + ': ' + p.v).join('\n')
    })
  } else if (part === 'Cookies') {
    grid(d, 'Cookie', (t.Cookies ??= cookieRows(r)), (rows) =>
      header(r, 'Cookie', rows.map((p) => p.k + '=' + p.v).join('; ')),
    )
  } else if (part === 'Auth') {
    let token = headerRows(r).find((h) => h.k.toLowerCase() === 'authorization')?.v || ''
    d.innerHTML =
      '<div class="pair"><label>认证方式</label><select id="auth">' +
      options(
        ['No Auth', 'Bearer Token', 'Basic Auth', '自定义'],
        !token ? 'No Auth' : token.startsWith('Bearer ') ? 'Bearer Token' : '自定义',
      ) +
      '</select></div><div id="authBox"></div>'
    function auth(reset) {
      let kind = val('auth'),
        basic = kind === 'Basic Auth'
      $('authBox').innerHTML =
        kind === 'No Auth'
          ? ''
          : basic
            ? field('用户名', 'user') + field('密码', 'pwd')
            : field(
                kind === '自定义' ? 'Authorization' : 'Token',
                'token',
                reset ? '' : token.replace(/^Bearer /, ''),
              )
      if (basic) $('pwd').type = 'password'
      function update() {
        header(
          r,
          'Authorization',
          basic
            ? 'Basic ' + btoa(unescape(encodeURIComponent(val('user') + ':' + val('pwd'))))
            : kind === 'No Auth'
              ? ''
              : (kind === 'Bearer Token' ? 'Bearer ' : '') + val('token'),
        )
        edit()
      }
      $('authBox').oninput = update
      if (reset) update()
    }
    $('auth').onchange = () => auth(true)
    auth(false)
  } else if (part === 'Body') {
    bodyPanel(d, r, a)
  } else if (part === '前置操作') {
    d.innerHTML =
      '<h3>请求前设置变量</h3><p>每行一个 key=value，仅本次运行有效。内置变量 {{timestamp}} 为毫秒时间戳，{{uuid}} 为随机标识。</p>' +
      area('before', a.before || '', 4)
    $('before').oninput = () => {
      a.before = val('before')
      edit()
    }
  } else if (part === '后置操作') {
    d.innerHTML =
      '<h3>提取响应变量</h3><p>按点分路径读取 JSON，写入发送时的环境。每行一条，例如 token=data.token。</p>' +
      area('after', a.after || '', 3) +
      '<h3>响应断言</h3><p>每行一个 JSON 路径和预期值，例如 code=0。</p>' +
      area('asserts', a.asserts || '', 3)
    for (let f of ['after', 'asserts'])
      $(f).oninput = () => {
        a[f] = val(f)
        edit()
      }
  } else if (part === '设置') {
    d.innerHTML =
      '<div class="pair"><label>超时（秒）</label><input id="timeout" type="number" min="1" max="30" value="' +
      esc(a.timeout || 30) +
      '"></div><div class="pair"><input type="checkbox" id="record" ' +
      (a.record === false ? '' : 'checked') +
      '>记录手动请求历史</div>'
    $('timeout').onchange = () => {
      a.timeout = Math.max(1, Math.min(30, Number(val('timeout')) || 30))
      $('timeout').value = a.timeout
      edit()
    }
    $('record').onchange = () => {
      a.record = $('record').checked
      edit()
    }
  } else {
    d.innerHTML =
      '<div class="pair"><label>预期状态码</label><input id="expected" value="' +
      esc(a.expected || '200') +
      '"></div>响应示例' +
      area('example', a.example)
    for (let k of ['expected', 'example'])
      $(k).oninput = () => {
        a[k] = val(k)
        edit()
      }
    btn(d, '使用最近响应', () => {
      if (!t.result?.status) return note('请先发送一次请求')
      a.expected = t.result.status
      a.example = t.result.body
      edit()
      panels()
    })
  }
}
function rules(s) {
  return String(s || '')
    .split('\n')
    .filter((line) => line.includes('='))
    .map((line) => splitOnce(line, '=').map((v) => v.trim()))
    .filter(([k]) => k)
}
function postprocess(x, r, environment, a) {
  x.assertions = []
  if (!a.after && !a.asserts) return
  let obj
  try {
    obj = JSON.parse(r.body)
  } catch {
    x.assertions.push('× 响应不是 JSON')
    return
  }
  const get = (path) =>
    path.split('.').reduce((v, k) => (v != null && Object.hasOwn(v, k) ? v[k] : undefined), obj)
  for (let [k, path] of rules(a.after)) {
    let v = get(path)
    if (v == null || !environment.name) {
      x.assertions.push('× 未提取 ' + k)
      continue
    }
    environment.vars[k] = typeof v === 'object' ? JSON.stringify(v) : String(v)
    x.assertions.push('✓ 已提取 ' + k)
  }
  for (let [path, v] of rules(a.asserts))
    x.assertions.push((String(get(path)) === v ? '✓ ' : '× ') + path + ' = ' + v)
}
function resolve(r) {
  let e = env(),
    vars = {
      timestamp: String(Date.now()),
      date: new Date().toISOString().slice(0, 10),
      randomInt: String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000),
      uuid:
        crypto.randomUUID?.() ||
        Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
          v.toString(16).padStart(2, '0'),
        ).join(''),
      ...e.vars,
      ...Object.fromEntries(rules(r.extra.before)),
    },
    replace = (s) =>
      s.replace(/\{\{([^{}]+)\}\}/g, (_, k) => {
        if (!Object.hasOwn(vars, k.trim())) throw Error('未定义环境变量 ' + k)
        return vars[k.trim()]
      })
  let url = replace(r.url).replace(/\{([^{}]+)\}/g, (_, k) => {
    let v = r.extra.path[k]
    if (!v) throw Error('请填写路径参数 ' + k)
    return encodeURIComponent(v)
  })
  if (url.startsWith('/')) url = replace(e.base).replace(/\/+$/, '') + url
  if (!/^https?:\/\//.test(url)) throw Error('请填写 HTTP(S) 地址，或配置环境前置 URL')
  return prepareBody(r, {
    extra: { timeout: r.extra.timeout, proxy: cfg.proxy || '' },
    id: r.id,
    url,
    method: r.method,
    headers: replace(r.headers),
    body: r.extra.bodyType === 'Binary' ? r.body : replace(r.body),
  })
}
function curl() {
  try {
    let r = resolve(t.data),
      q = (s) => "'" + s.replaceAll("'", "'\\''") + "'"
    let code = [
      'curl -X ' + r.method,
      q(r.url),
      ...r.headers
        .split('\n')
        .filter(Boolean)
        .map((h) => '-H ' + q(h)),
      r.body ? '--data-raw ' + q(r.body) : '',
    ].join(' ')
    modal('cURL · Bash', area('curlText', code), () => clipboard(code), '复制')
  } catch (e) {
    note(e.message)
  }
}
function clipboard(s) {
  navigator.clipboard
    .writeText(s)
    .then(() => note('已复制'))
    .catch(() => note('无法使用剪贴板，请手动复制'))
}
function send() {
  let x = t
  if (!x || x.busy) return
  try {
    x.actual = resolve(x.data)
  } catch (e) {
    note(e.message)
    return
  }
  x.busy = true
  x.mode = '运行'
  x.result = null
  x.output = 'Body'
  draw()
  let environment = env(),
    snapshot = copy(x.data)
  snapshot.extra.cases = []
  snapshot.when = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  call('send_request', x.actual, (r) => {
    x.busy = false
    x.result = r
    postprocess(x, r, environment, snapshot.extra)
    if (x === t) {
      $('send').disabled = false
      $('send').textContent = '发 送'
      response()
    }
    if (snapshot.extra.record !== false) call('push_history', snapshot)
    if (snapshot.extra.after && cfg.envs.includes(environment)) persist('envs')
    tree()
    note(r.error || '请求完成 · HTTP ' + r.status)
  })
}
function useCase(r, c) {
  openRow(r, '运行')
  if (t.dirty && !confirm('用当前用例替换请求参数？')) return
  let d = t.data
  if (c.query != null) d.url = d.url.split('?')[0] + (c.query ? '?' + c.query : '')
  d.headers = c.headers ?? d.headers
  d.body = c.body ?? d.body
  d.extra.path = copy(c.path ?? d.extra.path)
  d.extra.bodyType = c.bodyType
  delete t.Query
  delete t.Headers
  delete t.Cookies
  t.result = c.response
  t.actual = null
  edit()
  draw()
}
function saveCase() {
  const x = t,
    r = x.data
  if (!r.name) return note('请先填写接口名称')
  ask('保存为用例', '用例 ' + (r.extra.cases.length + 1), (name) => {
    let c = {
      name,
      query: splitOnce(r.url, '?')[1],
      headers: r.headers,
      body: r.body,
      path: copy(r.extra.path),
      bodyType: r.extra.bodyType,
    }
    if (x.result?.status && confirm('同时保存本次响应？')) c.response = x.result
    r.extra.cases.push(c)
    let original = byId(r.id)
    if (original) {
      if (x.base !== original.rev) {
        r.extra.cases.pop()
        note('接口已变更，请先处理保存冲突')
        return
      }
      x.saving = true
      call('save_cases', { id: r.id, expectedRev: x.base, cases: r.extra.cases }, (res) => {
        x.saving = false
        if (res.error) {
          r.extra.cases = r.extra.cases.filter((v) => v !== c)
          return
        }
        if (tabs.includes(x)) {
          x.base = byId(r.id)?.rev
          casesOpen.add(r.id)
          draw()
          note('已保存用例')
        }
      })
    } else save()
  })
}
function exportData() {
  call('export_requests', {}, (rows) => {
    if (!rows.error) showExport(rows)
  })
}
function showExport(rows) {
  let data = JSON.stringify(
    rows.map(({ id, ...r }) => r),
    null,
    2,
  )
  modal(
    '导出接口 JSON',
    '<p>包含 ' + rows.length + ' 个接口，可能含明文凭据和用例。</p>' + area('backup', data, 12),
    () => clipboard(data),
    '复制全部',
  )
  $('backup').select()
}
function importData() {
  modal(
    '导入 Only Post JSON',
    '<p>粘贴接口数组。按目录、方法和 URL 跳过已存在的接口。</p>' + area('backup', '', 12),
    () => {
      let rows = JSON.parse(val('backup'))
      if (
        !Array.isArray(rows) ||
        !rows.every((r) => r && typeof r.name === 'string' && typeof r.url === 'string')
      )
        throw Error('接口数组中的每一项需要 name 和 url')
      let i = 0,
        added = 0,
        failed = 0
      function next() {
        while (i < rows.length) {
          const { id, ...r } = rows[i++]
          if (
            db.some(
              (v) =>
                v.method === (r.method || 'GET') &&
                moduleOf(v) === moduleOf(r) &&
                v.url === r.url &&
                v.group === (r.group || '默认分组'),
            )
          )
            continue
          call('create_request', r, (res) => {
            if (res.error) failed++
            else added++
            next()
          })
          return
        }
        tree()
        note(
          '导入完成 · 新增 ' +
            added +
            '，跳过 ' +
            (rows.length - added - failed) +
            '，失败 ' +
            failed,
        )
      }
      next()
    },
    '导入',
  )
  bindImportInput($('backup'))
}
function response() {
  $('bottom').classList.toggle('idle', !t.result)
  $('idleCheck').checked = cfg.check
  $('expectedCode').textContent =
    (t.data.extra.expected || '200') + ' (' + (t.data.extra.expected || '200') + ') ﹀'
  let r = t.result || {},
    a = t.data.extra,
    headers = r.headers?.split(/\r?\n/).slice(1) || [],
    cookies = headers.filter((h) => /^set-cookie:/i.test(h))
  links(
    'results',
    [['Body'], ['Cookie', cookies.length], ['Header', headers.length], ['控制台'], ['实际请求']],
    t.output,
    (s) => {
      t.output = s
      response()
    },
  )
  let tools = $('tools')
  tools.replaceChildren()
  let out = $('out'),
    src = r.body || '',
    json = false
  if (t.output === 'Body') {
    for (let [s, b] of [
      ['Pretty', true],
      ['Raw', false],
    ])
      btn(
        tools,
        s,
        () => {
          t.pretty = b
          response()
        },
        t.pretty === b ? 'selected' : '',
      )
    try {
      if (t.pretty) {
        src = JSON.stringify(JSON.parse(src), null, 2)
        json = true
      }
    } catch {}
    tools.insertAdjacentHTML('beforeend', '<small>' + (json ? 'JSON' : 'Text') + '　UTF-8</small>')
  } else if (t.output === 'Header') src = r.headers || ''
  else if (t.output === 'Cookie') src = cookies.join('\n')
  else if (t.output === '实际请求')
    src = t.actual ? JSON.stringify(t.actual, null, 2) : '未记录实际请求'
  else
    src =
      r.error ||
      [r.status ? 'HTTP ' + r.status : '', r.seconds ? '耗时 ' + r.seconds + ' s' : ''].join('\n')
  tools.insertAdjacentHTML('beforeend', '<div class="space"></div>')
  btn(tools, icon('copy'), () => clipboard(src), '', '复制响应')
  btn(
    tools,
    icon('search'),
    () =>
      ask('搜索响应', '', (v) => {
        if (!window.find(v, false, false, true)) note('没有找到匹配内容')
      }),
    '',
    '搜索',
  )
  if ($('stats').parentElement.hidden)
    btn(tools, '«', () => {
      $('stats').parentElement.hidden = false
      response()
    })
  $('stats').textContent = r.status
    ? r.status + '　' + Math.round(r.seconds * 1000) + ' ms　' + r.size + ' B'
    : ''
  $('stats').className = Number(r.status) < 400 ? 'ok' : 'err'
  $('check').checked = cfg.check
  let expected = a.expected || '200'
  $('checks').textContent =
    cfg.check && r.status
      ? r.status === expected
        ? '✓ 状态码符合预期'
        : '× 预期 ' + expected + '，实际 ' + r.status
      : ''
  if (cfg.check && r.status && t.assertions?.length)
    $('checks').textContent += '\n' + t.assertions.join('\n')
  $('checks').className =
    r.status === expected && !t.assertions?.some((s) => s.startsWith('×')) ? 'ok' : 'err'
  if (t.busy || !t.result) {
    out.innerHTML =
      '<div class="empty">' +
      icon('rocket') +
      (t.busy ? '正在发送请求…' : '点“发送”按钮获取返回结果') +
      '</div>'
    return
  }
  if (r.error || !src || src.length > 150000) {
    out.textContent = r.error || src || '（空）'
    return
  }
  out.innerHTML = src
    .split('\n')
    .map((line, i) => {
      let s = esc(line)
      if (json)
        s = s.replace(
          /&quot;.*?&quot;(?=\s*:)|&quot;.*?&quot;|\b(?:true|false|null|-?\d+\.?\d*)\b/g,
          (m, pos) =>
            '<span class="' +
            (m.startsWith('&') ? (s[pos + m.length] === ':' ? 'key' : 'str') : 'num') +
            '">' +
            m +
            '</span>',
        )
      return '<div class="line" data-n="' + (i + 1) + '"><span>' + s + '</span></div>'
    })
    .join('')
}
for (let [id, k] of [
  ['lens', 'search'],
  ['filter', 'filter'],
  ['duplicate', 'copy'],
  ['del', 'trash'],
])
  $(id).innerHTML = icon(k)
click('sendMore', (e) =>
  menu(e, [
    ['发送请求', send],
    ['生成 cURL', curl],
    [
      '复制完整 URL',
      () => {
        try {
          clipboard(resolve(t.data).url)
        } catch (err) {
          note(err.message)
        }
      },
    ],
    [
      '重置为保存的内容',
      () => {
        let r = byId(t.data.id)
        if (!r) return note('此请求尚未保存')
        if (confirm('放弃当前修改？')) {
          const previous = t,
            intent = ++selection
          detail(r, (full) => {
            if (intent !== selection || previous !== t) return
            const next = newTab(full, '运行')
            tabs[tabs.indexOf(t)] = next
            select(next)
          })
        }
      },
    ],
  ]),
)
click('add', createMenu)
click('filter', (e) =>
  menu(
    e,
    [
      '全部',
      'GET',
      'POST',
      'PUT',
      'PATCH',
      'DELETE',
      'HEAD',
      'OPTIONS',
      '设计中',
      '开发中',
      '测试中',
      '已发布',
      '将废弃',
    ].map((s) => [
      s,
      () => {
        filter = s === '全部' ? '' : s
        $('filter').classList.toggle('selected', !!filter)
        tree()
      },
    ]),
  ),
)
click('quick', () => quickRequest())
click('more', (e) =>
  menu(e, [
    ['OpenAPI 增量同步', importCenter],
    ['导出 OpenAPI 3.1', () => exportSpec()],
    ['导入接口 JSON', importData],
    ['导出接口 JSON', exportData],
    [
      '备份全部项目',
      () =>
        call('backup_workspace', {}, (res) => {
          if (!res.error)
            modal(
              '已备份全部项目',
              '<p>only-post.db 包含全部项目。兼容文件 workspace-v2.json 只包含当前项目。备份可能包含明文凭据，请妥善保管。</p>' +
                area('backupPath', res.path, 3),
              null,
              '关闭',
            )
        }),
    ],
    ['关闭当前标签', () => t && close(t)],
    [
      '关闭其他标签',
      () => {
        tabs = tabs.filter((x) => x === t || x.dirty)
        draw()
      },
    ],
    [
      '关闭已保存标签',
      () => {
        tabs = tabs.filter((x) => x.dirty)
        t = tabs.at(-1)
        draw()
      },
    ],
  ]),
)
bindWorkspace()
click('hide', () => document.body.classList.toggle('compact'))
click('trash', () => switchSide('回收站'))
click('history', () => switchSide('请求历史'))
click('save', () => save())
click('saveCase', saveCase)
click('send', send)
click('del', () => remove(t.data))
click('star', () => star(t.data))
click('duplicate', () => duplicate(t.data))
click('ai', () => call('toggle'))
click('config', environment)
click('cancel', () => $('dialog').close())
click('help', () =>
  modal(
    '快捷键',
    '<p>Ctrl + N　新建 HTTP 接口<br>Ctrl + T　快捷请求<br>Ctrl + D　复制接口<br>Ctrl + S　保存<br>Ctrl + Enter　发送<br>Ctrl + W　关闭标签<br>Ctrl + K　搜索接口</p>',
  ),
)
for (let flag of [true, false])
  click(flag ? 'debugMode' : 'docMode', () => {
    cfg.debug = flag
    persist('debug')
    if (t) t.mode = flag ? '运行' : '接口'
    draw()
  })
click('wide', () => {
  $('stats').parentElement.hidden = true
  response()
})
$('check').onchange = () => {
  cfg.check = $('check').checked
  persist('check')
  response()
}
$('env').onchange = () => {
  cfg.env = $('env').selectedIndex ? val('env') : ''
  persist('env')
  draw()
}
$('search').oninput = () => {
  selectedNode = null
  tree()
}
for (let f of ['name', 'url', 'method'])
  $(f).oninput = () => {
    t.data[f] = val(f)
    edit()
    drawTabs()
    if (f === 'url') {
      renderBase()
      delete t.Query
      if (t.part === 'Params') panels()
    }
    if (f === 'method') $('method').className = t.data.method
    if (f === 'method')
      $('method').style.color = getComputedStyle($('tabs').querySelector('.active .method')).color
  }
$('resize').onpointerdown = (e) => {
  $('resize').setPointerCapture(e.pointerId)
  $('resize').onpointermove = (ev) => {
    let h = document.querySelector('main').getBoundingClientRect()
    document.body.style.setProperty(
      '--bottom',
      Math.max(120, Math.min(h.height - 260, h.bottom - ev.clientY)) + 'px',
    )
  }
}
$('resize').onlostpointercapture = () => {
  $('resize').onpointermove = null
}
document.onkeydown = (e) => {
  if (e.key === 'Escape') {
    hideMenu()
    hideFieldPopup()
  }
  if (!$('projectHome').hidden) {
    if (!$('dialog').open && e.key === 'Escape') resumeProject()
    if (e.ctrlKey && ['s', 'o', 't', 'n', 'w', 'enter'].includes(e.key.toLowerCase()))
      e.preventDefault()
    return
  }
  if (!e.ctrlKey || $('dialog').open) return
  hideMenu()
  let fn = {
    n: () => newHttp(),
    o: importCenter,
    i: importCurl,
    t: () => quickRequest(),
    s: () => t && save(),
    d: () => t && duplicate(t.data),
    w: () => t && close(t),
    k: () => {
      switchSide('接口管理')
      $('search').focus()
    },
    enter: send,
  }[e.key.toLowerCase()]
  if (fn) {
    e.preventDefault()
    fn()
  }
}
const divider = $('sideDivider')
function setSidebar(width) {
  const body = document.body
  const max = Math.max(195, innerWidth - $('rail').offsetWidth - 590)
  if (Number.isFinite(width))
    body.style.setProperty('--customSide', Math.max(195, Math.min(max, width)) + 'px')
  else body.style.removeProperty('--customSide')
  divider.setAttribute('aria-valuemax', max)
  divider.setAttribute('aria-valuenow', document.querySelector('aside').offsetWidth)
}
function saveSidebar(width) {
  cfg.sideWidth = width
  setSidebar(width)
  persist('sideWidth')
}
divider.onpointerdown = (e) => {
  if (e.button !== 0) return
  e.preventDefault()
  divider.setPointerCapture(e.pointerId)
  const start = e.clientX,
    width = document.querySelector('aside').offsetWidth
  divider.onpointermove = (ev) => setSidebar(width + ev.clientX - start)
}
divider.onlostpointercapture = () => {
  divider.onpointermove = null
  saveSidebar(document.querySelector('aside').offsetWidth)
}
divider.ondblclick = () => saveSidebar(null)
divider.onkeydown = (e) => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault()
    setSidebar(document.querySelector('aside').offsetWidth + (e.key === 'ArrowLeft' ? -16 : 16))
    saveSidebar(document.querySelector('aside').offsetWidth)
  }
}
window.addEventListener('resize', () => setSidebar(cfg.sideWidth))
setupFields()
setupProjects()
call('bootstrap', {}, (data) => {
  if (data.error) {
    document.body.textContent = '读取工作区失败，请保留原件并恢复备份。' + data.error
    return
  }
  installWorkspace(data)
})
function installWorkspace(data) {
  selectedNode = null
  projects = data.projects
  projectSession = data.session
  projectLabel()
  revision = data.rev
  Object.assign(cfg, data.settings)
  setSidebar(cfg.sideWidth)
  db = data.rows
  for (const row of db) summaries.add(row)
  if (db.length > 500) {
    for (const r of db) {
      const m = moduleOf(r)
      if (m !== moduleOf(db[0])) fold.add('module:' + m)
      const parts = r.group.split('/')
      for (let i = 1; i <= parts.length; i++) {
        const g = parts.slice(0, i).join('/')
        if (moduleOf(db[0]) !== m || !(db[0].group === g || db[0].group.startsWith(g + '/')))
          fold.add(JSON.stringify([m, g]))
      }
    }
  }
  if (!tabs.length) {
    if (db.length) {
      if (!$('projectHome').hidden) draw()
      openRow(db[0])
    } else blank()
  } else draw()
}
