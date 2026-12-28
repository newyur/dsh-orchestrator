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
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-orchestrator-v08-'))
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
    this.archived = new Set()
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
      workspaceRegistry: { create: async (dir, title) => world.createWorkspace(dir, title), get: (id) => world.workspaces.get(id), list: () => Array.from(world.workspaces.values()), get archivedSessionIds() { return Array.from(world.archived) } },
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
  emitInbox(agent,target,start,removedCount,inserted,outcome) { const s=agent.session; s.events.push({seq:s.events.length,type:'agent/inbox/spliced',data:{target,start,...(removedCount ? {removedCount}:{}),inserted: inserted.map(m=>typeof m==='string'?{id:m}:m),...(outcome?{outcome}:{})}}); s.seq=s.events.length; }
  claim(agent,target,id,outcome) { const q=agent[target==='next-step'?'pendingStep':'pendingTurn']; const ix=q.indexOf(id); assert.ok(ix>=0,'claim missing pending '+id); q.splice(ix,1); this.emitInbox(agent,target,ix,1,[],outcome); }
  emit(event, payload) { for (const fn of Array.from(this.listeners.get(event) || [])) fn(payload) }
  ensureSession(id, opts = {}) {
    if (!this.sessions.has(id)) this.sessions.set(id, { id, seq: 0, events: (opts.events || []).map((e, i) => ({ seq: i, ...e })), header: { title: id, agentPreset: opts.preset || 'ptc' }, model: opts.model ? { ...opts.model } : undefined })
    const s = this.sessions.get(id); s.seq = s.events.length; return s
  }
  newAgent(session, selected) { return new MockAgent(this, session, selected) }
  activate(agent) { this.agents.set(agent.id, agent); this.emit('agent/created', { agent }) }
  spawnNative(id, opts = {}) { const a = this.newAgent(this.ensureSession(id, opts)); this.activate(a); return a }
  createWorkspace(dir, title) {
    const ws = { id: 'ws-' + (++this.wsCount), title: title || path.basename(dir), path: dir, sessionIds: [], setTitle(t) { this.title = t }, attachSession(id) { if (!this.sessionIds.includes(id)) this.sessionIds.push(id) }, detachSession(id) { const i = this.sessionIds.indexOf(id); if (i >= 0) this.sessionIds.splice(i, 1) } }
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
  load(dir) { apply(this.ctx, { dataDir: dir || path.join(base, 'data') }); return this }
  async getPage(kind, query) { const route = this.routes.get('/api/dsh-orchestrator/' + kind); assert.ok(route, 'missing page route ' + kind); let status; let out; const req = { method: 'GET', url: '/api/dsh-orchestrator/' + kind + (query ? '?' + query : ''), headers: { host: 'localhost' } }; const res = { writeHead(s) { status = s }, end(b) { out = JSON.parse(Buffer.from(b).toString('utf8')) } }; await route(req, res); return { status, body: out } }
  async loadAt(dir) { const mod = await import('../index.js'); mod.apply(this.ctx,{dataDir:dir}); return this }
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
  followup(message) { if (this.disposed) throw new Error('agent disposed'); this.followups.push(message); if (!this.pendingTurn) { this.pendingTurn=[]; this.pendingStep=[]; this.steerCalls=[]; } this.pendingTurn.push(message.id); this.world.emitInbox(this,'next-turn',0,[],[message]); this.status = 'running' }
  steer(message) { if (this.disposed) throw new Error('agent disposed'); if (!this.pendingTurn) { this.pendingTurn=[]; this.pendingStep=[]; this.steerCalls=[]; } this.steerCalls.push(message); this.pendingStep.push(message.id); this.world.emitInbox(this,'next-step',0,[],[message]); }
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


// ===================== v0.5 helpers =====================
const P=()=>({model:{provider:'mock',model:'m1',high:'high',low:'low',defaultEffort:'high',avoid:['bad'],fallback:'only-if-unavailable'},presets:{coordinator:'standard',worker:'ptc'}})
const txt=(m)=>m.content.filter(x=>x.type==='text').map(x=>x.text).join('')
const inbox=(st,pred)=>st.inbox.filter(pred)
const readState=(dir)=>JSON.parse(fs.readFileSync(path.join(dir,'state.json'),'utf8'))
const writeState=(dir,obj)=>fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify(obj,null,2),'utf8')

