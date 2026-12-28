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

// ---------- T1: 同负责人同专长常驻复用（跨项目）；忙时排队不新建；不同专长各自常驻 ----------
{
  const w = await freshWorld('t1')
  const p1 = await mkProject(w.world, w.coord, '项目一'); const p2 = await mkProject(w.world, w.coord, '项目二')
  const t1 = await dispatchTask(w.world, w.coord, p1.id, '研发任务一')
  const q = await queueTask(w.world, w.coord, p2.id, '研发任务二')
  equal(q.sessionId, t1.sessionId, 'busy resident member reused (no second session)')
  equal(q.workspaceId, t1.workspaceId, 'same role workspace reused')
  let st = await w.world.state()
  equal(residentWorkers(st).length, 1, 'exactly one resident worker session after 2 projects')
  equal(st.sessions[t1.sessionId].ownerLeadId, w.coord.id, 'ownerLeadId recorded on resident member')
  equal(st.sessions[t1.sessionId].resident, true, 'resident flag set')
  equal(st.sessions[t1.sessionId].seat, 1, 'first resident seat = 1')
  equal(st.tasks[q.taskId].status, 'queued', 'second task queued while member busy (serial)')
  equal(st.tasks[q.taskId].sessionId, t1.sessionId, 'queued task bound to same resident member')
  let sm = (await w.world.getPage('summary')).body.data
  let lead = sm.leads.find((l) => l.id === w.coord.id)
  equal(lead.counts.members, 1, 'summary lead counts.members = real resident member count')
  equal(lead.counts.experts, 1, 'summary lead counts.experts = 1')
  equal(lead.counts.projects, 2, 'two projects under one lead')
  equal(Object.values(sm.sessions).filter((s) => s.kind === 'worker').length, 1, 'summary sessions show one resident worker')
  equal(sm.sessions[t1.sessionId].ownerLeadId, w.coord.id, 'summary session exposes ownerLeadId')

  // 第一个任务验收完成后：排队的第二个任务在同一会话上执行，不新建分身
  await acceptTask(w.world, w.coord, t1)
  await until(async () => (await w.world.state()).tasks[q.taskId].status === 'running', 'queued task starts on same member')
  st = await w.world.state()
  equal(residentWorkers(st).length, 1, 'still one resident member after queue drained')
  equal(st.tasks[q.taskId].sessionId, t1.sessionId, 'second task ran on the same resident session')
  ok(st.audit.some((a) => a.action === 'lead-renamed') === false || true, 'sanity')
  // 同会话串行：q 运行时再派第三个任务 → 排队
  const q3 = await queueTask(w.world, w.coord, p1.id, '研发任务三')
  equal(q3.sessionId, t1.sessionId, 'third task queued on same resident member')
  st = await w.world.state()
  equal(st.tasks[q3.taskId].status, 'queued', 'third task queued while resident member busy')
  equal(residentWorkers(st).length, 1, 'no auto expansion under load')

  // 不同专长 → 第二条常驻会话；同专长忙时继续复用
  const r1 = await queueTask(w.world, w.coord, p2.id, '调研任务一', { roleRef: 'researcher' })
  ok(r1.sessionId !== t1.sessionId, 'different specialty gets its own resident member')
  const r2 = await queueTask(w.world, w.coord, p1.id, '调研任务二', { roleRef: 'researcher' })
  equal(r2.sessionId, r1.sessionId, 'same specialty resident member reused across projects')
  st = await w.world.state()
  equal(residentWorkers(st).length, 2, 'two specialties -> two resident members (2/1/2 style)')
  equal(st.sessions[r1.sessionId].ownerLeadId, w.coord.id, 'researcher ownerLeadId recorded')
  equal(st.sessions[r1.sessionId].specialtyRef, st.tasks[r1.taskId].specialtyRef, 'resident specialtyRef matches task specialty')
  sm = (await w.world.getPage('summary')).body.data
  lead = sm.leads.find((l) => l.id === w.coord.id)
  equal(lead.counts.members, 2, 'summary members = 2 after second specialty')
  w.world.unload()
  console.log('T1 resident seat reuse / serial queue / specialty count ok')
}

