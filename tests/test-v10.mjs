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

// ===================== v0.7: orch_ask_user =====================
const openQs = (st) => Object.values(st.userQuestions || {}).filter((q) => q.status === 'open')
const msgText = (m) => (m && m.content ? m.content.map((c) => c.text || '').join('') : '')



// ============================ v1.0 负责人归档级联 / 空壳隐藏 / 原生改名 ============================
console.log('test v1.0: archive cascade, empty-lead hide, native rename, restore')

// ---------- T1: 插件归档（环境无原生归档接口）→ 级联隐藏 + 任务取消 + 幂等 + 恢复不重跑 ----------
{
  const w = await freshWorld('t1')
  const other = w.world.spawnNative('coord-other'); w.main.attachSession(other.id)
  await until(async () => (await w.world.state()).sessions[other.id]?.kind === 'coordinator' && other.guards.length, 'other coordinator ready')
  const pA = await mkProject(w.world, w.coord, '负责人A项目')
  const pB = await mkProject(w.world, other, '负责人B项目')
  const tA1 = await dispatchTask(w.world, w.coord, pA.id, 'A运行中任务')
  const tA2 = await queueTask(w.world, w.coord, pA.id, 'A排队任务')
  const tB = await dispatchTask(w.world, other, pB.id, 'B运行中任务')
  let sm = (await w.world.getPage('summary')).body.data
  ok(sm.leads.some((l) => l.id === w.coord.id) && sm.leads.some((l) => l.id === other.id), 'both leads visible before archive')
  ok(!sm.projects[pA.id].hidden && !sm.projects[pB.id].hidden, 'projects visible before archive')

  const res = await w.world.action('archiveLead', { leadId: w.coord.id })
  equal(res.archive.archived, true, 'archiveLead archived')
  equal(res.archive.nativeArchived, false, 'plugin archive path when native API unavailable')
  ok(res.archive.cancelledTasks.includes(tA1.taskId) && res.archive.cancelledTasks.includes(tA2.taskId), 'archive returns cancelled task ids')
  ok(res.archive.pausedProjects.includes(pA.id), 'archive returns paused project ids')
  let st = await w.world.state()
  equal(st.archivedLeads[w.coord.id].reason, 'plugin', 'archived reason = plugin')
  equal(st.tasks[tA1.taskId].status, 'cancelled', 'running task of archived lead cancelled')
  equal(st.tasks[tA2.taskId].status, 'cancelled', 'queued task of archived lead cancelled')
  equal(st.tasks[tB.taskId].status, 'running', 'other lead task untouched')
  equal(st.projects[pA.id].status, 'paused', 'archived lead project paused')
  equal(st.projects[pB.id].status, 'in_progress', 'other lead project untouched')
  ok(st.audit.some((a) => a.action === 'lead-archived'), 'lead archive audited')
  ok(st.audit.some((a) => a.action === 'task-cancelled-lead-archive' && a.detail.includes(tA1.taskId)), 'task cancellation audited')

  sm = (await w.world.getPage('summary')).body.data
  ok(!sm.leads.some((l) => l.id === w.coord.id), 'archived lead hidden from summary leads')
  ok(sm.leads.some((l) => l.id === other.id), 'other lead still visible in summary')
  ok(sm.archivedLeads.some((a) => a.id === w.coord.id && a.reason === 'plugin' && a.projectCount === 1 && a.cancelledTaskCount === 2), 'archived lead listed with reason/projectCount/cancelledTaskCount')
  equal(sm.projects[pA.id].hidden, true, 'archived lead project marked hidden in summary')
  ok(!sm.projects[pB.id].hidden, 'other lead project not hidden')
  ok(!(sm.activeTasks || []).some((t) => t.projectId === pA.id), 'hidden project tasks excluded from activeTasks')
  ok(!((sm.leadWait && sm.leadWait.coordinators) || []).some((c) => c.sessionId === w.coord.id), 'archived lead excluded from leadWait')
  ok(!((sm.userQuestions || []).some((q) => q && q.projectId === pA.id)), 'archived lead project questions not in default view')
  ok(!(sm.tasks || []).some((t) => t && (t.id === tA1.taskId || t.id === tA2.taskId)), 'archived lead tasks excluded from summary tasks list')

  const again = await w.world.action('archiveLead', { leadId: w.coord.id })
  equal(again.archive.alreadyArchived, true, 'duplicate archiveLead is idempotent')
  equal(again.archive.cancelledTasks.length, 0, 'duplicate archive cancels nothing')
  await actionFails(w.world, 'renameLead', { leadId: w.coord.id, name: '新名字' }, /已归档/)
  await actionFails(w.world, 'archiveLead', { leadId: 'lead-nope' }, /找不到/)

  const rr = await w.world.action('restoreLead', { leadId: w.coord.id })
  equal(rr.restore.restored, true, 'restoreLead restored')
  sm = (await w.world.getPage('summary')).body.data
  ok(sm.leads.some((l) => l.id === w.coord.id), 'restored lead visible again')
  ok(!sm.projects[pA.id].hidden, 'restored lead project visible again')
  ok(!sm.archivedLeads.some((a) => a.id === w.coord.id), 'restored lead removed from archivedLeads')
  st = await w.world.state()
  equal(st.projects[pA.id].status, 'paused', 'restored project stays paused')
  ok(st.projects[pA.id].pausedByLeadArchive === true, 'restored project keeps paused flag')
  equal(st.tasks[tA1.taskId].status, 'cancelled', 'cancelled task stays cancelled after restore')
  equal(st.tasks[tA2.taskId].status, 'cancelled', 'cancelled queued task not revived after restore')
  await sleep(400)
  st = await w.world.state()
  ok(!['running', 'queued'].includes(st.tasks[tA1.taskId].status) && !['running', 'queued'].includes(st.tasks[tA2.taskId].status), 'no auto rerun after restore')
  ok(st.audit.some((a) => a.action === 'lead-restored'), 'lead restore audited')
  const again2 = await w.world.action('restoreLead', { leadId: w.coord.id })
  equal(again2.restore.alreadyActive, true, 'duplicate restoreLead is idempotent')
  w.world.unload()
  console.log('T1 plugin-path archive cascade ok')
}

