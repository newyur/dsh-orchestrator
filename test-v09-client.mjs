// v0.8 client UI tests: AI 项目指挥台 (KPI, 项目卡, 团队成员, 等待链, 项目作战室, 暂停/继续禁用原因, 状态筛选, ESC 关闭).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = path.dirname(fileURLToPath(import.meta.url))
let passed = 0
function assert(cond, label) { if (!cond) { console.error('FAIL ' + label); throw new Error('assert failed: ' + label) } passed++ }
function eq(a, b, label) { assert(a === b, label + ' expected=' + String(b) + ' got=' + String(a)) }

// ---- React shim with persistent hook state across top-level re-renders ----
let hookPath = ''; let hookIdx = 0; const hookState = new Map(); let nodePath = 0
let capturedEffects = []
function makeReact() {
  return {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity).filter((c) => c !== undefined && c !== null && c !== false && c !== true) } },
    useState(init) { const key = hookPath + '#' + (hookIdx++); if (!hookState.has(key)) hookState.set(key, typeof init === 'function' ? init() : init); const set = (v) => { const next = typeof v === 'function' ? v(hookState.get(key)) : v; hookState.set(key, next); return next }; return [hookState.get(key), set] },
    useEffect(fn, deps) { capturedEffects.push({ key: hookPath + '#' + (hookIdx++), fn, deps }); return undefined },
    useMemo(fn) { return fn() }
  }
}
function render(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(render).join('')
  if (typeof node.type === 'function') { const prevPath = hookPath; const prevIdx = hookIdx; hookPath = 'p' + (nodePath++) + ':' + (node.type.name || 'fn') + '/'; hookIdx = 0; let out; try { out = node.type(node.props) } finally { hookPath = prevPath; hookIdx = prevIdx } return render(out) }
  if (typeof node.type === 'symbol') return node.children.map(render).join('')
  return node.children.map(render).join('')
}
function topRender(node) { nodePath = 0; return render(node) }
function walk(node, visit) {
  if (node === null || node === undefined || node === false) return
  if (typeof node === 'string' || typeof node === 'number') return
  if (Array.isArray(node)) { node.forEach((n) => walk(n, visit)); return }
  if (typeof node.type === 'symbol') { (node.children || []).forEach((c) => walk(c, visit)); return }
  if (typeof node.type === 'function') { const prevPath = hookPath; const prevIdx = hookIdx; hookPath = 'p' + (nodePath++) + ':' + (node.type.name || 'fn') + '/'; hookIdx = 0; let out; try { out = node.type(node.props) } finally { hookPath = prevPath; hookIdx = prevIdx } walk(out, visit); return }
  visit(node); if (node.children) node.children.forEach((c) => walk(c, visit))
}
function findAll(node, pred) { const out = []; nodePath = 0; walk(node, (n) => { if (pred(n)) out.push(n) }); return out }
const tick = () => new Promise((r) => setTimeout(r, 0))
function flushEffects() { const list = capturedEffects; capturedEffects = []; const disposers = []; for (const e of list) { const d = e.fn(); if (typeof d === 'function') disposers.push(d) } return () => { for (const d of disposers) d() } }

const src = fs.readFileSync(path.join(HERE, 'client.js'), 'utf8')
const React = makeReact()
let factory = null
const store = new Map()
const localStorageMock = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)) }, removeItem: (k) => store.delete(k) }
const windowListeners = {}
globalThis.window = { __ModuleLoader__: { load(def) { factory = def.factory } }, prompt: () => '拒绝理由示例', localStorage: localStorageMock, addEventListener: (n, f) => { (windowListeners[n] = windowListeners[n] || []).push(f) }, removeEventListener: (n, f) => { const l = windowListeners[n] || []; const i = l.indexOf(f); if (i >= 0) l.splice(i, 1) } }
globalThis.__ORCH_CLIENT_TEST__ = true
globalThis.document = { querySelector: () => null }
let fetchLog = []
let fetchData = null
globalThis.fetch = async (url, opts) => {
  const rec = { url: String(url), body: opts && opts.body ? JSON.parse(opts.body) : null }
  fetchLog.push(rec)
  return { ok: true, status: 200, json: async () => ({ ok: true, data: fetchData }) }
}
new Function('window', src)(globalThis.window)
const exported = factory((name) => { if (name === 'react') return React; throw new Error('unexpected require ' + name) })
const T = globalThis.__ORCH_CLIENT_TEST__
const h = React.createElement

