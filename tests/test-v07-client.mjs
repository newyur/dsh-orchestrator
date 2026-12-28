// v0.7 client UI tests: 项目工作台 (workbench), 发起新项目, 需要你决定, 高级管理, 项目模式切换与卸载清理.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = path.dirname(fileURLToPath(import.meta.url))
let passed = 0
function assert(cond, label) { if (!cond) { console.error('FAIL ' + label); throw new Error('assert failed: ' + label) } passed++ }
function eq(a, b, label) { assert(a === b, label + ' expected=' + String(b) + ' got=' + String(a)) }

// ---- React shim with persistent hook state across top-level re-renders ----
let hookPath = ''; let hookIdx = 0; const hookState = new Map(); let nodePath = 0
function makeReact() {
  return {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity).filter((c) => c !== undefined && c !== null && c !== false && c !== true) } },
    useState(init) { const key = hookPath + '#' + (hookIdx++); if (!hookState.has(key)) hookState.set(key, typeof init === 'function' ? init() : init); const set = (v) => { const next = typeof v === 'function' ? v(hookState.get(key)) : v; hookState.set(key, next); return next }; return [hookState.get(key), set] },
    useEffect(fn, deps) { /* effects are not executed in this synchronous shim */ return undefined },
    useMemo(fn) { return fn() }
  }
}
function render(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(render).join('')
  if (typeof node.type === 'function') { const prevPath = hookPath; const prevIdx = hookIdx; hookPath = 'p' + (nodePath++) + ':' + (node.type.name || 'fn') + '/'; hookIdx = 0; let out; try { out = node.type(node.props) } finally { hookPath = prevPath; hookIdx = prevIdx } return render(out) }
  if (node.type === Symbol.for('react.fragment') || typeof node.type === 'symbol') return node.children.map(render).join('')
  return node.children.map(render).join('')
}
function topRender(node) { nodePath = 0; return render(node) }
function walk(node, visit) {
  if (node === null || node === undefined || node === false) return
  if (typeof node === 'string' || typeof node === 'number') return
  if (Array.isArray(node)) { node.forEach((n) => walk(n, visit)); return }
  if (node.type === Symbol.for('react.fragment') || typeof node.type === 'symbol') { (node.children || []).forEach((c) => walk(c, visit)); return }
  if (typeof node.type === 'function') { const prevPath = hookPath; const prevIdx = hookIdx; hookPath = 'p' + (nodePath++) + ':' + (node.type.name || 'fn') + '/'; hookIdx = 0; let out; try { out = node.type(node.props) } finally { hookPath = prevPath; hookIdx = prevIdx } walk(out, visit); return }
  visit(node); if (node.children) node.children.forEach((c) => walk(c, visit))
}
function findAll(node, pred) { const out = []; nodePath = 0; walk(node, (n) => { if (pred(n)) out.push(n) }); return out }
function findButton(node, label) { const list = findAll(node, (n) => n.props && typeof n.props.onClick === 'function' && render(n.children).includes(label)); return list.find((n) => n.type === 'button') || list.find((n) => n.props.role === 'button') || list[0] || null }
function findInput(node, pred) { return findAll(node, (n) => n.props && (n.type === 'input' || n.type === 'textarea' || n.type === 'select') && pred(n.props))[0] || null }
const tick = () => new Promise((r) => setTimeout(r, 0))

