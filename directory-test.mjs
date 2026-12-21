import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
export async function verifyDirectory(ui, call, dir) {
  async function wait(expr) {
    for (let i = 0; i < 120; i++) {
      if (await ui(expr)) return
      await pause(50)
    }
    throw Error(
      expr +
        ' ' +
        JSON.stringify(
          await ui(
            "[cfg.sideWidth,pending.size,$('heading').textContent,$('specError')?.textContent,$('note').textContent]",
          ),
        ),
    )
  }
  await ui("$('dialog').close();hideMenu();hideFieldPopup()")
  await wait("!pending.size && !$('dialog').open")
  await ui("blank();$('url').value='/demo';$('url').dispatchEvent(new Event('input'))")
  assert.ok(
    await ui(
      "$('baseLink').textContent===env().base && $('baseLink').offsetWidth>70 && resolve(t.data).url===env().base+'/demo'",
    ),
  )
  await pause(180)
  const [x, y, w] = await ui(
    "(()=>{let r=divider.getBoundingClientRect();return [r.x+4,r.y+100,document.querySelector('aside').offsetWidth]})()",
  )
  for (const [type, dx] of [
    ['mousePressed', 0],
    ['mouseMoved', 82],
    ['mouseReleased', 82],
  ]) {
    await ui.command('Input.dispatchMouseEvent', {
      type,
      x: x + dx,
      y,
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: 1,
    })
  }
  await wait('!pending.size && cfg.sideWidth===' + (w + 82))
  await ui("divider.dispatchEvent(new MouseEvent('dblclick'))")
  await wait("!pending.size && document.querySelector('aside').offsetWidth===" + w)
  for (const [group, url] of [
    ['Demo/Target', '/first'],
    ['Demo/Target/Child', '/nested'],
    ['Demo/Target2', '/sibling'],
  ]) {
    await call('create_request', { name: url, group, url, extra: { module: 'Scoped' } })
  }
  await wait("db.some(x=>x.url==='/sibling') && !pending.size")
  await ui(
    "switchSide('接口管理');window.contextChoice=(name,choice)=>{const row=[...document.querySelectorAll('#list .row')].find(r=>[...r.querySelectorAll('span')].some(s=>s.textContent===name));if(!row)throw Error(name+' '+$('list').innerText);row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));[...$('menu').children].find(b=>b.textContent===choice).click()};contextChoice('Target','导入 OpenAPI JSON')",
  )
  assert.equal(await ui("val('specModule')"), 'Scoped')
  const file = join(dir, 'source.json')
  writeFileSync(
    file,
    JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'test', version: '1' },
      paths: {
        '/imported': {
          post: {
            summary: 'ScopedPost',
            tags: ['Wrong'],
            responses: {
              200: {
                description: 'ok',
                content: { 'application/json': { schema: { $ref: '#/components/schemas/A' } } },
              },
            },
          },
          get: { summary: 'ScopedGet', responses: { 200: { description: 'ok' } } },
        },
      },
      components: {
        schemas: {
          A: { type: 'object', properties: { b: { $ref: '#/components/schemas/B' } } },
          B: { type: 'string' },
          Unused: { type: 'integer' },
        },
      },
    }),
  )
  await ui.dropFile([file])
  await wait("val('apiInput').includes('ScopedPost')")
  await ui("$('confirm').click()")
  await wait("!!$('specPreview')")
  await ui("$('confirm').click()")
  await wait("db.some(x=>x.group==='Demo/Target' && x.name==='ScopedPost') && !pending.size")
  await ui("contextChoice('Target','导出 OpenAPI JSON')")
  await wait("$('dialog').open && !!$('specText')")
  const doc = await ui("JSON.parse(val('specText'))")
  assert.deepEqual(Object.keys(doc.paths).sort(), ['/first', '/imported', '/nested'])
  assert.deepEqual(Object.keys(doc.components.schemas).sort(), ['A', 'B'])
  await ui("$('cancel').click();contextChoice('ScopedPost','导出 OpenAPI JSON')")
  await wait("$('dialog').open && !!$('specText')")
  const single = await ui("JSON.parse(val('specText'))")
  assert.deepEqual(Object.keys(single.paths), ['/imported'])
  assert.deepEqual(Object.keys(single.paths['/imported']), ['post'])
  await ui.command('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir })
  await ui("$('downloadSpec').click()")
  const downloaded = join(dir, 'openapi.json')
  for (let i = 0; i < 100 && !existsSync(downloaded); i++) await pause(50)
  assert.deepEqual(JSON.parse(readFileSync(downloaded)), single)
  await ui(
    "$('cancel').click();window.findTreeRow=name=>[...$('list').querySelectorAll('.row')].find(r=>[...r.querySelectorAll('span')].some(s=>s.textContent===name));findTreeRow('ScopedPost').click()",
  )
  await wait("t?.data.name==='ScopedPost' && !pending.size")
  await ui("findTreeRow('Child').click();findTreeRow('Target').click();$('collapseNode').click()")
  assert.ok(
    await ui("!findTreeRow('/nested') && !findTreeRow('ScopedPost') && !!findTreeRow('/sibling')"),
  )
  await ui("$('expandNode').click()")
  assert.ok(await ui("!!findTreeRow('/nested') && !!findTreeRow('ScopedPost')"))
  await ui(
    "$('collapseNode').click();$('search').value='other';$('search').dispatchEvent(new Event('input'));$('locateApi').click()",
  )
  assert.ok(await ui("!val('search') && findTreeRow('ScopedPost').classList.contains('active')"))
  await ui("$('expandNode').click()")
  assert.ok(
    await ui("findTreeRow('ScopedPost').nextElementSibling.textContent.includes('默认用例')"),
  )
  await ui("$('collapseNode').click()")
  assert.ok(
    await ui("!findTreeRow('ScopedPost').nextElementSibling.textContent.includes('默认用例')"),
  )
  for (const width of [195, 271, 367]) {
    assert.ok(
      await ui(
        'setSidebar(' +
          width +
          ");$('treeTools').children.length===3 && $('treeTools').getBoundingClientRect().right <= $('collapse').getBoundingClientRect().left && $('collapse').offsetWidth>25 && $('treeTools').offsetWidth>=60",
      ),
    )
  }
  await ui('setSidebar(null)')
  console.log(
    'PASS: branch isolation, nested expand, locate through search, case toggle and toolbar sizing',
  )
  await ui("$('cancel').click()")
  console.log(
    'PASS: environment prefix, pointer resize/reset, scoped drag import, recursive folder and single operation export, dependencies and JSON download',
  )
}