// ---- v0.9 fixture: multi-lead, idle team, finished projects ----
const idleExpert = { key: 'ex:dev:1', name: '研发员专家', label: '接口开发', roleLabel: '研发', roleRef: 'developer', specialtyLabel: '接口开发', duty: '负责接口设计与实现，输出可测试的代码与文档。同时负责跨项目接口规范、评审与交付质量把关，保持与负责人和测试专家紧密协作，持续跟进问题修复与文档更新，并对每次发布的回归结果与线上表现负责，确保交付稳定可追溯。', state: 'idle', stateLabel: '待命', taskTitle: '', progress: '最近完成：接口设计', lastActivityAt: '2026-01-03T00:00:00Z', counts: { projects: 2, tasks: 3, done: 2, activeThreads: 1 } }
const runExpert = { key: 'ex:qa:2', name: '测试专家', roleLabel: '测试', roleRef: 'qa', duty: '负责回归验证与缺陷跟踪', state: 'running', stateLabel: '执行中', taskTitle: '回归测试 v0.9', progress: '已跑 3 组', lastActivityAt: '2026-01-04T00:00:00Z', counts: { projects: 1, tasks: 1, done: 0, activeThreads: 1 } }
const teamIdle = [
  { key: 'm1', sessionId: 's1', name: '研发员专家', roleLabel: '研发', specialtyLabel: '接口开发', state: 'idle', stateLabel: '待命', taskTitle: '', progress: '最近完成：接口设计', lastActivityAt: '2026-01-03T00:00:00Z' },
  { key: 'm2', sessionId: 's2', name: '测试专家', roleLabel: '测试', state: 'running', stateLabel: '执行中', taskTitle: '回归测试 v0.9', progress: '已跑 3 组', lastActivityAt: '2026-01-04T00:00:00Z' },
]
const leadA = { id: 'c1', name: '总控甲', roleLabel: '总控', duty: '负责 dsh-orchestrator 主线与交付', workspaceName: '主工作区', found: true, lost: false, state: 'awaiting_user', stateLabel: '等你决定', summary: '等你决定：要选方案 A 还是方案 B？', counts: { projects: 2, activeProjects: 2, experts: 2, workingExperts: 1, awaitingUser: 1, review: 0 }, projects: [{ id: 'p1', title: '项目甲 · 组织视图', state: 'awaiting_user', stateLabel: '等你决定', taskCount: 2, memberCount: 2 }, { id: 'p2', title: '项目乙 · 空闲团队', state: 'lead_idle', stateLabel: '待负责人推进', taskCount: 0, memberCount: 1 }], experts: [idleExpert, runExpert] }
const leadB = { id: 'c2', name: '总控乙', roleLabel: '总控', duty: '负责另一条产品线', workspaceName: '主工作区', found: true, lost: false, state: 'idle', stateLabel: '空闲', summary: '暂无项目', counts: { projects: 0, activeProjects: 0, experts: 0, awaiting: 0, pending: 0 }, projects: [], experts: [] }
const state = {
  version: 9, mainWorkspaceId: 'wmain', mainSince: '2026-01-01T00:00:00Z',
  preferences: { onboarding: { completed: true } },
  roles: { developer: { label: '研发员' }, dispatcher: { label: '总控' } }, specialties: {},
  workspaces: { wmain: { id: 'wmain', name: '主工作区', path: 'E:/tmp/main' } },
  sessions: { c1: { id: 'c1', name: '总控 · 总控甲', kind: 'coordinator', roleLabel: '总控', workspaceId: 'wmain' }, c2: { id: 'c2', name: '总控 · 总控乙', kind: 'coordinator', roleLabel: '总控', workspaceId: 'wmain' } },
  leads: [leadA, leadB],
  projects: {
    p1: { id: 'p1', title: '项目甲 · 组织视图', status: 'in_progress', ownerSessionId: 'c1', updatedAt: '2026-01-05T00:00:00Z', state: 'awaiting_user', stateLabel: '等你决定', waiting: { running: 1 }, team: teamIdle, openTaskCount: 2, owner: { sessionId: 'c1', name: '总控 · 总控甲', roleLabel: '总控', found: true, lost: false }, stuck: { kind: 'question', text: '等你决定：要选方案 A 还是方案 B？' }, activeCount: 1, lastActivityAt: '2026-01-05T00:00:00Z' },
    p2: { id: 'p2', title: '项目乙 · 空闲团队', status: 'in_progress', ownerSessionId: 'c1', updatedAt: '2026-01-05T01:00:00Z', state: 'lead_idle', stateLabel: '待负责人推进', waiting: {}, team: [teamIdle[0]], openTaskCount: 0, owner: { sessionId: 'c1', name: '总控 · 总控甲', roleLabel: '总控', found: true, lost: false }, stuck: null, activeCount: 0, lastActivityAt: '2026-01-05T01:00:00Z' },
    p6: { id: 'p6', title: '旧项目己', status: 'done', ownerSessionId: 'c1', updatedAt: '2026-01-06T00:00:00Z', state: 'done', stateLabel: '已完成', waiting: {}, team: [], openTaskCount: 0, owner: { sessionId: 'c1', name: '总控 · 总控甲', roleLabel: '总控', found: true, lost: false }, stuck: { kind: 'done', text: '项目已完成' }, activeCount: 0 },
    p7: { id: 'p7', title: '废弃项目庚', status: 'cancelled', ownerSessionId: 'c1', updatedAt: '2026-01-07T00:00:00Z', state: 'cancelled', stateLabel: '已取消', waiting: {}, team: [], openTaskCount: 0, owner: { sessionId: 'c1', name: '总控 · 总控甲', roleLabel: '总控', found: true, lost: false }, stuck: { kind: 'cancelled', text: '项目已取消' }, activeCount: 0 },
  },
  userQuestions: [{ id: 'uq1', projectId: 'p1', sessionId: 'c1', status: 'open', question: '要选方案 A 还是方案 B？', context: '会影响后续接口' }],
  roleProposals: [],
  leadWait: { coordinators: [] }, activeTasks: [], specialties: {}, entities: {}, profiles: {},
  storage: {}, runtime: {}, inbox: [], audit: [], taskCounts: {}, taskTotal: 0, unread: 0, inboxTotal: 0, auditTotal: 0, promotions: [], memoryCandidates: [], memoryHistory: [],
}

