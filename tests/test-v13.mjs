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

// ===================== v1.3 动态团队与统一档案 =====================
console.log('test v1.3: dynamic duties/team, workspace modes, isolation, unified profile budgets')
const dynDispatch = async (world, coord, projectId, title, extra = {}) => {
  const d = await world.tool('orch_dispatch', coord.id, { projectId, title, brief: '完成任务并交付', ...extra })
  if (d.sessionId) { const w = await until(() => world.agents.get(d.sessionId), 'member live ' + title); return { ...d, worker: w } }
  return d
}
const entityBase = await import('../entity-base.js')

// --- entity-base: 人设历史回退、私有覆盖共享、预算截断、无变化不写 ---
{
  const e = entityBase.freshEntities()
  entityBase.ensureWorkspace(e, 'w1', { title: '主区', roleCard: { label: '协调', name: '负责人', instructions: '工作区底色' } })
  entityBase.ensureSession(e, 's1', { workspaceId: 'w1' })
  entityBase.setRoleCard(e, 'session', 's1', { label: '研发', name: '研发员', instructions: '第一版职责' }, 's1')
  entityBase.setRoleCard(e, 'session', 's1', { instructions: '第二版职责' }, 's1')
  equal(entityBase.effectiveRoleCard(e, 's1').instructions, '第二版职责', 'session card overrides workspace card')
  const hist = e.sessions.s1.roleCardHistory
  ok(Array.isArray(hist) && hist.length >= 2 && hist[0].card.instructions === '' && hist[1].card.instructions === '第一版职责', 'role card history recorded')
  const rev = entityBase.revertRoleCard(e, 'session', 's1', 1, 's1')
  equal(rev.card.instructions, '第一版职责', 'revertRoleCard restores snapshot')
  equal(entityBase.effectiveRoleCard(e, 's1').instructions, '第一版职责', 'effective card restored after revert')

  entityBase.editEntries(e, 'workspace', 'w1', 'memory', { action: 'set', key: '规范', value: '共享-规范' }, 'user')
  entityBase.editEntries(e, 'session', 's1', 'memory', { action: 'set', key: '规范', value: '私有覆盖' }, 's1')
  entityBase.editEntries(e, 'session', 's1', 'memory', { action: 'set', key: '偏好', value: '私有条目' }, 's1')
  const ctx1 = entityBase.renderContext(e, { workspaceId: 'w1', sessionId: 's1' })
  ok(ctx1.includes('私有覆盖') && ctx1.includes('私有条目'), 'private memory rendered')
  ok(ctx1.includes('共享-规范') === false, 'session private entry overrides same-key workspace entry')
  const same = entityBase.editEntries(e, 'session', 's1', 'memory', { action: 'set', key: '偏好', value: '私有条目' }, 's1')
  ok(same.unchanged === true && same.changed === undefined, 'setting identical value is a no-op')
  equal(entityBase.getEntries(e, 'session', 's1', 'memory').find((x) => x.key === '偏好').revision, 1, 'no-op set keeps revision')

  // state 预算：≤3 项，每项 ≤100 字
  for (let i = 0; i < 6; i++) entityBase.editEntries(e, 'session', 's1', 'stateEntries', { action: 'set', key: 'st' + i, value: 'v' + i }, 's1')
  const ctx2 = entityBase.renderContext(e, { workspaceId: 'w1', sessionId: 's1' })
  equal((ctx2.match(/^- st\d: /gm) || []).length, 3, 'state entries capped at 3 in injection')
  ok(ctx2.includes('st5') && !ctx2.includes('- st0:'), 'most recent state entries kept')
  ok(ctx2.includes('（档案超出预算，已折叠归档 '), 'overflow folded note present')
  ok(entityBase.estimateTokens(ctx2) <= entityBase.PROFILE_BUDGET.totalTokens + 40, 'injected profile is within the token budget (plus folded note)')

  // 私有记忆条数上限 30 与字符截断 200
  for (let i = 0; i < 35; i++) entityBase.editEntries(e, 'session', 's1', 'memory', { action: 'set', key: 'm' + i, value: '记'.repeat(300) + i }, 's1')
  const ctx3 = entityBase.renderContext(e, { workspaceId: 'w1', sessionId: 's1' })
  equal((ctx3.match(/^- m\d+: /gm) || []).length, 0, 'private memory trimmed by total token budget')
  const small = entityBase.freshEntities()
  entityBase.ensureWorkspace(small, 'w2', { title: '区', roleCard: { label: 'x', name: 'y', instructions: '定位' } })
  entityBase.ensureSession(small, 's2', { workspaceId: 'w2' })
  for (let i = 0; i < 35; i++) entityBase.editEntries(small, 'session', 's2', 'memory', { action: 'set', key: 'k' + String(i).padStart(2, '0'), value: 'z' + i }, 's2')
  const ctx4 = entityBase.renderContext(small, { workspaceId: 'w2', sessionId: 's2' })
  equal((ctx4.match(/^- k\d+: /gm) || []).length, 30, 'private memory capped at 30 entries in injection')
  ok(ctx4.includes('- k34: z34') && !ctx4.includes('- k04: z4'), 'most recent 30 entries kept')
  const tiny = entityBase.freshEntities()
  entityBase.ensureWorkspace(tiny, 'w3', { title: '区', roleCard: { label: 'x', name: 'y', instructions: '定位' } })
  entityBase.ensureSession(tiny, 's3', { workspaceId: 'w3' })
  entityBase.editEntries(tiny, 'session', 's3', 'memory', { action: 'set', key: 'long', value: '长'.repeat(300) }, 's3')
  const ctx5 = entityBase.renderContext(tiny, { workspaceId: 'w3', sessionId: 's3' })
  ok(ctx5.includes('…') && ctx5.includes('- long: '), 'long values are clipped with ellipsis')
  ok((ctx5.match(/长/g) || []).length <= 201, 'value clipped to 200 chars')
  ok(entityBase.PROFILE_BUDGET.privateEntries === 30 && entityBase.PROFILE_BUDGET.privateChars === 200 && entityBase.PROFILE_BUDGET.sharedEntries === 50 && entityBase.PROFILE_BUDGET.stateEntries === 3 && entityBase.PROFILE_BUDGET.stateChars === 100 && entityBase.PROFILE_BUDGET.identityChars === 200 && entityBase.PROFILE_BUDGET.totalTokens === 300, 'budget constants match the agreed rules')
}