const src = fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8')
const React = makeReact()
let factory = null
const store = new Map()
const localStorageMock = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)) }, removeItem: (k) => store.delete(k) }
const windowListeners = {}
globalThis.window = { __ModuleLoader__: { load(def) { factory = def.factory } }, prompt: () => '拒绝理由示例', localStorage: localStorageMock, addEventListener: (n, f) => { (windowListeners[n] = windowListeners[n] || []).push(f) }, removeEventListener: () => {} }
globalThis.__ORCH_CLIENT_TEST__ = true
globalThis.document = { querySelector: () => null }
let fetchLog = []
let fetchData = null
globalThis.fetch = async (url, opts) => {
  const rec = { url: String(url), body: opts && opts.body ? JSON.parse(opts.body) : null }
  fetchLog.push(rec)
  let data = fetchData
  if (!data) data = { created: undefined, projects: {}, sessions: {}, roles: {}, roleProposals: [], specialties: {}, preferences: { onboarding: { completed: true } }, leadWait: { coordinators: [] }, inbox: [], audit: [], entities: {} }
  if (rec.body && rec.body.action === 'createProject') data = Object.assign({}, data, { created: { projectId: 'newp', sessionId: 'newsess' } })
  if (rec.body && rec.body.action === 'project') data = { project: { id: 'p1', title: '项目甲', brief: '目标甲', acceptance: '验收甲', accessMode: 'full', members: [], memory: [] } }
  return { ok: true, status: 200, json: async () => ({ ok: true, data }) }
}
new Function('window', src)(globalThis.window)
const exported = factory((name) => { if (name === 'react') return React; throw new Error('unexpected require ' + name) })
const T = globalThis.__ORCH_CLIENT_TEST__
const h = React.createElement

// ---- 1. exports & view-mode storage ----
assert(T && T.Workbench && T.WorkbenchOverlay && T.MainPanelWindow && T.HeaderReturn, 'workbench components exported')
assert(T.projectStatusMeta && T.ownerStats && T.progressOf && T.readView && T.writeView && T.VIEW_KEY, 'workbench helpers exported')
eq(T.readView(), 'workbench', 'default view mode is workbench (full-screen project workbench)')
store.set(T.VIEW_KEY, 'native'); hookState.clear(); eq(T.readView(), 'native', 'stored native view is honoured')
store.delete(T.VIEW_KEY)
T.writeView('native'); eq(store.get(T.VIEW_KEY), 'native', 'writeView persists native')
T.writeView('workbench'); eq(store.get(T.VIEW_KEY), 'workbench', 'writeView persists workbench')

// ---- 2. helper logic: status meta, owner stats, progress text ----
const openQ = [{ id: 'uq1', projectId: 'p1', status: 'open', question: '?' }]
eq(T.projectStatusMeta({ id: 'p1', status: 'in_progress' }, openQ)[0], '等你决定', 'open question makes project 等你决定')
eq(T.projectStatusMeta({ id: 'p2', status: 'in_progress' }, openQ)[0], '推进中', 'in_progress without question is 推进中')
eq(T.projectStatusMeta({ id: 'p3', status: 'paused' }, openQ)[0], '已暂停', 'paused is 已暂停')
eq(T.projectStatusMeta({ id: 'p4', status: 'done' }, openQ)[0], '已完成', 'done is 已完成')
eq(T.projectStatusMeta({ id: 'p2', status: 'in_progress' }, [{ id: 'uq9', projectId: 'p2', status: 'answered' }])[0], '推进中', 'answered question does not count')
const stStats = { leadWait: { coordinators: [{ sessionId: 'c1', awaiting: 2, attention: 1 }] }, activeTasks: [{ parentSessionId: 'c1', status: 'running' }, { parentSessionId: 'c1', status: 'submitted' }, { parentSessionId: 'c1', status: 'queued' }] }
const sts = T.ownerStats(stStats, 'c1'); eq(sts.awaiting, 2, 'awaiting from leadWait'); eq(sts.attention, 1, 'attention from leadWait')
const sts2 = T.ownerStats({ leadWait: { coordinators: [] }, activeTasks: [{ parentSessionId: 'c2', status: 'running' }, { parentSessionId: 'c2', status: 'queued' }, { parentSessionId: 'c2', status: 'blocked' }, { parentSessionId: 'c3', status: 'running' }] }, 'c2')
eq(sts2.awaiting, 2, 'awaiting derived from active tasks'); eq(sts2.attention, 1, 'attention derived from blocked/submitted tasks')
eq(T.progressOf({ id: 'p', ownerSessionId: 'c', recent: { lastProgress: '正在做第一步', title: 'T' } }, {}), '正在做第一步', 'progress prefers recent.lastProgress')
const longProgress = '很长的进展'.repeat(40)
assert(T.progressOf({ id: 'p', ownerSessionId: 'c', recent: { lastProgress: longProgress } }, {}).includes('…'), 'long progress truncated')
assert(T.progressOf({ id: 'p', ownerSessionId: 'c', recent: { lastProgress: longProgress } }, {}).length <= 91, 'progress capped')
eq(T.progressOf({ id: 'p', ownerSessionId: 'c' }, { sessions: { c: { lastUpdate: '来自会话的摘要' } } }), '来自会话的摘要', 'falls back to session lastUpdate')
eq(T.progressOf({ id: 'p', ownerSessionId: 'c' }, { sessions: {} }), '暂无进展', 'no progress shows 暂无进展')

