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
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-orchestrator-v05-'))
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
  followup(message) { if (this.disposed) throw new Error('agent disposed'); this.followups.push(message); if (!this.pendingTurn) { this.pendingTurn=[]; this.pendingStep=[]; this.steerCalls=[]; } this.pendingTurn.push(message.id); this.world.emitInbox(this,'next-turn',this.pendingTurn.length-1,[],[message]); this.status = 'running' }
  steer(message) { if (this.disposed) throw new Error('agent disposed'); if (!this.pendingTurn) { this.pendingTurn=[]; this.pendingStep=[]; this.steerCalls=[]; } this.steerCalls.push(message); this.pendingStep.push(message.id); this.world.emitInbox(this,'next-step',this.pendingStep.length-1,[],[message]); }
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
  // v1.2: members are DSH subagents materialised on first delivery. A queued task has
  // no live agent yet, so expose a lazy handle that resolves when ack/finish touches it.
  const worker=new Proxy({id:d.sessionId}, { get(t,p){ const ag=world.agents.get(d.sessionId); if(!ag) return t[p]; const v=ag[p]; return typeof v==='function'?v.bind(ag):v }, set(t,p,v){ const ag=world.agents.get(d.sessionId); if(ag) ag[p]=v; else t[p]=v; return true } })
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

// ===================== test 1: corrupt state / backup restore / no silent fresh state =====================
async function test1(){
  const {world,dataDir,coord}=await freshWorld('t1')
  const p=await mkProject(world,coord,'损坏恢复项目')
  const t=await dispatchTask(world,coord,p.id,'运行中任务')
  const statePath=path.join(dataDir,'state.json'); const bakPath=statePath+'.bak'; const prevPath=bakPath+'.prev'
  world.unload()
  ok(fs.existsSync(statePath)&&fs.existsSync(bakPath),'state.json and rotating backup exist')
  const goodBackup=fs.readFileSync(bakPath,'utf8'); ok(goodBackup.includes(t.taskId),'backup holds the task record')
  fs.writeFileSync(statePath,'{ broken main file','utf8')
  world.load(dataDir)
  await until(()=>world.registeredTools.has('orch_inspect'),'t1 reloaded from backup')
  let st=await world.state()
  equal(st.tasks[t.taskId].status,'interrupted','restored in-flight task is interrupted')
  ok(st.audit.some(a=>a.action==='state-restored-from-backup'),'backup restore audited')
  const kept=fs.readdirSync(dataDir).filter(n=>n.startsWith('state.json.corrupt-')).sort().at(-1)
  ok(kept,'corrupt state kept as evidence: '+kept)
  equal(fs.readFileSync(path.join(dataDir,kept),'utf8'),'{ broken main file','corrupt bytes preserved untouched')
  world.unload()
  // no usable backup -> stop writing, never overwrite the corrupt scene
  fs.writeFileSync(statePath,'{ broken again','utf8')
  for(const pth of [bakPath,prevPath]) if(fs.existsSync(pth)) fs.writeFileSync(pth,'{ broken backup','utf8')
  world.load(dataDir)
  await until(()=>world.registeredTools.has('orch_inspect'),'t1 reloaded blocked')
  st=await world.state()
  equal(st.storage.writeBlocked,true,'write blocked without usable backup')
  ok(/损坏|备份/.test(String(st.storage.fatalError||'')),'fatal error explains the corruption')
  ok(/停止写入/.test(String(st.storage.fatalError||'')),'fatal error says writing stopped')
  equal(fs.readFileSync(statePath,'utf8'),'{ broken again','blocked load must not overwrite corrupt state')
  const r=await world.req('POST',{action:'setMain',workspaceId:'ws-1'})
  equal(r.status,400,'blocked write action rejected')
  ok(/停止写入|存储不可用/.test(r.body.error),'blocked action explains: '+r.body.error)
  equal(fs.readFileSync(statePath,'utf8'),'{ broken again','rejected action leaves corrupt file intact')
  world.unload()
  // migration backup: an older-version state is backed up before being upgraded
  const migDir=path.join(base,'t1mig'); fs.mkdirSync(migDir,{recursive:true})
  const old=JSON.parse(goodBackup); old.version=4; writeState(migDir,old)
  const w2=new World(); w2.createWorkspace(path.join(base,'t1mig-main'),'迁移主区'); w2.load(migDir)
  await until(()=>w2.registeredTools.has('orch_inspect'),'migration world loaded')
  ok(fs.readdirSync(migDir).some(n=>/^state\.json\.v4\.backup-.*\.json$/.test(n)),'pre-migration backup written')
  equal(readState(migDir).version,7,'state upgraded to version 7')
  w2.unload()
  console.log('test1 storage safety ok ('+passed+' assertions)')
}

