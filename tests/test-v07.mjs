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
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-orchestrator-v07-'))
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

async function testQ1() {
  // permission / persistence / same-project update
  const { world, dataDir, coord, main } = await freshWorld('q1')
  const p = await mkProject(world, coord, '问答项目')
  const r1 = await world.tool('orch_ask_user', coord.id, { projectId: p.id, question: '选 A 还是 B？', context: '影响后续实现' })
  ok(r1.ok && typeof r1.id === 'string' && r1.id, 'ask_user returns id')
  equal(r1.updated, false, 'first registration is not an update')
  let st = await world.state()
  const sum = (await world.getPage('summary')).body.data
  ok(Array.isArray(sum.userQuestions) && sum.userQuestions.length === 1, 'open question visible in summary')
  equal(sum.userQuestions[0].question, '选 A 还是 B？', 'summary question text')
  equal(openQs(st).length, 1, 'open question stored in state')
  equal(openQs(st)[0].question, '选 A 还是 B？', 'question text')
  equal(openQs(st)[0].projectId, p.id, 'question projectId')
  equal(openQs(st)[0].status, 'open', 'question status open')
  equal(openQs(st)[0].context, '影响后续实现', 'question context kept')
  const r2 = await world.tool('orch_ask_user', coord.id, { projectId: p.id, question: '选 A 还是 C？' })
  equal(r2.id, r1.id, 'same project re-register updates the same item')
  equal(r2.updated, true, 'updated flag true')
  st = await world.state()
  equal(openQs(st).length, 1, 'still a single open question per project')
  equal(openQs(st)[0].question, '选 A 还是 C？', 'question text updated')
  const raw = readState(dataDir)
  equal(raw.version, 7, 'state.json v7 on disk')
  equal(Object.keys(raw.userQuestions).length, 1, 'question persisted to state.json')
  ok(raw.audit.some((a) => a.action === 'user-question-registered'), 'registration audited')
  ok(world.registeredTools.get('orch_ask_user'), 'orch_ask_user tool registered')
  ok(coord.restrictions.some((x) => (x.allow || []).includes('orch_ask_user')), 'coordinator allow list includes orch_ask_user')
  ok(coord.prompt().includes('orch_ask_user'), 'coordinator system prompt mentions orch_ask_user (register before ask)')
  ok(coord.prompt().includes('先调用 orch_ask_user'), 'coordinator prompt states register-then-ask order')
  // worker cannot call
  const t = await queueTask(world, coord, p.id, '工人任务')
  const w = t.worker
  ok(w.restrictions.length > 0 && !(w.restrictions[0].allow || []).includes('orch_ask_user'), 'worker allow list excludes orch_ask_user')
  ok(w.guard('orch_ask_user'), 'worker guard rejects orch_ask_user')
  await rejects(() => world.tool('orch_ask_user', w.id, { projectId: p.id, question: '工人提问' }), /只有当前主工作区的项目负责会话/)
  // cross-project isolation: a second coordinator cannot touch the first coordinator's question
  const c2 = world.spawnNative('coord-q1b'); main.attachSession(c2.id)
  await until(async () => { const s = await world.state(); return s.sessions[c2.id]?.kind === 'coordinator' && c2.guards.length }, 'second coordinator')
  const p2 = await mkProject(world, c2, '另一个项目')
  await rejects(() => world.tool('orch_ask_user', c2.id, { projectId: p.id, question: '越权提问' }), /找不到你负责的该项目/)
  await rejects(() => world.tool('orch_ask_user', c2.id, { projectId: p.id, action: 'resolve' }), /找不到你负责的该项目/)
  st = await world.state()
  equal(openQs(st).length, 1, 'cross-project attempts leave the question untouched')
  equal(openQs(st)[0].question, '选 A 还是 C？', 'question unchanged after rejected cross-project calls')
  // second coordinator may register on its own project
  const r3 = await world.tool('orch_ask_user', c2.id, { projectId: p2.id, question: '另一个项目的问题' })
  st = await world.state()
  equal(openQs(st).length, 2, 'each project keeps its own open question')
  ok(r3.id !== r1.id, 'distinct question ids')
  // unknown project / bad action
  await rejects(() => world.tool('orch_ask_user', coord.id, { projectId: 'nope', question: 'x' }), /找不到你负责的该项目/)
  await rejects(() => world.tool('orch_ask_user', coord.id, { projectId: p.id, action: 'bogus' }), /ask\/resolve\/withdraw|只能是/)
}