// ---- 3. Workbench render: loading / error / cards / decide / finished ----
const loadingEl = h(T.Workbench, {})
assert(topRender(loadingEl).includes('正在读取项目状态'), 'loading state rendered when no state yet')

const state = {
  version: 7, mainWorkspaceId: 'wmain',
  preferences: { onboarding: { completed: true } },
  roles: { developer: { id: 'developer', label: '研发' } },
  sessions: {
    c1: { id: 'c1', kind: 'coordinator', name: '总控 · 项目甲' },
    c2: { id: 'c2', kind: 'coordinator', name: '总控 · 项目乙' },
    c3: { id: 'c3', kind: 'coordinator', name: '总控 · 项目丙' }
  },
  projects: {
    p1: { id: 'p1', title: '项目甲', status: 'in_progress', ownerSessionId: 'c1', accessMode: 'full', updatedAt: '2026-01-03T00:00:00Z', recent: { title: '任务一', status: 'running', lastProgress: '完成接口设计' },
      state: 'active', stateLabel: '推进中', lastActivityAt: '2026-01-03T00:10:00Z',
      waiting: { question: 1, proposal: 0, running: 3, review: 0, owner: 2, dependency: 0, queued: 0, interrupt: 0, lost: 0, failed: 0 },
      team: [{ key: 'm1', sessionId: 'm1', name: '研发员 · 张三', roleLabel: '研发', state: 'running', stateLabel: '执行中', taskTitle: '完成接口设计', progress: '完成接口设计' }],
      owner: { sessionId: 'c1', name: '总控 · 项目甲', roleLabel: '负责人', found: true, lost: false },
      stuck: { kind: 'question', text: '等你决定：要选方案 A 还是方案 B？' }, activeCount: 3 },
    p2: { id: 'p2', title: '项目乙', status: 'paused', ownerSessionId: 'c2', accessMode: 'workspace', updatedAt: '2026-01-02T00:00:00Z', recent: null },
    p3: { id: 'p3', title: '旧项目丙', status: 'done', ownerSessionId: 'c3', accessMode: 'full', updatedAt: '2026-01-01T00:00:00Z', recent: null },
    p4: { id: 'p4', title: '没有负责人的项目', status: 'in_progress', ownerSessionId: 'missing', accessMode: 'full', updatedAt: '2026-01-04T00:00:00Z', recent: null }
  },
  userQuestions: [{ id: 'uq1', projectId: 'p1', sessionId: 'c1', status: 'open', question: '要选方案 A 还是方案 B？', context: '会影响后续接口' }],
  roleProposals: [{ id: 'pr1', roleRef: 'developer', label: '界面开发', name: '前端专长', instructions: '只改 client.js 与测试', reason: '需要长期维护', status: 'pending' }],
  leadWait: { waitingLeads: 1, coordinators: [{ sessionId: 'c1', awaiting: 3, attention: 2 }, { sessionId: 'c2', awaiting: 0, attention: 0 }] },
  activeTasks: [],
  workspaces: { wmain: { id: 'wmain', name: '主工作区', path: 'E:/tmp/main' } },
  taskCounts: {}, taskTotal: 0, unread: 0, inboxTotal: 0, auditTotal: 0, promotions: [], memoryCandidates: [], memoryHistory: [], storage: {}, runtime: {},
  inbox: [], audit: [], specialties: {}, entities: {}, profiles: {}
}
// publish state into module snapshot by making a "state" fetch succeed via exported apply-independent path: use T.mergeSummary + internal snapshot is private; instead render Workbench inside a mock host subscription? We set snapshot through fetchJson used by refreshSummary during apply below.
const statefulFetchData = state
globalThis.fetch = async (url, opts) => {
  const rec = { url: String(url), body: opts && opts.body ? JSON.parse(opts.body) : null }
  fetchLog.push(rec)
  if (rec.url.endsWith('summary')) return { ok: true, status: 200, json: async () => ({ ok: true, data: statefulFetchData }) }
  return { ok: true, status: 200, json: async () => ({ ok: true, data: state }) }
}

