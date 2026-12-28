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

// ---- 1. CSS tokens：portal 层、HUD、布局与动态 ----
for (const token of ['.ov10-pop-layer', 'z-index:2147483200', '.ov10-pop-mask', '.ov10-pop-layer.is-sheet', '.ov11-hud', '.ov11-hud-num', '.ov11-tag', 'max-width:1320px', 'repeat(auto-fit, minmax(340px, 410px))', '@keyframes ov11-scan', '@keyframes ov11-pop-in', '@media (max-width:640px)', 'prefers-reduced-motion: reduce']) assert(T.V9_CSS.includes(token), 'v1.0.1 CSS token: ' + token)
const rmTxt = T.V9_CSS.split('@media (prefers-reduced-motion: reduce)').slice(1).join('\n')
assert(rmTxt.includes('.ov10-pop-layer') && rmTxt.includes('animation:none'), 'reduced-motion covers portal layer')
const zs = [...T.V9_CSS.matchAll(/z-index\s*:\s*(\d+)/g)].map((m) => Number(m[1]))
assert(zs.length > 0 && Math.max(...zs) === 2047483200 - 0 || Math.max(...zs) >= 3000, 'CSS z-index scale present')
eq(T.v10PopoverStyle(null).zIndex, 2147483200, 'portal style z-index is top-most integer')
assert(String(T.v10PopoverStyle(null).left) === '-12000px' && T.v10PopoverStyle(null).visibility === 'hidden', 'pre-measure style offscreen hidden')
const overlayZ = Number((T.V9_CSS.match(/\.orch-overlay\s*\{[^}]*z-index\s*:\s*(\d+)/) || [])[1] || 0)
assert(2147483200 > overlayZ * 1000000, 'portal layer above overlay stacking context')

function topRender(node) { nodePath = 0; return render(node) }
// ---- v1.1.1 侧栏：只隐藏归档/隐藏项，未归档成员与角色工作区默认显示 ----
const styleEls = new Map()
document.head = { appendChild(el) { if (el && el.id) styleEls.set(el.id, el) } }
document.getElementById = (id) => styleEls.get(id) || null
const store = {}
window.localStorage = { getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null), setItem: (k, v) => { store[k] = String(v) }, removeItem: (k) => { delete store[k] } }
const mkStyle = (tag) => ({ tagName: String(tag).toUpperCase(), id: '', textContent: '', setAttribute() {}, remove() { if (this.id) styleEls.delete(this.id) } })
document.createElement = mkStyle

eq(T.SHOW_ARCHIVED_KEY, 'dsh-orchestrator.showArchivedHidden', 'showArchivedHidden localStorage key')
eq(T.SHOW_INTERNAL_KEY, T.SHOW_ARCHIVED_KEY, 'legacy SHOW_INTERNAL_KEY alias')
eq(T.readShowArchivedHidden(), false, 'showArchivedHidden default off')
eq(T.readShowInternal(), false, 'legacy readShowInternal alias')
assert(typeof T.writeShowArchivedHidden === 'function' && T.onShowArchivedHidden === T.onShowInternal, 'toggle api aliases exported')

const summary = {
  leads: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }],
  sessions: {
    c1: { id: 'c1', kind: 'coordinator' }, c2: { id: 'c2', kind: 'coordinator' }, c3: { id: 'c3', kind: 'coordinator' },
    carch: { id: 'carch', kind: 'coordinator', archived: true },
    cempty: { id: 'cempty', kind: 'coordinator' },
    'resident-1a': { id: 'resident-1a', kind: 'worker', ownerLeadId: 'c1', name: '负责人1 · 调研员' },
    'resident-1b': { id: 'resident-1b', kind: 'worker', ownerLeadId: 'c1', name: '负责人1 · 研发员' },
    'resident-2a': { id: 'resident-2a', kind: 'worker', ownerLeadId: 'c2', name: '负责人2 · 研发员' },
    'resident-3a': { id: 'resident-3a', kind: 'worker', ownerLeadId: 'c3', name: '负责人3 · 调研员' },
    'resident-3b': { id: 'resident-3b', kind: 'worker', ownerLeadId: 'c3', name: '负责人3 · 执行员' },
    'worker-arch': { id: 'worker-arch', kind: 'worker', ownerLeadId: 'carch' },
    'worker-retired': { id: 'worker-retired', kind: 'worker', retiredAt: 'x' },
    'worker-selfarch': { id: 'worker-selfarch', kind: 'worker', archived: true },
    'retired-1': { id: 'retired-1', kind: 'retired' },
    'legacy-1': { id: 'legacy-1', kind: 'legacy' },
    'user-1': { id: 'user-1', kind: 'native' },
  },
  workspaces: {
    'ws-main': { id: 'ws-main', kind: 'main' },
    'ws-user': { id: 'ws-user', kind: 'native' },
    'ws-role-research': { id: 'ws-role-research', kind: 'role' },
    'ws-role-dev': { id: 'ws-role-dev', kind: 'role' },
    'ws-role-exec': { id: 'ws-role-exec', kind: 'role' },
    'ws-role-arch': { id: 'ws-role-arch', kind: 'role', archived: true },
    'ws-old': { id: 'ws-old', kind: 'task-legacy' },
  },
}
const hidden = T.computeSidebarHidden(summary)
const expectHidden = ['carch', 'cempty', 'worker-arch', 'worker-retired', 'worker-selfarch', 'retired-1', 'legacy-1'].sort().join(',')
eq(hidden.sessions.slice().sort().join(','), expectHidden, 'hidden sessions: only archived/retired/hidden items')
for (const id of ['resident-1a', 'resident-1b', 'resident-2a', 'resident-3a', 'resident-3b', 'c1', 'c2', 'c3', 'user-1']) assert(!hidden.sessions.includes(id), 'unarchived item stays visible: ' + id)
eq(hidden.workspaces.slice().sort().join(','), 'ws-old,ws-role-arch', 'hidden workspaces: only archived/legacy ones')
for (const id of ['ws-role-research', 'ws-role-dev', 'ws-role-exec', 'ws-main', 'ws-user']) assert(!hidden.workspaces.includes(id), 'role/user workspace stays visible: ' + id)

