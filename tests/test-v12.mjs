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

// ===================== v1.2.0：逻辑收编、归档成员隔离、合并负责人恢复不改项目 =====================
console.log('test v1.2.0: linkedResources, archived resident excluded, merged lead restore, reconcile skips archived')
const summaryOf = async (world) => { const r = await world.getPage('summary'); equal(r.status, 200, 'summary status'); ok(r.body && r.body.ok, 'summary ok'); return r.body.data }

async function reloadWorld(name, dataDir, mainPath, opts = {}) {
  const w = new World()
  const main = w.createWorkspace(mainPath, name + '主区')
  if (typeof opts.mainId === 'string') equal(main.id, opts.mainId, name + ' main ws id aligns')
  for (const rw of (opts.roleWorkspaces || [])) { const x = w.createWorkspace(rw.diskPath, rw.name); equal(x.id, rw.id, name + ' role ws id aligns: ' + rw.id) }
  for (const ns of (opts.native || [])) { w.ensureSession(ns.id, { preset: 'ptc' }); for (const wsObj of w.workspaces.values()) if (wsObj.id === ns.workspaceId) wsObj.attachSession(ns.id); w.spawnNative(ns.id, { preset: 'ptc' }) }
  for (const id of (opts.attachMain || [])) main.attachSession(id)
  w.load(dataDir)
  await until(() => w.registeredTools.has('orch_inspect'), name + ' loaded')
  return { w, main }
}

// T1: summary 默认 linkedResources/关联字段为空；state 持久化的 linkedResources 透传到 summary.leads 与顶层
{
  const f = await freshWorld('v12t1')

  await mkProject(f.world, f.coord, '收编项目')
  let sm = await summaryOf(f.world)
  ok(sm.linkedResources && typeof sm.linkedResources === 'object', 't1 summary.linkedResources object')
  equal(sm.leads.length, 1, 't1 one lead')
  ok(Array.isArray(sm.leads[0].linkedWorkspaces) && sm.leads[0].linkedWorkspaces.length === 0, 't1 lead.linkedWorkspaces default empty')
  ok(Array.isArray(sm.leads[0].linkedSessions) && sm.leads[0].linkedSessions.length === 0, 't1 lead.linkedSessions default empty')
  equal(sm.leads[0].linkedUpdatedAt, null, 't1 lead.linkedUpdatedAt default null')
  const coordId = f.coord.id; const mainPath = path.join(f.dir, 'main')
  const stx0 = readState(f.dataDir); const mainId = stx0.mainWorkspaceId
  f.world.unload()
  const stx = readState(f.dataDir)
  stx.linkedResources = { [coordId]: { updatedAt: '2026-01-01T00:00:00.000Z', workspaces: [{ id: 'lw1', name: '〔编写〕内容编辑', path: 'E:\\\\x' }], sessions: [{ sessionId: 'sess-abc12345', name: '只回一个词：ok', openable: false }, { sessionId: 'sess-def67890', name: '普通会话', workspaceName: 'perInfo', openable: true }] } }
  writeState(f.dataDir, stx)
  const { w: w2 } = await reloadWorld('v12t1', f.dataDir, mainPath, { mainId, native: [{ id: coordId }] })
  await sleep(300)
  const sm2 = await summaryOf(w2)
  equal(sm2.leads.length, 1, 't1 lead still 1 after reload')
  equal(sm2.leads[0].linkedWorkspaces.length, 1, 't1 lead.linkedWorkspaces propagated')
  equal(sm2.leads[0].linkedWorkspaces[0].name, '〔编写〕内容编辑', 't1 linked workspace name')
  equal(sm2.leads[0].linkedSessions.length, 2, 't1 lead.linkedSessions propagated')
  equal(sm2.leads[0].linkedSessions[0].name, '只回一个词：ok', 't1 linked session name')
  equal(sm2.leads[0].linkedSessions[0].openable, false, 't1 linked session openable flag')
  equal(sm2.leads[0].linkedUpdatedAt, '2026-01-01T00:00:00.000Z', 't1 lead.linkedUpdatedAt')
  equal(sm2.linkedResources[coordId].workspaces[0].name, '〔编写〕内容编辑', 't1 top-level linkedResources')
  w2.unload()
  console.log('T1 linkedResources ok')
}