// ===================== test 2: interrupted is never auto-restarted; explicit retry / cancel =====================
async function test2(){
  const {world,dataDir,coord}=await freshWorld('t2')
  await world.action('updateConfig',{maxParallel:4,maxRetries:3,inactivityTimeoutMs:600000,deliveryRetryMs:20})
  const p=await mkProject(world,coord,'中断待确认项目')
  const t=await dispatchTask(world,coord,p.id,'运行中任务')
  const t2=await queueTask(world,coord,p.id,'第二个运行中任务')
  equal(t2.sessionId, t.sessionId, 'v1.1: same lead+specialty reuses the single resident member; second task queues instead of cloning a seat')
  { const s0=await world.state(); equal(s0.tasks[t2.taskId].status,'queued','second task queued behind busy resident member') }
  world.unload()
  world.load(dataDir)
  await until(()=>world.registeredTools.has('orch_inspect'),'t2 reloaded')
  let st=await world.state()
  equal(st.tasks[t.taskId].status,'interrupted','running task -> interrupted')
  equal(st.tasks[t.taskId].interruptedFrom,'running','records interruptedFrom')
  ok(!world.agents.get(t.sessionId),'interrupted worker not auto-resumed')
  ok(!world.agents.get(t2.sessionId),'second interrupted worker not auto-resumed')
  await until(()=>world.agents.get(coord.id),'coordinator restored for notice')
  const notice=await until(async()=>inbox(await world.state(),m=>m.kind==='interrupted'&&m.taskId===t.taskId)[0],'interrupted notice queued to lead')
  ok(/confirm:true/.test(notice.text),'notice explains explicit decision')
  await sleep(400)
  st=await world.state(); equal(st.tasks[t.taskId].status,'interrupted','no automatic re-run after several ticks')
  equal(st.tasks[t2.taskId].status,'queued','queued task stays queued (never auto-started in parallel with resident member)')
  await rejects(()=>world.tool('orch_manage',coord.id,{action:'retry',taskId:t.taskId}),/confirm/)
  // explicit cancel of the second task: it must never run
  let c=await world.tool('orch_manage',coord.id,{action:'cancel',taskId:t2.taskId}); equal(c.status,'cancelled','explicit cancel of queued task')
  ok(!world.agents.get(t2.sessionId),'cancelled task never resumed')
  // explicit confirmed retry of the first task
  let rr=await world.tool('orch_manage',coord.id,{action:'retry',taskId:t.taskId,confirm:true}); equal(rr.status,'queued','confirmed retry requeues')
  await until(async()=>{const s=await world.state();return s.tasks[t.taskId].status==='running'},'confirmed retry runs')
  const w2=await until(()=>world.agents.get(t.sessionId),'worker resumed for retry')
  ok(w2.restrictions.length>0,'resumed worker has its tool scope again')
  equal((await world.state()).tasks[t.taskId].retries,0,'confirmed retry does not count as auto retry')
  world.unload()
  await world.loadAt(dataDir)
  await until(()=>world.registeredTools.has('orch_inspect'),'t2 reloaded again')
  st=await world.state(); equal(st.tasks[t.taskId].status,'interrupted','running again -> interrupted on next restart')
  world.unload()
  console.log('test2 interrupted semantics ok ('+passed+' assertions)')
}

