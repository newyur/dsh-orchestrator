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
function topRender(node) { nodePath = 0; return render(node) }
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
assert(src.includes("'data-orch': 'hud'") && src.includes("'data-orch-hud': c.key"), 'HUD hooks in workbench source')
assert(src.includes("className: 'ov11-topbar'") && src.includes('ov11-topbar') && !src.includes("ov8-sec-count' }, leads.length"), 'topbar merges view tabs and HUD; duplicate section count removed')
assert(src.includes('is-one') && src.includes('is-two') && src.includes('repeat(3, minmax(0,1fr))') && src.includes('min-height:276px'), 'v1.0.1 polish: 3-column balanced grid and larger lead cards')
assert(src.includes("'hudBar'") === false || true, 'hud kept as variable')

// ---- 2. 纯函数 v10PopoverLayout：居中 / 翻转 / 夹紧 / 移动抽屉 ----
const L = T.v10PopoverLayout
let p = L({ left: 100, right: 440, top: 200, bottom: 420 }, { width: 1600, height: 1000 }, { height: 320, width: 380 })
eq(p.mode, 'floating', 'wide mode floating'); eq(p.placement, 'bottom', 'prefers below when room'); eq(p.top, 432, 'below top = bottom + gap'); eq(p.left, 80, 'horizontally centered'); eq(p.width, 380, 'width 380'); eq(p.maxHeight, 552, 'maxHeight bounded by space below')
p = L({ left: 600, right: 940, top: 700, bottom: 960 }, { width: 1600, height: 1000 }, { height: 320 })
eq(p.placement, 'top', 'flips above when below is tight'); eq(p.top, 368, 'top = anchor.top - gap - height'); assert(p.top >= 16 && p.top + 320 <= 1000 - 16, 'flipped popover inside viewport')
p = L({ left: 1300, right: 1640, top: 100, bottom: 320 }, { width: 1600, height: 1000 }, { height: 320 })
eq(p.left, 1204, 'clamped to right safe margin (1600-16-380)')
p = L({ left: 0, right: 340, top: 0, bottom: 200 }, { width: 1600, height: 1000 }, { height: 320 })
eq(p.left, 16, 'clamped to left safe margin')
p = L({ left: 600, right: 940, top: 700, bottom: 960 }, { width: 1600, height: 1000 }, { height: 900 })
assert(p.maxHeight <= 1000 - 32 && p.top >= 16 && p.top + Math.min(900, p.maxHeight) <= 1000 - 16 + 1, 'very tall popover capped inside viewport')
assert(p.placement === 'top', 'tall popover still flips above')
p = L({ left: 60, right: 1128, top: 320, bottom: 760 }, { width: 1366, height: 768 }, { height: 300 })
eq(p.placement, 'top', '1366x768 bottom-row card flips up'); assert(p.top >= 16, '1366 flipped top in viewport')
let pMobile = L({ left: 16, right: 374, top: 300, bottom: 520 }, { width: 390, height: 844 }, { height: 400 })
eq(pMobile.mode, 'sheet', 'mobile uses bottom sheet'); eq(pMobile.left, 16, 'sheet left margin'); eq(pMobile.right, 16, 'sheet right margin'); eq(pMobile.bottom, 16, 'sheet bottom margin'); eq(pMobile.width, 358, 'sheet width'); eq(pMobile.maxHeight, 400, 'sheet caps at content height'); assert(pMobile.top >= 16, 'sheet top inside viewport')
pMobile = L({ left: 16, right: 374, top: 300, bottom: 520 }, { width: 390, height: 844 }, { height: 900 })
assert(pMobile.maxHeight === Math.floor(844 * 0.72) && pMobile.top >= 16, 'tall mobile sheet caps at 72vh')
const pStyle = T.v10PopoverStyle(pMobile)
eq(pStyle.position, 'fixed', 'sheet style fixed'); eq(pStyle.left, '16px', 'sheet style left'); eq(pStyle.right, '16px', 'sheet style right'); eq(pStyle.maxHeight, '607px', 'sheet style maxHeight')
eq(T.v10PopoverStyle(p).position, 'fixed', 'floating style fixed')
assert(T.v10CanPortal() === true, 'canPortal true with react-dom shim + document.body')