fetchData = state
const disposers = []; const registeredSlots = []
const realSetInterval = globalThis.setInterval; const realClearInterval = globalThis.clearInterval
globalThis.setInterval = () => 1; globalThis.clearInterval = () => {}
let openedSessions = []; const layoutCalls = []
const ctx = {
  effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
  slots: { inject(name, fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d }, register(desc, component) { const entry = { desc, component }; registeredSlots.push(entry); return () => { const i = registeredSlots.indexOf(entry); if (i >= 0) registeredSlots.splice(i, 1) } } },
  contextMenus: { register(menu) { return () => {} }, notify() {} },
  layout: { selectPanel(id) { layoutCalls.push(id) } },
  uiWorkspace: { openSession(id) { openedSessions.push(id); return Promise.resolve() } },
  get(name) { return this[name] }
}
exported.apply(ctx)
await tick(); await tick(); await tick()
store.set(T.VIEW_KEY, 'workbench'); hookState.clear(); capturedEffects = []; openedSessions = []; layoutCalls.length = 0
const wb = () => topRender(h(T.Workbench, {}))
const wbNode = () => h(T.Workbench, {})
const nodes = (pred) => findAll(wbNode(), (n) => n.props && pred(n))
const byHook = (name) => nodes((n) => n.props['data-orch'] === name)
const detailSec = () => nodes((n) => n.props.className === 'ov9-detail')
const click = async (n, times = 3) => { assert(n && typeof n.props.onClick === 'function', 'clickable node'); n.props.onClick({}); for (let i = 0; i < times; i++) await tick() }

// ---- 1. v0.9 exports & helpers ----
assert(T.V9_CSS && T.V9LeadCard && T.V9ExpertCard && T.V9LeadDetail && T.V9LeadState && T.v9Leads && T.v9Clip && T.v9CleanName && T.v9LeadStateLabel && T.v9ToneForState, 'v0.9 components/helpers exported')
eq(T.v9Leads({}).length, 0, 'v9Leads tolerates missing leads')
eq(T.v9Leads(state).length, 2, 'v9Leads returns 2 leads')
assert(T.v9Clip('abcdefghij', 4).endsWith('…') && T.v9Clip('abc', 4) === 'abc', 'v9Clip truncates with ellipsis')
assert(!/总控\s*总控/.test(T.v9CleanName('总控', '总控 · 总控甲')), 'v9CleanName does not duplicate role words')
eq(T.v9LeadStateLabel({ state: 'awaiting_user' }), '等你决定', 'lead state label awaiting_user')
eq(T.v9LeadStateLabel({ state: 'error' }), '异常', 'lead state label error')
eq(T.v9LeadStateLabel({ state: 'idle' }), '空闲', 'lead state label idle')
eq(T.v9ToneForState('awaiting_user'), 'violet', 'tone awaiting_user violet')
eq(T.v9ToneForState('running'), 'cyan', 'tone running cyan')
eq(T.v9ToneForState('error'), 'red', 'tone error red')
eq(T.v9ToneForState('blocked'), 'amber', 'tone blocked amber')
eq(T.v9ToneForState('done'), 'green', 'tone done green')

// ---- 2. cyberpunk CSS ----
for (const token of ['#05070f', '#22d3ee', '#b26bff', '#ff4fd8', 'clip-path', 'prefers-reduced-motion', 'max-width: 640px', 'ov9-lead-card', 'ov9-expert', 'ov9-detail', 'ov9-kpi', 'monospace']) assert(T.V9_CSS.includes(token), 'V9_CSS token: ' + token)
assert(!/[A-Za-z]/.test('负责人节点'), 'sanity')

// ---- 3. Workbench default leads view ----
let html = wb()
assert(findAll(wbNode(), (n) => n.props && n.props['data-orch'] === 'workbench').length === 1, 'workbench root rendered')
assert(html.includes('有效负责人') && html.includes('全部项目') && html.includes('等你决定') && !html.includes('位 · 等你决定') && !html.includes('负责人 · 指挥节点'), 'leads section header dedupe (v1.0.1: totals in HUD, no duplicate count)')
assert(html.includes('＋ 发起新项目'), 'primary CTA new project')
assert(byHook('view-tabs').length === 1, 'view tabs rendered')
assert(byHook('lead-card').length === 2, 'two lead cards rendered')
assert(html.includes('总控甲') && html.includes('总控乙'), 'lead names visible')
assert(html.includes('负责 dsh-orchestrator 主线与交付'), 'lead duty visible')
assert(html.includes('等你决定') && html.includes('空闲'), 'lead states visible')
assert(html.includes('项目甲 · 组织视图') && html.includes('项目乙 · 空闲团队'), 'lead project mini list')
assert((html.includes('成员 2') || html.includes('专家 2')) && html.includes('执行中'), 'lead popover member summary')
assert(!html.includes('· 4席'), 'no seat-count suffix on expert names')
const leadsTab = byHook('view-tabs')[0].children.find((c) => c.props && c.props['data-orch-view'] === 'leads')
const projectsTab = byHook('view-tabs')[0].children.find((c) => c.props && c.props['data-orch-view'] === 'projects')
assert(leadsTab && projectsTab, 'both view tabs exist')
eq(leadsTab.props['aria-selected'], 'true', 'leads tab default selected')
assert(String(projectsTab.props.className).includes('active') === false, 'projects tab not active by default')