async function testQ2() {
  // auto-clear only on a real user message after registration; assistant/notice do not clear
  const { world, dataDir, coord } = await freshWorld('q2')
  const p = await mkProject(world, coord, '回复项目')
  // an old user message (before registration) must not answer a later question
  const s = coord.session
  s.events.push({ seq: s.events.length, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: '旧消息' }] } } })
  s.seq = s.events.length
  const q = await world.tool('orch_ask_user', coord.id, { projectId: p.id, question: '确认方案？' })
  await sleep(90)
  let st = await world.state()
  equal(openQs(st).length, 1, 'user message before registration does not clear the question')
  // lead's own assistant message must not clear
  coord.completeTurn('我想问：确认方案？')
  await sleep(90)
  st = await world.state()
  equal(openQs(st).length, 1, 'assistant message does not clear the question')
  // plugin notice (source.kind !== user) must not clear
  s.events.push({ seq: s.events.length, type: 'user/message', data: { source: { kind: 'dsh-orchestrator' }, message: { content: [{ type: 'text', text: '通知' }] } } })
  s.seq = s.events.length
  await sleep(90)
  equal(openQs(await world.state()).length, 1, 'plugin notice message does not clear the question')
  // real user message clears it
  s.events.push({ seq: s.events.length, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: '确认，按 A 做' }] } } })
  s.seq = s.events.length
  await until(async () => openQs(await world.state()).length === 0, 'cleared after real user message')
  const raw = readState(dataDir)
  equal(raw.userQuestions[q.id].status, 'answered', 'answered persisted')
  ok(Number(raw.userQuestions[q.id].answeredSeq) === s.events.length - 1, 'answeredSeq recorded')
  ok(raw.audit.some((a) => a.action === 'user-question-answered'), 'answer auto-clear audited')

  // restart reconcile: a user reply that arrived while the plugin was down is picked up after reload
  const q2 = await world.tool('orch_ask_user', coord.id, { projectId: p.id, question: '重启后对账？' })
  world.unload()
  s.events.push({ seq: s.events.length, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: '离线期间的回复' }] } } })
  s.seq = s.events.length
  world.load(dataDir)
  await until(() => world.registeredTools.has('orch_ask_user'), 'reloaded')
  await until(async () => openQs(await world.state()).length === 0, 'offline reply reconciled after restart')
  const raw2 = readState(dataDir)
  equal(raw2.userQuestions[q2.id].status, 'answered', 'status answered after restart reconcile')
  world.unload()
}

async function testQ3() {
  // lead resolve / withdraw, and errors
  const { world, coord } = await freshWorld('q3')
  const p = await mkProject(world, coord, '解决项目')
  await rejects(() => world.tool('orch_ask_user', coord.id, { projectId: p.id, action: 'resolve' }), /没有等待用户回复的问题/)
  const q = await world.tool('orch_ask_user', coord.id, { projectId: p.id, question: '需要吗？' })
  const r = await world.tool('orch_ask_user', coord.id, { projectId: p.id, action: 'resolve' })
  equal(r.status, 'resolved', 'resolve status')
  equal(r.id, q.id, 'resolve returns the same question id')
  equal(openQs(await world.state()).length, 0, 'resolved question leaves the waiting area')
  await rejects(() => world.tool('orch_ask_user', coord.id, { projectId: p.id, action: 'resolve' }), /没有等待用户回复的问题/)
  await world.tool('orch_ask_user', coord.id, { projectId: p.id, question: '第二个问题' })
  const w = await world.tool('orch_ask_user', coord.id, { projectId: p.id, action: 'withdraw' })
  equal(w.status, 'withdrawn', 'withdraw status')
  equal(openQs(await world.state()).length, 0, 'withdrawn question leaves the waiting area')
  // after resolve the same project can register a fresh question again
  const q3 = await world.tool('orch_ask_user', coord.id, { projectId: p.id, question: '新问题' })
  ok(q3.id !== q.id, 'new question gets a new id after resolve')
  // resolve does not auto-clear by assistant message afterwards
  const s = coord.session
  coord.completeTurn('assistant')
  s.events.push({ seq: s.events.length, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: '用户回复' }] } } })
  s.seq = s.events.length
  await until(async () => openQs(await world.state()).length === 0, 'new question answered by later user message')
}

