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
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-orchestrator-v06-'))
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

// ===================== test A: project accessMode + live permission apply/verify + project edit =====================
async function testA() {
  const { world, coord } = await freshWorld('a')
  await world.action('updateConfig', { maxParallel: 4, maxRetries: 0, inactivityTimeoutMs: 600000, deliveryRetryMs: 20 })
  const p = await mkProject(world, coord, '权限项目')
  let st = await world.state()
  equal(st.version, 7, 'state version 7')
  equal(st.projects[p.id].accessMode, 'full', 'default project accessMode full')
  equal((st.projects[p.id].members || []).length, 0, 'default members empty')
  ok(st.specialties['role-developer'] && st.specialties['role-developer'].isDefault, 'builtin default specialty created')
  const t1 = await dispatchTask(world, coord, p.id, '完全权限任务')
  st = await world.state()
  equal(st.tasks[t1.taskId].status, 'running', 'task running')
  equal(st.tasks[t1.taskId].specialtyRef, 'role-developer', 'default specialty used')
  equal(t1.worker.session.permission, 'full', 'full mode applied danger-full-access preset to live session')
  equal(st.sessions[t1.sessionId].projectId, p.id, 'seat bound to project')
  ok(st.audit.some(a => a.action === 'task-start'), 'task-start audited')
  // user edits project
  await world.action('updateProject', { projectId: p.id, project: { title: '权限项目改', brief: '新目标', acceptance: '新验收', accessMode: 'workspace' } })
  st = await world.state()
  equal(st.projects[p.id].title, '权限项目改', 'title updated')
  equal(st.projects[p.id].brief, '新目标', 'brief updated')
  equal(st.projects[p.id].acceptance, '新验收', 'acceptance updated')
  equal(st.projects[p.id].accessMode, 'workspace', 'accessMode updated')
  equal(t1.worker.session.permission, 'full', 'in-flight session permission unchanged by later project edit')
  // finish + accept t1
  wsArtifact(st, t1)
  await finishTask(world, coord, t1.worker, t1.taskId, '完成', { artifacts: ['artifact.txt'] })
  await world.tool('orch_manage', coord.id, { action: 'accept', taskId: t1.taskId })
  // dispatch again with workspace mode -> reuses the idle seat and switches preset
  const t2 = await dispatchTask(world, coord, p.id, '工作区权限任务')
  equal(t2.sessionId, t1.sessionId, 'idle seat reused within same project/specialty/version')
  equal(t2.worker.session.permission, 'workspace', 'reused seat switched to workspace preset')
  st = await world.state()
  equal(st.tasks[t2.taskId].status, 'running', 'task2 running')
  // switching back to full: in-flight t2 keeps workspace until next dispatch
  await world.action('updateProject', { projectId: p.id, project: { accessMode: 'full' } })
  equal(t2.worker.session.permission, 'workspace', 'in-flight session unaffected by mode edit')
  // v1.1: 同一负责人的常驻成员会话跨项目复用（显式 sessionId 也允许）；跨负责人仍由归属校验拒绝
  const p2 = await mkProject(world, coord, '另一项目')
  const cp = await world.tool('orch_dispatch', coord.id, { projectId: p2.id, title: '跨项目复用', brief: 'b', roleRef: 'developer', sessionId: t2.sessionId })
  ok(cp && cp.taskId, 'v1.1 same-lead explicit cross-project reuse accepted')
  { const s = await world.state(); equal(s.tasks[cp.taskId].sessionId, t2.sessionId, 'cross-project task bound to same resident member'); equal(s.tasks[cp.taskId].status, 'queued', 'busy resident member queues the new task'); await world.tool('orch_manage', coord.id, { action: 'cancel', taskId: cp.taskId }) }
  // fail-closed: permission service unavailable
  const saved = world.services.permissionPresets
  world.services.permissionPresets = undefined
  let d
  try {
    d = await world.tool('orch_dispatch', coord.id, { projectId: p2.id, title: '权限失败任务', brief: 'b', roleRef: 'executor' })
    const blocked = await until(async () => { const s = await world.state(); const t = s.tasks[d.taskId]; return t && t.status === 'blocked' ? t : null }, 'blocked on permission failure')
    ok(/项目权限设置失败/.test(String(blocked.blocker || '')), 'blocker explains permission failure: ' + blocked.blocker)
    ok(/permission-unavailable/.test(String(blocked.blocker || '')), 'blocker names permission-unavailable: ' + blocked.blocker)
    const s = await world.state()
    ok(!s.inbox.some(m => m.taskId === d.taskId && m.kind === 'assigned'), 'no assigned message delivered')
    ok(s.inbox.some(m => m.taskId === d.taskId && m.kind === 'question'), 'lead notified with question')
    ok(s.audit.some(a => a.action === 'task-permission-failed'), 'task-permission-failed audited')
  } finally { world.services.permissionPresets = saved }
  const retried = await world.tool('orch_manage', coord.id, { action: 'retry', taskId: d.taskId })
  ok(['queued', 'waiting'].includes(retried.status), 'retry accepted: ' + retried.status)
  const runningAfter = await until(async () => { const s = await world.state(); const x = s.tasks[d.taskId]; return x && x.status === 'running' ? x : null }, 'running after retry')
  ok(!runningAfter.blocker, 'blocker cleared after retry')
  ok(runningAfter.sessionId === d.sessionId, 'retry reused the same seat')
  // fail-closed: read-back disagrees (no silent downgrade)
  world.services.permissionPresets = Object.assign({}, saved, { set: (session, name) => { session.permission = name === 'full' ? 'workspace' : name } })
  try {
    const d2 = await world.tool('orch_dispatch', coord.id, { projectId: p2.id, title: '回读失败任务', brief: 'b', roleRef: 'researcher' })
    const b2 = await until(async () => { const s = await world.state(); const t = s.tasks[d2.taskId]; return t && t.status === 'blocked' ? t : null }, 'blocked on readback mismatch')
    ok(/permission-verify-failed|回读/.test(String(b2.blocker || '') + String(b2.error || '')), 'blocker reports verify failure: ' + b2.blocker)
    const s2 = await world.state()
    ok(!s2.inbox.some(m => m.taskId === d2.taskId && m.kind === 'assigned'), 'no assigned message on verify failure')
    await world.tool('orch_manage', coord.id, { action: 'cancel', taskId: d2.taskId })
  } finally { world.services.permissionPresets = saved }
  // cancel leftover tasks
  await world.tool('orch_manage', coord.id, { action: 'cancel', taskId: t2.taskId })
  await world.tool('orch_manage', coord.id, { action: 'cancel', taskId: d.taskId })
  world.unload()
  console.log('v06 testA permission & project edit ok (' + passed + ' assertions)')
}