// switch to 全部项目
await click(projectsTab)
html = wb()
assert(html.includes('我的项目 · 全部项目'), 'projects view title after switch')
eq(byHook('view-tabs')[0].children.find((c) => c.props && c.props['data-orch-view'] === 'projects').props['aria-selected'], 'true', 'projects tab selected')
assert(byHook('lead-card').length === 0, 'lead cards hidden in projects view')
assert(detailSec().length === 0, 'lead detail not shown in projects view')
assert(html.includes('进行中 2 · 显示 2'), 'projects count 2 active')
assert(html.includes('已完成 / 已取消（2）'), 'finished details count in projects view')
assert(byHook('append-project').length >= 2 && byHook('complete-project').length >= 2 && byHook('terminate-project').length >= 2, 'active project cards have append/complete/terminate')

// back to leads
await click(byHook('view-tabs')[0].children.find((c) => c.props && c.props['data-orch-view'] === 'leads'))
html = wb()
assert(html.includes('有效负责人') && html.includes('＋ 发起新项目') && byHook('lead-card').length === 2, 'switching back restores leads view')

// ---- 4. lead detail ----
const leadCardA = byHook('lead-card')[0]
assert(leadCardA.props['aria-label'].includes('总控甲'), 'first lead card is lead A')
await click(leadCardA)
html = wb()
assert(detailSec().length === 1, 'lead detail opened by card click')
assert(byHook('lead-card').length === 0, 'lead cards replaced by detail')
assert(html.includes('LEAD NODE // 负责人节点'), 'detail header')
assert(html.includes('负责 dsh-orchestrator 主线与交付'), 'detail duty')
assert(byHook('detail-open-session').length === 1 && byHook('detail-new-project').length === 1 && byHook('lead-back').length === 1, 'detail action buttons')
assert(html.includes('成员 · 常驻在岗'), 'detail experts section title')
assert(byHook('expert-card').length === 2, 'detail renders 2 fixed expert cards')
assert(html.includes('研发员专家') && html.includes('测试专家') && html.includes('待命') && html.includes('执行中'), 'expert cards show names and idle/running states')
assert(html.includes('负责接口设计与实现'), 'expert duty readable')
assert(html.includes('负责项目 · 作战节点'), 'detail projects section title')
assert(byHook('lead-projects').length === 1 && byHook('append-project').length === 2 && byHook('complete-project').length === 2 && byHook('terminate-project').length === 2, 'detail project cards carry project actions')
assert(!render(byHook('lead-projects')[0].children).includes('旧项目己'), 'finished projects not in active lead project grid'); assert(html.includes('已完成 / 已取消（2）'), 'finished projects folded in lead detail details')
assert(byHook('lead-projects-empty').length === 0, 'no empty placeholder when projects exist')
// expert duty expand/collapse
const moreRun = byHook('expert-duty-more').filter((n) => render(n.children).includes('查看完整职责'))
assert(moreRun.length >= 1, 'long duty has expand button')
const prevTeam = nodes((n) => n.props['data-orch'] === 'expert-card').length
await click(moreRun[0])
html = wb()
assert(html.includes('收起职责'), 'duty expand toggles to 收起职责')
await click(byHook('expert-duty-more')[0])
html = wb()
assert(html.includes('查看完整职责'), 'duty collapse toggles back')
// detail new project pre-selects the lead
await click(byHook('detail-new-project')[0])
html = wb()
assert(byHook('owner-options').length === 1, 'new project modal opened from detail')
const optA = byHook('owner-option')[0]
eq(optA.props['data-orch-owner'], 'c1', 'preselected owner is lead A')
eq(optA.props['aria-pressed'], 'true', 'preselected owner pressed')
assert(byHook('owner-options')[0].children.some((c) => c.props && c.props['data-orch-owner'] === '__new__'), 'new-lead option present')
await click(byHook('modal-cancel')[0])
html = wb()
assert(byHook('owner-options').length === 0, 'cancel closes modal')
// back to lead list
await click(byHook('lead-back')[0])
html = wb()
assert(byHook('lead-card').length === 2 && detailSec().length === 0, 'lead-back returns to lead list')

// ---- 5. V9LeadCard standalone callbacks ----
hookState.clear(); capturedEffects = []
let detailCalls = 0
const standaloneCard = h(T.V9LeadCard, { lead: leadA, busy: false, onDetail: () => { detailCalls++ }, onNew: () => {}, onCoordinator: () => {} })
topRender(standaloneCard)
findAll(standaloneCard, (n) => n.props && n.props['data-orch'] === 'lead-detail')[0].props.onClick({})
eq(detailCalls, 1, 'V9LeadCard onDetail invoked')

// ---- 6. V9ExpertCard standalone: idle + threads + long duty ----
hookState.clear(); capturedEffects = []
const longDuty = idleExpert.duty
const exLong = Object.assign({}, idleExpert, { dutyFull: longDuty, threads: [{ projectId: 'p1', projectTitle: '项目甲 · 组织视图', state: 'done', stateLabel: '已完成', lastTaskTitle: '接口设计', progress: '已交付', lastActivityAt: '2026-01-03T00:00:00Z' }, { projectId: 'p2', projectTitle: '项目乙 · 空闲团队', state: 'idle', stateLabel: '待命', progress: '' }], projects: 2 })
const exNode = h(T.V9ExpertCard, { ex: exLong, busy: false, onOpenProject: () => {} })
let exHtml = topRender(exNode)
assert(exHtml.includes('研发员专家') && exHtml.includes('待命'), 'expert card name/state')
assert(exHtml.includes('参与项目 2'), 'expert card thread count 2')
assert(exHtml.includes('项目甲 · 组织视图') && exHtml.includes('项目乙 · 空闲团队'), 'expert card lists threads across projects')
assert(exHtml.includes('查看完整职责') && !exHtml.includes(longDuty), 'long duty clipped with expand button')
const dutyMore = findAll(exNode, (n) => n.props && n.props['data-orch'] === 'expert-duty-more')[0]
dutyMore.props.onClick()
exHtml = topRender(h(T.V9ExpertCard, { ex: exLong, busy: false, onOpenProject: () => {} }))
assert(exHtml.includes(longDuty) && exHtml.includes('收起职责'), 'full duty visible after expand')
const emptyExHtml = topRender(h(T.V9ExpertCard, { ex: Object.assign({}, idleExpert, { threads: [], projects: 0 }), busy: false, onOpenProject: () => {} }))
assert(emptyExHtml.includes('暂无参与项目'), 'expert without threads shows placeholder')

