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

const src = fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8')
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
assert(T && T.V8Badge && T.V8Kpis && T.V8Team && T.V8Card && T.ProjectRoom, 'v0.8 components exported')
assert(T.v8StateMeta && T.v8Signal && T.v8DeriveSignal && T.v8WaitingPills && T.v8Kpis && T.v8MatchFilter && T.v8PauseAction && T.v8Lanes, 'v0.8 helpers exported')

// ---- 1. pure helpers ----
eq(T.v8StateMeta('awaiting_user').label, '等你决定', 'state label awaiting_user')
eq(T.v8StateMeta('error').label, '异常', 'state label error')
eq(T.v8StateMeta('paused').label, '已暂停', 'state label paused')
eq(T.v8StateMeta('active').label, '推进中', 'state label active')
eq(T.v8StateMeta('lead_idle').label, '待负责人推进', 'state label lead_idle')
eq(T.v8StateMeta('done').label, '已完成', 'state label done')
eq(T.v8StateMeta('cancelled').label, '已取消', 'state label cancelled')
eq(T.v8StateMeta('weird').label, 'weird', 'unknown state falls back to raw label')

const sigA = { state: 'awaiting_user', waiting: { question: 1, proposal: 2, running: 3, review: 4, owner: 5, queued: 6, dependency: 7, interrupt: 8, lost: 9, failed: 10 }, team: [], owner: null, stuck: null }
const pillsA = T.v8WaitingPills(sigA)
eq(pillsA.length, 9, 'all nine wait categories become pills')
eq(pillsA[0].label, '等你决定 3', 'question pill sums question+proposal')
eq(pillsA[1].label, '等成员执行 3', 'running pill')
eq(pillsA[2].label, '等负责人验收 4', 'review pill')
eq(pillsA[3].label, '等负责人处理 5', 'owner pill')
eq(pillsA[4].label, '排队等待 6', 'queued pill')
eq(pillsA[5].label, '等前置任务 7', 'dependency pill')
eq(pillsA[6].label, '中断待确认 8', 'interrupt pill')
eq(pillsA[7].label, '会话失联 9', 'lost pill')
eq(pillsA[8].label, '失败待处理 10', 'failed pill')
eq(T.v8WaitingPills({ waiting: {} }).length, 0, 'no waiting → no pills')
eq(T.v8WaitingPills(null).length, 0, 'null signal → no pills (no crash)')

// v8DeriveSignal: state priority 等你决定 > 异常 > 已暂停 > 推进中 > 待负责人推进 > 已完成
const mkT = (o) => Object.assign({ id: 't1', projectId: 'p', title: 'T', status: 'running', assigneeName: '研发员', roleRef: 'developer', seat: 1, updatedAt: '2026-01-01T00:00:00Z' }, o)
const stDer = { sessions: { m1: { id: 'm1', name: '研发员甲', lost: false }, c1: { id: 'c1', name: '总控', lost: false } }, roles: { developer: { label: '研发' } }, userQuestions: [], roleProposals: [], activeTasks: [] }
const pq = { id: 'p', title: 'P', status: 'in_progress', ownerSessionId: 'c1', updatedAt: '2026-01-01T00:00:00Z' }
const s1 = T.v8DeriveSignal(pq, Object.assign({}, stDer, { userQuestions: [{ id: 'q1', projectId: 'p', status: 'open', question: '选 A？' }], activeTasks: [mkT({ id: 'a', projectId: 'p' })] }))
eq(s1.state, 'awaiting_user', 'derive: question outranks everything')
const s2 = T.v8DeriveSignal(pq, Object.assign({}, stDer, { activeTasks: [mkT({ id: 'a', projectId: 'p', status: 'interrupted' }), mkT({ id: 'b', projectId: 'p', status: 'running' })] }))
eq(s2.state, 'error', 'derive: interrupt → error')
eq(s2.waiting.interrupt, 1, 'derive: interrupt counted'); eq(s2.waiting.running, 1, 'derive: running still counted')
const s3 = T.v8DeriveSignal(Object.assign({}, pq, { status: 'paused' }), Object.assign({}, stDer, { activeTasks: [mkT({ id: 'a', projectId: 'p' })] }))
eq(s3.state, 'paused', 'derive: paused outranks active')
const s4 = T.v8DeriveSignal(pq, Object.assign({}, stDer, { activeTasks: [mkT({ id: 'a', projectId: 'p', status: 'running' })] }))
eq(s4.state, 'active', 'derive: running → active')
const s5 = T.v8DeriveSignal(pq, Object.assign({}, stDer, { activeTasks: [mkT({ id: 'a', projectId: 'p', status: 'completed' })] }))
eq(s5.state, 'lead_idle', 'derive: no in-flight tasks → lead_idle (not 推进中)')
const s6 = T.v8DeriveSignal(Object.assign({}, pq, { status: 'done' }), stDer)
eq(s6.state, 'done', 'derive: done project → done')
const s7 = T.v8DeriveSignal(Object.assign({}, pq, { status: 'cancelled' }), stDer)
eq(s7.state, 'cancelled', 'derive: cancelled project → cancelled')
const s8 = T.v8DeriveSignal(pq, Object.assign({}, stDer, { sessions: { m1: { id: 'm1', name: '研发员甲', lost: true }, c1: { id: 'c1', name: '总控', lost: false } }, activeTasks: [mkT({ id: 'a', projectId: 'p', sessionId: 'm1', status: 'running' })] }))
eq(s8.waiting.lost, 1, 'derive: lost session assigned running task → lost count'); eq(s8.state, 'error', 'derive: lost session → error'); eq(s8.team[0].state, 'lost', 'derive: team member state lost')
const s9 = T.v8DeriveSignal(pq, Object.assign({}, stDer, { roleProposals: [{ id: 'r1', projectId: 'p', status: 'pending', name: '界面专长' }] }))
eq(s9.state, 'awaiting_user', 'derive: pending proposal → awaiting_user'); eq(s9.waiting.proposal, 1, 'derive: proposal count')
eq(s9.stuck.kind, 'proposal', 'derive: stuck kind proposal')
const s10 = T.v8DeriveSignal(pq, Object.assign({}, stDer, { activeTasks: [mkT({ id: 'a', projectId: 'p', status: 'submitted', title: '提交验收' })] }))
eq(s10.state, 'lead_idle', 'derive: submitted task is not 推进中'); eq(s10.waiting.review, 1, 'derive: submitted → review'); assert(s10.stuck.text.includes('等负责人验收'), 'derive: stuck text for review')
const s11 = T.v8DeriveSignal(pq, Object.assign({}, stDer, { activeTasks: [mkT({ id: 'a', projectId: 'p', status: 'blocked', title: '阻塞' })] }))
eq(s11.waiting.owner, 1, 'derive: blocked → owner'); assert(s11.stuck.text.includes('等负责人处理'), 'derive: stuck text for owner')
const s12 = T.v8DeriveSignal(pq, Object.assign({}, stDer, { activeTasks: [mkT({ id: 'a', projectId: 'p', status: 'failed', title: '失败' })] }))
eq(s12.waiting.failed, 1, 'derive: failed counted'); eq(s12.state, 'error', 'derive: failed → error')
const s13 = T.v8DeriveSignal(pq, Object.assign({}, stDer, { activeTasks: [mkT({ id: 'a', projectId: 'p', status: 'waiting', title: '等依赖' })] }))
eq(s13.waiting.dependency, 1, 'derive: waiting → dependency')
const s14 = T.v8DeriveSignal(pq, Object.assign({}, stDer, { activeTasks: [mkT({ id: 'a', projectId: 'p', status: 'queued', title: '排队' })] }))
eq(s14.waiting.queued, 1, 'derive: queued counted')
eq(s1.team.length, 1, 'derive: team aggregated from active task'); eq(s1.team[0].taskTitle, 'T', 'derive: team current task title')
const s15 = T.v8DeriveSignal(pq, stDer)
eq(s15.state, 'lead_idle', 'derive: empty project → lead_idle'); eq(s15.team.length, 0, 'derive: empty team'); assert(s15.stuck.text.includes('待负责人推进'), 'derive: idle stuck text')

