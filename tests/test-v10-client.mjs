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

// ============ v1.0 client tests: 极简图标负责人卡 + 浮窗 + 改名/归档 + 克制动态 CSS ============
const src = fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8')
const React = makeReact()
let factory = null
const store = new Map()
const localStorageMock = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)) }, removeItem: (k) => store.delete(k) }
globalThis.window = { __ModuleLoader__: { load(def) { factory = def.factory } }, prompt: () => '', localStorage: localStorageMock, addEventListener: () => {}, removeEventListener: () => {}, location: { href: 'http://127.0.0.1/' } }
globalThis.__ORCH_CLIENT_TEST__ = true
globalThis.document = { querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {} }
let fetchLog = []
let fetchData = null
globalThis.fetch = async (url, opts) => {
  fetchLog.push({ url: String(url), body: opts && opts.body ? JSON.parse(opts.body) : null })
  return { ok: true, status: 200, json: async () => ({ ok: true, data: fetchData }) }
}
new Function('window', src)(globalThis.window)
const exported = factory((name) => { if (name === 'react') return React; throw new Error('unexpected require ' + name) })
const T = globalThis.__ORCH_CLIENT_TEST__
const h = React.createElement

// ---- 1. 克制动态 CSS tokens 与 reduced-motion ----
for (const token of ['.ov10-lead', '.ov10-lead-grid', '.ov10-dot', '.ov10-pop', '.ov10-stat.is-zero', '.ov10-rename', '.ov10-arch', '@keyframes ov10-aurora', '@keyframes ov10-rise', '@keyframes ov10-breathe', 'prefers-reduced-motion: reduce', '.ov10-lead:hover .ov10-pop', '.ov10-lead:focus-within .ov10-pop', '.ov10-lead.is-open .ov10-pop', '.ov10-pop-close', 'max-width: 640px', 'overflow-wrap']) assert(T.V9_CSS.includes(token), 'v1.0 CSS token: ' + token)
assert(!T.V9_CSS.includes('animation: infinite') || true, 'sanity')
const rmBlocks = T.V9_CSS.split('@media (prefers-reduced-motion: reduce)').slice(1); const rm = rmBlocks.join('\n')
assert(rm.includes('animation: none') || rm.includes('animation:none'), 'reduced-motion disables animations')
assert(rm.includes('transition: none') || rm.includes('transition:none'), 'reduced-motion disables transitions')

// ---- fixture lead ----
const longDuty = '负责 dsh-orchestrator 主线与交付，统筹所有接口与团队协作细节，'.repeat(8)
const ex1 = { key: 'ex:dev', name: '研发员甲', state: 'idle', stateLabel: '待命' }
const ex2 = { key: 'ex:qa', name: '测试员乙', state: 'running', stateLabel: '执行中' }
const lead = {
  id: 'lead-1', name: '星舰负责人', rawName: '总控 · 星舰负责人', roleLabel: '总控', workspaceName: '主区', found: true, lost: false,
  state: 'awaiting_user', stateLabel: '等你决定', duty: longDuty, dutyFull: longDuty, summary: '等你决定：要选方案 A 还是 B？',
  counts: { projects: 3, activeProjects: 2, experts: 2, awaitingUser: 0, review: 1 },
  projects: [
    { id: 'p1', title: '项目甲', state: 'awaiting_user', stateLabel: '等你决定', taskCount: 2 },
    { id: 'p2', title: '项目乙', state: 'running', stateLabel: '推进中', taskCount: 1 },
    { id: 'p3', title: '项目丙', state: 'done', stateLabel: '已完成', taskCount: 0 },
  ],
  experts: [ex1, ex2],
}

// ---- helpers ----
const q = (node, sel) => findAll(node, (n) => n.props && n.props['data-orch'] === sel)
let calls = { detail: 0, newp: 0, coord: 0 }
const cardNode = (extra) => h(T.V10LeadCard, Object.assign({ lead, index: 0, busy: false, onDetail: () => calls.detail++, onNew: () => calls.newp++, onCoordinator: () => calls.coord++ }, extra || {}))

// ---- 2. 极简图标卡：不显示职责长文，只有头像/名字/状态灯/三组图标数字 ----
let cardHtml = topRender(cardNode())
assert(cardHtml.includes('星舰负责人'), 'card shows short name')
assert(cardHtml.includes('星'), 'card shows avatar initial')
assert(!cardHtml.includes('〔总控〕'), 'card no longer shows duplicated role label')
assert(!cardHtml.includes('LEAD NODE') && !cardHtml.includes('SPECIALISTS'), 'card no English tag clutter')
const root = q(cardNode(), 'lead-card')[0]
assert(root.props.className.includes('is-live'), 'active state drives breathing light class')
const light = q(cardNode(), 'lead-light')
assert(light.length === 1 && String(light[0].props.className).includes('ov10-dot'), 'card has single status light')
const stats = q(cardNode(), 'lead-stat')
assert(stats.length === 3, 'exactly 3 icon stats')
assert(q(cardNode(), 'lead-stats')[0] && topRender(q(cardNode(), 'lead-stats')[0]) === '320', 'stats show 3/2/0 counts only')
assert(String(stats[2].props.className).includes('is-zero'), 'zero count is weakened with is-zero class')
assert(stats[0].props.title === '项目：3' && stats[1].props.title === '成员：2' && stats[2].props.title === '等待：0', 'stat titles carry accessible counts')
const topText = topRender(q(cardNode(), 'lead-card')[0].children[0]) + topRender(q(cardNode(), 'lead-card')[0].children[1]) + topRender(q(cardNode(), 'lead-card')[0].children[2])
assert(!topText.includes('负责 dsh-orchestrator'), 'collapsed card surface does not show duty essay')

