import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { apply } from '../index.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(read, label, ms = 6000) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    try { const v = await read(); if (v) return v } catch (e) { last = e }
    await sleep(20)
  }
  throw new Error('等待超时：' + label + (last ? ' / ' + last.message : ''))
}
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-orchestrator-v03-'))
let passed = 0
function ok(value, message) { assert.ok(value, message); passed++; return value }
function equal(a, b, message) { assert.equal(a, b, message); passed++ }
async function rejects(fn, pattern) { let err; try { await fn() } catch (e) { err = e } ok(err, '应当被拒绝：' + pattern); ok(pattern.test(String(err.message)), '错误未匹配 ' + pattern + ': ' + err.message); passed++; return err }

class World {
  constructor() {
    this.effects = []
    this.listeners = new Map()
    this.agents = new Map()
    this.sessions = new Map()
    this.workspaces = new Map()
    this.routes = new Map()
    this.registeredTools = new Map()
    this.wsCount = 0
    this.llm = { listProviders: () => [{ id: 'mock', name: 'Mock' }], listModels: async (id) => id === 'mock' ? [{ id: 'm1', name: 'M1' }, { id: 'm2', name: 'M2' }] : [], isModelInCatalog: async (provider, model) => provider === 'mock' && ['m1', 'm2'].includes(model) }
    this.agentPresets = { list: () => [{ id: 'standard', name: 'Standard' }, { id: 'ptc', name: 'PTC' }], defaultId: 'ptc', select: async (agent, id) => { agent.session.header.agentPreset = id; return true } }
    this.permissionPresets = (() => {
      const catalog = { options: [{ value: 'default', name: 'Standard' }, { value: 'full', name: 'Full access' }, { value: 'workspace', name: 'Workspace only' }], defaultOptions: [{ value: 'default', name: 'Standard' }], defaultPreset: 'default' }
      return {
        catalog: () => catalog,
        resolve: (name) => { if (!catalog.options.some((o) => o.value === name)) throw new Error('unknown preset ' + name); return { name } },
        set: (session, name) => { if (!session) throw new Error('no live session'); session.permission = name },
        current: (session) => (session && session.permission) || catalog.defaultPreset,
      }
    })()
    const world = this
    this.services = {
      llm: this.llm,
      agentPresets: this.agentPresets,
      permissionPresets: this.permissionPresets,
      agents: { get: (id) => world.agents.get(id), list: () => Array.from(world.agents.values()), create: (opts) => world.createAgent(opts), resume: (opts) => world.resumeAgent(opts) },
      tools: { register: (t) => { world.registeredTools.set(t.name, t); return () => { if (world.registeredTools.get(t.name) === t) world.registeredTools.delete(t.name) } } },
      webServer: { register: (r) => { world.routes.set(r.path, r.handler); return () => { if (world.routes.get(r.path) === r.handler) world.routes.delete(r.path) } } },
      workspaceRegistry: { create: async (dir, title) => world.createWorkspace(dir, title), get: (id) => world.workspaces.get(id), list: () => Array.from(world.workspaces.values()) },
      sessionTitle: { rename: (session, title) => { session.header.title = title } },
      sessionData: { open: async (id) => { const s = world.sessions.get(id); if (!s) throw new Error('no session'); return { readEvents: async () => s.events } } },
    }
    this.ctx = {
      get: (name) => this.services[name],
      effect: (fn) => { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d },
      on: (event, fn) => { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(fn); return () => { const a = this.listeners.get(event) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1) } },
      tools: this.services.tools, agents: this.services.agents, agentPresets: this.agentPresets, llm: this.llm, webServer: this.services.webServer, workspaceRegistry: this.services.workspaceRegistry, sessionTitle: this.services.sessionTitle,
    }
  }
  emit(event, payload) { for (const fn of Array.from(this.listeners.get(event) || [])) fn(payload) }
  ensureSession(id, opts = {}) {
    if (!this.sessions.has(id)) this.sessions.set(id, { id, seq: 0, events: (opts.events || []).map((e, i) => ({ seq: i, ...e })), header: { title: id, agentPreset: opts.preset || 'ptc' }, model: opts.model ? { ...opts.model } : undefined })
    const s = this.sessions.get(id); s.seq = s.events.length; return s
  }
  newAgent(session, selected) { return new MockAgent(this, session, selected) }
  activate(agent) { this.agents.set(agent.id, agent); this.emit('agent/created', { agent }) }
  spawnNative(id, opts = {}) { const a = this.newAgent(this.ensureSession(id, opts)); this.activate(a); return a }
  createWorkspace(dir, title) {
    const ws = { id: 'ws-' + (++this.wsCount), title: title || path.basename(dir), path: dir, sessionIds: [], setTitle(t) { this.title = t }, attachSession(id) { if (!this.sessionIds.includes(id)) this.sessionIds.push(id) } }
    fs.mkdirSync(dir, { recursive: true }); this.workspaces.set(ws.id, ws); return ws
  }
  handle(agent) { let done = false; return { agent, dispose: async () => { if (done) return; done = true; if (this.agents.get(agent.id) === agent) { this.agents.delete(agent.id); agent.disposed = true; this.emit('agent/disposed', { agent }) } } } }
  async createAgent(opts) { const s = this.ensureSession(opts.sessionId, { preset: opts.meta && opts.meta.agentPreset, model: opts.agentOptions }); s.header.agentPreset = (opts.meta && opts.meta.agentPreset) || s.header.agentPreset; const a = this.newAgent(s, opts.agentOptions); this.activate(a); return this.handle(a) }
  async resumeAgent(opts) { const id = opts.resumeSessionId; assert.ok(this.sessions.has(id), 'resume must use persisted session'); const a = this.newAgent(this.sessions.get(id)); this.activate(a); return this.handle(a) }
  offline(id) { const a = this.agents.get(id); if (!a) return; this.agents.delete(id); a.disposed = true; this.emit('agent/disposed', { agent: a }) }
  tool(name, agentId, args = {}) { const t = this.registeredTools.get(name); assert.ok(t, 'missing tool ' + name); return t.execute(args, { agent: this.agents.get(agentId) || { id: agentId } }) }
  async req(method, body) {
    const route = this.routes.get('/api/dsh-orchestrator/' + (method === 'GET' ? 'state' : 'action')); assert.ok(route, 'missing route'); let status; let out
    const req = method === 'GET' ? { method, headers: { host: 'localhost' } } : Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method, headers: { host: 'localhost', origin: 'http://localhost' } })
    const res = { writeHead(s) { status = s }, end(b) { out = JSON.parse(Buffer.from(b).toString('utf8')) } }
    await route(req, res); return { status, body: out }
  }
  async state() { const r = await this.req('GET'); equal(r.status, 200, 'GET state status'); ok(r.body.ok, 'GET state ok'); return r.body.data }
  async action(action, payload = {}) { const r = await this.req('POST', { action, ...payload }); equal(r.status, 200, action + ' HTTP200: ' + JSON.stringify(r.body).slice(0, 500)); ok(r.body.ok, action + ' ok'); return r.body.data }
  load() { apply(this.ctx, { dataDir: path.join(base, 'data') }); return this }
  unload() { for (const d of this.effects.reverse()) { try { d() } catch (e) { throw new Error('unload failed: ' + e.message) } } this.effects = [] }
}