async function freshWorld(name) {
  const instanceDir=path.join(base,name); fs.mkdirSync(instanceDir,{recursive:true})
  const dataDir=path.join(instanceDir,'data')
  const world=new World(); const main=world.createWorkspace(path.join(instanceDir,'main'),name+'主区')
  world.load(dataDir)
  await until(()=>world.registeredTools.has('orch_inspect'),name+' loaded')
  await world.action('saveOnboarding',{preference:P()})
  await world.action('setMain',{workspaceId:main.id})
  const coord=world.spawnNative('coord-'+name); main.attachSession(coord.id)
  await until(async()=>(await world.state()).sessions[coord.id]?.kind==='coordinator'&&coord.guards.length,name+' coordinator')
  return {world,dataDir,main,coord,dir:instanceDir}
}
const mkProject=async(world,coord,title)=>(await world.tool('orch_project',coord.id,{action:'create',title,brief:'测试项目',acceptance:'有证据'})).project
const queueTask=async(world,coord,projectId,title,extra={})=>{
  const d=await world.tool('orch_dispatch',coord.id,{projectId,title,brief:'完成任务并交付',roleRef:'developer',...extra})
  const worker=await until(()=>world.agents.get(d.sessionId),'worker live '+title)
  return {taskId:d.taskId,sessionId:d.sessionId,workspaceId:d.workspaceId,worker}
}
async function ackAssigned(world,worker,taskId){
  const assigned=await until(async()=>{const s=await world.state();return inbox(s,m=>m.taskId===taskId&&m.kind==='assigned'&&m.messageId)[0]},'assigned delivered '+taskId)
  world.claim(worker,assigned.mode==='steer'?'next-step':'next-turn',assigned.messageId)
  await until(async()=>inbox(await world.state(),m=>m.id===assigned.id&&m.acknowledgedAt).length,'assigned ack '+taskId)
  return assigned
}
async function dispatchTask(world,coord,projectId,title,extra={}){
  const t=await queueTask(world,coord,projectId,title,extra)
  await ackAssigned(world,t.worker,t.taskId)
  return t
}
async function finishTask(world,coord,worker,taskId,message='完成',extra={}){
  await world.tool('orch_report',worker.id,{kind:'result',message,artifacts:extra.artifacts||['artifact.txt'],verification:'自检通过',risks:'无',...extra})
  worker.completeTurn('已提交')
  await until(async()=>{const s=await world.state();return s.tasks[taskId].status==='submitted'&&s.tasks[taskId].sealedAt},'sealed '+taskId)
}
function nativeClaim(world,agent,target,id){
  const key=target==='next-step'?'pendingStep':'pendingTurn'
  agent[key]=agent[key]||[]
  if(!agent[key].includes(id)) agent[key].push(id)
  world.claim(agent,target,id)
}

// ===================== v0.6 helpers =====================
async function actionFails(world, action, payload, pattern) {
  const r = await world.req('POST', Object.assign({ action }, payload))
  equal(r.status, 400, action + ' rejected')
  ok(r.body && r.body.error && pattern.test(String(r.body.error)), 'error matches ' + pattern + ': ' + (r.body && r.body.error))
  return r.body.error
}
const wsArtifact = (st, t) => { const ws = st.workspaces[t.workspaceId]; if (ws && ws.diskPath) { fs.mkdirSync(ws.diskPath, { recursive: true }); fs.writeFileSync(path.join(ws.diskPath, 'artifact.txt'), 'done-' + t.taskId) } }

// ===================== v0.7: orch_ask_user =====================
const openQs = (st) => Object.values(st.userQuestions || {}).filter((q) => q.status === 'open')
const msgText = (m) => (m && m.content ? m.content.map((c) => c.text || '').join('') : '')


// ============================ v0.8 AI 项目指挥台 ============================
import { deriveProjectSignal, taskWaitCategory, PROJECT_STATE_LABELS, TEAM_STATE_LABELS } from '../index.js'

const ROLES = { developer: { label: '研发员' }, dispatcher: { label: '总控' }, tester: { label: '测试员' } }
const SP = (o) => Object.assign({ id: 'p1', title: '项目甲', status: 'open', ownerSessionId: 'owner', updatedAt: '2026-01-01T00:00:00.000Z' }, o || {})
const TK = (id, o) => Object.assign({ id, projectId: 'p1', title: '任务' + id, status: 'running', sessionId: 's-' + id, assigneeName: '成员' + id, roleRef: 'developer', seat: 1, updatedAt: '2026-01-02T00:00:00.000Z' }, o || {})
const SIG = (p, tasks, sessions, qs, props) => deriveProjectSignal(p, tasks || [], sessions || {}, ROLES, qs || [], props || [])
const OWNER = { owner: { name: '总控', roleLabel: '负责人' } }

