import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { apply } from './index.js'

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
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-orchestrator-v061-'))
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
  async loadAt(dir) { const mod = await import('./index.js'); mod.apply(this.ctx,{dataDir:dir}); return this }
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


// ===================== v0.6.1 helpers =====================
const seatCfg = (world) => world.action('updateConfig', { maxParallel: 4, maxRetries: 0, inactivityTimeoutMs: 600000, deliveryRetryMs: 20 })
async function ackOn(world, sid, taskId) {
  const a = await until(() => { const ag = world.agents.get(sid); return ag && ((ag.pendingTurn && ag.pendingTurn.length) || (ag.pendingStep && ag.pendingStep.length)) ? ag : null }, 'assigned pending ' + taskId)
  const m = await until(async () => inbox(await world.state(), x => x.taskId === taskId && x.kind === 'assigned' && x.messageId && (a.pendingTurn || []).concat(a.pendingStep || []).includes(x.messageId))[0], 'assigned msg ' + taskId)
  world.claim(a, (a.pendingTurn || []).includes(m.messageId) ? 'next-turn' : 'next-step', m.messageId)
  await until(async () => inbox(await world.state(), x => x.id === m.id && x.acknowledgedAt).length, 'assigned ack ' + taskId)
  return m
}
async function finishAndAccept(world, coord, sid, taskId, msg) {
  const agent = await until(() => world.agents.get(sid), 'worker for accept ' + taskId)
  const st = await world.state(); const t = st.tasks[taskId]; const ws = st.workspaces[t.workspaceId]
  if (ws && ws.diskPath) { fs.mkdirSync(ws.diskPath, { recursive: true }); fs.writeFileSync(path.join(ws.diskPath, 'artifact.txt'), 'done-' + taskId) }
  await world.tool('orch_report', agent.id, { kind: 'result', message: msg || '完成', artifacts: ['artifact.txt'], verification: '自检通过', risks: '无' })
  agent.completeTurn('已提交')
  await until(async () => { const s = await world.state(); return s.tasks[taskId].status === 'submitted' && s.tasks[taskId].sealedAt }, 'sealed ' + taskId)
  const res = await world.tool('orch_manage', coord.id, { action: 'accept', taskId })
  equal(res.status, 'completed', 'accepted ' + taskId)
  return res
}
const sessOfSeat = (st, sid) => st.sessions[sid]

// 测试 G：同项目同角色同专长已有任务 waiting 依赖时，再 dispatch 不得复用其席位
async function testG() {
  const { world, coord } = await freshWorld('g')
  try {
    await seatCfg(world)
    const p = await mkProject(world, coord, 'waiting占席项目')
    const t1 = await dispatchTask(world, coord, p.id, '前置任务')
    equal((await world.state()).tasks[t1.taskId].status, 'running', 'G: 前置任务运行中')
    const t2 = await queueTask(world, coord, p.id, '等待依赖任务', { dependsOn: [t1.taskId] })
    let st = await world.state()
    equal(st.tasks[t2.taskId].status, 'waiting', 'G: 依赖任务进入waiting')
    ok(t2.sessionId !== t1.sessionId, 'G: 等待任务使用独立席位')
    ok(t2.worker.followups.length === 0, 'G: waiting任务未收到派工')
    // 显式指定 waiting 席位必须拒绝
    await rejects(() => world.tool('orch_dispatch', coord.id, { projectId: p.id, title: '占用等待席位', brief: 'b', roleRef: 'developer', sessionId: t2.sessionId }), /正在忙或等待确认/)
    // 再派发新任务：waiting 席位必须保持被占用，自动分配新席位
    const t3 = await dispatchTask(world, coord, p.id, '等待期间新任务')
    st = await world.state()
    ok(t3.sessionId !== t2.sessionId, 'G: 新任务未复用waiting席位')
    ok(t3.sessionId !== t1.sessionId, 'G: 新任务未复用running席位')
    equal(new Set([t1.sessionId, t2.sessionId, t3.sessionId]).size, 3, 'G: 三个任务三个席位')
    equal(st.tasks[t2.taskId].sessionId, t2.sessionId, 'G: waiting任务席位绑定不变')
    equal(st.tasks[t2.taskId].status, 'waiting', 'G: 新任务派发后依赖任务仍waiting')
    equal(st.tasks[t3.taskId].status, 'running', 'G: 新任务正常运行')
    // 释放依赖：t1 完成 -> t2 自动排队启动，且沿用原席位
    await finishAndAccept(world, coord, t1.sessionId, t1.taskId, '前置完成')
    equal((await world.state()).tasks[t1.taskId].status, 'completed', 'G: 前置任务已完成')
    await until(async () => { const s = await world.state(); return ['queued', 'running'].includes(s.tasks[t2.taskId].status) || s.tasks[t2.taskId]._seenQueued }, 'G: 依赖任务被释放')
    await ackOn(world, t2.sessionId, t2.taskId)
    await until(async () => (await world.state()).tasks[t2.taskId].status === 'running', 'G: waiting任务在原席运行')
    st = await world.state()
    equal(st.tasks[t2.taskId].sessionId, t2.sessionId, 'G: waiting转running席位不变')
    // 两者各自正确执行和汇报
    await finishAndAccept(world, coord, t2.sessionId, t2.taskId, '依赖任务完成')
    await finishAndAccept(world, coord, t3.sessionId, t3.taskId, '并行任务完成')
    st = await world.state()
    equal(st.tasks[t2.taskId].status, 'completed', 'G: 依赖任务completed')
    equal(st.tasks[t3.taskId].status, 'completed', 'G: 并行任务completed')
    ok(world.agents.get(t2.sessionId).followups.length >= 1, 'G: t2 worker收到派工')
    ok(world.agents.get(t3.sessionId).followups.length >= 1, 'G: t3 worker收到派工')
    ok(t2.sessionId !== t3.sessionId, 'G: 两任务最终会话不共用')
  } finally { world.unload() }
  console.log('test G waiting seat occupancy ok')
}