// ---------- T2: 原生归档 API 路径（archiveSession / unarchiveSession） ----------
{
  const w = await freshWorld('t2')
  const reg = w.world.services.workspaceRegistry
  reg.archiveSession = async (id) => { w.world.archived.add(id) }
  reg.unarchiveSession = async (id) => { w.world.archived.delete(id) }
  const p = await mkProject(w.world, w.coord, '原生归档项目')
  const t = await dispatchTask(w.world, w.coord, p.id, '原生归档任务')
  const res = await w.world.action('archiveLead', { leadId: w.coord.id })
  equal(res.archive.nativeArchived, true, 'native archiveSession API used')
  ok(w.world.archived.has(w.coord.id), 'native session archived')
  let sm = (await w.world.getPage('summary')).body.data
  ok(!sm.leads.some((l) => l.id === w.coord.id), 'native-archived lead hidden from leads')
  equal(sm.projects[p.id].hidden, true, 'native-archived lead project hidden')
  ok(sm.archivedLeads.some((a) => a.id === w.coord.id && a.nativeArchived === true && a.reason === 'native'), 'archived list marks nativeArchived')
  equal((await w.world.state()).tasks[t.taskId].status, 'cancelled', 'native archive cancels unfinished task')
  ok(w.world.agents.get(t.sessionId)?.cancels?.some((c) => c && c.kind === 'parent'), 'running worker cancelled via existing cancel mechanism')

  const rr = await w.world.action('restoreLead', { leadId: w.coord.id })
  equal(rr.restore.nativeUnarchived, true, 'native unarchiveSession called on restore')
  ok(!w.world.archived.has(w.coord.id), 'native session unarchived')
  sm = (await w.world.getPage('summary')).body.data
  ok(sm.leads.some((l) => l.id === w.coord.id), 'lead visible after native unarchive')
  ok(!sm.projects[p.id].hidden, 'project visible after native unarchive')
  equal((await w.world.state()).projects[p.id].status, 'paused', 'project stays paused after native restore')
  equal((await w.world.state()).tasks[t.taskId].status, 'cancelled', 'task stays cancelled after native restore')
  w.world.unload()
  console.log('T2 native API archive/restore ok')
}