function testV08Pure() {
  // ---- 顶层状态优先级 ----
  equal(PROJECT_STATE_LABELS.awaiting_user, '等你决定', 'label awaiting_user')
  equal(PROJECT_STATE_LABELS.error, '异常', 'label error')
  equal(PROJECT_STATE_LABELS.paused, '已暂停', 'label paused')
  equal(PROJECT_STATE_LABELS.active, '推进中', 'label active')
  equal(PROJECT_STATE_LABELS.lead_idle, '待负责人推进', 'label lead_idle')
  equal(PROJECT_STATE_LABELS.done, '已完成', 'label done')
  equal(PROJECT_STATE_LABELS.cancelled, '已取消', 'label cancelled')

  let s = SIG(SP(), [], OWNER)
  equal(s.state, 'lead_idle', '无在途任务 → 待负责人推进')
  equal(s.stateLabel, '待负责人推进', 'lead_idle label')
  equal(s.stuck.kind, 'lead_idle', 'stuck lead_idle')
  equal(s.activeCount, 0, 'activeCount 0')
  equal(s.team.length, 0, 'team empty')
  equal(s.owner.name, '总控', 'owner name from session')
  equal(s.owner.found, true, 'owner found')
  equal(s.owner.roleLabel, '负责人', 'owner roleLabel from session')

  equal(SIG(SP({ status: 'done' }), [], OWNER).state, 'done', '无任务 done → done')
  equal(SIG(SP({ status: 'done' }), [], OWNER).stuck.kind, 'done', 'stuck done')
  equal(SIG(SP({ status: 'cancelled' }), [], OWNER).state, 'cancelled', '无任务 cancelled → cancelled')
  equal(SIG(SP({ status: 'cancelled' }), [], OWNER).stuck.kind, 'cancelled', 'stuck cancelled')
  equal(SIG(SP({ status: 'in_progress' }), [], OWNER).state, 'lead_idle', 'in_progress 但无在途任务 → 待负责人推进')

  equal(SIG(SP(), [TK('r1')], OWNER).state, 'active', 'running → active')
  equal(SIG(SP(), [TK('q1', { status: 'queued' })], OWNER).state, 'active', 'queued → active')
  equal(SIG(SP(), [TK('w1', { status: 'waiting' })], OWNER).state, 'active', 'waiting → active')
  equal(SIG(SP({ status: 'paused' }), [TK('r1')], OWNER).state, 'paused', 'paused > active')
  equal(SIG(SP({ status: 'paused' }), [TK('r1', { status: 'interrupted' })], OWNER).state, 'error', 'error > paused')
  equal(SIG(SP({ status: 'paused' }), [TK('r1', { status: 'failed' })], OWNER).state, 'error', 'failed → error > paused')
  equal(SIG(SP({ status: 'done' }), [TK('r1')], OWNER).state, 'active', 'active > done')
  equal(SIG(SP({ status: 'paused' }), [TK('b1', { status: 'blocked' })], OWNER).state, 'paused', 'paused > blocked(lead_idle)')
  equal(SIG(SP(), [TK('b1', { status: 'blocked' })], OWNER).state, 'lead_idle', '只有 blocked → 待负责人推进')
  equal(SIG(SP(), [TK('b1', { status: 'blocked' })], OWNER).waiting.owner, 1, 'blocked 计入 waiting.owner')
  equal(SIG(SP(), [TK('d1', { status: 'completed' })], OWNER).state, 'lead_idle', '只有 completed → 待负责人推进')

  const q = { id: 'q', projectId: 'p1', question: '先做 A 还是 B？', status: 'open' }
  equal(SIG(SP({ status: 'paused' }), [TK('i1', { status: 'interrupted' })], OWNER, [q]).state, 'awaiting_user', 'question > error/paused')
  equal(SIG(SP(), [TK('r1')], OWNER, [q]).state, 'awaiting_user', 'question > active')
  equal(SIG(SP(), [], OWNER, [q]).waiting.question, 1, 'open question counted')
  equal(SIG(SP(), [], OWNER, [q]).stuck.kind, 'question', 'stuck question')
  ok(SIG(SP(), [], OWNER, [q]).stuck.text.includes('先做 A 还是 B'), 'stuck question text')
  equal(SIG(SP(), [], OWNER, [Object.assign({}, q, { status: 'answered' })]).waiting.question, 0, 'answered question not counted')
  equal(SIG(SP(), [], OWNER, [q, { id: 'q2', projectId: 'p2', question: '别的项目' , status: 'open' }]).waiting.question, 1, 'question 按项目隔离')
  const prop = { id: 'pr', projectId: 'p1', status: 'pending', name: '游戏数值平衡' }
  equal(SIG(SP(), [], OWNER, [], [prop]).state, 'awaiting_user', 'pending proposal → awaiting_user')
  equal(SIG(SP(), [], OWNER, [], [prop]).waiting.proposal, 1, 'pending proposal counted')
  equal(SIG(SP(), [], OWNER, [], [prop]).stuck.kind, 'proposal', 'stuck proposal')
  equal(SIG(SP(), [], OWNER, [], [Object.assign({}, prop, { status: 'approved' })]).state, 'lead_idle', 'approved proposal not counted')

  // ---- taskWaitCategory ----
  const lostSet = new Set(['s-lost'])
  equal(taskWaitCategory(null), null, 'null task')
  equal(taskWaitCategory({ status: 'running' }, lostSet), 'running', 'cat running')
  equal(taskWaitCategory({ status: 'queued' }, lostSet), 'queued', 'cat queued')
  equal(taskWaitCategory({ status: 'waiting' }, lostSet), 'dependency', 'cat waiting→dependency')
  equal(taskWaitCategory({ status: 'submitted' }, lostSet), 'review', 'cat submitted→review')
  equal(taskWaitCategory({ status: 'blocked' }, lostSet), 'owner', 'cat blocked→owner')
  equal(taskWaitCategory({ status: 'needs_report' }, lostSet), 'owner', 'cat needs_report→owner')
  equal(taskWaitCategory({ status: 'interrupted' }, lostSet), 'interrupt', 'cat interrupted→interrupt')
  equal(taskWaitCategory({ status: 'completed' }, lostSet), null, 'completed 无等待')
  equal(taskWaitCategory({ status: 'failed' }, lostSet), null, 'failed 不计 category')
  equal(taskWaitCategory({ status: 'cancelled' }, lostSet), null, 'cancelled 无等待')
  equal(taskWaitCategory({ status: 'running', sessionId: 's-lost' }, lostSet), 'lost', 'running + 失联会话 → lost')
  equal(taskWaitCategory({ status: 'queued', sessionId: 's-lost' }, lostSet), 'lost', 'queued + 失联会话 → lost')
  equal(taskWaitCategory({ status: 'running', lostBlocked: true, sessionId: 's-x' }, lostSet), 'lost', 'lostBlocked → lost')
  equal(taskWaitCategory({ status: 'completed', lostBlocked: true, sessionId: 's-x' }, lostSet), 'lost', 'lostBlocked 显式标记优先')
  equal(taskWaitCategory({ status: 'submitted', sessionId: 's-lost' }, lostSet), 'review', '已封存 submitted 不因会话失联变 lost')
  equal(taskWaitCategory({ status: 'interrupted', sessionId: 's-lost' }, lostSet), 'interrupt', 'interrupt 优先于 lost')

  // ---- 等待计数矩阵 ----
  const sessions = Object.assign({ 's-lost': { id: 's-lost', lost: true }, 's-x': { id: 's-x' } }, OWNER)
  const matrixTasks = [
    TK('r1'), TK('r2', { sessionId: 's-r2' }),
    TK('q1', { status: 'queued' }),
    TK('w1', { status: 'waiting' }),
    TK('sub1', { status: 'submitted' }),
    TK('b1', { status: 'blocked' }),
    TK('nr1', { status: 'needs_report' }),
    TK('i1', { status: 'interrupted' }),
    TK('lost1', { status: 'running', sessionId: 's-lost' }),
    TK('lost2', { status: 'queued', sessionId: 's-x', lostBlocked: true }),
    TK('f1', { status: 'failed' }),
    TK('c1', { status: 'completed' }),
    TK('cx', { status: 'cancelled' }),
    TK('other', { projectId: 'p2' }),
  ]
  const w = SIG(SP(), matrixTasks, sessions).waiting
  equal(w.running, 2, 'waiting.running')
  equal(w.queued, 1, 'waiting.queued')
  equal(w.dependency, 1, 'waiting.dependency')
  equal(w.review, 1, 'waiting.review')
  equal(w.owner, 2, 'waiting.owner (blocked+needs_report)')
  equal(w.interrupt, 1, 'waiting.interrupt')
  equal(w.lost, 2, 'waiting.lost')
  equal(w.failed, 1, 'waiting.failed')
  equal(w.question, 0, 'waiting.question 0')
  equal(w.proposal, 0, 'waiting.proposal 0')
  const sm = SIG(SP(), matrixTasks, sessions)
  equal(sm.state, 'error', 'lost/interrupt/failed → error')
  equal(sm.stuck.kind, 'lost', 'stuck 优先 lost')
  equal(sm.activeCount, 4, 'activeCount = running+queued+dependency')
  equal(sm.waiting.running + sm.waiting.queued + sm.waiting.dependency + sm.waiting.review + sm.waiting.owner + sm.waiting.interrupt + sm.waiting.lost + sm.waiting.failed, 11, '在途任务分类合计（不含 completed/cancelled）')

  // ---- stuck 文案顺序 ----
  const stuckOf = (p, tasks, ses, qs, props) => SIG(p, tasks, ses, qs, props).stuck
  equal(stuckOf(SP({ status: 'paused' }), [TK('r1')], OWNER).kind, 'paused', 'stuck paused')
  equal(stuckOf(SP(), [TK('i1', { status: 'interrupted' }), TK('f1', { status: 'failed' })], OWNER).kind, 'interrupt', 'stuck interrupt > failed')
  equal(stuckOf(SP(), [TK('f1', { status: 'failed' })], OWNER).kind, 'failed', 'stuck failed')
  equal(stuckOf(SP(), [TK('sub1', { status: 'submitted' }), TK('b1', { status: 'blocked' })], OWNER).kind, 'review', 'stuck review > owner')
  ok(stuckOf(SP(), [TK('sub1', { status: 'submitted', title: '完成登录页' })], OWNER).text.includes('完成登录页'), 'stuck review text')
  ok(stuckOf(SP(), [TK('sub1', { status: 'submitted' })], OWNER).text.includes('验收'), 'stuck review 人话：验收')
  equal(stuckOf(SP(), [TK('b1', { status: 'blocked' })], OWNER).kind, 'owner', 'stuck owner')
  equal(stuckOf(SP(), [TK('b1', { status: 'needs_report' })], OWNER).kind, 'owner', 'needs_report → stuck owner')
  const stRun = stuckOf(SP(), [TK('r1', { assigneeName: '张三', title: '实现接口' })], OWNER)
  equal(stRun.kind, 'running', 'stuck running')
  ok(stRun.text.includes('张三') && stRun.text.includes('实现接口'), 'stuck running 人话：成员+任务')
  equal(stuckOf(SP(), [TK('q1', { status: 'queued', title: '排队任务' })], OWNER).kind, 'queued', 'stuck queued')
  ok(stuckOf(SP(), [TK('q1', { status: 'queued' })], OWNER).text.includes('并发'), 'stuck queued 人话：并发名额')
  equal(stuckOf(SP(), [TK('w1', { status: 'waiting', title: '依赖任务' })], OWNER).kind, 'dependency', 'stuck dependency')
  ok(stuckOf(SP(), [TK('w1', { status: 'waiting', title: '依赖任务' })], OWNER).text.includes('前置任务'), 'stuck dependency 人话：前置任务')

  // ---- 团队聚合 ----
  const ses2 = {
    's-A': { id: 's-A', name: '张三', roleLabel: '研发员', seat: 1 },
    's-B': { id: 's-B', name: '李四', roleLabel: '测试员', seat: 1 },
    's-D': { id: 's-D', name: '赵六', roleLabel: '测试员', specialtyLabel: 'QA 专长' },
  }
  const teamTasks = [
    TK('a1', { sessionId: 's-A', assigneeName: '张三', updatedAt: '2026-01-03T10:00:00.000Z' }),
    TK('a2', { sessionId: 's-A', assigneeName: '张三', status: 'submitted', updatedAt: '2026-01-03T09:00:00.000Z' }),
    TK('c2', { sessionId: undefined, assigneeName: '王五', seat: 2, updatedAt: '2026-01-03T11:00:00.000Z' }),
    TK('c1', { sessionId: undefined, assigneeName: '王五', seat: 1, status: 'waiting', updatedAt: '2026-01-03T08:00:00.000Z' }),
    TK('b1', { sessionId: 's-B', assigneeName: '李四', status: 'blocked', roleRef: 'tester' }),
    TK('d1', { sessionId: 's-D', assigneeName: undefined, roleRef: 'tester', title: '跑回归' }),
    TK('e1', { sessionId: 's-E', assigneeName: '路人', status: 'completed' }),
    TK('f1', { sessionId: 's-F', assigneeName: '失败者', status: 'failed' }),
  ]
  const tm = SIG(SP(), teamTasks, ses2)
  // v0.9：已完成/失败任务的成员仍属于项目已分配专家，以「待命」保留在团队中（不再是 0 人）
  equal(tm.team.length, 7, 'team 聚合：活跃成员去重 + 已完成/失败成员以待命保留')
  const zhang = tm.team.find((m) => m.name === '张三')
  equal(zhang.taskCount, 2, '张三同会话两任务合并 taskCount=2')
  equal(zhang.state, 'running', '合并后取最高优先级状态 running > submitted')
  equal(zhang.taskId, 'a1', '合并后展示最高优先级任务')
  equal(zhang.taskTitle, '任务a1', 'taskTitle 字段')
  equal(zhang.stateLabel, TEAM_STATE_LABELS.running, 'stateLabel running')
  equal(zhang.category, 'running', 'category running')
  equal(zhang.roleLabel, '研发员', 'roleLabel from session')
  equal(zhang.seat, 1, 'seat')
  const wang1 = tm.team.find((m) => m.name === '王五' && m.seat === 1)
  const wang2 = tm.team.find((m) => m.name === '王五' && m.seat === 2)
  ok(wang1 && wang2 && wang1.key !== wang2.key, '无 sessionId 时按 name+role+seat 区分成员')
  equal(wang1.stateLabel, '等前置任务', '王五 seat1 waiting 状态')
  equal(wang2.stateLabel, '执行中', '王五 seat2 running 状态')
  const zhao = tm.team.find((m) => m.sessionId === 's-D')
  equal(zhao.name, '赵六', 'assigneeName 缺失时取会话名')
  equal(zhao.specialtyLabel, 'QA 专长', 'specialtyLabel 透传')
  equal(zhao.roleLabel, '测试员', 'roleLabel from session')
  const lu = tm.team.find((m) => m.name === '路人'); const failer = tm.team.find((m) => m.name === '失败者')
  ok(lu && lu.state === 'idle' && lu.stateLabel === TEAM_STATE_LABELS.idle, '已完成任务成员以待命保留')
  ok(failer && failer.state === 'idle', '失败任务成员以待命保留')
  ok(!lu.taskId && lu.lastTaskTitle, '待命成员不占活跃任务，但保留最近任务摘要')
  equal(tm.team[0].name, '王五', '排序：running 状态中 updatedAt 最新在前')
  equal(tm.team[0].updatedAt, '2026-01-03T11:00:00.000Z', '排序 updatedAt')
  equal(tm.team[tm.team.length - 1].state, 'idle', '排序：待命（idle）排在最后')
  for (const m of tm.team) { ok(m.lastActivityAt === null || typeof m.lastActivityAt === 'string', 'lastActivityAt 类型'); ok(typeof m.progress === 'string', 'progress 摘要字段') }
  const longTitle = '长'.repeat(120) + '尾巴'
  const clip = SIG(SP(), [TK('L1', { sessionId: 's-L', assigneeName: '长名', title: longTitle, lastProgress: '进'.repeat(150) })], ses2)
  equal(clip.team[0].taskTitle.length, 81, 'taskTitle 截断到 80 字符+省略号')
  equal(clip.team[0].taskTitle[80], '…', 'taskTitle 省略号')
  equal(clip.team[0].progress, '进'.repeat(100) + '…', 'progress 截断 100')

  // ---- owner 缺省 ----
  equal(SIG(SP({ ownerSessionId: undefined }), [], OWNER).owner, null, '未指定负责会话 owner=null')
  const noRec = SIG(SP({ ownerSessionId: 'ghost' }), [], {})
  equal(noRec.owner.name, '未指定负责会话', '负责人会话不存在时占位名')
  equal(noRec.owner.found, false, 'owner.found=false')
  equal(noRec.owner.roleLabel, '总控', '无会话时 roleLabel 回退到 roles.dispatcher.label')

  // ---- 最近活动 / 最新完成 ----
  const act = SIG(SP({ updatedAt: '2026-01-01T00:00:00.000Z' }), [
    TK('act1', { updatedAt: '2026-01-05T00:00:00.000Z', activity: { lastActivityAt: '2026-02-01T00:00:00.000Z' } }),
    TK('dn1', { status: 'completed', completedAt: '2026-01-20T00:00:00.000Z', title: '旧完成' }),
    TK('dn2', { status: 'completed', completedAt: '2026-01-25T00:00:00.000Z', title: '新完成' }),
  ], Object.assign({ owner: { name: '总控', roleLabel: '负责人', lastUpdateAt: '2026-01-15T00:00:00.000Z' } }))
  equal(act.lastActivityAt, '2026-02-01T00:00:00.000Z', 'lastActivityAt 取最大活动时间')
  equal(act.latestDone.taskId, 'dn2', 'latestDone 取最近 completed')
  equal(act.latestDone.title, '新完成', 'latestDone title')
  equal(act.latestDone.completedAt, '2026-01-25T00:00:00.000Z', 'latestDone.completedAt')
  const onlyTaskTimes = SIG(SP({ updatedAt: '2026-01-01T00:00:00.000Z' }), [TK('t', { updatedAt: '2026-01-09T00:00:00.000Z' })], {})
  equal(onlyTaskTimes.lastActivityAt, '2026-01-09T00:00:00.000Z', 'lastActivityAt 回退到任务 updatedAt')
  equal(onlyTaskTimes.latestDone, null, '无 completed 时 latestDone=null')
  equal(SIG(SP({ updatedAt: '2026-01-01T00:00:00.000Z' }), [], {}).lastActivityAt, '2026-01-01T00:00:00.000Z', 'lastActivityAt 回退到项目 updatedAt')
  console.log('test-v08 pure passed, assertions:', passed)
}