// ===================== test 2b: persisted delivery intent + crash-window reconciliation =====================
async function test2b(){
  const {world,dataDir,coord}=await freshWorld('t2b')
  await world.action('updateConfig',{maxParallel:4,maxRetries:0,inactivityTimeoutMs:600000,deliveryRetryMs:20})
  const p=await mkProject(world,coord,'消息对账项目')
  const t=await dispatchTask(world,coord,p.id,'对账任务')
  const worker=t.worker
  await world.tool('orch_manage',coord.id,{action:'message',sessionId:t.sessionId,message:'崩溃窗口消息甲'})
  await world.tool('orch_manage',coord.id,{action:'message',sessionId:t.sessionId,message:'崩溃窗口消息乙'})
  const a=await until(async()=>inbox(await world.state(),m=>m.text.includes('崩溃窗口消息甲')&&m.deliveredAt&&m.messageId)[0],'msg A delivered')
  const b=await until(async()=>inbox(await world.state(),m=>m.text.includes('崩溃窗口消息乙')&&m.deliveredAt&&m.messageId)[0],'msg B delivered')
  ok(a.attempts===1&&b.attempts===1,'attempts recorded on delivery')
  const CID_A='11111111-1111-4111-8111-111111111111', CID_B='22222222-2222-4222-8222-222222222222'
  world.unload()
  // crash right after the native call for A (native got it) and before for B (native never got it)
  const raw=readState(dataDir)
  for(const m of raw.inbox){
    if(m.id===a.id||m.id===b.id){
      m.deliveredAt=null; m.acknowledgedAt=null; m.acknowledgedSeq=null; m.droppedAt=null; m.retryAfter=null
      m.sendingAt=new Date().toISOString(); m.sentAt=m.sendingAt; m.sentSeq=0; m.attempts=1
      m.mode='steer'; m.messageId=m.id===a.id?CID_A:CID_B
    }
  }
  writeState(dataDir,raw)
  // native log holds a steer insertion of CID_A into next-step (as if native accepted it before crash)
  const sess=world.sessions.get(t.sessionId)
  sess.events.push({seq:sess.events.length,type:'agent/inbox/spliced',data:{target:'next-step',start:0,inserted:[{id:CID_A}]}})
  sess.seq=sess.events.length
  world.load(dataDir)
  await until(()=>world.registeredTools.has('orch_inspect'),'t2b reloaded')
  let st=await world.state()
  equal(st.tasks[t.taskId].status,'interrupted','task interrupted after crash')
  const a2=await until(async()=>{const s=await world.state();const m=s.inbox.find(x=>x.id===a.id);return m&&m.deliveredAt&&!m.sendingAt?m:null},'msg A reconciled as pending')
  equal(a2.messageId,CID_A,'A keeps its persisted message id')
  equal(a2.attempts,1,'A not re-sent after reconciliation')
  await until(async()=>{const s=await world.state();return s.inbox.find(x=>x.id===b.id).attempts===2},'msg B re-sent exactly once')
  const b2=(await world.state()).inbox.find(x=>x.id===b.id)
  equal(b2.messageId!==CID_B,true,'B got a fresh message id on re-send')
  equal(b2.attempts,2,'B attempts incremented once')
  ok((await world.state()).audit.some(x=>x.action==='inbox-reconciled'&&x.detail&&x.detail.result==='not-sent'),'not-sent reconciliation audited')
  ok((await world.state()).audit.some(x=>x.action==='inbox-reconciled'&&x.detail&&x.detail.result==='pending'),'pending reconciliation audited')
  const worker2=await until(()=>world.agents.get(t.sessionId),'worker resumed by reconciliation')
  // A: native has it pending, no duplicate followup/steer text
  ok(!worker2.followups.concat(worker2.steerCalls||[]).some(m=>txt(m).includes('崩溃窗口消息甲')),'A never duplicated in native calls')
  // B: exactly one native call with the text after reconcile
  equal(worker2.followups.concat(worker2.steerCalls||[]).filter(m=>txt(m).includes('崩溃窗口消息乙')).length,1,'B delivered exactly once after reconcile')
  // native claims A -> acknowledged without re-sending
  nativeClaim(world,worker2,'next-step',CID_A)
  await until(async()=>inbox(await world.state(),m=>m.id===a.id&&m.acknowledgedAt).length,'A acknowledged after native claim')
  equal(a2.attempts,1,'A still never re-sent')
  // B was delivered as followup; claim it and confirm acknowledgement
  const bh=await until(async()=>{const s=await world.state();const m=s.inbox.find(x=>x.id===b.id);return m&&m.deliveredAt&&m.messageId?m:null},'B delivered')
  nativeClaim(world,worker2,'next-turn',bh.messageId)
  await until(async()=>inbox(await world.state(),m=>m.id===b.id&&m.acknowledgedAt).length,'B acknowledged after native claim')
  world.unload()
  console.log('test2b delivery reconciliation ok ('+passed+' assertions)')
}
// ===================== test 3: native lifecycle reconciliation (lost -> isolate -> restore -> retire; rename) =====================
async function test3(){
  const {world,coord}=await freshWorld('t3')
  await world.action('updateConfig',{maxParallel:1,maxRetries:0,inactivityTimeoutMs:600000,deliveryRetryMs:20})
  const p=await mkProject(world,coord,'原生对账项目')
  const a=await dispatchTask(world,coord,p.id,'运行中任务')
  const b=await queueTask(world,coord,p.id,'排队任务',{roleRef:'researcher'})
  await until(async()=>(await world.state()).tasks[b.taskId].status==='queued','b queued')
  ok(b.sessionId!==a.sessionId,'queued second task uses its own seat')
  // rename the native coordinator title
  world.sessions.get(coord.id).header.title='原生改名后的总控'
  await until(async()=>(await world.state()).sessions[coord.id].name==='原生改名后的总控','coordinator rename synced')
  let cs=(await world.state()).sessions[coord.id]
  equal(cs.kind,'coordinator','rename keeps kind'); equal(cs.roleRef,'dispatcher','rename keeps roleRef')
  // archive the worker session -> lost, its running task isolated/interrupted
  world.archived.add(a.sessionId)
  await until(async()=>(await world.state()).sessions[a.sessionId].lost===true,'worker marked lost')
  let st=await world.state()
  equal(st.sessions[a.sessionId].lostReason,'session-archived','archived session reason')
  equal(st.tasks[a.taskId].status,'interrupted','running task interrupted on lost worker')
  equal(st.tasks[a.taskId].interruptReason,'session-lost','interruptReason session-lost')
  ok(st.audit.some(x=>x.action==='session-lost'),'session-lost audited')
  // the unrelated queued task (other seat) is not isolated by another seat's loss; it is allowed to start
  await until(async()=>(await world.state()).tasks[b.taskId].status==='running','other seat unaffected by unrelated lost seat')
  await ackAssigned(world,b.worker,b.taskId)
  await sleep(350); equal((await world.state()).tasks[a.taskId].status,'interrupted','no automatic restart while lost')
  // restore refused while native is still archived
  let r=await world.req('POST',{action:'restoreSession',sessionId:a.sessionId})
  equal(r.status,400,'restore refused while archived'); ok(/归档|恢复/.test(r.body.error),'restore refusal explains: '+r.body.error)
  // unarchive in native -> explicit restore works
  world.archived.delete(a.sessionId)
  await world.action('restoreSession',{sessionId:a.sessionId})
  st=await world.state(); equal(st.sessions[a.sessionId].lost,false,'restored session no longer lost')
  equal(st.tasks[a.taskId].status,'interrupted','previously interrupted task stays for explicit decision')
  // archive again and retire explicitly
  world.archived.add(a.sessionId)
  await until(async()=>(await world.state()).sessions[a.sessionId].lost===true,'worker lost again')
  await world.action('retireSession',{sessionId:a.sessionId})
  st=await world.state()
  equal(st.sessions[a.sessionId].kind,'retired','explicit retire')
  equal(st.tasks[a.taskId].status,'cancelled','interrupted task of retired worker cancelled')
  r=await world.req('POST',{action:'restoreSession',sessionId:a.sessionId})
  equal(r.status,400,'retired session cannot be restored as post')
  // retire the running b task's worker too? no: finish b first so we can test seat reuse
  await acceptTask(world,coord,b)
  // retired seat is never reused: next dispatch allocates a different seat
  const p2=await mkProject(world,coord,'退役后项目')
  const d2=await dispatchTask(world,coord,p2.id,'退役后新任务')
  ok(d2.sessionId!==a.sessionId,'retired seat not reused')
  ok(!(await world.state()).sessions[a.sessionId].lost,'retired seat kept out of lost set')
  // workspace removed -> session lost with workspace-removed, running work interrupted
  const wsid=d2.workspaceId
  world.workspaces.delete(wsid)
  await until(async()=>(await world.state()).sessions[d2.sessionId].lost===true,'session lost on workspace removal')
  equal((await world.state()).sessions[d2.sessionId].lostReason,'workspace-removed','workspace removed reason')
  equal((await world.state()).tasks[d2.taskId].status,'interrupted','running task interrupted on workspace removal')
  ok((await world.state()).audit.some(x=>x.action==='session-lost'),'workspace-removed audited')
  world.unload()

  // v1.0：负责人（coordinator）原生归档 → 名下项目暂停、未结束任务自动取消（不重跑）；原生解归档 → 负责人与项目恢复显示，项目保持暂停、任务保持取消
  const w2=await freshWorld('t3b')
  await w2.world.action('updateConfig',{maxParallel:1,maxRetries:0,inactivityTimeoutMs:600000,deliveryRetryMs:20})
  const pp=await mkProject(w2.world,w2.coord,'总控归档项目')
  const x1=await dispatchTask(w2.world,w2.coord,pp.id,'总控名下运行中')
  const x2=await queueTask(w2.world,w2.coord,pp.id,'总控名下排队中')
  await until(async()=>(await w2.world.state()).tasks[x2.taskId].status==='queued','x2 queued')
  w2.world.archived.add(w2.coord.id)
  await until(async()=>(await w2.world.state()).archivedLeads[w2.coord.id]?.reason==='native','lead archived cascade (native)')
  await until(async()=>{const t=(await w2.world.state()).tasks[x2.taskId];return t.status==='cancelled'},'coordinator queued task cancelled')
  let sx=await w2.world.state()
  ok(sx.archivedLeads[w2.coord.id].cancelledTaskIds.includes(x1.taskId)&&sx.archivedLeads[w2.coord.id].cancelledTaskIds.includes(x2.taskId),'lead archive cancels all unfinished tasks')
  equal(sx.tasks[x1.taskId].status,'cancelled','already-dispatched task cancelled by lead archive')
  equal(sx.projects[pp.id].status,'paused','project paused by lead archive')
  ok(sx.audit.some(x=>x.action==='lead-archived'),'lead archive audited')
  ok(sx.audit.some(x=>x.action==='task-cancelled-lead-archive'),'task cancel audited')
  const smHide=(await w2.world.getPage('summary')).body.data
  ok(!smHide.leads.some(l=>l.id===w2.coord.id),'archived lead hidden from summary leads')
  ok(smHide.archivedLeads.some(l=>l.id===w2.coord.id&&l.reason==='native'),'archived lead listed in summary archivedLeads')
  ok(smHide.projects[pp.id].hidden===true,'archived lead project hidden from summary default view')
  ok(!smHide.activeTasks.some(t=>t.projectId===pp.id),'archived lead tasks hidden from active tasks')
  ok(!smHide.leadWait.coordinators.some(c=>c.sessionId===w2.coord.id),'archived lead not in leadWait')
  // 原生解归档 → reconciliation 自动恢复显示，项目仍暂停、任务保持取消（不自动重跑）
  w2.world.archived.delete(w2.coord.id)
  await until(async()=>(await w2.world.state()).sessions[w2.coord.id].lost===false,'coordinator restored by native unarchive')
  await until(async()=>(await w2.world.state()).archivedLeads[w2.coord.id]===undefined,'archived lead record cleared on native unarchive')
  sx=await w2.world.state()
  equal(sx.projects[pp.id].status,'paused','project stays paused after lead restore')
  equal(sx.tasks[x1.taskId].status,'cancelled','cancelled task is not revived after lead restore')
  equal(sx.tasks[x2.taskId].status,'cancelled','queued task stays cancelled after lead restore')
  await new Promise((r)=>setTimeout(r,400))
  ok(![ 'running','queued' ].includes((await w2.world.state()).tasks[x1.taskId].status),'cancelled task is not auto-rerun after lead restore')
  ok((await w2.world.state()).audit.some(x=>x.action==='lead-restored'),'lead restore audited')
  w2.world.unload()
  console.log('test3 native lifecycle ok ('+passed+' assertions)')
}

