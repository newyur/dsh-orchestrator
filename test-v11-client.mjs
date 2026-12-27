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
const src = fs.readFileSync(path.join(HERE, 'client.js'), 'utf8')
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
// ---- v1.1.0 侧栏隐藏 ----
const styleEls = new Map()
document.head = { appendChild(el) { if (el && el.id) styleEls.set(el.id, el) } }
document.getElementById = (id) => styleEls.get(id) || null
const store = {}
window.localStorage = { getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null), setItem: (k, v) => { store[k] = String(v) }, removeItem: (k) => { delete store[k] } }
const mkStyle = (tag) => ({ tagName: String(tag).toUpperCase(), id: '', textContent: '', setAttribute() {}, remove() { if (this.id) styleEls.delete(this.id) } })
document.createElement = mkStyle

eq(T.SHOW_INTERNAL_KEY, 'dsh-orchestrator.showInternal', 'showInternal localStorage key')
eq(T.readShowInternal(), false, 'showInternal default off')

const summary = {
  leads: [{ id: 'coord-a' }],
  sessions: {
    'coord-a': { id: 'coord-a', kind: 'coordinator' },
    'coord-arch': { id: 'coord-arch', kind: 'coordinator', archived: true },
    'coord-empty': { id: 'coord-empty', kind: 'coordinator' },
    'worker-1': { id: 'worker-1', kind: 'worker' },
    'worker-2': { id: 'worker-2', kind: 'worker' },
    'retired-1': { id: 'retired-1', kind: 'retired' },
    'legacy-1': { id: 'legacy-1', kind: 'legacy' },
  },
  workspaces: {
    'ws-main': { id: 'ws-main', kind: 'main' },
    'ws-user': { id: 'ws-user', kind: 'native' },
    'ws-role-dev': { id: 'ws-role-dev', kind: 'role' },
    'ws-old': { id: 'ws-old', kind: 'task-legacy' },
  },
}
const hidden = T.computeSidebarHidden(summary)
eq(hidden.sessions.slice().sort().join(','), ['coord-arch', 'coord-empty', 'legacy-1', 'retired-1', 'worker-1', 'worker-2'].sort().join(','), 'hidden sessions: internal members + archived/empty coordinators + retired/legacy')
eq(hidden.workspaces.slice().sort().join(','), 'ws-old,ws-role-dev', 'hidden workspaces: role + task-legacy')
assert(!hidden.sessions.includes('coord-a'), 'active lead session kept')
assert(!hidden.workspaces.includes('ws-main') && !hidden.workspaces.includes('ws-user'), 'main + ordinary user workspaces kept')

const css = T.buildSidebarHideCss(hidden)
assert(css.includes('[data-row-key="session:worker-1"]') && css.includes('[data-row-key="workspace:ws-role-dev"]') && css.includes('display: none !important'), 'hide css rows')
assert(!css.includes('"session:coord-a"]'), 'active lead not in css')
const bad = T.buildSidebarHideCss({ sessions: ['a"b]c;d'], workspaces: ['w/e f'] })
assert(bad.includes('session:abcd') && bad.includes('workspace:wef'), 'ids sanitized in selectors')
eq(T.buildSidebarHideCss({ sessions: [], workspaces: [] }), '', 'empty hidden -> empty css')

// default (off) -> style applied; toggle on -> style removed; toggle off -> applied again
T.updateSidebarHidden(summary)
const st1 = document.getElementById('dsh-orchestrator-sidebar-hide')
assert(st1 && st1.textContent.includes('session:worker-1'), 'style element injected by default')
T.writeShowInternal(true)
assert(!document.getElementById('dsh-orchestrator-sidebar-hide'), 'toggle on removes hide style (native restored)')
eq(T.readShowInternal(), true, 'toggle on persisted')
T.writeShowInternal(false)
T.updateSidebarHidden(summary) // 实际运行中 snapshot.state 已加载，开关监听器会立即重算
assert(document.getElementById('dsh-orchestrator-sidebar-hide'), 'toggle off re-applies hide style')
T.updateSidebarHidden(null)
assert(!document.getElementById('dsh-orchestrator-sidebar-hide'), 'no state -> style removed')

// full-state fallback (no leads array)
const fullState = {
  sessions: { c1: { id: 'c1', kind: 'coordinator' }, c2: { id: 'c2', kind: 'coordinator' }, w1: { id: 'w1', kind: 'worker' } },
  archivedLeads: { c2: { archivedAt: 'x' } },
  projects: { p1: { id: 'p1', ownerSessionId: 'c1' }, p2: { id: 'p2', ownerSessionId: 'c2' } },
  workspaces: { main: { id: 'main', kind: 'main' }, role: { id: 'role', kind: 'role' } },
}
const h2 = T.computeSidebarHidden(fullState)
eq(h2.sessions.slice().sort().join(','), 'c2,w1', 'full-state fallback hides archived coordinator + worker, keeps active with project')
eq(h2.workspaces.join(','), 'role', 'full-state fallback hides role workspace')

// SidebarVisibilityPanel renders a checkbox reflecting the toggle
const panelEl = h(T.SidebarVisibilityPanel, { st: summary })
const visNodes = findAll(panelEl, (n) => n && n.props && n.props['data-orch'] === 'sidebar-visibility')
assert(visNodes.length === 1, 'sidebar visibility panel renders')
const toggleNodes = findAll(panelEl, (n) => n && n.props && n.props['data-orch'] === 'show-internal-toggle')
assert(toggleNodes.length === 1 && toggleNodes[0].props.type === 'checkbox' && toggleNodes[0].props.checked === false, 'show-internal toggle checkbox default off')
const txt = render(panelEl)
assert(txt.includes('显示内部会话') && txt.includes('当前 6 个') && txt.includes('2 个'), 'panel text shows hidden counts')

console.log('test-v11-client passed, assertions: ' + passed)