// T2: 归档常驻成员不计入成员数、不出现在 experts；显式复用被拒绝；省略 sessionId 不复用归档成员而新建常驻席
{
  const f = await freshWorld('v12t2')
  const p = await mkProject(f.world, f.coord, '归档成员项目')
  const t1 = await dispatchTask(f.world, f.coord, p.id, '研发任务A', { roleRef: 'developer' })
  const oldSid = t1.sessionId; const coordId = f.coord.id; const mainPath = path.join(f.dir, 'main')
  const before = readState(f.dataDir); const mainId = before.mainWorkspaceId
  const wsRec = before.workspaces[before.sessions[oldSid].workspaceId]
  f.world.unload()
  const stx = readState(f.dataDir)
  stx.sessions[oldSid].archived = true; stx.sessions[oldSid].archivedAt = '2026-12-27T00:00:00.000Z'
  writeState(f.dataDir, stx)
  const { w: w2 } = await reloadWorld('v12t2', f.dataDir, mainPath, { mainId, roleWorkspaces: [{ id: wsRec.id, diskPath: wsRec.diskPath, name: wsRec.name }], native: [{ id: oldSid }, { id: coordId }], attachMain: [coordId] })
  await sleep(400)
  let sm = await summaryOf(w2)
  equal(sm.leads.length, 1, 't2 one lead')
  equal(sm.sessions[oldSid].archived, true, 't2 archived member flagged archived in summary')
  equal(sm.sessions[oldSid].lost, false, 't2 live archived member not lost')
  equal((sm.leads[0].experts || []).filter((e) => e.sessionId === oldSid).length, 0, 't2 archived member excluded from lead experts')
  equal(sm.leads[0].experts.length, 0, 't2 lead has no active member after archive')
  await rejects(() => w2.tool('orch_dispatch', coordId, { projectId: p.id, title: '复用归档成员', brief: 'x', roleRef: 'developer', sessionId: oldSid }), /已归档\/停用/)
  const n2 = await queueTask(w2, { id: coordId }, p.id, '研发任务B', { roleRef: 'developer' })
  ok(n2.sessionId !== oldSid, 't2 archived member not reused; new resident seat created')
  sm = await summaryOf(w2)
  equal(sm.sessions[oldSid].archived, true, 't2 archived member remains archived')
  const act = (sm.leads[0].experts || []).filter((e) => e.sessionId === n2.sessionId)
  equal(act.length, 1, 't2 new resident seat listed as member')
  equal((sm.leads[0].experts || []).filter((e) => e.sessionId === oldSid).length, 0, 't2 archived member still excluded')
  w2.unload()
  console.log('T2 archived member ok')
}

// T3: 合并负责人（archivedLeads.projectIds=[] + mergedInto）恢复：项目状态不被改写；已归档成员不在有效列表
{
  const f = await freshWorld('v12t3')
  const p = await mkProject(f.world, f.coord, '合并项目')
  const coordId = f.coord.id; const mainPath = path.join(f.dir, 'main')
  const before = readState(f.dataDir); const mainId = before.mainWorkspaceId
  equal(before.projects[p.id].status, 'open', 't3 project initially open')
  f.world.unload()
  const stx = readState(f.dataDir)
  stx.archivedLeads['session-merged2'] = { archivedAt: '2026-12-27T00:00:00.000Z', by: 'v12-unify', reason: 'native', projectIds: [], mergedInto: coordId, name: '负责人2', nativeArchived: false }
  stx.sessions['session-merged2'] = { id: 'session-merged2', kind: 'coordinator', name: '负责人2', roleRef: 'dispatcher', workspaceId: mainId, archived: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z' }
  writeState(f.dataDir, stx)
  const { w: w2 } = await reloadWorld('v12t3', f.dataDir, mainPath, { mainId, native: [{ id: coordId }], attachMain: [coordId] })
  await sleep(300)
  let sm = await summaryOf(w2)
  ok(sm.archivedLeads.some((l) => l.id === 'session-merged2' && l.mergedInto === coordId), 't3 merged lead listed in archivedLeads with mergedInto')
  equal(sm.leads.length, 1, 't3 merged lead not an active lead')
  const beforeStatus = readState(f.dataDir).projects[p.id].status
  await w2.action('restoreLead', { leadId: 'session-merged2' })
  sm = await summaryOf(w2)
  const st3 = readState(f.dataDir)
  equal(st3.projects[p.id].status, beforeStatus, 't3 restore merged lead does not change project status')
  equal(st3.projects[p.id].pausedByLeadArchive, undefined, 't3 project not marked pausedByLeadArchive')
  ok(!st3.archivedLeads['session-merged2'], 't3 archivedLeads entry removed after restore')
  ok((st3.audit || []).some((a) => a.action === 'lead-restored' && String(a.detail).includes('session-merged2')), 't3 audit lead-restored recorded')
  equal(sm.leads.length, 1, 't3 merged lead (still archived native rec) not active after restore')
  w2.unload()
  console.log('T3 merged lead restore ok')
}

// T4: reconcile 跳过 archived 成员：无原生会话/未 attach 的归档成员不被标 lost，也不恢复为有效成员
{
  const f = await freshWorld('v12t4')
  const p = await mkProject(f.world, f.coord, '归档成员失联项目')
  const t = await dispatchTask(f.world, f.coord, p.id, '研发任务C', { roleRef: 'developer' })
  const sid = t.sessionId; const coordId = f.coord.id; const mainPath = path.join(f.dir, 'main')
  const before = readState(f.dataDir); const mainId = before.mainWorkspaceId
  const wsRec = before.workspaces[before.sessions[sid].workspaceId]
  f.world.unload()
  const stx = readState(f.dataDir)
  stx.sessions[sid].archived = true; stx.sessions[sid].archivedAt = '2026-12-27T00:00:00.000Z'
  writeState(f.dataDir, stx)
  // worker NOT live and NOT attached -> would be lost if not archived
  const { w: w2 } = await reloadWorld('v12t4', f.dataDir, mainPath, { mainId, roleWorkspaces: [{ id: wsRec.id, diskPath: wsRec.diskPath, name: wsRec.name }], native: [{ id: coordId }] })
  await sleep(1200)
  const sm = await summaryOf(w2)
  equal(sm.sessions[sid].archived, true, 't4 archived member stays archived after reconcile')
  equal(sm.sessions[sid].lost, false, 't4 archived member not marked lost by reconcile')
  equal((sm.leads[0].experts || []).filter((e) => e.sessionId === sid).length, 0, 't4 archived member not in experts')
  w2.unload()
  console.log('T4 reconcile skips archived ok')
}

console.log('test-v12 all passed, assertions: ' + passed)
process.exit(0)