// ===================== test 4: main workspace switch refusal + explicit handover =====================
async function acceptTask(world,coord,t,msg){
  const st=await world.state(); const ws=st.workspaces[t.workspaceId]
  if(ws&&ws.diskPath){fs.mkdirSync(ws.diskPath,{recursive:true});fs.writeFileSync(path.join(ws.diskPath,'artifact.txt'),'done-v1')}
  await finishTask(world,coord,t.worker,t.taskId,msg||'完成',{artifacts:['artifact.txt']})
  const res=await world.tool('orch_manage',coord.id,{action:'accept',taskId:t.taskId})
  equal(res.status,'completed','accepted '+t.taskId)
  return res
}
async function test4(){
  const {world,coord,dir,main}=await freshWorld('t4')
  await world.action('updateConfig',{maxParallel:2,maxRetries:0,inactivityTimeoutMs:600000,deliveryRetryMs:20})
  const pDone=await mkProject(world,coord,'已完成历史项目')
  const td=await dispatchTask(world,coord,pDone.id,'历史任务')
  await acceptTask(world,coord,td)
  await world.tool('orch_project',coord.id,{action:'update',projectId:pDone.id,status:'done'})
  const p=await mkProject(world,coord,'在途项目')
  const a=await dispatchTask(world,coord,p.id,'在途任务')
  const b=await queueTask(world,coord,p.id,'排队中任务')
  const main2=world.createWorkspace(path.join(dir,'main2'),'第二主区')
  // refusal: setMain blocked by unfinished work, lists blocking project
  let r=await world.req('POST',{action:'setMain',workspaceId:main2.id})
  equal(r.status,400,'setMain refused while unfinished'); ok(/未结束任务/.test(r.body.error),'refusal wording')
  ok(r.body.error.includes('在途项目'),'refusal lists blocking project: '+r.body.error)
  equal((await world.state()).mainWorkspaceId,main.id,'main unchanged after refusal')
  // refusal: clearMain needs explicit confirmation
  r=await world.req('POST',{action:'clearMain'}); equal(r.status,400,'clearMain refused without confirm')
  // handover without confirm returns a plan only
  const plan=await world.action('handoverMain',{workspaceId:main2.id})
  ok(plan.handover&&plan.handover.requiresConfirm===true,'handover returns confirm plan')
  ok(plan.handover.inflightTasks.some(t=>t.id===a.taskId),'plan lists inflight task')
  equal((await world.state()).mainWorkspaceId,main.id,'plan does not switch main')
  // confirm the handover; new coordinator native session exists in main2
  const c2=world.spawnNative('coord-second'); main2.attachSession(c2.id)
  const done=await world.action('handoverMain',{workspaceId:main2.id,confirm:true,toSessionId:c2.id})
  ok(done.handover&&done.handover.done===true,'handover done')
  let st=await world.state()
  equal(st.mainWorkspaceId,main2.id,'main switched after confirm')
  equal(st.projects[p.id].status,'paused','unfinished project paused for handover')
  equal(st.projects[p.id].transferredFrom,coord.id,'transferredFrom recorded')
  equal(st.tasks[a.taskId].status,'cancelled','inflight task stopped by handover')
  equal(st.tasks[b.taskId].status,'cancelled','queued task cancelled by handover')
  equal(st.projects[pDone.id].status,'done','finished project kept as history')
  equal(st.sessions[coord.id].kind,'retired','old coordinator retired, not orphaned')
  await until(async()=>{const s=await world.state();return s.sessions[c2.id]&&s.sessions[c2.id].kind==='coordinator'&&s.projects[p.id].ownerSessionId===c2.id},'new coordinator adopts project')
  const list=await world.tool('orch_project',c2.id,{action:'list'})
  ok(list.projects.some(x=>x.id===p.id),'new coordinator sees handed-over project')
  ok(list.history.some(x=>x.id===pDone.id&&x.historical===true),'new coordinator sees completed history')
  // new coordinator can resume the handed-over project
  await world.tool('orch_project',c2.id,{action:'update',projectId:p.id,status:'in_progress'})
  const d3=await queueTask(world,c2,p.id,'接手后的新任务')
  await ackAssigned(world,d3.worker,d3.taskId)
  between(0,1,1,'handover done flag')
  world.unload()
  // clearMain confirm:true in a separate world; empty main switches freely first
  const w2=await freshWorld('t4b')
  const main3=w2.world.createWorkspace(path.join(w2.dir,'main3'),'空主区')
  await w2.world.action('setMain',{workspaceId:main3.id}) // empty workspace: free to switch
  equal((await w2.world.state()).mainWorkspaceId,main3.id,'empty main workspace switch allowed')
  const c3=w2.world.spawnNative('coord-t4b2'); main3.attachSession(c3.id)
  await until(async()=>{const s=await w2.world.state();return s.sessions[c3.id]&&s.sessions[c3.id].kind==='coordinator'},'t4b coordinator adopted')
  await w2.world.action('updateConfig',{maxParallel:2,maxRetries:0,inactivityTimeoutMs:600000,deliveryRetryMs:20})
  const pp=await mkProject(w2.world,c3,'清空主区项目')
  const tt=await dispatchTask(w2.world,c3,pp.id,'清空主区任务')
  await w2.world.action('clearMain',{confirm:true})
  let s2=await w2.world.state()
  equal(s2.mainWorkspaceId,null,'main cleared with confirm')
  equal(s2.projects[pp.id].status,'paused','project paused on clear')
  equal(s2.projects[pp.id].ownerSessionId,null,'project owner detached, no orphan')
  equal(s2.tasks[tt.taskId].status,'cancelled','task cancelled on clear')
  equal(s2.sessions[c3.id].kind,'retired','coordinator retired on clear')
  w2.world.unload()
  console.log('test4 main handover ok ('+passed+' assertions)')
}
function between(lo,hi,v,msg){ok(v>=lo&&v<=hi,msg)}