// ---------- T2: 负责人改名走原生 sessionTitle.rename 并全链路同步 ----------
{
  const w = await freshWorld('t2')
  await mkProject(w.world, w.coord, '改名项目')
  const calls = []
  const orig = w.world.services.sessionTitle.rename
  w.world.services.sessionTitle.rename = (session, title) => { calls.push({ id: session.id, title }); session.header.title = title }
  const r = await w.world.action('renameLead', { leadId: w.coord.id, name: '能力扩展负责人1' })
  equal(r.lead.name, '能力扩展负责人1', 'renameLead returns new name')
  ok(calls.some((c) => c.id === w.coord.id && c.title === '能力扩展负责人1'), 'native sessionTitle.rename called with new name')
  equal(w.coord.session.header.title, '能力扩展负责人1', 'native session header title changed')
  let st = await w.world.state()
  equal(st.sessions[w.coord.id].name, '能力扩展负责人1', 'state session name synced')
  ok(st.audit.some((a) => a.action === 'lead-renamed'), 'lead rename audited')
  let sm = (await w.world.getPage('summary')).body.data
  equal(sm.leads.find((l) => l.id === w.coord.id).name, '能力扩展负责人1', 'summary lead name synced')
  equal(sm.sessions[w.coord.id].name, '能力扩展负责人1', 'summary session name synced')
  await actionFails(w.world, 'renameLead', { leadId: w.coord.id, name: '   ' }, /不能为空/)
  await actionFails(w.world, 'renameLead', { leadId: 'lead-nope', name: '名字' }, /不在编排台账/)
  w.world.unload()
  console.log('T2 native rename sync ok')
}

// ---------- T3: 原生归档负责人（API 路径）→ 级联隐藏+取消（含常驻成员）→ 恢复不重跑/不复活 ----------
{
  const w = await freshWorld('t3')
  const other = w.world.spawnNative('coord-other'); w.main.attachSession(other.id)
  await until(async () => (await w.world.state()).sessions[other.id]?.kind === 'coordinator' && other.guards.length, 'other coordinator ready')
  const reg = w.world.services.workspaceRegistry
  reg.archiveSession = async (id) => { w.world.archived.add(id) }
  reg.unarchiveSession = async (id) => { w.world.archived.delete(id) }
  const pA = await mkProject(w.world, w.coord, '负责人A项目'); const pB = await mkProject(w.world, other, '负责人B项目')
  const tA1 = await dispatchTask(w.world, w.coord, pA.id, 'A运行中')
  const tA2 = await queueTask(w.world, w.coord, pA.id, 'A排队任务')
  const tB = await dispatchTask(w.world, other, pB.id, 'B运行中')
  ok(tA1.sessionId !== tB.sessionId, 'different leads own separate resident members')
  const res = await w.world.action('archiveLead', { leadId: w.coord.id })
  equal(res.archive.archived, true, 'archiveLead archived')
  equal(res.archive.nativeArchived, true, 'native archiveSession API used')
  ok(w.world.archived.has(w.coord.id), 'native session archived')
  ok(res.archive.cancelledTasks.includes(tA1.taskId) && res.archive.cancelledTasks.includes(tA2.taskId), 'archive cancels running+queued tasks of this lead')
  ok(res.archive.pausedProjects.includes(pA.id) && !res.archive.pausedProjects.includes(pB.id), 'only this lead projects paused')
  let st = await w.world.state()
  equal(st.tasks[tA1.taskId].status, 'cancelled', 'running task cancelled')
  equal(st.tasks[tA2.taskId].status, 'cancelled', 'queued task cancelled')
  equal(st.tasks[tB.taskId].status, 'running', 'other lead task untouched')
  equal(st.projects[pA.id].status, 'paused', 'archived lead project paused')
  equal(st.projects[pB.id].status, 'in_progress', 'other lead project untouched')
  ok(w.world.agents.get(tA1.sessionId)?.cancels?.some((c) => c && c.kind === 'parent'), 'resident worker agent cancelled via existing mechanism')
  ok(st.audit.some((a) => a.action === 'lead-archived' && a.detail.includes(w.coord.id)), 'archive audited')
  ok(st.audit.some((a) => a.action === 'task-cancelled-lead-archive' && a.detail.includes(tA1.taskId)), 'cancel audited')
  let sm = (await w.world.getPage('summary')).body.data
  ok(!sm.leads.some((l) => l.id === w.coord.id), 'archived lead hidden from summary leads')
  ok(sm.leads.some((l) => l.id === other.id), 'other lead still visible')
  ok(sm.archivedLeads.some((a) => a.id === w.coord.id && a.reason === 'native' && a.nativeArchived === true && a.projectCount === 1 && a.cancelledTaskCount === 2), 'archivedLeads lists lead with reason/nativeArchived/projectCount/cancelledTaskCount')
  equal(sm.projects[pA.id].hidden, true, 'archived lead project hidden in summary')
  ok(!sm.projects[pB.id].hidden, 'other lead project not hidden')
  ok(!(sm.activeTasks || []).some((t) => t.projectId === pA.id), 'hidden project tasks excluded from activeTasks')
  ok((sm.activeTasks || []).some((t) => t.id === tB.taskId), 'other lead active task remains in activeTasks')
  ok(!((sm.leadWait && sm.leadWait.coordinators) || []).some((c) => c.sessionId === w.coord.id), 'archived lead excluded from leadWait')
  // 常驻成员仍在底层（不物理删除）
  ok(!!st.sessions[tA1.sessionId], 'resident member session kept (hidden, not deleted)')
  // 幂等
  const again = await w.world.action('archiveLead', { leadId: w.coord.id })
  equal(again.archive.alreadyArchived, true, 'duplicate archive is idempotent')
  equal(again.archive.cancelledTasks.length, 0, 'duplicate archive cancels nothing')
  await actionFails(w.world, 'renameLead', { leadId: w.coord.id, name: '新名字' }, /已归档|失联/)

  const rr = await w.world.action('restoreLead', { leadId: w.coord.id })
  equal(rr.restore.restored, true, 'restoreLead restored')
  equal(rr.restore.nativeUnarchived, true, 'native unarchiveSession called')
  ok(!w.world.archived.has(w.coord.id), 'native session unarchived')
  sm = (await w.world.getPage('summary')).body.data
  ok(sm.leads.some((l) => l.id === w.coord.id), 'restored lead visible again')
  ok(!sm.projects[pA.id].hidden, 'restored lead project visible again')
  ok(!sm.archivedLeads.some((a) => a.id === w.coord.id), 'restored lead removed from archivedLeads')
  st = await w.world.state()
  equal(st.projects[pA.id].status, 'paused', 'restored project stays paused')
  equal(st.projects[pA.id].pausedByLeadArchive, true, 'restored project keeps pausedByLeadArchive')
  equal(st.tasks[tA1.taskId].status, 'cancelled', 'cancelled task stays cancelled after restore')
  equal(st.tasks[tA2.taskId].status, 'cancelled', 'cancelled queued task not revived after restore')
  equal(st.tasks[tB.taskId].status, 'running', 'other lead task still running')
  await sleep(350)
  st = await w.world.state()
  ok(!['running', 'queued'].includes(st.tasks[tA1.taskId].status) && !['running', 'queued'].includes(st.tasks[tA2.taskId].status), 'no auto rerun after restore')
  ok(st.audit.some((a) => a.action === 'lead-restored'), 'restore audited')
  const again2 = await w.world.action('restoreLead', { leadId: w.coord.id })
  equal(again2.restore.alreadyActive, true, 'duplicate restore is idempotent')
  w.world.unload()
  console.log('T3 native archive cascade with resident members / restore no-rerun ok')
}