// ---- 4. WorkbenchOverlay / MainPanelWindow / HeaderReturn + apply() wiring ----
store.set(T.VIEW_KEY, 'workbench'); hookState.clear()
const overlayEl = h(T.WorkbenchOverlay, {})
const overlayHtml = topRender(overlayEl)
assert(overlayHtml.includes('AI 项目指挥台') && overlayHtml.includes('切回 DSH 原生界面'), 'overlay shows v0.8 指挥台 when view=workbench')
assert(src.includes("'data-orch': 'overlay'"), 'overlay root marker present in source')
const mainHtml = topRender(h(T.MainPanelWindow, {}))
assert(mainHtml.includes('正在打开项目工作台'), 'main panel placeholder shown while overlay is active')
store.set(T.VIEW_KEY, 'native'); hookState.clear()
eq(topRender(h(T.WorkbenchOverlay, {})), '', 'overlay renders nothing in native mode')
const nativeMainHtml = topRender(h(T.MainPanelWindow, {}))
assert(nativeMainHtml.includes('AI 项目指挥台'), 'native-mode main panel (sidebar 项目 entry) mounts the workbench')
const headerEl = h(T.HeaderReturn, {})
const headerHtml = topRender(headerEl)
assert(headerHtml.includes('← 返回项目'), 'conversation.header.leading shows ← 返回项目 in native mode')
const headerBtn = findButton(headerEl, '← 返回项目')
assert(headerBtn && headerBtn.props['aria-label'] === '返回项目工作台', 'header button has aria-label')
headerBtn.props.onClick()
eq(T.readView(), 'workbench', 'clicking ← 返回项目 reopens workbench')
store.set(T.VIEW_KEY, 'native'); hookState.clear()

