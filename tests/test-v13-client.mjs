// v1.3 client tests: 统一档案视图（五类）、人设历史与回退按钮、负责人详情动态职责区块、locale/版本文档契约。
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
    useMemo(fn) { return fn() },
  }
}
function render(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(render).join('')
  if (node && node.__portal) return node.children.map(render).join('')
  if (typeof node.type === 'function') { const prevPath = hookPath; const prevIdx = hookIdx; hookPath = 'p' + (nodePath++) + ':' + (node.type.name || 'fn') + '/'; hookIdx = 0; let out; try { out = node.type(node.props) } finally { hookPath = prevPath; hookIdx = prevIdx } return render(out) }
  if (typeof node.type === 'symbol') return node.children.map(render).join('')
  return node.children.map(render).join('')
}
function walk(node, visit) {
  if (node === null || node === undefined || node === false) return
  if (typeof node === 'string' || typeof node === 'number') return
  if (Array.isArray(node)) { node.forEach((n) => walk(n, visit)); return }
  if (node && node.__portal) { visit(node); node.children.forEach((c) => walk(c, visit)); return }
  if (typeof node.type === 'symbol') { (node.children || []).forEach((c) => walk(c, visit)); return }
  if (typeof node.type === 'function') { const prevPath = hookPath; const prevIdx = hookIdx; hookPath = 'p' + (nodePath++) + ':' + (node.type.name || 'fn') + '/'; hookIdx = 0; let out; try { out = node.type(node.props) } finally { hookPath = prevPath; hookIdx = prevIdx } walk(out, visit); return }
  visit(node); if (node.children) node.children.forEach((c) => walk(c, visit))
}
function findAll(node, pred) { const out = []; nodePath = 0; walk(node, (n) => { if (pred(n)) out.push(n) }); return out }
const tick = () => new Promise((r) => setTimeout(r, 0))
function flushEffects() { const list = capturedEffects; capturedEffects = []; const disposers = []; for (const e of list) { const d = e.fn(); if (typeof d === 'function') disposers.push(d) } return () => { for (const d of disposers) d() } }

// ---- DOM / window / fetch mocks ----
const fetchCalls = []
let fetchPayload = { ok: true, data: {} }
globalThis.window = {
  __ModuleLoader__: { load(def) { factory = def.factory } }, prompt: () => '', addEventListener() {}, removeEventListener() {},
  location: { href: 'http://127.0.0.1/' }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, innerWidth: 1600, innerHeight: 1000,
}
globalThis.__ORCH_CLIENT_TEST__ = true
globalThis.document = { body: { id: 'body' }, documentElement: { clientWidth: 1600, clientHeight: 1000 }, activeElement: null, createElement: () => ({}), querySelector: () => null, addEventListener() {}, removeEventListener() {} }
globalThis.fetch = async (url, options) => { let body = null; try { body = options && options.body ? JSON.parse(options.body) : null } catch { body = null } fetchCalls.push({ url, body }); return { ok: true, status: 200, json: async () => fetchPayload } }
let factory = null
const React = makeReact()
const src = fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8')
const ReactDOMShim = { createPortal: (children, container) => ({ __portal: true, children: Array.isArray(children) ? children : [children], container }) }
new Function('window', src)(globalThis.window)
const exported = factory((name) => { if (name === 'react') return React; if (name === 'react-dom') return ReactDOMShim; throw new Error('unexpected require ' + name) })
const T = globalThis.__ORCH_CLIENT_TEST__

// ---- 版本 / 文档 / locale 契约 ----
const pkg = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8'))
eq(pkg.version, '1.3.0', 'package version 1.3.0')
assert(pkg.description.includes('动态团队') && pkg.description.includes('统一档案'), 'package description mentions dynamic team and unified profile')
const loc = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'locale', 'zh-CN.json'), 'utf8'))
for (const k of ['dynamicTeam', 'duties', 'dutyItem', 'unifiedProfile', 'unifiedProfileHint', 'identity', 'memory', 'state', 'permissionsView', 'relations', 'roleHistory', 'roleHistoryHint', 'revertRole', 'tokenBudget', 'memberReuse', 'memberParallel', 'workspaceNew', 'workspaceLogical']) assert(loc.workbench && typeof loc.workbench[k] === 'string' && loc.workbench[k].length > 0, 'locale key workbench.' + k)
const readme = fs.readFileSync(path.join(HERE, '..', 'README.md'), 'utf8')
const changelog = fs.readFileSync(path.join(HERE, '..', 'CHANGELOG.md'), 'utf8')
const usage = fs.readFileSync(path.join(HERE, '..', 'docs', 'USAGE.md'), 'utf8')
const arch = fs.readFileSync(path.join(HERE, '..', 'docs', 'ARCHITECTURE.md'), 'utf8')
const testing = fs.readFileSync(path.join(HERE, '..', 'docs', 'TESTING.md'), 'utf8')
assert(readme.includes('version-1.3.0') && readme.includes('动态团队') && readme.includes('统一档案'), 'README documents v1.3 dynamic team and unified profile')
assert(changelog.includes('## 1.3.0') && changelog.includes('orch_team') && changelog.includes('统一五类档案'), 'CHANGELOG records 1.3.0 features')
assert(usage.includes('动态团队') && usage.includes('统一档案') && usage.includes('memberMode') && usage.includes('revertRole'), 'USAGE documents dynamic team and unified profile')
assert(arch.includes('duties') && arch.includes('dispatchDynamicTeam') && arch.includes('roleCardHistory') && arch.includes('PROFILE_BUDGET'), 'ARCHITECTURE documents v1.3 model')
assert(testing.includes('test-v13.mjs') && testing.includes('test-v13-client.mjs'), 'TESTING matrix lists v1.3 tests')
assert(src.includes("'data-orch': 'unified-profile'") && src.includes("'data-orch': 'role-history'") && src.includes("'data-orch': 'role-revert'") && src.includes("'data-orch': 'lead-duties'") && src.includes("'data-orch': 'duty-item'"), 'client exposes v1.3 test hooks')
assert(src.includes("'profileView'") && src.includes("'revertEntityCard'"), 'client calls profileView and revertEntityCard actions')
assert(src.includes('统一档案视图 · 人设 / 记忆 / 状态 / 权限视图 / 关系') && src.includes('动态职责 · 按项目拆解') && src.includes('回退到此版本'), 'client copy present')

