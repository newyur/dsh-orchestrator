// v0.5 client UI logic tests: summary merge, badge CSS, lead wait panel, registration & cleanup.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = path.dirname(fileURLToPath(import.meta.url))
let passed = 0
function assert(cond, label) { if (!cond) { console.error('FAIL ' + label); process.exitCode = 1; throw new Error('assert failed: ' + label) } passed++ }
function eq(a, b, label) { assert(a === b, label + ' expected=' + String(b) + ' got=' + String(a)) }

// --- minimal React-like runtime -------------------------------------------------
let hookPath = ''; let hookIdx = 0; const hookState = new Map(); const effectQueue = []
function makeReact() {
  return {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity).filter((c) => c !== undefined && c !== null && c !== false && c !== true) } },
    useState(init) {
      const key = hookPath + '#' + (hookIdx++)
      if (!hookState.has(key)) hookState.set(key, typeof init === 'function' ? init() : init)
      const set = (v) => { hookState.set(key, typeof v === 'function' ? v(hookState.get(key)) : v) }
      return [hookState.get(key), set]
    },
    useEffect(fn) { effectQueue.push(fn) },
    useMemo(fn) { return fn() }
  }
}
let nodePath = 0
function render(node) {
  if (node === null || node === undefined || node === false) return null
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(render).join('')
  if (typeof node.type === 'function') {
    const prevPath = hookPath; const prevIdx = hookIdx
    hookPath = 'p' + (nodePath++) + '/' + (node.props && node.props['data-key'] || '')
    hookIdx = 0
    let out
    try { out = node.type(node.props) } finally { hookPath = prevPath; hookIdx = prevIdx }
    return render(out)
  }
  return node.children.map(render).join('')
}
function walk(node, visit) {
  if (node === null || node === undefined || node === false) return
  if (typeof node === 'string' || typeof node === 'number') return
  if (Array.isArray(node)) { node.forEach((n) => walk(n, visit)); return }
  if (typeof node.type === 'function') { walk(node.type(node.props), visit); return }
  visit(node)
  if (node.children) node.children.forEach((c) => walk(c, visit))
}
function findButton(node, label) { let found = null; walk(node, (n) => { if (!found && n.props && typeof n.props.onClick === 'function' && render(n.children).includes(label)) found = n }); return found }

// --- module loader shim ---------------------------------------------------------
const src = fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8')
const React = makeReact()
let factory = null
globalThis.window = { __ModuleLoader__: { load(def) { factory = def.factory } } }
globalThis.__ORCH_CLIENT_TEST__ = true
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: {} }) })
new Function('window', src)(globalThis.window)
assert(factory, 'client factory registered')
const exported = factory((name) => { if (name === 'react') return React; throw new Error('unexpected require ' + name) })
const T = globalThis.__ORCH_CLIENT_TEST__
assert(T && T.buildBadgeCss && T.LeadWaitPanel && T.mergeSummary, 'test hooks exported')

// --- 1. mergeSummary preserves paginated data & merges nested maps --------------
const prev = {
  mainWorkspaceId: 'ws1', tasks: [{ id: 't1', title: 'T1' }], inbox: [{ id: 'm1' }], profiles: { user: {} }, roles: { executor: {} },
  sessions: { s1: { id: 's1', name: 'A', kind: 'coordinator', extra: 1 } }, projects: { p1: { id: 'p1', title: 'P1', status: 'active' } }
}
const summary = { mainWorkspaceId: 'ws1', taskCounts: { running: 1 }, taskTotal: 1, activeTasks: [], inboxTotal: 1, unread: 0, leadWait: { waitingLeads: 1, coordinators: [{ sessionId: 's1', name: 'A', state: 'waiting', awaiting: 1, attention: 0 }] }, sessions: { s1: { name: 'A2', lost: false } }, projects: { p1: { status: 'paused' }, p2: { id: 'p2', title: 'P2' } } }
const merged = T.mergeSummary(prev, summary)
assert(Array.isArray(merged.tasks) && merged.tasks[0].id === 't1', 'summary keeps loaded tasks')
assert(Array.isArray(merged.inbox) && merged.inbox[0].id === 'm1', 'summary keeps loaded inbox')
assert(merged.profiles && merged.roles, 'summary keeps profiles/roles')
eq(merged.sessions.s1.name, 'A2', 'summary overwrites session fields')
eq(merged.sessions.s1.extra, 1, 'summary keeps session extra fields')
eq(merged.projects.p1.status, 'paused', 'summary overwrites project status')
assert(merged.projects.p2 && merged.projects.p1.title === 'P1', 'summary merges projects')
eq(merged.leadWait.waitingLeads, 1, 'summary carries leadWait')
eq(merged.taskTotal, 1, 'summary carries taskTotal')

