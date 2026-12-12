// Parameter names and templates never contain an example value.
const fieldTypes = ['string', 'integer', 'number', 'boolean', 'array', 'object']
const standardFields = [
  ['id', '标识'],
  ['name', '名称'],
  ['token', '令牌'],
  ['userId', '用户 ID'],
  ['tenantId', '租户 ID'],
  ['page', '页码', 'integer'],
  ['pageSize', '每页数量', 'integer'],
  ['keyword', '关键词'],
  ['status', '状态'],
  ['sessionId', '会话 ID'],
  ['JSESSIONID', 'Java 会话 ID'],
  ['access_token', '访问令牌'],
  ['Content-Type', '内容类型'],
  ['Authorization', '鉴权'],
  ['Accept', '响应类型'],
  ['X-Request-Id', '请求 ID'],
].map(([name, desc, type = 'string']) => ({ name, desc, type }))
function fieldMatches(input, title) {
  const q = input.trim().toLowerCase()
  const own = cfg.commonFields || []
  const names = new Set(own.map((x) => x.name))
  const all = own.concat(standardFields.filter((x) => !names.has(x.name)))
  const rank = (x) => (x.name.toLowerCase().startsWith(q) ? 0 : 1)
  return all
    .filter((x) => [x.name, x.desc].some((v) => v?.toLowerCase().includes(q)))
    .sort(
      (x, y) =>
        rank(x) - rank(y) ||
        (title === 'Header' ? Number(/^[A-Z]/.test(y.name)) - Number(/^[A-Z]/.test(x.name)) : 0),
    )
}
function fieldPicker(title, choose) {
  modal(
    '选择常用字段',
    '<input id="fieldSearch" placeholder="搜索名称或说明" autocomplete="off"><div id="fieldItems"></div>',
    null,
    '关闭',
  )
  const list = $('fieldItems')
  function drawList() {
    list.replaceChildren()
    for (const x of fieldMatches(val('fieldSearch'), title)) {
      const row = document.createElement('section')
      list.append(row)
      btn(
        row,
        '<b>' +
          esc(x.name) +
          '</b><span>' +
          esc(x.desc) +
          '</span><small>' +
          esc(x.type) +
          '</small>',
        () => {
          $('dialog').close()
          choose(x)
        },
        'pickField',
      )
      if (cfg.commonFields.includes(x)) {
        btn(
          row,
          icon('trash'),
          () => {
            cfg.commonFields = cfg.commonFields.filter((item) => item !== x)
            persist('commonFields')
            drawList()
          },
          'removeField',
          '移除自定义字段',
        )
      } else row.insertAdjacentHTML('beforeend', '<small>内置</small>')
    }
    if (!list.children.length) list.textContent = '没有匹配的字段'
  }
  $('fieldSearch').oninput = drawList
  drawList()
  $('fieldSearch').focus()
}