// ===================== test B: specialty proposals (approve/reject/dedupe/cap/ai limits) =====================
async function testB() {
  const { world, coord } = await freshWorld('b')
  await world.action('updateConfig', { maxParallel: 3, maxRetries: 0, inactivityTimeoutMs: 600000, deliveryRetryMs: 20 })
  const p = await mkProject(world, coord, '提案项目')
  // coordinator reads specialties
  const list = await world.tool('orch_specialty', coord.id, { action: 'list' })
  ok(list.specialties.length >= 4, 'list specialties: ' + list.specialties.length)
  const get = await world.tool('orch_specialty', coord.id, { action: 'get', specialtyId: 'role-developer' })
  ok(get.specialty && typeof get.specialty.instructions === 'string', 'get specialty returns instructions')
  ok(Array.isArray(get.memory), 'get specialty returns memory array')
  // AI cannot directly save / role edits limited
  await rejects(() => world.tool('orch_specialty', coord.id, { action: 'save', roleRef: 'developer', label: 'x', name: 'y', instructions: 'z', reason: 'r' }), /list|get|propose|updateProposal/)
  await rejects(() => world.tool('orch_role', coord.id, { action: 'save', role: { id: 'developer', label: 'x', name: 'y', instructions: 'z' } }), /调度台|用户/)
  // AI propose -> pending
  const pr = await world.tool('orch_specialty', coord.id, { action: 'propose', roleRef: 'developer', label: 'DSH插件研发', name: '插件研发员', instructions: '只做插件研发', reason: '需要更细分专长', specialtyId: 'sp-dsh-plugin' })
  ok(pr.proposal && pr.proposal.id, 'proposal returned')
  equal(pr.proposal.status, 'pending', 'proposal pending')
  equal(pr.proposal.kind, 'create', 'proposal kind create')
  // reject is for user only: coordinator cannot approve via tool
  await rejects(() => world.tool('orch_specialty', coord.id, { action: 'approve', proposalId: pr.proposal.id }), /list|get|propose|updateProposal/)
  // same content dedupe
  const pr2 = await world.tool('orch_specialty', coord.id, { action: 'propose', roleRef: 'developer', label: 'DSH插件研发', name: '插件研发员', instructions: '只做插件研发', reason: '再次提议', specialtyId: 'sp-dsh-plugin' })
  equal(pr2.proposal.id, pr.proposal.id, 'same-content proposal deduped')
  ok(pr2.updated === true, 'dedupe updates existing pending')
  // dispatch with specialtyProposal -> waiting draft
  const d = await world.tool('orch_dispatch', coord.id, { projectId: p.id, title: '提案草案任务', brief: '等提案', roleRef: 'developer', specialtyProposal: { label: 'DSH插件研发', name: '插件研发员', instructions: '只做插件研发', reason: '需要更细分专长', specialtyId: 'sp-dsh-plugin' } })
  equal(d.status, 'waiting', 'draft task waiting for proposal')
  ok(d.waitingOnProposal, 'waitingOnProposal returned')
  let st = await world.state()
  equal(st.tasks[d.taskId].status, 'waiting', 'task waiting')
  ok(!st.tasks[d.taskId].sessionId, 'no worker seated while waiting')
  equal(st.roleProposals.find(x => x.id === d.waitingOnProposal).taskId, d.taskId, 'proposal links draft task')
  const dRef = await world.tool('orch_dispatch', coord.id, { projectId: p.id, title: '同提案引用', brief: 'y', roleRef: 'developer', specialtyRef: 'sp-dsh-plugin' })
  equal(dRef.status, 'waiting', 'pending specialtyRef dispatch waits for proposal')
  await rejects(() => world.tool('orch_dispatch', coord.id, { projectId: p.id, title: 'x', brief: 'y', roleRef: 'developer', specialtyRef: 'sp-not-exist' }), /未知的专长/)
  await world.tool('orch_manage', coord.id, { action: 'cancel', taskId: dRef.taskId })
  // user approves
  const ap = await world.action('approveProposal', { proposalId: pr.proposal.id })
  ok(ap.proposal && ap.proposal.status === 'approved', 'proposal approved')
  st = await world.state()
  ok(st.specialties['sp-dsh-plugin'], 'specialty created on approval')
  equal(st.specialties['sp-dsh-plugin'].version, 1, 'specialty version 1')
  equal(st.specialties['sp-dsh-plugin'].status, 'active', 'specialty active')
  equal(st.specialties['sp-dsh-plugin'].isDefault, false, 'custom specialty not default')
  const worker = await until(async () => { const s = await world.state(); const tt = s.tasks[d.taskId]; return tt.sessionId ? world.agents.get(tt.sessionId) : null }, 'worker live after approval')
  await until(async () => { const s = await world.state(); return s.tasks[d.taskId].status === 'running' }, 'draft dispatched after approval')
  equal(worker.session.permission, 'full', 'permission applied on approval dispatch')
  await ackAssigned(world, worker, d.taskId)
  // rejected proposal flow
  const pr3 = await world.tool('orch_specialty', coord.id, { action: 'propose', roleRef: 'developer', label: '临时专长', name: '临时', instructions: '临时指令', reason: '测试拒绝', specialtyId: 'sp-temp' })
  const d3 = await world.tool('orch_dispatch', coord.id, { projectId: p.id, title: '拒绝草案任务', brief: 'b', roleRef: 'developer', specialtyProposal: { label: '临时专长', name: '临时', instructions: '临时指令', reason: '测试拒绝', specialtyId: 'sp-temp' } })
  equal(d3.status, 'waiting', 'second draft waiting')
  ok(d3.waitingOnProposal, 'second draft links proposal')
  const rj = await world.action('rejectProposal', { proposalId: pr3.proposal.id, reason: '不需要' })
  ok(rj.proposal.status === 'rejected', 'proposal rejected')
  st = await world.state()
  ok(!st.specialties['sp-temp'], 'rejected proposal not created')
  equal(st.tasks[d3.taskId].status, 'cancelled', 'draft task cancelled after rejection')
  ok(st.inbox.some(m => m.kind === 'question' && m.taskId === d3.taskId), 'lead notified to re-dispatch after rejection')
  await rejects(() => world.tool('orch_specialty', coord.id, { action: 'propose', roleRef: 'developer', label: '临时专长', name: '临时', instructions: '临时指令', reason: '再来', specialtyId: 'sp-temp' }), /拒绝|实质变化/)
  // same name as active returns existing
  const again = await world.tool('orch_specialty', coord.id, { action: 'propose', roleRef: 'developer', label: 'DSH插件研发', name: '插件研发员', instructions: '只做插件研发', reason: '复用', specialtyId: 'sp-other-id' })
  ok(again.existing && again.existing.id === 'sp-dsh-plugin', 'active same-name returns existing specialty')
  // update proposal for existing specialty -> approved -> version bump
  const pr4 = await world.tool('orch_specialty', coord.id, { action: 'propose', roleRef: 'developer', label: 'DSH插件研发', name: '插件研发员', instructions: '只做插件研发 v2', reason: '补充要求', specialtyId: 'sp-dsh-plugin' })
  ok(pr4.proposal && pr4.proposal.kind === 'update', 'update proposal kind')
  await world.action('approveProposal', { proposalId: pr4.proposal.id })
  st = await world.state()
  equal(st.specialties['sp-dsh-plugin'].version, 2, 'approved update bumps version to 2')
  ok(st.specialties['sp-dsh-plugin'].instructions.includes('v2'), 'update applied instructions')
  // active cap per role
  let created = 0
  for (let i = 0; i < 14; i++) {
    const r = await world.req('POST', { action: 'saveSpecialty', specialty: { roleRef: 'researcher', label: '研究专长' + i, name: '研究员' + i, instructions: '研究指令' + i, newId: 'sp-res-' + i } })
    if (r.status === 200) { created++; continue }
    ok(/上限/.test(String(r.body.error || '')), 'cap error explains limit: ' + r.body.error)
    break
  }
  ok(created <= 12 && created >= 11, 'active specialty cap enforced: created ' + created)
  st = await world.state()
  const activeRes = Object.values(st.specialties).filter(sp => sp.roleRef === 'researcher' && sp.status === 'active').length
  equal(activeRes, Math.min(12, created + 1), 'researcher active specialty count within cap')
  // proposal pending on full role refused at propose time
  const over = await world.req('POST', { action: 'saveSpecialty', specialty: { roleRef: 'researcher', label: '超额', name: '超额', instructions: 'x', newId: 'sp-res-over' } })
  equal(over.status, 400, 'over-cap save refused')
  world.unload()
  console.log('v06 testB specialty proposals ok (' + passed + ' assertions)')
}