// ---------- T3: 外部原生归档（用户在 DSH 直接归档）→ reconciliation 隐藏；原生解归档 → 自动恢复显示但项目仍暂停 ----------
{
  const w = await freshWorld('t3')
  const p = await mkProject(w.world, w.coord, '外部原生归档项目')
  const t = await dispatchTask(w.world, w.coord, p.id, '外部原生归档任务')
  w.world.archived.add(w.coord.id)
  await until(async () => { const s = await w.world.state(); return s.archivedLeads[w.coord.id]?.reason === 'native' }, 'external native archive reconciled')
  let st = await w.world.state()
  equal(st.tasks[t.taskId].status, 'cancelled', 'external native archive cancels unfinished task')
  equal(st.projects[p.id].status, 'paused', 'external native archive pauses project')
  let sm = (await w.world.getPage('summary')).body.data
  ok(!sm.leads.some((l) => l.id === w.coord.id) && sm.archivedLeads.some((a) => a.id === w.coord.id && a.nativeArchived === true), 'external archive hidden from leads & listed in archivedLeads')
  equal(sm.projects[p.id].hidden, true, 'external archive hides project in summary')

  w.world.archived.delete(w.coord.id)
  await until(async () => { const s = await w.world.state(); return !s.archivedLeads[w.coord.id] }, 'external native unarchive reconciled')
  st = await w.world.state()
  ok(st.sessions[w.coord.id].lost === false, 'lead no longer lost after native unarchive')
  equal(st.projects[p.id].status, 'paused', 'project stays paused after external unarchive')
  equal(st.tasks[t.taskId].status, 'cancelled', 'task stays cancelled after external unarchive')
  sm = (await w.world.getPage('summary')).body.data
  ok(sm.leads.some((l) => l.id === w.coord.id), 'lead back in summary after external unarchive')
  ok(!sm.projects[p.id].hidden, 'project back in summary after external unarchive')
  w.world.unload()
  console.log('T3 external native archive reconciliation ok')
}

// ---------- T4: 空壳负责人隐藏 / 有项目失联负责人保留 / 重命名走原生会话标题 ----------
{
  const w = await freshWorld('t4')
  let sm = (await w.world.getPage('summary')).body.data
  ok(!sm.leads.some((l) => l.id === w.coord.id), 'empty lead (0 projects) hidden from leads')
  ok(sm.hiddenLeads.some((l) => l.id === w.coord.id && l.reason === 'empty'), 'empty lead listed in hiddenLeads with reason')

  const r = await w.world.action('renameLead', { leadId: w.coord.id, name: '星舰负责人' })
  equal(r.lead.name, '星舰负责人', 'renameLead returns new name')
  equal(r.lead.displayName, '星舰负责人', 'renameLead displayName follows native title')
  equal(w.world.sessions.get(w.coord.id).header.title, '星舰负责人', 'DSH native session header title changed')
  let st = await w.world.state()
  equal(st.sessions[w.coord.id].name, '星舰负责人', 'state session name synced')
  ok(st.audit.some((a) => a.action === 'lead-renamed'), 'lead rename audited')
  await actionFails(w.world, 'renameLead', { leadId: w.coord.id, name: '   ' }, /不能为空/)
  await actionFails(w.world, 'renameLead', { leadId: 'lead-nope', name: '名字' }, /不在编排台账/)

  const p = await mkProject(w.world, w.coord, '重命名后项目')
  sm = (await w.world.getPage('summary')).body.data
  const lead = sm.leads.find((l) => l.id === w.coord.id)
  ok(lead && lead.name === '星舰负责人', 'summary lead uses renamed native title')
  equal(sm.sessions[w.coord.id].name, '星舰负责人', 'summary sessions name synced')
  ok(JSON.stringify(sm.projects[p.id]).includes('星舰负责人'), 'project signal reflects renamed lead')

  // 失联（会话从工作区脱离）但有在管项目 → 保留在列表，仅标记失联/异常
  w.world.offline(w.coord.id)
  const dummy = w.world.spawnNative('dummy-keep'); w.main.attachSession(dummy.id)
  w.main.sessionIds = w.main.sessionIds.filter((id) => id !== w.coord.id)
  await until(async () => (await w.world.state()).sessions[w.coord.id]?.lost === true, 'lead marked lost')
  sm = (await w.world.getPage('summary')).body.data
  const lostLead = sm.leads.find((l) => l.id === w.coord.id)
  ok(lostLead && lostLead.lost === true, 'lost lead with managed projects retained (marked lost)')
  ok(!sm.hiddenLeads.some((l) => l.id === w.coord.id), 'lost lead with projects not in hiddenLeads')
  ok(!sm.archivedLeads.some((a) => a.id === w.coord.id), 'lost lead with projects not treated as archived')
  await actionFails(w.world, 'renameLead', { leadId: w.coord.id, name: '再改' }, /失联/)
  w.world.unload()
  console.log('T4 empty-hide / lost-retain / native-rename ok')
}

console.log('test-v10 passed, assertions: ' + passed)
process.exit(0)
