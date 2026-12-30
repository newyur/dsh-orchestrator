// v1.0.1 client tests: 顶层 portal 浮窗（默认可见位置按卡片矩形计算/翻转/夹紧/抽屉/关闭/滚动隐藏）、HUD 概览条、去重标题、CSS。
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
let fakeRect = null
function setRefs(node) {
  const p = node.props || {}
  if (p.ref && typeof p.ref === 'object' && !p.ref.__fake) { p.ref.current = { __fake: true, getBoundingClientRect: () => fakeRect || { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 } } }
}
function render(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(render).join('')
  if (node && node.__portal) return node.children.map(render).join('')
  if (typeof node.type === 'function') { const prevPath = hookPath; const prevIdx = hookIdx; hookPath = 'p' + (nodePath++) + ':' + (node.type.name || 'fn') + '/'; hookIdx = 0; let out; try { out = node.type(node.props) } finally { hookPath = prevPath; hookIdx = prevIdx } return render(out) }
  if (typeof node.type === 'symbol') return node.children.map(render).join('')
  setRefs(node)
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

// ---- DOM / window mocks with listener capture ----
const winListeners = {}; const docListeners = {}
const fakeBody = { id: 'body' }
globalThis.window = {
  __ModuleLoader__: { load(def) { factory = def.factory } }, prompt: () => '', addEventListener: (t, f) => { (winListeners[t] = winListeners[t] || []).push(f) }, removeEventListener: (t, f) => { winListeners[t] = (winListeners[t] || []).filter((x) => x !== f) },
  location: { href: 'http://127.0.0.1/' }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, innerWidth: 1600, innerHeight: 1000,
}
globalThis.__ORCH_CLIENT_TEST__ = true
globalThis.document = { body: fakeBody, documentElement: { clientWidth: 1600, clientHeight: 1000 }, activeElement: null, createElement: () => ({}), querySelector: () => null, addEventListener: (t, f) => { (docListeners[t] = docListeners[t] || []).push(f) }, removeEventListener: (t, f) => { docListeners[t] = (docListeners[t] || []).filter((x) => x !== f) } }
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: {} }) })
let factory = null
const React = makeReact()
const src = fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8')
const ReactDOMShim = { createPortal: (children, container) => ({ __portal: true, children: Array.isArray(children) ? children : [children], container }) }
new Function('window', src)(globalThis.window)
const exported = factory((name) => { if (name === 'react') return React; if (name === 'react-dom') return ReactDOMShim; throw new Error('unexpected require ' + name) })
const T = globalThis.__ORCH_CLIENT_TEST__
const h = React.createElement
// v1.2.0 client tests: 负责人详情「关联资源 · 逻辑收编」区块渲染、可打开/仅关联、空态不渲染、CSS token、locale 键、版本号。
const cSrc = fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8')
const pkg = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8'))
assert(/^1\.(2|3)\./.test(pkg.version), 'package version >= 1.2.0')
assert(typeof pkg.description === 'string' && pkg.description.includes('AI 项目指挥台'), 'package description describes the product')
const loc = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'locale', 'zh-CN.json'), 'utf8'))
for (const k of ['linkedResources', 'linkedResourcesHint', 'linkedWorkspaces', 'linkedSessions', 'linkedOnly', 'openLinkedSession']) assert(loc.workbench && typeof loc.workbench[k] === 'string' && loc.workbench[k].length > 0, 'locale key workbench.' + k)
assert(String((loc.meta && loc.meta.description) || '').includes('AI 项目指挥台'), 'locale meta.description describes the product')
const readme = fs.readFileSync(path.join(HERE, '..', 'README.md'), 'utf8')
const changelog = fs.readFileSync(path.join(HERE, '..', 'CHANGELOG.md'), 'utf8')
assert(readme.includes('DSH Orchestrator'), 'README names the product')
assert(changelog.includes('1.2.0') && changelog.includes('关联资源'), 'CHANGELOG records the 1.2.0 linked-resources feature')
assert(cSrc.includes("'data-orch': 'lead-linked'") && src.includes("'data-orch': 'linked-workspaces'") && src.includes("'data-orch': 'linked-sessions'") && src.includes("'data-orch': 'linked-open-session'") && src.includes("'ov12-link-tag'"), 'client source exposes linked resource test hooks')
assert(cSrc.includes('关联资源 · 逻辑收编') && src.includes('仅展示归属，不改变原生位置、权限或任务归属') && src.includes('仅关联，不可直接打开') && src.includes('仅关联'), 'client linked section copy present')
assert(!cSrc.includes('显示内部会话'), 'no legacy "显示内部会话" copy in client')

for (const token of ['.ov12-linked-grid', '.ov12-linked-col', '.ov12-linked-cap', '.ov12-linked-count', '.ov12-link-item', '.ov12-link-body', '.ov12-link-name', '.ov12-link-meta', '.ov12-link-tag', '.ov12-linked-empty', '@media (max-width:700px) { .ov12-linked-grid']) assert(T.V9_CSS.includes(token), 'v1.2 CSS token: ' + token)