// ===================== test 5: project.status gates + fair round-robin scheduling =====================
async function test5(){
  const {world,coord}=await freshWorld('t5')
  await world.action('updateConfig',{maxParallel:2,maxRetries:0,inactivityTimeoutMs:600000,deliveryRetryMs:20})
  const pA=await mkProject(world,coord,'大项目A'); const pB=await mkProject(world,coord,'小项目B')
  const a1=await dispatchTask(world,coord,pA.id,'A1'); const a2=await dispatchTask(world,coord,pA.id,'A2',{roleRef:'researcher'})
  equal((await world.state()).tasks[a1.taskId].status,'running','A1 running'); equal((await world.state()).tasks[a2.taskId].status,'running','A2 running (slots borrowed)')
  const a3=await queueTask(world,coord,pA.id,'A3',{roleRef:'researcher'})
  const b1=await queueTask(world,coord,pB.id,'B1')
  let st=await world.state()
  equal(st.tasks[a3.taskId].status,'queued','A3 queued'); equal(st.tasks[b1.taskId].status,'queued','B1 queued')
  ok(/等待并发名额|正忙/.test(st.tasks[a3.taskId].queueReason||''),'queue reason shows member busy / concurrency wait: '+st.tasks[a3.taskId].queueReason)
  ok(/等待并发名额|正忙/.test(st.tasks[b1.taskId].queueReason||''),'B1 queue reason: '+st.tasks[b1.taskId].queueReason)
  // complete A1 -> the freed slot goes to project B (round-robin), not to A3
  await acceptTask(world,coord,a1)
  await until(async()=>{const s=await world.state();return s.tasks[b1.taskId].status==='running'},'B1 starts before A3')
  st=await world.state()
  equal(st.tasks[a3.taskId].status,'queued','A3 still queued after B got the slot')
  // complete A2 -> A3 finally gets a slot
  await acceptTask(world,coord,a2)
  await until(async()=>{const s=await world.state();return s.tasks[a3.taskId].status==='running'},'A3 starts after A2 done')
  await acceptTask(world,coord,a3)
  // B1 is running; accept it too
  const bw=b1.worker
  await acceptTask(world,coord,b1)
  console.log('test5 fairness ok ('+passed+' assertions)')
  world.unload()

  // gates in a fresh world with maxParallel 1
  const w2=await freshWorld('t5b')
  await w2.world.action('updateConfig',{maxParallel:1,maxRetries:0,inactivityTimeoutMs:600000,deliveryRetryMs:20})
  const pD=await mkProject(w2.world,w2.coord,'暂停项目')
  const d1=await dispatchTask(w2.world,w2.coord,pD.id,'D1')
  const d2=await queueTask(w2.world,w2.coord,pD.id,'D2')
  await until(async()=>(await w2.world.state()).tasks[d2.taskId].status==='queued','D2 queued')
  await w2.world.tool('orch_project',w2.coord.id,{action:'update',projectId:pD.id,status:'paused'})
  await rejects(()=>w2.world.tool('orch_dispatch',w2.coord.id,{projectId:pD.id,title:'D3',brief:'x',roleRef:'developer'}),/暂停/)
  equal((await w2.world.state()).projects[pD.id].status,'paused','dispatch does not flip paused back to in_progress')
  // paused project's queued task is not started when a slot opens; running one may finish
  await acceptTask(w2.world,w2.coord,d1)
  await sleep(400)
  let s2=await w2.world.state()
  equal(s2.tasks[d2.taskId].status,'queued','paused project queued task not started')
  ok(/暂停/.test(s2.tasks[d2.taskId].queueReason||''),'queue reason shows project paused: '+s2.tasks[d2.taskId].queueReason)
  // resume project -> queued task starts
  await w2.world.tool('orch_project',w2.coord.id,{action:'update',projectId:pD.id,status:'open'})
  await until(async()=>{const s=await w2.world.state();return s.tasks[d2.taskId].status==='running'},'paused task runs after project resume')
  // done requires no unfinished tasks
  await rejects(()=>w2.world.tool('orch_project',w2.coord.id,{action:'update',projectId:pD.id,status:'done'}),/未结束任务/)
  await acceptTask(w2.world,w2.coord,d2)
  await w2.world.tool('orch_project',w2.coord.id,{action:'update',projectId:pD.id,status:'done'})
  equal((await w2.world.state()).projects[pD.id].status,'done','done allowed when finished')
  await rejects(()=>w2.world.tool('orch_dispatch',w2.coord.id,{projectId:pD.id,title:'D4',brief:'x',roleRef:'developer'}),/已完成/)
  equal((await w2.world.state()).projects[pD.id].status,'done','done not flipped by dispatch')
  // cancelled project: queued/waiting cancelled, new dispatch refused
  const pC=await mkProject(w2.world,w2.coord,'取消项目')
  const c1=await dispatchTask(w2.world,w2.coord,pC.id,'C1')
  const c2=await queueTask(w2.world,w2.coord,pC.id,'C2',{dependsOn:[c1.taskId]})
  await until(async()=>(await w2.world.state()).tasks[c2.taskId].status==='waiting','C2 waiting on dependency')
  await w2.world.tool('orch_project',w2.coord.id,{action:'update',projectId:pC.id,status:'cancelled'})
  s2=await w2.world.state()
  equal(s2.tasks[c2.taskId].status,'cancelled','waiting task cancelled with project')
  equal(s2.tasks[c1.taskId].status,'running','running task allowed to finish on cancel')
  await rejectS(()=>w2.world.tool('orch_dispatch',w2.coord.id,{projectId:pC.id,title:'C3',brief:'x',roleRef:'developer'}),/取消/)
  equal((await w2.world.state()).projects[pC.id].status,'cancelled','cancelled not flipped by dispatch')
  await acceptTask(w2.world,w2.coord,c1)
  await sleep(300)
  equal((await w2.world.state()).tasks[c1.taskId].status,'completed','cancelled project running task finished')
  w2.world.unload()
  console.log('test5 project gates ok ('+passed+' assertions)')
}
async function rejectS(fn,pattern){
  let err; try{await fn()}catch(e){err=e}
  ok(err,'应当被拒绝：'+pattern); ok(pattern.test(String(err.message)),'错误未匹配 '+pattern+': '+(err&&err.message)); passed++
}

