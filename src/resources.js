// JSON Schema -> a bounded, editable example. No remote schema lookups.
function resourceSample(schema, module = currentModule()) {
  const schemas = Object.fromEntries(
    cfg.resources
      .filter((x) => x.kind === '数据模型' && x.module === module)
      .map((x) => [x.name, JSON.parse(x.content)]),
  )
  let budget = 2500
  function build(s, depth = 0) {
    if (!s || typeof s !== 'object' || depth > 18 || --budget < 0) return null
    if (s.$ref) {
      if (!s.$ref.startsWith('#/')) throw Error('示例只支持当前模型内的 $ref')
      const target = s.$ref
        .slice(2)
        .split('/')
        .reduce(
          (value, key) => {
            key = key.replaceAll('~1', '/').replaceAll('~0', '~')
            return value && Object.hasOwn(value, key) ? value[key] : undefined
          },
          s.$ref.startsWith('#/components/schemas/') ? { components: { schemas } } : schema,
        )
      if (!target) throw Error('找不到模型定义 ' + s.$ref)
      return build(target, depth + 1)
    }
    for (const key of ['const', 'example', 'default']) if (Object.hasOwn(s, key)) return s[key]
    for (const key of ['examples', 'enum']) if (s[key]?.length) return s[key][0]
    if (s.oneOf?.length || s.anyOf?.length) return build((s.oneOf || s.anyOf)[0], depth + 1)
    if (Array.isArray(s.allOf))
      return Object.fromEntries(
        s.allOf.flatMap((child) => Object.entries(build(child, depth + 1) ?? {})),
      )
    const type = Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type
    if (type === 'object' || s.properties) {
      return Object.fromEntries(
        Object.entries(s.properties ?? {}).map(([k, v]) => [k, build(v, depth + 1)]),
      )
    }
    if (type === 'array' || s.items)
      return s.maxItems === 0 ? [] : [build(s.items || { type: 'string' }, depth + 1)]
    if (type === 'integer' || type === 'number')
      return Math.min(s.maximum ?? Infinity, Math.max(s.minimum ?? 0, 1))
    if (type === 'boolean') return true
    if (type === 'null') return null
    if (s.format === 'date') return new Date().toISOString().slice(0, 10)
    if (s.format === 'date-time') return new Date().toISOString()
    if (s.format === 'email') return 'user@example.com'
    return 'string'
  }
  return build(schema)
}