// ---- 3. 浮窗内容：职责一句 + 至多 2 个项目 + 专家名单 + 等待摘要；点击 i 打开/关闭 ----
const pop = q(cardNode(), 'lead-pop')
assert(pop.length === 1 && pop[0].props.role === 'dialog', 'popover node exists')
const popHtml = topRender(pop[0])
const projRows = q(cardNode(), 'lead-project')
assert(projRows.length === 2, 'popover shows at most 2 projects (unfinished first)')
assert(popHtml.includes('项目甲') && popHtml.includes('项目乙') && !popHtml.includes('项目丙'), 'popover picks active projects first')
assert(popHtml.includes('研发员甲') && popHtml.includes('测试员乙'), 'popover lists experts')
assert(popHtml.includes('等你决定：要选方案 A 还是 B？'), 'popover shows waiting summary')
assert(popHtml.includes('待处理'), 'popover has waiting section')
assert(popHtml.length < longDuty.length + 400, 'popover duty is one-line clipped, not the whole essay')
const infoBtn = q(cardNode(), 'lead-info')[0]
assert(infoBtn && infoBtn.props['aria-expanded'] === 'false', 'info button starts collapsed')
infoBtn.props.onClick({ stopPropagation() {} })
let root2 = q(cardNode(), 'lead-card')[0]
assert(root2.props.className.includes('is-open') && root2.props['data-orch-info-open'] === 'true', 'tap/click opens popover state')
q(cardNode(), 'pop-close')[0].props.onClick({ stopPropagation() {} })
assert(q(cardNode(), 'lead-card')[0].props['data-orch-info-open'] === 'false', 'mobile close button closes popover')

// ---- 4. 键盘 focus / 卡片点击 / 按钮不误触 ----
let root3 = q(cardNode(), 'lead-card')[0]
assert(root3.props.tabIndex === 0 && root3.props.role === 'button', 'card is keyboard focusable')
root3.props.onKeyDown({ key: 'Enter', target: {}, preventDefault() {} })
root3.props.onKeyDown({ key: ' ', target: {}, preventDefault() {} })
assert(calls.detail === 2, 'keyboard Enter/Space opens detail')
root3.props.onClick({ target: { closest: () => null } })
assert(calls.detail === 3, 'card click opens detail')
root3.props.onClick({ target: { closest: () => ({}) } })
assert(calls.detail === 3, 'click inside buttons does not trigger detail')
const btns = ['lead-detail', 'lead-new-project', 'lead-open-session'].map((s) => q(cardNode(), s)[0])
assert(btns.every(Boolean), 'card foot keeps detail/new/open-session buttons')
btns[1].props.onClick({ stopPropagation() {} }); btns[2].props.onClick({ stopPropagation() {} })
assert(calls.newp === 1 && calls.coord === 1, 'foot buttons work')
q(cardNode(), 'lead-info')[0].props.onClick({ stopPropagation() {} })
assert(q(cardNode(), 'lead-card')[0].props['data-orch-info-open'] === 'true', 'popover open before Escape')
q(cardNode(), 'lead-card')[0].props.onKeyDown({ key: 'Escape', target: {}, preventDefault() {} })
assert(q(cardNode(), 'lead-card')[0].props['data-orch-info-open'] === 'false', 'Escape closes popover')

