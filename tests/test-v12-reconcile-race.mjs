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
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-orchestrator-v10-'))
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

// ============================ v1.1 单岗位常驻会话 ============================
console.log('test v1.1: resident seat per specialty, serial queue, archive cascade with members, native rename, empty/lost rules')

async function acceptTask(world, coord, t, msg) {
  const st = await world.state(); const ws = st.workspaces[t.workspaceId]
  if (ws && ws.diskPath) { fs.mkdirSync(ws.diskPath, { recursive: true }); fs.writeFileSync(path.join(ws.diskPath, 'artifact.txt'), 'done-v11') }
  await finishTask(world, coord, t.worker, t.taskId, msg || '完成', { artifacts: ['artifact.txt'] })
  const res = await world.tool('orch_manage', coord.id, { action: 'accept', taskId: t.taskId })
  equal(res.status, 'completed', 'accepted ' + t.taskId)
  return res
}
const residentWorkers = (st) => Object.values(st.sessions).filter((s) => s && s.kind === 'worker' && !s.retiredAt)

// ===================== v1.1.3 会话失联竞态与自动恢复回归 =====================
console.log('test v1.1.3: create-race guard, session-detached auto-heal, negative case, restart with running task')

// T1: 新建席位期间（agents.create 慢）tick reconcile 不应把新 rec 标为失联
{
  const w = await freshWorld('t12a')
  const p = await mkProject(w.world, w.coord, '竞态项目')
  const origCreate = w.world.services.agents.create
  w.world.services.agents.create = async (opts) => { await sleep(900); return origCreate(opts) }
  const res = await w.world.tool('orch_dispatch', w.coord.id, { projectId: p.id, title: '竞态任务', brief: '等待创建', roleRef: 'researcher' })
  const sid = res.sessionId; const tid = res.taskId
  w.world.services.agents.create = origCreate
  const st = await w.world.state()
  equal(st.sessions[sid].lost, false, 't12a new seat not marked lost during slow create')
  ok(st.sessions[sid].creating !== true, 't12a creating flag cleared after seat created')
  ok(st.tasks[tid].status !== 'interrupted', 't12a task not interrupted by reconcile race')
  equal(st.tasks[tid].lostBlocked, undefined, 't12a task not lostBlocked')
  w.world.unload()
  console.log('T1 create race ok')
}

// T2: 已有 session-detached 失联记录但原生会话已 attach/live -> reconcile 自动恢复并清任务隔离
{
  const w = await freshWorld('t12b')
  const p = await mkProject(w.world, w.coord, '自动恢复项目')
  const t = await dispatchTask(w.world, w.coord, p.id, '待恢复任务', { roleRef: 'researcher' })
  const sid = t.sessionId; const tid = t.taskId; const coordId = w.coord.id
  const mainPath = path.join(w.dir, 'main')
  w.world.unload()
  const stx = readState(w.dataDir)
  const wsRec = stx.workspaces[stx.sessions[sid].workspaceId]
  stx.sessions[sid].lost = true; stx.sessions[sid].lostReason = 'session-detached'; stx.sessions[sid].lostAt = new Date().toISOString()
  const tk = stx.tasks[tid]; tk.status = 'queued'; tk.lostBlocked = true; tk.queueReason = '执行会话已失联（session-detached），已隔离暂停'; tk.startedAt = undefined; tk.leaseUntil = undefined; tk.submissionPending = false
  writeState(w.dataDir, stx)
  const w2 = new World(); const main2 = w2.createWorkspace(mainPath, '重启主区'); const roleWs2 = w2.createWorkspace(wsRec.diskPath, wsRec.name)
  equal(main2.id, stx.mainWorkspaceId, 't12b main workspace id aligns'); equal(roleWs2.id, stx.sessions[sid].workspaceId, 't12b role workspace id aligns')
  w2.ensureSession(sid, { preset: 'ptc' }); roleWs2.attachSession(sid); w2.spawnNative(sid, { preset: 'ptc' })
  w2.ensureSession(coordId, { preset: 'ptc' }); main2.attachSession(coordId); w2.spawnNative(coordId, { preset: 'ptc' })
  w2.load(w.dataDir)
  await until(() => { const s = readState(w.dataDir); return s.sessions[sid].lost === false && !s.tasks[tid].lostBlocked }, 't12b auto restored', 6000)
  const st2 = readState(w.dataDir)
  equal(st2.sessions[sid].lost, false, 't12b lost cleared')
  equal(st2.sessions[sid].lostReason, undefined, 't12b lostReason cleared')
  ok(st2.sessions[sid].restoredAt, 't12b restoredAt set')
  equal(st2.tasks[tid].lostBlocked, undefined, 't12b task lostBlocked cleared')
  ok(['queued', 'running'].includes(st2.tasks[tid].status), 't12b task back in scheduling: ' + st2.tasks[tid].status)
  ok((st2.audit || []).some((a) => a.action === 'session-restored' && String(a.detail).includes('auto')), 't12b audit session-restored auto')
  const seats = Object.values(st2.sessions).filter((s) => s && s.kind === 'worker' && !s.retiredAt && s.specialtyRef === 'role-researcher')
  equal(seats.length, 1, 't12b no duplicate resident seat created')
  await until(async () => { const s = await w2.state(); return s.inbox.some((m) => m.taskId === tid && m.kind === 'assigned') }, 't12b task assigned again', 6000)
  w2.unload()
  console.log('T2 session-detached auto-heal ok')
}