// 测试 H：submitted 状态占席
async function testH() {
  const { world, coord } = await freshWorld('h')
  try {
    await seatCfg(world)
    const p = await mkProject(world, coord, 'submitted占席项目')
    const t1 = await dispatchTask(world, coord, p.id, '待验收任务')
    await finishTask(world, coord, t1.worker, t1.taskId, '提交结果')
    let st = await world.state()
    equal(st.tasks[t1.taskId].status, 'submitted', 'H: 任务submitted')
    await rejects(() => world.tool('orch_dispatch', coord.id, { projectId: p.id, title: '占用待验收席位', brief: 'b', roleRef: 'developer', sessionId: t1.sessionId }), /正在忙或等待确认/)
    const t2 = await dispatchTask(world, coord, p.id, '待验收期间新任务')
    st = await world.state()
    ok(t2.sessionId !== t1.sessionId, 'H: submitted席位未被复用')
    equal(st.tasks[t2.taskId].status, 'running', 'H: 新任务正常运行')
    // 验收释放席位后，空席可复用
    const ws = st.workspaces[st.tasks[t1.taskId].workspaceId]
    if (ws && ws.diskPath) { fs.mkdirSync(ws.diskPath, { recursive: true }); fs.writeFileSync(path.join(ws.diskPath, 'artifact.txt'), 'done-' + t1.taskId) }
    const acc = await world.tool('orch_manage', coord.id, { action: 'accept', taskId: t1.taskId })
    equal(acc.status, 'completed', 'H: t1验收完成')
    const t3 = await dispatchTask(world, coord, p.id, '复用空闲原席的任务')
    st = await world.state()
    equal(t3.sessionId, t1.sessionId, 'H: 终态释放后空闲原席可复用')
    equal(st.tasks[t3.taskId].status, 'running', 'H: 复用原席的任务运行中')
    ok(t3.sessionId !== t2.sessionId, 'H: 复用席与并行席不同')
  } finally { world.unload() }
  console.log('test H submitted seat occupancy ok')
}

// 测试 N：needs_report 状态占席
async function testN() {
  const { world, coord } = await freshWorld('nr')
  try {
    await seatCfg(world)
    const p = await mkProject(world, coord, 'needs_report占席项目')
    const t1 = await dispatchTask(world, coord, p.id, '需补报告任务')
    t1.worker.completeTurn('普通回复，未汇报结果')
    await until(async () => (await world.state()).tasks[t1.taskId].status === 'needs_report', 'N: needs_report')
    await rejects(() => world.tool('orch_dispatch', coord.id, { projectId: p.id, title: '占用等报告席位', brief: 'b', roleRef: 'developer', sessionId: t1.sessionId }), /正在忙或等待确认/)
    const t2 = await dispatchTask(world, coord, p.id, '等报告期间新任务')
    const st = await world.state()
    ok(t2.sessionId !== t1.sessionId, 'N: needs_report席位未被复用')
    equal(st.tasks[t2.taskId].status, 'running', 'N: 新任务正常运行')
    equal(st.tasks[t1.taskId].status, 'needs_report', 'N: t1状态保持')
  } finally { world.unload() }
  console.log('test N needs_report seat occupancy ok')
}

