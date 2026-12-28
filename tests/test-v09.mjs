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
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-orchestrator-v09-'))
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
async function acceptTask(world,coord,t,msg){
  const st=await world.state(); const ws=st.workspaces[t.workspaceId]
  if(ws&&ws.diskPath){fs.mkdirSync(ws.diskPath,{recursive:true});fs.writeFileSync(path.join(ws.diskPath,'artifact.txt'),'done-v1')}
  await finishTask(world,coord,t.worker,t.taskId,msg||'完成',{artifacts:['artifact.txt']})
  return world.tool('orch_manage',coord.id,{action:'accept',taskId:t.taskId})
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


// ============================ v0.9 组织视图与项目完成/终止/追加 ============================
import { deriveLeads } from '../index.js'


// ---------- 纯函数：deriveLeads 聚合 / 兼容 ----------
{
  const baseSessions = {
    lead1: { id: 'lead1', kind: 'coordinator', workspaceId: 'ws-1', name: '总控', roleRef: 'dispatcher' },
    lead2: { id: 'lead2', kind: 'coordinator', workspaceId: 'ws-1', name: '总控', roleRef: 'dispatcher' },
    leadOther: { id: 'leadOther', kind: 'coordinator', workspaceId: 'ws-2', name: '别的区总控' },
    leadRetired: { id: 'leadRetired', kind: 'coordinator', workspaceId: 'ws-1', name: '旧总控', retiredAt: '2026-01-01T00:00:00.000Z' },
  }
  const roles = { developer: { label: '研发员', instructions: '按任务实现并自测' }, dispatcher: { label: '总控' } }
  const specialties = { 'sp-dev': { id: 'sp-dev', label: '研发员', roleRef: 'developer', instructions: '负责研发实现' } }
  const projects = {
    p1: { id: 'p1', title: '项目甲', status: 'open', ownerSessionId: 'lead1', team: [
      { sessionId: 's1a', specialtyRef: 'sp-dev', roleRef: 'developer', name: '张三', state: 'idle', taskCount: 2, taskId: null, taskTitle: '', lastTaskTitle: '任务一', lastActivityAt: '2026-01-02T00:00:00.000Z' },
      { sessionId: 's1b', specialtyRef: 'sp-qa', roleRef: 'qa', name: '李四', state: 'running', taskCount: 1, taskId: 't2', taskTitle: '任务二', lastActivityAt: '2026-01-03T00:00:00.000Z' },
    ], waiting: { running: 1, queued: 0, dependency: 0, review: 0, owner: 0, interrupt: 0, lost: 0, failed: 0, question: 0, proposal: 0 } },
    p2: { id: 'p2', title: '项目乙', status: 'open', ownerSessionId: 'lead1', team: [
      { sessionId: 's2a', specialtyRef: 'sp-dev', roleRef: 'developer', name: '张三', state: 'idle', taskCount: 1, lastTaskTitle: '任务三', lastActivityAt: '2026-01-04T00:00:00.000Z' },
    ], waiting: {} },
    p3: { id: 'p3', title: '项目丙', status: 'done', ownerSessionId: 'lead2', team: [], waiting: {} },
  }
  const tasks = [
    { id: 't1', projectId: 'p1', status: 'completed' },
    { id: 't2', projectId: 'p1', status: 'running' },
    { id: 't3', projectId: 'p2', status: 'queued' },
  ]
  const leads = deriveLeads({ sessions: baseSessions, projects, tasks, roles, specialties, workspaces: { 'ws-1': { name: '主区' }, 'ws-2': { name: '副区' } }, entities: { sessions: { lead1: { roleCard: { instructions: '统筹主区研发' } } }, workspaces: {} }, mainWorkspaceId: 'ws-1' })
  equal(leads.length, 2, '仅主工作区有效负责人 + 项目 owner 进入 leads')
  ok(leads.some((l) => l.id === 'lead1') && leads.some((l) => l.id === 'lead2'), 'lead1/lead2 都在')
  ok(!leads.some((l) => l.id === 'leadOther'), '非主工作区 coordinator 不计')
  ok(!leads.some((l) => l.id === 'leadRetired'), '已退休 coordinator 不计')
  const l1 = leads.find((l) => l.id === 'lead1')
  equal(l1.name.includes('总控 总控'), false, '负责人名字不重复')
  ok(l1.name && l1.duty, '负责人有名字与职责')
  equal(l1.counts.projects, 2, 'lead1 项目数')
  equal(l1.counts.activeProjects, 2, 'lead1 进行中项目数')
  equal(l1.experts.length, 2, '同一专家跨项目聚合为一个（sp-dev 两项目=1 人 + sp-qa）')
  const dev = l1.experts.find((e) => e.specialtyRef === 'sp-dev')
  ok(dev, '研发专家 exists')
  equal(dev.threads.length, 2, '专家跨项目保留两条线程')
  ok(dev.threads.some((t) => t.sessionId === 's1a' && t.projectId === 'p1'), '线程1 session 保留')
  ok(dev.threads.some((t) => t.sessionId === 's2a' && t.projectId === 'p2'), '线程2 session 独立')
  equal(dev.name.includes('· 4席'), false, '专家名不带席位后缀')
  ok(/专家$/.test(dev.name), '专家名带专家语义: ' + dev.name)
  equal(dev.state, 'idle', '空闲专家保持 idle 状态可见')
  equal(dev.counts.projects, 2, '专家项目数')
  const qa = l1.experts.find((e) => e.specialtyRef === 'sp-qa')
  equal(qa.state, 'running', '执行中专家状态')
  equal(l1.projects.find((p) => p.id === 'p1').counts.total, 2, '项目任务计数')
  equal(l1.projects.find((p) => p.id === 'p1').counts.active, 1, '项目活跃任务计数')
  const l2 = leads.find((l) => l.id === 'lead2')
  equal(l2.counts.projects, 1, 'lead2 项目数')
  equal(l2.experts.length, 0, '无专家项目 experts 为空数组')
  ok(Array.isArray(l2.projects) && l2.projects[0].id === 'p3', 'lead2 项目摘要')

  // 旧数据容错：缺失 rec、缺失 roleCard/specialty、缺 waiting/team、worker 跨项目共享 session
  const legacy = deriveLeads({ sessions: {
    orphan: { id: 'orphan', kind: 'coordinator', workspaceId: 'ws-1', name: '总控 总控' },
    wX: { id: 'wX', kind: 'worker', name: '老工人' },
  }, projects: {
    pOld: { id: 'pOld', title: '旧项目', status: 'open', ownerSessionId: 'goneLead', team: [
      { sessionId: 'wX', roleRef: 'developer', name: '王五', state: 'frozen' },
      { sessionId: 'wY', specialtyRef: 'missingSp', name: '', state: 'weird', taskCount: 'x' },
    ] },
    pNoTeam: { id: 'pNoTeam', title: '无团队', status: 'open', ownerSessionId: 'orphan' },
  }, tasks: [{ id: 't9', projectId: 'pOld', status: 'failed' }], roles: {}, specialties: {}, entities: {}, workspaces: {}, mainWorkspaceId: 'ws-1' })
  ok(Array.isArray(legacy), '旧数据不崩溃')
  { const o = legacy.find((l) => l.id === 'orphan'); ok(o && o.name && !/总控s+总控|负责人s+负责人/.test(o.name), '重复词旧名被清洗: ' + (o && o.name)) }
  const missing = legacy.find((l) => l.id === 'goneLead')
  ok(missing, '失联负责人（缺失 rec）也列出')
  equal(missing.found, false, '缺失 rec found=false')
  equal(missing.state, 'error', '缺失 rec 标为异常')
  const oldProj = legacy.find((l) => l.id === 'orphan').projects.find((p) => p.id === 'pNoTeam')
  ok(oldProj && oldProj.counts, '缺 team 的项目返回计数结构')
  ok(legacy.find((l) => l.id === 'goneLead').experts.length >= 1, '缺 specialty/state 的成员仍聚合')
  ok(legacy.find((l) => l.id === 'goneLead').experts.every((e) => e.name && !/·\s*\d+席/.test(e.name)), '旧专家名有效')
}
console.log('  ✓ deriveLeads 聚合/兼容')

// ---------- 真实世界：createProjectForLead / 追加 / 完成 / 终止 / summary ----------
{
  const { world, dataDir, coord } = await freshWorld('v09a')
  const st0 = await world.state()
  const beforeSessions = Object.keys(st0.sessions).length

  // 1) 已有负责人名下新建项目：无新 lead 会话，初始消息送达
  const r1 = await world.action('createProjectForLead', { ownerSessionId: coord.id, title: '联动项目甲', brief: '目标：联动甲', acceptance: '验收：可用', accessMode: 'workspace' })
  const c1 = r1.created
  ok(c1 && c1.reusedLead === true, 'reusedLead=true')
  equal(c1.sessionId, coord.id, '复用负责人会话')
  const st1 = await world.state()
  equal(Object.keys(st1.sessions).length, beforeSessions, '未新建任何会话（无新 lead）')
  equal(st1.sessions[coord.id].kind, 'coordinator', '负责人仍 coordinator')
  const pA = st1.projects[c1.projectId]
  equal(pA.ownerSessionId, coord.id, 'project owner=lead')
  equal(pA.status, 'in_progress', '新项目 in_progress')
  equal(pA.title, '联动项目甲', 'title')
  equal(pA.brief, '目标：联动甲', 'brief')
  equal(pA.acceptance, '验收：可用', 'acceptance')
  equal(pA.accessMode, 'workspace', 'accessMode')
  ok(coord.followups.some((m) => txt(m).includes('联动项目甲') && txt(m).includes('目标：联动甲') && txt(m).includes('验收：可用') && txt(m).includes('新项目')), '初始项目消息发给负责人会话')
  ok((readState(dataDir).audit || []).some((a) => a.action === 'project-created-by-user'), 'audit project-created-by-user')

  // 2) 参数/权限校验
  await actionFails(world, 'createProjectForLead', { ownerSessionId: '', title: 'x', brief: 'y' }, /负责人/)
  await actionFails(world, 'createProjectForLead', { ownerSessionId: 'no-such-lead', title: 'x', brief: 'y' }, /负责人/)
  const dA = await dispatchTask(world, coord, c1.projectId, '任务A1')
  ok(dA.taskId && dA.sessionId, 'dispatch 任务A1')
  await actionFails(world, 'createProjectForLead', { ownerSessionId: dA.worker.id, title: 'x', brief: 'y' }, /负责人会话不存在或不可用/)
  await actionFails(world, 'createProjectForLead', { ownerSessionId: coord.id, title: 'x', brief: 'y', accessMode: 'weird' }, /accessMode/)

  // 3) 消息投递失败回滚
  const beforeProjects = Object.keys((await world.state()).projects).length
  coord.followup = () => { throw new Error('mock-delivery-fail') }
  try { await actionFails(world, 'createProjectForLead', { ownerSessionId: coord.id, title: '回滚项目', brief: 'b' }, /已回滚/) } finally { delete coord.followup }
  const stR = await world.state()
  equal(Object.keys(stR.projects).length, beforeProjects, '回滚后项目数不变')
  ok(!Object.values(stR.projects).some((p) => p.title === '回滚项目'), '回滚项目未保留')
  ok((readState(dataDir).audit || []).some((a) => a.action === 'project-create-rollback'), 'rollback audit')

  // 4) 追加内容：写入项目更新记录 + 发消息给负责人，不新建会话/任务
  const sessionsBeforeAppend = Object.keys(stR.sessions).length
  const tasksBeforeAppend = Object.keys(stR.tasks).length
  const rApp = await world.action('appendProjectInstruction', { projectId: c1.projectId, instruction: '把接口文档补齐，优先处理登录' })
  ok(rApp.instruction && /把接口文档补齐/.test(rApp.instruction.text), 'instruction entry 返回')
  equal(rApp.sessionId, coord.id, '追加内容发送给同一负责人会话')
  const diskApp = readState(dataDir)
  const upd = diskApp.projects[c1.projectId].updates || []
  ok(upd.some((u) => u.type === 'instruction' && u.text.includes('把接口文档补齐') && u.at), '项目 updates 持久化')
  ok(coord.followups.some((m) => txt(m).includes('【追加内容】') && txt(m).includes('联动项目甲') && txt(m).includes('把接口文档补齐') && txt(m).includes('请更新项目计划')), '追加消息发送')
  const stAp = await world.state()
  equal(Object.keys(stAp.sessions).length, sessionsBeforeAppend, '追加不新建会话')
  equal(Object.keys(stAp.tasks).length, tasksBeforeAppend, '追加不自动新建任务')
  ok((readState(dataDir).audit || []).some((a) => a.action === 'project-instruction'), 'audit project-instruction')
  await actionFails(world, 'appendProjectInstruction', { projectId: c1.projectId, instruction: '   ' }, /文本不能为空/)
  await actionFails(world, 'appendProjectInstruction', { projectId: 'proj-nope', instruction: 'x' }, /项目不存在/)
  // 追加失败回滚
  coord.followup = () => { throw new Error('mock-append-fail') }
  try { await actionFails(world, 'appendProjectInstruction', { projectId: c1.projectId, instruction: '回滚追加' }, /已回滚/) } finally { delete coord.followup }
  ok(!(readState(dataDir).projects[c1.projectId].updates || []).some((u) => u.text === '回滚追加'), '追加失败后 updates 回滚')
  ok((readState(dataDir).audit || []).some((a) => a.action === 'project-instruction-rollback'), '追加回滚 audit')

  // 5) 完成：有未结束任务时禁用（给出数量与原因）
  await actionFails(world, 'completeProject', { projectId: c1.projectId }, /还有 1 个未结束任务.*不能标记完成/)
  // 无任务项目可完成
  const c2 = (await world.action('createProjectForLead', { ownerSessionId: coord.id, title: '可完成项目', brief: 'b' })).created
  await world.action('completeProject', { projectId: c2.projectId })
  const stC = await world.state()
  equal(stC.projects[c2.projectId].status, 'done', '空项目 done')
  ok(stC.projects[c2.projectId].completedAt, 'completedAt 记录')
  equal(readState(dataDir).projects[c2.projectId].completedBy, 'user', 'completedBy=user')
  ok((readState(dataDir).audit || []).some((a) => a.action === 'project-completed'), 'audit project-completed')
  await actionFails(world, 'completeProject', { projectId: c2.projectId }, /已完成/)
  await actionFails(world, 'terminateProject', { projectId: c2.projectId }, /已完成.*不能终止/)
  await actionFails(world, 'appendProjectInstruction', { projectId: c2.projectId, instruction: 'x' }, /已结束/)
  await actionFails(world, 'completeProject', { projectId: 'proj-missing' }, /项目不存在/)

  // 6) 终止：取消未结束任务、取消 running agent、保留历史与产物、不误伤其他项目/负责人
  const cT = (await world.action('createProjectForLead', { ownerSessionId: coord.id, title: '将终止项目', brief: 'b' })).created
  const dT1 = await dispatchTask(world, coord, cT.projectId, '终止任务一', { roleRef: 'executor' })
  const dT2 = await queueTask(world, coord, cT.projectId, '终止任务二', { roleRef: 'executor' })
  dT1.worker.status = 'running'
  const cO = (await world.action('createProjectForLead', { ownerSessionId: coord.id, title: '旁观项目', brief: 'b' })).created
  const dO = await dispatchTask(world, coord, cO.projectId, '旁观任务', { roleRef: 'researcher' })
  dO.worker.status = 'running'
  const totalTasksBefore = Object.keys((await world.state()).tasks).length
  const rT = await world.action('terminateProject', { projectId: cT.projectId, reason: '需求取消' })
  ok(rT.terminated && rT.terminated.projectId === cT.projectId, 'terminated.projectId 返回')
  ok(rT.terminated.cancelledTasks.includes(dT1.taskId) && rT.terminated.cancelledTasks.includes(dT2.taskId), '取消全部未结束任务')
  const stT = await world.state()
  equal(stT.projects[cT.projectId].status, 'cancelled', 'project cancelled')
  equal(stT.projects[cT.projectId].cancelReason, '需求取消', 'cancelReason 记录')
  ok(stT.projects[cT.projectId].cancelledAt, 'cancelledAt 记录')
  for (const id of [dT1.taskId, dT2.taskId]) { equal(stT.tasks[id].status, 'cancelled', 'task cancelled ' + id); equal(stT.tasks[id].cancelledAt !== undefined, true, 'task cancelledAt ' + id) }
  ok(dT1.worker.cancels && dT1.worker.cancels.some((c) => c && c.kind === 'parent'), 'running agent 收到取消')
  equal(stT.tasks[dO.taskId].status !== 'cancelled', true, '其他项目任务不受影响')
  equal(stT.tasks[dO.taskId].status !== 'cancelReason', true, '其他项目任务无取消标记')
  equal(stT.projects[cO.projectId].status, 'in_progress', '其他项目不受影响')
  ok(stT.sessions[coord.id] && !(coord.cancels && coord.cancels.length), '负责人会话未被取消')
  ok(stT.sessions[dT1.sessionId], '任务会话/历史保留')
  equal(Object.keys(stT.tasks).length, totalTasksBefore, '历史任务记录保留')
  const diskT = readState(dataDir)
  ok((diskT.audit || []).some((a) => a.action === 'project-terminated'), 'audit project-terminated')
  ok((diskT.audit || []).some((a) => a.action === 'task-cancelled-project'), 'audit task-cancelled-project')
  await actionFails(world, 'terminateProject', { projectId: cT.projectId }, /已终止/)
  await actionFails(world, 'completeProject', { projectId: cT.projectId }, /已终止.*不能/)
  await actionFails(world, 'appendProjectInstruction', { projectId: cT.projectId, instruction: 'x' }, /已结束/)

  // 7) summary 投影：leads / 项目 team / 兼容旧字段
  const sumR = await world.getPage('summary'); equal(sumR.status, 200, 'summary HTTP200'); const stS = sumR.body.data
  const lead = (stS.leads || []).find((l) => l.id === coord.id)
  ok(lead, 'summary leads 包含负责人')
  ok(lead.name && !/总控\s+总控|负责人\s+负责人/.test(lead.name), '负责人名字清洗: ' + lead.name)
  ok(lead.counts && lead.counts.projects >= 3, 'lead counts.projects')
  ok(Array.isArray(lead.projects) && lead.projects.some((p) => p.id === c1.projectId), 'lead.projects 摘要')
  ok(Array.isArray(lead.experts), 'lead.experts 数组')
  const projA = stS.projects[c1.projectId]
  ok(Array.isArray(projA.team) && projA.team.some((m) => m.sessionId === dA.sessionId), '项目 signal.team 含已分配专家与 session 关联')
  ok(projA.openTaskCount >= 1, 'openTaskCount 兼容')
  ok(stS.leads.length >= 1, 'leads 数组可直接取用')
  ok(Object.values(stS.sessions).length >= 3 && stS.sessions[coord.id].kind === 'coordinator', 'sessions 兼容')
  console.log('  ✓ 后端 createProjectForLead / append / complete / terminate / summary')
}

console.log(`\ntest-v09 passed, assertions: ${passed}`)
process.exit(0)