// --- 动态团队世界 ---
{
  const { world, dataDir, main, coord } = await freshWorld('v13a')
  const proj = await mkProject(world, coord, '财经系统')
  ok(coord.prompt().includes('动态团队（v1.3'), 'coordinator prompt explains dynamic team')
  ok(coord.prompt().includes('orch_team'), 'coordinator prompt mentions orch_team')
  const list0 = await world.tool('orch_team', coord.id, { action: 'list' })
  equal(list0.duties.length, 0, 'no duties initially')

  const d1 = await world.tool('orch_team', coord.id, { action: 'define', title: '需求分析', description: '梳理财经系统业务流程与验收口径' })
  ok(d1.duty && d1.duty.id && d1.duty.version === 1 && d1.duty.title === '需求分析', 'define duty v1')
  const dutyId = d1.duty.id
  await rejects(() => world.tool('orch_team', coord.id, { action: 'define', title: '需求分析', description: '重复' }), /同名职责/)
  const upd = await world.tool('orch_team', coord.id, { action: 'update', dutyId, description: '梳理流程、输出需求规格与验收口径', reason: '补充交付物' })
  ok(upd.changed === true && upd.duty.version === 2 && upd.duty.history.length === 2, 'update bumps version and keeps history')
  equal(upd.duty.history[0].description, '梳理财经系统业务流程与验收口径', 'history keeps previous description')
  const noop = await world.tool('orch_team', coord.id, { action: 'update', dutyId, description: '梳理流程、输出需求规格与验收口径' })
  ok(noop.changed === false && noop.duty.version === 2, 'no-op update does not create a new version')
  const ren = await world.tool('orch_team', coord.id, { action: 'rename', dutyId, title: 'IT需求' })
  ok(ren.duty.title === 'IT需求' && ren.duty.version === 3 && ren.duty.history[ren.duty.history.length - 1].from.title === '需求分析', 'rename keeps history with previous title')

  // 新建成员（current 工作区）
  const t1 = await dynDispatch(world, coord, proj.id, '需求调研', { dutyId, memberMode: 'new', workspaceMode: 'current' })
  ok(t1.seatCreated === true && t1.dutyTitle === 'IT需求' && t1.dutyVersion === 3 && t1.assignee === 'IT需求', 'dynamic new member created with duty title')
  ok(t1.workspaceId !== main.id, 'member is bound to a non-main role workspace')
  const st1 = await world.state()
  const m1 = st1.sessions[t1.sessionId]
  ok(m1 && m1.kind === 'worker' && m1.dutyId === dutyId && m1.dutyTitle === 'IT需求' && m1.ownerLeadId === coord.id, 'member session records duty + owner')
  ok(st1.tasks[t1.taskId].dynamicTeam === true && st1.tasks[t1.taskId].dutyId === dutyId && st1.tasks[t1.taskId].dutyVersion === 3, 'task records duty snapshot')
  ok(coord.prompt().includes('orch_team'), 'coordinator prompt still has team guidance')
  await ackAssigned(world, t1.worker, t1.taskId)
  equal(t1.worker.prompt().includes('动态职责（由负责会话定义）：IT需求'), true, 'member prompt carries dynamic duty')
  ok(t1.worker.prompt().includes('梳理流程、输出需求规格与验收口径'), 'member prompt carries duty description')
  ok(t1.worker.guard('orch_dispatch') && /角色权限拒绝/.test(t1.worker.guard('orch_dispatch')), 'dynamic member keeps worker guard (no dispatch)')
  ok(t1.worker.restrictions.some((r) => Array.isArray(r.deny) && r.deny.includes('orch_team')), 'dynamic member denied orch_team')
  await rejects(() => world.tool('orch_team', t1.worker.id, { action: 'list' }), /只有当前主工作区的项目负责会话/)

  // 复用同一个成员
  const t2 = await dynDispatch(world, coord, proj.id, '需求评审', { dutyId, memberMode: 'reuse' })
  ok(t2.seatReused === true && t2.sessionId === t1.sessionId && t2.seatCreated === false, 'reuse same member session for same duty')
  equal(t2.status, 'queued', 'busy member queues the new task')
  await new Promise((r) => setTimeout(r, 60))
  const st2 = await world.state()
  equal(st2.tasks[t2.taskId].status, 'queued', 'busy member: second task stays queued (no parallel duplicate)')

  // 并行同职责成员：编号命名
  const t3 = await dynDispatch(world, coord, proj.id, '需求分析（并行）', { dutyId, memberMode: 'parallel', workspaceMode: 'new' })
  ok(t3.seatCreated === true && t3.sessionId !== t1.sessionId && t3.assignee === 'IT需求 · 2', 'parallel member gets numbered duty name')
  const st3 = await world.state()
  ok(st3.workspaces[t3.workspaceId].kind === 'duty' && st3.workspaces[t3.workspaceId].name === 'IT需求', 'workspaceMode new creates a duty workspace')
  equal(st3.sessions[t3.sessionId].dutyId, dutyId, 'parallel member shares the same duty')
  equal(st3.sessions[t3.sessionId].parentSessionId, coord.id, 'parallel member owned by same lead')
  // 逻辑归属
  const t4 = await dynDispatch(world, coord, proj.id, '逻辑归属任务', { dutyId, memberMode: 'new', workspaceMode: 'logical' })
  const st4 = await world.state()
  ok(t4.workspaceId !== main.id, 'member is bound to a non-main role workspace')
  ok(st4.sessions[t4.sessionId] && !st4.sessions[t4.sessionId].subagent, 'member is an ordinary workspace session')

  // 自动定义职责（直接传 duty 字符串）+ 旧成员会话复用并改职责留史
  const legacy = await queueTask(world, coord, proj.id, '旧路径任务', { roleRef: 'developer' })
  await ackAssigned(world, legacy.worker, legacy.taskId)
  const beforeLegacyTasks = Object.values(st4.tasks).filter((x) => x.sessionId === legacy.sessionId).length
  const t5 = await dynDispatch(world, coord, proj.id, '开发实现', { duty: '程序开发', memberSessionId: legacy.sessionId })
  ok(t5.seatReused === true && t5.sessionId === legacy.sessionId && t1.sessionId !== legacy.sessionId, 'reuse old member session via memberSessionId')
  const st5 = await world.state()
  ok(st5.duties[t5.dutyId] && st5.duties[t5.dutyId].title === '程序开发' && st5.duties[t5.dutyId].version === 1, 'duty string auto-defines a new duty')
  equal(st5.sessions[legacy.sessionId].dutyId, t5.dutyId, 'old member adopts new dynamic duty')
  equal(st5.sessions[legacy.sessionId].dutyTitle, '程序开发', 'old member duty title updated')
  equal(Object.values(st5.tasks).filter((x) => x.sessionId === legacy.sessionId && x.id === legacy.taskId)[0].roleRef, 'developer', 'old task keeps its historical roleRef')
  ok(Object.values(st5.tasks).filter((x) => x.sessionId === legacy.sessionId).length >= beforeLegacyTasks + 1, 'old member task history preserved')

  // 改职责只影响后续任务
  const upd2 = await world.tool('orch_team', coord.id, { action: 'update', dutyId: t5.dutyId, title: '程序开发', description: '实现后端接口与前后端联调' })
  ok(upd2.duty.version === 2, 'duty description change bumps version')
  const t6 = await dynDispatch(world, coord, proj.id, '接口实现', { dutyId: t5.dutyId, memberSessionId: legacy.sessionId })
  const st6 = await world.state()
  equal(st6.tasks[t6.taskId].dutyVersion, 2, 'new task records new duty version')
  equal(st6.tasks[t5.taskId].dutyVersion, 1, 'old task keeps old duty version')

  // 回归：workspaceMode=current 的动态成员，交付产物必须正常封存为本地文件并可只读核对（不能退化为 nonlocal）
  {
    await world.action('updateConfig',{maxParallel:8,maxRetries:2,inactivityTimeoutMs:600000,deliveryRetryMs:1000})
    const tArt = await dynDispatch(world, coord, proj.id, '产物封存回归', { duty: '产物核对', memberMode: 'new', workspaceMode: 'current' })
    ok(tArt.workspaceId !== main.id, 'artifact regression: member in role workspace')
    await ackAssigned(world, tArt.worker, tArt.taskId)
    const tArtWs = (await world.state()).workspaces[tArt.workspaceId]
    fs.mkdirSync(tArtWs.diskPath, { recursive: true })
    fs.writeFileSync(path.join(tArtWs.diskPath, 'artifact.txt'), 'dyn-artifact-' + tArt.taskId)
    await finishTask(world, coord, tArt.worker, tArt.taskId, '完成并交付产物', { artifacts: ['artifact.txt'] })
    const stA = await world.state()
    const man = stA.tasks[tArt.taskId].artifactManifest
    ok(man && Array.isArray(man.entries) && man.entries.length === 1, 'artifact regression: manifest built')
    const eA = man.entries[0]
    equal(eA.kind, 'file', 'artifact regression: current-workspace artifact sealed as local file')
    ok(eA.exists === true && eA.size > 0 && /^[0-9a-f]{64}$/.test(String(eA.sha256 || '')), 'artifact regression: sealed file has size and sha256')
    const insp = await world.tool('orch_inspect', coord.id, { taskId: tArt.taskId, action: 'read', artifact: 'artifact.txt' })
    ok(insp && insp.ok && insp.text === 'dyn-artifact-' + tArt.taskId, 'artifact regression: orch_inspect reads sealed artifact')
    equal(insp.compare, 'same', 'artifact regression: inspect compares same hash')
    const manAct = await world.tool('orch_inspect', coord.id, { taskId: tArt.taskId, action: 'manifest' })
    ok(manAct && manAct.compare === 'same' && Array.isArray(manAct.notChecked) && manAct.notChecked.length === 0, 'artifact regression: manifest compare same, nothing nonlocal')
    ok(stA.tasks[tArt.taskId].status === 'submitted', 'artifact regression: task submitted after result')
    await world.action('updateConfig',{maxParallel:4,maxRetries:2,inactivityTimeoutMs:600000,deliveryRetryMs:1000})
  }

  // 回归（T26）：workspace-child 成员把产物写在成员工作区根之外（项目主仓库）时不得封存为有效文件；
  // 复制到成员工作区根后用该根下绝对路径交付，封存与只读核对必须通过。
  {
    await world.action('updateConfig',{maxParallel:10,maxRetries:2,inactivityTimeoutMs:600000,deliveryRetryMs:1000})
    const repoReport = path.join(main.path, 'project-repo-report.md')
    fs.writeFileSync(repoReport, 'member-outside-' + Date.now())
    const tOut = await dynDispatch(world, coord, proj.id, '产物根外诊断', { duty: '产物核对', memberMode: 'new', workspaceMode: 'current' })
    await ackAssigned(world, tOut.worker, tOut.taskId)
    await finishTask(world, coord, tOut.worker, tOut.taskId, '根外交付', { artifacts: [repoReport] })
    const stO = await world.state()
    const eO = stO.tasks[tOut.taskId].artifactManifest.entries[0]
    equal(eO.kind, 'outside', 'workspace-child artifact outside member workspace is not sealed')
    equal(eO.exists, false, 'outside artifact marked absent')
    ok(/复制|工作区根/.test(String(eO.note || '')), 'outside artifact note tells member to copy into workspace root')
    const pkt = inbox(stO, (m) => m.taskId === tOut.taskId && m.kind === 'result').at(-1)
    ok(pkt && /未封存/.test(pkt.text) && /工作区外/.test(pkt.text), 'delivery packet labels outside artifact as not sealed')
    await world.tool('orch_manage', coord.id, { action: 'accept', taskId: tOut.taskId })
    const tIn = await dynDispatch(world, coord, proj.id, '产物根内交付', { duty: '产物核对', memberMode: 'new', workspaceMode: 'current' })
    await ackAssigned(world, tIn.worker, tIn.taskId)
    const inWs = (await world.state()).workspaces[tIn.workspaceId]
    fs.mkdirSync(inWs.diskPath, { recursive: true })
    const inPath = path.join(inWs.diskPath, 'project-repo-report.md')
    fs.copyFileSync(repoReport, inPath)
    await finishTask(world, coord, tIn.worker, tIn.taskId, '根内绝对路径交付', { artifacts: [inPath] })
    const stI = await world.state()
    const eI = stI.tasks[tIn.taskId].artifactManifest.entries[0]
    equal(eI.kind, 'file', 'workspace-child artifact inside member workspace is sealed')
    ok(eI.exists === true && eI.size > 0, 'inside artifact has size')
    const inspI = await world.tool('orch_inspect', coord.id, { taskId: tIn.taskId, action: 'read', artifact: inPath })
    ok(inspI && inspI.ok && inspI.text === fs.readFileSync(repoReport, 'utf8'), 'inside absolute artifact is readable')
    await world.tool('orch_manage', coord.id, { action: 'accept', taskId: tIn.taskId })
    await world.action('updateConfig',{maxParallel:4,maxRetries:2,inactivityTimeoutMs:600000,deliveryRetryMs:1000})
  }

  // 跨负责会话隔离
  const coord2 = world.spawnNative('coord-v13b'); main.attachSession(coord2.id)
  await until(async () => (await world.state()).sessions[coord2.id]?.kind === 'coordinator' && coord2.guards.length, 'second coordinator')
  const list2 = await world.tool('orch_team', coord2.id, { action: 'list' })
  equal(list2.duties.length, 0, 'second lead sees no duties of first lead')
  await rejects(() => world.tool('orch_team', coord2.id, { action: 'update', dutyId, description: '偷改' }), /其他负责人/)
  await rejects(() => world.tool('orch_team', coord2.id, { action: 'archive', dutyId }), /其他负责人/)
  const p2 = await mkProject(world, coord2, '另一项目')
  await rejects(() => world.tool('orch_dispatch', coord2.id, { projectId: p2.id, title: '抢人', brief: 'x', dutyId, memberMode: 'reuse' }), /其他负责人|不能跨负责会话使用/)
  await rejects(() => world.tool('orch_dispatch', coord2.id, { projectId: p2.id, title: '抢人2', brief: 'x', duty: '测试', memberSessionId: legacy.sessionId }), /其他负责人|不能跨负责会话复用/)
  await rejects(() => world.tool('orch_dispatch', coord2.id, { projectId: p2.id, title: '抢人3', brief: 'x', duty: '测试', memberSessionId: t1.sessionId }), /其他负责人|不能跨负责会话复用/)

  // summary / profile 统一视图
  const sum = await summaryOf(world)
  ok(sum.duties && sum.duties.some((d) => d.id === dutyId && d.leadId === coord.id && d.version === 3), 'summary exposes duties')
  const lead = sum.leads.find((l) => l.id === coord.id)
  ok(lead && lead.duties.some((d) => d.id === dutyId), 'lead summary lists duties')
  const ex = lead.experts.find((x) => x.sessionId === t1.sessionId)
  ok(ex && ex.dutyTitle === 'IT需求' && ex.dutyId === dutyId, 'lead experts carry duty title')
  const prof = await world.tool('orch_profile', coord.id, { action: 'get' })
  ok(prof.unified && prof.unified.permissions.canDispatch === true && prof.unified.permissions.canExecute === false, 'coordinator unified profile permission view')
  ok(Array.isArray(prof.unified.relations.projectIds) && prof.unified.relations.projectIds.includes(proj.id), 'unified profile relations list projects')
  ok(prof.budget && prof.budget.totalTokens === 300, 'profile reports budget')
  const wprof = await world.tool('orch_profile', t1.worker.id, { action: 'get' })
  ok(wprof.unified && wprof.unified.permissions.canDispatch === false && wprof.unified.permissions.canExecute === true, 'member unified profile permission view')
  ok(wprof.unified.relations.dutyId === dutyId && wprof.unified.relations.leadId === coord.id, 'member relations show duty and lead')
  const pv = await world.tool('orch_profile', coord.id, { action: 'updateRole', label: '协调', name: '临时负责人卡', instructions: '第一版' })
  ok(pv.roleCard && pv.roleCard.instructions === '第一版', 'updateRole works')
  await world.tool('orch_profile', coord.id, { action: 'updateRole', instructions: '第二版' })
  const rv = await world.tool('orch_profile', coord.id, { action: 'revertRole', historyIndex: 0 })
  ok(rv.ok && rv.roleCard && typeof rv.roleCard.instructions === 'string', 'revertRole returns a prior role card')
  const pget = await world.tool('orch_profile', coord.id, { action: 'get' })
  ok(Array.isArray(pget.unified.identity.history) && pget.unified.identity.history.length >= 1, 'unified identity exposes history')
  // 成员不能改公共规则 / 不能自行确认偏好
  await rejects(() => world.tool('orch_profile', t1.worker.id, { action: 'rememberPreference', key: 'k', value: 'v', quote: 'q' }), /执行成员|不能/)
  const obs = await world.tool('orch_profile', coord.id, { action: 'observePreference', key: '风格', value: '偏简洁', confidence: 'low' })
  ok(obs.observation && obs.verdict.includes('待用户确认'), 'observation stays candidate')
  const prefConfirmed = await world.tool('orch_profile', coord.id, { action: 'get' })
  ok(!prefConfirmed.confirmedPreferences.some((p) => p.key === '风格'), 'observation is not confirmed preference')
  await rejects(() => world.tool('orch_profile', coord.id, { action: 'confirmPreference' }), /用户/)

  // Web UI 动作：profileView / revertEntityCard（HTTP 层）
  const qv = await world.req('POST', { action: 'profileView', sessionId: t1.worker.id })
  equal(qv.status, 200, 'profileView status')
  ok(qv.body && qv.body.data && qv.body.data.unified && /member/.test(qv.body.data.unified.permissions.view), 'profileView returns unified member view')
  ok(qv.body.data.unified.relations.dutyId === dutyId && qv.body.data.unified.budget.totalTokens === 300, 'profileView returns relations and budget')
  await actionFails(world, 'profileView', { sessionId: 'no-such-session' }, /不在编排台账/)
  const sv1 = await world.req('POST', { action: 'saveEntityCard', scope: 'session', id: t1.worker.id, card: { label: 'IT需求', name: '新卡', instructions: '第一版' } })
  equal(sv1.status, 200, 'saveEntityCard via action')
  const sv2 = await world.req('POST', { action: 'saveEntityCard', scope: 'session', id: t1.worker.id, card: { label: 'IT需求', name: '新卡', instructions: '第二版' } })
  equal(sv2.status, 200, 'second saveEntityCard via action')
  const qv2 = await world.req('POST', { action: 'profileView', sessionId: t1.worker.id })
  ok(qv2.body.data.unified.identity.history.length >= 2, 'unified identity exposes saved card history')
  const rv2 = await world.req('POST', { action: 'revertEntityCard', scope: 'session', id: t1.worker.id, historyIndex: 0 })
  equal(rv2.status, 200, 'revertEntityCard status')
  ok(rv2.body.card && rv2.body.card.instructions === '', 'revertEntityCard restores first snapshot')
  await actionFails(world, 'revertEntityCard', { scope: 'session', id: t1.worker.id, historyIndex: 999 }, /序号无效/)

  // 回归（贴近真实宿主）：修复前的 state 里主工作区记录没有 diskPath，且 registry.get(mainId) 取不到；
  // 只靠 registry.list() / syncNativeEntities 自愈，动态成员按 current 工作区派发与产物封存仍必须正常。
  {
    const dirR = path.join(base, 'v13-artroot'); fs.mkdirSync(dirR, { recursive: true })
    const dataR = path.join(dirR, 'data')
    const w0 = new World(); const mainR = w0.createWorkspace(path.join(dirR, 'main'), '真实形态主区'); w0.load(dataR)
    await until(() => w0.registeredTools.has('orch_team'), 'artroot loaded')
    await w0.action('saveOnboarding', { preference: P() })
    await w0.action('setMain', { workspaceId: mainR.id })
    const c0 = w0.spawnNative('coord-art'); mainR.attachSession(c0.id)
    await until(async () => (await w0.state()).sessions[c0.id]?.kind === 'coordinator' && c0.guards.length, 'artroot coordinator')
    // 改成“修复前”的磁盘 state：主工作区记录没有 diskPath（真实 state 就是这个形态）
    w0.unload()
    const rawR = readState(dataR)
    delete rawR.workspaces[mainR.id].diskPath
    writeState(dataR, rawR)
    ok(!readState(dataR).workspaces[mainR.id].diskPath, 'artroot: disk state really has no main diskPath')
    // 新 World 重新载入这个“主工作区没有 diskPath”的真实形态 state（与真实 3081 宿主修复前一致）
    const wR = new World(); wR.createWorkspace(path.join(dirR, 'main'), '真实形态主区')
    wR.load(dataR)
    await until(() => wR.registeredTools.has('orch_team'), 'artroot reloaded')
    const cR = wR.spawnNative('coord-art'); wR.workspaces.get(mainR.id).attachSession(cR.id)
    await until(async () => (await wR.state()).sessions[cR.id]?.kind === 'coordinator' && cR.guards.length, 'artroot coordinator live')
    // GET state 触发 syncNativeEntities：主工作区记录应从 registry.list() 自愈出 diskPath
    const stR = await wR.state()
    equal(stR.mainWorkspaceId, mainR.id, 'artroot main workspace set')
    ok(stR.workspaces[mainR.id].diskPath === mainR.path, 'artroot: main workspace diskPath self-healed via registry.list()')
    // 动态职责 + current 工作区成员：无 diskPath 起点也能解析原生工作区并建出成员
    const dtR = await wR.tool('orch_team', cR.id, { action: 'define', title: '产物核对', description: '交付核对' })
    const projR = await mkProject(wR, cR, '真实映射项目')
    const tR = await dynDispatch(wR, cR, projR.id, '真实映射产物', { dutyId: dtR.duty.id, memberMode: 'new', workspaceMode: 'current' })
    ok(tR.workspaceId !== mainR.id, 'artroot: member bound to role workspace')
    await ackAssigned(wR, tR.worker, tR.taskId)
    const tRws = (await wR.state()).workspaces[tR.workspaceId]
    fs.mkdirSync(tRws.diskPath, { recursive: true })
    fs.writeFileSync(path.join(tRws.diskPath, 'artifact.txt'), 'artroot-' + tR.taskId)
    await finishTask(wR, cR, tR.worker, tR.taskId, '完成', { artifacts: ['artifact.txt'] })
    const stR2 = await wR.state()
    const manR = stR2.tasks[tR.taskId].artifactManifest
    const eR = manR && manR.entries && manR.entries[0]
    ok(eR && eR.kind === 'file' && eR.exists === true && /^[0-9a-f]{64}$/.test(String(eR.sha256 || '')), 'artroot: sealed as local file with sha256 from a no-diskPath main workspace')
    const inspR = await wR.tool('orch_inspect', cR.id, { taskId: tR.taskId, action: 'read', artifact: 'artifact.txt' })
    ok(inspR && inspR.text === 'artroot-' + tR.taskId && inspR.compare === 'same', 'artroot: orch_inspect reads the sealed artifact')
    const diskR = readState(dataR)
    ok(diskR.workspaces[mainR.id].diskPath === mainR.path, 'artroot: diskPath persisted to state.json')
  }

  // 旧状态迁移：没有 duties 字段的旧 state 载入后保留会话/任务/角色/专长
  const raw = readState(dataDir)
  raw.duties = undefined
  raw.roles.legacy = { id: 'legacy', label: '旧', name: '旧岗位', instructions: '历史角色' }
  raw.specialties['legacy-1'] = { id: 'legacy-1', roleRef: 'legacy', label: '旧', name: '旧专长', instructions: '历史专长', status: 'active', version: 1 }
  const keepSessions = Object.keys(raw.sessions).length, keepTasks = Object.keys(raw.tasks).length, keepProjects = Object.keys(raw.projects).length
  const oldDir = path.join(base, 'v13-migrate'); fs.mkdirSync(oldDir, { recursive: true })
  writeState(oldDir, raw)
  const w2 = new World(); w2.load(oldDir)
  const st7 = await w2.state()
  ok(st7.duties && typeof st7.duties === 'object', 'migrated state gets duties table')
  equal(Object.keys(st7.sessions).length, keepSessions, 'migration keeps all sessions')
  equal(Object.keys(st7.tasks).length, keepTasks, 'migration keeps all tasks')
  equal(Object.keys(st7.projects).length, keepProjects, 'migration keeps all projects')
  ok(st7.roles.legacy && st7.specialties['legacy-1'], 'legacy roles/specialties kept as historical data')
  const migrated = readState(oldDir)
  ok(migrated.tasks && migrated.sessions && migrated.entities, 'migrated state persisted with tasks/sessions/entities')
}

console.log('test-v13 all passed, assertions: ' + passed)
process.exit(0)
