// v0.6 client UI tests: role proposals, specialties, project access mode, page wiring.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = path.dirname(fileURLToPath(import.meta.url))
let passed = 0
function assert(cond, label) { if (!cond) { console.error('FAIL ' + label); throw new Error('assert failed: ' + label) } passed++ }
function eq(a, b, label) { assert(a === b, label + ' expected=' + String(b) + ' got=' + String(a)) }
let hookPath = ''; let hookIdx = 0; const hookState = new Map()
function makeReact() {
  return {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity).filter((c) => c !== undefined && c !== null && c !== false && c !== true) } },
    useState(init) { const key = hookPath + '#' + (hookIdx++); if (!hookState.has(key)) hookState.set(key, typeof init === 'function' ? init() : init); const set = (v) => { hookState.set(key, typeof v === 'function' ? v(hookState.get(key)) : v) }; return [hookState.get(key), set] },
    useEffect(fn) {},
    useMemo(fn) { return fn() }
  }
}
let nodePath = 0
function render(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(render).join('')
  if (typeof node.type === 'function') { const prevPath = hookPath; const prevIdx = hookIdx; hookPath = 'p' + (nodePath++) + '/'; hookIdx = 0; let out; try { out = node.type(node.props) } finally { hookPath = prevPath; hookIdx = prevIdx }
    return render(out) }
  return node.children.map(render).join('')
}
function walk(node, visit) { if (node === null || node === undefined || node === false) return; if (typeof node === 'string' || typeof node === 'number') return; if (Array.isArray(node)) { node.forEach((n) => walk(n, visit)); return } if (typeof node.type === 'function') { const prevPath = hookPath; const prevIdx = hookIdx; hookPath = 'w' + (nodePath++) + '/'; hookIdx = 0; let out; try { out = node.type(node.props) } finally { hookPath = prevPath; hookIdx = prevIdx } walk(out, visit); return } visit(node); if (node.children) node.children.forEach((c) => walk(c, visit)) }
function findButton(node, label) { let found = null; walk(node, (n) => { if (!found && n.props && typeof n.props.onClick === 'function' && render(n.children).includes(label)) found = n }); return found }
const src = fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8')
const React = makeReact()
let factory = null
globalThis.window = { __ModuleLoader__: { load(def) { factory = def.factory } }, prompt: () => '' }
globalThis.__ORCH_CLIENT_TEST__ = true
let posts = []
globalThis.fetch = async (url, opts) => { if (opts && opts.body) posts.push(JSON.parse(opts.body)); return { ok: true, status: 200, json: async () => ({ ok: true, data: { project: { id: 'p1', title: 'Alpha', accessMode: 'full', members: [], memory: [] }, specialty: { id: 'sp1' } } }) } }
new Function('window', src)(globalThis.window)
const exported = factory((name) => { if (name === 'react') return React; throw new Error('unexpected require ' + name) })
const T = globalThis.__ORCH_CLIENT_TEST__
assert(T && T.RoleProposalPanel && T.SpecialtiesPanel && T.ProjectsPanel && T.ACCESS, 'v06 panels exported')
assert(T.ACCESS.full[0].includes('danger-full-access') && T.ACCESS.workspace[0].includes('workspace-write'), 'access mode labels')
const run = (fn) => fn()
// --- 1. RoleProposalPanel: pending card, approve, reject -------------------------
const stBase = { roles: { developer: { id: 'developer', label: '研发' } }, roleProposals: [
  { id: 'pr1', roleRef: 'developer', label: 'DSH插件研发', name: '插件主岗', instructions: '只在 dsh-screenshot 目录工作', reason: '需要专人维护', status: 'pending', createdByName: '总控', createdAt: 1700000000000 },
  { id: 'pr2', roleRef: 'developer', label: '旧提议', name: '', instructions: 'x', status: 'rejected', decidedAt: 1700000000001, decisionReason: '不需要' }
] }
const pp = React.createElement(T.RoleProposalPanel, { st: stBase, run, busy: false })
const html = render(pp)
assert(html.includes('待确认的专长提案'), 'proposal panel title')
assert(html.includes('〔DSH插件研发〕') && html.includes('插件主岗'), 'proposal label and name shown')
assert(html.includes('角色：研发') && html.includes('只在 dsh-screenshot 目录工作'), 'proposal role and instructions')
assert(html.includes('仅用户可批准或拒绝'), 'user-only note')
posts = []
findButton(pp, '批准并创建').props.onClick()
assert(posts.some((p) => p.action === 'approveProposal' && p.proposalId === 'pr1'), 'approve posts approveProposal')
globalThis.window.prompt = () => '不符合当前需要'
posts = []
findButton(pp, '拒绝').props.onClick()
await new Promise((r) => setTimeout(r, 0))
assert(posts.some((p) => p.action === 'rejectProposal' && p.proposalId === 'pr1' && p.reason === '不符合当前需要'), 'reject posts reason')
const empty = render(React.createElement(T.RoleProposalPanel, { st: { roles: {}, roleProposals: [] }, run, busy: false }))
eq(empty, '', 'empty proposals render nothing')
// --- 2. SpecialtiesPanel: chips, disabled reasons, actions -----------------------
const stSp = { specialties: {
  'role-developer': { id: 'role-developer', roleRef: 'developer', label: '研发', name: '默认', instructions: '默认职责', status: 'active', version: 1, isDefault: true, usage: { tasks: 3, sessions: 2, activeTasks: 1 }, memoryCount: 1, updatedAt: 1700000000000 },
  'sp-ui': { id: 'sp-ui', roleRef: 'developer', label: '界面开发', name: '前端', instructions: '做界面', status: 'active', version: 2, isDefault: false, usage: { tasks: 2, sessions: 1, activeTasks: 0 }, memoryCount: 0, updatedAt: 1700000000000 },
  'sp-seat': { id: 'sp-seat', roleRef: 'developer', label: '席位专长', name: '', instructions: '只在席位', status: 'active', version: 1, isDefault: false, usage: { tasks: 0, sessions: 2, activeTasks: 0 }, memoryCount: 0, updatedAt: 1700000000000 },
  'sp-off': { id: 'sp-off', roleRef: 'developer', label: '归档专长', name: '', instructions: '已停用', status: 'inactive', version: 3, isDefault: false, usage: { tasks: 0, sessions: 0, activeTasks: 0 }, memoryCount: 0, updatedAt: 1700000000000 } } }