class MockAgent {
  constructor(world, session, selected) {
    this.world = world; this.id = session.id; this.session = session; this.status = 'idle'; this.disposed = false; session.readEvents = (fromSeq = 0, toSeqExclusive = Infinity) => session.events.filter((e) => e.seq >= fromSeq && e.seq < toSeqExclusive); this.followups = []; this.waiters = []; this.restrictions = []; this.guards = []; this.sections = new Map()
    if (selected && selected.provider && selected.model) session.model = { ...selected }
    this.model = { current: () => session.model ? { ...session.model } : undefined, select: (s) => { session.model = { ...s } } }
    this.ctx = {
      tools: { restrict: (spec) => { const item = { ...spec }; this.restrictions.push(item); return () => { const i = this.restrictions.indexOf(item); if (i >= 0) this.restrictions.splice(i, 1) } }, guard: (fn) => { this.guards.push(fn); return () => { const i = this.guards.indexOf(fn); if (i >= 0) this.guards.splice(i, 1) } } },
      systemPrompt: { section: (spec) => { const item = { ...spec }; this.sections.set(spec.name, item); return () => { if (this.sections.get(spec.name) === item) this.sections.delete(spec.name) } } },
    }
  }
  cancel(cause) { this.cancels = this.cancels || []; this.cancels.push(cause) }
  followup(message) { if (this.disposed) throw new Error('agent disposed'); this.followups.push(message); this.status = 'running' }
  whenIdle() { if (this.status === 'idle') return Promise.resolve(); return new Promise((resolve) => this.waiters.push(resolve)) }
  completeTurn(text, opts = {}) {
    const s = this.session
    if (text) s.events.push({ seq: s.events.length, type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
    s.events.push({ seq: s.events.length, type: 'turn/end', data: { reason: opts.error ? { kind: 'error', error: { message: opts.error } } : opts.interrupted ? { kind: 'interrupted' } : { kind: 'completed' } } })
    s.seq = s.events.length; this.status = 'idle'; const waiters = this.waiters.splice(0); for (const wake of waiters) wake()
  }
  prompt() { return Array.from(this.sections.values()).map((x) => x.text).join('\n') }
  guard(name) { for (const g of this.guards) { const result = g({ name }); if (result && result.reason) return result.reason } return undefined }
}

const preference = { model: { provider: 'mock', model: 'm1', high: 'high', low: 'low', defaultEffort: 'high', avoid: ['bad'], fallback: 'only-if-unavailable' }, presets: { coordinator: 'standard', worker: 'ptc' } }
const followups = (a) => a.followups.map((m) => m.content.filter((x) => x.type === 'text').map((x) => x.text).join(''))
let world, world2
try {
  world = new World()
  const main = world.createWorkspace(path.join(base, 'main'), '研发主工作区')
  const roleWsBefore = world.createWorkspace(path.join(base, 'role-before'), '〔研发〕旧角色区')
  const other = world.createWorkspace(path.join(base, 'other'), '普通资料区')
  const legacy = world.ensureSession('legacy-1', { events: [{ type: 'user/message', data: { text: '历史工作' } }] }); const legacyAgent = world.newAgent(legacy); world.activate(legacyAgent); main.attachSession('legacy-1')
  const genericA = world.spawnNative('generic-a'); const genericB = world.spawnNative('generic-b'); other.attachSession('generic-a'); other.attachSession('generic-b')
  world.load()
  await until(() => world.registeredTools.has('orch_profile'), 'plugin load')
  await until(() => genericA.prompt().includes('通用实体档案'), 'generic prompt ready')

  // 1. Onboarding is required before any main workspace can be designated.
  await rejects(() => world.action('setMain', { workspaceId: main.id }), /首次模型/)
  let st = await world.action('saveOnboarding', { preference })
  ok(st.preferences.onboarding.completed, 'onboarding completed')
  // 2. Adopt exactly the newly created conversations in the designated main workspace.
  st = await world.action('setMain', { workspaceId: main.id })
  equal(st.runtime.main.id, main.id, 'main chosen'); ok(st.legacySessionIds.includes('legacy-1'), 'existing conversation is legacy'); ok(!st.sessions['legacy-1'], 'history is not swallowed')
  const c1 = world.spawnNative('coord-1', { model: { provider: 'mock', model: 'm2', reasoningEffort: 'low' } }); main.attachSession('coord-1')
  const c2 = world.spawnNative('coord-2'); main.attachSession('coord-2')
  await until(async () => { const x = await world.state(); return x.sessions['coord-1']?.kind === 'coordinator' && x.sessions['coord-2']?.kind === 'coordinator' && c1.restrictions.length && c2.restrictions.length }, 'two coordinators adopted')
  st = await world.state()
  ok(st.sessions['coord-1'].name.startsWith('〔总控〕') && st.sessions['coord-2'].name !== st.sessions['coord-1'].name, 'coordinator names are typed and unique')
  equal(c1.session.header.agentPreset, 'standard', 'coordinator preset applied'); equal(c1.session.model.model, 'm1', 'coordinator uses user preference not stale model'); equal(c1.session.model.reasoningEffort, 'high', 'effort preference')
  equal(legacyAgent.guards.length, 0, 'legacy chat has no restrictions'); ok(c1.guard('ops_bash'), 'coordinator guard blocks nested ops_bash'); ok(c1.guard('ops_inspect_local_file'), 'coordinator guard blocks every non-orchestration tool'); equal(c1.guard('orch_dispatch'), undefined, 'dispatch allowed'); equal(c1.guard('run_code'), undefined, 'PTC carrier allowed'); ok(c1.restrictions.some((r) => Array.isArray(r.allow) && !r.allow.includes('run_code')), 'native allow list excludes run_code')
  equal(genericA.restrictions.length, 0, 'generic session keeps native tools'); ok(genericA.prompt().includes('通用实体档案') && genericA.prompt().includes('这是共享工作区'), 'generic prompt uses entity layer')

  // 3. Two independent project leads; no shared private context or cross-project control.
  let p1 = (await world.tool('orch_project', 'coord-1', { action: 'create', title: '支付项目', brief: '完成支付模块', acceptance: '测试通过' })).project
  let p2 = (await world.tool('orch_project', 'coord-2', { action: 'create', title: '报表项目', brief: '完成报表', acceptance: '数字一致' })).project
  ok(p1.id !== p2.id, 'separate projects'); await rejects(() => world.tool('orch_project', 'coord-2', { action: 'get', projectId: p1.id }), /不属于|找不到|无权|不存在|跨项目/)
  let list1 = (await world.tool('orch_project', 'coord-1', { action: 'list' })).projects; ok(list1.some((p) => p.id === p1.id) && !list1.some((p) => p.id === p2.id), 'project list scoped')
  await rejects(() => world.tool('orch_dispatch', 'coord-2', { projectId: p1.id, title: '越权', brief: '不应该派发', roleRef: 'developer' }), /不属于|找不到|无权|不存在|跨项目/)
  let d1 = await world.tool('orch_dispatch', 'coord-1', { projectId: p1.id, title: '支付回调', brief: '实现支付回调，写测试', roleRef: 'developer' })
  const t1id = d1.taskId; const w1id = d1.sessionId; const roleWs = d1.workspaceId
  ok(roleWs && roleWs !== roleWsBefore.id, 'role gets a persisted workspace under main, not unrelated old folder'); ok(d1.assignee.endsWith(' · 研发员') && d1.seat === 1, 'v1.1 resident member named after lead + specialty, seat 1')
  const w1 = await until(() => world.agents.get(w1id), 'worker1 created'); const roleDir = world.workspaces.get(roleWs)
  ok(roleDir && roleDir.path.startsWith(main.path + path.sep) && !roleDir.sessionIds.includes(w1id), 'role workspace registered in native registry under main')
  await until(() => followups(w1).length === 1 && w1.status === 'running', 'worker1 receives assignment')
  ok(/支付回调/.test(followups(w1)[0]) && /等待负责会话验收/.test(followups(w1)[0]), 'worker gets task and review semantics'); equal(w1.session.header.agentPreset, 'ptc', 'worker preset applied'); equal(w1.session.model.model, 'm1', 'worker model preference'); equal(w1.session.model.reasoningEffort, 'high', 'worker effort'); ok(w1.guard('orch_dispatch'), 'worker cannot dispatch'); ok(w1.guard('orch_project'), 'worker cannot manage projects'); ok(w1.guard('subagent'), 'worker cannot create nested agents'); ok(w1.guard('ask_user_question'), 'worker cannot ask user directly'); equal(w1.guard('orch_report'), undefined, 'worker reports'); equal(w1.guard('ops_bash'), undefined, 'worker retains ordinary execution'); ok(w1.restrictions.some((r) => r.deny?.includes('orch_dispatch')), 'worker restriction installed')
  await rejects(() => world.tool('orch_report', w1id, { kind: 'result', message: '' }), /必填|摘要|message|非空|不能为空/)

  // 4. Separate role workspace per role, same role reuses an idle fixed seat / creates extra seats only when busy.
  let d2 = await world.tool('orch_dispatch', 'coord-2', { projectId: p2.id, title: '报表导出', brief: '实现导出', roleRef: 'developer' }); const t2id = d2.taskId; const w2id = d2.sessionId
  equal(d2.workspaceId, roleWs, 'same role reuses persistent role workspace'); equal(d2.seat, 2, 'another lead has its own distinct resident seat in the shared role workspace'); ok(w2id !== w1id, 'different worker session'); const w2 = await until(() => world.agents.get(w2id), 'worker2 created'); await until(() => followups(w2).length === 1, 'worker2 assigned')
  let d3 = await world.tool('orch_dispatch', 'coord-1', { projectId: p1.id, title: '支付对账', brief: '实现对账', roleRef: 'reviewer' }); const t3id = d3.taskId; const w3id = d3.sessionId; equal(d3.seat, 1, 'v1.1: another specialty gets its own resident member seat 1'); ok(w3id !== w1id, 'resident member of reviewer specialty is a distinct session'); const w3 = await until(() => world.agents.get(w3id), 'worker3 created'); await until(() => followups(w3).length === 1, 'worker3 assigned')
  await rejects(() => world.tool('orch_dispatch', 'coord-1', { projectId: p1.id, title: '重复占用', brief: 'x', roleRef: 'developer', sessionId: w2id }), /只能|自己|不属于|找不到|不存在|无权|跨负责人|其他负责人/)
  let rws = (await world.tool('orch_role', 'coord-1', { action: 'list' })).roles; ok(rws && typeof rws === 'object' && rws.developer, 'role list includes developer')
  await rejects(() => world.tool('orch_role', w1id, { action: 'list' }), /只有项目负责/)

  // 5. Private session memory/state vs workspace shared norms; class cards override and reset.
  const setMem = (id, action, key, value, quote) => world.tool('orch_profile', id, { action, key, value, ...(quote ? { quote } : {}) })
  await setMem('generic-a', 'setMemory', 'private-note', '仅A可见-ALPHA'); await setMem('generic-a', 'setState', 'phase', 'collecting')
  let pa = await setMem('generic-a', 'get'); let pb = await setMem('generic-b', 'get'); ok(JSON.stringify(pa.memory).includes('ALPHA') && !JSON.stringify(pb.memory).includes('ALPHA'), 'sibling private memory isolated'); ok(JSON.stringify(pa.state || pa.stateEntries).includes('collecting'), 'private state returned'); ok(pa.workspaceRoleCard && pb.workspaceRoleCard, 'workspace card inherited')
  await world.action('saveEntityCard', { scope: 'workspace', id: other.id, card: { label: '资料', name: '共享资料区', instructions: '先核实来源，再写结论-SHARED-RULE' } })
  await until(() => genericA.prompt().includes('SHARED-RULE') && genericB.prompt().includes('SHARED-RULE'), 'workspace card propagates to both sessions')
  st = await world.action('editMemory', { scope: 'workspace', targetId: other.id, key: '共同约定', value: '引用必须带出处-SHARED-MEM' }); await until(() => genericA.prompt().includes('SHARED-MEM') && genericB.prompt().includes('SHARED-MEM'), 'workspace shared memory propagates')
  ok(!(await setMem('generic-a', 'get')).workspaceMemory?.length === false, 'workspace memory exposed separately'); ok((await setMem('generic-b', 'get')).memory.every((e) => e.key !== '共同约定'), 'shared entry not mislabeled private')
  await world.tool('orch_profile', 'generic-a', { action: 'updateRole', label: '职责', name: '审校', instructions: '临时资料审校-A-CARD' }); ok(genericA.prompt().includes('临时资料审校-A-CARD'), 'session override live'); ok(!genericB.prompt().includes('临时资料审校-A-CARD'), 'override not shared'); let ga = await setMem('generic-a', 'get'); ok(ga.ownOverrides && ga.roleCard.instructions.includes('A-CARD'), 'override reported'); await setMem('generic-a', 'resetRole'); ok(genericA.prompt().includes('SHARED-RULE') && !genericA.prompt().includes('A-CARD'), 'reset falls back to workspace card')
  await setMem(w1id, 'setMemory', 'witness', 'W1-ONLY-SECRET'); let pw1 = await setMem(w1id, 'get'); let pw2 = await setMem(w2id, 'get'); ok(JSON.stringify(pw1.memory).includes('W1-ONLY-SECRET') && !JSON.stringify(pw2.memory).includes('W1-ONLY-SECRET'), 'workers have isolated memory'); await rejects(() => world.tool('orch_state', 'coord-2', { action: 'get', targetId: w1id, key: 'x' }), /只能|自己|无权|找不到|不存在|不属于/)
  let wsState = await world.tool('orch_state', 'coord-1', { scope: 'session', action: 'set', targetId: w1id, key: 'phase', value: 'coding' }); ok(wsState.ok !== false, 'lead may manage own member state'); await rejects(() => world.tool('orch_state', w1id, { scope: 'workspace', action: 'set', targetId: roleWs, key: 'bad', value: 'x' }), /不能|只|无权|只有|共享/)
  await world.action('editMemory', { scope: 'workspace', targetId: roleWs, key: '团队规范', value: '任何交付先跑单测-SHARED-ROLE' }); await until(() => w1.prompt().includes('SHARED-ROLE') && w2.prompt().includes('SHARED-ROLE'), 'role shared norm reaches all role members'); ok(!c1.prompt().includes('SHARED-ROLE'), 'role-private norm not injected into lead of another context')

  // 6. Project-scoped governance for role lessons and user preferences.
  await setMem(w1id, 'setState', 'state-only-probe', 'x').catch(() => {}); // setState is shorthand for private state; still allowed
  await rejects(() => setMem(w1id, 'rememberPreference', 'style', 'short'), /quote|原话|不能|只/)
  const proposed = await world.tool('orch_memory', w1id, { action: 'propose', key: '回调经验', value: '先验证签名再改余额-ROLE-LESSON', rationale: '支付回调验收' }); const candidate = proposed.candidate || proposed; ok(candidate.id, 'lesson candidate returned')
  let s1 = await world.tool('orch_status', 'coord-1', {}); let s2 = await world.tool('orch_status', 'coord-2', {})
  let cands1 = s1.pendingPreferenceCandidates || s1.memoryCandidates || s1.candidates || []; let s1Text = JSON.stringify(s1); let s2Text = JSON.stringify(s2)
  ok(c1.prompt().includes('回调经验'), 'project lead prompt surfaces own pending role-lesson candidate'); ok(!s2Text.includes(candidate.id) && !c2.prompt().includes(candidate.id), 'other project lead does not see candidate')
  for (const action of ['promote', 'revoke', 'reject']) await rejects(() => world.tool('orch_memory', 'coord-2', { action, candidateId: candidate.id, promotionId: 'x', rationale: '越权' }), /其他负责|不属于|无权|找不到|不存在/)
  let mem2 = await world.tool('orch_memory', 'coord-2', { action: 'candidates' }); ok(!JSON.stringify(mem2).includes('回调经验'), 'other lead cannot list candidate')
  let hist2 = await world.tool('orch_memory', 'coord-2', { action: 'history' }); ok(!JSON.stringify(hist2).includes('回调经验'), 'other lead cannot enumerate history')
  let promoted = await world.tool('orch_memory', 'coord-1', { action: 'promote', candidateId: candidate.id, rationale: '通过实际交付验证' }); const promotion = promoted.promotion || promoted; ok(promotion.id || promoted.ok !== false, 'owner promotes')
  await until(() => w2.prompt().includes('ROLE-LESSON'), 'approved shared role lesson reaches sibling worker')
  let h2b = await world.tool('orch_memory', 'coord-2', { action: 'history' }); ok(!JSON.stringify(h2b).includes('ROLE-LESSON'), 'history respects project origin even after promotion')
  await rejects(() => world.tool('orch_memory', 'coord-2', { action: 'revoke', promotionId: promotion.id, rationale: '越权' }), /其他负责|不属于|无权|找不到|不存在/)
  let revoked = await world.tool('orch_memory', 'coord-1', { action: 'revoke', promotionId: promotion.id, rationale: '验证撤销' }); await until(() => !w2.prompt().includes('ROLE-LESSON') && !w1.prompt().includes('ROLE-LESSON'), 'owner revokes shared lesson')
  await rejects(() => setMem(w1id, 'rememberPreference', 'style', 'short'), /quote|原话|不能|只/)
  const obs = await setMem(w1id, 'observePreference', 'report-language', '交付摘要先给结论'); const obsObj = obs.observation || obs.candidate || obs; ok(obsObj.id, 'worker can propose preference candidate')
  let wo = await setMem(w2id, 'get'); ok(!JSON.stringify(wo.pendingObservations || []).includes('report-language'), 'sibling worker does not see another private observation')
  let sc2 = JSON.stringify(await world.tool('orch_status', 'coord-2', {})); ok(!sc2.includes('report-language'), 'other project lead cannot see observation')
  st = await world.action('confirmPreference', { id: obsObj.id }); ok(st.entities.user.preferences.some((p) => p.key === 'report-language' && p.value.includes('先给结论')), 'only user confirms observed preference')
  await until(() => w1.prompt().includes('report-language') && w2.prompt().includes('report-language') && c1.prompt().includes('report-language') && genericA.prompt().includes('report-language'), 'confirmed preference reaches all profiles'); ok(!obsObj.status || obsObj.status === 'candidate', 'observation was pending, not confirmed by worker')
  await rejects(() => setMem(c1.id, 'rememberPreference', 'no-quote', 'x'), /quote|原话|用户明确|必须|不能为空/) 
  await setMem(c1.id, 'rememberPreference', 'reply-tone', '先讲结论再列证据', '用户说：以后回复先讲结论。'); await until(() => w1.prompt().includes('reply-tone'), 'lead records explicit quoted preference')
  const obs2 = await setMem(w2id, 'observePreference', 'maybe-dark', '猜测的偏好'); const obs2Obj = obs2.observation || obs2.candidate || obs2
  let beforeReject = JSON.stringify(await world.state()); st = await world.action('rejectPreference', { id: obs2Obj.id }); ok(!st.entities.user.preferences.some((p) => p.key === 'maybe-dark') && !st.entities.user.observations.some((p) => p.id === obs2Obj.id), 'user rejects guessed preference without promoting it')

  // 7. A normal chat ending is not a delivery. Needs-report can be resumed on the same member.
  w2.completeTurn('我写完了，但没有调用上报工具'); await until(async () => (await world.state()).tasks[t2id]?.status === 'needs_report', 'plain chat end needs report'); st = await world.state(); ok(st.tasks[t2id].delivery === undefined, 'no fabricated delivery'); ok(st.inbox.some((m) => m.toSessionId === 'coord-2' && m.taskId === t2id && m.kind === 'question'), 'lead notified missing structured report')
  await rejects(() => world.tool('orch_manage', 'coord-2', { action: 'accept', taskId: t2id, note: 'x' }), /待验收|submitted/)
  await rejects(() => world.tool('orch_manage', 'coord-1', { action: 'accept', taskId: t2id, note: 'x' }), /找不到|无权|不属于|只有|不存在/)
  await world.tool('orch_manage', 'coord-2', { action: 'message', sessionId: w2id, message: '请补交结构化摘要并重新自测' }); await until(() => followups(w2).filter((x) => x.includes('补交结构化摘要')).length === 1 && w2.status === 'running', 'same member resumed for missing report'); st = await world.state(); equal(st.tasks[t2id].status, 'running', 'needs_report returned to running'); equal(st.tasks[t2id].sessionId, w2id, 'same worker')
  await sleep(30); let res2 = await world.tool('orch_report', w2id, { kind: 'result', message: '报表导出已完成，详见产物', artifacts: ['exports/report.csv'], verification: '核对总计一致', risks: '无已知问题' }); equal(res2.status, 'running', 'result is held until turn seal'); equal(res2.submission, 'awaiting-seal', 'submission pending seal'); equal(res2.verdict, 'pending', 'not self-accepted'); st = await world.state(); equal(st.tasks[t2id].status, 'running', 'still running until sealed'); ok(st.tasks[t2id].submissionPending, 'submission pending persisted'); await rejects(() => world.tool('orch_manage', 'coord-2', { action: 'accept', taskId: t2id, note: '过早验收' }), /封存|待验收|submitted/)
  await rejects(() => world.tool('orch_report', w2id, { kind: 'blocked', message: '试图改动 pending' }), /收妥|不能改变/); await rejects(() => world.tool('orch_report', w2id, { kind: 'progress', message: '试图改状态' }), /收妥|不能改变/)
  w2.completeTurn('已提交，等您验收'); await until(async () => (await world.state()).tasks[t2id]?.status === 'submitted', 'result sealed at turn end'); st = await world.state(); equal(st.tasks[t2id].status, 'submitted', 'persisted submitted'); ok(st.tasks[t2id].sealedAt, 'sealed timestamp recorded'); ok(st.tasks[t2id].delivery.summary.includes('报表导出已完成') && st.tasks[t2id].delivery.artifacts[0] === 'exports/report.csv', 'structured delivery kept'); ok(st.inbox.some((m) => m.taskId === t2id && m.kind === 'result' && m.toSessionId === 'coord-2'), 'lead notified after sealing')
  await rejects(() => world.tool('orch_report', w2id, { kind: 'blocked', message: '试图改动 pending' }), /待验收|不能改变/)
  await rejects(() => world.tool('orch_report', w2id, { kind: 'progress', message: '试图改状态' }), /待验收|不能改变/)
  let accepted2 = await world.tool('orch_manage', 'coord-2', { action: 'accept', taskId: t2id, note: '验收通过：数字一致' }); st = await world.state(); equal(st.tasks[t2id].status, 'completed', 'lead acceptance completes'); ok(st.tasks[t2id].review && st.tasks[t2id].review.note.includes('数字一致'), 'review note kept')
  await rejects(() => world.tool('orch_report', w2id, { kind: 'progress', message: '完成后不能再改' }), /已经验收完成|不能/)
  let idem = await world.tool('orch_report', w2id, { kind: 'result', message: '重复提交应幂等' }); ok(idem.idempotent && idem.status === 'completed', 'result idempotent after completion')
  { const rr = await world.req('POST', { action: 'retryTask', taskId: t2id }); equal(rr.status, 400, 'cannot retry completed task'); ok(/完成|不能|只允许|不可|已验收|正在执行/.test(rr.body.error), 'retry rejection reason: ' + rr.body.error); const rc = await world.req('POST', { action: 'cancelTask', taskId: t2id }); equal(rc.status, 400, 'cannot cancel completed task'); ok(/完成|不能|已验收|正在执行|已结束|已经结束/.test(rc.body.error), 'cancel rejection reason: ' + rc.body.error) }
  // 8. Acceptance is separate from delivery: reject keeps the same member, then accept rework.
  const w1FollowBefore = followups(w1).length
  let dres1 = await world.tool('orch_report', w1id, { kind: 'result', message: '首版实现完成，请验收', artifacts: ['src/payment.js'], verification: '单测 12/12 通过', risks: '尚未做边界压力测试' })
  equal(dres1.status, 'running', 'first delivery pending turn end'); equal(dres1.submission, 'awaiting-seal', 'first delivery awaiting seal'); equal(dres1.verdict, 'pending', 'pending first review')
  w1.completeTurn('首版已交付，等待验收'); await until(async () => (await world.state()).tasks[t1id]?.status === 'submitted', 'first delivery sealed')
  st = await world.state(); equal(st.tasks[t1id].status, 'submitted', 'normal turn end preserves submitted for review')
  await rejects(() => world.tool('orch_manage', 'coord-1', { action: 'reject', taskId: t1id, note: '   ' }), /不能为空|必填/)
  let rej = await world.tool('orch_manage', 'coord-1', { action: 'reject', taskId: t1id, note: '缺少重复回调与金额边界的验证，请补齐' })
  equal(rej.status, 'running', 'rejected work returns to running'); equal(rej.verdict, 'rejected', 'rejection recorded'); equal(rej.sameSessionId, w1id, 'same member session is retained')
  await until(() => followups(w1).filter((x) => x.includes('金额边界') && x.includes('同一会话继续返工')).length === 1, 'worker receives structured review feedback once')
  st = await world.state(); equal(st.tasks[t1id].status, 'running', 'rework persisted'); equal(st.tasks[t1id].review.verdict, 'rejected', 'rejection verdict kept'); ok(st.tasks[t1id].result === undefined && st.tasks[t1id].submittedAt === undefined, 'old submission cleared while reviewing')
  ok(followups(w1).length === w1FollowBefore + 1, 'no duplicate followup during reject')
  let dres2 = await world.tool('orch_report', w1id, { kind: 'result', message: '返工完成：补齐幂等与金额边界测试', artifacts: ['src/payment.js', 'tests/payment.test.js'], verification: '单测 21/21，重复回调已覆盖', risks: '无已知高风险' })
  equal(dres2.submission, 'awaiting-seal', 'rework resubmitted awaiting seal'); w1.completeTurn('已按反馈返工并重新提交'); await until(async () => (await world.state()).tasks[t1id]?.status === 'submitted', 'rework sealed')
  st = await world.state(); equal(st.tasks[t1id].delivery.summary.includes('返工完成'), true, 'new delivery replaces old summary'); ok(st.tasks[t1id].review && st.tasks[t1id].review.verdict === 'rejected', 'previous rejection stays attributed until accepted')
  let acc1 = await world.tool('orch_manage', 'coord-1', { action: 'accept', taskId: t1id, note: '复核通过，边界测试齐全' }); equal(acc1.status, 'completed', 'rework accepted'); equal(acc1.verdict, 'accepted', 'accepted verdict')
  st = await world.state(); ok(st.tasks[t1id].reviews.some((r) => r.verdict === 'rejected') && st.tasks[t1id].review.verdict === 'accepted', 'both review rounds preserved'); equal(w1id, st.tasks[t1id].sessionId, 'acceptance did not replace worker')

  // 9. Blocked worker asks the owning lead; a reply resumes the same live member.
  const w3FollowBefore = followups(w3).length
  let blocked = await world.tool('orch_report', w3id, { kind: 'question', message: '对账差异 0.02 元，需要确认舍入规则' }); equal(blocked.status, 'blocked', 'question marks task blocked')
  w3.completeTurn('需要项目负责确认舍入规则'); await sleep(80)
  st = await world.state(); equal(st.tasks[t3id].status, 'blocked', 'blocked preserved after idle'); ok(st.inbox.some((m) => m.toSessionId === 'coord-1' && m.taskId === t3id && m.kind === 'question' && m.text.includes('舍入规则')), 'lead receives compact question notification')
  ok(!st.inbox.some((m) => m.toSessionId === 'coord-2' && m.taskId === t3id), 'other project lead not notified')
  await rejects(() => world.tool('orch_manage', 'coord-2', { action: 'message', sessionId: w3id, message: '越权干预' }), /只能|自己|下属/)
  let resumed = await world.tool('orch_manage', 'coord-1', { action: 'message', sessionId: w3id, message: '按银行家舍入到分，并补差额说明' }); ok(resumed.ok, 'owner replies to blocked worker')
  await until(() => followups(w3).filter((x) => x.includes('银行家舍入')).length === 1 && w3.status === 'running', 'reply wakes same live worker')
  st = await world.state(); equal(st.tasks[t3id].status, 'running', 'blocked task resumed'); ok(st.tasks[t3id].blocker === undefined, 'old blocker cleared'); equal(st.tasks[t3id].sessionId, w3id, 'same member handles clarification'); ok(followups(w3).length === w3FollowBefore + 1, 'single followup for clarification')
  let dres3 = await world.tool('orch_report', w3id, { kind: 'result', message: '已按确认后的规则完成对账', artifacts: ['reports/reconcile.csv'], verification: '差异为 0.00 元', risks: '无' }); equal(dres3.submission, 'awaiting-seal', 'clarified work submitted for seal'); w3.completeTurn('已按确认规则完成对账'); await until(async () => (await world.state()).tasks[t3id]?.status === 'submitted', 'clarified delivery sealed')
  let acc3 = await world.tool('orch_manage', 'coord-1', { action: 'accept', taskId: t3id, note: '对账规则与结果核验通过' }); equal(acc3.status, 'completed', 'resumed task accepted')

  // 10. Explicit error report + trailing failed turn counts as ONE retry, not two; manual retry works after final failure.
  let d4 = await world.tool('orch_dispatch', 'coord-1', { projectId: p1.id, title: '失败重试验证', brief: '验证自动重试计数与人工恢复', roleRef: 'developer' }); const t4id = d4.taskId; const w4id = d4.sessionId; const w4 = world.agents.get(w4id)
  await until(() => followups(w4).filter((x) => x.includes(t4id)).length === 1 && w4.status === 'running', 'retry test task assigned')
  const assigned4 = () => followups(w4).filter((x) => x.includes(t4id) && x.includes('请执行任务')).length
  let er1 = await world.tool('orch_report', w4id, { kind: 'error', message: '上游临时超时' }); equal(er1.status, 'queued', 'reported error queues retry'); equal(er1.retries, 1, 'first error counts once')
  equal(assigned4(), 1, 'retry not re-entered while old turn still running')
  w4.completeTurn('', { error: '上游临时超时（同一回合的终止事件）' }); await until(async () => { const x = (await world.state()).tasks[t4id]; return x.status === 'running' && x.retries === 1 && assigned4() === 2 }, 'single retry survives trailing error event without double count')
  st = await world.state(); ok(!st.inbox.some((m) => m.taskId === t4id && m.kind === 'failure'), 'no final failure during transient attempts')
  let er2 = await world.tool('orch_report', w4id, { kind: 'error', message: '上游第二次临时超时' }); equal(er2.retries, 2, 'second error reaches configured retry limit'); equal(er2.status, 'queued', 'second automatic retry queued')
  w4.completeTurn('', { error: '第二次终止事件' }); await until(async () => { const x = (await world.state()).tasks[t4id]; return x.status === 'running' && x.retries === 2 && assigned4() === 3 }, 'second automatic retry started once')
  let er3 = await world.tool('orch_report', w4id, { kind: 'error', message: '上游持续错误' }); equal(er3.status, 'failed', 'third failure exhausts retries'); equal(er3.retries, 2, 'retry count capped at maxRetries')
  w4.completeTurn('', { error: '最终终止事件' }); await sleep(100)
  st = await world.state(); equal(st.tasks[t4id].status, 'failed', 'terminal failure remains after trailing error'); const failures4 = st.inbox.filter((m) => m.taskId === t4id && m.kind === 'failure'); equal(failures4.length, 1, 'exactly one final failure notification'); equal(failures4[0].toSessionId, 'coord-1', 'failure reaches owning lead only')
  ok(!st.tasks[t4id].error.includes('第二次终止事件') && st.tasks[t4id].error.includes('持续错误'), 'terminal failure reason is the explicit report')
  let manual = await world.tool('orch_manage', 'coord-1', { action: 'retry', taskId: t4id }); equal(manual.status, 'queued', 'lead manually retries failed task'); equal(manual.taskId, t4id, 'manual retry keeps same task')
  await until(async () => { const x = (await world.state()).tasks[t4id]; return x.status === 'running' && x.retries === 0 && assigned4() === 4 }, 'manual retry restarted with fresh attempt count')
  let ok4 = await world.tool('orch_report', w4id, { kind: 'result', message: '重试后执行成功', artifacts: ['dist/retry.txt'], verification: '自测通过', risks: '无' }); equal(ok4.submission, 'awaiting-seal', 'manual retry delivered awaiting seal'); w4.completeTurn('重试成功，已提交'); await until(async () => (await world.state()).tasks[t4id]?.status === 'submitted', 'manual retry delivery sealed')
  let acc4 = await world.tool('orch_manage', 'coord-1', { action: 'accept', taskId: t4id, note: '人工重试及交付核验通过' }); equal(acc4.status, 'completed', 'manual retry completed after acceptance')

  // 11. Cancellation keeps the task terminal even when the live model emits a late interrupted/error end.
  let d5 = await world.tool('orch_dispatch', 'coord-1', { projectId: p1.id, title: '取消路径验证', brief: '用于验证取消不会自动复活', roleRef: 'developer' }); const tcId = d5.taskId; const wcId = d5.sessionId; const wc = world.agents.get(wcId)
  await until(() => followups(wc).some((x) => x.includes(tcId)) && wc.status === 'running', 'cancel test task assigned')
  let cancelled = await world.tool('orch_manage', 'coord-1', { action: 'cancel', taskId: tcId }); equal(cancelled.status, 'cancelled', 'cancel returns terminal status'); ok(wc.cancels && wc.cancels.length === 1 && wc.cancels[0].kind === 'parent', 'running live member asked to cancel')
  await rejects(() => world.tool('orch_report', wcId, { kind: 'result', message: '取消后迟到交付', taskId: tcId }), /已取消/)
  wc.completeTurn('', { interrupted: true }); await sleep(120)
  st = await world.state(); equal(st.tasks[tcId].status, 'cancelled', 'late interrupted turn cannot revive cancelled task'); ok(!st.inbox.some((m) => m.taskId === tcId && m.kind === 'failure'), 'cancellation is not reported as failure')
  let rerunCancelled = await world.tool('orch_manage', 'coord-1', { action: 'retry', taskId: tcId }); equal(rerunCancelled.status, 'queued', 'explicit manual retry can restart a cancelled task')

  // Leave a started obligation across hot unload/restart.
  let d6 = await world.tool('orch_dispatch', 'coord-1', { projectId: p1.id, title: '重启续跑验证', brief: '服务重启后仍由原成员继续并等待验收', roleRef: 'reviewer' }); const t6id = d6.taskId; const w6id = d6.sessionId; const w6 = world.agents.get(w6id)
  await until(() => followups(w6).some((x) => x.includes(t6id) && x.includes('请执行任务')) && w6.status === 'running', 'pre-restart task assigned')
  ok(st.runtime.liveSessions.includes(w1id) || !world.agents.has(w1id), 'live session bookkeeping available before unload')

  // 12. Hot unload removes routes/tools/role guards and prompts; native sessions regain their original surface.
  world.unload()
  equal(world.registeredTools.size, 0, 'hot unload removes every orchestration tool'); equal(world.routes.size, 0, 'hot unload removes HTTP routes')
  for (const a of [c1, c2, genericA, genericB]) { equal(a.guards.length, 0, 'hot unload clears guards for ' + a.id); equal(a.restrictions.length, 0, 'hot unload clears restrictions for ' + a.id); ok(!a.sections.has('dsh-orchestrator.role') && !a.sections.has('dsh-orchestrator.entity'), 'hot unload clears prompt sections for ' + a.id) }
  ok(c1.prompt() === '' && genericA.prompt() === '', 'no orchestration instructions remain after unload'); ok(c1.guard('ops_bash') === undefined, 'former coordinator regains native tool surface immediately')

  // 13. v0.5: a fresh host instance marks the in-flight task interrupted (never auto-resumes/requeues); a confirmed explicit retry resumes the original member.
  world2 = new World(); world2.sessions = world.sessions; world2.workspaces = world.workspaces; world2.wsCount = world.wsCount; world2.load()
  await until(() => world2.registeredTools.has('orch_dispatch'), 'second host loads plugin')
  await until(async () => { const x = (await world2.state()).tasks[t6id]; return x && x.status === 'interrupted' && x.interruptedFrom === 'running' }, 'fresh host marks interrupted without auto restart')
  let ir = await world2.state(); ok(!world2.agents.get(w6id), 'interrupted task worker was not auto-resumed'); ok(ir.inbox.some((m) => m.taskId === t6id && m.kind === 'interrupted'), 'lead notified to confirm interruption')
  await rejects(() => world2.tool('orch_manage', 'coord-1', { action: 'retry', taskId: t6id }), /confirm/)
  await until(() => world2.agents.get('coord-1'), 'coordinator restored')
  let rr = await world2.tool('orch_manage', 'coord-1', { action: 'retry', taskId: t6id, confirm: true }); equal(rr.status, 'queued', 'explicit confirmed retry requeues')
  await until(async () => { const x = (await world2.state()).tasks[t6id]; const a = world2.agents.get(w6id); return x && x.status === 'running' && a && a.status === 'running' && followups(a).some((m) => m.includes(t6id) && m.includes('请执行任务')) }, 'confirmed retry resumes original task')
  let r2 = await world2.state(); equal(r2.main?.id || r2.runtime.main.id, main.id, 'main workspace persisted'); equal(r2.tasks[t6id].sessionId, w6id, 'restart reused original session id not replacement'); equal(r2.tasks[t1id].status, 'completed', 'completed projects and reviews persisted'); ok(r2.entities.user.preferences.some((p) => p.key === 'reply-tone'), 'confirmed user preferences persisted'); ok(r2.profiles || r2.entities, 'entity profiles available after reload')
  let w6b = world2.agents.get(w6id); ok(w6b.guard('orch_dispatch') && /角色权限拒绝/.test(w6b.guard('orch_dispatch')), 'resumed member reacquires its role guard'); ok(w6b.prompt().includes('SHARED-ROLE') || w6b.prompt().includes('ROLE-LESSON') || w6b.prompt().includes('通用实体档案') || w6b.prompt().includes('职责'), 'resumed member reacquires layered profile context')
  let post = await world2.tool('orch_report', w6id, { kind: 'result', message: '重启后继续执行并完成交付', artifacts: ['verification/restart.txt'], verification: '恢复后写入成功', risks: '无' }); equal(post.submission, 'awaiting-seal', 'resumed member delivers awaiting seal after restart'); w6b.completeTurn('已恢复并提交交付'); await until(async () => (await world2.state()).tasks[t6id]?.status === 'submitted', 'post-restart delivery sealed')
  let ac6 = await world2.tool('orch_manage', 'coord-1', { action: 'accept', taskId: t6id, note: '重启恢复验收通过' }).catch(async (e) => { world2.spawnNative('coord-1'); await until(() => world2.agents.get('coord-1')?.guards.length, 'coordinator restored'); return world2.tool('orch_manage', 'coord-1', { action: 'accept', taskId: t6id, note: '重启恢复验收通过' }) }); equal(ac6.status, 'completed', 'delivery after restart accepted')
  world2.unload(); ok(world2.registeredTools.size === 0, 'second unload clean')

} catch (e) {
  console.error(e.stack || e)
  process.exitCode = 1
} finally {
  try { world2?.unload(); world?.unload(); fs.rmSync(base, { recursive: true, force: true }) } catch {}
}
if (!process.exitCode) console.log('v0.3 integration OK — ' + passed + ' assertions (delivery, governance, lifecycle, persistence)')