// ---- 7. V8Team: idle team is a member (not "暂无成员") ----
hookState.clear(); capturedEffects = []
let teamHtml = topRender(h(T.V8Team, { team: teamIdle, limit: 5 }))
assert(teamHtml.includes('待命') && teamHtml.includes('研发员专家'), 'idle member listed in team')
assert(!teamHtml.includes('暂无成员'), 'idle team does not show 暂无成员')
teamHtml = topRender(h(T.V8Team, { team: [], limit: 5 }))
assert(teamHtml.includes('暂无成员执行'), 'never-assigned team shows 暂无成员')

// ---- 8. V8Card: complete disabled with reason; finished read-only ----
hookState.clear(); capturedEffects = []
const cardProps = (p) => ({ p, sig: T.v8Signal(p, state), busy: false, onOpen() {}, onCoordinator() {}, onEdit() {}, onAppend() {}, onComplete() {}, onTerminate() {} })
const c1Node = h(T.V8Card, cardProps(state.projects.p1))
const c1Html = topRender(c1Node)
const c1Complete = findAll(c1Node, (n) => n.props && n.props['data-orch'] === 'complete-project')[0]
assert(c1Complete && c1Complete.props.disabled === true, 'complete disabled while 2 tasks open')
assert(c1Complete.props['data-orch-complete-reason'].includes('2 个未结束任务'), 'complete reason names open count')
assert(c1Html.includes('2 个未结束任务'), 'reason visible on card')
assert(findAll(c1Node, (n) => n.props && n.props['data-orch'] === 'append-project').length === 1 && findAll(c1Node, (n) => n.props && n.props['data-orch'] === 'terminate-project').length === 1, 'active card has append/terminate')
assert(c1Html.includes('待命'), 'card team shows idle member as 待命')
assert(!c1Html.includes('暂无成员'), 'card team with idle member does not show 暂无成员')

const c2Node = h(T.V8Card, cardProps(state.projects.p2))
topRender(c2Node)
const c2Complete = findAll(c2Node, (n) => n.props && n.props['data-orch'] === 'complete-project')[0]
assert(c2Complete && c2Complete.props.disabled === false, 'complete enabled when no open tasks')
eq(c2Complete.props['data-orch-complete-reason'], '', 'no reason when enabled')

const c6Node = h(T.V8Card, cardProps(state.projects.p6))
const c6Html = topRender(c6Node)
for (const hook of ['append-project', 'complete-project', 'terminate-project']) assert(findAll(c6Node, (n) => n.props && n.props['data-orch'] === hook).length === 0, 'done card has no ' + hook)
assert(c6Html.includes('只读') || c6Html.includes('已完成'), 'done card read-only indicator')

// p7 cancelled read-only too
const c7Node = h(T.V8Card, cardProps(state.projects.p7))
topRender(c7Node)
for (const hook of ['append-project', 'complete-project', 'terminate-project']) assert(findAll(c7Node, (n) => n.props && n.props['data-orch'] === hook).length === 0, 'cancelled card has no ' + hook)

// ---- 9. ProjectRoom standalone ----
hookState.clear(); capturedEffects = []
const roomProps = (pid, detail) => ({ projectId: pid, st: state, questions: [], proposals: [], busy: false, run: (fn) => fn(), act: async () => ({}), roleLabel: (r) => r, onClose() {}, onCoordinator() {}, onEdit() {}, onPause() {}, onAppend() {}, onComplete() {}, onTerminate() {}, initialDetail: detail })
const roomIdleDetail = Object.assign({}, state.projects.p1, { tasks: [{ id: 't1', title: '接口设计', status: 'running', sessionId: 's2', assigneeName: '测试专家' }, { id: 't2', title: '回归', status: 'queued', sessionId: 's1', assigneeName: '研发员专家' }, { id: 't3', title: '收尾', status: 'completed', sessionId: 's1', assigneeName: '研发员专家', completedAt: '2026-01-04T00:00:00Z' }] })
const r1Node = h(T.ProjectRoom, roomProps('p1', roomIdleDetail))
const r1Html = topRender(r1Node)
const r1Complete = findAll(r1Node, (n) => n.props && n.props['data-orch'] === 'room-complete')[0]
assert(r1Complete && r1Complete.props.disabled === true, 'room complete disabled with 2 open tasks')
assert(r1Complete.props['data-orch-complete-reason'].includes('还有 2 个未结束任务'), 'room complete reason names count')
assert(r1Html.includes('还有 2 个未结束任务'), 'room complete reason visible')
assert(findAll(r1Node, (n) => n.props && n.props['data-orch'] === 'room-append').length === 1 && findAll(r1Node, (n) => n.props && n.props['data-orch'] === 'room-terminate').length === 1, 'room has append/terminate')
assert(r1Html.includes('待命') || r1Html.includes('待命中'), 'room team shows idle member state')
assert(!r1Html.includes('暂无成员执行'), 'room idle team does not show 暂无成员执行')
assert(r1Html.includes('项目作战室') && r1Html.includes('项目甲 · 组织视图'), 'room header title')