// v8Kpis + v8MatchFilter
const kpState = {
  projects: {
    p1: { id: 'p1', status: 'in_progress', state: 'awaiting_user', waiting: { question: 1, proposal: 0, running: 2, review: 0, owner: 1, queued: 0, dependency: 0, interrupt: 0, lost: 0, failed: 0 }, team: [], updatedAt: '2026-01-03T00:00:00Z' },
    p2: { id: 'p2', status: 'in_progress', state: 'error', waiting: { question: 0, proposal: 0, running: 0, review: 0, owner: 0, queued: 0, dependency: 0, interrupt: 1, lost: 1, failed: 0 }, team: [], updatedAt: '2026-01-02T00:00:00Z' },
    p3: { id: 'p3', status: 'paused', state: 'paused', waiting: { question: 0, proposal: 0, running: 0, review: 0, owner: 0, queued: 0, dependency: 0, interrupt: 0, lost: 0, failed: 0 }, team: [], updatedAt: '2026-01-01T00:00:00Z' },
    p4: { id: 'p4', status: 'in_progress', state: 'active', waiting: { question: 0, proposal: 0, running: 1, review: 2, owner: 1, queued: 1, dependency: 2, interrupt: 0, lost: 0, failed: 0 }, team: [], updatedAt: '2026-01-04T00:00:00Z' },
    p5: { id: 'p5', status: 'open', state: 'lead_idle', waiting: { question: 0, proposal: 0, running: 0, review: 0, owner: 0, queued: 0, dependency: 0, interrupt: 0, lost: 0, failed: 0 }, team: [], updatedAt: '2026-01-05T00:00:00Z' },
    p6: { id: 'p6', status: 'done', state: 'done', waiting: { question: 1, proposal: 0, running: 9, review: 0, owner: 0, queued: 0, dependency: 0, interrupt: 0, lost: 0, failed: 0 }, team: [], updatedAt: '2026-01-06T00:00:00Z' },
    p7: { id: 'p7', status: 'cancelled', state: 'cancelled', waiting: { question: 0, proposal: 0, running: 9, review: 0, owner: 0, queued: 0, dependency: 0, interrupt: 0, lost: 0, failed: 0 }, team: [], updatedAt: '2026-01-07T00:00:00Z' },
  }
}
const kps = T.v8Kpis(kpState, Object.values(kpState.projects), [{ id: 'uq1', projectId: 'p1', status: 'open' }], [{ id: 'pr1', projectId: 'p1', status: 'pending' }])
const kOf = (key) => kps.find((k) => k.key === key)
eq(kOf('active').value, 5, 'kpi active excludes done/cancelled')
eq(kOf('decide').value, 2, 'kpi decide = max(question,list)+max(proposal,list)')
assert(kOf('decide').hint.includes('问题 1') && kOf('decide').hint.includes('专长提案 1'), 'kpi decide hint explains the counts')
eq(kOf('running').value, 3, 'kpi running sums running across active projects')
eq(kOf('owner').value, 4, 'kpi owner = review+owner'); assert(kOf('owner').hint.includes('待验收 2') && kOf('owner').hint.includes('待处理 2'), 'kpi owner hint splits review/owner')
eq(kOf('queue').value, 3, 'kpi queue = queued+dependency'); assert(kOf('queue').hint.includes('排队 1') && kOf('queue').hint.includes('等前置 2'), 'kpi queue hint splits')
eq(kOf('error').value, 2, 'kpi error = interrupt+lost+failed (done project ignored)')