// apply() wiring & unload cleanup
const disposers = []; const registeredSlots = []; const menus = []; const intervals = new Map(); let nextTimer = 1
const realSetInterval = globalThis.setInterval; const realClearInterval = globalThis.clearInterval
globalThis.setInterval = (fn, ms) => { const id = nextTimer++; intervals.set(id, { fn, ms }); return id }
globalThis.clearInterval = (id) => { intervals.delete(id) }
let openedSessions = []; const layoutCalls = []
const ctx = {
  effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
  slots: { inject(name, fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d }, register(desc, component) { const entry = { desc, component }; registeredSlots.push(entry); return () => { const i = registeredSlots.indexOf(entry); if (i >= 0) registeredSlots.splice(i, 1) } } },
  contextMenus: { register(menu) { const entry = { menu }; menus.push(entry); return () => { const i = menus.indexOf(entry); if (i >= 0) menus.splice(i, 1) } }, notify() {} },
  layout: { selectPanel(id) { layoutCalls.push(id) } },
  uiWorkspace: { openSession(id) { openedSessions.push(id); return Promise.resolve() } },
  get(name) { return this[name] }
}
const applyResult = exported.apply(ctx)
eq(applyResult, undefined, 'apply returns undefined')
assert(registeredSlots.some((s) => s.desc.name === 'shell.overlay'), 'shell.overlay registered')
assert(registeredSlots.some((s) => s.desc.name === 'conversation.header.leading'), 'conversation.header.leading registered')
const side = registeredSlots.find((s) => s.desc.name === 'sidebar.panellist')
assert(side && side.desc.label() === '项目', 'sidebar entry label is 项目')
assert(side.desc.id === 'dsh-orchestrator.panel', 'sidebar entry keeps the panel id (single-slot destruction avoided)')
const mainSlot = registeredSlots.find((s) => s.desc.name === 'main' && s.desc.key === 'dsh-orchestrator.panel')
assert(mainSlot && mainSlot.component === T.MainPanelWindow, 'main keyed slot mounts MainPanelWindow')
const overlaySlot = registeredSlots.find((s) => s.desc.name === 'shell.overlay')
assert(overlaySlot && overlaySlot.component === T.WorkbenchOverlay, 'shell.overlay mounts WorkbenchOverlay')
const headerSlot = registeredSlots.find((s) => s.desc.name === 'conversation.header.leading')
assert(headerSlot && headerSlot.component === T.HeaderReturn, 'header leading mounts HeaderReturn')
eq(T.readView(), 'native', 'view mode stored before render')
// allow the summary promise to settle so snapshot.state = test state
await tick(); await tick(); await tick()
store.set(T.VIEW_KEY, 'workbench'); hookState.clear(); hookState.clear()
const wbEl = h(T.Workbench, {})
const wbHtml = topRender(wbEl)
assert(wbHtml.includes('我的项目') && wbHtml.includes('进行中 3'), '我的项目 lists active projects (done moved out, missing-owner kept)')
assert(wbHtml.includes('项目甲') && wbHtml.includes('项目乙') && wbHtml.includes('没有负责人的项目'), 'project titles rendered')
assert(wbHtml.includes('〔负责人〕总控 · 项目甲'), 'owner name + role shown')
assert(wbHtml.includes('推进中') && wbHtml.includes('已暂停') && wbHtml.includes('等你决定'), 'human status labels shown')
assert(wbHtml.includes('完成接口设计'), 'progress summary shown')
assert(wbHtml.includes('项目已暂停，继续后才会恢复推进'), 'paused card shows stuck explanation')
assert(wbHtml.includes('等成员执行 3') && wbHtml.includes('等负责人处理 2'), 'human-readable wait pills shown from backend signal')
assert(wbHtml.includes('项目负责人 · 负责拆解、分派与验收'), 'card explains owner role')
assert(!wbHtml.includes('task_'), 'raw task ids are not rendered on cards')
assert(wbHtml.includes('团队成员') && wbHtml.includes('研发员 · 张三') && wbHtml.includes('执行中'), 'team member chip with state shown')
assert(wbHtml.includes('需要你决定') && wbHtml.includes('2 项'), 'decide section shows questions and proposals')
assert(wbHtml.includes('要选方案 A 还是方案 B？') && wbHtml.includes('打开对话回答'), 'question text and 打开对话回答 button')
assert(wbHtml.includes('所属角色：研发') && wbHtml.includes('前端专长') && wbHtml.includes('只改 client.js 与测试') && wbHtml.includes('需要长期维护'), 'proposal role/name/scope/reason shown')
assert(wbHtml.includes('已完成 / 已取消（1）') && wbHtml.includes('旧项目丙'), 'finished section collapsed with done projects')
assert(!wbHtml.includes('总览'), 'daily workbench does not show admin tabs')
assert(!wbHtml.includes('角色与专长'), 'daily workbench hides admin tabs (角色与专长)')