hookState.clear(); capturedEffects = []
const r6Node = h(T.ProjectRoom, roomProps('p6', Object.assign({}, state.projects.p6, { tasks: [] })))
const r6Html = topRender(r6Node)
for (const hook of ['room-append', 'room-complete', 'room-terminate']) assert(findAll(r6Node, (n) => n.props && n.props['data-orch'] === hook).length === 0, 'finished room has no ' + hook)
assert(r6Html.includes('已结束 · 只读'), 'finished room read-only marker')

hookState.clear(); capturedEffects = []
const r2Node = h(T.ProjectRoom, roomProps('p2', Object.assign({}, state.projects.p2, { tasks: [] })))
topRender(r2Node)
const r2Complete = findAll(r2Node, (n) => n.props && n.props['data-orch'] === 'room-complete')[0]
assert(r2Complete && r2Complete.props.disabled === false, 'room complete enabled with no open tasks')

// ---- 10. Workbench: complete modal (disabled), terminate confirm ack ----
store.set(T.VIEW_KEY, 'workbench'); hookState.clear(); capturedEffects = []; fetchLog.length = 0
await click(byHook('view-tabs')[0].children.find((c) => c.props && c.props['data-orch-view'] === 'projects'))
// click complete on p1 → modal with disabled confirm
await click(byHook('complete-project')[0])
html = wb()
assert(html.includes('完成项目'), 'complete modal opened')
const confirmC = byHook('confirm-complete')[0]
assert(confirmC && confirmC.props.disabled === true, 'confirm-complete disabled with open tasks')
assert(html.includes('当前仍有 2 个未结束任务，项目暂时不能标记完成'), 'complete modal explains open tasks')
await click(byHook('modal-cancel')[0])
html = wb()
assert(byHook('confirm-complete').length === 0, 'complete modal cancelled')
assert(fetchLog.filter((r) => r.body && r.body.action === 'completeProject').length === 0, 'no complete action posted for disabled project')

// terminate modal: confirm disabled until ack, then enabled
await click(byHook('terminate-project')[0])
html = wb()
assert(byHook('terminate-warning').length === 1 && html.includes('所有未结束任务'), 'terminate modal warning lists task consequences')
assert(html.includes('历史任务、消息、审计与产物记录都会保留'), 'terminate modal says history kept')
assert(html.includes('不会影响其他项目或负责人会话'), 'terminate modal scopes impact')
let confirmT = byHook('confirm-terminate')[0]
assert(confirmT && confirmT.props.disabled === true, 'confirm-terminate disabled before ack')
const ack = byHook('terminate-ack')[0]
ack.props.onChange({ target: { checked: true } })
html = wb()
confirmT = byHook('confirm-terminate')[0]
assert(confirmT.props.disabled === false, 'confirm-terminate enabled after ack')
await click(byHook('modal-cancel')[0])
html = wb()
assert(byHook('confirm-terminate').length === 0, 'terminate modal cancelled')

// ---- 11. Workbench: append modal → action posted, notice + open session ----
store.set(T.VIEW_KEY, 'workbench'); hookState.clear(); capturedEffects = []; fetchLog.length = 0
await click(byHook('view-tabs')[0].children.find((c) => c.props && c.props['data-orch-view'] === 'projects'))
await click(byHook('append-project')[0])
html = wb()
assert(byHook('owner-options').length === 0 && html.includes('追加内容 · 项目甲 · 组织视图'), 'append modal opened')
assert(html.includes('发送给负责人的消息会包含'), 'append modal explains message')
const taAppend = byHook('owner-options').length === 0 && nodes((n) => n.props['data-orch-first-field'] !== undefined && n.type === 'textarea')[0]
assert(taAppend, 'append textarea found')
taAppend.props.onChange({ target: { value: '把接口文档补齐，并补充回归用例' } })
await tick()
await click(byHook('submit-append')[0], 6)
const appendActs = fetchLog.filter((r) => r.body && r.body.action === 'appendProjectInstruction')
assert(appendActs.length === 1, 'appendProjectInstruction action posted once')
eq(appendActs[0].body.projectId, 'p1', 'append action posts projectId')
eq(appendActs[0].body.instruction, '把接口文档补齐，并补充回归用例', 'append action posts instruction')
assert(fetchLog.filter((r) => r.body && r.body.action === 'createProject').length === 0 && fetchLog.filter((r) => r.body && r.body.action === 'createProjectForLead').length === 0, 'append does not create project')
html = wb()
assert(byHook('submit-append').length === 0, 'append modal closes after success')
assert(html.includes('追加内容已记录并通知负责人更新计划'), 'append notice shown')
assert(byHook('notice-open-session').length === 1, 'append notice offers open owner session')
// open owner session from notice
await click(byHook('notice-open-session')[0])
assert(openedSessions.includes('c1'), 'notice opens owner session c1')