const sigOf = (p) => T.v8Signal(p, kpState)
assert(T.v8MatchFilter(sigOf(kpState.projects.p1), 'decide'), 'filter decide matches'); assert(!T.v8MatchFilter(sigOf(kpState.projects.p3), 'decide'), 'filter decide excludes paused')
assert(T.v8MatchFilter(sigOf(kpState.projects.p1), 'running'), 'filter running matches'); assert(!T.v8MatchFilter(sigOf(kpState.projects.p3), 'running'), 'filter running excludes idle')
assert(T.v8MatchFilter(sigOf(kpState.projects.p4), 'owner'), 'filter owner matches'); assert(!T.v8MatchFilter(sigOf(kpState.projects.p5), 'owner'), 'filter owner excludes lead_idle')
assert(T.v8MatchFilter(sigOf(kpState.projects.p4), 'queue'), 'filter queue matches'); assert(!T.v8MatchFilter(sigOf(kpState.projects.p1), 'queue'), 'filter queue excludes')
assert(T.v8MatchFilter(sigOf(kpState.projects.p2), 'error'), 'filter error matches'); assert(!T.v8MatchFilter(sigOf(kpState.projects.p4), 'error'), 'filter error excludes')
assert(T.v8MatchFilter(sigOf(kpState.projects.p3), 'all'), 'filter all matches')
assert(T.v8MatchFilter(sigOf(kpState.projects.p3), 'nonsense'), 'unknown filter does not hide everything')

// v8PauseAction matrix
const pa = (s) => T.v8PauseAction({ status: s })
eq(pa('paused').action, 'resume', 'pause action paused → resume'); eq(pa('paused').label, '继续项目', 'pause label resume'); eq(pa('paused').disabled, false, 'resume enabled')
eq(pa('open').action, 'pause', 'pause action open → pause'); eq(pa('open').disabled, false, 'pause enabled for open')
eq(pa('in_progress').action, 'pause', 'pause action in_progress → pause'); eq(pa('in_progress').next, 'paused', 'pause next status')
eq(pa('done').disabled, true, 'done cannot pause'); assert(pa('done').reason.includes('已完成'), 'done reason')
eq(pa('cancelled').disabled, true, 'cancelled cannot pause'); assert(pa('cancelled').reason.includes('已取消'), 'cancelled reason')
eq(pa('unknown').disabled, true, 'unknown status cannot pause'); assert(pa('unknown').reason.includes('不支持'), 'unknown reason')

// v8Lanes
const teamL = [{ key: 'm1', sessionId: 'm1', name: '研发员甲', roleLabel: '研发', state: 'running', taskTitle: '任务一', updatedAt: '2026-01-02T00:00:00Z' }]
const lanes = T.v8Lanes(teamL, [{ id: 't1', sessionId: 'm1', assigneeName: '研发员甲', status: 'running', title: '任务一', updatedAt: '2026-01-02T00:00:00Z' }, { id: 't2', sessionId: 'm1', status: 'completed', title: '已完成任务', completedAt: '2026-01-01T00:00:00Z' }, { id: 't3', sessionId: 'm1', status: 'cancelled', title: '取消任务' }, { id: 't4', sessionId: 'm2', assigneeName: '研发员乙', roleRef: 'developer', status: 'blocked', title: '阻塞任务', updatedAt: '2026-01-03T00:00:00Z' }])
eq(lanes.length, 2, 'lanes: one per member + auto lane for unlisted active task')
eq(lanes[0].active.length, 1, 'lanes: active tasks grouped'); eq(lanes[0].done.length, 1, 'lanes: completed tasks grouped'); eq(lanes[0].done[0].title, '已完成任务', 'lanes: done task title')
assert(!lanes.some((l) => l.active.some((t) => t.title === '取消任务')), 'lanes: cancelled task hidden')
eq(lanes[1].member.name, '研发员乙', 'lanes: auto lane carries task assignee'); eq(lanes[1].active[0].title, '阻塞任务', 'lanes: auto lane active task')
assert(T.v8Clip('x'.repeat(50), 10).endsWith('…'), 'v8Clip truncates long text')
eq(T.v8SessionKey({ sessionId: 's1', assigneeName: 'a' }), 's1', 'session key prefers sessionId')
eq(T.v8SessionKey({ assigneeName: 'a', roleRef: 'r', seat: 2 }), 'name:a:r:2', 'session key falls back to name/role/seat')