// 测试 I：interrupted 状态占席 + 确认retry仍在原席
async function testI() {
  const { world, coord, dataDir } = await freshWorld('int')
  try {
    await seatCfg(world)
    const p = await mkProject(world, coord, 'interrupted占席项目')
    const t1 = await dispatchTask(world, coord, p.id, '运行中任务')
    equal((await world.state()).tasks[t1.taskId].status, 'running', 'I: 任务运行中')
    world.unload(); await world.loadAt(dataDir)
    await until(() => world.registeredTools.has('orch_inspect'), 'I: reloaded')
    await until(async () => (await world.state()).tasks[t1.taskId].status === 'interrupted', 'I: running转interrupted')
    await rejects(() => world.tool('orch_dispatch', coord.id, { projectId: p.id, title: '占用中断席位', brief: 'b', roleRef: 'developer', sessionId: t1.sessionId }), /正在忙或等待确认/)
    const t2 = await queueTask(world, coord, p.id, '重启后新任务')
    ok(t2.sessionId !== t1.sessionId, 'I: interrupted席位未被复用')
    await ackOn(world, t2.sessionId, t2.taskId)
    await until(async () => (await world.state()).tasks[t2.taskId].status === 'running', 'I: 新任务运行中')
    equal((await world.state()).tasks[t1.taskId].status, 'interrupted', 'I: t1仍interrupted')
    // 确认 retry 回到原席位，和新任务并行不冲突
    const rr = await world.tool('orch_manage', coord.id, { action: 'retry', taskId: t1.taskId, confirm: true })
    ok(['queued', 'running'].includes(rr.status), 'I: retry queued')
    await ackOn(world, t1.sessionId, t1.taskId)
    await until(async () => (await world.state()).tasks[t1.taskId].status === 'running', 'I: retry任务运行中')
    const st = await world.state()
    equal(st.tasks[t1.taskId].sessionId, t1.sessionId, 'I: retry沿用原席位')
    ok(st.tasks[t2.taskId].sessionId !== st.tasks[t1.taskId].sessionId, 'I: 两个活跃任务不共用会话')
  } finally { world.unload() }
  console.log('test I interrupted seat occupancy ok')
}

// 测试 R：failed 后 seat 被新任务接替，retry 原任务必须拒绝；取消占席任务后可 retry
async function testR() {
  const { world, coord } = await freshWorld('r')
  try {
    await seatCfg(world)
    const p = await mkProject(world, coord, 'retry竞态项目')
    const A = await dispatchTask(world, coord, p.id, '会失败的任务A')
    const B = await dispatchTask(world, coord, p.id, '并行任务B')
    ok(A.sessionId !== B.sessionId, 'R: A/B不同席位')
    A.worker.completeTurn('', { error: 'boom' })
    await until(async () => (await world.state()).tasks[A.taskId].status === 'failed', 'R: A失败')
    // 失败释放席位 -> 新任务 C 自动复用该席
    const C = await dispatchTask(world, coord, p.id, '接替席位的任务C')
    equal(C.sessionId, A.sessionId, 'R: failed释放的席位被新任务接替')
    let st = await world.state()
    equal(st.tasks[C.taskId].status, 'running', 'R: C运行中')
    // retry A 必须被拒绝且有可操作提示
    const err = await rejects(() => world.tool('orch_manage', coord.id, { action: 'retry', taskId: A.taskId, confirm: true }), /不能重试.*(占用|席位)/)
    ok(/等待.*结束|orch_dispatch/.test(String(err.message)), 'R: 重试拒绝提示可操作: ' + err.message)
    st = await world.state()
    equal(st.tasks[A.taskId].status, 'failed', 'R: 冲突时A保持failed')
    equal(st.tasks[C.taskId].status, 'running', 'R: C未被影响')
    // 取消 C 释放席位后，retry A 成功回到原席
    const cc = await world.tool('orch_manage', coord.id, { action: 'cancel', taskId: C.taskId })
    equal(cc.status, 'cancelled', 'R: C取消')
    // 模拟被取消任务的原轮次按 interrupted 收尾（真实宿主中取消会产生 turn/end interrupted）
    C.worker.completeTurn('', { interrupted: true })
    await until(async () => (await world.state()).tasks[C.taskId].status === 'cancelled', 'R: C取消收尾')
    const rr = await world.tool('orch_manage', coord.id, { action: 'retry', taskId: A.taskId, confirm: true })
    ok(['queued', 'running'].includes(rr.status), 'R: retry A重新排队')
    await ackOn(world, A.sessionId, A.taskId)
    await until(async () => (await world.state()).tasks[A.taskId].status === 'running', 'R: A重新运行')
    st = await world.state()
    equal(st.tasks[A.taskId].sessionId, A.sessionId, 'R: A仍在原席位运行')
    ok(st.tasks[A.taskId].status === 'running' && st.tasks[C.taskId].status === 'cancelled', 'R: A运行/C已取消，无共用')
  } finally { world.unload() }
  console.log('test R retry race ok')
}