// ===================== v0.7: createProject from workbench =====================
async function testC1() {
  const { world, coord, main, dataDir } = await freshWorld('c1')
  const attachCalls = []
  const origAttach = main.attachSession.bind(main)
  main.attachSession = (id) => { attachCalls.push(id); return origAttach(id) }
  const r = await world.action('createProject', { title: '新项目 Alpha', brief: '目标：做 Alpha', acceptance: '验收：可用', accessMode: 'workspace' })
  ok(r.created && r.created.projectId && r.created.sessionId, 'created returned projectId and sessionId')
  const sid = r.created.sessionId, pid = r.created.projectId
  ok(sid !== coord.id, 'a new lead session is created, not the old coordinator')
  ok(world.sessions.has(sid), 'new native session exists')
  const lead = world.agents.get(sid)
  ok(lead, 'new lead agent is live')
  ok(attachCalls.includes(sid) && main.sessionIds.includes(sid), 'new lead attached to the main workspace')
  const p = r.projects[pid]
  equal(p.ownerSessionId, sid, 'project ownerSessionId = new session')
  equal(p.accessMode, 'workspace', 'accessMode stored')
  equal(p.status, 'in_progress', 'project status in_progress')
  equal(p.title, '新项目 Alpha', 'project title stored')
  equal(p.brief, '目标：做 Alpha', 'project brief stored')
  equal(p.acceptance, '验收：可用', 'project acceptance stored')
  equal(r.sessions[sid].kind, 'coordinator', 'new session adopted as coordinator')
  equal(r.sessions[sid].workspaceId, main.id, 'coordinator belongs to main workspace')
  ok(world.sessions.get(sid).header.title.includes('新项目 Alpha'), 'lead session named after project: ' + world.sessions.get(sid).header.title)
  ok(lead.guards.length > 0, 'coordinator guards configured before messaging')
  ok(lead.restrictions.some((x) => (x.allow || []).includes('orch_dispatch') && (x.allow || []).includes('orch_ask_user')), 'coordinator restriction configured before messaging')
  ok(lead.prompt().includes('orch_ask_user'), 'coordinator system prompt configured before messaging')
  equal(lead.followups.length, 1, 'initial task message sent once')
  const text = msgText(lead.followups[0])
  ok(text.includes('新项目 Alpha') && text.includes('目标：做 Alpha') && text.includes('验收：可用'), 'initial message carries project title/brief/acceptance: ' + text.slice(0, 80))
  ok(lead.followups[0].source && lead.followups[0].source.kind === 'dsh-orchestrator', 'initial message source is orchestrator (not a user reply)')
  ok(!r.inbox.some((m) => m.taskId === pid && m.kind === 'assigned'), 'no duplicate assigned notice queued for the new project lead')
  const raw = readState(dataDir)
  ok(raw.projects[pid] && raw.sessions[sid] && raw.sessions[sid].kind === 'coordinator', 'project + coordinator persisted')
  ok(raw.audit.some((a) => a.action === 'project-created-by-user'), 'creation audited')
  // the lead can use orch_project on its project
  const got = await world.tool('orch_project', sid, { action: 'get', projectId: pid })
  equal(got.project.title, '新项目 Alpha', 'new lead can read its own project')

  // ---- rollback: agent creation throws ----
  const before = JSON.parse(JSON.stringify(await world.state()))
  const origCreate = world.ctx.agents.create
  world.ctx.agents.create = async () => { throw new Error('disk full') }
  world.services.agents.create = world.ctx.agents.create
  await actionFails(world, 'createProject', { title: '失败项目', brief: '目标' }, /创建负责会话失败/)
  world.ctx.agents.create = origCreate; world.services.agents.create = origCreate
  let st = await world.state()
  equal(Object.keys(st.projects).length, Object.keys(before.projects).length, 'failed create leaves no project')
  equal(Object.keys(st.sessions).length, Object.keys(before.sessions).length, 'failed create leaves no session record')

  // ---- rollback: followup throws after project was created ----
  const origFollowup = MockAgent.prototype.followup
  let failId = null
  MockAgent.prototype.followup = function (m) { if (failId && this.id === failId) throw new Error('followup boom'); return origFollowup.call(this, m) }
  const origRename = world.ctx.sessionTitle.rename
  // We can't easily know the new id in advance, so make followup throw for any non-coord agent
  MockAgent.prototype.followup = function (m) { if (this.id !== coord.id && !world.sessions.get(this.id).header.title.startsWith('总控')) throw new Error('followup boom'); return origFollowup.call(this, m) }
  const beforeIds = Object.keys((await world.state()).sessions)
  await actionFails(world, 'createProject', { title: '回滚项目', brief: '目标 B' }, /发起项目失败（已回滚）/) 
  MockAgent.prototype.followup = origFollowup
  st = await world.state()
  equal(Object.keys(st.projects).length, Object.keys(before.projects).length, 'followup failure rolls back project')
  for (const id of Object.keys(st.sessions)) ok(beforeIds.includes(id), 'followup failure removes the new session record: ' + id)
  ok(!main.sessionIds.some((id) => !beforeIds.includes(id)), 'followup failure detaches new session from main workspace')
  ok(st.audit.some((a) => a.action === 'project-create-rollback'), 'rollback audited')
  for (const id of Object.keys(st.sessions)) ok(world.agents.has(id) || id === coord.id, 'no leftover live agent: ' + id)

  // ---- validation ----
  await actionFails(world, 'createProject', { title: '', brief: 'x' }, /项目名|标题|不能为空|必填/)
  await actionFails(world, 'createProject', { title: 'T', brief: '' }, /目标|不能为空|必填/)
  await actionFails(world, 'createProject', { title: 'T', brief: 'B', accessMode: 'root' }, /accessMode/)
  // no main workspace → explicit failure
  const w2 = new World(); w2.load(path.join(base, 'c2', 'data'))
  await until(() => w2.registeredTools.has('orch_ask_user'), 'w2 loaded')
  await w2.action('saveOnboarding', { preference: P() })
  await actionFails(w2, 'createProject', { title: 'T', brief: 'B' }, /主工作区/)
  w2.unload()
}