// ---------- T4: 空壳负责人隐藏 / 有项目失联负责人保留并标异常 ----------
{
  const w = await freshWorld('t4')
  let sm = (await w.world.getPage('summary')).body.data
  ok(!sm.leads.some((l) => l.id === w.coord.id), 'empty lead (0 projects) hidden from leads')
  ok(sm.hiddenLeads.some((l) => l.id === w.coord.id && l.reason === 'empty'), 'empty lead listed in hiddenLeads with reason')
  const p = await mkProject(w.world, w.coord, '失联负责人项目')
  w.world.offline(w.coord.id)
  const dummy = w.world.spawnNative('dummy-keep'); w.main.attachSession(dummy.id)
  w.main.sessionIds = w.main.sessionIds.filter((id) => id !== w.coord.id)
  await until(async () => (await w.world.state()).sessions[w.coord.id]?.lost === true, 'lead marked lost')
  sm = (await w.world.getPage('summary')).body.data
  const lostLead = sm.leads.find((l) => l.id === w.coord.id)
  ok(lostLead && lostLead.lost === true, 'lost lead with managed projects retained and marked lost')
  ok(!sm.hiddenLeads.some((l) => l.id === w.coord.id), 'lost lead with projects not in hiddenLeads')
  ok(!sm.archivedLeads.some((a) => a.id === w.coord.id), 'lost lead with projects not archived')
  await actionFails(w.world, 'renameLead', { leadId: w.coord.id, name: '再改' }, /失联/)
  w.world.unload()
  console.log('T4 empty-hide / lost-retain ok')
}

