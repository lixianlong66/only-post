import {readFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
export async function verifyOpenApi({ call, ui, port }) {
  const all = await call('')
  if (process.argv.includes('--package')) {
    const document=JSON.parse(readFileSync(join(dirname(process.argv[2]),'OpenAPI-example.json'),'utf8'))
    const report=await call('preview_changes',{module:'用户中心',document})
    assert.equal(report.changes.length,4)
    console.log('PASS: bundled OpenAPI document, 3 models and 1 operation')
  }
  const seen = new Set()
  const tool = (n, ...args) => {
    seen.add(n)
    return call(n, ...args)
  }
  const m = { module: 'Java' }
  const schema = {
    type: 'object',
    required: ['name'],
    properties: { name: { type: 'string', minLength: 2, examples: ['张三'] } },
  }
  const ref = (name) => ({ $ref: '#/components/schemas/' + name })
  const content = (name) => ({ 'application/json': { schema: ref(name) } })
  const op = {
    operationId: 'saveUser',
    summary: '保存用户',
    tags: ['用户'],
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', example: 3 } }],
    requestBody: { content: content('UserDTO') },
    responses: { 201: { description: 'created', content: content('Result') } },
  }
  const document = {
    openapi: '3.1.0',
    info: { title: 'Demo', version: '1' },
    paths: { '/demo/{id}': { post: op } },
    components: {
      schemas: { UserDTO: schema, Result: { type: 'object', properties: { data: ref('UserDTO') } } },
    },
  }
  const payload = { ...m, document }
  await tool('create_module', { name: 'Demo' })
  await tool('update_module', { name: 'Demo', newName: 'Tmp' })
  await tool('delete_module', { name: 'Tmp' })
  await tool('list_modules')
  await tool('validate_openapi', { document })
  const plan = await tool('sync_openapi', payload)
  assert.equal((await call('list_requests')).length, 0)
  await tool('apply_changes', { previewId: plan.previewId })
  await tool('apply_changes', { previewId: plan.previewId }, 400)
  const { id } = (await call('list_requests'))[0]
  const get = () => call('get_request', { id })
  assert.deepEqual((await tool('export_openapi', m)).paths, document.paths)
  const dto = { ...m, name: 'UserDTO' }
  assert.equal((await tool('list_models', m)).length, 2)
  assert.deepEqual((await tool('get_model', dto)).schema, schema)
  const refs = await tool('get_model_references', dto)
  assert.equal(refs.requests[0].id, id)
  assert.equal(refs.components.length, 1)
  await tool('delete_model', dto, 400)
  assert.equal((await tool('validate_schema', { ...dto, instance: { name: 'a' } })).valid, false)
  assert.equal(
    (await tool('validate_schema', { ...m, name: 'Result', instance: { data: { name: 'AB' } } })).valid,
    true,
  )
  await tool('update_model', { ...dto, schema: { ...schema, example: { name: '更新' } } })
  assert.equal(JSON.parse((await get()).body).name, '更新')
  const other = { ...m, name: 'Other' }
  await tool('create_model', { ...other, schema })
  await tool('delete_model', other)
  await tool('create_folder', other)
  await tool('list_folders', m)
  await tool('move_folder', { ...other, newName: 'Empty' })
  await tool('delete_folder', { ...m, name: 'Empty' })
  await tool('save_component', { ...other, type: '请求头', content: 'X-Test: demo' })
  await tool('list_components', m)
  await tool('delete_component', other)
  const env = { name: 'Echo', base: 'http://127.0.0.1:' + port }
  await tool('save_environment', env)
  await tool('set_variable', { name: 'Echo', key: 'tenant', value: 'dev' })
  await tool('select_environment', { name: 'Echo' })
  await tool('list_environments')
  await tool('save_environment', { ...env, name: 'Unused' })
  await tool('delete_environment', { name: 'Unused' })
  const c = { id, name: 'local' }
  assert.equal((await tool('list_cases', { id })).length, 1)
  await tool('create_case', {
    ...c,
    data: { expected: '200', asserts: 'method=POST', headers: 'X-Test: {{tenant}}' },
  })
  let out = await tool('run_case', c)
  assert.equal(out.passed, true)
  assert.equal(JSON.parse(out.body).header, 'dev')
  await tool('update_case', { ...c, data: { asserts: 'method=PUT' } })
  assert.equal((await tool('run_case', c)).passed, false)
  await tool('delete_case', c)
  await tool('save_mock', { id, data: { status: '200', body: '{}', headers: '' } })
  assert.equal((await tool('get_mock', { id })).body, '{}')
  const preview = await tool('preview_changes', payload)
  await call('update_request', { id, body: '{"custom":true}' })
  await tool('apply_changes', { previewId: preview.previewId }, 400)
  await tool('apply_changes', { previewId: (await tool('preview_changes', payload)).previewId })
  assert.equal(JSON.parse((await get()).body).custom, true)
  await tool('import_openapi', { module: 'Imported', document })
  assert.equal(seen.size, all.length - 6)
  console.log(
    'PASS: all ' +
      seen.size +
      ' new HTTP tools, local HTTP assertions, stale plans, nested schema and manual edits',
  )
  await ui(
    "importCenter();$('specModule').value='UI模块';$('apiInput').value=" +
      JSON.stringify(JSON.stringify(document)) +
      ";$('confirm').click()",
  )
  await pause(550)
  assert.ok(await ui("!!$('specPreview')"), await ui("$('dialog').textContent"))
  await ui("$('confirm').click()")
  await pause(450)
  assert.ok(await ui("$('list').textContent.includes('UI模块')"))
  await ui("exportSpec('UI模块')")
  await pause(350)
  assert.equal(
    await ui("JSON.parse($('specText').value).paths['/demo/{id}'].post.operationId"),
    'saveUser',
  )
  await ui(
    "$('dialog').close();newHttp('UI模块');t.data.name='手工接口';t.data.method='POST';t.data.url='/manual/{id}';draw();document.querySelectorAll('.schemaBar select').forEach((s,i)=>{s.value=i?'Result':'UserDTO';s.dispatchEvent(new Event('change'))});save()",
  )
  await pause(500)
  const manual = (await call('list_requests')).find((r) => r.name === '手工接口')
  assert.ok(manual)
  const record = await call('get_request', { id: manual.id })
  assert.equal(JSON.parse(record.body).name, '张三')
  assert.equal(JSON.parse(record.extra.example).data.name, '张三')
  assert.equal(
    (await call('export_openapi', { module: 'UI模块' })).paths['/manual/{id}'].post.parameters[0].name,
    'id',
  )
  console.log('PASS: design page binding and generated request/response')
  console.log('PASS: native import dialog, live tree, preview, apply, export')
}