// ---- 12. New project: require owner choice; then createProjectForLead ----
store.set(T.VIEW_KEY, 'workbench'); hookState.clear(); capturedEffects = []; fetchLog.length = 0; openedSessions = []
const newBtn = nodes((n) => n.props['data-orch-primary'] === 'new-project')[0]
assert(newBtn && render(newBtn.children).includes('发起新项目'), 'leads view has 发起新项目 CTA')
await click(newBtn)
html = wb()
assert(byHook('owner-options').length === 1, 'new project modal opens with owner options')
assert(byHook('owner-option').length === 3, '2 existing leads + new lead option')
assert(html.includes('交给哪位负责人（必选）'), 'owner choice is mandatory label')
assert(html.includes('＋ 新建负责人'), 'explicit new-lead option present')
// fill title + brief without owner → error, no action
let titleInput = nodes((n) => n.type === 'input' && n.props['data-orch-first-field'] !== undefined)[0]
titleInput.props.onChange({ target: { value: '新项目甲' } })
let briefTa = nodes((n) => n.type === 'textarea')[0]
briefTa.props.onChange({ target: { value: '建设新的组织视图项目' } })
await tick()
await click(byHook('submit-new')[0], 4)
html = wb()
assert(html.includes('请先选择由哪位负责人接手这个项目'), 'submit without owner shows error')
assert(fetchLog.filter((r) => r.body && (r.body.action === 'createProject' || r.body.action === 'createProjectForLead')).length === 0, 'no create action without owner choice')
assert(byHook('owner-options').length === 1, 'modal stays open after validation error')
// choose lead A (c1) and submit
await click(byHook('owner-option')[0], 1)
await click(byHook('submit-new')[0], 6)
const cpfActs = fetchLog.filter((r) => r.body && r.body.action === 'createProjectForLead')
assert(cpfActs.length === 1, 'createProjectForLead action posted once')
eq(cpfActs[0].body.ownerSessionId, 'c1', 'createProjectForLead ownerSessionId=c1')
eq(cpfActs[0].body.title, '新项目甲', 'createProjectForLead title')
eq(cpfActs[0].body.brief, '建设新的组织视图项目', 'createProjectForLead brief')
eq(cpfActs[0].body.accessMode, 'full', 'createProjectForLead default accessMode')
assert(fetchLog.filter((r) => r.body && r.body.action === 'createProject').length === 0, 'existing-lead flow does not call v0.7 createProject')
html = wb()
assert(byHook('submit-new').length === 0, 'new project modal closes after success')
assert(html.includes('已交给负责人'), 'new project notice shown')

// explicit new-lead option → v0.7 createProject
store.set(T.VIEW_KEY, 'workbench'); hookState.clear(); capturedEffects = []; fetchLog.length = 0
await click(nodes((n) => n.props['data-orch-primary'] === 'new-project')[0])
await click(byHook('owner-option')[2], 1)
eq(byHook('owner-option')[2].props['data-orch-owner'], '__new__', 'third option is __new__')
eq(byHook('owner-option')[2].props['aria-pressed'], 'true', 'new-lead option selected')
nodes((n) => n.type === 'input' && n.props['data-orch-first-field'] !== undefined)[0].props.onChange({ target: { value: '新负责人项目' } })
await tick()
nodes((n) => n.type === 'textarea')[0].props.onChange({ target: { value: '由新负责人负责' } })
await tick()
await click(byHook('submit-new')[0], 6)
const newActs = fetchLog.filter((r) => r.body && r.body.action === 'createProject')
assert(newActs.length === 1 && fetchLog.filter((r) => r.body && r.body.action === 'createProjectForLead').length === 0, 'new-lead option uses createProject (v0.7 flow)')
eq(newActs[0].body.title, '新负责人项目', 'createProject payload title')

// ---- 13. mobile & reduced-motion CSS guards ----
assert(T.V9_CSS.includes('@media (max-width: 640px)') && T.V9_CSS.includes('grid-template-columns:1fr'), 'mobile single-column grid rule')
assert(T.V9_CSS.includes('prefers-reduced-motion: reduce'), 'reduced motion media query')
assert(wb().includes('overflow-x:clip'), 'no horizontal overflow guard in workbench css')
assert(!wb().includes('prefers-color-scheme: light'), 'workbench dark theme is independent of light color scheme')