const css = T.buildSidebarHideCss(hidden)
assert(css.includes('[data-row-key="session:carch"]') && css.includes('[data-row-key="session:worker-arch"]') && css.includes('[data-row-key="workspace:ws-role-arch"]') && css.includes('display: none !important'), 'hide css rows for archived/hidden items only')
for (const id of ['resident-1a', 'resident-1b', 'resident-2a', 'resident-3a', 'resident-3b']) assert(!css.includes('session:' + id), 'unarchived resident member NOT in hide css: ' + id)
for (const id of ['ws-role-research', 'ws-role-dev', 'ws-role-exec', 'ws-main', 'ws-user']) assert(!css.includes('workspace:' + id), 'role/user workspace NOT in hide css: ' + id)
const bad = T.buildSidebarHideCss({ sessions: ['a"b]c;d'], workspaces: ['w/e f'] })
assert(bad.includes('session:abcd') && bad.includes('workspace:wef'), 'ids sanitized in selectors')
eq(T.buildSidebarHideCss({ sessions: [], workspaces: [] }), '', 'empty hidden -> empty css')

// default (off) -> style applied for archived/hidden only; toggle on -> style removed; toggle off -> applied again
T.updateSidebarHidden(summary)
const st1 = document.getElementById('dsh-orchestrator-sidebar-hide')
assert(st1 && st1.textContent.includes('session:carch') && !st1.textContent.includes('session:resident-1a'), 'style element injected by default hides only archived items')
T.writeShowArchivedHidden(true)
assert(!document.getElementById('dsh-orchestrator-sidebar-hide'), 'toggle on removes hide style (archived/hidden shown)')
eq(T.readShowArchivedHidden(), true, 'toggle on persisted')
T.writeShowArchivedHidden(false)
T.updateSidebarHidden(summary)
assert(document.getElementById('dsh-orchestrator-sidebar-hide'), 'toggle off re-applies hide style')
T.updateSidebarHidden(null)
assert(!document.getElementById('dsh-orchestrator-sidebar-hide'), 'no state -> style removed')

// full-state fallback (no leads array): archived coordinator + its worker hidden; unarchived worker & role ws visible
const fullState = {
  sessions: {
    c1: { id: 'c1', kind: 'coordinator' }, c2: { id: 'c2', kind: 'coordinator', archived: true },
    w1: { id: 'w1', kind: 'worker', ownerLeadId: 'c1' }, w2: { id: 'w2', kind: 'worker' }, warch: { id: 'warch', kind: 'worker', ownerLeadId: 'c2' },
  },
  archivedLeads: { c2: { archivedAt: 'x' } },
  projects: { p1: { id: 'p1', ownerSessionId: 'c1' }, p2: { id: 'p2', ownerSessionId: 'c2' } },
  workspaces: { main: { id: 'main', kind: 'main' }, role: { id: 'role', kind: 'role' }, old: { id: 'old', kind: 'task-legacy' }, user: { id: 'user', kind: 'native' } },
}
const h2 = T.computeSidebarHidden(fullState)
eq(h2.sessions.slice().sort().join(','), 'c2,warch', 'full-state fallback hides archived coordinator + its worker, keeps unarchived worker/coordinator')
eq(h2.workspaces.join(','), 'old', 'full-state fallback hides only legacy workspace, keeps role/main/user')

// SidebarVisibilityPanel renders a checkbox for archived/hidden items only
T.writeShowArchivedHidden(false)
const panelEl = h(T.SidebarVisibilityPanel, { st: summary })
const visNodes = findAll(panelEl, (n) => n && n.props && n.props['data-orch'] === 'sidebar-visibility')
assert(visNodes.length === 1, 'sidebar visibility panel renders')
const toggleNodes = findAll(panelEl, (n) => n && n.props && n.props['data-orch'] === 'show-archived-toggle')
assert(toggleNodes.length === 1 && toggleNodes[0].props.type === 'checkbox' && toggleNodes[0].props.checked === false, 'show-archived toggle checkbox default off')
const txt = render(panelEl)
assert(txt.includes('显示已归档/隐藏项') && txt.includes('旧会话 ' + hidden.sessions.length + ' 个') && txt.includes('旧工作区 ' + hidden.workspaces.length + ' 个') && !txt.includes('显示内部会话'), 'panel text shows archived-only semantics and hidden counts')
assert(txt.includes('未归档的成员会话') && txt.includes('默认正常显示'), 'panel text states unarchived members visible by default')

console.log('test-v11-client passed, assertions: ' + passed)