function nameIdeas(text, title) {
  const dict = {
    用户: 'user',
    账号: 'account',
    密码: 'password',
    租户: 'tenant',
    登录: 'login',
    访问: 'access',
    会话: 'session',
    令牌: 'token',
    编号: 'id',
    标识: 'id',
    名称: 'name',
    时间: 'time',
    开始: 'start',
    结束: 'end',
    请求: 'request',
    页码: 'page',
    每页数量: 'pageSize',
    状态: 'status',
    类型: 'type',
    列表: 'list',
    手机: 'phone',
    邮箱: 'email',
    标签: 'tag',
    关键词: 'keyword',
    字典: 'dict',
    订单: 'order',
    部门: 'department',
  }
  for (const [cn, en] of Object.entries(dict)) text = text.replaceAll(cn, ' ' + en + ' ')
  const parts =
    text
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .match(/[a-z0-9]+/g) || []
  if (!parts.length) return []
  const words = parts.map((x) => x[0].toUpperCase() + x.slice(1))
  const camel = parts[0] + words.slice(1).join('')
  return [
    ...new Set([
      ...(title === 'Header' ? [words.join('-')] : []),
      camel,
      parts.join('_'),
      words.join(''),
    ]),
  ]
}
function nameField(title, current, desc, choose) {
  modal(
    'AI 命名',
    field('字段含义', 'fieldMeaning', desc || current, '例如 用户编号') +
      '<div class="nameLabel">离线建议</div><div id="localNames" class="nameIdeas"></div>' +
      '<section><select id="nameModel" aria-label="本机 Ollama 模型"></select><button id="generateName" class="box" type="button" disabled>生成建议</button></section>' +
      '<small id="nameStatus" role="status">正在连接本机 Ollama…</small><div id="modelNames" class="nameIdeas"></div>' +
      field('参数名', 'chosenName', current, '输入或选择一个名称'),
    () => {
      const name = val('chosenName').trim()
      if (!name || /[\r\n;=]/.test(name)) throw Error('请输入有效的字段名')
      choose({ name })
    },
    '应用',
  )
  const status = $('nameStatus'),
    generate = $('generateName'),
    model = $('nameModel')
  function suggest(where, names) {
    const box = $(where)
    box.replaceChildren()
    for (const name of names)
      btn(
        box,
        esc(name),
        () => {
          $('chosenName').value = name
        },
        'box',
      )
  }
  const update = () => {
    suggest('localNames', nameIdeas(val('fieldMeaning'), title))
    $('modelNames').replaceChildren()
  }
  $('fieldMeaning').oninput = update
  update()
  // This is an isolated local request, without workspace variables, headers, or agent credentials.
  function ollama(path, body, done) {
    call(
      'send_request',
      {
        url: 'http://127.0.0.1:11434/api/' + path,
        method: body ? 'POST' : 'GET',
        headers: 'Content-Type: application/json',
        body: body ? JSON.stringify(body) : '',
        extra: { timeout: body ? 30 : 3, localNaming: true },
      },
      (res) => {
        if (!status.isConnected || !$('dialog').open) return
        try {
          if (res.status !== '200') throw Error()
          done(JSON.parse(res.body))
        } catch {
          status.textContent = body
            ? '生成失败，请检查本地模型或使用离线建议。'
            : '未连接到本机 Ollama，可使用离线建议。'
        } finally {
          generate.disabled = !model.value
        }
      },
    )
  }
  ollama('tags', null, (data) => {
    const names = data.models
      .filter((x) => !x.remote_host && !x.remote_model && !/cloud/i.test(x.name))
      .map((x) => x.name)
    model.innerHTML = options(names.length ? names : ['暂无本地模型'])
    if (!names.length) {
      model.options[0].value = ''
      model.disabled = true
    }
    status.textContent = names.length
      ? '点击生成仅向本地模型提交字段含义与参数位置。'
      : '本机 Ollama 未安装模型，可使用离线建议。'
  })
  generate.onclick = () => {
    const meaning = val('fieldMeaning').trim()
    if (!meaning) {
      status.textContent = '请先填写字段含义'
      return
    }
    generate.disabled = true
    status.textContent = '正在生成…'
    ollama(
      'chat',
      {
        model: model.value,
        stream: false,
        format: 'json',
        messages: [
          {
            role: 'system',
            content:
              'Suggest 3 concise English API parameter names for the provided meaning. Use camelCase, or kebab-case for HTTP headers. Respond only with JSON {"names":["exampleName"]}.',
          },
          { role: 'user', content: JSON.stringify({ location: title, meaning }) },
        ],
      },
      (data) => {
        if (meaning !== val('fieldMeaning').trim()) {
          status.textContent = '字段含义已变更，请重新生成'
          return
        }
        const names = JSON.parse(data.message.content)
          .names.filter((x) => typeof x === 'string' && /^[a-zA-Z_][\w.-]{0,99}$/.test(x))
          .slice(0, 6)
        if (!names.length) throw Error()
        suggest('modelNames', names)
        status.textContent = '选择建议后点击应用'
      },
    )
  }
}