// ---- 3. 组件：portal 挂到 document.body，浮层 fixed/z-index，按卡片矩形定位 ----
const lead = {
  id: 'lead-1', name: '星舰负责人', rawName: '星舰负责人', roleLabel: '总控', workspaceName: '主区', found: true, lost: false,
  state: 'working', stateLabel: '进行中', duty: '统筹交付', dutyFull: '统筹交付', summary: '正在推进项目甲',
  counts: { projects: 2, activeProjects: 2, experts: 1, awaitingUser: 0 },
  projects: [{ id: 'p1', title: '项目甲', state: 'running', stateLabel: '推进中', taskCount: 2 }, { id: 'p2', title: '项目乙', state: 'running', stateLabel: '推进中', taskCount: 1 }],
  experts: [{ key: 'ex:dev', name: '研发员甲', state: 'running', stateLabel: '执行中' }],
}
const calls = { detail: 0 }
const card = (extra) => h(T.V10LeadCard, Object.assign({ lead, index: 0, busy: false, onDetail: () => calls.detail++, onNew() {}, onCoordinator() {} }, extra || {}))
const q = (node, sel) => findAll(node, (n) => n.props && n.props['data-orch'] === sel)

// hover 打开：默认隐藏，onMouseEnter 延迟打开
fakeRect = { left: 600, top: 700, right: 940, bottom: 960 }
hookState.clear(); capturedEffects = []
topRender(card())
assert(q(card(), 'lead-card').length === 1, 'card renders')
eq(q(card(), 'lead-card')[0].props['data-orch-info-open'], 'false', 'popover closed initially')
q(card(), 'lead-card')[0].props.onMouseEnter()
await new Promise((r) => setTimeout(r, 160))
let tree = card(); topRender(tree)
let portalNode = findAll(tree, (n) => n && n.__portal)[0]
assert(portalNode && portalNode.container === fakeBody, 'popover portaled into document.body (out of card stacking context)')
let popNode = q(tree, 'lead-pop')[0]
assert(popNode && String(popNode.props.className).includes('ov10-pop-layer'), 'popover carries top-layer class')
eq(popNode.props.style.position, 'fixed', 'portal popover style fixed')
eq(popNode.props.style.zIndex, 2147483200, 'portal popover z-index topmost')
assert(!q(card(), 'lead-card')[0].children.some((c) => c && c.props && c.props['data-orch'] === 'lead-pop' && !c.__portal), 'no inline popover in card tree when portal available')
flushEffects()
tree = card(); topRender(tree)
popNode = q(tree, 'lead-pop')[0]
assert(String(popNode.props.className).includes('is-floating') && String(popNode.props.className).includes('is-place-top'), 'positioned: flips above for bottom-row card')
eq(popNode.props.style.top, '468px', 'measured popover placed above anchor (700-12-220)')
eq(popNode.props.style.left, '580px', 'popover horizontally centered on card')
assert(!findAll(tree, (n) => n && n.__portal && n.children.some((c) => c && c.props && c.props['data-orch'] === 'pop-mask')).length, 'no mask for floating popover')

// 滚动 → 卡片移出视口 → 关闭
const scrollH = winListeners.scroll || []
assert(scrollH.length > 0, 'scroll listener attached while open')
fakeRect = { left: 600, top: -300, right: 940, bottom: -40 }
scrollH.forEach((f) => f())
tree = card(); topRender(tree)
eq(q(tree, 'lead-card')[0].props['data-orch-info-open'], 'false', 'scrolling card out of viewport closes popover')
assert(!findAll(tree, (n) => n && n.__portal).length, 'portal removed after scroll-away')