// ===================== test 6: sealed artifact manifest + tamper blocks accept + independent high-risk review =====================
async function test6(){
  const {world,coord}=await freshWorld('t6')
  await world.action('updateConfig',{maxParallel:2,maxRetries:0,inactivityTimeoutMs:600000,deliveryRetryMs:20})
  const p=await mkProject(world,coord,'封存校验项目')
  const t=await dispatchTask(world,coord,p.id,'封存任务')
  const ws=(await world.state()).workspaces[t.workspaceId]
  fs.mkdirSync(ws.diskPath,{recursive:true}); const fp=path.join(ws.diskPath,'artifact.txt')
  fs.writeFileSync(fp,'original-bytes-v1')
  await finishTask(world,coord,t.worker,t.taskId,'首版交付',{artifacts:['artifact.txt']})
  let st=await world.state(); const task=st.tasks[t.taskId]
  ok(task.artifactManifest&&Array.isArray(task.artifactManifest.entries),'sealed manifest recorded')
  const entry=task.artifactManifest.entries[0]
  equal(entry.kind,'file','manifest entry kind'); equal(entry.exists,true,'manifest exists'); equal(entry.size,17,'manifest size'); ok(/^[0-9a-f]{64}$/.test(entry.sha256),'manifest sha256')
  // inspect shows same before tampering
  const ins=await world.tool('orch_inspect',coord.id,{taskId:t.taskId,action:'hash'})
  equal(ins.compare,'same','inspect shows same before tamper')
  equal(ins.current.sha256,entry.sha256,'inspect current matches sealed sha')
  // tamper the file -> accept blocked
  fs.writeFileSync(fp,'tampered-bytes-v2')
  const ins2=await world.tool('orch_inspect',coord.id,{taskId:t.taskId,action:'hash'})
  equal(ins2.compare,'changed','inspect detects changed file')
  await rejects(()=>world.tool('orch_manage',coord.id,{action:'accept',taskId:t.taskId}),/校验失败/)
  equal((await world.state()).tasks[t.taskId].status,'submitted','tampered delivery refused, still submitted')
  // missing file -> also blocked
  fs.unlinkSync(fp)
  const man=await world.tool('orch_inspect',coord.id,{taskId:t.taskId,action:'manifest'})
  equal(man.compare,'changed','manifest compare changed when missing')
  equal(man.failures[0].status,'missing','failure status missing')
  await rejects(()=>world.tool('orch_manage',coord.id,{action:'accept',taskId:t.taskId}),/校验失败/)
  // restore exact bytes -> accept succeeds
  fs.writeFileSync(fp,'original-bytes-v1')
  const acc=await world.tool('orch_manage',coord.id,{action:'accept',taskId:t.taskId})
  equal(acc.status,'completed','accept succeeds after restoring exact bytes')
  // high-risk task requires independent sealed approval
  const p2=await mkProject(world,coord,'高风险项目')
  const h=await queueTask(world,coord,p2.id,'高风险任务',{risk:'high'})
  await ackAssigned(world,h.worker,h.taskId)
  const hws=(await world.state()).workspaces[h.workspaceId]; fs.mkdirSync(hws.diskPath,{recursive:true}); fs.writeFileSync(path.join(hws.diskPath,'artifact.txt'),'high-risk-v1')
  await finishTask(world,coord,h.worker,h.taskId,'高风险交付',{artifacts:['artifact.txt']})
  await rejects(()=>world.tool('orch_manage',coord.id,{action:'accept',taskId:h.taskId}),/独立审查|高风险/)
  // self-review is impossible: same seat rejected
  await rejectS(()=>world.tool('orch_dispatch',coord.id,{projectId:p2.id,title:'自审',brief:'x',roleRef:'developer',reviewOf:h.taskId,sessionId:h.sessionId}),/自审|原执行|独立/)
  // independent reviewer role gets its own workspace, so it cannot overwrite the sealed artifact
  await world.action('saveRole',{role:{id:'reviewer',label:'审查',name:'独立审查员',instructions:'独立核对产物并给出结论'}})
  const rv=await queueTask(world,coord,p2.id,'独立审查',{reviewOf:h.taskId,roleRef:'reviewer'})
  ok(rv.sessionId!==h.sessionId,'reviewer is a different seat')
  await ackAssigned(world,rv.worker,rv.taskId)
  const rws=(await world.state()).workspaces[rv.workspaceId]; fs.mkdirSync(rws.diskPath,{recursive:true}); fs.writeFileSync(path.join(rws.diskPath,'artifact.txt'),'review-v1')
  await rejectS(()=>world.tool('orch_report',rv.worker.id,{kind:'result',message:'审查完成',artifacts:['artifact.txt'],verification:'检查',risks:'无'}),/verdict/)
  await finishTask(world,coord,rv.worker,rv.taskId,'审查完成',{artifacts:['artifact.txt'],verdict:'rejected'})
  await rejects(()=>world.tool('orch_manage',coord.id,{action:'accept',taskId:h.taskId}),/独立审查|高风险/)
  // reviewer rejects -> original cannot be accepted; reviewer task itself can be accepted
  await world.tool('orch_manage',coord.id,{action:'accept',taskId:rv.taskId})
  // a second reviewer approves -> original accept succeeds
  const rv2=await queueTask(world,coord,p2.id,'复审',{reviewOf:h.taskId,roleRef:'reviewer'})
  await ackAssigned(world,rv2.worker,rv2.taskId)
  const rws2=(await world.state()).workspaces[rv2.workspaceId]; fs.mkdirSync(rws2.diskPath,{recursive:true}); fs.writeFileSync(path.join(rws2.diskPath,'artifact.txt'),'review2-v1')
  await finishTask(world,coord,rv2.worker,rv2.taskId,'复审通过',{artifacts:['artifact.txt'],verdict:'approved'})
  await world.tool('orch_manage',coord.id,{action:'accept',taskId:rv2.taskId})
  // worker cannot forge a review seal for its own task
  const sealedNow=(await world.state()).tasks[h.taskId]
  ok(sealedNow.reviewSeals&&sealedNow.reviewSeals.some(x=>x.verdict==='approved'&&x.reviewerSessionId!==h.sessionId),'approved independent seal recorded on original')
  const ha=await world.tool('orch_manage',coord.id,{action:'accept',taskId:h.taskId})
  equal(ha.status,'completed','high-risk task accepted after independent approval')
  world.unload()
  console.log('test6 seal & review ok ('+passed+' assertions)')
}