// --- 2. STATUS includes interrupted ---------------------------------------------
assert(T.STATUS.interrupted && T.STATUS.interrupted[0] === '中断待确认', 'STATUS has interrupted')

// --- 3. badge CSS: leading session badges & main row summary ---------------------
const lw = {
  waitingLeads: 2,
  coordinators: [
    { sessionId: 'c1', name: 'Lead A', state: 'attention', awaiting: 2, attention: 1 },
    { sessionId: 'c2', name: 'Lead B', state: 'waiting', awaiting: 3, attention: 0 },
    { sessionId: 'c3', name: 'Lead C', state: 'idle', awaiting: 0, attention: 0 }
  ]
}
const css = T.buildBadgeCss('ws1', [{ id: 'legacy-1' }], lw)
assert(css.includes('[data-row-key="session:c1"]::before') && css.includes('content:"待处理 1"'), 'attention badge before rule for c1')
assert(css.includes('[data-row-key="session:c1"]::after') && css.includes('content:"等待 2"'), 'awaiting badge after rule for c1')
assert(css.includes('[data-row-key="session:c2"]::after') && css.includes('content:"等待 3"'), 'awaiting badge for c2')
assert(!css.includes('session:c3"'), 'idle coordinator has no badge rule')
assert(css.includes('★ 主 · 2 个会话等待中'), 'main row shows waiting lead count')
assert(css.includes('未纳管') && css.includes('session:legacy-1'), 'legacy badge kept')
const cssIdle = T.buildBadgeCss('ws1', [], { waitingLeads: 0, coordinators: [{ sessionId: 'c1', awaiting: 0, attention: 0 }] })
assert(cssIdle.includes('" ★ 主"') && !cssIdle.includes('个会话等待中'), 'idle main row has no waiting summary')
assert(!cssIdle.includes('session:c1'), 'no badge when no awaiting/attention')
// css escaping for main id
const cssEsc = T.buildBadgeCss('ws"x', [], { waitingLeads: 0, coordinators: [] })
assert(cssEsc.includes('workspace:ws\\"x'), 'main workspace id escaped in CSS selector')