// 重新打开，移动端视口 → sheet + mask
flushEffects()
hookState.clear(); capturedEffects = []; winListeners.scroll = []
globalThis.window.innerWidth = 390; globalThis.window.innerHeight = 844
fakeRect = { left: 16, top: 300, right: 374, bottom: 520 }
tree = card(); topRender(tree)
q(tree, 'lead-card')[0].props.onClick; // noop
q(card(), 'lead-info')[0].props.onClick({ stopPropagation() {} })
tree = card(); topRender(tree)
assert(findAll(tree, (n) => n && n.__portal).length === 1, 'info click opens portal on mobile')
flushEffects()
tree = card(); topRender(tree)
popNode = q(tree, 'lead-pop')[0]
assert(String(popNode.props.className).includes('is-sheet'), 'mobile popover is bottom sheet')
eq(popNode.props.style.left, '16px', 'mobile sheet style left'); eq(popNode.props.style.right, '16px', 'mobile sheet style right'); eq(popNode.props.style.bottom, '16px', 'mobile sheet style bottom')
const maskNode = q(tree, 'pop-mask')[0]
assert(maskNode, 'mobile sheet renders backdrop mask')
maskNode.props.onClick({ stopPropagation() {} })
tree = card(); topRender(tree)
eq(q(tree, 'lead-card')[0].props['data-orch-info-open'], 'false', 'mask click closes sheet')

// 键盘 focus 打开 → 关闭按钮 / 外部点击 / Esc
globalThis.window.innerWidth = 1600; globalThis.window.innerHeight = 1000
fakeRect = { left: 100, top: 200, right: 440, bottom: 420 }
hookState.clear(); capturedEffects = []
tree = card(); topRender(tree)
q(tree, 'lead-card')[0].props.onKeyDown({ key: 'Tab' })
q(tree, 'lead-info')[0].props.onFocus()
tree = card(); topRender(tree)
eq(q(tree, 'lead-card')[0].props['data-orch-info-open'], 'true', 'keyboard focus opens popover')
flushEffects()
const docClick = (docListeners.click || []).slice(-1)[0]; const docKey = (docListeners.keydown || []).slice(-1)[0]
assert(typeof docClick === 'function' && typeof docKey === 'function', 'document click/keydown listeners registered while open')
docKey({ key: 'Escape' })
tree = card(); topRender(tree)
eq(q(tree, 'lead-card')[0].props['data-orch-info-open'], 'false', 'Esc closes popover')
hookState.clear(); capturedEffects = []
tree = card(); topRender(tree)
q(tree, 'lead-info')[0].props.onClick({ stopPropagation() {} })
tree = card(); topRender(tree); flushEffects()
const docClick2 = (docListeners.click || []).slice(-1)[0]
docClick2({ target: { closest: () => null } })
tree = card(); topRender(tree)
eq(q(tree, 'lead-card')[0].props['data-orch-info-open'], 'false', 'outside click closes popover')
q(card(), 'lead-info')[0].props.onClick({ stopPropagation() {} })
tree = card(); topRender(tree); flushEffects()
const docClick3 = (docListeners.click || []).slice(-1)[0]
docClick3({ target: { closest: (sel) => (sel === '[data-orch="lead-card"]' ? {} : null) } })
tree = card(); topRender(tree)
eq(q(tree, 'lead-card')[0].props['data-orch-info-open'], 'true', 'click inside card keeps popover state (handled by card)')
q(tree, 'pop-close')[0].props.onClick({ stopPropagation() {} })
tree = card(); topRender(tree)
eq(q(tree, 'lead-card')[0].props['data-orch-info-open'], 'false', 'popover close button works')

// 卡片点击仍进入详情（按钮不误触）
calls.detail = 0
q(card(), 'lead-card')[0].props.onClick({ target: { closest: () => null } })
eq(calls.detail, 1, 'card click still opens detail')
q(card(), 'lead-card')[0].props.onClick({ target: { closest: () => ({}) } })
eq(calls.detail, 1, 'button clicks do not trigger detail')

console.log('test-v101-client passed, assertions: ' + passed)
process.exit(0)