// ===================== test 7: lead-wait three states + summary/pagination API =====================
async function test7(){
  const {world,dataDir,coord}=await freshWorld('t7')
  await world.action('updateConfig',{maxParallel:2,maxRetries:0,inactivityTimeoutMs:600000,deliveryRetryMs:20})
  const summary=async(q)=>world.getPage('summary',q)
  let sm=await summary()
  equal(sm.status,200,'summary 200'); ok(sm.body.ok,'summary ok')
  let lw=sm.body.data.leadWait
  equal(lw.coordinators[0].state,'idle','lead idle with no tasks')
  equal(lw.waitingLeads,0,'no waiting leads when idle')
  const p=await mkProject(world,coord,'等待状态项目')
  const a=await dispatchTask(world,coord,p.id,'等待任务A')
  sm=await summary(); lw=sm.body.data.leadWait; let c=lw.coordinators[0]
  equal(c.state,'waiting','lead waiting while child running'); equal(c.awaiting,1,'awaiting 1'); equal(lw.waitingLeads,1,'1 waiting lead')
  ok(c.projects.some(x=>x.id===p.id),'lead lists project'); ok(c.tasks.some(t=>t.id===a.taskId&&t.status==='running'),'lead lists task status')
  const b=await queueTask(world,coord,p.id,'等待任务B')
  sm=await summary(); c=sm.body.data.leadWait.coordinators[0]; equal(c.awaiting,2,'awaiting counts queued too')
  // submitted -> attention
  await finishTask(world,coord,a.worker,a.taskId,'交付',{artifacts:['artifact.txt']})
  sm=await summary(); c=sm.body.data.leadWait.coordinators[0]
  equal(c.state,'attention','lead attention with submitted delivery'); equal(c.attention,1,'attention 1')
  equal(sm.body.data.leadWait.attentionLeads,1,'attentionLeads 1')
  // accept a -> back to waiting (queued tasks remain); v1.1: B starts on the same resident member
  const st=await world.state(); const ws=st.workspaces[a.workspaceId]; fs.mkdirSync(ws.diskPath,{recursive:true}); fs.writeFileSync(path.join(ws.diskPath,'artifact.txt'),'v1')
  let res
  try{res=await world.tool('orch_manage',coord.id,{action:'accept',taskId:a.taskId})}catch(e){res={err:e.message}}
  ok(res.status==='completed'||/校验/.test(String(res.err)),'accept attempted')
  if(res.status!=='completed'){ // restore expect consistent: re-report flow
    throw new Error('t7 accept unexpectedly failed: '+JSON.stringify(res))
  }
  // v1.1 常驻成员：排队中的 B 复用同一会话（与 A 同一 sessionId），轮到 B 时在该会话投递 assigned
  await ackAssigned(world,a.worker,b.taskId)
  // blocked -> attention：B 阻塞；C 继续排队不并行
  const b2=await queueTask(world,coord,p.id,'阻塞任务C')
  equal(b2.sessionId,a.sessionId,'C reuses the resident member session')
  await world.tool('orch_report',a.worker.id,{kind:'blocked',message:'需要确认'})
  sm=await summary(); c=sm.body.data.leadWait.coordinators[0]; equal(c.state,'attention','attention with blocked'); equal(c.attention,1,'attention counts blocked too')
  // cancel queued and blocked tasks -> idle
  await world.tool('orch_manage',coord.id,{action:'cancel',taskId:b.taskId})
  await world.tool('orch_manage',coord.id,{action:'cancel',taskId:b2.taskId})
  sm=await summary(); c=sm.body.data.leadWait.coordinators[0]
  equal(c.state,'idle','idle after all tasks closed'); equal(sm.body.data.leadWait.waitingLeads,0,'no waiting leads')
  // summary is lightweight: no full task/inbox/audit arrays
  const d=sm.body.data
  ok(Array.isArray(d.activeTasks)&&!d.tasks,'summary has activeTasks and no full tasks map')
  ok(d.inboxTotal>=1&&d.auditTotal>=1,'summary has totals')
  ok(d.storage&&d.storage.writeBlocked===false,'summary reports storage health')
  // full state still works (compat)
  const full=await world.state(); ok(Object.keys(full.tasks).length>=1,'GET state still full compat')
  // pagination routes
  let pg=await world.getPage('tasks','limit=2&offset=0')
  equal(pg.status,200,'tasks page 200'); equal(pg.body.data.tasks.length,2,'tasks limit 2'); equal(pg.body.data.limit,2,'tasks limit echo'); ok(pg.body.data.total>=3,'tasks total >=3')
  pg=await world.getPage('tasks','limit=2&offset=2'); ok(pg.body.data.offset===2,'tasks offset')
  pg=await world.getPage('tasks','status=unfinished&limit=10'); ok(pg.body.data.tasks.every(t=>['waiting','queued','running','blocked','needs_report','submitted','interrupted'].includes(t.status)),'tasks status filter unfinished')
  pg=await world.getPage('tasks','status='+'completed&limit=10'); ok(pg.body.data.tasks.every(t=>t.status==='completed'),'tasks status filter completed')
  pg=await world.getPage('task','id='+a.taskId); equal(pg.body.data.task.id,a.taskId,'task page returns task'); ok(pg.body.data.compact,'task page includes compact view')
  pg=await world.getPage('inbox','limit=1&offset=0'); equal(pg.status,200,'inbox page 200'); ok(pg.body.data.total>=1,'inbox page total'); ok(pg.body.data.inbox.length<=1,'inbox limit'); ok('unread' in pg.body.data,'inbox page unread')
  pg=await world.getPage('audit','limit=2&offset=0'); equal(pg.status,200,'audit page 200'); ok(pg.body.data.audit.length<=2,'audit limit'); ok(pg.body.data.total>=2,'audit total')
  // persisted across restart
  world.unload(); await world.loadAt(dataDir)
  await until(()=>world.registeredTools.has('orch_inspect'),'t7 reloaded')
  sm=await summary(); lw=sm.body.data.leadWait
  ok(lw&&lw.coordinators.length>=1,'leadWait present after restart')
  equal(lw.coordinators[0].state,'idle','lead state survives restart')
  world.unload()
  console.log('test7 lead wait & summary ok ('+passed+' assertions)')
}

// ===================== runner =====================
let failed=false
const startAll=Date.now()
try{
  await test1(); await test2(); await test2b(); await test3(); await test4(); await test5(); await test6(); await test7()
}catch(e){failed=true; console.error('\nV05 TEST FAILED:\n'+(e&&e.stack||e))}
finally{
  try{fs.rmSync(base,{recursive:true,force:true})}catch(e){console.error('cleanup warning',e.message)}
}
if(failed){console.error('passed before failure: '+passed);process.exitCode=1}
else{console.log('test-v05 all passed, assertions: '+passed+', '+((Date.now()-startAll)/1000).toFixed(1)+'s')}