// --- 4. LeadWaitPanel rendering & navigation actions -----------------------------
let selected = null; let opened = null
const st = {
  projects: { p1: { id: 'p1', title: 'Alpha', status: 'active', ownerSessionId: 'c1' }, p2: { id: 'p2', title: 'Beta', status: 'paused', ownerSessionId: 'c2' } },
  sessions: { c1: { id: 'c1', name: 'Lead A' }, c2: { id: 'c2', name: 'Lead B' } }
}
const stLw = Object.assign({}, st, { leadWait: lw })
const panelObj = React.createElement(T.LeadWaitPanel, { st: stLw, selectProjectTasks: (pid, tid) => { selected = [pid, tid] }, openSession: (id) => { opened = id } })
const html = render(panelObj)
assert(html.includes('负责会话状态'), 'panel title')
assert(html.includes('Lead A') && html.includes('Lead B') && html.includes('Lead C'), 'panel lists coordinators')
assert(html.includes('待总控处理') && html.includes('等待子会话') && html.includes('空闲'), 'panel has three states')
assert(html.includes('2 个会话等待中'), 'panel header shows waiting lead count')
assert(!html.includes('1 个会话等待中'), 'panel header counts leads (not state mix)')
assert(html.includes('Alpha') && html.includes('Beta'), 'panel lists projects per owner')
const openBtn = findButton(panelObj, '打开会话')
assert(openBtn, 'open-session button present')
openBtn.props.onClick()
eq(opened, 'c1', 'openSession called with coordinator sessionId')
const projBtn = findButton(panelObj, '看任务')
assert(projBtn, 'project tasks button present')
projBtn.props.onClick()
eq(selected[0], 'p1', 'selectProjectTasks called with project id')
// task rows (only when c.tasks present) navigate to project + task
const lwWithTasks = { waitingLeads: 1, coordinators: [{ sessionId: 'c1', name: 'Lead A', state: 'attention', awaiting: 0, attention: 1, tasks: [{ id: 't9', title: 'T9', status: 'submitted', projectId: 'p1', queueReason: '' }] }] }
const panel2 = React.createElement(T.LeadWaitPanel, { st: Object.assign({}, st, { leadWait: lwWithTasks }), selectProjectTasks: (pid, tid) => { selected = [pid, tid] }, openSession: () => {} })
const html2 = render(panel2)
assert(html2.includes('T9') && html2.includes('待验收'), 'task row shown with status')
let taskRow = null; walk(panel2, (n) => { if (!taskRow && n.props && typeof n.props.onClick === 'function' && n.props.className === 'orch-row' && render(n.children).includes('T9')) taskRow = n })
assert(taskRow, 'task row clickable')
taskRow.props.onClick()
eq(selected[0], 'p1'); eq(selected[1], 't9')

// --- 5. panel empty state & zero counts -----------------------------------------
const emptyHtml = render(React.createElement(T.LeadWaitPanel, { st: { projects: {}, sessions: {}, leadWait: { waitingLeads: 0, coordinators: [] } }, selectProjectTasks: () => {}, openSession: () => {} }))
assert(emptyHtml.includes('还没有有效已纳管的负责会话'), 'empty lead state message')
const idleHtml = render(React.createElement(T.LeadWaitPanel, { st: Object.assign({}, st, { leadWait: { waitingLeads: 0, coordinators: [{ sessionId: 'c3', name: 'Lead C', state: 'idle', awaiting: 0, attention: 0, projects: [] }] } }), selectProjectTasks: () => {}, openSession: () => {} }))
assert(idleHtml.includes('全部空闲') && !idleHtml.includes('个会话等待中'), 'all idle header')