// clicking a card opens the 项目作战室 drawer in place (does NOT jump to chat); 打开负责人会话 inside the drawer jumps to native + openSession(c1)
openedSessions = []; layoutCalls.length = 0
const cardBtn = findAll(wbEl, (n) => n.props && n.props['aria-label'] === '查看分工：项目甲')[0]
assert(cardBtn, 'project card is keyboard accessible (role=button, tabIndex=0)')
eq(cardBtn.props.role, 'button', 'card role=button'); eq(cardBtn.props.tabIndex, 0, 'card tabIndex=0')
cardBtn.props.onClick()
await tick(); await tick()
const roomRender = () => topRender(h(T.Workbench, {}))
const roomHtml = roomRender()
assert(roomHtml.includes('项目作战室') && roomHtml.includes('当前卡在哪'), 'card click opens project room drawer with stuck banner')
assert(roomHtml.includes('等你决定') && roomHtml.includes('打开对话回答'), 'room surfaces pending decisions with answer action')
assert(T.readView() === 'workbench', 'opening room keeps workbench view (no jump to chat)')
assert(layoutCalls.length === 0 && openedSessions.length === 0, 'no session opened just by opening the room')
const roomBtn = findAll(h(T.Workbench, {}), (n) => n.type === 'button' && render(n.children).includes('打开负责人会话'))[0]
assert(roomBtn, 'room offers 打开负责人会话')
roomBtn.props.onClick()
eq(T.readView(), 'native', 'opening coordinator from room switches to native view')
assert(openedSessions.includes('c1'), 'room action opens coordinator session c1')
assert(layoutCalls.includes(null), 'layout.selectPanel(null) returns to native panel')

// 切回原生界面 button
store.set(T.VIEW_KEY, 'workbench'); hookState.clear(); layoutCalls.length = 0
const wbEl2 = h(T.Workbench, {})
const backNative = findButton(wbEl2, '切回 DSH 原生界面')
backNative.props.onClick()
eq(T.readView(), 'native', '切回原生界面 stores native view')
assert(layoutCalls.includes(null), '切回原生界面 calls layout.selectPanel(null)')

// 高级管理 opens the admin Page inside the overlay
store.set(T.VIEW_KEY, 'workbench'); hookState.clear()
const wbEl3 = h(T.Workbench, {})
const adminBtn = findButton(wbEl3, '高级管理')
assert(adminBtn, '高级管理 entry present')
// state after click: re-render with same nodePath root resets? top-level render resets nodePath so hook paths match
// findButton walked the tree with its own nodePath offsets; re-render fresh with topRender after invoking click
const elA = h(T.Workbench, {})
const snapBefore = topRender(elA)
findButton(elA, '高级管理').props.onClick()
const afterAdmin = topRender(h(T.Workbench, {}))
assert(afterAdmin.includes('项目工作台 · 全部既有调度、治理与调试功能') || afterAdmin.includes('高级管理'), 'admin page opened from workbench')
assert(afterAdmin.includes('总览') && afterAdmin.includes('角色与专长') && afterAdmin.includes('记忆与状态（高级）'), 'admin page still exposes all old tabs')
const backBtn = findButton(h(T.Workbench, {}), '返回项目工作台')
assert(backBtn, 'admin page offers 返回项目工作台')
backBtn.props.onClick()
assert(topRender(h(T.Workbench, {})).includes('我的项目'), '返回项目工作台 returns to workbench')
assert(snapBefore.includes('我的项目'), 'sanity: workbench rendered')

