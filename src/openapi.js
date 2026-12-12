// The renderer never writes the native OpenAPI snapshot. Persist only editable UI settings.
function syncWorkspace(workspace, name, ai, result, id) {
  const settingsWrite = name === 'save_settings'
  if (!settingsWrite || result?.error) Object.assign(cfg, workspace)
  const changed = []
  for (const x of tabs) {
    const row = byId(x.data.id)
    if (!row || JSON.stringify(row) === x.base || x.dirty || x.saving) continue
    delete x.Query
    delete x.Headers
    delete x.Cookies
    Object.assign(x, newTab(row, x.mode))
    changed.push(x)
  }
  if (name === 'run_case' && !result?.error) {
    let row = byId(id)
    if (row && !t?.dirty) openRow(row, '运行')
    let x = tabs.find((z) => z.data.id === id)
    if (x) {
      x.result = result
      x.actual = null
      x.output = 'Body'
      x.assertions = result.passed ? ['✓ 用例通过'] : result.failures.map((s) => '× ' + s)
      if (x === t) draw()
    }
  }
  if (changed.includes(t)) draw()
  else if (!settingsWrite || result?.error) {
    tree()
    drawTabs()
    $('env').innerHTML = options(['请选择环境', ...cfg.envs.map((e) => e.name)], cfg.env || '请选择环境')
    $('env').classList.toggle('unset', !cfg.env)
    $('env').title = env().base
  }
  if (!result?.error && (name === 'apply_changes' || name === 'import_openapi')) {
    const row = db.find((r) => moduleOf(r) === result?.module)
    if (row && !t?.dirty) openRow(row, '接口')
  }
  if (ai)
    note(
      'AI · ' +
        (result?.error || name + (result?.passed === false ? ' · 断言失败' : ' · 完成')) +
        (t?.dirty ? ' · 已保留草稿' : ''),
    )
}
function previewOpenapi(documentInput, module) {
  const el = $('apiInput')
  $('confirm').disabled = true
  call('preview_changes', { document: documentInput, module }, (report) => {
    if (!el?.isConnected || !$('dialog').open) return
    $('confirm').disabled = false
    if (report.error) {
      $('specError').textContent = report.error
      return
    }
    const labels = {
      create_request: '新增接口',
      update_request: '更新接口',
      create_model: '新增模型',
      update_model: '更新模型',
      unchanged: '无变更',
    }
    const rows = report.changes
      .map(
        (x) =>
          '<tr><td>' +
          labels[x.action] +
          '</td><td>' +
          esc(x.name) +
          '</td><td>' +
          esc((x.method || '').toUpperCase() + ' ' + (x.path || '')) +
          '</td></tr>',
      )
      .join('')
    const warnings = report.warnings.map((s) => '<p class="specWarning">' + esc(s) + '</p>').join('')
    modal(
      '同步预览 · ' + module,
      '<div id="specPreview"><p>OpenAPI 3.1　·　保留未列出的 ' +
        report.retained.length +
        ' 个接口，不发送请求。</p>' +
        warnings +
        '<table><thead><tr><th>变更</th><th>名称</th><th>定义</th></tr></thead><tbody>' +
        rows +
        '</tbody></table><p class="err" id="specError"></p></div>',
      () => {
        const panel = $('specPreview')
        $('confirm').disabled = true
        call('apply_changes', { previewId: report.previewId }, (r) => {
          if (!panel.isConnected) return
          if (r.error) {
            $('specError').textContent = r.error
            $('confirm').disabled = false
            return
          }
          $('dialog').close()
          switchSide('接口管理')
          note('已同步模块 ' + module)
        })
        return false
      },
      '应用变更',
    )
  })
}
function exportSpec(module = currentModule()) {
  call('export_openapi', { module }, (r) => {
    if (r.error) {
      modal('导出检查未通过', '<p>' + esc(r.error) + '</p>')
      return
    }
    const text = JSON.stringify(r, null, 2)
    modal(
      'OpenAPI 3.1 · ' + module,
      '<div id="exportSpec"><p>包含文档中的示例和扩展字段，请检查敏感信息后分享。</p>' +
        area('specText', text, 15) +
        '<section><button type="button" class="box" id="copySpec">复制 JSON</button><small id="specCopyResult"></small></section></div>',
      null,
      '关闭',
    )
    $('specText').readOnly = true
    click('copySpec', async () => {
      const box = $('specText')
      box.select()
      try {
        await navigator.clipboard.writeText(text)
        $('specCopyResult').textContent = '已复制'
      } catch {
        $('specCopyResult').textContent = document.execCommand('copy') ? '已复制' : '请按 Ctrl + C'
      }
    })
  })
}
function modelLinks(item) {
  call('get_model_references', { module: item.module, name: item.name }, (r) => {
    if (r.error) return note(r.error)
    modal(
      '引用关系 · ' + item.name,
      '<p>关联组件 ' +
        r.components.length +
        '　关联接口 ' +
        r.requests.length +
        '</p><div id="modelLinks"></div>',
      null,
      '关闭',
    )
    for (let k of r.components) {
      let p = document.createElement('p')
      p.textContent = k
      $('modelLinks').append(p)
    }
    for (const req of r.requests)
      btn(
        $('modelLinks'),
        esc(req.name),
        () => {
          $('dialog').close()
          openRow(byId(req.id), '接口')
        },
        'box',
      )
  })
}
function modelEditor(r, editor) {
  const m = moduleOf(r),
    a = r.extra,
    models = cfg.resources.filter((x) => x.kind === '数据模型' && x.module === m)
  const bar = document.createElement('section')
  bar.className = 'schemaBar'
  editor.append(bar)
  for (const isRequest of [true, false]) {
    const status = a.expected || '200'
    const location = isRequest ? a.operation?.requestBody : a.operation?.responses?.[status]
    const ref = location?.content?.['application/json']?.schema?.$ref
    const select = document.createElement('select')
    select.add(new Option(isRequest ? '关联请求模型' : '关联响应模型', ''))
    for (const model of models)
      select.add(new Option((isRequest ? '请求 · ' : '响应 · ') + model.name, model.name))
    select.value = ref?.split('/').pop() || ''
    select.onchange = () => {
      const model = models.find((x) => x.name === select.value)
      a.operation ??= { responses: { [status]: { description: '响应' } } }
      const op = a.operation
      op.responses ??= {}
      const target = isRequest
        ? (op.requestBody ??= {})
        : (op.responses[status] ??= { description: '响应' })
      target.content ??= {}
      const media = (target.content['application/json'] ??= {})
      if (!model) {
        delete media.schema
        if (isRequest) delete a.bodyModel
        edit()
        return
      }
      media.schema = { $ref: '#/components/schemas/' + model.name }
      if (isRequest) {
        a.bodyModel = model.name
        a.bodyType = 'JSON'
        header(r, 'Content-Type', 'application/json')
      }
      edit()
      note('已关联 ' + model.name + '，保存后按模型更新自动示例')
    }
    bar.append(select)
  }
  btn(
    bar,
    '编辑 OpenAPI 操作',
    () =>
      modal(
        'OpenAPI Operation · ' + r.method,
        area(
          'opText',
          JSON.stringify(a.operation || { responses: { 200: { description: '成功' } } }, null, 2),
          14,
        ),
        () => {
          const op = JSON.parse(val('opText'))
          if (!op?.responses || Array.isArray(op)) throw Error('需要完整的 Operation 对象和 responses')
          a.operation = op
          delete a.bodyModel
          edit()
          draw()
        },
        '更新草稿',
      ),
    'box',
  )
}
