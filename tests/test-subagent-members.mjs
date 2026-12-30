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



// ===================== v1.3 ordinary non-main-workspace member harness =====================
const P=()=>({model:{provider:'mock',model:'m1',high:'high',low:'low',defaultEffort:'high',avoid:['bad'],fallback:'only-if-unavailable'},presets:{coordinator:'standard',worker:'ptc'}})
const txt=(m)=>m.content.filter(x=>x.type==='text').map(x=>x.text).join('')
const inbox=(st,pred)=>st.inbox.filter(pred)
function claimTask(world, child, messageId){
  const target = child.pendingStep && child.pendingStep.includes(messageId) ? 'next-step' : 'next-turn'
  world.claim(child, target, messageId)
}
function trapSubagentService(world){
  const calls={activations:0,messages:0}
  const trap={
    startActivation: async()=>{ calls.activations++; throw new Error('startActivation must not be called') },
    sendMessage: async()=>{ calls.messages++; throw new Error('subagent sendMessage must not be called') },
    interrupt: ()=>{},
  }
  world.services.subagents=trap; world.ctx.subagents=trap
  return calls
}
async function freshWorld(name){
  const instanceDir=path.join(base,name); fs.mkdirSync(instanceDir,{recursive:true})
  const dataDir=path.join(instanceDir,'data')
  const world=new World(); const calls=trapSubagentService(world)
  const main=world.createWorkspace(path.join(instanceDir,'main'),name+'主区')
  world.load(dataDir)
  await until(()=>world.registeredTools.has('orch_inspect'),name+' loaded')
  await world.action('saveOnboarding',{preference:P()})
  await world.action('setMain',{workspaceId:main.id})
  const coord=world.spawnNative('coord-'+name); main.attachSession(coord.id)
  await until(async()=>(await world.state()).sessions[coord.id]?.kind==='coordinator'&&coord.guards.length,name+' coordinator')
  await world.action('updateConfig',{maxParallel:1,maxRetries:0,inactivityTimeoutMs:600000,deliveryRetryMs:20})
  return {world,dataDir,main,coord,dir:instanceDir,calls}
}

