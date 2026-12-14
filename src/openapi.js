function previewOpenapi(documentInput, module, folder) {
  const el = $('apiInput')
  $('confirm').disabled = true
  call('preview_changes', { document: documentInput, module, folder }, (report) => {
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
    const warnings = report.warnings
      .map((s) => '<p class="specWarning">' + esc(s) + '</p>')
      .join('')
    modal(
      '同步预览 · ' + module + (folder ? ' / ' + folder : ''),
      '<div id="specPreview"><p>OpenAPI 3.1　·　保留未列出的 ' +
        report.retained.length +
        ' 个接口，不发送请求。</p>' +
        (folder ? '<p>数据模型由整个模块共享，请核对模型变更。</p>' : '') +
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
          if (folder) {
            fold.delete('module:' + module)
            fold.delete('api:' + module)
            const parts = folder.split('/')
            for (let i = 1; i <= parts.length; i++)
              fold.delete(JSON.stringify([module, parts.slice(0, i).join('/')]))
          }
          switchSide('接口管理')
          note('已同步 ' + module + (folder ? ' / ' + folder : ''))
        })
        return false
      },
      '应用变更',
    )
  })
}
function exportSpec(module = currentModule(), scope = {}, label = module) {
  call('export_openapi', { module, ...scope }, (r) => {
    if (r.error) {
      modal('导出检查未通过', '<p>' + esc(r.error) + '</p>')
      return
    }
    const text = JSON.stringify(r, null, 2)
    modal(
      'OpenAPI 3.1 · ' + label,
      '<div id="exportSpec"><p>包含文档中的示例和扩展字段，请检查敏感信息后分享。</p>' +
        area('specText', text, 15) +
        '<section><button type="button" class="box" id="copySpec">复制 JSON</button><button type="button" class="primary" id="downloadSpec">下载 openapi.json</button><small id="specCopyResult"></small></section></div>',
      null,
      '关闭',
    )
    $('specText').readOnly = true
    click('downloadSpec', () => {
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url
      link.download = 'openapi.json'
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    })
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
          if (!op?.responses || Array.isArray(op))
            throw Error('需要完整的 Operation 对象和 responses')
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