// ===================== test C: 专长版本/席位隔离/停用/默认保护/角色同步 =====================
async function completeTask(world, coord, t, msg) {
  const st = await world.state(); wsArtifact(st, st.tasks[t.taskId])
  await finishTask(world, coord, t.worker, t.taskId, msg || '完成', { artifacts: ['artifact.txt'] })
  await world.tool('orch_manage', coord.id, { action: 'accept', taskId: t.taskId })
}
async function testC() {
  const { world, coord } = await freshWorld('c')
  await world.action('updateConfig', { maxParallel: 4, maxRetries: 0, inactivityTimeoutMs: 600000, deliveryRetryMs: 20 })
  const p = await mkProject(world, coord, '专长版本项目')
  await world.action('saveSpecialty', { specialty: { roleRef: 'developer', label: '插件研发', name: '插件研发员', instructions: '插件研发 v1 指令', newId: 'sp-v06-plugin' } })
  let st = await world.state()
  equal(st.specialties['sp-v06-plugin'].version, 1, 'custom specialty v1')
  equal(st.specialties['sp-v06-plugin'].status, 'active', 'custom specialty active')
  equal(st.specialties['sp-v06-plugin'].isDefault, false, 'custom specialty not default')
  // 同角色工作区多专长席位并存
  const t0 = await dispatchTask(world, coord, p.id, '默认专长任务')
  const t1 = await dispatchTask(world, coord, p.id, 'v1 专长任务', { specialtyRef: 'sp-v06-plugin' })
  st = await world.state()
  equal(st.tasks[t0.taskId].specialtyRef, 'role-developer', 'default specialty task uses role-developer')
  equal(st.tasks[t1.taskId].specialtyRef, 'sp-v06-plugin', 'custom specialty task')
  equal(st.tasks[t1.taskId].specialtyVersion, 1, 'task snapshot v1')
  equal(st.sessions[t1.sessionId].specialtyVersion, 1, 'seat bound v1')
  equal(st.sessions[t1.sessionId].workspaceId, st.sessions[t0.sessionId].workspaceId, 'same role workspace hosts both specialty seats')
  ok(t1.sessionId !== t0.sessionId, 'custom specialty got its own seat')
  ok(st.sessions[t1.sessionId].name.includes('插件研发'), 'seat name uses specialty label: ' + st.sessions[t1.sessionId].name)
  ok(t1.worker.prompt().includes('插件研发 v1 指令'), 'worker prompt has specialty instructions')
  ok(!t1.worker.prompt().includes('插件研发 v2 指令'), 'worker prompt is v1 only')
  // 修改专长 -> v2：在跑任务/席位保持 v1 快照与提示词
  await world.action('saveSpecialty', { specialty: { id: 'sp-v06-plugin', label: '插件研发', name: '插件研发员', instructions: '插件研发 v2 指令' } })
  st = await world.state()
  equal(st.specialties['sp-v06-plugin'].version, 2, 'specialty bumped to v2')
  equal(st.sessions[t1.sessionId].specialtyVersion, 1, 'busy seat stays v1')
  ok(st.sessions[t1.sessionId].specialtySnapshot.instructions.includes('v1'), 'busy seat snapshot stays v1')
  ok(t1.worker.prompt().includes('插件研发 v1 指令'), 'busy worker live prompt stays v1')
  equal(st.tasks[t1.taskId].specialtyVersion, 1, 'running task keeps v1')
  // 完成并验收 v1 任务 -> 旧席空闲但仍是 v1，不得被自动或显式复用
  await completeTask(world, coord, t1, 'v1 完成')
  st = await world.state()
  equal(st.tasks[t1.taskId].status, 'completed', 't1 accepted')
  equal(st.sessions[t1.sessionId].specialtyVersion, 1, 'idle old seat still v1')
  await rejects(() => world.tool('orch_dispatch', coord.id, { projectId: p.id, title: '复用旧席', brief: 'b', roleRef: 'developer', specialtyRef: 'sp-v06-plugin', sessionId: t1.sessionId }), /旧版本|不得自动/)
  const t2 = await dispatchTask(world, coord, p.id, 'v2 专长任务', { specialtyRef: 'sp-v06-plugin' })
  st = await world.state()
  ok(t2.sessionId !== t1.sessionId, 'new seat for v2 instead of old v1 seat')
  equal(st.sessions[t2.sessionId].specialtyVersion, 2, 'new seat v2')
  equal(st.tasks[t2.taskId].specialtyVersion, 2, 'new task v2')
  ok(t2.worker.prompt().includes('插件研发 v2 指令'), 'new worker prompt v2')
  // 默认专长不能停用
  await actionFails(world, 'disableSpecialty', { specialtyId: 'role-developer' }, /默认专长/)
  // 停用自定义专长：在跑任务继续，新任务被拒；重新启用后可派发
  await world.action('disableSpecialty', { specialtyId: 'sp-v06-plugin' })
  st = await world.state()
  equal(st.specialties['sp-v06-plugin'].status, 'inactive', 'specialty disabled')
  equal(st.tasks[t2.taskId].status, 'running', 'in-flight task unaffected by disable')
  await rejects(() => world.tool('orch_dispatch', coord.id, { projectId: p.id, title: '停用后新任务', brief: 'b', roleRef: 'developer', specialtyRef: 'sp-v06-plugin' }), /停用/)
  await world.action('enableSpecialty', { specialtyId: 'sp-v06-plugin' })
  st = await world.state()
  equal(st.specialties['sp-v06-plugin'].status, 'active', 'specialty re-enabled')
  // v1.1: 常驻成员跨任务复用（同一 lead+专长+版本只一条）；忙时排队不扩容
  const t3 = await queueTask(world, coord, p.id, '重新启用任务', { specialtyRef: 'sp-v06-plugin' })
  { const s3 = await world.state(); equal(s3.tasks[t3.taskId].sessionId, t2.sessionId, 'reactivated specialty reuses resident member'); equal(s3.tasks[t3.taskId].status, 'queued', 'busy resident member queues task') }
  // 删除保护
  await actionFails(world, 'deleteSpecialty', { specialtyId: 'role-developer' }, /默认专长/)
  await actionFails(world, 'deleteSpecialty', { specialtyId: 'sp-v06-plugin' }, /引用/)
  await world.action('saveSpecialty', { specialty: { roleRef: 'developer', label: '临时专长', name: '临时研发', instructions: '临时指令', newId: 'sp-v06-tmp' } })
  await world.action('deleteSpecialty', { specialtyId: 'sp-v06-tmp' })
  st = await world.state()
  ok(!st.specialties['sp-v06-tmp'], 'unreferenced specialty deleted')
  // 角色模板修改同步默认专长版本；在跑专长席保持旧版本
  const devBefore = (await world.state()).roles.developer
  const devSpBefore = (await world.state()).specialties['role-developer']
  await world.action('saveRole', { role: { id: 'developer', label: devBefore.label, name: devBefore.name, instructions: devBefore.instructions + '（v2 迭代）' } })
  st = await world.state()
  equal(st.roles.developer.version, devBefore.version + 1, 'role version bumped')
  equal(st.specialties['role-developer'].version, st.roles.developer.version, 'default specialty version follows role')
  ok(st.specialties['role-developer'].instructions.includes('（v2 迭代）'), 'default specialty instructions synced')
  equal(st.sessions[t0.sessionId].specialtyVersion, devSpBefore.version, 'busy default-specialty seat keeps old version')
  ok(!t0.worker.prompt().includes('（v2 迭代）'), 'busy default-specialty worker prompt unchanged')
  // 空闲的默认专长席（如果有）也会刷新；新建默认专长席使用最新版本
  const t4 = await dispatchTask(world, coord, p.id, '默认专长 v2 任务')
  st = await world.state()
  equal(st.tasks[t4.taskId].specialtyVersion, st.roles.developer.version, 'new default specialty task uses bumped version')
  ok(t4.sessionId !== t0.sessionId, 'new default seat created because old seat busy or old version')
  world.unload()
  console.log('v06 testC specialty versions/seats ok (' + passed + ' assertions)')
}