// ---- 2. state + host wiring ----
const state = {
  version: 8, mainWorkspaceId: 'wmain',
  preferences: { onboarding: { completed: true } },
  roles: { dispatcher: { id: 'dispatcher', label: '总控' }, developer: { id: 'developer', label: '研发' } },
  sessions: {
    c1: { id: 'c1', kind: 'coordinator', name: '总控 · 项目甲', roleRef: 'dispatcher', roleLabel: '总控', lost: false, projectId: 'p1' },
    c2: { id: 'c2', kind: 'coordinator', name: '总控 · 项目乙', roleRef: 'dispatcher', roleLabel: '总控', lost: false, projectId: 'p2' },
    c3: { id: 'c3', kind: 'coordinator', name: '总控 · 项目丙', roleRef: 'dispatcher', roleLabel: '总控', lost: false, projectId: 'p3' },
    c4: { id: 'c4', kind: 'coordinator', name: '总控 · 项目丁', roleRef: 'dispatcher', roleLabel: '总控', lost: false, projectId: 'p4' },
    c5: { id: 'c5', kind: 'coordinator', name: '总控 · 项目戊', roleRef: 'dispatcher', roleLabel: '总控', lost: false, projectId: 'p5' },
    m1: { id: 'm1', name: '研发员 · 张三', roleRef: 'developer', roleLabel: '研发', lost: false },
  },
  projects: {
    p1: { id: 'p1', title: '项目甲', status: 'in_progress', ownerSessionId: 'c1', updatedAt: '2026-01-03T00:00:00Z', state: 'awaiting_user', stateLabel: '等你决定',
      waiting: { question: 1, proposal: 0, running: 2, review: 0, owner: 1, queued: 0, dependency: 0, interrupt: 0, lost: 0, failed: 0 },
      team: [
        { key: 'm1', sessionId: 'm1', name: '研发员 · 张三', roleLabel: '研发', state: 'running', stateLabel: '执行中', taskTitle: '完成接口设计', progress: '完成接口设计' },
        { key: 'm2', sessionId: 'm2', name: '测试员 · 李四', roleLabel: '测试', state: 'running', stateLabel: '执行中', taskTitle: '跑回归', progress: '' },
      ],
      owner: { sessionId: 'c1', name: '总控 · 项目甲', roleLabel: '总控', found: true, lost: false },
      stuck: { kind: 'question', text: '等你决定：要选方案 A 还是方案 B？' }, activeCount: 2, lastActivityAt: '2026-01-03T00:10:00Z' },
    p2: { id: 'p2', title: '项目乙', status: 'in_progress', ownerSessionId: 'c2', updatedAt: '2026-01-02T00:00:00Z', state: 'error', stateLabel: '异常',
      waiting: { question: 0, proposal: 0, running: 0, review: 0, owner: 0, queued: 0, dependency: 0, interrupt: 1, lost: 0, failed: 0 },
      team: [{ key: 'm3', sessionId: 'm3', name: '研发员 · 王五', roleLabel: '研发', state: 'interrupted', stateLabel: '中断待确认', taskTitle: '迁移脚本', progress: '中断于步骤 2' }],
      owner: { sessionId: 'c2', name: '总控 · 项目乙', roleLabel: '总控', found: true, lost: false },
      stuck: { kind: 'interrupt', text: '中断待确认：迁移脚本' }, activeCount: 0, lastActivityAt: '2026-01-02T00:00:00Z' },
    p3: { id: 'p3', title: '项目丙', status: 'paused', ownerSessionId: 'c3', updatedAt: '2026-01-01T00:00:00Z', state: 'paused', stateLabel: '已暂停',
      waiting: { question: 0, proposal: 0, running: 0, review: 0, owner: 0, queued: 0, dependency: 0, interrupt: 0, lost: 0, failed: 0 },
      team: [], owner: { sessionId: 'c3', name: '总控 · 项目丙', roleLabel: '总控', found: true, lost: false },
      stuck: { kind: 'paused', text: '项目已暂停，继续后才会恢复推进' }, activeCount: 0, lastActivityAt: '2026-01-01T00:00:00Z' },
    p4: { id: 'p4', title: '项目丁', status: 'in_progress', ownerSessionId: 'c4', updatedAt: '2026-01-04T00:00:00Z', state: 'awaiting_user', stateLabel: '等你决定',
      waiting: { question: 0, proposal: 1, running: 1, review: 2, owner: 1, queued: 0, dependency: 0, interrupt: 0, lost: 0, failed: 0 },
      team: [
        { key: 'm4', sessionId: 'm4', name: '研发员 · 赵六', roleLabel: '研发', state: 'running', stateLabel: '执行中', taskTitle: '核心模块', progress: '已跑通 3 个用例' },
        { key: 'm5', sessionId: 'm5', name: '研发员 · 钱七', roleLabel: '研发', state: 'submitted', stateLabel: '待验收', taskTitle: '提交报告', progress: '待负责人验收' },
        { key: 'm6', sessionId: 'm6', name: '研发员 · 孙八', roleLabel: '研发', state: 'submitted', stateLabel: '待验收', taskTitle: '补测试', progress: '' },
        { key: 'm7', sessionId: 'm7', name: '研发员 · 周九', roleLabel: '研发', state: 'blocked', stateLabel: '待指示', taskTitle: '接口联调', progress: '需要确认字段' },
      ],
      owner: { sessionId: 'c4', name: '总控 · 项目丁', roleLabel: '总控', found: true, lost: false },
      stuck: { kind: 'proposal', text: '等你批准专长提案：前端专长' }, activeCount: 1, lastActivityAt: '2026-01-04T00:00:00Z' },
    p5: { id: 'p5', title: '项目戊', status: 'open', ownerSessionId: 'c5', updatedAt: '2026-01-05T00:00:00Z', state: 'lead_idle', stateLabel: '待负责人推进',
      waiting: { question: 0, proposal: 0, running: 0, review: 0, owner: 0, queued: 0, dependency: 0, interrupt: 0, lost: 0, failed: 0 },
      team: [], owner: { sessionId: 'c5', name: '总控 · 项目戊', roleLabel: '总控', found: true, lost: false },
      stuck: { kind: 'lead_idle', text: '暂无在途任务，待负责人推进' }, activeCount: 0, lastActivityAt: '2026-01-05T00:00:00Z' },
    p6: { id: 'p6', title: '旧项目己', status: 'done', ownerSessionId: 'c6', updatedAt: '2026-01-06T00:00:00Z', state: 'done', stateLabel: '已完成', waiting: {}, team: [], owner: { sessionId: 'c6', name: '总控 · 旧项目', roleLabel: '总控', found: true, lost: false }, stuck: { kind: 'done', text: '项目已完成' }, activeCount: 0 },
    p7: { id: 'p7', title: '废弃项目庚', status: 'cancelled', ownerSessionId: 'c7', updatedAt: '2026-01-07T00:00:00Z', state: 'cancelled', stateLabel: '已取消', waiting: {}, team: [], owner: { sessionId: 'c7', name: '总控 · 废弃', roleLabel: '总控', found: true, lost: false }, stuck: { kind: 'cancelled', text: '项目已取消' }, activeCount: 0 },
  },
  userQuestions: [{ id: 'uq1', projectId: 'p1', sessionId: 'c1', status: 'open', question: '要选方案 A 还是方案 B？', context: '会影响后续接口' }],
  roleProposals: [{ id: 'pr1', projectId: 'p4', roleRef: 'developer', label: '界面开发', name: '前端专长', instructions: '只改 client.js 与测试', reason: '需要长期维护', status: 'pending' }],
  leadWait: { coordinators: [] }, activeTasks: [], specialties: {}, entities: {}, profiles: {},
  storage: {}, runtime: {}, inbox: [], audit: [], taskCounts: {}, taskTotal: 0, unread: 0, inboxTotal: 0, auditTotal: 0, promotions: [], memoryCandidates: [], memoryHistory: [], workspaces: { wmain: { id: 'wmain', name: '主工作区', path: 'E:/tmp/main' } },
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

// ---- 3. Workbench render: KPI + cards in v0.8 ----
const wb = () => topRender(h(T.Workbench, {}))
let html = wb()
assert(html.includes('AI 项目指挥台'), 'workbench title')
assert(html.includes('进行中 5 · 显示 5'), 'counts: 5 active, 5 shown (done/cancelled folded)')
for (const key of ['active', 'decide', 'running', 'owner', 'queue', 'error']) assert(findAll(h(T.Workbench, {}), (n) => n.props && n.props['data-orch-kpi'] === key).length === 1, 'KPI pill rendered: ' + key)
assert(html.includes('进行中项目') && html.includes('等你决定') && html.includes('成员执行中') && html.includes('待负责人处理'), 'KPI labels visible')
assert(html.includes('＋ 发起新项目'), 'primary CTA still present')
assert(html.includes('项目甲') && html.includes('项目乙') && html.includes('项目丙') && html.includes('项目丁') && html.includes('项目戊'), 'all active projects rendered')
assert(html.includes('已完成 / 已取消（2）'), 'finished details count')
assert(html.includes('项目负责人 · 负责拆解、分派与验收'), 'owner role hint on card')
assert(html.includes('〔总控〕总控 · 项目甲'), 'owner name with role bracket')
assert(html.includes('团队成员 · 干活的人'), 'team section caption')
assert(html.includes('研发员 · 张三') && html.includes('执行中') && html.includes('完成接口设计'), 'team member chip: name/state/task')
assert(html.includes('＋1 展开全部 4 名成员'), 'team list truncated to 3 with +N expand entry on p4')
assert(html.includes('暂无成员执行，等待负责人拆解或派活'), 'empty team message shown for projects without members')
assert(html.includes('等成员执行 2'), 'wait pill: running')
assert(html.includes('等负责人验收 2') && html.includes('等负责人处理 1'), 'wait pill: owner review/claim')
assert(html.includes('中断待确认 1'), 'wait pill: interrupt')
assert(html.includes('无等待卡点'), 'no-clear-blocker projects say so explicitly')
assert(html.includes('等你决定：要选方案 A 还是方案 B？'), 'card stuck text')

// card buttons: clicking card area opens room; open-coordinator jumps to chat; edit opens modal
const cardMain = findAll(h(T.Workbench, {}), (n) => n.props && n.props['aria-label'] === '查看分工：项目甲' && n.props.role === 'button')[0]
assert(cardMain, 'project card area is a button role')
cardMain.props.onClick()
html = wb()
assert(html.includes('项目作战室') && html.includes('当前卡在哪') && findAll(h(T.Workbench, {}), (n) => n.props && n.props['data-orch'] === 'room').length === 1, 'card click opens project room drawer in place')
assert(T.readView() === 'workbench' && openedSessions.length === 0 && layoutCalls.length === 0, 'opening room does not jump to chat')
const roomClose = findAll(h(T.Workbench, {}), (n) => n.props && n.props['data-orch'] === 'room-close')[0]
assert(roomClose, 'room has close button')
roomClose.props.onClick()
html = wb()
assert(findAll(h(T.Workbench, {}), (n) => n.props && n.props['data-orch'] === 'room').length === 0, 'room closes when close button clicked')

const openCoordBtn = findAll(h(T.Workbench, {}), (n) => n.props && n.props['data-orch'] === 'open-coordinator' && render(n.children).includes('打开负责会话'))[0]
assert(openCoordBtn, 'card has 打开负责会话 button')
openCoordBtn.props.onClick()
eq(T.readView(), 'native', '打开负责会话 switches to native view')
assert(openedSessions.length === 1 && openedSessions[0] === 'c4', '打开负责会话 opens owner session of first card (p4 → c4)')
assert(layoutCalls.includes(null), 'opening coordinator clears panel to native')
store.set(T.VIEW_KEY, 'workbench'); hookState.clear(); capturedEffects = []; openedSessions = []

const editBtn = findAll(h(T.Workbench, {}), (n) => n.props && n.props['data-orch'] === 'edit-project')[0]
assert(editBtn, 'card has 修改项目 button')
editBtn.props.onClick()
await tick(); await tick()
html = wb()
assert(html.includes('保存修改') && findAll(h(T.Workbench, {}), (n) => n.props && n.props.className === 'orch-modal').length === 1, '修改项目 opens edit modal')
const cancelBtn = findAll(h(T.Workbench, {}), (n) => n.type === 'button' && render(n.children).trim() === '取消')[0]
assert(cancelBtn, 'modal has 取消'); cancelBtn.props.onClick(); html = wb(); assert(findAll(h(T.Workbench, {}), (n) => n.props && n.props.className === 'orch-modal').length === 0, 'modal closes with 取消')

// KPI click → filter cards; 清除筛选 → back
const kpiOwner = findAll(h(T.Workbench, {}), (n) => n.props && n.props['data-orch-kpi'] === 'owner')[0]
assert(kpiOwner, 'owner KPI pill exists')
kpiOwner.props.onClick()
html = wb()
assert(html.includes('进行中 5 · 显示 2'), 'owner filter keeps only projects waiting for owner (p1 & p4)')
assert(html.includes('筛选：待负责人处理'), 'filter chip shown')
assert(html.includes('项目甲') && html.includes('项目丁') && !html.includes('项目乙') && !html.includes('项目丙'), 'filtered grid shows matching cards only')
const clearBtn = findAll(h(T.Workbench, {}), (n) => n.type === 'button' && render(n.children).includes('清除筛选'))[0]
assert(clearBtn, 'filter chip has 清除筛选'); clearBtn.props.onClick()
html = wb()
assert(html.includes('进行中 5 · 显示 5'), 'clearing filter restores all cards')
findAll(h(T.Workbench, {}), (n) => n.props && n.props['data-orch-kpi'] === 'decide')[0].props.onClick()
html = wb(); assert(html.includes('进行中 5 · 显示 2') && html.includes('筛选：等你决定'), 'decide filter matches p1 (open question) and p4 (pending proposal)')
findAll(h(T.Workbench, {}), (n) => n.props && n.props['data-orch-kpi'] === 'decide')[0].props.onClick()
html = wb(); assert(html.includes('进行中 5 · 显示 5'), 'clicking the active KPI again resets filter')

// ---- 4. V8Team expand/collapse ----
hookState.clear(); capturedEffects = []
const team5 = [1, 2, 3, 4, 5].map((i) => ({ key: 'm' + i, name: '成员' + i, roleLabel: '研发', state: 'running', stateLabel: '执行中', taskTitle: '任务' + i }))
let teamHtml = topRender(h(T.V8Team, { team: team5, limit: 3 }))
assert(teamHtml.includes('成员1') && teamHtml.includes('成员3') && !teamHtml.includes('成员4'), 'team shows first 3 members only')
assert(teamHtml.includes('＋2 展开全部 5 名成员'), '+N expand entry shown')
const moreBtn = findAll(h(T.V8Team, { team: team5, limit: 3 }), (n) => n.props && n.props['data-orch'] === 'team-more')[0]
assert(moreBtn, 'expand button found')
moreBtn.props.onClick()
teamHtml = topRender(h(T.V8Team, { team: team5, limit: 3 }))
assert(teamHtml.includes('成员5') && teamHtml.includes('收起成员'), 'expanded shows all members and 收起成员')
findAll(h(T.V8Team, { team: team5, limit: 3 }), (n) => n.props && n.props['data-orch'] === 'team-more')[0].props.onClick()
teamHtml = topRender(h(T.V8Team, { team: team5, limit: 3 }))
assert(!teamHtml.includes('成员5'), 'collapsed again hides extra members')

// ---- 5. V8Card handlers ----
hookState.clear()
let openCalls = 0; let coordCalls = 0; let editCalls = 0
const cardSig = T.v8Signal(state.projects.p4, state)
const cardProps = () => ({ p: state.projects.p4, sig: cardSig, busy: false, onOpen: () => openCalls++, onCoordinator: () => coordCalls++, onEdit: () => editCalls++ })
const cardHtml = topRender(h(T.V8Card, cardProps()))
const cardNode = findAll(h(T.V8Card, cardProps()), (n) => n.type === 'article')[0]; assert(cardNode && cardNode.props['data-orch-card'] === 'p4' && cardNode.props['data-orch-state'] === 'awaiting_user', 'card carries project id + derived state')
assert(cardHtml.includes('等你决定') && cardHtml.includes('等负责人验收 2'), 'card badge + wait pills')
const mainArea = findAll(h(T.V8Card, cardProps()), (n) => n.props && n.props.role === 'button' && n.props['aria-label'] === '查看分工：项目丁')[0]
mainArea.props.onClick(); eq(openCalls, 1, 'card main click → onOpen'); eq(coordCalls, 0, 'card main click does not open coordinator')
findAll(h(T.V8Card, cardProps()), (n) => n.props && n.props['data-orch'] === 'open-coordinator')[0].props.onClick()
eq(coordCalls, 1, 'card 打开负责会话 → onCoordinator')
findAll(h(T.V8Card, cardProps()), (n) => n.props && n.props['data-orch'] === 'edit-project')[0].props.onClick()
eq(editCalls, 1, 'card 修改项目 → onEdit')
const noOwnerSig = Object.assign({}, T.v8Signal(state.projects.p3, state), { owner: null })
const noOwnerProps = () => ({ p: state.projects.p3, sig: noOwnerSig, busy: false, onOpen: () => { }, onCoordinator: () => { }, onEdit: () => { } })
const noOwnerCard = topRender(h(T.V8Card, noOwnerProps()))
const noOwnerBtn = findAll(h(T.V8Card, noOwnerProps()), (n) => n.props && n.props['data-orch'] === 'open-coordinator')[0]
assert(noOwnerCard.includes('未指定负责会话') && noOwnerBtn.props.disabled === true, 'no owner → 打开负责会话 disabled, explicit label')

// ---- 6. ProjectRoom direct ----
const detailP4 = {
  id: 'p4', title: '项目丁', status: 'in_progress', ownerSessionId: 'c4', brief: '把 v0.8 做出来', acceptance: '测试全绿', memory: [{ key: '约定', value: '只改插件' }],
  state: 'active', stateLabel: '推进中', waiting: state.projects.p4.waiting, team: state.projects.p4.team, owner: state.projects.p4.owner, stuck: { kind: 'review', text: '已提交，等负责人验收「提交报告」' }, lastActivityAt: '2026-01-04T00:00:00Z',
  tasks: [
    { id: 't1', projectId: 'p4', title: '核心模块', status: 'running', assigneeName: '研发员 · 赵六', roleRef: 'developer', sessionId: 'm4', seat: 1, updatedAt: '2026-01-04T10:00:00Z', lastProgress: '已跑通 3 个用例' },
    { id: 't2', projectId: 'p4', title: '提交报告', status: 'submitted', assigneeName: '研发员 · 钱七', roleRef: 'developer', sessionId: 'm5', seat: 1, updatedAt: '2026-01-04T09:00:00Z' },
    { id: 't3', projectId: 'p4', title: '补测试', status: 'submitted', assigneeName: '研发员 · 孙八', roleRef: 'developer', sessionId: 'm6', seat: 1, updatedAt: '2026-01-04T08:00:00Z' },
    { id: 't4', projectId: 'p4', title: '接口联调', status: 'blocked', assigneeName: '研发员 · 周九', roleRef: 'developer', sessionId: 'm7', seat: 1, updatedAt: '2026-01-04T07:00:00Z', blocker: '需要确认字段' },
    { id: 't5', projectId: 'p4', title: '搭脚手架', status: 'completed', assigneeName: '研发员 · 赵六', roleRef: 'developer', sessionId: 'm4', seat: 1, updatedAt: '2026-01-03T00:00:00Z', completedAt: '2026-01-03T00:00:00Z' },
  ],
}
let roomCloseCalls = 0; let roomCoordCalls = []; let roomEditCalls = 0; let roomPauseCalls = 0; let roomPauseLast = null; const roomActs = []
const roomProps = (over) => Object.assign({
  projectId: 'p4', st: state, questions: state.userQuestions.concat([{ id: 'uq2', projectId: 'p4', sessionId: 'c4', status: 'open', question: '要选方案 A 还是方案 B？', context: '会影响后续接口' }]), proposals: state.roleProposals, busy: false, roleLabel: (r) => (state.roles[r] && state.roles[r].label) || r,
  initialDetail: detailP4, onClose: () => roomCloseCalls++, onCoordinator: (sid) => roomCoordCalls.push(sid), onEdit: () => roomEditCalls++, onPause: (p) => { roomPauseCalls++; roomPauseLast = p },
  act: async (action, body) => { roomActs.push({ action, body }); return { ok: true } }, run: (fn) => fn(),
}, over || {})
hookState.clear(); capturedEffects = []
let roomHtml = topRender(h(T.ProjectRoom, roomProps()))
assert(roomHtml.includes('项目作战室') && roomHtml.includes('当前卡在哪'), 'room header + stuck banner')
assert(roomHtml.includes('等你批准专长提案：前端专长'), 'stuck banner human text (pending proposal blocks p4)')
assert(roomHtml.includes('你') && roomHtml.includes('〔总控〕总控 · 项目丁') && roomHtml.includes('项目负责人 · 负责拆解、分派与验收'), 'room tree: 你 → 负责人')
assert(findAll(h(T.ProjectRoom, roomProps()), (n) => n.props && n.props['data-orch'] === 'lane').length === 4 && roomHtml.includes('研发员 · 赵六') && roomHtml.includes('核心模块') && roomHtml.includes('已跑通 3 个用例'), 'room lanes: member + current task + progress')
assert(findAll(h(T.ProjectRoom, roomProps()), (n) => n.props && n.props['data-orch'] === 'lanes').length === 1, 'lanes container rendered')
assert(roomHtml.includes('查看已完成（1）'), 'lane done toggle shown with count')
assert(roomHtml.includes('等你决定 · 2 项'), 'room decide section counts question + proposal')
assert(roomHtml.includes('要选方案 A 还是方案 B？') && roomHtml.includes('前端专长'), 'room surfaces question and proposal')
assert(roomHtml.includes('打开负责人会话') && roomHtml.includes('修改项目') && roomHtml.includes('暂停项目'), 'room actions: coordinator / edit / pause')
assert(roomHtml.includes('把 v0.8 做出来') && roomHtml.includes('测试全绿'), 'room shows project goal & acceptance')
assert(roomHtml.includes('最新完成') && roomHtml.includes('搭脚手架'), 'room shows latest done task')

const doneToggle = findAll(h(T.ProjectRoom, roomProps()), (n) => n.props && n.props['data-orch'] === 'lane-done-toggle')[0]
assert(doneToggle, 'lane done toggle exists')
doneToggle.props.onClick()
roomHtml = topRender(h(T.ProjectRoom, roomProps()))
assert(findAll(h(T.ProjectRoom, roomProps()), (n) => n.props && n.props['data-orch'] === 'lane-done').length === 1 && roomHtml.includes('收起已完成（1）'), 'lane done expands completed items')
findAll(h(T.ProjectRoom, roomProps()), (n) => n.props && n.props['data-orch'] === 'lane-done-toggle')[0].props.onClick()
roomHtml = topRender(h(T.ProjectRoom, roomProps()))
assert(findAll(h(T.ProjectRoom, roomProps()), (n) => n.props && n.props['data-orch'] === 'lane-done').length === 0, 'lane done collapses again')

// room actions wiring
const findRoomBtn = (label) => findAll(h(T.ProjectRoom, roomProps()), (n) => n.type === 'button' && render(n.children).includes(label))[0]
findRoomBtn('打开负责人会话').props.onClick()
assert(roomCoordCalls.includes(undefined), 'room 打开负责人会话 calls onCoordinator')
findRoomBtn('修改项目').props.onClick(); eq(roomEditCalls, 1, 'room 修改项目 calls onEdit')
findRoomBtn('暂停项目').props.onClick(); eq(roomPauseCalls, 1, 'room 暂停项目 calls onPause'); eq(roomPauseLast.status, 'in_progress', 'onPause receives live project')
findAll(h(T.ProjectRoom, roomProps()), (n) => n.props && n.props['data-orch'] === 'room-close')[0].props.onClick(); eq(roomCloseCalls, 1, 'room close button calls onClose')
hookState.clear(); roomCoordCalls = []
const qBtn = findAll(h(T.ProjectRoom, roomProps()), (n) => n.type === 'button' && render(n.children).includes('打开对话回答'))[0]
assert(qBtn, 'room question has 打开对话回答'); qBtn.props.onClick()
assert(roomCoordCalls.includes('c4'), 'room question 打开对话回答 → coordinator c4')
const approveBtn = findAll(h(T.ProjectRoom, roomProps()), (n) => n.type === 'button' && render(n.children).includes('批准'))[0]
assert(approveBtn, 'room proposal has 批准'); approveBtn.props.onClick(); await tick(); await tick()
assert(roomActs.some((a) => a.action === 'approveProposal' && a.body.proposalId === 'pr1'), '批准 calls act approveProposal')
const rejectBtn = findAll(h(T.ProjectRoom, roomProps()), (n) => n.type === 'button' && render(n.children).includes('拒绝'))[0]
assert(rejectBtn, 'room proposal has 拒绝'); rejectBtn.props.onClick(); await tick(); await tick()
assert(roomActs.some((a) => a.action === 'rejectProposal' && a.body.proposalId === 'pr1' && a.body.reason === '拒绝理由示例'), '拒绝 calls act rejectProposal with prompt reason')

// paused / done / cancelled → pause-resume button state + reason
hookState.clear()
const pausedDetail = Object.assign({}, detailP4, { id: 'p3', title: '项目丙', status: 'paused', state: 'paused', stateLabel: '已暂停', waiting: {}, team: [], stuck: { kind: 'paused', text: '项目已暂停，继续后才会恢复推进' }, tasks: [], latestDone: null })
const pausedHtml = topRender(h(T.ProjectRoom, roomProps({ projectId: 'p3', initialDetail: pausedDetail, questions: [], proposals: [] })))
assert(pausedHtml.includes('继续项目'), 'paused project shows 继续项目'); assert(findAll(h(T.ProjectRoom, roomProps({ projectId: 'p3', initialDetail: pausedDetail, questions: [], proposals: [] })), (n) => n.props && n.props['data-orch'] === 'pause-reason').length === 0, 'resume button has no disabled reason')
hookState.clear()
const doneDetail = Object.assign({}, detailP4, { id: 'p6', title: '旧项目己', status: 'done', state: 'done', stateLabel: '已完成', waiting: {}, team: [], stuck: { kind: 'done', text: '项目已完成' }, tasks: [], latestDone: null })
const doneProps = () => roomProps({ projectId: 'p6', initialDetail: doneDetail, questions: [], proposals: [] })
const doneHtml = topRender(h(T.ProjectRoom, doneProps()))
assert(findAll(h(T.ProjectRoom, doneProps()), (n) => n.props && n.props['data-orch'] === 'pause-reason').length === 1 && doneHtml.includes('项目已完成，不能暂停或继续'), 'done project pause disabled with visible reason')
const donePauseBtn = findAll(h(T.ProjectRoom, doneProps()), (n) => n.props && n.props['data-orch'] === 'pause-toggle')[0]
eq(donePauseBtn.props.disabled, true, 'done project pause button disabled'); eq(donePauseBtn.props['data-orch-pause-reason'], '项目已完成，不能暂停或继续', 'pause reason exposed as data attr')
hookState.clear()
const cancelDetail = Object.assign({}, doneDetail, { id: 'p7', title: '废弃', status: 'cancelled', state: 'cancelled', stateLabel: '已取消', stuck: { kind: 'cancelled', text: '项目已取消' } })
assert(topRender(h(T.ProjectRoom, roomProps({ projectId: 'p7', initialDetail: cancelDetail, questions: [], proposals: [] }))).includes('项目已取消，不能暂停或继续'), 'cancelled project pause disabled reason')

// ---- 7. Workbench: pause a project from the room posts updateProject ----
store.set(T.VIEW_KEY, 'workbench'); hookState.clear(); capturedEffects = []; fetchLog.length = 0
html = wb()
findAll(h(T.Workbench, {}), (n) => n.props && n.props['aria-label'] === '查看分工：项目甲')[0].props.onClick()
html = wb(); assert(findAll(h(T.Workbench, {}), (n) => n.props && n.props['data-orch'] === 'room').length === 1, 'room open via card for p1')
const pauseInRoom = findAll(h(T.Workbench, {}), (n) => n.props && n.props['data-orch'] === 'pause-toggle')[0]
assert(pauseInRoom, 'room pause-toggle exists for p1')
await pauseInRoom.props.onClick()
await tick(); await tick(); await tick(); await tick()
assert(fetchLog.some((r) => r.body && r.body.action === 'updateProject' && r.body.projectId === 'p1' && r.body.project && r.body.project.status === 'paused'), '暂停项目 posts updateProject {status:paused}')

// ---- 8. ESC closes the room ----
store.set(T.VIEW_KEY, 'workbench'); hookState.clear(); capturedEffects = []
windowListeners.keydown = []
html = wb()
findAll(h(T.Workbench, {}), (n) => n.props && n.props['aria-label'] === '查看分工：项目乙')[0].props.onClick()
html = wb(); assert(findAll(h(T.Workbench, {}), (n) => n.props && n.props['data-orch'] === 'room').length === 1, 'room open before ESC')
flushEffects()
const escListeners = windowListeners.keydown || []
assert(escListeners.length > 0, 'ESC keydown listener registered while room open')
for (const fn of escListeners.slice()) fn({ key: 'Escape' })
html = wb(); assert(findAll(h(T.Workbench, {}), (n) => n.props && n.props['data-orch'] === 'room').length === 0, 'ESC closes the room')

console.log('test-v08-client passed, assertions: ' + passed)
globalThis.setInterval = realSetInterval; globalThis.clearInterval = realClearInterval
process.exit(0)