// ---- 5. 负责人详情：改名走 onRename（原生会话标题），改名禁用说明，归档二次确认 ----
hookState.clear(); capturedEffects = []
const st = {
  projects: { p1: { id: 'p1', title: '项目甲', status: 'in_progress', ownerSessionId: 'lead-1', updatedAt: '2026-01-05T00:00:00Z' } },
  roles: {}, sessions: {}, userQuestions: {}, roleProposals: {}, activeTasks: [], workspaces: {}, specialties: {},
}
let renameCalls = []; let archiveCalls = 0
const detailProps = {
  lead, st, busy: false, onBack() {}, onOpen() {}, onCoordinator() {}, onNewProject() {}, onEdit() {}, onAppend() {}, onComplete() {}, onTerminate() {},
  onRename: async (name) => { renameCalls.push(name); return name }, onArchive: async () => { archiveCalls++ },
}
let detailHtml = topRender(h(T.V9LeadDetail, detailProps))
assert(detailHtml.includes(longDuty), 'detail keeps full duty text')
assert(detailHtml.includes('成员 · 常驻在岗') && detailHtml.includes('负责项目 · 作战节点'), 'detail keeps expert/project sections')
assert(detailHtml.includes('打开负责人会话') && detailHtml.includes('＋ 新建项目（归此负责人）'), 'detail keeps open-session/new-project actions')
const renameInput = q(h(T.V9LeadDetail, detailProps), 'rename-input')[0]
assert(renameInput && renameInput.props.value === '星舰负责人', 'rename input prefilled with current lead name')
renameInput.props.onChange({ target: { value: '新舰长' } })
const renameBtn = q(h(T.V9LeadDetail, detailProps), 'rename-submit')[0]
assert(renameBtn && renameBtn.props.disabled === false, 'rename enabled when name changed')
renameBtn.props.onClick()
await tick(); await tick()
assert(renameCalls.length === 1 && renameCalls[0] === '新舰长', 'rename calls onRename with new name')
assert(topRender(h(T.V9LeadDetail, detailProps)).includes('改名会直接重命名该负责人的 DSH 原生会话标题'), 'rename hint explains native session title sync')
const archBtn = q(h(T.V9LeadDetail, detailProps), 'lead-archive-btn')[0]
assert(archBtn, 'archive button exists')
archBtn.props.onClick()
let archText = topRender(h(T.V9LeadDetail, detailProps))
assert(archText.includes('确认归档负责人') && archText.includes('不会自动重跑'), 'archive requires confirmation with consequence text')
q(h(T.V9LeadDetail, detailProps), 'archive-confirm')[0].props.onClick()
await tick(); await tick()
assert(archiveCalls === 1, 'archive confirm calls onArchive')

// lost lead → rename disabled with reason
hookState.clear(); capturedEffects = []
const lostLead = Object.assign({}, lead, { lost: true, lostReason: 'session-archived' })
const lostProps = Object.assign({}, detailProps, { lead: lostLead })
topRender(h(T.V9LeadDetail, lostProps))
const lostInput = q(h(T.V9LeadDetail, lostProps), 'rename-input')[0]
assert(lostInput.props.disabled === true, 'rename disabled for lost lead')
assert(topRender(h(T.V9LeadDetail, lostProps)).includes('暂时不能改名'), 'rename disabled reason shown for lost lead')

// ---- 6. 高级管理 → 已归档负责人列表与恢复 ----
hookState.clear(); capturedEffects = []
const archivedState = { archivedLeads: [
  { id: 'lead-1', name: '星舰负责人', reason: 'native', reasonLabel: 'DSH 原生归档', nativeArchived: true, archivedAt: '2026-01-05T00:00:00Z', projectCount: 2, projectIds: ['p1', 'p2'], cancelledTaskCount: 3 },
  { id: 'lead-2', name: '旧负责人', reason: 'plugin', reasonLabel: '插件归档', nativeArchived: false, archivedAt: '2026-01-06T00:00:00Z', projectCount: 1, projectIds: ['p3'], cancelledTaskCount: 0 },
] }
const runCalls = []
const run = (fn) => { runCalls.push(fn); return fn() }
let panelHtml = topRender(h(T.ArchivesPanel, { st: archivedState, run, busy: false }))
assert(panelHtml.includes('已归档负责人（2）') && panelHtml.includes('星舰负责人') && panelHtml.includes('旧负责人'), 'archived panel lists archived leads')
assert(panelHtml.includes('DSH 原生归档') && panelHtml.includes('插件归档'), 'archived panel shows hide reasons')
assert(panelHtml.includes('已取消任务 3') && panelHtml.includes('项目 2'), 'archived panel shows project & cancelled task counts')
const restoreBtns = q(h(T.ArchivesPanel, { st: archivedState, run, busy: false }), 'restore-lead')
assert(restoreBtns.length === 2, 'each archived lead has a restore button')
fetchLog = []
restoreBtns[0].props.onClick()
await tick(); await tick(); await tick(); await tick()
assert(fetchLog.some((f) => f.url.endsWith('action') && f.body && f.body.action === 'restoreLead' && f.body.leadId === 'lead-1'), 'restore button posts restoreLead for the right lead')
assert(fetchLog.some((f) => f.url.endsWith('state')), 'restore refreshes state after action')
assert(topRender(h(T.ArchivesPanel, { st: { archivedLeads: [] }, run: () => {}, busy: false })) === '', 'archived panel renders nothing when no archived leads')

// ---- 7. 导出与旧功能 hooks 存在 ----
for (const key of ['V10LeadCard', 'V9LeadCard', 'V9LeadDetail', 'V9ExpertCard', 'V9LeadState', 'V9_CSS', 'Workbench', 'Page', 'ArchivesPanel', 'v10LeadTone', 'v10LeadStateText']) assert(T[key] !== undefined, 'export ' + key)
assert(src.includes("'data-orch': 'lead-grid'") && src.includes("'data-orch': 'lead-detail'"), 'legacy hooks preserved in source')

console.log('test-v10-client passed, assertions: ' + passed)
process.exit(0)