async function main(){
  const {world,main,coord,calls}=await freshWorld('sub1')
  const p=(await world.tool('orch_project',coord.id,{action:'create',title:'非主子会话项目',brief:'验证普通会话成员',acceptance:'有证据'})).project
  const d=await world.tool('orch_dispatch',coord.id,{projectId:p.id,title:'普通子会话首任务',brief:'最小修复',roleRef:'developer'})
  const child=await until(()=>world.agents.get(d.sessionId),'ordinary member session created')
  const assigned=await until(async()=>{const s=await world.state();return inbox(s,m=>m.taskId===d.taskId&&m.kind==='assigned'&&m.messageId)[0]},'first assigned delivered')
  equal(calls.activations,0,'no subagent startActivation for new member')
  equal(calls.messages,0,'no subagent sendMessage for new member')
  equal(child.session.header.origin,undefined,'ordinary session header has no origin=subagent')
  equal(child.session.header.parentSession,undefined,'ordinary session header has no subagent parentSession')
  equal(child.session.header.delegationDepth,undefined,'ordinary session header has no delegationDepth')
  equal(coord.session.header.subagentCatalog,undefined,'coordinator has no subagentCatalog')
  const st0=await world.state(); const rec0=st0.sessions[d.sessionId]
  equal(rec0.subagent,undefined,'session rec is not subagent')
  equal(rec0.sessionKind,'workspace-child','session rec marked workspace-child')
  equal(rec0.parentSessionId,coord.id,'ledger parentSessionId is coordinator')
  ok(rec0.workspaceId!==main.id,'member is in a non-main workspace')
  const roleWs=world.workspaces.get(rec0.workspaceId); assert.ok(roleWs,'role workspace exists')
  ok(roleWs.sessionIds.includes(d.sessionId),'role workspace sessionIds includes member')
  ok(!main.sessionIds.includes(d.sessionId),'main workspace sessionIds excludes member')
  equal(child.session.permission,'full','first task delivered only after full permission verified')
  equal(child.followups.filter(f=>txt(f).includes('普通子会话首任务')).length,1,'first task delivered exactly once')
  claimTask(world,child,assigned.messageId)
  await until(async()=>{const s=await world.state();return s.tasks[d.taskId].status==='running'},'first task running')
  await world.tool('orch_report',child.id,{kind:'result',message:'首任务完成',artifacts:['artifact.txt'],verification:'自检',risks:'无'})
  child.completeTurn('完成')
  await until(async()=>{const s=await world.state();return s.tasks[d.taskId].status==='submitted'&&s.tasks[d.taskId].sealedAt},'first task sealed')
  const wsDisk=st0.workspaces[rec0.workspaceId].diskPath
  fs.mkdirSync(wsDisk,{recursive:true}); fs.writeFileSync(path.join(wsDisk,'artifact.txt'),'ok')
  await world.tool('orch_manage',coord.id,{action:'accept',taskId:d.taskId})
  equal((await world.state()).tasks[d.taskId].status,'completed','first task accepted')

  const d2=await world.tool('orch_dispatch',coord.id,{projectId:p.id,title:'普通子会话续任务',brief:'继续消息',roleRef:'developer'})
  equal(d2.sessionId,d.sessionId,'second task reused the same ordinary member session')
  await until(()=>[...child.followups,...(child.steerCalls||[])].some(f=>txt(f).includes('普通子会话续任务')),'follow-up delivered to same member')
  equal(calls.activations,0,'reuse did not start subagent')
  ok((await world.state()).sessions[d.sessionId].workspaceId===rec0.workspaceId,'reuse stays in role workspace')
  const assigned2=await until(async()=>{const s=await world.state();return inbox(s,m=>m.taskId===d2.taskId&&m.kind==='assigned'&&m.messageId)[0]},'second assigned delivered')
  claimTask(world,child,assigned2.messageId)
  await until(async()=>{const s=await world.state();return s.tasks[d2.taskId].status==='running'},'second task running')
  await world.tool('orch_manage',coord.id,{action:'message',sessionId:d.sessionId,message:'补充要求：保持普通子会话'})
  await until(()=>[...(child.steerCalls||[]),...child.followups].some(f=>txt(f).includes('补充要求：保持普通子会话')),'running member receives ordinary steer')
  equal(calls.messages,0,'ordinary member never uses subagent sendMessage')
  world.unload()

  // Permission failure on an ordinary session: no task text delivered, retry uses same session once.
  const {world:w2,coord:c2,calls:calls2}=await freshWorld('subperm')
  const p2=(await w2.tool('orch_project',c2.id,{action:'create',title:'权限失败项目',brief:'验证不越权',acceptance:'有证据'})).project
  await w2.action('updateProject',{projectId:p2.id,project:{accessMode:'workspace'}})
  const origSet=w2.permissionPresets.set; let failSet=true
  w2.permissionPresets.set=(session,name)=>{ if(failSet) throw new Error('permission-set-failed: inject'); return origSet(session,name) }
  const d3=await w2.tool('orch_dispatch',c2.id,{projectId:p2.id,title:'权限失败重试任务',brief:'权限就绪前不得执行',roleRef:'developer'})
  await until(async()=>{const s=await w2.state();return s.tasks[d3.taskId].status==='blocked'},'permission failure blocks task')
  const child3=w2.agents.get(d3.sessionId); assert.ok(child3,'ordinary member session exists after permission failure')
  equal(calls2.activations,0,'permission failure has no subagent activation')
  equal(child3.session.permission,undefined,'permission remained unset after failure')
  const stB=await w2.state()
  equal(inbox(stB,m=>m.taskId===d3.taskId&&m.kind==='assigned').length,0,'permission failure writes no assigned inbox')
  for(const f of child3.followups) ok(!txt(f).includes('权限失败重试任务'),'no task text reached member before permission')
  failSet=false
  await w2.tool('orch_manage',c2.id,{action:'retry',taskId:d3.taskId,confirm:true})
  await until(async()=>{const s=await w2.state();return s.tasks[d3.taskId].status==='running'},'retried task running')
  const child3b=w2.agents.get(d3.sessionId)
  const retryAll=[...child3b.followups,...(child3b.steerCalls||[])]
  equal(child3b.session.permission,'workspace','retry task delivered after workspace permission verified')
  equal(retryAll.filter(f=>txt(f).includes('权限失败重试任务')).length,1,'task body delivered exactly once after retry')
  equal(calls2.activations,0,'retry did not create subagent')
  w2.unload()

  // Cold reload: ordinary member resumes via agents.resume after plugin reload, no subagent path.
  const cold=await freshWorld('subcold')
  const {world:w3,coord:c3,calls:calls3,dataDir:dir3}=cold
  const p3=(await w3.tool('orch_project',c3.id,{action:'create',title:'冷态重载项目',brief:'验证冷恢复',acceptance:'有证据'})).project
  await w3.action('updateProject',{projectId:p3.id,project:{accessMode:'workspace'}})
  const origSet3=w3.permissionPresets.set; let fail3=true
  w3.permissionPresets.set=(session,name)=>{ if(fail3) throw new Error('permission-set-failed: cold'); return origSet3(session,name) }
  const d4=await w3.tool('orch_dispatch',c3.id,{projectId:p3.id,title:'冷态重载权限任务',brief:'重载后只恢复不重建',roleRef:'developer'})
  await until(async()=>{const s=await w3.state();return s.tasks[d4.taskId].status==='blocked'},'cold permission failure blocks task')
  const cid4=d4.sessionId
  w3.unload()
  await w3.loadAt(dir3)
  await until(()=>w3.registeredTools.has('orch_inspect'),'cold reload tools loaded')
  await until(()=>!w3.agents.get(cid4),'ordinary member disposed/offline after unload')
  fail3=false
  await w3.tool('orch_manage',c3.id,{action:'retry',taskId:d4.taskId,confirm:true})
  await until(async()=>{const s=await w3.state();return s.tasks[d4.taskId].status==='running'},'cold retried task running')
  const coldChild=w3.agents.get(cid4); assert.ok(coldChild,'cold member resumed as ordinary agent')
  const coldAll=[...coldChild.followups,...(coldChild.steerCalls||[])]
  equal(coldChild.session.permission,'workspace','cold retry task delivered after permission verified')
  equal(coldAll.filter(f=>txt(f).includes('冷态重载权限任务')).length,1,'cold retry delivers task exactly once')
  equal(calls3.activations,0,'cold retry never uses subagent activation')
  await new Promise(r=>setTimeout(r,1200))
  const coldAgain=w3.agents.get(cid4)
  equal([...coldAgain.followups,...(coldAgain.steerCalls||[])].filter(f=>txt(f).includes('冷态重载权限任务')).length,1,'no duplicate task after retry window')
  w3.unload()

  // Dynamic duty: workspaceMode=new creates a real non-main duty workspace; default uses a non-main role workspace.
  const dyn=await freshWorld('subdyn')
  const {world:w4,main:main4,coord:c4}=dyn
  const p4=(await w4.tool('orch_project',c4.id,{action:'create',title:'动态职责项目',brief:'验证非主工作区',acceptance:'有证据'})).project
  const dd=await w4.tool('orch_dispatch',c4.id,{projectId:p4.id,title:'动态新工作区任务',brief:'x',duty:{title:'调研职责',description:'验证工作区'},memberMode:'new',workspaceMode:'new'})
  ok(dd.workspaceId!==main4.id,'dynamic new member workspace is not main')
  const dws=(await w4.state()).workspaces[dd.workspaceId]
  equal(dws.kind,'duty','dynamic duty workspace kind')
  ok(dws.diskPath && fs.existsSync(dws.diskPath),'dynamic duty workspace has disk path')
  ok(!main4.sessionIds.includes(dd.sessionId),'dynamic new member not in main workspace')
  ok(w4.workspaces.get(dd.workspaceId).sessionIds.includes(dd.sessionId),'dynamic new member attached to duty workspace')
  const dd2=await w4.tool('orch_dispatch',c4.id,{projectId:p4.id,title:'动态默认工作区任务',brief:'x',duty:{title:'执行职责',description:'验证'},memberMode:'new'})
  ok(dd2.workspaceId!==main4.id,'dynamic default member workspace is not main')
  ok(!main4.sessionIds.includes(dd2.sessionId),'dynamic default member not in main workspace')
  const dws2=(await w4.state()).workspaces[dd2.workspaceId]
  equal(dws2.kind,'role','dynamic default uses non-main role workspace')
  w4.unload()

  console.log('test-subagent-members all passed, assertions: '+passed)
}
await main()