function bindFieldName(input, trigger, title, meta, choose) {
  const menu = $('fieldPopup')
  function show(actions = false) {
    const box = input.getBoundingClientRect()
    menu.anchor = input
    menu.anchorTop = box.top
    menu.replaceChildren()
    menu.hidden = false
    menu.onmousedown = (e) => e.preventDefault()
    const add = (html, fn, cls = '') =>
      btn(
        menu,
        html,
        () => {
          hideFieldPopup()
          fn()
        },
        cls,
      )
    if (actions) {
      add(
        icon('sparkle') + 'AI 命名',
        () => nameField(title, input.value, meta().desc, choose),
        'nameAction',
      )
      add(icon('star') + '选择常用字段', () => fieldPicker(title, choose), 'pickAction')
      const name = input.value.trim()
      const saved = cfg.commonFields.find((x) => x.name === name)
      const button = add(
        icon('star') +
          (saved ? '更新「' : '添加「') +
          esc(name) +
          '」' +
          (saved ? '的常用字段' : '到常用字段'),
        () => {
          const { type, desc } = meta()
          const next = [{ name, type, desc }, ...cfg.commonFields.filter((x) => x.name !== name)]
          savePatch({ commonFields: next }, undefined, () => {
            cfg.commonFields = next
            note('已保存常用字段 · ' + name)
          })
        },
        'saveField',
      )
      button.disabled = !name
    } else {
      const matches = fieldMatches(input.value, title).filter(
        (x) =>
          input.value.length !== 1 || x.name.toLowerCase().startsWith(input.value.toLowerCase()),
      )
      for (const item of matches.slice(0, 6))
        add(
          '<span>' + esc(item.name) + '</span><small>' + esc(item.desc) + '</small>',
          () => choose(item),
          'fieldMatch',
        )
      add(icon('star') + '常用字段', () => fieldPicker(title, choose), 'allFields')
    }
    const buttons = Array.from(menu.children).filter((b) => !b.disabled)
    const highlight = (i) => {
      buttons.forEach((b, j) => b.classList.toggle('selected', i === j))
      buttons[i]?.scrollIntoView({ block: 'nearest' })
    }
    let active = 0
    menu.hidden = false
    menu.style.minWidth = Math.max(210, box.width) + 'px'
    const left = actions ? trigger.getBoundingClientRect().left : box.left
    menu.style.left = Math.max(6, Math.min(left, innerWidth - menu.offsetWidth - 8)) + 'px'
    menu.style.top =
      (box.bottom + menu.offsetHeight + 8 > innerHeight
        ? Math.max(6, box.top - menu.offsetHeight - 3)
        : box.bottom + 3) + 'px'
    if (!actions) highlight(active)
    input.setAttribute('aria-expanded', 'true')
    input.onkeydown = (e) => {
      if (menu.hidden || e.isComposing || e.ctrlKey || e.altKey) return
      if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault()
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
        highlight(active)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        buttons[active]?.click()
      } else if (['Escape', 'Tab'].includes(e.key)) hideFieldPopup()
    }
  }
  input.addEventListener('focus', () => show())
  input.addEventListener('click', () => show())
  input.addEventListener('input', (e) => {
    if (!e.isComposing) show()
  })
  trigger.onmousedown = (e) => e.preventDefault()
  trigger.onclick = () => {
    input.focus()
    show(true)
  }
}
function hideFieldPopup() {
  const el = $('fieldPopup')
  if (!el || el.hidden) return
  el.hidden = true
  el.anchor = null
  el.replaceChildren()
  document.querySelector('.fieldKey[aria-expanded=true]')?.setAttribute('aria-expanded', 'false')
}
function setupFields() {
  paths.sparkle = 'M11 4c0 5-3 8-8 8 5 0 8 3 8 8 0-5 3-8 8-8-5 0-8-3-8-8ZM19 2v5m-2.5-2.5h5'
  const menu = document.createElement('div')
  menu.id = 'fieldPopup'
  menu.hidden = true
  document.body.append(menu)
  for (const event of ['pointerdown', 'focusin'])
    document.addEventListener(event, (e) => {
      if (!e.target.closest('#fieldPopup,.fieldName')) hideFieldPopup()
    })
  document.addEventListener(
    'scroll',
    (e) => {
      if (menu.anchor && menu.anchor.getBoundingClientRect().top !== menu.anchorTop)
        hideFieldPopup()
    },
    true,
  )
  window.addEventListener('resize', hideFieldPopup)
  window.addEventListener('blur', hideFieldPopup)
}