function topRender(node) { hookPath = ''; hookIdx = 0; nodePath = 0; return render(node) }

// ---- 负责人详情：动态职责只读区块 ----
const mkLead = (over) => Object.assign({
  id: 'c1', name: '负责人', found: true, roleLabel: '负责人', state: 'idle', stateLabel: '空闲', dutyFull: '负责整体拆解、分派与验收',
  experts: [], counts: { activeProjects: 0, projects: 0, experts: 0, awaitingUser: 0, review: 0 }, projects: [],
}, over || {})
const draftSt = { sessions: {}, tasks: {}, roles: {}, projects: {}, duties: [] }
const handlers = { onBack() {}, onOpen() {}, onNewProject() {}, onEdit() {}, onAppend() {}, onComplete() {}, onTerminate() {}, onRename: async () => '', onArchive: async () => {}, onCoordinator() {} }
const leadWithDuties = mkLead({ duties: [{ id: 'd1', title: '需求分析', version: 1 }, { id: 'd2', title: '测试审查', version: 3 }] })
const el1 = React.createElement(T.V9LeadDetail, Object.assign({ lead: leadWithDuties, st: draftSt, busy: false }, handlers))
const html1 = topRender(el1)
assert(html1.includes('动态职责 · 按项目拆解') && html1.includes('需求分析 · v1') && html1.includes('测试审查 · v3'), 'lead detail renders dynamic duties with versions')
const dutyNodes = findAll(el1, (n) => n && n.props && n.props['data-orch'] === 'duty-item')
eq(dutyNodes.length, 2, 'lead detail duty items count')
const noDuty = React.createElement(T.V9LeadDetail, Object.assign({ lead: mkLead({ experts: [] }), st: draftSt, busy: false }, handlers))
eq(findAll(noDuty, (n) => n && n.props && n.props['data-orch'] === 'lead-duties').length, 0, 'no duty section when lead has no duties')