// ===================== test D: 记忆范围隔离与候选可见性 =====================
async function testD() {
  const { world, coord, main } = await freshWorld('d')
  await world.action('updateConfig', { maxParallel: 4, maxRetries: 0, inactivityTimeoutMs: 600000, deliveryRetryMs: 20 })
  const pA = await mkProject(world, coord, '记忆项目A')
  const coord2 = world.spawnNative('coord2-d'); main.attachSession(coord2.id)
  await until(async () => (await world.state()).sessions[coord2.id]?.kind === 'coordinator' && coord2.guards.length, 'coord2 coordinator')
  // v1.1: 同一负责人同一专长只有一条常驻成员会话，两项目并发 worker 需分属两位负责人（同专长）
  const pB = await mkProject(world, coord2, '记忆项目B')
  // 1) 项目级记忆：owner lead 读写
  const set1 = await world.tool('orch_memory', coord.id, { action: 'set', scope: 'project', projectId: pA.id, key: 'stack', value: '项目A用 Node 22' })
  equal(set1.scope, 'project', 'project memory scope')
  equal(set1.targetId, pA.id, 'project memory target')
  const listA = await world.tool('orch_memory', coord.id, { action: 'list', scope: 'project', projectId: pA.id })
  ok(listA.entries.some((e) => e.key === 'stack' && e.value === '项目A用 Node 22'), 'project memory readable by owner')
  // 2) 非该项目负责会话不能读写
  await rejects(() => world.tool('orch_memory', coord2.id, { action: 'list', scope: 'project', projectId: pA.id }), /只有该项目/)
  await rejects(() => world.tool('orch_memory', coord2.id, { action: 'set', scope: 'project', projectId: pA.id, key: 'x', value: 'y' }), /只有该项目/)
  // 3) 用户可直接编辑项目记忆
  await world.action('editMemory', { scope: 'project', projectId: pB.id, key: 'userNote', value: '用户写的项目B记忆' })
  let st = await world.state()
  ok((st.entities.projects[pB.id].memory || []).some((e) => e.key === 'userNote'), 'user can write project memory via editMemory')
  // 4) 两个项目的 worker：项目记忆各自隔离
  const tA = await dispatchTask(world, coord, pA.id, 'A项目任务')
  const tB = await dispatchTask(world, coord2, pB.id, 'B项目任务')
  const wA = tA.worker, wB = tB.worker
  const wListA = await world.tool('orch_memory', wA.id, { action: 'list', scope: 'project', projectId: pA.id })
  ok(wListA.entries.some((e) => e.key === 'stack'), 'worker reads own project memory')
  await rejects(() => world.tool('orch_memory', wA.id, { action: 'list', scope: 'project', projectId: pB.id }), /只有该项目/)
  await rejects(() => world.tool('orch_memory', wA.id, { action: 'set', scope: 'project', projectId: pB.id, key: 'bad', value: 'x' }), /只有该项目/)
  const wListB = await world.tool('orch_memory', wB.id, { action: 'list', scope: 'project', projectId: pB.id })
  ok(wListB.entries.some((e) => e.key === 'userNote'), 'worker reads own project B memory')
  ok(!wListB.entries.some((e) => e.key === 'stack'), 'project A memory not visible from project B')
  await world.tool('orch_memory', wA.id, { action: 'set', scope: 'project', projectId: pA.id, key: 'workerNote', value: 'A 工作备注' })
  st = await world.state()
  ok((st.entities.projects[pA.id].memory || []).some((e) => e.key === 'workerNote'), 'project member worker can write own project memory')
  // 5) 专长共享记忆：同专长跨项目可读，其他专长不可访问
  await world.tool('orch_memory', wA.id, { action: 'set', scope: 'specialty', specialtyId: 'role-developer', key: 'specNote', value: '所有 developer 共用' })
  const wBReadSpec = await world.tool('orch_memory', wB.id, { action: 'list', scope: 'specialty', specialtyId: 'role-developer' })
  ok(wBReadSpec.entries.some((e) => e.key === 'specNote'), 'specialty memory shared across projects of the same specialty')
  await world.action('saveSpecialty', { specialty: { roleRef: 'developer', label: '其他专长', name: '其他专长员', instructions: '其他指令', newId: 'sp-v06-other' } })
  await rejects(() => world.tool('orch_memory', wA.id, { action: 'list', scope: 'specialty', specialtyId: 'sp-v06-other' }), /只能访问自己专长/)
  // 6) 项目事实不得写入工作区/专长共享范围
  await rejects(() => world.tool('orch_memory', wA.id, { action: 'propose', scope: 'workspace', projectId: pA.id, key: 'fact', value: 'x' }), /项目事实不得写入/)
  // 7) 项目候选：去重、可见性、晋升只落到项目记忆
  const cand = await world.tool('orch_memory', wA.id, { action: 'propose', scope: 'project', projectId: pA.id, key: 'deploy', value: '先跑冒烟再交付', rationale: '项目A约定' })
  equal(cand.scope, 'project', 'project candidate scope')
  equal(cand.projectId, pA.id, 'project candidate bound to project A')
  const candAgain = await world.tool('orch_memory', wA.id, { action: 'propose', scope: 'project', projectId: pA.id, key: 'deploy', value: '先跑冒烟再交付', rationale: '项目A约定' })
  ok(candAgain.deduped === true && candAgain.id === cand.id, 'same project proposal deduped')
  await rejects(() => world.tool('orch_memory', wA.id, { action: 'propose', scope: 'project', projectId: pA.id, key: 'deploy', value: '不同内容' }), /同名待审核/)
  const seenOwner = await world.tool('orch_memory', coord.id, { action: 'candidates', status: 'all', scope: 'project' })
  ok(seenOwner.candidates.some((x) => x.id === cand.id), 'owner lead sees project candidate')
  const seenOtherLead = await world.tool('orch_memory', coord2.id, { action: 'candidates', status: 'all' })
  ok(!seenOtherLead.candidates.some((x) => x.id === cand.id), 'other lead cannot see project candidate')
  const seenWB = await world.tool('orch_memory', wB.id, { action: 'candidates', status: 'all' })
  ok(!seenWB.candidates.some((x) => x.id === cand.id), 'other project worker cannot see project candidate')
  await rejects(() => world.tool('orch_memory', coord2.id, { action: 'promote', candidateId: cand.id }), /其他负责会话/)
  const prom = await world.tool('orch_memory', coord.id, { action: 'promote', candidateId: cand.id, rationale: '采纳' })
  equal(prom.status, 'promoted', 'project candidate promoted')
  equal(prom.promotion.scope, 'project', 'promotion stays in project scope')
  equal(prom.promotion.projectId, pA.id, 'promotion bound to project A')
  equal(prom.promotion.workspaceId, null, 'project promotion has no workspace')
  st = await world.state()
  ok((st.entities.projects[pA.id].memory || []).some((e) => e.key === 'deploy' && e.value === '先跑冒烟再交付'), 'project A memory has promoted entry')
  ok(!((st.entities.workspaces[tA.workspaceId] && st.entities.workspaces[tA.workspaceId].memory) || []).some((e) => e.key === 'deploy'), 'project fact not promoted into role workspace shared memory')
  ok(!((st.entities.specialties['role-developer'].memory) || []).some((e) => e.key === 'deploy'), 'project fact not promoted into specialty shared memory')
  // 8) 被拒的同一提案无实质变化不得重提；改内容可以再提
  const c2 = await world.tool('orch_memory', wA.id, { action: 'propose', scope: 'project', projectId: pA.id, key: 'temp', value: '无需保留' })
  const rej = await world.tool('orch_memory', coord.id, { action: 'reject', candidateId: c2.id, reason: '不需要' })
  equal(rej.status, 'rejected', 'project candidate rejected')
  await rejects(() => world.tool('orch_memory', wA.id, { action: 'propose', scope: 'project', projectId: pA.id, key: 'temp', value: '无需保留' }), /同一提案已被拒绝/)
  const c3 = await world.tool('orch_memory', wA.id, { action: 'propose', scope: 'project', projectId: pA.id, key: 'temp', value: '改为保留的说明' })
  ok(c3.id && c3.id !== c2.id, 'changed proposal allowed after rejection')
  // 9) 专长候选：同专长其他项目 worker 可见，并晋升到专长共享记忆
  const spCand = await world.tool('orch_memory', wA.id, { action: 'propose', scope: 'specialty', specialtyId: 'role-developer', key: 'tips', value: '交付前检查清单' })
  equal(spCand.scope, 'specialty', 'specialty candidate scope')
  const wBSees = await world.tool('orch_memory', wB.id, { action: 'candidates', status: 'pending', scope: 'specialty' })
  ok(wBSees.candidates.some((x) => x.id === spCand.id), 'worker of the same specialty in another project sees specialty candidate')
  const promS = await world.tool('orch_memory', coord.id, { action: 'promote', candidateId: spCand.id })
  equal(promS.promotion.scope, 'specialty', 'specialty promotion scope')
  equal(promS.promotion.specialtyId, 'role-developer', 'promotion bound to specialty')
  const wBRead2 = await world.tool('orch_memory', wB.id, { action: 'list', scope: 'specialty', specialtyId: 'role-developer' })
  ok(wBRead2.entries.some((e) => e.key === 'tips' && e.value === '交付前检查清单'), 'specialty shared memory readable from another project')
  world.unload()
  console.log('v06 testD memory scopes ok (' + passed + ' assertions)')
}