function bulkFields(title, rows, apply) {
  const header = title === 'Header',
    cookie = title === 'Cookie',
    sep = header ? ':' : '='
  const format = header
    ? '每行一个请求头，格式为 名称: 值'
    : cookie
      ? '每行一个 名称=值，也可粘贴用分号分隔的 Cookie。'
      : '每行一个 名称=值，也可粘贴 URL 编码的参数串。'
  const raw = rows.map((p) => p.k + (header ? ': ' : '=') + p.v).join('\n')
  modal(
    '批量编辑 ' + title,
    '<p>' + format + '</p>' + area('raw', raw, 10),
    () => {
      const text = val('raw').replace(/\r\n/g, '\n')
      if (raw === text) return
      const next =
        !header && !cookie && !text.includes('\n') && text.includes('&')
          ? [...new URLSearchParams(text)].map(kv)
          : text
              .split(cookie ? /[;\n]/ : '\n')
              .filter((x) => x.trim())
              .map((s, i) => {
                const [k, v] = splitOnce(s, sep)
                if (!s.includes(sep) || !k.trim()) throw Error('第 ' + (i + 1) + ' 项格式不正确')
                return kv([k.trim(), header ? v.trimStart() : v])
              })
      const old = rows.slice()
      for (const x of next) {
        const j = old.findIndex((r) => r.k === x.k)
        if (j >= 0) x.on = old.splice(j, 1)[0].on
      }
      apply(next)
    },
    '应用',
  )
}
function grid(parent, title, rows, sync, read = false) {
  const tab = t,
    a = tab.data.extra,
    path = title === 'Path',
    editable = !path && !read
  const box = document.createElement('div')
  box.className = 'fieldGrid'
  box.dataset.kind = title
  parent.append(box)
  const prefix = title + ':'
  const cleanMeta = (key) => {
    if (key && !rows.some((x) => x.k === key)) delete a.params[prefix + key]
  }
  if (editable && Array.isArray(a.disabledParams?.[title]) && !rows.some((x) => !x.on)) {
    for (const off of a.disabledParams?.[title] || []) {
      if (typeof off?.k === 'string' && typeof off.v === 'string')
        rows.splice(off.index, 0, { k: off.k, v: off.v, on: false })
    }
  }
  function commit() {
    if (t !== tab || !box.isConnected) return
    if (editable) {
      const disabled = rows.flatMap(({ k, v, on }, index) => (!on && k ? [{ k, v, index }] : []))
      if (disabled.length) {
        if (
          !a.disabledParams ||
          typeof a.disabledParams !== 'object' ||
          Array.isArray(a.disabledParams)
        )
          a.disabledParams = {}
        a.disabledParams[title] = disabled
      } else if (a.disabledParams) {
        delete a.disabledParams[title]
        if (!Object.keys(a.disabledParams).length) delete a.disabledParams
      }
    }
    const active = rows.filter((p) => p.on && p.k)
    sync(active)
    edit()
    const labels = { Query: 'Params', Header: 'Headers', Cookie: 'Cookies', Form: 'Body' }
    const badge = [...$('panels').children].find(
      (el) => el.firstChild?.textContent.trim() === labels[title],
    )
    if (badge) {
      let count = active.length
      if (title === 'Header')
        count = active.filter(
          (p) => !['cookie', 'content-type', 'authorization'].includes(p.k.toLowerCase()),
        ).length
      if (title === 'Query') count += pathRows(tab.data).length
      if (title === 'Form') count = tab.data.body ? 1 : 0
      badge.innerHTML = labels[title] + (count ? ' <em>' + count + '</em>' : '')
    }
  }
  function render() {
    hideFieldPopup()
    const heading = read || title === 'Query' || path ? '<p>' + title + ' 参数</p>' : ''
    box.innerHTML =
      heading +
      '<table><colgroup><col width="42"><col width="23%"><col width="27%"><col width="125"><col><col width="30"></colgroup><thead><tr><th></th><th>参数名</th><th>' +
      (tab.mode === '运行' ? '参数值' : '示例值') +
      '</th><th>类型</th><th colspan="2"><div class="fieldTools">说明<span class="space"></span></div></th></tr></thead><tbody></tbody></table>'
    const table = box.querySelector('tbody')
    const all = document.createElement('input')
    all.type = 'checkbox'
    all.title = '全部启用或停用'
    function selectionState() {
      const n = rows.filter((x) => x.on).length
      all.disabled = !rows.length
      all.checked = !!n && n === rows.length
      all.indeterminate = !!n && n < rows.length
    }
    if (editable) {
      box.querySelector('th').append(all)
      all.oninput = () => {
        for (const x of rows) x.on = all.checked
        commit()
        render()
      }
      const tools = box.querySelector('.fieldTools')
      btn(
        tools,
        icon('sparkle'),
        () => table.querySelector('tr:last-child .fieldActions').click(),
        'fieldShortcut',
        '常用字段与 AI 命名',
      )
      btn(
        tools,
        icon('code') + '批量编辑',
        () =>
          bulkFields(title, rows, (next) => {
            if (!box.isConnected || t !== tab) throw Error('接口已更新，请重新打开批量编辑')
            const old = rows.splice(0, rows.length, ...next)
            for (const item of old) cleanMeta(item.k)
            commit()
            render()
          }),
        'bulkEdit',
      )
      selectionState()
    }
    let moving = null
    function move(from, to) {
      if (from === to || from < 0 || to < 0 || to >= rows.length) return
      rows.splice(to, 0, ...rows.splice(from, 1))
      commit()
      render()
      table.rows[to].querySelector('.fieldDrag').focus()
    }
    function line(item, index, fresh = false) {
      const tr = table.insertRow()
      let meta = a.params?.[prefix + item.k] || {}
      if (read) {
        tr.innerHTML =
          '<td></td>' +
          [item.k, item.v, meta.type || 'string', meta.desc]
            .map((v) => '<td>' + esc(v) + '</td>')
            .join('') +
          '<td></td>'
        return
      }
      tr.innerHTML =
        '<td><div class="fieldState"><button type="button" draggable="true" class="fieldDrag" title="拖动排序，或按 Alt + ↑ / ↓">⠿</button><input type="checkbox" aria-label="启用参数"></div></td>' +
        '<td><div class="fieldName"><input class="fieldKey" autocomplete="off" placeholder="添加参数" aria-label="参数名" aria-controls="fieldPopup"><button type="button" class="fieldActions" title="AI 命名与常用字段">' +
        icon('sparkle') +
        '</button></div></td>' +
        '<td><input aria-label="参数值" class="fieldValue"></td><td><div class="fieldType"><select title="类型">' +
        options(fieldTypes, meta.type) +
        '</select><button class="fieldRequired" type="button" title="标记为必填">∗</button></div></td>' +
        '<td><input class="fieldDesc" aria-label="说明"></td><td><button type="button" class="fieldRemove" title="删除参数">⊖</button></td>'
      const [on, k, v, type, desc] = tr.querySelectorAll('input,select')
      const [drag, trigger, required, del] = tr.querySelectorAll('button')
      k.value = item.k
      v.value = item.v
      desc.value = meta.desc || ''
      k.readOnly = path
      trigger.hidden = path
      required.setAttribute('aria-pressed', String(path || !!meta.required))
      required.disabled = path
      function state() {
        drag.hidden = del.hidden = path || fresh
        on.disabled = path || fresh
        on.checked = item.on
        tr.classList.toggle('inactive', !item.on)
        tr.classList.toggle('fresh', fresh)
      }
      state()
      function currentMeta() {
        return {
          ...meta,
          type: type.value,
          desc: desc.value,
          required: required.getAttribute('aria-pressed') === 'true',
        }
      }
      function update() {
        if (fresh) {
          fresh = false
          rows.push(item)
          state()
          line(kv(['', '']), rows.length, true)
        }
        const old = item.k
        Object.assign(item, { k: k.value, v: v.value, on: on.checked })
        if (old !== item.k) {
          cleanMeta(old)
          const existing = a.params[prefix + item.k]
          if (existing) {
            meta = existing
            type.value = existing.type || 'string'
            desc.value = existing.desc || ''
            required.setAttribute('aria-pressed', String(!!existing.required))
          }
        }
        if (item.k) {
          meta = currentMeta()
          a.params[prefix + item.k] = meta
        }
        state()
        selectionState()
        commit()
      }
      for (const el of [on, k, v, type, desc]) el.oninput = update
      required.onclick = () => {
        required.setAttribute(
          'aria-pressed',
          String(required.getAttribute('aria-pressed') !== 'true'),
        )
        update()
      }
      if (!editable) return
      bindFieldName(k, trigger, title, currentMeta, (x) => {
        if (!tr.isConnected || t !== tab) return note('接口已更新，请重新选择字段')
        k.value = x.name
        if (x.type) type.value = x.type
        if (x.desc && !desc.value) desc.value = x.desc
        update()
        v.focus()
      })
      del.onclick = () => {
        rows.splice(index, 1)
        cleanMeta(item.k)
        commit()
        render()
      }
      drag.onkeydown = (e) => {
        if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return
        e.preventDefault()
        move(index, index + (e.key === 'ArrowUp' ? -1 : 1))
      }
      drag.ondragstart = (e) => {
        moving = index
        e.dataTransfer.setData('application/only-post-field', String(index))
        e.dataTransfer.effectAllowed = 'move'
      }
      drag.ondragend = () => {
        moving = null
      }
      tr.ondragover = (e) => {
        if (moving === null) return
        e.preventDefault()
        tr.classList.add('fieldTarget')
      }
      tr.ondragleave = () => tr.classList.remove('fieldTarget')
      tr.ondrop = (e) => {
        if (moving === null) return
        e.preventDefault()
        tr.classList.remove('fieldTarget')
        move(moving, Math.min(index, rows.length - 1))
        moving = null
      }
    }
    rows.forEach((r, i) => line(r, i))
    if (editable) line(kv(['', '']), rows.length, true)
  }
  render()
}