// ---- 通用档案：人设历史、回退按钮、统一档案视图 ----
hookState.clear(); capturedEffects = []
const profiles = {
  workspaces: { w1: { id: 'w1', title: '主区', roleCard: { label: '协调', name: '负责人', instructions: '工作区底色' }, memory: [{ key: '共享规范', value: '共同规范', revision: 1 }], stateEntries: [], roleCardHistory: [] } },
  sessions: {
    s1: {
      id: 's1', workspaceId: 'w1', title: '成员一',
      roleCard: { label: '开发', name: '成员一', instructions: '第二版职责' },
      roleCardHistory: [
        { at: '2026-12-28T01:00:00.000Z', by: 'user', card: { label: '开发', name: '成员一', instructions: '第一版职责' } },
        { at: '2026-12-28T02:00:00.000Z', by: 's1', card: { label: '开发', name: '成员一', instructions: '第二版职责' } },
      ],
      memory: [{ key: '私有记忆', value: '只在会话内', revision: 2, updatedBy: 's1' }],
      stateEntries: [{ key: 'next', value: '等待验收', revision: 1 }],
    },
  },
  user: { preferences: [], observations: [] },
}
const profilesSt = { profiles, entities: profiles, workspaces: {}, sessions: {}, roles: {}, projects: {}, tasks: {} }
fetchPayload = { ok: true, data: { unified: {
  sessionId: 's1',
  identity: { card: { label: '开发', name: '成员一', instructions: '第二版职责' }, history: profiles.sessions.s1.roleCardHistory, note: '人设=工作区底色+会话私有覆盖；修改留历史可回退' },
  memory: { private: profiles.sessions.s1.memory, shared: profiles.workspaces.w1.memory, note: 'x' },
  state: { private: profiles.sessions.s1.stateEntries, shared: [] },
  permissions: { view: 'member（只执行本会话任务并向负责会话上报；不能派活/改职责/管理）', canDispatch: false, canExecute: true, canManage: false, duty: '程序开发', note: '权限由配置与角色边界控制；动态职责不改变权限' },
  relations: { workspaceId: 'w1', dutyId: 'd1', dutyTitle: '程序开发', dutyVersion: 2, leadId: 'c1', projectIds: ['p1'], taskIds: ['t1'] },
  budget: { totalTokens: 300, identityChars: 200, privateEntries: 30, privateChars: 200, sharedEntries: 50, sharedChars: 200, stateEntries: 3, stateChars: 100 },
}, budget: { totalTokens: 300 } } }
const runCalls = []
const run = async (fn) => { runCalls.push(fn); await fn() }
const el2 = React.createElement(T.ProfilesTab, { st: profilesSt, run, busy: false })
topRender(el2)
// 首次渲染后 effect 会选中默认会话；flush 一次让 targetId 生效并触发统一档案读取
flushEffects(); await tick(); await tick(); await tick()
topRender(el2)
const histNodes = findAll(el2, (n) => n && n.props && n.props['data-orch'] === 'role-history')
assert(histNodes.length > 0 && histNodes.some((n) => String(render(n)).includes('人设历史（2）')), 'role history header rendered with snapshot count')
const revertBtns = findAll(el2, (n) => n && n.props && n.props['data-orch'] === 'role-revert')
assert(revertBtns.length >= 1 && revertBtns.some((n) => String(render(n)).includes('回退到此版本')), 'revert buttons rendered')
// 触发回退按钮：验证调用 revertEntityCard 并带上 historyIndex
fetchCalls.length = 0
const btn = revertBtns[revertBtns.length - 1]
await btn.props.onClick()
await tick()
const revertCall = fetchCalls.find((c) => c.url && c.url.includes('action') && c.body && c.body.action === 'revertEntityCard')
assert(revertCall && revertCall.body.scope === 'session' && revertCall.body.id === 's1' && Number.isInteger(revertCall.body.historyIndex), 'revert button posts revertEntityCard with scope/id/historyIndex')

// 再 flush 一次：targetId 生效后的 profileView effect
flushEffects(); await tick(); await tick(); await tick()
const html2 = topRender(el2)
const profileFetch = fetchCalls.find((c) => c.body && c.body.action === 'profileView' && c.body.sessionId === 's1')
assert(!!profileFetch, 'profileView requested for the selected session')
for (const token of ['统一档案视图 · 人设 / 记忆 / 状态 / 权限视图 / 关系', '① 人设（生效角色卡）', '② 记忆（私有 1 / 共享 1）', '③ 状态（私有 1 / 共享 0）', '④ 权限视图（只读）', '⑤ 项目 / 任务关系（只读）', '程序开发 v2', 'member（只执行本会话任务并向负责会话上报；不能派活/改职责/管理）', '注入预算：总 300 token']) assert(html2.includes(token), 'unified profile view renders: ' + token)
const unifiedNodes = findAll(el2, (n) => n && n.props && n.props['data-orch'] === 'unified-profile')
eq(unifiedNodes.length, 1, 'unified profile card rendered once')
const secIds = ['unified-identity', 'unified-memory', 'unified-state', 'unified-permissions', 'unified-relations']
for (const id of secIds) eq(findAll(el2, (n) => n && n.props && n.props['data-orch'] === id).length, 1, 'unified section ' + id + ' rendered once')

// 切换 scope 到 workspace：profileView 带 workspaceId
hookState.clear(); capturedEffects = []; fetchCalls.length = 0
const wsProfilesSt = JSON.parse(JSON.stringify(profilesSt))
wsProfilesSt.profiles = { workspaces: profiles.workspaces, sessions: {}, user: profiles.user }
wsProfilesSt.entities = wsProfilesSt.profiles
const el3 = React.createElement(T.ProfilesTab, { st: wsProfilesSt, run, busy: false })
topRender(el3)
// 切换档案层级为「工作区」
const scopeSel = findAll(el3, (n) => n && n.type === 'select' && (n.children || []).some((o) => o && o.props && o.props.value === 'workspace'))[0]
assert(!!scopeSel && typeof scopeSel.props.onChange === 'function', 'scope selector rendered')
scopeSel.props.onChange({ target: { value: 'workspace' } })
topRender(el3); flushEffects(); await tick(); await tick()
topRender(el3); flushEffects(); await tick(); await tick(); await tick()
const wsFetch = fetchCalls.find((c) => c.body && c.body.action === 'profileView' && c.body.workspaceId === 'w1' && !c.body.sessionId)
assert(!!wsFetch, 'workspace scope profileView sends workspaceId without sessionId')

console.log('test-v13-client all passed, assertions: ' + passed)