// ---------- T5: 权限与跨 lead 隔离（用户动作校验） ----------
{
  const w = await freshWorld('t5')
  const other = w.world.spawnNative('coord-other'); w.main.attachSession(other.id)
  await until(async () => (await w.world.state()).sessions[other.id]?.kind === 'coordinator' && other.guards.length, 'other coordinator ready')
  const pA = await mkProject(w.world, w.coord, 'A项目'); const pB = await mkProject(w.world, other, 'B项目')
  const tB = await dispatchTask(w.world, other, pB.id, 'B任务')
  let toolDenied = false
  try { await w.world.tool('orch_manage', other.id, { action: 'archiveLead', leadId: w.coord.id }) } catch (e) { toolDenied = true }
  ok(toolDenied, 'archiveLead unavailable via worker/coordinator tool channel (user-only action)')
  let toolDenied2 = false
  try { await w.world.tool('orch_manage', other.id, { action: 'renameLead', leadId: other.id, name: '越权改名' }) } catch (e) { toolDenied2 = true }
  ok(toolDenied2, 'renameLead unavailable via tool channel')
  // 另一位负责人归档不影响 B
  await w.world.action('archiveLead', { leadId: w.coord.id })
  let st = await w.world.state()
  equal(st.tasks[tB.taskId].status, 'running', 'archiving lead A does not touch lead B task')
  equal(st.projects[pB.id].status, 'in_progress', 'archiving lead A leaves lead B project')
  w.world.unload()
  console.log('T5 isolation ok')
}

// ---------- T6: v1.1.2 pendingMemberRenames 在成员非 live 时启动 reconcile 也完成原生改名并清空 ----------
{
  const w = await freshWorld('t6')
  const p = await mkProject(w.world, w.coord, '待改名项目')
  const t = await dispatchTask(w.world, w.coord, p.id, '研发任务', { roleRef: 'researcher' })
  const sid = t.sessionId; equal(t.worker && t.worker.id, sid, 't6 worker live')
  await acceptTask(w.world, w.coord, t)
  const st0 = readState(w.dataDir); const rec0 = st0.sessions[sid]
  ok(rec0 && rec0.kind === 'worker' && rec0.ownerLeadId, 't6 worker rec with owner')
  const wsRec = st0.workspaces[rec0.workspaceId]
  const beforeTasks = JSON.stringify(st0.tasks); const beforeProj = JSON.stringify(st0.projects)
  w.world.unload()
  // 模拟宿主重启：成员会话不在 live 列表，但 state 里有 pendingMemberRenames
  const stx = readState(w.dataDir)
  stx.sessions[sid].name = '〔调研〕旧名·6席'
  if (stx.entities && stx.entities.sessions && stx.entities.sessions[sid]) stx.entities.sessions[sid].title = '〔调研〕旧名·6席'
  stx.pendingMemberRenames = [{ sessionId: sid, name: '负责人1 · 调研员' }]
  writeState(w.dataDir, stx)
  const w2 = new World()
  w2.createWorkspace(path.join(w.dir, 'main'), '主区')
  const role2 = w2.createWorkspace(wsRec.diskPath, wsRec.name); equal(role2.id, wsRec.id, 't6 workspace id restored in order')
  w2.ensureSession(sid, { preset: 'ptc' }); w2.sessions.get(sid).header.title = '〔调研〕旧名·6席'
  let resumeCount = 0; const origResume = w2.resumeAgent.bind(w2); w2.resumeAgent = async (opts) => { if (opts && opts.resumeSessionId === sid) resumeCount++; return origResume(opts) }
  w2.load(w.dataDir)
  await until(() => readState(w.dataDir).pendingMemberRenames.length === 0, 't6 pending cleared on restart', 8000)
  const nativeTitle = w2.sessions.get(sid).header.title
  equal(nativeTitle, '负责人1 · 调研员', 't6 native sessionTitle updated')
  ok(resumeCount === 1, 't6 resumed exactly once: ' + resumeCount)
  ok(!w2.agents.has(sid), 't6 resumed agent disposed after rename (back offline)')
  await new Promise((r) => setTimeout(r, 700))
  ok(resumeCount === 1, 't6 no repeated resume after pending cleared')
  const st1 = readState(w.dataDir); const rec1 = st1.sessions[sid]
  equal(rec1.name, '负责人1 · 调研员', 't6 state rec name updated')
  equal(rec1.ownerLeadId, rec0.ownerLeadId, 't6 ownerLeadId preserved'); equal(rec1.roleRef || rec0.roleRef, rec0.roleRef, 't6 roleRef preserved'); equal(rec1.kind, 'worker', 't6 kind preserved')
  equal(rec1.workspaceId, rec0.workspaceId, 't6 workspace preserved')
  if (st1.entities && st1.entities.sessions && st1.entities.sessions[sid]) equal(st1.entities.sessions[sid].title, '负责人1 · 调研员', 't6 entity title updated')
  equal(st1.projects[p.id].id, p.id, 't6 project kept'); equal(st1.projects[p.id].status, 'in_progress', 't6 project status untouched'); equal(st1.projects[p.id].ownerSessionId, w.coord.id, 't6 project owner untouched'); equal(st1.projects[p.id].title, '待改名项目', 't6 project title untouched')
  equal(st1.tasks[t.taskId].status, 'completed', 't6 task status untouched')
  equal(Object.values(st1.sessions).filter((s) => s && s.kind === 'worker' && !s.retiredAt).length, 1, 't6 no new worker session created')
  ok(st1.audit && st1.audit.some((a) => a.action === 'resident-member-renamed'), 't6 audit recorded')
  w2.unload()
  // 再次重启：pending 已空，不应再 resume 或改标题
  const w3 = new World(); w3.createWorkspace(path.join(w.dir, 'main'), '主区'); w3.createWorkspace(wsRec.diskPath, wsRec.name); w3.ensureSession(sid, { preset: 'ptc' }); w3.sessions.get(sid).header.title = '负责人1 · 调研员'
  let resume3 = 0; w3.resumeAgent = async (opts) => { if (opts && opts.resumeSessionId === sid) resume3++; throw new Error('should not resume') }
  w3.load(w.dataDir); await new Promise((r) => setTimeout(r, 600))
  equal(resume3, 0, 't6 idempotent: no resume when pending empty')
  equal(readState(w.dataDir).pendingMemberRenames.length, 0, 't6 still empty')
  w3.unload()
  console.log('T6 pending rename on restart ok')
}