// T3: 真正 detached（原生会话不在 workspace 且不 live）不应被误恢复，仍保持失联与隔离
{
  const w = await freshWorld('t12c')
  const p = await mkProject(w.world, w.coord, '真失联项目')
  const t = await dispatchTask(w.world, w.coord, p.id, '真失联任务', { roleRef: 'researcher' })
  const sid = t.sessionId; const tid = t.taskId; const coordId = w.coord.id
  const mainPath = path.join(w.dir, 'main')
  w.world.unload()
  const stx = readState(w.dataDir); const wsRec = stx.workspaces[stx.sessions[sid].workspaceId]
  stx.sessions[sid].lost = true; stx.sessions[sid].lostReason = 'session-detached'; stx.sessions[sid].lostAt = new Date().toISOString()
  const tk = stx.tasks[tid]; tk.status = 'queued'; tk.lostBlocked = true; tk.queueReason = '执行会话已失联（session-detached），已隔离暂停'; tk.startedAt = undefined; tk.submissionPending = false
  writeState(w.dataDir, stx)
  const w2 = new World(); const main2 = w2.createWorkspace(mainPath, '重启主区'); w2.createWorkspace(wsRec.diskPath, wsRec.name)
  w2.ensureSession(coordId, { preset: 'ptc' }); main2.attachSession(coordId); w2.spawnNative(coordId, { preset: 'ptc' })
  w2.load(w.dataDir)
  await sleep(1200)
  const st2 = readState(w.dataDir)
  equal(st2.sessions[sid].lost, true, 't12c truly detached stays lost')
  equal(st2.sessions[sid].lostReason, 'session-detached', 't12c lostReason kept')
  equal(st2.tasks[tid].lostBlocked, true, 't12c task stays lostBlocked')
  w2.unload()
  console.log('T3 true-detached negative ok')
}

// T4: 任务 running 时插件重载/宿主重启 -> interrupted 不永久卡死，显式 retry 后可重新排队
{
  const w = await freshWorld('t12d')
  const p = await mkProject(w.world, w.coord, '重启运行项目')
  const t = await dispatchTask(w.world, w.coord, p.id, '运行中重启任务', { roleRef: 'researcher' })
  const sid = t.sessionId; const tid = t.taskId; const coordId = w.coord.id
  const mainPath = path.join(w.dir, 'main')
  w.world.unload()
  const stx = readState(w.dataDir); const wsRec = stx.workspaces[stx.sessions[sid].workspaceId]
  equal(stx.tasks[tid].status, 'interrupted', 't12d unload interrupts running task')
  equal(stx.tasks[tid].interruptReason, '插件重载', 't12d interrupt reason recorded')
  const w2 = new World(); const main2 = w2.createWorkspace(mainPath, '重启主区'); const roleWs2 = w2.createWorkspace(wsRec.diskPath, wsRec.name)
  w2.ensureSession(sid, { preset: 'ptc' }); roleWs2.attachSession(sid); w2.spawnNative(sid, { preset: 'ptc' })
  w2.ensureSession(coordId, { preset: 'ptc' }); main2.attachSession(coordId); w2.spawnNative(coordId, { preset: 'ptc' })
  w2.load(w.dataDir)
  await sleep(700)
  const st2 = readState(w.dataDir)
  equal(st2.sessions[sid].lost, false, 't12d worker not lost after host restart')
  equal(st2.tasks[tid].status, 'interrupted', 't12d interrupted remains pending confirmation, not stuck running')
  await w2.tool('orch_manage', coordId, { action: 'retry', taskId: tid, confirm: true })
  await until(() => { const s = readState(w.dataDir); return ['queued', 'running'].includes(s.tasks[tid].status) }, 't12d retried task requeued', 5000)
  await until(async () => { const s = await w2.state(); return s.inbox.some((m) => m.taskId === tid && m.kind === 'assigned') }, 't12d task assigned after retry', 6000)
  w2.unload()
  console.log('T4 restart running task + retry ok')
}

console.log('test-v12-reconcile-race passed, assertions: ' + passed)
process.exit(0)
