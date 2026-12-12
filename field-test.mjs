import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

async function wait(ui, expr) {
  for (let i = 0; i < 100; i++) {
    if (await ui(expr)) return
    await pause(60)
  }
  throw Error(
    'timeout ' +
      expr +
      ' ' +
      (await ui(
        "[$('heading').textContent,$('importStatus')?.textContent,$('specError')?.textContent,$('note').textContent]",
      )),
  )
}
export async function verifyFields({ ui, call, dir, server }) {
  await ui(
    "window.findEl=s=>document.querySelector(s);window.change=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input'))};blank();t.data.name='field-test';t.data.url='/sample';t.data.headers='Cookie: i=sample==';t.part='Cookies';draw();findEl('.fieldKey').focus()",
  )
  await pause(100)
  await wait(ui, "!$('fieldPopup').hidden&&findEl('.fieldMatch span')?.textContent==='id'")
  await ui('screenshot-fields')
  await ui("findEl('.fieldKey').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))")
  assert.equal(await ui('t.data.headers'), 'Cookie: id=sample==')
  await ui(
    "change(findEl('.fieldKey'),'authDemo');change(findEl('.fieldDesc'),'用户编号');change(findEl('.fieldType select'),'integer');findEl('.fieldRequired').click();findEl('.fieldActions').click()",
  )
  await ui('screenshot-field-menu')
  assert.ok(await ui("!!findEl('.nameAction')&&!!findEl('.pickAction')"))
  await ui("findEl('.saveField').click()")
  await wait(ui, "cfg.commonFields.some(x=>x.name==='authDemo')")
  assert.deepEqual(await ui('cfg.commonFields[0]'), {
    name: 'authDemo',
    type: 'integer',
    desc: '用户编号',
  })
  assert.equal(await ui("Object.keys(t.data.extra.params).join(',')"), 'Cookie:authDemo')
  await ui(
    "findEl('.fresh .fieldActions').click();findEl('.pickAction').click();change($('fieldSearch'),'authDemo');findEl('.pickField').click()",
  )
  assert.equal(await ui('t.data.headers'), 'Cookie: authDemo=sample==; authDemo=')
  await ui(
    "document.querySelectorAll('.fieldRemove')[1].click();findEl('.fresh .fieldActions').click();findEl('.nameAction').click();change($('fieldMeaning'),'用户编号');findEl('#localNames button').click();$('confirm').click()",
  )
  assert.equal(await ui('t.data.headers'), 'Cookie: authDemo=sample==; userId=')
  await ui(
    "findEl('.bulkEdit').click();$('raw').value='authDemo=sample==; userId=2; foo={{session}}';$('confirm').click()",
  )
  assert.equal(await ui('t.data.headers'), 'Cookie: authDemo=sample==; userId=2; foo={{session}}')
  await ui(
    "findEl('.fieldDrag').dispatchEvent(new KeyboardEvent('keydown',{altKey:true,key:'ArrowDown'}))",
  )
  assert.equal(await ui('t.data.headers'), 'Cookie: userId=2; authDemo=sample==; foo={{session}}')
  await ui(
    "window.dragRow=()=>{const dataTransfer=new DataTransfer();const evt=type=>new DragEvent(type,{dataTransfer,bubbles:true,cancelable:true});findEl('.fieldDrag').dispatchEvent(evt('dragstart'));const next=findEl('tbody tr:nth-child(2)');next.dispatchEvent(evt('dragover'));next.dispatchEvent(evt('drop'))};dragRow()",
  )
  assert.equal(await ui('t.data.headers'), 'Cookie: authDemo=sample==; userId=2; foo={{session}}')
  await ui('dragRow()')
  await ui("findEl('.fieldGrid th input').click()")
  assert.equal(await ui('t.data.headers'), '')
  await ui(
    "findEl('.fieldGrid th input').click();document.querySelectorAll('tbody input[type=checkbox]')[2].click();save()",
  )
  await wait(ui, '!!t.data.id&&!t.saving')
  const saved = await call('get_request', { id: await ui('t.data.id') })
  assert.equal(saved.headers, 'Cookie: userId=2; authDemo=sample==')
  assert.equal(saved.extra.params['Cookie:authDemo'].required, true)
  assert.equal(saved.extra.disabledParams.Cookie[0].v, '{{session}}')
  await ui(
    "t.part='Params';panels();findEl('.bulkEdit').click();$('raw').value='a=1&b=2%3D3';$('confirm').click()",
  )
  assert.equal(await ui('t.data.url'), '/sample?a=1&b=2%3D3')
  await ui(
    "t.part='Headers';panels();findEl('.bulkEdit').click();$('raw').value+='\\nX-Test: a:b';$('confirm').click()",
  )
  assert.ok(await ui("t.data.headers.includes('X-Test: a:b')"))
  console.log(
    'PASS: autocomplete, metadata, templates, offline names, cookie/query/header batch, ordering, disabled rows',
  )
  await ui(
    "window.realCall=call;call=(name,args,cb)=>{if(args?.extra?.localNaming)args.url=args.url.replace('127.0.0.1:11434','127.0.0.1:" +
      server.address().port +
      "');return realCall(name,args,cb)};findEl('.fresh .fieldActions').click();findEl('.nameAction').click();change($('fieldMeaning'),'租户编号')",
  )
  await wait(ui, "!$('generateName').disabled")
  await ui("$('generateName').click()")
  await wait(ui, "!!findEl('#modelNames button')")
  assert.equal(server.lastNamingRequest.headers.cookie, undefined)
  assert.equal(server.lastNamingRequest.headers.authorization, undefined)
  assert.equal(JSON.stringify(server.lastNamingRequest.body).includes('sample=='), false)
  assert.deepEqual(JSON.parse(server.lastNamingRequest.body.messages[1].content), {
    meaning: '租户编号',
    location: 'Header',
  })
  await ui("findEl('#modelNames button').click();$('confirm').click();call=realCall")
  assert.ok(await ui("t.data.headers.includes('tenantKey:')"))
  console.log('PASS: parameter drag, mock Ollama generation and request data isolation')
  const bad = join(dir, 'bad.json'),
    good = join(dir, '导入测试.json')
  writeFileSync(bad, '{invalid')
  writeFileSync(
    good,
    '\uFEFF' + JSON.stringify([{ name: 'dropped', url: '/local', method: 'GET' }]),
  )
  const before = (await call('list_requests')).length
  await ui.dropFile([good])
  await wait(ui, "$('apiInput')?.value.includes('dropped')")
  await ui('screenshot-drop')
  await ui.dropFile([bad])
  await wait(ui, "$('importStatus').classList.contains('err')")
  assert.ok(await ui("val('apiInput').includes('dropped')"))
  const large = join(dir, 'large.json')
  writeFileSync(large, Buffer.alloc(16 * 1024 * 1024 + 1))
  await ui.dropFile([large])
  await wait(ui, "$('importStatus').textContent.includes('超过')")
  assert.ok(await ui("val('apiInput').includes('dropped')"))
  await ui.dropFile([good, bad])
  await wait(ui, "$('importStatus').textContent.includes('一个文件')")
  await ui.dropFile([good])
  await wait(ui, "$('importStatus').textContent.includes('导入测试.json')")
  await ui("$('confirm').click()")
  assert.equal((await call('list_requests')).length, before)
  await ui("$('confirm').click()")
  await wait(ui, "db.some(x=>x.name==='dropped')")
  await ui(
    "window.treeMove=()=>{const dataTransfer=new DataTransfer();const evt=type=>new DragEvent(type,{dataTransfer,bubbles:true,cancelable:true});const endpoint=[...document.querySelectorAll('.endpoint')].find(el=>el.textContent.includes('dropped'));endpoint.dispatchEvent(evt('dragstart'));const dest=[...document.querySelectorAll('.moduleRow')].find(el=>el.textContent.includes('新模块'));dest.dispatchEvent(evt('dragover'));dest.dispatchEvent(evt('drop'))};treeMove()",
  )
  await wait(ui, "db.some(x=>x.name==='dropped'&&moduleOf(x)==='新模块')")
  await ui("importCenter();$('specModule').value='DropModule'")
  await ui.dropFile([resolve('OpenAPI-example.json')])
  await wait(ui, "$('apiInput').value.includes('openapi')")
  await ui("$('confirm').click()")
  await wait(ui, "!!$('specPreview')")
  assert.equal((await call('list_requests')).length, before + 1)
  await ui("$('confirm').click()")
  await wait(ui, "db.some(x=>moduleOf(x)==='DropModule')")
  assert.equal((await call('list_requests')).length, before + 2)
  console.log(
    'PASS: WebView2 CDP file drag at main window and dialog, BOM, invalid/multiple, explicit confirmation, OpenAPI preview/apply',
  )
}
export async function verifyRestart(ui) {
  await wait(ui, "cfg.commonFields.some(x=>x.name==='authDemo')")
  await ui("openRow(db.find(x=>x.name==='field-test'),'运行')")
  await wait(ui, "t?.data.name==='field-test'")
  await ui("t.part='Cookies';panels()")
  assert.ok(await ui("t.Cookies[2].on===false && t.Cookies[2].v==='{{session}}'"))
  await ui(
    "document.querySelector('.fieldActions').click();document.querySelector('.pickAction').click();document.querySelector('.removeField').click()",
  )
  assert.equal(await ui('cfg.commonFields.length'), 0)
  console.log('PASS: field templates and disabled cookies survive restart, custom field removal')
}