// ---- 5. 发起新项目 form: validation, disabled, duplicate guard, success → open new session ----
store.set(T.VIEW_KEY, 'workbench'); hookState.clear(); hookState.clear()
const newEl = () => h(T.Workbench, {})
topRender(newEl())
findButton(newEl(), '＋ 发起新项目').props.onClick()
let modalHtml = topRender(newEl())
assert(modalHtml.includes('发起新项目'), 'new project dialog opened')
assert(modalHtml.includes('成员权限') && modalHtml.includes('完全权限（默认）') && modalHtml.includes('仅工作区内修改'), 'new project form has accessMode options')
// submit with empty title -> validation error, no POST
fetchLog = []
findButton(newEl(), '创建并打开负责会话').props.onClick()
await tick()
modalHtml = topRender(newEl())
assert(modalHtml.includes('请填写项目名'), 'empty title shows validation error')
assert(!fetchLog.some((f) => f.body && f.body.action === 'createProject'), 'no request posted for invalid form')
// fill title, empty brief -> error
const titleInput = findInput(newEl(), (p) => p['data-orch-first-field'] !== undefined)
assert(titleInput, 'first field is focused/marked')
titleInput.props.onChange({ target: { value: '新项目 X' } })
findButton(newEl(), '创建并打开负责会话').props.onClick()
await tick()
modalHtml = topRender(newEl())
assert(modalHtml.includes('请填写项目目标'), 'empty brief shows validation error')
assert(!fetchLog.some((f) => f.body && f.body.action === 'createProject'), 'still no request posted')
// fill brief + acceptance + workspace accessMode
const textareas = findAll(newEl(), (n) => n.type === 'textarea')
textareas[0].props.onChange({ target: { value: '把 X 做出来' } })
findAll(newEl(), (n) => n.type === 'textarea')[1].props.onChange({ target: { value: '可演示' } })
findAll(newEl(), (n) => n.type === 'select')[0].props.onChange({ target: { value: 'workspace' } })
openedSessions = []
fetchLog = []
globalThis.fetch = async (url, opts) => { const rec = { url: String(url), body: opts && opts.body ? JSON.parse(opts.body) : null }; fetchLog.push(rec); const out = rec.body && rec.body.action === 'createProject' ? Object.assign({}, state, { created: { projectId: 'np', sessionId: 'newsess' } }) : state; return { ok: true, status: 200, json: async () => ({ ok: true, data: out }) } }
const submitBtn = findButton(newEl(), '创建并打开负责会话')
submitBtn.props.onClick()
await tick(); await tick(); await tick()
const post = fetchLog.find((f) => f.body && f.body.action === 'createProject')
assert(post, 'createProject posted')
eq(post.body.title, '新项目 X', 'title posted'); eq(post.body.brief, '把 X 做出来', 'brief posted'); eq(post.body.acceptance, '可演示', 'acceptance posted'); eq(post.body.accessMode, 'workspace', 'accessMode posted')
assert(openedSessions.includes('newsess'), 'new lead session opened after creation')
eq(T.readView(), 'native', 'workbench closes (native view) after creation')
// duplicate submit guard: while a create is in flight the button is disabled
hookState.clear(); store.set(T.VIEW_KEY, 'workbench'); hookState.clear()
topRender(newEl())
findButton(newEl(), '＋ 发起新项目').props.onClick()
topRender(newEl())
findInput(newEl(), (p) => p['data-orch-first-field'] !== undefined).props.onChange({ target: { value: '重复项目' } })
findAll(newEl(), (n) => n.type === 'textarea')[0].props.onChange({ target: { value: '目标' } })
fetchLog = []
let release
globalThis.fetch = async (url, opts) => { fetchLog.push({ url: String(url), body: { action: JSON.parse(opts.body).action } }); await new Promise((r) => { release = r }); return { ok: true, status: 200, json: async () => ({ ok: true, data: Object.assign({}, state, { created: { projectId: 'np', sessionId: 'ns' } }) }) } }
findButton(newEl(), '创建并打开负责会话').props.onClick()
await tick()
const busyBtn = findButton(newEl(), '正在提交…')
assert(busyBtn && busyBtn.props.disabled === true, 'submit button disabled while submitting')
findButton(newEl(), '正在提交…').props.onClick()
await tick()
eq(fetchLog.filter((f) => f.body && f.body.action === 'createProject').length, 1, 'duplicate submit ignored while in flight')
if (release) release()
await tick(); await tick()
globalThis.fetch = async (url, opts) => ({ ok: true, status: 200, json: async () => ({ ok: true, data: state }) })