async function testV08World() {
  const { world, coord, dataDir } = await freshWorld('v08w')
  const sum = async () => { const r = await world.getPage('summary'); equal(r.status, 200, 'summary GET 200'); ok(r.body && r.body.ok, 'summary ok'); return r.body.data }
  const proj = await mkProject(world, coord, '指挥台演示项目')

  let sp = (await sum()).projects[proj.id]
  equal(sp.state, 'lead_idle', 'summary: 新项目待负责人推进')
  equal(sp.stateLabel, '待负责人推进', 'summary: stateLabel')
  equal(sp.stuck.kind, 'lead_idle', 'summary: stuck lead_idle')
  equal(sp.owner.sessionId, coord.id, 'summary: owner.sessionId = 负责会话')
  equal(sp.owner.found, true, 'summary: owner.found')
  ok(typeof sp.owner.name === 'string' && sp.owner.name.length > 0, 'summary: owner.name')
  ok(typeof sp.owner.roleLabel === 'string' && sp.owner.roleLabel.length > 0, 'summary: owner.roleLabel')
  equal(Array.isArray(sp.team), true, 'summary: team 数组')
  equal(sp.team.length, 0, 'summary: 无成员')
  equal(Array.isArray(sp.tasks), false, 'summary: 不携带 tasks 大数组')
  equal('memory' in sp, false, 'summary: 不携带项目记忆')
  ok(sp.waiting && typeof sp.waiting === 'object', 'summary: waiting 对象')
  equal(sp.activeCount, 0, 'summary: activeCount 0')

  // 派活 → 成员执行中
  const t1 = await dispatchTask(world, coord, proj.id, '实现接口契约')
  sp = (await sum()).projects[proj.id]
  equal(sp.state, 'active', '派活后 summary active')
  equal(sp.stateLabel, '推进中', '派活后 label 推进中')
  equal(sp.waiting.running, 1, 'summary waiting.running=1')
  equal(sp.activeCount, 1, 'summary activeCount=1')
  equal(sp.team.length, 1, 'summary team 1 名成员')
  const m1 = sp.team[0]
  equal(m1.state, 'running', '团队成员 running')
  equal(m1.taskId, t1.taskId, '成员当前任务 id')
  equal(m1.taskTitle, '实现接口契约', '成员当前任务标题')
  ok(typeof m1.name === 'string' && m1.name.length > 0, '成员名')
  ok(typeof m1.roleLabel === 'string', '成员角色 label')
  ok(m1.updatedAt, '成员 updatedAt')
  equal(sp.stuck.kind, 'running', 'summary stuck running')
  ok(sp.stuck.text.includes('实现接口契约'), 'stuck 文案带任务名')
  equal(sp.latestDone, null, 'summary 尚无完成项')

  // project detail 含任务（紧凑字段）
  const detail = (await world.getPage('project', 'id=' + encodeURIComponent(proj.id))).body
  ok(detail.ok, 'project detail ok')
  const dp = detail.data.project
  equal(Array.isArray(dp.tasks), true, 'detail.tasks 数组')
  equal(dp.tasks.length, 1, 'detail.tasks 长度 1')
  equal(dp.tasks[0].id, t1.taskId, 'detail.tasks[0].id')
  equal(dp.tasks[0].status, 'running', 'detail.tasks[0].status')
  equal(dp.tasks[0].title, '实现接口契约', 'detail.tasks[0].title')
  equal(dp.state, 'active', 'detail.signal.state')
  equal(dp.waiting.running, 1, 'detail.signal.waiting.running')
  equal(dp.team.length, 1, 'detail.signal.team')
  equal(Array.isArray(dp.memory), true, 'detail.memory 数组')
  equal('brief' in dp, true, 'detail 保留 brief')
  equal(typeof dp.tasks[0].submitted, 'undefined', '非 submitted 任务不携带 submitted 载荷')

  // 档盘：worker 报 blocked → 等负责人处理
  await world.tool('orch_report', t1.worker.id, { kind: 'blocked', message: '缺接口文档，无法继续' })
  t1.worker.completeTurn('报告阻塞')
  await until(async () => (await world.state()).tasks[t1.taskId].status === 'blocked', 'task blocked')
  sp = (await sum()).projects[proj.id]
  equal(sp.waiting.owner, 1, 'blocked 计入 waiting.owner')
  equal(sp.waiting.running, 0, 'blocked 不再计 running')
  equal(sp.state, 'lead_idle', '只有 blocked → 待负责人推进')
  equal(sp.stuck.kind, 'owner', 'stuck owner')
  equal(sp.team[0].state, 'blocked', '成员 state blocked')
  equal(sp.team[0].stateLabel, TEAM_STATE_LABELS.blocked, '成员 stateLabel 待指示')
  equal(sp.activeCount, 0, 'blocked 不算在途执行')

  // 等你决定：负责会话登记用户问题
  await world.tool('orch_ask_user', coord.id, { projectId: proj.id, question: '先做 A 方案还是 B 方案？', context: '影响接口契约' })
  sp = (await sum()).projects[proj.id]
  equal(sp.state, 'awaiting_user', 'open question → awaiting_user')
  equal(sp.stateLabel, '等你决定', '等你决定 label')
  equal(sp.waiting.question, 1, 'waiting.question=1')
  equal(sp.stuck.kind, 'question', 'stuck question')
  ok(sp.stuck.text.includes('先做 A 方案还是 B 方案'), 'stuck 文案带问题')
  // 用户回复 → 问题自动清除
  const cs = coord.session
  cs.events.push({ seq: cs.events.length, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: '先做 A 方案' }] } } }); cs.seq = cs.events.length
  sp = (await sum()).projects[proj.id]
  equal(sp.waiting.question, 0, '用户回复后问题清除')
  equal(sp.state, 'lead_idle', '问题清除后回到待负责人推进')

  // 暂停 / 继续
  const paused = await world.action('updateProject', { projectId: proj.id, project: { status: 'paused' } })
  ok(paused, 'updateProject paused 成功')
  sp = (await sum()).projects[proj.id]
  equal(sp.state, 'paused', '项目暂停 → state paused')
  equal(sp.stateLabel, '已暂停', '已暂停 label')
  equal(sp.stuck.kind, 'paused', 'stuck paused')
  await world.action('updateProject', { projectId: proj.id, project: { status: 'open' } })
  sp = (await sum()).projects[proj.id]
  equal(sp.state, 'lead_idle', '继续后回到 lead_idle（仍有 blocked 任务）')
  equal(sp.stuck.kind, 'owner', '继续后 stuck owner')

  // 等负责人验收：第二个任务（新成员）→ submitted
  // v1.1：同专长常驻成员正被阻塞任务占用时不再分身；第二名在岗成员改用另一专长（调研）
  const t2 = await dispatchTask(world, coord, proj.id, '补齐登录页', { roleRef: 'researcher' })
  sp = (await sum()).projects[proj.id]
  equal(sp.waiting.running, 1, '新任务 running=1')
  equal(sp.team.length, 2, 'team 2 名成员')
  await finishTask(world, coord, t2.worker, t2.taskId, '登录页已完成')
  sp = (await sum()).projects[proj.id]
  equal(sp.waiting.review, 1, 'submitted 计入 waiting.review')
  equal(sp.waiting.owner, 1, 'blocked 仍在 waiting.owner')
  equal(sp.state, 'lead_idle', '无在途执行 → 待负责人推进')
  equal(sp.stuck.kind, 'review', 'stuck review 优先于 owner')
  ok(sp.stuck.text.includes('登录页'), 'stuck 文案带提交任务名')
  equal(sp.team.length, 2, '两个成员聚合')
  const teamState = Object.fromEntries(sp.team.map((m) => [m.taskId, m.state]))
  equal(teamState[t2.taskId], 'submitted', '成员 t2 submitted')
  equal(sp.latestDone, null, '尚无完成提交（只有 submitted，不算 completed）')

  // done 状态机：仍有未结束任务，拒绝
  await actionFails(world, 'updateProject', { projectId: proj.id, project: { status: 'done' } }, /未结束任务/)
  sp = (await sum()).projects[proj.id]
  equal(sp.state, 'lead_idle', 'done 被拒后状态不变')

  // 独立项目：完成 / 取消
  const pDone = await mkProject(world, coord, '已完成项目')
  await world.action('updateProject', { projectId: pDone.id, project: { status: 'done' } })
  const pCancel = await mkProject(world, coord, '已取消项目')
  await world.action('updateProject', { projectId: pCancel.id, project: { status: 'cancelled' } })
  const all = (await sum()).projects
  equal(all[pDone.id].state, 'done', 'done 项目 state done')
  equal(all[pDone.id].stateLabel, '已完成', 'done label')
  equal(all[pDone.id].stuck.kind, 'done', 'done stuck')
  equal(all[pCancel.id].state, 'cancelled', 'cancelled 项目 state cancelled')
  equal(all[pCancel.id].stuck.kind, 'cancelled', 'cancelled stuck')
  equal(all[pCancel.id].stateLabel, '已取消', 'cancelled label')

  world.unload()
  console.log('test-v08 world passed, assertions:', passed)
}