// 测试 J：startTask 守卫 —— 模拟旧失败任务被恢复成 queued 而席位已被另一非终态任务占用
async function testJ() {
  const { world, coord, dataDir } = await freshWorld('j')
  try {
    await seatCfg(world)
    const p = await mkProject(world, coord, 'startTask守卫项目')
    const A = await dispatchTask(world, coord, p.id, '失败后残留queued')
    A.worker.completeTurn('', { error: 'boom' })
    await until(async () => (await world.state()).tasks[A.taskId].status === 'failed', 'J: A failed')
    const C = await dispatchTask(world, coord, p.id, '占用原席的任务C')
    equal(C.sessionId, A.sessionId, 'J: C复用失败释放的席位')
    equal((await world.state()).tasks[C.taskId].status, 'running', 'J: C运行中')
    const startsBefore = (await world.state()).audit.filter(x => x.action === 'task-start' && x.detail && x.detail.includes(A.taskId)).length
    world.unload()
    // 在持久化状态中把 A 改回 queued：模拟重启/竞态把失败任务重新排队，而原席已被 C(interrupted) 占用
    const stPath = path.join(dataDir, 'state.json')
    const raw = JSON.parse(fs.readFileSync(stPath, 'utf8'))
    const at = raw.tasks[A.taskId]
    at.status = 'queued'; at.blocker = undefined; at.error = undefined; at.queueReason = undefined; at.waitingFor = []
    fs.writeFileSync(stPath, JSON.stringify(raw, null, 2))
    await world.loadAt(dataDir)
    await until(() => world.registeredTools.has('orch_inspect'), 'J: reloaded')
    let st
    await until(async () => { st = await world.state(); return st.tasks[A.taskId].status === 'blocked' && /席位占用冲突/.test(st.tasks[A.taskId].blocker || '') }, 'J: A被startTask守卫拦下')
    st = await world.state()
    equal(st.tasks[C.taskId].status, 'interrupted', 'J: C非终态占用')
    ok(st.tasks[A.taskId].blocker.includes(C.taskId) && /orch_dispatch/.test(st.tasks[A.taskId].blocker), 'J: blocker指出冲突任务和可操作提示')
    const startsAfter = st.audit.filter(x => x.action === 'task-start' && x.detail && x.detail.includes(A.taskId)).length
    equal(startsAfter, startsBefore, 'J: A未被启动（无task-start）')
    ok(st.audit.some(x => x.action === 'task-seat-conflict' && x.detail && x.detail.includes(A.taskId) && x.detail.includes(C.taskId)), 'J: 冲突审计已记录')
    ok(st.inbox.some(m => m.taskId === A.taskId && m.kind === 'question'), 'J: 冲突生成question提示')
  } finally { world.unload() }
  console.log('test J startTask seat conflict guard ok')
}

try {
  await testG(); await testH(); await testN(); await testI(); await testR(); await testJ()
  console.log('test-v061 all passed, assertions:', passed)
} finally {
  try { fs.rmSync(base, { recursive: true, force: true }) } catch (e) { console.error('cleanup warning', e.message) }
}