function resourceMarkdown(text) {
  const inline = (line) =>
    esc(line)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\x60([^\x60]+)\x60/g, '<code>$1</code>')
  let code = false
  const lines = text.split(/\r?\n/).map((line) => {
    if (/^\x60{3}/.test(line)) {
      code = !code
      return code ? '<pre>' : '</pre>'
    }
    if (code) return esc(line) + '\n'
    const title = line.match(/^(#{1,4})\s+(.+)/)
    if (title)
      return '<h' + title[1].length + '>' + inline(title[2]) + '</h' + title[1].length + '>'
    if (/^[-*] /.test(line)) return '<div>•　' + inline(line.slice(2)) + '</div>'
    if (/^> /.test(line)) return '<blockquote>' + inline(line.slice(2)) + '</blockquote>'
    return '<div>' + inline(line || '　') + '</div>'
  })
  return lines.join('') + (code ? '</pre>' : '')
}

function resourceApply(item) {
  if (item.content == null)
    return withResources(item.module, () => {
      if (item.content != null) resourceApply(item)
    })
  if (!t?.data) blank()
  const r = t.data
  try {
    const type = item.kind === '组件库' ? item.type || '请求头' : item.kind
    const text = item.content
    if (type === 'Markdown') {
      r.extra.description = [r.extra.description, text].filter(Boolean).join('\n\n')
      t.mode = '修改接口'
    } else if (type === '响应示例') {
      if (r.extra.example && !confirm('替换接口的响应示例？')) return
      r.extra.example = text
      t.mode = '修改接口'
      t.part = '响应定义'
    } else if (type === '请求头') {
      const entries = text
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .map((line) => splitOnce(line, ':').map((s) => s.trim()))
      if (entries.some(([key]) => !key)) throw Error('请求头名称不能为空')
      for (const [key, value] of entries) header(r, key, value)
      delete t.Cookies
      t.mode = '运行'
      t.part = 'Headers'
    } else if (type === 'Query 参数') {
      const [base, params] = splitOnce(r.url, '?'),
        query = new URLSearchParams(params)
      const entries = Array.from(new URLSearchParams(text.trim().replace(/\r?\n/g, '&')))
      for (const [key] of entries) query.delete(key)
      for (const [key, value] of entries) query.append(key, value)
      r.url = base + '?' + query.toString().replaceAll('%7B%7B', '{{').replaceAll('%7D%7D', '}}')
      delete t.Query
      t.mode = '运行'
      t.part = 'Params'
    } else {
      const data = JSON.parse(text)
      const content = JSON.stringify(
        type === '数据模型' ? resourceSample(data, item.module) : data,
        null,
        2,
      )
      if (r.body && r.body !== content && !confirm('替换当前请求体？')) return
      r.body = content
      r.extra.bodyType = 'JSON'
      if (type === '数据模型') r.extra.bodyModel = item.name
      else delete r.extra.bodyModel
      delete r.extra.filename
      header(r, 'Content-Type', 'application/json')
      t.mode = '运行'
      t.part = 'Body'
    }
    edit()
    draw()
    note('已应用「' + item.name + '」至当前草稿')
  } catch (error) {
    alert(error.message)
  }
}

function resourceEdit(kind, module, item) {
  if (!loadedModules.has(module) && cfg.resources.some((x) => x.module === module))
    return withResources(module, () => resourceEdit(kind, module, item))
  const generation = cfg._generation
  const items = cfg.resources
  const saveResources = (cb) =>
    savePatch(
      { resources: cfg.resources.filter((x) => x.module === module) },
      module,
      cb,
      generation,
    )
  const model = kind === '数据模型',
    md = kind === 'Markdown',
    component = kind === '组件库'
  const templates = {
    数据模型: JSON.stringify(
      {
        type: 'object',
        properties: {
          id: { type: 'integer', example: 1 },
          name: { type: 'string', example: '示例' },
        },
        required: ['id'],
      },
      null,
      2,
    ),
    Markdown: '# 接口说明\n\n',
    请求头: 'Accept: application/json',
    'Query 参数': 'page=1\nsize=20',
    请求体: '{\n  "name": ""\n}',
    响应示例: '{\n  "code": 0,\n  "data": {}\n}',
  }
  let type = component ? item?.type || '请求头' : kind
  const types = ['请求头', 'Query 参数', '请求体', '响应示例']
  const buffers = { [type]: item?.content ?? templates[type] }
  const initialName = item?.name || ''
  let apply = false
  const html =
    '<div id="resourceEditor"><div class="resourceMeta">' +
    field('名称', 'resourceName', initialName, '输入名称') +
    (component
      ? '<label>组件类型<select id="resourceType">' + options(types, type) + '</select></label>'
      : '') +
    '</div><div class="resourceBar"><b id="resourceLabel"></b><div class="space"></div>' +
    (model ? '<button type="button" id="resourceAdd">＋ 添加属性</button>' : '') +
    '<button type="button" id="resourceFormat">格式化</button><button type="button" id="resourcePreview">预览</button></div>' +
    '<div class="resourceGrid">' +
    area('resourceSource', buffers[type], 14) +
    '<article id="resourceRender"></article></div>' +
    '<div class="resourceBar">' +
    (item
      ? '<button type="button" id="resourceDelete" class="err">删除</button><button type="button" id="resourceCopy">另存为副本</button>'
      : '') +
    '<div class="space"></div><button type="button" id="resourceApply" class="box">保存并应用到当前接口</button></div></div>'
  const read = () => {
    const content = val('resourceSource')
    if (!content.trim()) throw Error('请输入内容')
    if (model || type === '请求体' || type === '响应示例') {
      const schema = JSON.parse(content)
      if (model && (!schema || typeof schema !== 'object' || Array.isArray(schema)))
        throw Error('请输入 JSON Schema 对象')
      return JSON.stringify(model ? resourceSample(schema, module) : schema, null, 2)
    }
    if (
      type === '请求头' &&
      content.split(/\r?\n/).some((line) => line.trim() && !/^[^\s:]+\s*:\s*\S/.test(line))
    )
      throw Error('请求头每行使用 Key: Value')
    if (
      type === 'Query 参数' &&
      content.split(/[&\r\n]/).some((line) => line.trim() && !/^[^=\s]+=/.test(line))
    )
      throw Error('查询参数每行使用 key=value')
    return content
  }
  modal(
    (item ? '编辑' : '新建') + (component ? '组件' : kind) + ' · ' + module,
    html,
    () => {
      if (generation !== cfg._generation || cfg.resources !== items)
        throw Error('资源已更新，请重新打开编辑器')
      const name = val('resourceName').trim()
      if (!name) throw Error('请填写名称')
      if (
        items.some((x) => x !== item && x.module === module && x.kind === kind && name === x.name)
      )
        throw Error('同模块下已有该名称')
      read()
      const next = {
        kind,
        module,
        name,
        content: val('resourceSource'),
        ...(component ? { type } : {}),
      }
      if (item) Object.assign(item, next)
      else items.push(next)
      casesOpen.add(JSON.stringify([kind, module]))
      fold.delete('module:' + module)
      const alsoApply = apply,
        tab = t
      saveResources(() => {
        tree()
        note('已保存「' + name + '」')
        if (alsoApply && tab === t) resourceApply(next)
      })
    },
    '保存',
  )
  const preview = () => {
    const el = $('resourceRender')
    $('resourceLabel').textContent = model ? 'JSON Schema' : type
    $('resourceFormat').hidden = !model && !['响应示例', '请求体'].includes(type)
    try {
      const text = read()
      el.innerHTML = md
        ? resourceMarkdown(text)
        : (model ? '<small>示例数据</small>' : '') + '<pre>' + esc(text) + '</pre>'
    } catch (error) {
      el.innerHTML = '<p class="err">' + esc(error.message) + '</p>'
    }
  }
  if (component)
    $('resourceType').onchange = () => {
      buffers[type] = val('resourceSource')
      type = val('resourceType')
      $('resourceSource').value = buffers[type] ?? templates[type]
      preview()
    }
  if (model)
    click('resourceAdd', () => {
      try {
        const schema = JSON.parse(val('resourceSource'))
        if (
          !schema ||
          typeof schema !== 'object' ||
          Array.isArray(schema) ||
          (schema.type && schema.type !== 'object')
        )
          throw Error('仅可为对象模型添加属性')
        schema.type = 'object'
        schema.properties ??= {}
        let index = 1
        while (Object.hasOwn(schema.properties, 'field' + index)) index++
        const key = 'field' + index
        schema.properties[key] = { type: 'string', description: '' }
        const source = $('resourceSource')
        source.value = JSON.stringify(schema, null, 2)
        const pos = source.value.indexOf('"' + key + '"') + 1
        source.focus()
        source.setSelectionRange(pos, pos + key.length)
        preview()
      } catch (error) {
        alert(error.message)
      }
    })
  if (item) {
    click('resourceDelete', () => {
      if (generation !== cfg._generation || cfg.resources !== items)
        return note('资源已更新，请重新打开编辑器')
      if (!confirm('删除「' + item.name + '」？已应用的内容会保留。')) return
      cfg.resources = items.filter((x) => x !== item)
      saveResources(tree)
      $('dialog').close()
    })
    click('resourceCopy', () => {
      $('resourceName').value = val('resourceName') + ' 副本'
      item = undefined
      $('resourceDelete').hidden = $('resourceCopy').hidden = true
      $('heading').textContent = '另存为副本 · ' + module
      $('resourceName').select()
    })
  }
  click('resourceApply', () => {
    apply = true
    $('form').requestSubmit()
    apply = false
  })
  click('resourcePreview', preview)
  click('resourceFormat', () => {
    try {
      $('resourceSource').value = JSON.stringify(JSON.parse(val('resourceSource')), null, 2)
    } catch {}
    preview()
  })
  let timer
  const source = $('resourceSource')
  source.oninput = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (source === $('resourceSource')) preview()
    }, 160)
  }
  preview()
  $('resourceName').focus()
}