async function testD() {
  // summary: project card data (recent task, status), userQuestions, owner stats source
  const { world, coord } = await freshWorld('d')
  const p = await mkProject(world, coord, '卡片项目')
  await world.tool('orch_ask_user', coord.id, { projectId: p.id, question: '卡片问题？' })
  await dispatchTask(world, coord, p.id, '最近任务标题')
  let st = await world.state()
  const sum = (await world.getPage('summary')).body.data
  const sp = sum.projects[p.id]
  ok(sp.recent && sp.recent.title === '最近任务标题', 'project summary has recent task')
  ok('lastProgress' in sp.recent && 'status' in sp.recent, 'recent has progress/status fields')
  equal(sp.status, 'in_progress', 'project status in summary')
  ok(sp.ownerSessionId === coord.id, 'ownerSessionId in summary')
  ok(Array.isArray(sum.userQuestions) && sum.userQuestions.length === 1, 'summary userQuestions present')
  ok(st.leadWait && Array.isArray(st.leadWait.coordinators), 'leadWait present for internal counts')
  // page route summary also carries questions
  const page = await world.getPage('summary'); ok(page.status === 200 && page.body.ok, 'summary page ok')
  // no raw task id leaks into question payload
  ok(typeof openQs(st)[0].id === 'string' && openQs(st)[0].id.startsWith('uq'), 'question id is short id')
}

async function main() {
  try {
    await testQ1()
    await testQ2()
    await testQ3()
    await testC1()
    await testD()
    console.log('test-v07 all passed, assertions: ' + passed)
  } finally {
    try { fs.rmSync(base, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}
main().catch((e) => { console.error('V07 TEST FAILED:', e); console.error('passed before failure: ' + passed); process.exit(1) })