async function testV08QueueLost() {
  // 隔离实例：派活后停机改 state.json 构造 queued / lost 场景，再重载验证 summary 分类
  const { world, coord, dataDir } = await freshWorld('v08q')
  const proj = await mkProject(world, coord, '排队与失联')
  const t = await dispatchTask(world, coord, proj.id, '排队中的任务')
  world.unload()
  const raw = readState(dataDir)
  raw.tasks[t.taskId].status = 'queued'
  raw.tasks[t.taskId].queueReason = '等并发名额'
  writeState(dataDir, raw)
  const w2 = new World(); w2.load(dataDir)
  let sp = (await w2.getPage('summary')).body.data.projects[proj.id]
  equal(sp.state, 'active', 'queued → state active（等并发名额即在途）')
  equal(sp.waiting.queued, 1, 'waiting.queued=1')
  equal(sp.waiting.running, 0, 'waiting.running=0')
  equal(sp.stuck.kind, 'queued', 'stuck queued')
  ok(sp.stuck.text.includes('并发'), 'stuck queued 文案人话')
  equal(sp.team[0].state, 'queued', '团队成员 queued')
  equal(sp.team[0].stateLabel, TEAM_STATE_LABELS.queued, 'queued stateLabel 排队中')
  w2.unload()

  raw.sessions[t.sessionId].lost = true; raw.sessions[t.sessionId].lostReason = '宿主重启后会话丢失'
  writeState(dataDir, raw)
  const w3 = new World(); w3.load(dataDir)
  sp = (await w3.getPage('summary')).body.data.projects[proj.id]
  equal(sp.state, 'error', 'queued 任务会话失联 → error')
  equal(sp.stateLabel, '异常', 'error label')
  equal(sp.waiting.lost, 1, 'waiting.lost=1')
  equal(sp.waiting.queued, 0, '失联不再计 queued')
  equal(sp.stuck.kind, 'lost', 'stuck lost')
  ok(sp.stuck.text.includes('会话失联'), 'stuck lost 文案')
  equal(sp.team[0].state, 'lost', '团队成员 lost')
  equal(sp.team[0].stateLabel, '会话失联', 'lost stateLabel')
  w3.unload()

  raw.tasks[t.taskId].status = 'running'
  writeState(dataDir, raw)
  const w4 = new World(); w4.load(dataDir)
  sp = (await w4.getPage('summary')).body.data.projects[proj.id]
  equal(sp.state, 'error', 'running 任务会话失联 → error')
  equal(sp.stuck.kind, 'interrupt', '重载时中断的 running 任务归入 中断待确认（加载期对账规则）')
  equal(sp.waiting.interrupt, 1, 'waiting.interrupt=1')
  equal(sp.waiting.lost, 0, 'running 任务已转为 interrupted，不再计 lost')
  equal(sp.team[0].state, 'interrupted', '团队成员 interrupted')
  ok(sp.stuck.text.includes('中断待确认'), 'stuck 文案：中断待确认')
  w4.unload()
  console.log('test-v08 queue/lost passed, assertions:', passed)
}

async function main() {
  testV08Pure()
  await testV08World()
  await testV08QueueLost()
  fs.rmSync(base, { recursive: true, force: true })
  console.log('test-v08 all passed, assertions:', passed)
  process.exit(0)
}
main().catch(async (e) => {
  console.error('test-v08 FAILED:', e && e.stack || e)
  const st = await (async () => { try { return readState(path.join(base, 'v08w', 'data')) } catch { return null } })()
  if (st) console.error('state summary:', JSON.stringify({ tasks: Object.values(st.tasks).map((x) => ({ id: x.id, status: x.status, title: x.title })), projects: Object.values(st.projects).map((x) => ({ id: x.id, title: x.title, status: x.status })) }))
  try { fs.rmSync(base, { recursive: true, force: true }) } catch {}
  process.exit(1)
})