// A local preview: no external listener and no outbound request.
function mockPanel(editor, r) {
  $('address').hidden = $('panels').hidden = true
  const a = r.extra
  const initial = a.mock ?? {
    status: a.expected || '200',
    body: a.example || '{\n  "code": 0,\n  "data": {}\n}',
    headers: 'Content-Type: application/json',
  }
  const models = (cfg.resources || []).filter(
    (item) => item.kind === '数据模型' && item.module === moduleOf(r),
  )
  editor.innerHTML =
    '<div id="localMock"><section><h2>本地 Mock</h2><button type="button" id="mockSave" class="box">保存配置</button><button type="button" class="primary" id="mockRun">模拟返回</button></section>' +
    '<p>' +
    method(r) +
    '　' +
    esc(r.url || '未填写接口地址') +
    '</p><small>仅在客户端内模拟响应，不会向接口发送请求。</small>' +
    '<div class="resourceMeta">' +
    field('HTTP 状态码', 'mockStatus', initial.status) +
    '<label>从示例生成<select id="mockSource"><option>选择来源</option><option>接口响应示例</option>' +
    models.map((x) => '<option>' + esc(x.module + ' / ' + x.name) + '</option>').join('') +
    '</select></label></div>' +
    '<label>响应头' +
    area('mockHeaders', initial.headers, 2) +
    '</label><div class="resourceBar"><b>响应体</b><div class="space"></div><button type="button" id="mockFormat">格式化 JSON</button></div>' +
    area('mockBody', initial.body, 12) +
    '</div>'
  const update = () => {
    a.mock = {
      status: val('mockStatus').trim(),
      headers: val('mockHeaders'),
      body: val('mockBody'),
    }
    edit()
  }
  const validate = () => {
    update()
    if (!/^[1-5]\d{2}$/.test(a.mock.status)) {
      note('请输入 100 至 599 的状态码')
      return false
    }
    if (a.mock.headers.split(/\r?\n/).some((line) => line.trim() && !line.includes(':'))) {
      note('请用 Key: Value 填写响应头')
      return false
    }
    return true
  }
  for (const id of ['mockStatus', 'mockHeaders', 'mockBody']) $(id).oninput = update
  const mockSource = $('mockSource')
  mockSource.onchange = () =>
    withResources(moduleOf(r), () => {
      if (!mockSource.isConnected) return
      const index = $('mockSource').selectedIndex
      if (!index) return
      $('mockSource').selectedIndex = 0
      try {
        const content =
          index === 1
            ? a.example
            : JSON.stringify(resourceSample(JSON.parse(models[index - 2].content)), null, 2)
        if (!content) return note('暂无接口响应示例')
        $('mockBody').value = content
        update()
      } catch (error) {
        note(error.message)
      }
    })
  click('mockFormat', () => {
    try {
      $('mockBody').value = JSON.stringify(JSON.parse(val('mockBody')), null, 2)
      update()
    } catch (error) {
      note(error.message)
    }
  })
  click('mockSave', () => {
    if (validate()) save()
  })
  click('mockRun', () => {
    if (t.busy) return note('请等待当前请求结束')
    if (!validate()) return
    const { status, headers, body } = a.mock
    t.result = {
      status,
      body,
      headers: 'HTTP/1.1 ' + status + ' Mock\r\n' + headers.replace(/\r?\n/g, '\r\n'),
      size: String(new TextEncoder().encode(body).length),
      seconds: '0',
    }
    t.assertions = ['本地 Mock 响应']
    t.actual = null
    t.mode = '运行'
    t.output = 'Body'
    draw()
    note('本地 Mock · HTTP ' + status + '，未发送网络请求')
  })
}
