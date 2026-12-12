const bodyMime = {
  none: '',
  'form-data': 'multipart/form-data',
  'x-www-form-urlencoded': 'application/x-www-form-urlencoded',
  JSON: 'application/json',
  XML: 'application/xml',
  Text: 'text/plain',
  Binary: 'application/octet-stream',
  GraphQL: 'application/json',
  msgpack: 'application/msgpack',
}
function bodyContentType(r) {
  return headerRows(r).find((h) => h.k.toLowerCase() === 'content-type')?.v || ''
}
function requestBodyKind(r) {
  const type = bodyContentType(r).split(';')[0].toLowerCase()
  if (Object.hasOwn(bodyMime, r.extra?.bodyType)) return r.extra.bodyType
  if (type.endsWith('+json')) return 'JSON'
  return (
    Object.keys(bodyMime).find((k) => type && bodyMime[k] === type) || (r.body ? 'Text' : 'none')
  )
}
function prepareBody(r, resolved) {
  const type = r.extra?.bodyType
  if (type) resolved.extra = { ...resolved.extra, bodyType: type }
  return resolved
}
function bodyIcon(k) {
  const shapes = {
    refresh: 'M4 11a8 8 0 0 1 14-4l2 3m0-6v6h-6M20 13a8 8 0 0 1-14 4l-2-3m0 6v-6h6',
    magic: 'M3 18 15 6l3 3L6 21zM12 9l3 3M6 3v4M4 5h4M19 13v4M17 15h4M19 2v2M18 3h2',
    format: 'M4 4h16v7H4zM6 11v3h4v6h4v-6h4v-3M9 4v3',
    wrap: 'M3 5h18M3 11h14a4 4 0 0 1 0 8h-3m2-3-3 3 3 3M3 17h5',
    down: 'M6 9l6 6 6-6',
  }
  return (
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="' +
    shapes[k] +
    '"/></svg>'
  )
}
function chooseBodyFile(callback) {
  const sourceTab = t
  const input = document.createElement('input')
  input.type = 'file'
  input.onchange = () => {
    const file = input.files[0]
    if (!file) return
    if (file.size > 4 * 1024 * 1024) return alert('请选择不超过 4 MiB 的文件')
    const reader = new FileReader()
    reader.onerror = () => note('读取文件失败')
    reader.onload = () =>
      sourceTab === t && callback(file.name, String(reader.result).split(',')[1] || '')
    reader.readAsDataURL(file)
  }
  input.click()
}
function bodyPanel(d, r, a) {
  const kind = requestBodyKind(r)
  d.innerHTML = '<div id="bodyKinds"></div><div id="bodyWork"></div>'
  const strip = $('bodyKinds'),
    work = $('bodyWork')
  for (const k of Object.keys(bodyMime))
    btn(
      strip,
      k,
      () => {
        if (kind === k) return
        if (k === 'none' && r.body && !confirm('清空当前正文？')) return
        const separate = ['Binary', 'form-data', 'x-www-form-urlencoded']
        if (k === 'none') r.body = ''
        else if (separate.includes(k) || separate.includes(kind)) {
          if (r.body && !confirm('切换类型将清空当前正文，是否继续？')) return
          r.body = ''
          delete a.filename
        }
        if (k === 'GraphQL' && !r.body)
          r.body = JSON.stringify({ query: 'query { __typename }', variables: {} }, null, 2)
        if (k === 'JSON' && !r.body) r.body = '{}'
        if (k === 'msgpack' && !r.body) r.body = '{}'
        a.bodyType = k
        header(r, 'Content-Type', bodyMime[k])
        edit()
        panels()
      },
      k === kind ? 'bodyActive' : '',
    )
  if (kind === 'none') {
    work.innerHTML = '<div class="empty">当前请求没有 Body</div>'
    return
  }
  const mime = bodyContentType(r)
  const mimeBtn = btn(
    strip,
    esc(mime || 'Content-Type') + '<b>＊</b>',
    () => {
      modal('设置 Content-Type', field('媒体类型', 'bodyMimeInput', mime, bodyMime[kind]), () => {
        const type = val('bodyMimeInput').trim()
        if (type && !/^[^\s/]+\/[^\s/;]+(?:\s*;.*)?$/.test(type))
          throw Error('请输入 type/subtype 格式的媒体类型')
        header(r, 'Content-Type', type)
        a.bodyType = kind
        edit()
        panels()
      })
    },
    'bodyMime',
    '编辑 Content-Type',
  )
  if (kind === 'form-data') mimeBtn.title = '发送 multipart/form-data 时自动生成 boundary'
  if (kind === 'x-www-form-urlencoded') {
    grid(work, 'Form', [...new URLSearchParams(r.body)].map(kv), (rows) => {
      r.body = encodeRows(rows)
      a.bodyType = kind
    })
  } else if (kind === 'Binary') {
    work.innerHTML =
      '<section><span id="bodyFile"></span></section><small>上传文件或粘贴 Base64 编码内容。保存请求会将文件内容保存在本机。</small>' +
      area('body', r.body, 5)
    $('bodyFile').textContent = a.filename || '尚未选择文件'
    btn(
      work.firstChild,
      '选择文件',
      () =>
        chooseBodyFile((name, value) => {
          if (t.data !== r) return
          r.body = value
          a.filename = name
          a.bodyType = kind
          edit()
          panels()
        }),
      'box',
    )
    $('body').oninput = () => {
      r.body = val('body')
      delete a.filename
      a.bodyType = kind
      edit()
    }
  } else if (kind === 'form-data') {
    let fields
    try {
      fields = r.body ? JSON.parse(r.body) : []
      if (
        !Array.isArray(fields) ||
        !fields.every((f) => f && typeof f === 'object' && !Array.isArray(f))
      )
        throw Error()
    } catch {
      work.innerHTML = '<p>正文不是表单字段数组。请编辑下面的 JSON。</p>' + area('body', r.body)
      $('body').oninput = () => {
        r.body = val('body')
        edit()
      }
      return
    }
    const saveFields = () => {
      a.bodyType = kind
      r.body = JSON.stringify(fields)
      edit()
    }
    function render() {
      work.innerHTML =
        '<table><thead><tr><th style="width:32px"></th><th>参数名</th><th style="width:92px">类型</th><th>参数值</th><th style="width:40px"></th></tr></thead><tbody></tbody></table>'
      fields.forEach((f, i) => {
        const tr = work.querySelector('tbody').insertRow()
        tr.innerHTML =
          '<td><input type="checkbox"></td><td><input placeholder="参数名"></td><td><select>' +
          options(['Text', 'File'], f.filename != null ? 'File' : 'Text') +
          '</select></td><td></td><td></td>'
        let [enabled, key, type] = tr.querySelectorAll('input,select')
        enabled.checked = f.enabled !== false
        key.value = f.key || ''
        enabled.onchange = () => {
          f.enabled = enabled.checked
          saveFields()
        }
        key.oninput = () => {
          f.key = key.value
          saveFields()
        }
        type.onchange = () => {
          if (type.value === 'File') f.filename = ''
          else delete f.filename
          f.value = ''
          saveFields()
          render()
        }
        if (f.filename != null)
          btn(
            tr.cells[3],
            esc(f.filename || '选择文件'),
            () =>
              chooseBodyFile((name, value) => {
                if (t.data !== r) return
                f.filename = name
                f.value = value
                saveFields()
                render()
              }),
            'box',
          )
        else {
          let input = document.createElement('input')
          tr.cells[3].append(input)
          input.value = f.value || ''
          input.oninput = () => {
            f.value = input.value
            saveFields()
          }
        }
        btn(tr.cells[4], '×', () => {
          fields.splice(i, 1)
          saveFields()
          render()
        })
      })
      btn(work, '＋ 添加参数', () => {
        fields.push({ key: '', value: '' })
        saveFields()
        render()
        work.querySelector('tbody tr:last-child td:nth-child(2) input').focus()
      })
    }
    render()
  } else bodyEditor(work, r, a, kind)
}
function bodyFormatXML(src) {
  const doc = new DOMParser().parseFromString(src, 'application/xml')
  if (doc.querySelector('parsererror')) throw Error('XML 格式错误')
  function format(node, indent) {
    if (
      !node.children?.length ||
      Array.from(node.childNodes).some((x) => x.nodeType === 3 && x.nodeValue.trim())
    )
      return
    const children = Array.from(node.childNodes).filter((x) => x.nodeType !== 3)
    for (const child of children) {
      node.insertBefore(doc.createTextNode('\n' + indent + '  '), child)
      format(child, indent + '  ')
    }
    node.append(doc.createTextNode('\n' + indent))
  }
  format(doc.documentElement, '')
  return (
    (src.match(/^\s*<\?xml[^?]*\?>\s*/)?.[0] || '') + new XMLSerializer().serializeToString(doc)
  )
}
function bodyEditor(work, r, a, kind) {
  work.innerHTML =
    '<div class="bodyCode"><div id="bodyBar"></div><div class="bodyCanvas"><div id="bodyPaint" aria-hidden="true"></div><textarea id="body" aria-label="请求正文" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off"></textarea></div></div>'
  const bar = $('bodyBar'),
    input = $('body'),
    paint = $('bodyPaint'),
    canvas = input.parentElement
  const json = ['JSON', 'msgpack', 'GraphQL'].includes(kind)
  input.value = r.body
  const syntax = (line) => {
    if (!json) return esc(line)
    let out = '',
      i = 0
    for (const m of line.matchAll(
      /"(?:[^"\\]|\\.)*"|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    )) {
      const end = m.index + m[0].length,
        cls = m[0][0] === '"' ? (/^\s*:/.test(line.slice(end)) ? 'k' : 's') : 'v'
      out += esc(line.slice(i, m.index)) + '<span class="' + cls + '">' + esc(m[0]) + '</span>'
      i = end
    }
    return out + esc(line.slice(i))
  }
  function sync() {
    paint.scrollTop = input.scrollTop
    paint.scrollLeft = input.scrollLeft
  }
  function repaint() {
    const compact = input.value.length > 130000
    canvas.classList.toggle('largeBody', compact)
    if (compact) {
      paint.replaceChildren()
      return
    }
    paint.innerHTML = input.value
      .split('\n')
      .map((line, i) => '<div data-n="' + (i + 1) + '">' + (syntax(line) || '&#8203;') + '</div>')
      .join('')
    sync()
    highlight()
  }
  function highlight() {
    paint.querySelector('.cursorLine')?.classList.remove('cursorLine')
    if (input.value.length < 130000)
      paint.children[
        input.value.slice(0, input.selectionStart).split('\n').length - 1
      ]?.classList.add('cursorLine')
  }
  input.addEventListener('selectionchange', highlight)
  input.addEventListener('focus', highlight)
  input.onscroll = sync
  function dynamic(value, key) {
    if (!json) return write(value, true)
    if (input.selectionStart === input.selectionEnd && input.selectionStart === 0) {
      try {
        const obj = JSON.parse(input.value || '{}')
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          write(JSON.stringify({ ...obj, [key]: value }, null, 2))
          return
        }
      } catch {}
    }
    const before = input.value.slice(0, input.selectionStart)
    const quotes = before.replace(/\\./g, '').split('"').length - 1
    write(quotes % 2 ? value : JSON.stringify(value), true)
  }
  input.oninput = () => {
    r.body = input.value
    a.bodyType = kind
    edit()
    repaint()
  }
  function write(text, insert = false) {
    if (insert) input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end')
    else input.value = text
    input.oninput()
    input.focus()
  }
  input.onkeydown = (e) => {
    if (e.key === 'Tab') {
      e.preventDefault()
      write('  ', true)
    }
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.isComposing) {
      e.preventDefault()
      let before = input.value.slice(0, input.selectionStart).split('\n').at(-1)
      write('\n' + before.match(/^\s*/)[0] + (/[{\[]\s*$/.test(before) ? '  ' : ''), true)
    }
  }
  function format() {
    try {
      write(
        kind === 'XML'
          ? bodyFormatXML(input.value)
          : JSON.stringify(JSON.parse(input.value), null, 2),
      )
    } catch (e) {
      note('格式化失败 · ' + e.message)
    }
  }
  function generate(model) {
    if (!loadedModules.has(moduleOf(r)) && models.length)
      return withResources(moduleOf(r), () => {
        if (input.isConnected) generate(model)
      })
    try {
      let obj
      if (model) {
        obj = resourceSample(JSON.parse(model.content))
        a.bodyModel = model.name
      } else if (kind === 'GraphQL') obj = { query: 'query { __typename }', variables: {} }
      else if (kind === 'XML') {
        write('<request>\n  <id>1</id>\n</request>')
        return
      } else if (kind === 'Text') {
        write('{{uuid}}')
        return
      } else {
        const sample = input.value.trim() ? JSON.parse(input.value) : {}
        const fill = (value) => {
          if (Array.isArray(value)) return value.length ? [fill(value[0])] : []
          if (value && typeof value === 'object')
            return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]))
          if (typeof value === 'number') return 1
          if (typeof value === 'boolean') return true
          return '示例'
        }
        obj =
          sample?.properties || sample?.$schema
            ? resourceSample(sample)
            : Object.keys(sample || {}).length
              ? fill(sample)
              : { id: 1, name: '示例' }
      }
      write(JSON.stringify(obj, null, 2))
    } catch (e) {
      note('自动生成失败 · ' + e.message)
    }
  }
  const models = (cfg.resources || []).filter(
    (m) => m.kind === '数据模型' && m.module === moduleOf(r),
  )
  btn(
    bar,
    bodyIcon('refresh') + '自动生成',
    () => generate(models.find((m) => m.name === a.bodyModel) || models[0]),
    'bodyGen',
  )
  btn(
    bar,
    bodyIcon('down'),
    (e) =>
      menu(e, [
        ['生成示例', () => generate()],
        ...models.map((m) => ['从模型生成 · ' + m.name, () => generate(m)]),
        [
          '从 JSON Schema 生成',
          () =>
            withResources(moduleOf(r), () =>
              modal('从 JSON Schema 生成', area('bodySchema', '{}'), () =>
                write(JSON.stringify(resourceSample(JSON.parse(val('bodySchema'))), null, 2)),
              ),
            ),
        ],
      ]),
    'bodyPick',
    '选择数据模型',
  )
  btn(
    bar,
    bodyIcon('magic') + '动态值',
    (e) =>
      menu(e, [
        ['时间戳 · {{timestamp}}', () => dynamic('{{timestamp}}', 'timestamp')],
        ['UUID · {{uuid}}', () => dynamic('{{uuid}}', 'uuid')],
        ['当前日期 · {{date}}', () => dynamic('{{date}}', 'date')],
        ['随机整数 · {{randomInt}}', () => dynamic('{{randomInt}}', 'randomInt')],
        ...Object.keys(env().vars).map((k) => [
          '环境变量 · ' + k,
          () => dynamic('{{' + k + '}}', k),
        ]),
      ]),
    'bodyDynamic',
  )
  const spacer = document.createElement('div')
  spacer.className = 'space'
  bar.append(spacer)
  if (kind === 'GraphQL') input.placeholder = '{"query":"query { __typename }","variables":{}}'
  if (kind === 'msgpack') input.placeholder = '使用 JSON 编写，发送时编码为 MessagePack'
  if (kind !== 'Text') btn(bar, bodyIcon('format') + '格式化', format, 'bodyFmt')
  const wrap = btn(
    bar,
    bodyIcon('wrap'),
    () => {
      a.wrap = !a.wrap
      applyWrap()
      edit()
    },
    'bodyWrap',
    '自动换行',
  )
  function applyWrap() {
    input.wrap = a.wrap ? 'soft' : 'off'
    canvas.classList.toggle('wrapped', !!a.wrap)
    wrap.classList.toggle('selected', !!a.wrap)
    repaint()
  }
  applyWrap()
}
