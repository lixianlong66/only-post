// Project metadata only. The worker owns the selected database and issues a
// fresh session on every switch, even when reopening the same database later.
let projects = [],
  projectSession = '',
  projectBusy = false
const projectDrafts = new Map()
const projectViews = ['全部项目', '我的收藏', '最近访问']
let projectView = 0,
  projectListMode = false

function tintProject(button, id) {
  if (id && id !== 'default')
    button.querySelector('svg').style.filter =
      'hue-rotate(' + (parseInt(id.slice(0, 4), 16) % 360) + 'deg)'
}
function projectLabel() {
  const p = projects[0]
  if (!p) return
  $('collapse').innerHTML = icon('module') + '<span>' + esc(p.name) + '</span>' + bodyIcon('down')
  $('collapse').title = p.name + ' · 项目和目录操作'
  const logo = document.querySelector('#rail .logo')
  if (logo) {
    logo.title = p.name + ' · 返回项目首页'
    logo.setAttribute('aria-label', logo.title)
  }
}

function setupProjects() {
  Object.assign(paths, {
    grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    list: 'M8 5h13M8 12h13M8 19h13M3 5h.1M3 12h.1M3 19h.1',
    edit: 'M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4',
    back: 'M21 12H3m7-7-7 7 7 7',
  })
  $('projectHome').innerHTML =
    '<div class="projectNav"><div class="projectBrand">' +
    $('appLogo').innerHTML +
    'Only Post</div>' +
    '<div id="projectViews"></div><button id="resumeProject"></button></div>' +
    '<div class="projectBody"><h1>本地项目</h1><div class="projectHeading" id="projectHeading"></div>' +
    '<div class="projectTools"><div id="projectLayouts"></div>' +
    '<select id="projectOrder" aria-label="项目排序"><option>最近打开</option><option>项目名称</option></select>' +
    '<label>' +
    icon('search') +
    '<input type="search" placeholder="搜索项目" aria-label="搜索项目" id="projectSearch"></label>' +
    '<button id="importProject" class="box">' +
    icon('import') +
    '导入项目</button>' +
    '<button id="newProject" class="primary">＋ 新建项目</button></div>' +
    '<div id="projectMessage" role="status"></div><div id="projectCards"></div></div>'
  projectViews.forEach((label, i) => {
    btn($('projectViews'), icon(['grid', 'star', 'time'][i]) + label, () => {
      projectView = i
      $('projectSearch').value = ''
      if (i === 2) $('projectOrder').selectedIndex = 0
      paintProjects()
    })
  })
  ;['网格视图', '列表视图'].forEach((label, i) => {
    btn(
      $('projectLayouts'),
      icon(i ? 'list' : 'grid'),
      () => {
        projectListMode = !!i
        paintProjects()
      },
      '',
      label,
    ).setAttribute('aria-label', label)
  })
  $('projectSearch').oninput = paintProjects
  $('projectOrder').onchange = paintProjects
  click('resumeProject', resumeProject)
  click('newProject', () => projectDialog())
  click('importProject', () => projectDialog(null, []))
}
function showProjects() {
  if (!projects.length) return
  hideMenu()
  hideFieldPopup()
  document.querySelector('.workspace').inert = true
  document.querySelector('footer').inert = true
  $('projectHome').hidden = false
  $('projectMessage').textContent = ''
  $('projectSearch').value = ''
  projectView = 0
  paintProjects()
  $('projectSearch').focus()
}
function resumeProject() {
  if (projectBusy) return
  hideMenu()
  $('projectHome').hidden = true
  document.querySelector('.workspace').inert = false
  document.querySelector('footer').inert = false
  document.querySelector('#rail .logo')?.focus()
}
function paintProjects() {
  const active = projects[0]
  $('resumeProject').innerHTML = icon('back') + '<span>返回 ' + esc(active.name) + '</span>'
  $('resumeProject').title = '返回 ' + active.name + ' (Esc)'
  $('projectHeading').textContent = projectViews[projectView]
  for (const [id, index] of [
    ['projectViews', projectView],
    ['projectLayouts', Number(projectListMode)],
  ])
    Array.from($(id).children).forEach((b, i) => b.setAttribute('aria-pressed', i === index))
  $('projectOrder').disabled = projectView === 2
  const query = val('projectSearch').trim().toLowerCase()
  const items = projects.filter(
    (p) => (projectView !== 1 || p.favorite) && p.name.toLowerCase().includes(query),
  )
  if (projectView === 2) items.splice(10)
  else if ($('projectOrder').selectedIndex)
    items.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
  const cards = $('projectCards')
  cards.classList.toggle('rows', projectListMode)
  cards.replaceChildren()
  if (!items.length)
    cards.textContent = query
      ? '未找到匹配的项目'
      : '还没有收藏项目，点击项目右上角的星标即可收藏。'
  for (const p of items) {
    const card = document.createElement('div')
    card.className = 'projectCard'
    card.dataset.id = p.id
    const current = p.id === active.id
    const live = current && $('ai').classList.contains('live')
    const dirty = current ? tabs.some((x) => x.dirty) : projectDrafts.has(p.id)
    const stamp = new Date(p.opened * 1000).toLocaleString('zh-CN', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
    const open = btn(
      card,
      '<span class="projectIcon">' +
        $('appLogo').innerHTML +
        '</span>' +
        '<strong>' +
        esc(p.name) +
        '</strong><span class="projectMeta">' +
        (current ? '<em>' + (live ? '当前 · AI 开启' : '当前项目') + '</em>' : '') +
        (dirty ? '<small>有草稿</small>' : '') +
        '<time>' +
        esc(stamp) +
        '</time></span>',
      () => (current ? resumeProject() : changeProject('project_open', { id: p.id })),
      'openProject',
      p.name,
    )
    tintProject(open, p.id)
    const copy = btn(
      card,
      icon('copy'),
      async () => {
        try {
          await navigator.clipboard.writeText(p.id)
        } catch {
          const field = document.createElement('input')
          field.value = p.id
          field.style.cssText = 'position:fixed;left:-9999px'
          card.append(field)
          field.select()
          let copied = false
          try {
            copied = document.execCommand('copy')
          } finally {
            field.remove()
            copy.focus()
          }
          if (!copied) {
            window.prompt('请手动复制项目 ID', p.id)
            return
          }
        }
        copy.textContent = '✓'
        setTimeout(() => { copy.innerHTML = icon('copy') }, 1500)
      },
      'projectCopy',
      '复制项目 ID',
    )
    copy.setAttribute('aria-label', '复制项目 ID')
    const star = btn(
      card,
      icon('star'),
      () => changeProject('project_favorite', { id: p.id }),
      'projectStar',
      p.favorite ? '取消收藏' : '收藏项目',
    )
    star.setAttribute('aria-pressed', p.favorite)
    star.setAttribute('aria-label', star.title)
    btn(card, icon('edit'), () => projectDialog(p), 'projectRename', '重命名项目').setAttribute(
      'aria-label',
      '重命名项目',
    )
    cards.append(card)
  }
}
function projectDialog(p, files) {
  if (projectBusy) return
  const name = p?.name || files?.[0]?.name.replace(/\.json$/i, '') || ''
  modal(
    p ? '重命名项目' : files ? '导入项目' : '新建项目',
    field('项目名称', 'projectName', name, '例如 RBAC') +
      (files ? '<p>先创建项目，再预览并导入接口。取消导入会保留空项目。</p>' : '') +
      '<p class="err" id="projectError" role="alert"></p>',
    () => {
      changeProject(
        p ? 'project_rename' : 'project_create',
        { name: val('projectName').trim(), id: p?.id },
        files,
      )
      return false
    },
    p ? '保存' : files ? '创建并导入' : '创建项目',
  )
  $('projectName').maxLength = 60
  $('projectName').select()
}
function changeProject(name, args, files) {
  if (projectBusy) return
  const form = $('dialog').open
  const message = form ? $('projectError') : $('projectMessage')
  if (pending.size) {
    message.textContent = '当前项目正在处理请求，请稍后再试。'
    return
  }
  projectBusy = true
  $('projectHome').inert = true
  if (form) {
    $('confirm').disabled = $('cancel').disabled = true
    $('dialog').oncancel = (e) => e.preventDefault()
  }
  message.textContent = '正在处理…'
  call(name, args, (data) => {
    $('projectHome').inert = false
    projectBusy = false
    if (form) {
      $('dialog').oncancel = null
      $('confirm').disabled = $('cancel').disabled = false
    }
    message.textContent = data.error || ''
    if (data.error) return
    if (form) $('dialog').close()
    $('projectMessage').textContent = ''
    if (Array.isArray(data)) {
      projects = data
      projectLabel()
      paintProjects()
      return
    }
    const drafts = tabs.filter((x) => x.dirty)
    if (drafts.length)
      projectDrafts.set(projects[0].id, {
        tabs: drafts,
        selected: drafts.includes(t) ? t : drafts[0],
      })
    const saved = projectDrafts.get(data.projects[0].id)
    projectDrafts.delete(data.projects[0].id)
    pending.clear()
    selection++
    cfg = copy(defaults)
    tabs = saved?.tabs || []
    t = saved?.selected
    loadedModules.clear()
    connectionsLoaded = false
    visibleCounts.clear()
    side = '接口管理'
    filter = ''
    fold.clear()
    casesOpen.clear()
    $('filter').classList.remove('selected')
    $('search').value = ''
    $('fields').replaceChildren()
    $('menu').replaceChildren()
    document.body.classList.remove('compact')
    installWorkspace(data)
    resumeProject()
    note('本地存储')
    if (files) {
      importCenter()
      if (files.length) readImportFiles(files, $('apiInput'))
    }
  })
}