// ===================== test E: v5 -> v6 迁移 =====================
async function testE() {
  const { world, coord, dataDir } = await freshWorld('e')
  await world.action('updateConfig', { maxParallel: 4, maxRetries: 0, inactivityTimeoutMs: 600000, deliveryRetryMs: 20 })
  const p = await mkProject(world, coord, '迁移项目')
  await world.tool('orch_memory', coord.id, { action: 'set', scope: 'project', projectId: p.id, key: 'fact', value: '项目事实保留' })
  const tDone = await dispatchTask(world, coord, p.id, '已完成任务')
  await completeTask(world, coord, tDone, '验收完成')
  const tRun = await dispatchTask(world, coord, p.id, '运行中任务')
  const st0 = await world.state()
  world.unload()
  const statePath = path.join(dataDir, 'state.json')
  const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'))
  equal(raw.version, 7, 'state v7 before downgrade')
  // 构造 v0.5 形态的 state：无 specialties/roleProposals/accessMode/席位绑定
  raw.version = 5
  delete raw.specialties
  raw.roleProposals = []
  for (const pr of Object.values(raw.projects)) { delete pr.accessMode; delete pr.members }
  for (const se of Object.values(raw.sessions)) { if (se.kind === 'worker') { delete se.projectId; delete se.specialtyRef; delete se.specialtyVersion; delete se.specialtySnapshot; delete se.frozen; delete se.frozenReason } }
  // 无主旧会话：复制一个 v0.5 worker 会话且没有任何任务引用
  const orphan = JSON.parse(JSON.stringify(raw.sessions[tRun.sessionId]))
  orphan.id = 'session-orphan-e'; orphan.agentId = 'session-orphan-e'; orphan.name = '旧无主会话'; orphan.status = 'idle'; orphan.activeTaskId = null; orphan.retiredAt = null
  raw.sessions['session-orphan-e'] = orphan
  raw.tasks[tRun.taskId].status = 'running'
  fs.writeFileSync(statePath, JSON.stringify(raw, null, 2), 'utf8')
  const w2 = new World(); const main2 = w2.createWorkspace(path.join(base, 'e-main2'), '迁移主区2'); w2.load(dataDir)
  await until(() => w2.registeredTools.has('orch_inspect'), 'migration world loaded')
  ok(fs.readdirSync(dataDir).some((n) => /^state\.json\.v5\.backup-.*\.json$/.test(n)), 'pre-migration backup written')
  const saved = JSON.parse(fs.readFileSync(statePath, 'utf8'))
  equal(saved.version, 7, 'state upgraded to v7')
  let st = await w2.state()
  const project = st.projects[p.id]
  equal(project.accessMode, 'full', 'migrated project defaults to full access')
  ok(project.members && project.members.length === 0 || Array.isArray(project.members), 'project members normalized')
  equal(st.tasks[tDone.taskId].status, 'completed', 'completed task preserved')
  ok((st.entities.projects[p.id].memory || []).some((e) => e.key === 'fact'), 'project memory preserved')
  // 旧 worker 绑定到当前/最近任务项目 + 默认专长 + v1 快照
  equal(st.sessions[tRun.sessionId].projectId, p.id, 'old worker bound to its project')
  equal(st.sessions[tRun.sessionId].specialtyRef, 'role-developer', 'old worker bound to default specialty')
  equal(st.sessions[tRun.sessionId].specialtyVersion, 1, 'old worker snapshot v1')
  ok(st.sessions[tRun.sessionId].specialtySnapshot && st.sessions[tRun.sessionId].specialtySnapshot.label === '研发', 'old worker specialty snapshot filled')
  ok(!st.sessions[tRun.sessionId].frozen, 'bound worker not frozen')
  // 无主旧会话冻结
  equal(st.sessions['session-orphan-e'].frozen, true, 'orphan session frozen')
  ok(/冻结/.test(st.sessions['session-orphan-e'].frozenReason || ''), 'orphan frozen reason recorded')
  ok(st.specialties['role-developer'] && st.specialties['role-developer'].isDefault, 'default specialty created for developer')
  ok(st.roles.developer.version >= 1, 'role version normalized')
  // running -> interrupted
  equal(st.tasks[tRun.taskId].status, 'interrupted', 'old running task marked interrupted on load')
  ok(st.tasks[tRun.taskId].interruptedFrom === 'running', 'interruptedFrom recorded')
  // 冻结席不得被派发复用
  const coord2 = w2.spawnNative('coord-e2'); main2.attachSession(coord2.id)
  await until(async () => (await w2.state()).sessions[coord2.id]?.kind === 'coordinator' && coord2.guards.length, 'migration coordinator')
  const p2 = (await w2.tool('orch_project', coord2.id, { action: 'create', title: '迁移后新项目', brief: 'b', acceptance: 'a' })).project
  await rejects(() => w2.tool('orch_dispatch', coord2.id, { projectId: p2.id, title: '复用冻结席', brief: 'b', roleRef: 'developer', sessionId: 'session-orphan-e' }), /只能调用自己项目下属的空闲角色席位|冻结|失联.*不能复用/)
  w2.unload()
  console.log('v06 testE migration ok (' + passed + ' assertions)')
}