// ---- 14. v0.9.1 弹窗浮层回归：backdrop fixed 全屏居中 + modal 可滚动 + 移动端可见 ----
{
  const cssText = T.V9_CSS.replace(/\s+/g, ' ')
  const rules = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let mm
  while ((mm = re.exec(cssText))) rules.push({ sel: mm[1].trim(), body: mm[2].trim() })
  const rulesOf = (sel) => rules.filter((r) => r.sel.split(',').map((s) => s.trim()).includes(sel))
  const decl = (body, prop) => { const m = body.match(new RegExp('(?:^|;)\\s*' + prop.replace(/-/g, '\\-') + '\\s*:\\s*([^;]+)')); return m ? m[1].trim() : '' }
  const bdRules = rulesOf('.ov8 .orch-modal-backdrop')
  assert(bdRules.length >= 1, 'modal backdrop rule present in V9_CSS')
  const bdTop = bdRules[0].body
  eq(decl(bdTop, 'position'), 'fixed', 'modal backdrop is position:fixed (v0.9.1 regression: modal must be an overlay)')
  assert(/inset\s*:\s*0/.test(bdTop), 'modal backdrop covers the viewport (inset:0)')
  eq(decl(bdTop, 'display'), 'flex', 'modal backdrop is a flex container')
  eq(decl(bdTop, 'align-items'), 'center', 'modal backdrop centers vertically')
  eq(decl(bdTop, 'justify-content'), 'center', 'modal backdrop centers horizontally')
  eq(decl(bdTop, 'overflow'), 'auto', 'modal backdrop can scroll on short viewports')
  assert(decl(bdTop, 'padding') !== '', 'modal backdrop has padding')
  eq(decl(bdTop, 'z-index'), '70', 'modal backdrop sits above project room drawer (z-index 55)')
  assert(decl(bdTop, 'background') !== '' && /backdrop-filter/.test(bdTop), 'modal backdrop keeps dark/blur styling')
  assert(!bdRules.some((r) => /position\s*:\s*(static|absolute|relative)/.test(r.body)), 'no later rule overrides backdrop position away from fixed')
  const mdRules = rulesOf('.ov8 .orch-modal')
  assert(mdRules.length >= 1, 'modal dialog rule present in V9_CSS')
  const mdTop = mdRules[0].body
  eq(decl(mdTop, 'width'), '100%', 'modal dialog width:100%')
  eq(decl(mdTop, 'max-width'), '620px', 'modal dialog max-width 620px')
  assert(/max-height\s*:\s*calc\(100dvh - 48px\)/.test(mdTop), 'modal dialog capped to viewport height (100dvh)')
  eq(decl(mdTop, 'overflow'), 'auto', 'modal dialog content scrolls when taller than viewport')
  assert(decl(mdTop, 'padding') !== '', 'modal dialog has padding')
  assert(decl(mdTop, 'box-sizing') === 'border-box', 'modal dialog is border-box so padding never widens it past viewport')
  const i640 = T.V9_CSS.lastIndexOf('@media (max-width: 640px)')
  assert(i640 >= 0, 'mobile 640px media query present')
  const media640 = T.V9_CSS.slice(i640)
  assert(/\.ov8 \.orch-modal-backdrop \{ padding:12px 8px; \}/.test(media640), 'mobile modal backdrop padding tightened')
  assert(/\.ov8 \.orch-modal \{ max-height:calc\(100vh - 24px\); max-height:calc\(100dvh - 24px\); padding:14px 12px; \}/.test(media640), 'mobile modal dialog max-height/padding tightened')
}

// ---- 15. v0.9.1 滚动回归：工作台根 overlay 受限高度滚动容器 + admin 全屏浮层 ----
{
  const cssText = T.V9_CSS.replace(/\s+/g, ' ')
  const rules = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let mm
  while ((mm = re.exec(cssText))) rules.push({ sel: mm[1].trim(), body: mm[2].trim() })
  const rulesOf = (sel) => rules.filter((r) => r.sel.split(',').map((s2) => s2.trim()).includes(sel))
  const decl = (body, prop) => { const m = body.match(new RegExp('(?:^|;)\\s*' + prop.replace(/-/g, '\\-') + '\\s*:\\s*([^;]+)')); return m ? m[1].trim() : '' }
  const ovr = rulesOf('.orch-overlay')
  assert(ovr.length >= 1, 'workbench root .orch-overlay scroll container rule present in V9_CSS')
  const top = ovr[0].body
  eq(decl(top, 'position'), 'absolute', 'overlay is positioned against host frame (no longer static; v0.8 regression)')
  assert(/inset\s*:\s*0/.test(top), 'overlay fills host frame (inset:0) so it gets a bounded height')
  eq(decl(top, 'overflow-y'), 'auto', 'overlay scrolls vertically')
  eq(decl(top, 'overflow-x'), 'hidden', 'overlay never scrolls horizontally')
  eq(decl(top, 'z-index'), '30', 'overlay sits above host page, below room/modal')
  eq(decl(top, 'overscroll-behavior'), 'contain', 'overlay does not chain wheel scroll to host page')
  eq(decl(top, '-webkit-overflow-scrolling'), 'touch', 'iOS momentum scroll kept')
  assert(!ovr.some((r) => /(?:^|;)\s*overflow\s*:\s*(hidden|visible|clip)(?:\s*;|\s*$)/.test(r.body)), 'no .orch-overlay rule short-circuits scrolling with overflow:hidden')
  const adm = rulesOf('.orch-overlay[data-orch="admin"]')
  assert(adm.length >= 1, 'admin overlay rule present')
  eq(decl(adm[0].body, 'position'), 'fixed', 'admin page is a fixed full-screen layer')
  assert(/inset\s*:\s*0/.test(adm[0].body), 'admin page fills viewport')
  eq(decl(adm[0].body, 'overflow-y'), 'auto', 'admin page scrolls vertically')
  eq(decl(adm[0].body, 'z-index'), '60', 'admin page above workbench overlay')
  const mdRules = rulesOf('.ov8 .orch-modal')
  assert(mdRules.some((r) => decl(r.body, 'overscroll-behavior') === 'contain'), 'modal dialog does not chain wheel scroll to overlay behind')
  assert(/h\('div', \{ className: 'orch-overlay', 'data-orch': 'admin' \}/.test(src), 'admin branch renders root div .orch-overlay[data-orch=admin]')
  assert(/h\('style', null, CSS \+ ' ' \+ V8_CSS \+ ' ' \+ V9_CSS\)/.test(src), 'admin branch injects CSS + V8_CSS + V9_CSS (scroll rules reach admin page)')
}

console.log('test-v09-client passed, assertions: ' + passed)
process.exit(0)