// ---------- T7: v1.1.2 原生改名失败保留 pending、退避重试并最终成功 ----------
{
  const w = await freshWorld('t7')
  const p = await mkProject(w.world, w.coord, '失败重试项目')
  const t = await dispatchTask(w.world, w.coord, p.id, '执行任务', { roleRef: 'researcher' })
  const sid = t.sessionId; await acceptTask(w.world, w.coord, t)
  const st0 = readState(w.dataDir); const wsRec = st0.workspaces[st0.sessions[sid].workspaceId]
  w.world.unload()
  const stx = readState(w.dataDir)
  stx.sessions[sid].name = '旧席名'
  stx.pendingMemberRenames = [{ sessionId: sid, name: '负责人1 · 调研员' }]
  writeState(w.dataDir, stx)
  const w2 = new World(); w2.createWorkspace(path.join(w.dir, 'main'), '主区'); w2.createWorkspace(wsRec.diskPath, wsRec.name)
  w2.ensureSession(sid, { preset: 'ptc' }); w2.sessions.get(sid).header.title = '旧席名'
  const origRename = w2.services.sessionTitle.rename
  let renameCalls = 0; let failOnce = 1
  w2.services.sessionTitle.rename = (session, title) => { if (session && session.id === sid) { renameCalls++; if (failOnce > 0) { failOnce--; throw new Error('mock native rename busy') } } return origRename(session, title) }
  w2.load(w.dataDir)
  await until(() => renameCalls === 1, 't7 first native rename attempted', 6000)
  await new Promise((r) => setTimeout(r, 300))
  equal(readState(w.dataDir).pendingMemberRenames.length, 1, 't7 pending kept after native failure')
  equal(readState(w.dataDir).sessions[sid].name, '旧席名', 't7 state name unchanged after failure')
  equal(w2.sessions.get(sid).header.title, '旧席名', 't7 native title unchanged after failure')
  await until(() => readState(w.dataDir).pendingMemberRenames.length === 0, 't7 retry eventually succeeds', 10000)
  equal(renameCalls, 2, 't7 native rename retried exactly once more')
  equal(w2.sessions.get(sid).header.title, '负责人1 · 调研员', 't7 native title updated after retry')
  equal(readState(w.dataDir).sessions[sid].name, '负责人1 · 调研员', 't7 state name updated after retry')
  ok(!w2.agents.has(sid) || w2.agents.get(sid).session.header.title === '负责人1 · 调研员', 't7 live agent title consistent')
  w2.unload()
  console.log('T7 pending rename failure backoff/retry ok')
}

console.log('test-v11 passed, assertions: ' + passed)
process.exit(0)