// ===================== test F: summary / 分页 API 字段 =====================
async function testF() {
  const { world, coord } = await freshWorld('f')
  await world.action('updateConfig', { maxParallel: 4, maxRetries: 0, inactivityTimeoutMs: 600000, deliveryRetryMs: 20 })
  const p = await mkProject(world, coord, '摘要项目')
  const t = await dispatchTask(world, coord, p.id, '摘要任务')
  const prop = await world.tool('orch_specialty', coord.id, { action: 'propose', roleRef: 'developer', label: '文档专长', name: '文档员', instructions: '写文档', reason: '补齐文档能力' })
  ok(prop.proposal && prop.proposal.id, 'proposal created')
  const sm = await world.getPage('summary')
  equal(sm.status, 200, 'summary 200')
  ok(sm.body.ok, 'summary ok')
  const d = sm.body.data
  equal(d.version, 7, 'summary version 7')
  ok(d.specialties && d.specialties['role-developer'], 'summary includes specialties')
  equal(d.specialties['role-developer'].version, 1, 'summary specialty version')
  ok(Array.isArray(d.roleProposals) && d.roleProposals.some((x) => x.id === prop.proposal.id && x.status === 'pending'), 'summary includes pending proposal')
  equal(d.projects[p.id].accessMode, 'full', 'summary project accessMode full')
  equal(d.sessions[t.sessionId].projectId, p.id, 'summary session projectId')
  equal(d.sessions[t.sessionId].specialtyRef, 'role-developer', 'summary session specialtyRef')
  equal(d.sessions[t.sessionId].specialtyVersion, 1, 'summary session specialtyVersion')
  equal(d.sessions[t.sessionId].frozen, false, 'summary session frozen flag')
  // 分页 tasks
  const pg = await world.getPage('tasks', 'limit=1&offset=0')
  equal(pg.status, 200, 'tasks page 200')
  equal(pg.body.data.tasks.length, 1, 'tasks page limit 1')
  equal(pg.body.data.total, 1, 'tasks total 1')
  const pg2 = await world.getPage('task', 'id=' + t.taskId)
  equal(pg2.body.data.task.id, t.taskId, 'task detail by id')
  const inbox = await world.getPage('inbox', 'limit=5&offset=0')
  equal(inbox.status, 200, 'inbox page 200')
  ok(Array.isArray(inbox.body.data.inbox) || Array.isArray(inbox.body.data.messages), 'inbox page list')
  const audit = await world.getPage('audit', 'limit=5&offset=0')
  equal(audit.status, 200, 'audit page 200')
  world.unload()
  console.log('v06 testF summary fields ok (' + passed + ' assertions)')
}

// ===================== runner =====================
let failed = false
const startAll = Date.now()
process.on('uncaughtException', (e) => { console.error(e); process.exit(1) })
try {
  await testA(); await testB(); await testC(); await testD(); await testE(); await testF()
} catch (e) { failed = true; console.error('\nV06 TEST FAILED:\n' + (e && e.stack || e)) }
finally { try { fs.rmSync(base, { recursive: true, force: true }) } catch (e) { console.error('cleanup warning', e.message) } }
if (failed) process.exit(1)
if (failed) { console.error('passed before failure: ' + passed); process.exitCode = 1 }
else { console.log('test-v06 all passed, assertions: ' + passed + ', ' + ((Date.now() - startAll) / 1000).toFixed(1) + 's') }