const spEl = React.createElement(T.SpecialtiesPanel, { st: Object.assign({}, stSp, { roles: stBase.roles }), run, busy: false, roleId: 'developer' })
const spHtml = render(spEl)
assert(spHtml.includes('角色专长（4）') && spHtml.includes('〔界面开发〕') && spHtml.includes('v2'), 'specialties listed with version')
assert(spHtml.includes('默认专长不能停用') && spHtml.includes('默认专长不可删除'), 'default specialty disable/delete reasons')
assert(spHtml.includes('仍被 2 个任务引用') && spHtml.includes('仍被 2 个会话席位引用'), 'in-use delete reasons')
assert(spHtml.includes('已停用'), 'inactive status shown')
let disBtn = null; walk(spEl, (n) => { if (!disBtn && n.props && typeof n.props.onClick === 'function' && n.props.title === '默认专长不能停用：它保证旧调用与新派发始终有可用入口。' ) disBtn = n })
assert(disBtn && disBtn.props.disabled === true, 'default specialty disable button is disabled')
let delBtn = null; walk(spEl, (n) => { if (!delBtn && n.props && typeof n.props.onClick === 'function' && n.props.title && n.props.title.includes('仍被 2 个任务引用')) delBtn = n })
assert(delBtn && delBtn.props.disabled === true, 'in-use delete button is disabled')
posts = []
findButton(spEl, '启用').props.onClick()
await new Promise((r) => setTimeout(r, 0))
assert(posts.some((p) => p.action === 'enableSpecialty' && p.specialtyId === 'sp-off'), 'enable posts enableSpecialty')
posts = []
;(() => { let bs = []; walk(spEl, (n) => { if (n.props && typeof n.props.onClick === 'function' && render(n.children).includes('停用') && !n.props.disabled) bs.push(n) }); bs[0].props.onClick() })()
await new Promise((r) => setTimeout(r, 0))
assert(posts.some((p) => p.action === 'disableSpecialty' && p.specialtyId === 'sp-ui'), 'disable posts disableSpecialty for non-default')
// --- 3. ProjectsPanel: access chips & project detail fetch ----------------------
const stPj = { projects: { p1: { id: 'p1', title: 'Alpha', brief: '目标 A', status: 'active', accessMode: 'full', members: ['s1'] }, p2: { id: 'p2', title: 'Beta', brief: '目标 B', status: 'paused', accessMode: 'workspace', members: [] } } }
const pjEl = React.createElement(T.ProjectsPanel, { st: stPj, run, busy: false })
const pjHtml = render(pjEl)
assert(pjHtml.includes('项目（2）') && pjHtml.includes('完全访问 · danger-full-access') && pjHtml.includes('仅工作区内 · workspace-write'), 'project access chips')
assert(pjHtml.includes('成员 1') && pjHtml.includes('不是 OS 沙箱'), 'member count and notice')
posts = []
let fetchUrls = []
globalThis.fetch = async (url, opts) => { fetchUrls.push(String(url)); return { ok: true, status: 200, json: async () => ({ ok: true, data: { project: { id: 'p1', title: 'Alpha', brief: 'x', acceptance: 'y', accessMode: 'full', members: [], memory: [] } } }) } }
const editBtns = []; walk(pjEl, (n) => { if (n.props && typeof n.props.onClick === 'function' && render(n.children).includes('修改项目')) editBtns.push(n) })
assert(editBtns.length === 2, 'two modify buttons')
editBtns[0].props.onClick()
await new Promise((r) => setTimeout(r, 0))
assert(fetchUrls.some((u) => u.includes('project?id=p1')), 'modify opens project detail')
// --- 4. Page wiring: roles tab label, proposal panel, projects panel -----------
assert(src.includes("['roles', '角色与专长']") && !src.includes("['roles', '角色模板']"), 'roles tab renamed')
assert(src.includes('h(RoleProposalPanel') && src.includes('h(ProjectsPanel') && src.includes('h(SpecialtiesPanel'), 'v06 panels wired into page')
console.log('test-v06-client: ' + passed + ' assertions passed')