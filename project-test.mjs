import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

async function wait(ui, expr) {
  for (let i = 0; i < 160; i++) {
    if (await ui(expr)) return
    await pause(50)
  }
  throw Error(
    expr +
      ' ' +
      JSON.stringify(
        await ui(
          "[projects[0]?.name,projectBusy,pending.size,$('projectError')?.textContent,$('projectMessage').textContent,$('note').textContent,$('heading').textContent]",
        ),
      ),
  )
}
const logo = "document.querySelector('#rail .logo').click()"
const open = "document.querySelectorAll('.openProject')"
export async function verifyProjects({ ui, call, dir, file, cfg }) {
  assert.deepEqual(Object.keys(cfg).sort(), ['baseUrl', 'token'])
  await call('list_requests', { projectId: undefined }, 400)
  await call('list_requests', { projectId: '' }, 400)
  await call('create_request', { projectId: 'missing', name: 'bad', url: '/bad' }, 400)
  const before = await call('list_requests')
  await wait(ui, '!pending.size && !!t')
  await ui(
    "blank();$('name').value='项目 A 的草稿';$('name').dispatchEvent(new Event('input'));cfg.envs[0].base='http://localhost:8881';persist('envs');call('push_history',{name:'A-history',url:'/a',method:'GET'})",
  )
  await wait(ui, '!pending.size')
  const oldSession = await ui('projectSession')
  await ui(logo)
  assert.ok(
    await ui(
      "!$('projectHome').hidden && document.querySelector('.workspace').inert && projects.length===1",
    ),
  )
  await ui('screenshot-home')
  await ui(
    "document.querySelector('.projectRename').click();$('projectName').value='RBAC';$('confirm').click()",
  )
  await wait(ui, "projects[0].name==='RBAC'")
  await ui("document.querySelector('.projectStar').click()")
  await wait(ui, 'projects[0].favorite')
  await ui(open + '[0].click()')
  assert.ok(await ui("t.dirty && t.data.name==='项目 A 的草稿' && $('projectHome').hidden"))
  await ui(logo + ";$('newProject').click();$('projectName').value=' rbac ';$('confirm').click()")
  await wait(ui, "$('projectError')?.textContent.includes('已存在')")
  assert.equal((await call('list_requests')).length, before.length)
  await ui("$('projectName').value='订单中心';$('confirm').click()")
  await wait(ui, "projects[0].name==='订单中心' && $('projectHome').hidden")
  assert.equal((await call('list_requests')).length, before.length)
  assert.ok(
    await ui(
      "!db.length && !t.dirty && !t.data.name && !cfg.commonFields.length && cfg.modules.length===1 && cfg.envs[0].base!=='http://localhost:8881' && !cfg.resources.length && $('ai').classList.contains('live')",
    ),
  )
  const id = await ui('projects[0].id')
  assert.ok(existsSync(join(dir, 'OnlyPost', 'only-post.db')))
  assert.equal(existsSync(join(dir, 'OnlyPost', 'projects.db')), false)
  assert.equal(existsSync(join(dir, 'OnlyPost', 'projects')), false)
  const session = JSON.parse(readFileSync(file))
  assert.equal(session.projectId, undefined)
  assert.ok(session.token === cfg.token)
  const tools = async (name, args = {}) => {
    const res = await fetch(session.baseUrl + '/v1/tools/' + name, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + session.token },
      body: JSON.stringify({ projectId: id, ...args }),
    })
    assert.equal(res.status, 200)
    return (await res.json()).result
  }
  await ui(
    'window.ipc.postMessage(JSON.stringify({session:' +
      JSON.stringify(oldSession) +
      ",name:'create_request',arguments:{name:'stale',url:'/stale'}}));loadDomain('history',()=>window.historyB=cfg.history.length)",
  )
  await wait(ui, 'window.historyB===0')
  assert.deepEqual(await tools('list_requests'), [])
  await tools('create_request', { name: '仅 B 可见', url: '/orders' })
  await wait(ui, "db.length===1 && t.data.name==='仅 B 可见' && !pending.size")
  await ui(logo)
  await ui('screenshot-projects')
  await ui("document.addEventListener('copy',e=>{window.copiedId=document.activeElement.value;e.preventDefault()},{once:true});document.querySelectorAll('.projectCopy')[1].click()")
  assert.equal(await ui('window.copiedId'), 'default')
  assert.ok(await ui("!$('projectHome').hidden && projects[0].id!=='default'"))
  await ui("$('projectLayouts').children[1].click();$('projectViews').children[1].click()")
  assert.equal(await ui(open + '.length'), 1)
  await ui(
    "$('projectViews').children[2].click();$('projectSearch').value='rbac';$('projectSearch').dispatchEvent(new Event('input'))",
  )
  assert.equal(await ui(open + '.length'), 1)
  await ui(open + '[0].click()')
  await wait(ui, "projects[0].id==='default' && $('projectHome').hidden")
  assert.ok(
    await ui(
      "t.dirty && t.data.name==='项目 A 的草稿' && cfg.envs[0].base==='http://localhost:8881' && !db.some(x=>x.name==='仅 B 可见')",
    ),
  )
  assert.equal(await ui('db.length'), before.length)
  assert.ok(JSON.parse(readFileSync(file)).token === cfg.token)
  assert.equal(JSON.parse(readFileSync(file)).projectId, undefined)
  const [row] = await tools('list_requests')
  await tools('update_request', { id: row.id, name: '后台修改' })
  assert.equal((await tools('get_request', { id: row.id })).name, '后台修改')
  assert.ok(await ui("projects[0].id==='default' && t.dirty && !db.some(x=>x.name==='后台修改')"))
  await tools('update_request', { id: row.id, name: '仅 B 可见' })
  assert.equal((await call('list_requests')).length, before.length)
  await ui("$('ai').click()")
  await wait(ui, "!$('ai').classList.contains('live')")
  await call('list_requests', {}, 401)
  await ui("loadDomain('history',()=>window.historyA=cfg.history.some(x=>x.name==='A-history'))")
  await wait(ui, 'window.historyA')
  await ui(logo)
  const path = join(dir, '库存.json')
  writeFileSync(path, JSON.stringify([{ name: '仅库存可见', method: 'GET', url: '/stock' }]))
  await ui.dropFile([path])
  await wait(ui, "$('projectName')?.value==='库存' && $('dialog').open")
  await ui("$('confirm').click()")
  await wait(ui, "$('apiInput')?.value.includes('仅库存可见')")
  assert.ok(await ui("projects[0].name==='库存' && !db.length"))
  assert.equal(existsSync(file), false)
  await call('list_requests', {}, 401)
  await ui("$('confirm').click();$('confirm').click()")
  await wait(ui, "db.length===1 && db[0].name==='仅库存可见' && !pending.size")
  await ui(logo + ";$('projectLayouts').children[0].click()")
  await ui('screenshot-gallery')
  await ui(open + '[2].click()')
  await wait(ui, "projects[0].name==='订单中心' && t?.data?.name==='仅 B 可见'")
  console.log(
    'PASS: project home, create, rename, duplicate rejection, favorites, filters, drafts, environment, history, stale IPC, global authorization and manual revocation, drop into new project',
  )
}
export async function verifyProjectRestart(ui, call, cfg) {
  await wait(
    ui,
    "projects.length===3 && projects[0].name==='订单中心' && projects.some(x=>x.favorite && x.name==='RBAC')",
  )
  assert.equal(cfg.projectId, undefined)
  const projectId = await ui('projects[0].id')
  assert.deepEqual(
    (await call('list_requests', { projectId })).map((r) => r.name),
    ['仅 B 可见'],
  )
  console.log('PASS: last project, catalog, favorites, requests after restart')
}