// ---- 6. 修改项目 modal: fetched detail, save posts updateProject ----
hookState.clear(); store.set(T.VIEW_KEY, 'workbench'); hookState.clear()
globalThis.fetch = async (url, opts) => { const rec = { url: String(url), body: opts && opts.body ? JSON.parse(opts.body) : null }; fetchLog.push(rec); if (rec.url.includes('project?id=')) return { ok: true, status: 200, json: async () => ({ ok: true, data: { project: { id: 'p1', title: '项目甲', brief: '目标甲', acceptance: '验收甲', accessMode: 'full', members: ['c1'], memory: [{ key: 'k', value: 'v' }] } } }) }; return { ok: true, status: 200, json: async () => ({ ok: true, data: state }) } }
fetchLog = []
topRender(newEl())
const editBtns = findAll(newEl(), (n) => n.props && typeof n.props.onClick === 'function' && render(n.children) === '修改项目')
assert(editBtns.length >= 1, '修改项目 entry on cards')
editBtns[0].props.onClick()
await tick(); await tick()
let editHtml = topRender(newEl())
assert(editHtml.includes('修改项目') && editHtml.includes('目标（goal brief）'), 'edit dialog opened with fields')
assert(editHtml.includes('项目记忆（1）') && editHtml.includes('写入项目记忆'), 'project memory shown in edit dialog')
fetchLog = []
findButton(newEl(), '保存修改').props.onClick()
await tick(); await tick()
const upd = fetchLog.find((f) => f.body && f.body.action === 'updateProject')
assert(upd, 'updateProject posted')
eq(upd.body.project.title, '项目甲', 'edit posts title'); eq(upd.body.project.accessMode, 'full', 'edit posts accessMode')
assert(Array.isArray(upd.body.project.members) && upd.body.project.members[0] === 'c1', 'edit posts members')

// ---- 7. 需要你决定 actions: approve/reject proposal, answer question, lead resolve not on workbench ----
hookState.clear(); store.set(T.VIEW_KEY, 'workbench'); hookState.clear()
globalThis.fetch = async (url, opts) => { fetchLog.push({ url: String(url), body: opts && opts.body ? JSON.parse(opts.body) : null }); return { ok: true, status: 200, json: async () => ({ ok: true, data: state }) } }
fetchLog = []
topRender(newEl())
findButton(newEl(), '批准').props.onClick()
await tick(); await tick()
assert(fetchLog.some((f) => f.body && f.body.action === 'approveProposal' && f.body.proposalId === 'pr1'), '批准 posts approveProposal')
findButton(newEl(), '拒绝').props.onClick()
await tick(); await tick()
assert(fetchLog.some((f) => f.body && f.body.action === 'rejectProposal' && f.body.proposalId === 'pr1' && f.body.reason === '拒绝理由示例'), '拒绝 posts rejectProposal with reason')
openedSessions = []
findButton(newEl(), '打开对话回答').props.onClick()
assert(openedSessions.includes('c1'), '打开对话回答 opens the coordinator session')
eq(T.readView(), 'native', 'opening the conversation leaves workbench overlay')

// ---- 8. unload: all slots/menus/timers cleaned, registration closures removed ----
for (const d of disposers.reverse()) { try { d() } catch (e) { throw new Error('dispose failed: ' + e.message) } }
eq(registeredSlots.length, 0, 'all slots removed on unload')
eq(menus.length, 0, 'all context menus removed on unload')
eq(intervals.size, 0, 'all timers cleared on unload')
globalThis.setInterval = realSetInterval; globalThis.clearInterval = realClearInterval
console.log('test-v07-client: ' + passed + ' assertions passed')