function topRender(node) { hookPath = ''; hookIdx = 0; nodePath = 0; return render(node) }
const mkLead = (over) => Object.assign({
  id: 'c1', name: 'dsh-能力扩展负责人1', found: true, roleLabel: '负责人', state: 'idle', stateLabel: '空闲', dutyFull: '负责整体拆解、分派与验收',
  experts: [{ key: 'c1:s1', name: '研发员', label: '研发', state: 'idle', stateLabel: '空闲', resident: true, sessionId: 'w1', specialtyRef: 'sp1', counts: { projects: 1, tasks: 2, done: 1, activeThreads: 0 }, threads: [] }],
  counts: { activeProjects: 1, projects: 2, experts: 1, awaitingUser: 0, review: 0 }, projects: ['p1'],
}, over || {})
const st = { sessions: {}, tasks: {}, roles: {}, projects: { p1: { id: 'p1', title: '项目一', status: 'open', ownerSessionId: 'c1', tasks: [], waiting: {}, team: [] } } }
const handlers = { onBack() {}, onOpen() {}, onNewProject() {}, onEdit() {}, onAppend() {}, onComplete() {}, onTerminate() {}, onRename: async () => '', onArchive: async () => {} }

// 1) 带关联资源的负责人详情：区块渲染、计数、可打开按钮与仅关联标记
const opened = []
const linkedLead = mkLead({
  linkedWorkspaces: [{ id: 'w-a', name: '〔编写〕内容编辑', path: 'E:/x/编写' }, { id: 'w-b', name: '〔审查〕审查' }],
  linkedSessions: [
    { sessionId: 's-open-1', name: '会话一', workspaceName: 'perInfo' },
    { sessionId: 's-open-2', name: '会话二', workspaceName: 'tool-use' },
    { sessionId: 's-open-3', name: '会话三', openable: false },
    { sessionId: 's-open-4', name: '会话四', openable: false },
  ],
})
const el = h(T.V9LeadDetail, Object.assign({ lead: linkedLead, st, busy: false, onCoordinator: (sid) => opened.push(sid) }, handlers))
const html = topRender(el)
const linkedNodes = findAll(el, (n) => n && n.props && n.props['data-orch'] === 'lead-linked')
eq(linkedNodes.length, 1, 'lead-linked section rendered')
const wsNodes = findAll(el, (n) => n && n.props && n.props['data-orch'] === 'linked-workspace')
eq(wsNodes.length, 2, 'two linked workspaces rendered')
const sessNodes = findAll(el, (n) => n && n.props && n.props['data-orch'] === 'linked-session')
eq(sessNodes.length, 4, 'four linked sessions rendered')
const openBtns = findAll(el, (n) => n && n.props && n.props['data-orch'] === 'linked-open-session')
eq(openBtns.length, 2, 'only openable linked sessions get an open button')
eq(openBtns.map((b) => b.props['data-session-id']).join(','), 's-open-1,s-open-2', 'open button carries session id')
const tags = findAll(el, (n) => n && typeof n.props?.className === 'string' && n.props.className.includes('ov12-link-tag'))
eq(tags.length, 2, 'two non-openable sessions marked 仅关联')
eq(tags.map((t) => render(t)).join(','), '仅关联,仅关联', 'tag text is 仅关联')
assert(html.includes('关联资源 · 逻辑收编') && html.includes('关联工作区') && html.includes('关联会话'), 'section headings rendered')
assert(html.includes('〔编写〕内容编辑') && html.includes('〔审查〕审查') && html.includes('E:/x/编写'), 'linked workspace names/paths rendered')
assert(html.includes('会话一') && html.includes('perInfo') && html.includes('仅关联，不可直接打开'), 'linked session name/meta rendered')
assert(html.includes('研发员') && html.includes('负责整体拆解、分派与验收'), 'existing detail content (members/duty) still rendered')
eq(findAll(el, (n) => n && n.props && n.props['data-orch'] === 'lead-experts').length, 1, 'members section still rendered')
openBtns[0].props.onClick()
eq(opened.join(','), 's-open-1', 'open button calls onCoordinator with session id')

// 2) 无关联资源：不渲染区块
const plainLead = mkLead({ linkedWorkspaces: [], linkedSessions: [] })
const el2 = h(T.V9LeadDetail, Object.assign({ lead: plainLead, st, busy: false, onCoordinator() {} }, handlers))
topRender(el2)
eq(findAll(el2, (n) => n && n.props && n.props['data-orch'] === 'lead-linked').length, 0, 'no linked section when both lists empty')
const el3 = h(T.V9LeadDetail, Object.assign({ lead: mkLead(), st, busy: false, onCoordinator() {} }, handlers))
topRender(el3)
eq(findAll(el3, (n) => n && n.props && n.props['data-orch'] === 'lead-linked').length, 0, 'no linked section when fields absent (legacy lead shape)')

// 3) 仅有关联会话时也渲染区块（工作区列显示空态）
const sessOnly = mkLead({ linkedSessions: [{ sessionId: 's-only', name: '仅会话' }] })
const el4 = h(T.V9LeadDetail, Object.assign({ lead: sessOnly, st, busy: false, onCoordinator() {} }, handlers))
const html4 = topRender(el4)
eq(findAll(el4, (n) => n && n.props && n.props['data-orch'] === 'lead-linked').length, 1, 'linked section rendered with sessions only')
assert(html4.includes('无关联工作区'), 'empty workspace column hint rendered')
eq(findAll(el4, (n) => n && n.props && n.props['data-orch'] === 'linked-open-session').length, 1, 'openable session-only button rendered')

console.log('test-v12-client passed, assertions: ' + passed)