// --- 6. apply(): registrations, context menus, cleanup ----------------------------
const headChildren = []
globalThis.document = {
  head: { appendChild(el) { headChildren.push(el) }, removeChild(el) { const i = headChildren.indexOf(el); if (i >= 0) headChildren.splice(i, 1) } },
  createElement() { return { id: '', textContent: '', remove() { const i = headChildren.indexOf(this); if (i >= 0) headChildren.splice(i, 1) } } },
  getElementById(id) { return headChildren.find((el) => el.id === id) || null }
}
const intervals = new Map(); let nextTimer = 1
const realSetInterval = globalThis.setInterval
globalThis.setInterval = (fn, ms) => { const id = nextTimer++; intervals.set(id, { fn, ms }); return id }
globalThis.clearInterval = (id) => { intervals.delete(id) }
const disposers = []; const injections = []; const registeredMenus = []; const registeredSlots = []
const ctx = {
  effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d) },
  slots: {
    inject(name, fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
    register(desc, component) { registeredSlots.push({ desc, component }); return () => {} }
  },
  contextMenus: { register(menu) { registeredMenus.push(menu); return () => {} }, notify() {} },
  get(name) { if (name === 'uiWorkspace') return { openSession(id) { opened = id } }; return undefined }
}
let fetchCalls = 0
globalThis.fetch = async (url) => { fetchCalls++; return { ok: true, status: 200, json: async () => ({ ok: true, data: { mainWorkspaceId: 'ws1', runtime: { legacySessions: [{ id: 'legacy-1' }] }, leadWait: { waitingLeads: 1, coordinators: [{ sessionId: 'c1', awaiting: 1, attention: 0 }] }, preferences: { onboarding: { completed: true } }, config: {}, taskCounts: {} } }) } }
const result = exported.apply(ctx)
assert(result === undefined, 'apply returns undefined')
assert(registeredSlots.some((s) => s.desc.name === 'main' && s.desc.key === 'dsh-orchestrator.panel'), 'main slot registered')
assert(registeredSlots.some((s) => s.desc.name === 'sidebar.panellist'), 'sidebar panel slot registered')
assert(intervals.size === 1 && [...intervals.values()][0].ms === 800, 'badge timer registered at 800ms')
await new Promise((r) => setTimeout(r, 10))
assert(fetchCalls >= 1, 'refreshSummary issued on apply')
const timer = [...intervals.values()][0]
timer.fn()
assert(headChildren.some((el) => el.id === 'dsh-orchestrator-badge-style'), 'badge style element created')
const styleEl = headChildren.find((el) => el.id === 'dsh-orchestrator-badge-style')
assert(styleEl.textContent.includes('★ 主 · 1 个会话等待中') && styleEl.textContent.includes('等待 1'), 'badge style uses leadWait from summary')
eq(registeredMenus.length, 2, 'two context menus registered')
const wsMenu = registeredMenus.find((m) => m.id === 'dsh-orchestrator.workspace')
const wsItemsOther = await wsMenu.resolve({ workspaceId: 'ws2' })
assert(wsItemsOther.length === 1 && wsItemsOther[0].label.includes('设为主工作区') && wsItemsOther[0].disabled === false, 'workspace menu other')
assert(typeof wsItemsOther[0].run === 'function', 'workspace menu has run')
const wsMenu2 = await wsMenu.resolve({ workspaceId: 'ws1' })
assert(wsMenu2[0].disabled === true && wsMenu2[0].label.includes('当前'), 'workspace menu current disabled')
const sMenu = registeredMenus.find((m) => m.id === 'dsh-orchestrator.session')
const legacyItems = await sMenu.resolve({ sessionId: 'legacy-1' })
assert(legacyItems.length === 1 && legacyItems[0].id === 'promote-legacy', 'session menu offers legacy adoption')
const normalItems = await sMenu.resolve({ sessionId: 'other-session' })
assert(Array.isArray(normalItems) && normalItems.length === 0, 'session menu skips non-legacy')
// coordinator adopt call from workspace menu run triggers setMain action
let actionPosts = []
globalThis.fetch = async (url, opts) => { if (opts && opts.body) actionPosts.push(JSON.parse(opts.body)); return { ok: true, status: 200, json: async () => ({ ok: true, data: { mainWorkspaceId: 'ws2', sessions: {}, projects: {}, runtime: {}, preferences: { onboarding: { completed: true } }, config: {}, taskCounts: {} } }) } }
await wsItemsOther[0].run()
assert(actionPosts.some((p) => p.action === 'setMain' && p.workspaceId === 'ws2'), 'workspace menu run posts setMain')
// cleanup on unload
for (const d of disposers.reverse()) d()
assert(intervals.size === 0, 'badge timer cleared on unload')
assert(!headChildren.some((el) => el.id === 'dsh-orchestrator-badge-style'), 'badge style removed on unload')
globalThis.setInterval = realSetInterval
console.log('test-v05-client: ' + passed + ' assertions passed')
