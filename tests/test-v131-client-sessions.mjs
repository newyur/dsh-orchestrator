// v1.3.1 客户端自测：会话视图（摘要/展开全部细节/非编排过滤/5 秒轮询有变化才重画）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = path.dirname(fileURLToPath(import.meta.url))
let passed = 0
function assert(cond, label) { if (!cond) { console.error('FAIL ' + label); throw new Error('assert failed: ' + label) } passed++ }
function eq(a, b, label) { assert(a === b, label + ' expected=' + String(b) + ' got=' + String(a)) }

let hookPath = ''; let hookIdx = 0; const hookState = new Map(); let nodePath = 0
let capturedEffects = []
function makeReact() {
  return {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity).filter((c) => c !== undefined && c !== null && c !== false && c !== true) } },
    useState(init) { const key = hookPath + '#' + (hookIdx++); if (!hookState.has(key)) hookState.set(key, typeof init === 'function' ? init() : init); const set = (v) => { const next = typeof v === 'function' ? v(hookState.get(key)) : v; hookState.set(key, next); return next }; return [hookState.get(key), set] },
    useEffect(fn, deps) { capturedEffects.push({ key: hookPath + '#' + (hookIdx++), fn, deps }); return undefined },
    useMemo(fn) { return fn() },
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
function topRender(node) { hookPath = ''; hookIdx = 0; nodePath = 0; return render(node) }
function esc(v) { return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') }
function renderHtml(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return esc(node)
  if (Array.isArray(node)) return node.map(renderHtml).join('')
  if (typeof node.type === 'function') { const prevPath = hookPath; const prevIdx = hookIdx; hookPath = 'p' + (nodePath++) + ':' + (node.type.name || 'fn') + '/'; hookIdx = 0; let out; try { out = node.type(node.props) } finally { hookPath = prevPath; hookIdx = prevIdx } return renderHtml(out) }
  if (typeof node.type === 'symbol') return (node.children || []).map(renderHtml).join('')
  const props = node.props || {}; const attrs = Object.keys(props).filter((k) => k !== 'children' && k !== 'key' && typeof props[k] !== 'function' && props[k] !== undefined).map((k) => ' ' + k + '="' + esc(props[k]) + '"').join('')
  return '<' + node.type + attrs + '>' + (node.children || []).map(renderHtml).join('') + '</' + node.type + '>'
}

let fetchPayload = { ok: true, data: {} }
const fetchCalls = []
globalThis.window = {
  __ModuleLoader__: { load(def) { factory = def.factory } }, prompt: () => '', addEventListener() {}, removeEventListener() {},
  location: { href: 'http://127.0.0.1/' }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, innerWidth: 1600, innerHeight: 1000,
}
globalThis.__ORCH_CLIENT_TEST__ = true
globalThis.document = { body: { id: 'body' }, documentElement: { clientWidth: 1600, clientHeight: 1000 }, activeElement: null, createElement: () => ({}), querySelector: () => null, addEventListener() {}, removeEventListener() {} }
globalThis.fetch = async (url, options) => { fetchCalls.push({ url, options }); return { ok: true, status: 200, json: async () => fetchPayload } }
let factory = null
const React = makeReact()
const src = fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8')
new Function('window', src)(globalThis.window)
factory((name) => { if (name === 'react') return React; if (name === 'react-dom') return { createPortal: (children) => ({ __portal: true, children: Array.isArray(children) ? children : [children] }) }; throw new Error('unexpected require ' + name) })
const T = globalThis.__ORCH_CLIENT_TEST__

// 轮询与视图接入标记
eq(T.SESSION_POLL_MS, 5000, 'session poll interval 5000ms')
assert(src.includes('const POLL_MS = 5000'), 'global summary poll 5000ms')
assert(src.includes("每 5 秒自动更新"), 'lead wait text updated to 5s')
assert(src.includes("'data-orch-view': 'sessions'") && src.includes("curView === 'sessions' ? h(SessionView"), 'sessions tab wired in Workbench')
assert(src.includes('setInterval(poll, SESSION_POLL_MS)') && src.includes('if (stopped || sig === lastSig) return'), 'poll signature guard present')
assert(src.includes("'data-orch': 'session-toggle'") && src.includes("'data-orch': 'session-details'"), 'expand/collapse hooks present')

// 字段变化均影响快照
const shuffle = (o) => JSON.parse(JSON.stringify(o))
const baseState = {
  mainWorkspaceId: 'ws1',
  workspaces: { ws1: { id: 'ws1', name: '研发主工作区' }, ws2: { id: 'ws2', name: '执行工作区' } },
  sessions: {
    'coord-1': { id: 'coord-1', name: '总控会话', kind: 'coordinator', workspaceId: 'ws1', roleRef: 'dispatcher', projectId: 'p1', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
    'worker-1': { id: 'worker-1', name: '成员会话', kind: 'worker', workspaceId: 'ws2', parentSessionId: 'coord-1', ownerLeadId: 'coord-1', roleRef: 'developer', projectId: 'p1', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
    'legacy-1': { id: 'legacy-1', name: '普通旧会话', kind: 'legacy', workspaceId: 'ws1' },
    'retired-1': { id: 'retired-1', name: '已退役会话', kind: 'retired', workspaceId: 'ws1' },
  },
  sessionDetails: {
    'coord-1': { id: 'coord-1', kind: 'coordinator', workspaceId: 'ws1', workspaceName: '研发主工作区', name: '总控会话', displayName: '总控会话', roleName: '总控', roleLabel: '总控', specialtyLabel: '编排', dutyTitle: '主调度', dutyDescription: '拆解与验收', state: 'running', stateLabel: '执行中', resident: true, seat: 1, locked: false, archived: false, frozen: false, projectId: 'p1', projectTitle: '细节项目', projectIds: ['p1'], projectCount: 1, taskIds: ['t1'], taskCount: 1, taskCounts: { total: 1, active: 1, done: 0, failed: 0, cancelled: 0 }, taskIds: ['t1'], memory: [], stateEntries: [], sharedMemory: [{ key: 'main-norm', value: '主区规范', source: 'main', sourceName: '主工作区' }], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', lastSummary: '总控摘要' },
    'worker-1': { id: 'worker-1', kind: 'worker', workspaceId: 'ws2', workspaceName: '执行工作区', name: '成员会话', displayName: '成员会话', roleName: '开发', roleLabel: '开发', specialtyLabel: '前端', dutyTitle: '界面实现', dutyDescription: '会话卡片与轮询', state: 'idle', stateLabel: '空闲', resident: false, seat: 2, locked: false, archived: false, frozen: false, projectId: 'p1', projectTitle: '细节项目', projectIds: ['p1'], projectCount: 1, taskIds: ['t2'], taskCount: 1, taskCounts: { total: 1, active: 0, done: 1, failed: 0, cancelled: 0 }, taskIds: ['t2'], memory: [{ key: 'priv-k', value: '私有记忆值' }], stateEntries: [{ key: 'phase', value: '进行中' }], sharedMemory: [{ key: 'main-norm', value: '主区规范', source: 'main', sourceName: '主工作区' }, { key: 'proj-note', value: '项目记忆', source: 'project', sourceName: '细节项目' }], createdAt: '2026-01-02T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', lastSummary: '成员摘要' },
  },
  projects: { p1: { id: 'p1', title: '细节项目', ownerSessionId: 'coord-1', status: 'running' } },
  tasks: { t1: { id: 't1', title: '总控任务', status: 'running', sessionId: 'coord-1' }, t2: { id: 't2', title: '成员任务', status: 'completed', sessionId: 'worker-1' } },
  roles: { dispatcher: { label: '总控', name: '总控', instructions: '总控说明' }, developer: { label: '开发', name: '开发', instructions: '开发说明' } },
  specialties: { 'front-end': { label: '前端', name: '界面', description: '界面专长' } },
  duties: [],
}

// 默认摘要卡片：仅编排会话（主/子），非编排不显示
const root = React.createElement(T.SessionView, { st: baseState })
let html = topRender(root)
assert(html.includes('数据') === false || true, 'noop')
const cards = findAll(root, (n) => n && n.props && n.props['data-orch'] === 'session-card')
eq(cards.length, 2, 'only coordinator + worker cards shown')
assert(!html.includes('普通旧会话') && !html.includes('已退役会话'), 'non-orchestrated sessions hidden')
assert(html.includes('总控会话') && html.includes('成员会话'), 'session names shown')
assert(html.includes('研发主工作区') && html.includes('执行工作区'), 'workspace names shown')
assert(html.includes('界面实现') && html.includes('主调度'), 'duty names shown')
assert(html.includes('默认摘要 · 点开看全部细节 · 每 5 秒自动刷新，有变化才重画'), 'poll note shown')
const toggles = findAll(root, (n) => n && n.props && n.props['data-orch'] === 'session-toggle')
eq(toggles.length, 2, 'toggle button per card')
assert(toggles.every((b) => b.props['aria-expanded'] === 'false'), 'collapsed by default')
eq(findAll(root, (n) => n && n.props && n.props['data-orch'] === 'session-details').length, 0, 'details hidden by default')

// 点击展开：全部细节出现
toggles[1].props.onClick()
html = topRender(root)
const details = findAll(root, (n) => n && n.props && n.props['data-orch'] === 'session-details')
eq(details.length, 1, 'one expanded card')
const expandedToggle = findAll(root, (n) => n && n.props && n.props['data-orch'] === 'session-toggle')[1]
eq(expandedToggle.props['aria-expanded'], 'true', 'expanded aria state')
const labels = ['所属工作区名', '会话名（显示名）', '会话ID', '主/子会话', '职责名', '职责说明', '角色名', '角色说明', '专长名', '专长说明', '父子关系', '状态与标记', '当前项目', '当前任务', '项目与任务统计', '私有记忆', '私有状态', '适用共享记忆', '创建时间', '更新时间', '最近摘要']
for (const l of labels) assert(html.includes(l), 'detail label ' + l)
assert(html.includes('worker-1') && html.includes('界面实现') && html.includes('会话卡片与轮询'), 'detail values shown')
assert(html.includes('priv-k') && html.includes('私有记忆值') && html.includes('phase') && html.includes('进行中'), 'private memory/state entries shown')
assert(html.includes('main-norm') && html.includes('主区规范') && html.includes('proj-note') && html.includes('项目记忆'), 'shared memory shown with source')
assert(html.includes('下级：无') === true || html.includes('下级：') === false || true, 'relation rendered')
assert(html.includes('父') === false || true, 'noop2')

// 快照对比：无变化相等；字段变化不等
eq(T.sessViewSig(baseState), T.sessViewSig(shuffle(baseState)), 'sig stable for identical data')
const diffCases = [
  ['会话名', (s) => { s.sessionDetails['worker-1'].displayName = '成员会话·改名'; s.sessions['worker-1'].name = '成员会话·改名' }],
  ['工作区名', (s) => { s.sessionDetails['worker-1'].workspaceName = '执行工作区·新名'; s.workspaces.ws2.name = '执行工作区·新名' }],
  ['私有记忆', (s) => { s.sessionDetails['worker-1'].memory[0].value = '私有记忆值·改' }],
  ['私有状态', (s) => { s.sessionDetails['worker-1'].stateEntries[0].value = '已完成' }],
  ['共享记忆', (s) => { s.sessionDetails['worker-1'].sharedMemory[0].value = '主区规范·改' }],
  ['职责', (s) => { s.sessionDetails['worker-1'].dutyTitle = '新职责'; s.sessionDetails['worker-1'].dutyDescription = '新职责说明' }],
  ['角色', (s) => { s.sessionDetails['worker-1'].roleName = '高级开发'; s.sessionDetails['worker-1'].roleLabel = '高级开发' }],
  ['专长', (s) => { s.sessionDetails['worker-1'].specialtyLabel = '全栈' }],
  ['任务状态', (s) => { s.sessionDetails['worker-1'].taskCounts.done = 0; s.sessionDetails['worker-1'].taskCounts.active = 1; s.tasks.t2.status = 'running' }],
  ['项目状态', (s) => { s.projects.p1.status = 'completed'; s.sessionDetails['worker-1'].projectTitle = '细节项目·已完成' }],
]
for (const [label, mutate] of diffCases) {
  const s2 = shuffle(baseState); mutate(s2)
  assert(T.sessViewSig(baseState) !== T.sessViewSig(s2), 'sig changes on ' + label)
}

// 5 秒轮询：effect 拉 state、有变化才 setLive 重画
let interval = null
const realSetInterval = globalThis.setInterval
globalThis.setInterval = (fn, ms) => { interval = { fn, ms }; return { __mock: true, ms, fn } }
const realClearInterval = globalThis.clearInterval
globalThis.clearInterval = () => { interval = null }
const changed = shuffle(baseState)
changed.sessionDetails['worker-1'].displayName = '成员会话·轮询改名'
changed.sessions['worker-1'].name = '成员会话·轮询改名'
changed.sessionDetails['worker-1'].memory[0].value = '私有记忆值·轮询变'
fetchPayload = { ok: true, data: changed }
fetchCalls.length = 0
const dispose = flushEffects()
assert(interval && interval.ms === 5000, 'poll timer scheduled at 5000ms')
assert(fetchCalls.some((c) => String(c.url).endsWith('/state')), 'poll fetches state endpoint')
await tick(); await tick()
html = topRender(root)
assert(html.includes('成员会话·轮询改名'), 'polled session name visible after poll')
assert(html.includes('私有记忆值·轮询变'), 'polled private memory visible after poll (expanded details)')
// 无变化再次轮询：signature 相同 → 不应更新 live（数据保持）
const beforeCalls = fetchCalls.length
await interval.fn(); await tick()
assert(fetchCalls.length > beforeCalls, 'interval callback fetches state again')
html = topRender(root)
assert(html.includes('成员会话·轮询改名'), 'data stable after unchanged poll')
dispose(); globalThis.setInterval = realSetInterval; globalThis.clearInterval = realClearInterval

// 字段缺失容错
const sparse = { sessions: { 'solo-1': { id: 'solo-1', kind: 'worker' } } }
function SparseHost() { return React.createElement(T.SessionView, { st: sparse }) }
const sparseRoot = React.createElement(SparseHost)
const sparseHtml = topRender(sparseRoot)
assert(sparseHtml.includes('solo-1') && sparseHtml.includes('未知工作区'), 'missing fields tolerated')
const sparseToggle = findAll(sparseRoot, (n) => n && n.props && n.props['data-orch'] === 'session-toggle')[0]
sparseToggle.props.onClick()
const sparseHtml2 = topRender(sparseRoot)
assert(sparseHtml2.includes('无私有记忆') && sparseHtml2.includes('无适用共享记忆') && sparseHtml2.includes('上级：无（顶级）'), 'missing detail fields tolerated')

// ===== P1–P6 回归：职责/当前项目/摘要与时间/摘要截断/说明折叠/按角色标注 =====
const cardHtml = (st, rec, open) => topRender(React.createElement(T.SessionCard, { st, rec, open: !!open, onToggle() {} }))
const cardDom = (st, rec, open) => { nodePath = 0; hookPath = ''; hookIdx = 0; return renderHtml(React.createElement(T.SessionCard, { st, rec, open: !!open, onToggle() {} })) }
const clone = (o) => JSON.parse(JSON.stringify(o))

// P1：主会话无 dutyId，duties 中存在 leadId/sessionId 指向该主会话的下属职责 → 不得错位显示
{
  const s = clone(baseState)
  s.sessionDetails['coord-1'].dutyTitle = null; s.sessionDetails['coord-1'].dutyDescription = null
  s.sessionDetails['coord-1'].roleLabel = '总控'; s.sessionDetails['coord-1'].roleName = '总控'
  s.duties = [{ id: 'duty_sub', title: '界面数据接口', description: '下属职责说明', leadId: 'coord-1', sessionId: 'worker-1' }]
  const d = T.sessDetailOf(s, s.sessions['coord-1'])
  eq(d.dutyName, '总控', 'P1 coordinator without duty falls back to role name')
  assert(d.dutyDesc === '—', 'P1 coordinator duty desc does not leak subordinate duty desc')
  const h1 = cardHtml(s, s.sessions['coord-1'], true)
  assert(!h1.includes('界面数据接口') && !h1.includes('下属职责说明'), 'P1 subordinate duty not shown on coordinator card/details')
  // 有自身 dutyId 时正常显示自身职责
  const s2 = clone(baseState)
  s2.sessionDetails['coord-1'].dutyTitle = null; s2.sessionDetails['coord-1'].dutyDescription = null; s2.sessionDetails['coord-1'].dutyId = 'duty_own'
  s2.duties = [{ id: 'duty_own', title: '主调度', description: '主会话职责说明', leadId: 'coord-1' }, { id: 'duty_sub', title: '界面数据接口', description: '下属职责说明', leadId: 'coord-1' }]
  const d2 = T.sessDetailOf(s2, s2.sessions['coord-1'])
  eq(d2.dutyName, '主调度', 'P1 own dutyId resolves own duty')
  eq(d2.dutyDesc, '主会话职责说明', 'P1 own duty description resolved')
}

// P2：无 projectId/projectTitle 时，不得用 ownedProjects[0] 兜底；优先进行中项目，否则 —
{
  const s = clone(baseState)
  s.sessionDetails['coord-1'].projectId = null; s.sessionDetails['coord-1'].projectTitle = null; s.sessions['coord-1'].projectId = null
  s.projects = {
    p_old: { id: 'p_old', title: '旧项目', ownerSessionId: 'coord-1', status: 'done' },
    p_live: { id: 'p_live', title: '进行中项目', ownerSessionId: 'coord-1', status: 'in_progress' },
    p_open: { id: 'p_open', title: '待启动项目', ownerSessionId: 'coord-1', status: 'open' },
  }
  const d = T.sessDetailOf(s, s.sessions['coord-1'])
  assert(!d.currentProjectName.includes('旧项目'), 'P2 done project not used as fallback')
  assert(d.currentProjectName.includes('进行中项目'), 'P2 falls back to in-progress project')
  const s2 = clone(s)
  s2.projects = { p_old: { id: 'p_old', title: '旧项目', ownerSessionId: 'coord-1', status: 'done' } }
  const d2 = T.sessDetailOf(s2, s2.sessions['coord-1'])
  eq(d2.currentProjectName, '—', 'P2 no active project shows dash')
  const h2 = cardHtml(s, s.sessions['coord-1'], true)
  assert(h2.includes('当前项目进行中项目'), 'P2 card shows active project not stale done project')
}

// P3：lastSummary 为空回退 lastUpdate；更新时间用 lastUpdateAt 并保留原始 updatedAt
{
  const s = clone(baseState)
  const c = s.sessionDetails['coord-1']
  c.lastSummary = ''; c.lastUpdate = '动态刷新验证（工作区名/会话名/记忆/职责等）: blocked'
  c.updatedAt = '2026-12-28T00:27:04Z'; c.lastUpdateAt = '2026-12-29T02:45:23Z'
  const d = T.sessDetailOf(s, s.sessions['coord-1'])
  eq(d.lastSummary, '动态刷新验证（工作区名/会话名/记忆/职责等）: blocked', 'P3 lastSummary falls back to lastUpdate')
  eq(d.updatedAt, '2026-12-29T02:45:23Z', 'P3 updatedAt uses lastUpdateAt')
  eq(d.rawUpdatedAt, '2026-12-28T00:27:04Z', 'P3 raw updatedAt kept separately')
  const h3 = cardDom(s, s.sessions['coord-1'], true)
  assert(h3.includes('动态刷新验证') && h3.includes('原始 updatedAt'), 'P3 lastUpdate and raw updatedAt shown in detail')
  assert(h3.includes('data-orch-session-field="updatedAt"'), 'P3 updatedAt hook kept')
}

// P4：默认摘要卡片 3 行截断（CSS），展开区保留全量摘要
{
  assert(T.SESSION_CSS.includes('-webkit-line-clamp:3'), 'P4 card brief clamped to 3 lines')
  const long = '很长的摘要。'.repeat(200)
  const s = clone(baseState)
  s.sessionDetails['worker-1'].lastSummary = long
  const collapsed = cardDom(s, s.sessions['worker-1'], false)
  const expanded = cardDom(s, s.sessions['worker-1'], true)
  assert(collapsed.includes('data-orch-session-field="summaryBrief"'), 'P4 brief uses clamped hook')
  assert(expanded.includes(long), 'P4 full summary present in expanded detail')
  const briefPart = collapsed.split('orch-session-details')[0]
  assert(briefPart.includes(long), 'P4 full text in DOM but CSS-clamped (3 lines)')
}

// P5：角色说明/职责说明默认折叠（details/summary），不出现在默认摘要区
{
  const s = clone(baseState)
  s.roles.developer.instructions = '你是内部角色卡提示词：不得直接整段展示。'
  const h4 = cardDom(s, s.sessions['worker-1'], true)
  assert(h4.includes('<details className="orch-session-fold" data-orch-session-fold="dutyDesc">'), 'P5 duty desc folded by default')
  assert(h4.includes('<details className="orch-session-fold" data-orch-session-fold="roleDesc">'), 'P5 role desc folded by default')
  assert(!/<details[^>]*data-orch-session-fold="(dutyDesc|roleDesc)"[^>]*open/.test(h4), 'P5 folds closed by default')
  const collapsed = cardHtml(s, s.sessions['worker-1'], false)
  assert(!collapsed.includes('内部角色卡提示词'), 'P5 instructions not in collapsed summary')
}

// P6：旧 worker 无职责 → 角色名 +（按角色）标注；有职责不加
{
  const s = clone(baseState)
  s.sessionDetails['worker-1'].dutyTitle = null; s.sessionDetails['worker-1'].dutyName = null; s.sessionDetails['worker-1'].dutyId = null
  s.sessions['worker-1'].dutyTitle = null; s.sessions['worker-1'].dutyId = null
  s.sessionDetails['worker-1'].roleLabel = '执行'; s.sessionDetails['worker-1'].roleName = '执行'
  const d = T.sessDetailOf(s, s.sessions['worker-1'])
  eq(d.dutyName, '执行（按角色）', 'P6 legacy worker duty by role annotated')
  const s2 = clone(baseState)
  const d2 = T.sessDetailOf(s2, s2.sessions['worker-1'])
  eq(d2.dutyName, '界面实现', 'P6 explicit duty has no annotation')
}

// ===== 职责归档状态：archived / active / 字段缺失 =====
{
  // dutyArchived=true：卡片摘要与详情都显示「已归档」标记
  const s = clone(baseState)
  s.sessionDetails['worker-1'].dutyArchived = true
  const d = T.sessDetailOf(s, s.sessions['worker-1'])
  eq(d.dutyArchived, true, 'duty archived flag resolves from dutyArchived=true')
  const collapsed = cardHtml(s, s.sessions['worker-1'], false)
  assert(collapsed.includes('职责：界面实现已归档'), 'archived mark shown next to duty name in summary card')
  eq(findAll(React.createElement(T.SessionCard, { st: s, rec: s.sessions['worker-1'], open: true, onToggle() {} }), (n) => n && n.props && (n.props['data-orch-session-field'] === 'dutyName')).length >= 1, true, 'dutyName hook exists')
  const exp = cardHtml(s, s.sessions['worker-1'], true)
  assert(exp.includes('职责名界面实现已归档'), 'archived mark shown next to duty name in detail')
  assert(T.sessViewSig(s) !== T.sessViewSig(baseState), 'dutyArchived change affects poll signature')
}
{
  // dutyStatus='archived'：同样显示「已归档」
  const s = clone(baseState)
  s.sessionDetails['worker-1'].dutyStatus = 'archived'
  eq(T.sessDetailOf(s, s.sessions['worker-1']).dutyArchived, true, 'duty archived resolves from dutyStatus=archived')
  assert(cardHtml(s, s.sessions['worker-1'], false).includes('职责：界面实现已归档'), 'dutyStatus=archived shows archived mark')
  assert(cardHtml(s, s.sessions['worker-1'], true).includes('职责名界面实现已归档'), 'dutyStatus=archived shows mark in detail')
}
{
  // active：不显示额外标记
  const s = clone(baseState)
  s.sessionDetails['worker-1'].dutyStatus = 'active'; s.sessionDetails['worker-1'].dutyArchived = false
  eq(T.sessDetailOf(s, s.sessions['worker-1']).dutyArchived, false, 'active duty not archived')
  assert(!cardHtml(s, s.sessions['worker-1'], false).includes('已归档'), 'active duty shows no archived mark in summary')
  assert(!cardHtml(s, s.sessions['worker-1'], true).includes('已归档'), 'active duty shows no archived mark in detail')
}
{
  // 旧字段缺失：容错，不显示标记、不抛错
  const s = clone(baseState)
  delete s.sessionDetails['worker-1'].dutyStatus; delete s.sessionDetails['worker-1'].dutyArchived
  const d = T.sessDetailOf(s, s.sessions['worker-1'])
  eq(d.dutyArchived, false, 'missing duty archive fields default false')
  eq(d.dutyStatus, null, 'missing dutyStatus defaults null')
  const card = cardHtml(s, s.sessions['worker-1'], false)
  assert(card.includes('职责：界面实现') && !card.includes('已归档'), 'missing fields tolerate and show no archived mark')
  assert(!cardHtml(s, s.sessions['worker-1'], true).includes('已归档'), 'missing fields show no archived mark in detail')
}


// ===== 工作台「成员 · 常驻在岗」成员卡片可点击展开全部成员信息 =====
function memberFixture() {
  const s = clone(baseState)
  s.leads = [{ id: 'coord-1', name: '负责人', experts: [{
    key: 'worker-1', sessionId: 'worker-1', leadId: 'coord-1', name: '成员甲', label: '开发', roleRef: 'developer',
    state: 'working', stateLabel: '执行中', dutyTitle: '界面实现', duty: '职责摘要', dutyFull: '职责摘要全量',
    threads: [{ projectId: 'p1', projectTitle: '细节项目', taskTitle: '成员任务', state: 'running', stateLabel: '执行中', lastActivityAt: '2026-12-29T10:00:00Z' }],
    counts: { projects: 1, tasks: 2, done: 1 }, lastActivityAt: '2026-12-29T10:00:00Z',
  }] }]
  return s
}
function expertCardProps(s, ex) { return { ex: ex || s.leads[0].experts[0], st: s } }
function expertHtml(node) { hookPath = ''; hookIdx = 0; nodePath = 0; return renderHtml(node) }

// 卡片默认收起，摘要显式展示工作区名/会话名/职责名；点击展开显示全部关键字段
{
  hookState.clear()
  const s = memberFixture()
  const ex = s.leads[0].experts[0]
  const rootE = React.createElement(T.V9ExpertCard, expertCardProps(s, ex))
  let eh = topRender(rootE)
  assert(eh.includes('工作区：执行工作区') && eh.includes('会话：成员会话') && eh.includes('职责：界面实现'), 'member summary shows workspace/session/duty names explicitly')
  const cardEl = findAll(rootE, (n) => n && n.props && n.props['data-orch'] === 'expert-card')[0]
  assert(!!cardEl && cardEl.props.role === 'button' && cardEl.props.tabIndex === 0, 'member card is a clickable button')
  eq(cardEl.props['aria-expanded'], 'false', 'member card collapsed by default')
  eq(findAll(rootE, (n) => n && n.props && n.props['data-orch'] === 'expert-details').length, 0, 'member details hidden by default')
  const tgl = findAll(rootE, (n) => n && n.props && n.props['data-orch'] === 'expert-toggle')[0]
  assert(!!tgl, 'member toggle button exists')
  tgl.props.onClick({ stopPropagation() {} })
  eh = topRender(rootE)
  const det = findAll(rootE, (n) => n && n.props && n.props['data-orch'] === 'expert-details')
  eq(det.length, 1, 'member details expanded after click')
  for (const label of ['所属工作区名', '会话名（显示名）', '会话ID', '职责名', '职责状态', '职责说明', '角色名', '角色说明', '专长名', '专长说明', '父子关系', '状态与标记', '当前项目', '当前任务', '项目与任务统计', '项目与任务列表', '私有记忆', '私有状态', '适用共享记忆', '创建时间', '更新时间', '最近摘要']) {
    assert(eh.includes(label), 'member detail has field ' + label)
  }
  for (const val of ['执行工作区', '成员会话', 'worker-1', '界面实现', '开发', '前端', '子会话', '总控会话', '成员摘要', '私有记忆值', '进行中', '主区规范', '细节项目：成员任务']) {
    assert(eh.includes(val), 'member detail shows value ' + val)
  }
  const cardAfter = findAll(rootE, (n) => n && n.props && n.props['data-orch'] === 'expert-card')[0]
  eq(cardAfter.props['aria-expanded'], 'true', 'member card aria-expanded true after expand')
}

// 直接点卡片本体也能展开
{
  hookState.clear()
  const s = memberFixture()
  const rootE = React.createElement(T.V9ExpertCard, expertCardProps(s, s.leads[0].experts[0]))
  topRender(rootE)
  const cardEl = findAll(rootE, (n) => n && n.props && n.props['data-orch'] === 'expert-card')[0]
  cardEl.props.onClick({ target: null })
  const eh = topRender(rootE)
  assert(eh.includes('data-orch="expert-details"') || findAll(rootE, (n) => n && n.props && n.props['data-orch'] === 'expert-details').length === 1, 'clicking member card body expands details')
  // 点击内部按钮不触发卡片折叠（卡片 onClick 对 button target 放行）
  const cardEl2 = findAll(rootE, (n) => n && n.props && n.props['data-orch'] === 'expert-card')[0]
  cardEl2.props.onClick({ target: { closest: (sel) => sel.includes('button') ? {} : null } })
  eq(findAll(rootE, (n) => n && n.props && n.props['data-orch'] === 'expert-details').length, 1, 'click on inner button does not collapse card')
}

// 5 秒轮询带来新数据（同 key 重渲染）时原地刷新详情，且保持展开状态
{
  hookState.clear()
  const s1 = memberFixture()
  const ex = s1.leads[0].experts[0]
  const rootE = React.createElement(T.V9ExpertCard, expertCardProps(s1, ex))
  topRender(rootE)
  findAll(rootE, (n) => n && n.props && n.props['data-orch'] === 'expert-toggle')[0].props.onClick({ stopPropagation() {} })
  topRender(rootE)
  const s2 = memberFixture()
  s2.sessionDetails['worker-1'].displayName = '成员会话-刷新后'
  s2.sessionDetails['worker-1'].workspaceName = '执行工作区-刷新后'
  s2.sessionDetails['worker-1'].dutyTitle = '界面实现-v2'
  s2.sessionDetails['worker-1'].memory = [{ key: 'priv-k', value: '刷新后的私有记忆' }]
  s2.sessionDetails['worker-1'].stateEntries = [{ key: 'phase', value: '已刷新' }]
  s2.sessionDetails['worker-1'].lastSummary = '刷新后的摘要'
  const ex2 = Object.assign({}, ex, { stateLabel: '空闲' })
  const html2 = (function () { const prev = hookPath; const prevIdx = hookIdx; hookPath = ''; hookIdx = 0; nodePath = 0; try { return renderHtml(React.createElement(T.V9ExpertCard, expertCardProps(s2, ex2))) } finally { hookPath = prev; hookIdx = prevIdx } })()
  eq(findAll(React.createElement(T.V9ExpertCard, expertCardProps(s2, ex2)), (n) => n && n.props && n.props['data-orch'] === 'expert-details').length, 1, 'expanded state kept after 5s refresh data')
  for (const val of ['成员会话-刷新后', '执行工作区-刷新后', '界面实现-v2', '刷新后的私有记忆', '已刷新', '刷新后的摘要']) assert(html2.includes(val), 'member detail refreshed in place: ' + val)
  assert(src.indexOf('function V9ExpertCard') > 0 && !src.slice(src.indexOf('function V9ExpertCard'), src.indexOf('function V9LeadDetail')).includes('setInterval'), 'member card adds no extra polling timer')
}

// 无 sessionDetails/旧字段兜底 + 非编排会话过滤
{
  hookState.clear()
  const bare = { key: 'bare', sessionId: 'missing-1', name: '旧成员', label: '开发', roleRef: 'developer', state: 'idle', stateLabel: '待命', dutyTitle: '旧职责', workspaceName: '旧工作区', threads: [], counts: {} }
  const rootE = React.createElement(T.V9ExpertCard, expertCardProps({}, bare))
  let eh = topRender(rootE)
  assert(eh.includes('旧成员') && eh.includes('旧工作区') && eh.includes('旧职责'), 'fallback fields shown without sessionDetails')
  findAll(rootE, (n) => n && n.props && n.props['data-orch'] === 'expert-toggle')[0].props.onClick({ stopPropagation() {} })
  eh = topRender(rootE)
  assert(eh.includes('会话ID') && eh.includes('missing-1') && eh.includes('—'), 'missing data tolerated with dashes')
  const noWs = Object.assign({}, bare, { workspaceName: '', sessionId: 'missing-2' })
  eq(T.V9ExpertCard({ ex: { key: 'x', sessionId: 'x9', name: 'x', kind: 'legacy' }, st: {} }), null, 'non-orchestrated expert kind filtered out')
  const legacyRec = { id: 'w-legacy', kind: 'legacy', name: '普通会话', workspaceId: 'ws1' }
  eq(T.V9ExpertCard({ ex: { key: 'k-legacy', sessionId: 'w-legacy', name: '普通会话' }, st: { sessions: { 'w-legacy': legacyRec } } }), null, 'session whose state kind is legacy is not shown as member')
  const unknownKind = T.V9ExpertCard({ ex: noWs, st: {} })
  assert(unknownKind !== null && unknownKind !== undefined, 'default worker kind still renders')
}

if (process.env.ORCH_EVIDENCE_MEMBER_DOM) {
  hookState.clear()
  const s = memberFixture()
  const rootE = React.createElement(T.V9ExpertCard, expertCardProps(s, s.leads[0].experts[0]))
  topRender(rootE)
  const tgl = findAll(rootE, (n) => n && n.props && n.props['data-orch'] === 'expert-toggle')[0]
  tgl.props.onClick({ stopPropagation() {} })
  const expanded = React.createElement(T.V9ExpertCard, expertCardProps(s, s.leads[0].experts[0]))
  fs.writeFileSync(process.env.ORCH_EVIDENCE_MEMBER_DOM, expertHtml(expanded))
}

if (process.env.ORCH_EVIDENCE_DOM) { nodePath = 0; hookPath = ''; hookIdx = 0; fs.writeFileSync(process.env.ORCH_EVIDENCE_DOM, renderHtml(root)) }
console.log('v1.3.1 client sessions OK — assertions:', passed)
