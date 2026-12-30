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



// ===================== v1.2 subagent member harness =====================
const P=()=>({model:{provider:'mock',model:'m1',high:'high',low:'low',defaultEffort:'high',avoid:['bad'],fallback:'only-if-unavailable'},presets:{coordinator:'standard',worker:'ptc'}})
const txt=(m)=>m.content.filter(x=>x.type==='text').map(x=>x.text).join('')
const inbox=(st,pred)=>st.inbox.filter(pred)
let ctxDocs=0
void ctxDocs

function claimTask(world, child, messageId){
  const target = child.pendingStep && child.pendingStep.includes(messageId) ? 'next-step' : 'next-turn'
  world.claim(child, target, messageId)
}

function installSubagents(world){
  const calls={activations:[],messages:[],interrupts:[]}
  world.subagentCalls=calls
  world.subagents={
    startActivation: async (spec)=>{
      calls.activations.push(spec)
      assert.equal(spec.provider,'spawn','startActivation provider=spawn')
      assert.ok(spec.parent && spec.parent.id,'startActivation parent agent')
      assert.equal(spec.parentSession,undefined,'spec has no stray parentSession')
      assert.ok(/^[a-z][a-z0-9-]{0,31}$/.test(spec.name),'startActivation name conforms to DSH naming')
      const s=world.ensureSession(spec.childId,{preset:spec.agentPreset,model:spec.agentOptions})
      s.header.origin='subagent'; s.header.parentSession=spec.parent.id; s.header.delegationDepth=1
      if (spec.parent && spec.parent.session && spec.parent.session.header) { const ph=spec.parent.session.header; (ph.subagentCatalog||(ph.subagentCatalog=[])).push(spec.childId) }
      const a=world.newAgent(s,spec.agentOptions); world.activate(a)
      const messageId='sub-act-'+Math.random().toString(36).slice(2)
      a.followup({id:messageId,content:spec.prompt})
      return {messageId, dispose: async()=>world.offline(spec.childId), result:Promise.resolve()}
    },
    sendMessage: async (parent, childId, content, opts)=>{
      let child=world.agents.get(childId); if(!child && world.sessions.has(childId)){ child=world.newAgent(world.sessions.get(childId)); world.activate(child); calls.restores=(calls.restores||0)+1 } assert.ok(child,'sendMessage child live or persisted: '+childId)
      calls.messages.push({parentId:parent.id, childId, content, opts, permission: child.session.permission || null})
      const messageId='sub-msg-'+Math.random().toString(36).slice(2)
      const message={id:messageId,content}
      if(child.status==='running') child.steer(message); else child.followup(message)
      return messageId
    },
    interrupt: (childId, cause)=>{ calls.interrupts.push({childId,cause}); const c=world.agents.get(childId); if(c && c.status==='running') c.completeTurn('', {interrupted:true}) },
  }
  world.services.subagents=world.subagents
  world.ctx.subagents=world.subagents
  return calls
}

async function freshSubWorld(name){
  const instanceDir=path.join(base,name); fs.mkdirSync(instanceDir,{recursive:true})
  const dataDir=path.join(instanceDir,'data')
  const world=new World(); const calls=installSubagents(world)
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
  const {world,coord,calls}=await freshSubWorld('sub1')
  const p=(await world.tool('orch_project',coord.id,{action:'create',title:'子会话项目',brief:'验证新成员',acceptance:'有证据'})).project
  const d=await world.tool('orch_dispatch',coord.id,{projectId:p.id,title:'子会话首任务',brief:'最小修复',roleRef:'developer'})
  const child=await until(()=>world.agents.get(d.sessionId),'subagent child materialised')
  equal(calls.activations.length,1,'one startActivation for new member')
  await until(()=>calls.messages.length===1,'first task sent via sendMessage after permission ready')
  ok(txt({content:calls.activations[0].prompt}).includes('成员初始化占位'),'activation prompt is non-task bootstrap')
  ok(!txt({content:calls.activations[0].prompt}).includes('子会话首任务'),'activation prompt carries no task text')
  equal(calls.messages[0].permission,'full','first task sent only after full permission verified')
  equal(child.session.header.origin,'subagent','child header origin=subagent')
  equal(child.session.header.parentSession,coord.id,'child parentSession=coordinator')
  equal(child.session.header.delegationDepth,1,'child delegationDepth=1')
  ok(child.session.header.origin!=='main','child is not top-level')
  ok(Array.isArray(coord.session.header.subagentCatalog)&&coord.session.header.subagentCatalog.includes(d.sessionId),'parent subagentCatalog lists member')
  const st0=await world.state()
  ok(st0.sessions[d.sessionId].subagent===true,'session rec marked subagent')
  ok(!world.workspaces.get(st0.sessions[d.sessionId].workspaceId).sessionIds.includes(d.sessionId),'role workspace sessionIds excludes child')
  ok(Array.isArray(child.followups)&&child.followups.length>=1,'bootstrap delivered to child')
  ok(txt(child.followups[0]).includes('成员初始化占位')&&!txt(child.followups[0]).includes('子会话首任务'),'first prompt is placeholder')
  const firstAll=[...child.followups,...(child.steerCalls||[])]
  ok(firstAll.filter(f=>txt(f).includes('子会话首任务')).length===1,'real first task arrives after bootstrap')
  const assigned=await until(async()=>{const s=await world.state();return inbox(s,m=>m.taskId===d.taskId&&m.kind==='assigned'&&m.messageId)[0]},'first assigned delivered')
  equal(assigned.mode,'activation','first message mode activation')
  claimTask(world,child,assigned.messageId)
  await until(async()=>{const s=await world.state();return s.tasks[d.taskId].status==='running'},'first task running')
  await world.tool('orch_report',child.id,{kind:'result',message:'首任务完成',artifacts:['artifact.txt'],verification:'自检',risks:'无'})
  child.completeTurn('完成')
  await until(async()=>{const s=await world.state();return s.tasks[d.taskId].status==='submitted'&&s.tasks[d.taskId].sealedAt},'first task sealed')
  const wsDisk=st0.workspaces[st0.sessions[d.sessionId].workspaceId].diskPath
  fs.mkdirSync(wsDisk,{recursive:true}); fs.writeFileSync(path.join(wsDisk,'artifact.txt'),'ok')
  await world.tool('orch_manage',coord.id,{action:'accept',taskId:d.taskId})
  equal((await world.state()).tasks[d.taskId].status,'completed','first task accepted')

  // Second task reuses the same resident member; subsequent delivery uses subagents.sendMessage.
  const d2=await world.tool('orch_dispatch',coord.id,{projectId:p.id,title:'子会话续任务',brief:'继续消息',roleRef:'developer'})
  equal(d2.sessionId,d.sessionId,'second task reused child session')
  await until(()=>calls.messages.length===2,'sendMessage used for follow-up task')
  equal(calls.activations.length,1,'no second startActivation on reuse')
  equal(calls.messages[1].childId,d.sessionId,'sendMessage targets child session')
  const child2=world.agents.get(d.sessionId)
  equal(child2.session.header.origin,'subagent','child still subagent after reuse')
  ok(child2.followups.length>=2,'follow-up delivered to idle child')
  ok(calls.messages[1].content[0].text.includes('子会话续任务'),'follow-up text carries task')
  const assigned2=await until(async()=>{const s=await world.state();return inbox(s,m=>m.taskId===d2.taskId&&m.kind==='assigned'&&m.messageId)[0]},'second assigned delivered')
  claimTask(world,child2,assigned2.messageId)
  await until(async()=>{const s=await world.state();return s.tasks[d2.taskId].status==='running'},'second task running')
  await world.tool('orch_report',child2.id,{kind:'error',message:'模拟失败'})
  await until(async()=>{const s=await world.state();return s.tasks[d2.taskId].status==='failed'},'second task failed')
  child2.completeTurn('失败结束')
  const r=await world.tool('orch_manage',coord.id,{action:'retry',taskId:d2.taskId,confirm:true})
  ok(['queued','waiting'].includes(r.status),'retry requeued')
  await until(()=>calls.messages.length===3,'retry resumes through subagents.sendMessage')
  await until(async()=>{const s=await world.state();return s.tasks[d2.taskId].status==='running'},'retried task running')
  ok(calls.activations.length===1,'retry did not spawn another member')
  const runningMsg=await until(async()=>{const s=await world.state();return inbox(s,m=>m.taskId===d2.taskId&&m.kind==='assigned'&&m.messageId&&m.id!==assigned2.id)[0]},'retry assigned delivered')
  claimTask(world,child2,runningMsg.messageId)
  await world.tool('orch_manage',coord.id,{action:'message',sessionId:d.sessionId,message:'补充要求：保持子会话'})
  await until(()=>calls.messages.length===4,'running child receives steer through sendMessage')
  const steerMsg=await until(async()=>{const s=await world.state();return inbox(s,m=>m.toSessionId===d.sessionId&&String(m.text).includes('补充要求')&&m.mode)[0]},'steer inbox mode recorded')
  equal(steerMsg.mode,'steer','instruction to running child uses steer mode')
  ok(calls.messages[3].content[0].text.includes('下一步补充'),'steer header marks next-step supplement')
  ok(Array.isArray(child2.steerCalls)&&child2.steerCalls.length>=1,'running child steered')
  world.unload()

  // Permission failure after bootstrap must not mark activated, must not send task,
  // and a retry must reuse the same child without duplicating any executed task.
  const {world:w2,coord:c2,calls:calls2}=await freshSubWorld('subperm')
  const p2=(await w2.tool('orch_project',c2.id,{action:'create',title:'权限失败项目',brief:'验证不越权',acceptance:'有证据'})).project
  await w2.action('updateProject',{projectId:p2.id,project:{accessMode:'workspace'}})
  const origSet=w2.permissionPresets.set; let failSet=true
  w2.permissionPresets.set=(session,name)=>{ if(failSet) throw new Error('permission-set-failed: inject'); return origSet(session,name) }
  const d3=await w2.tool('orch_dispatch',c2.id,{projectId:p2.id,title:'权限失败重试任务',brief:'权限就绪前不得执行',roleRef:'developer'})
  await until(async()=>{const s=await w2.state();return s.tasks[d3.taskId].status==='blocked'},'permission failure blocks task')
  equal(calls2.activations.length,1,'one bootstrap activation on permission failure')
  equal(calls2.messages.length,0,'no real task sent before permission verified')
  const boot=calls2.activations[0]
  ok(txt({content:boot.prompt}).includes('成员初始化占位')&&!txt({content:boot.prompt}).includes('权限失败重试任务'),'permission-failed activation has only non-task placeholder')
  const child3=w2.agents.get(d3.sessionId); assert.ok(child3,'child exists after failed permission')
  equal(child3.session.permission,undefined,'permission remained unset after failure')
  const stB=await w2.state()
  equal(stB.sessions[d3.sessionId].subagentActivated,false,'permission failure does not mark activated')
  equal(inbox(stB,m=>m.taskId===d3.taskId&&m.kind==='assigned').length,0,'permission failure writes no assigned inbox')
  for(const f of child3.followups) ok(!txt(f).includes('权限失败重试任务'),'no task text reached child before permission')
  failSet=false
  await w2.tool('orch_manage',c2.id,{action:'retry',taskId:d3.taskId,confirm:true})
  await until(()=>calls2.messages.length===1,'retry sends real task after permission ready')
  equal(calls2.activations.length,1,'retry reuses existing child, no second activation')
  equal(calls2.messages[0].permission,'workspace','first task sent only after workspace permission verified')
  ok(calls2.messages[0].content[0].text.includes('权限失败重试任务'),'sendMessage carries real task after retry')
  await until(async()=>{const s=await w2.state();return s.tasks[d3.taskId].status==='running'},'retried task running')
  const child3b=w2.agents.get(d3.sessionId)
  const retryAll=[...child3b.followups,...(child3b.steerCalls||[])]
  equal(retryAll.filter(f=>txt(f).includes('权限失败重试任务')).length,1,'task body delivered exactly once')
  w2.unload()

  // MF1: permission failure -> plugin reload (runtime cleared, child offline) -> retry
  // must recover persisted child via sendMessage without a second startActivation.
  const cold=await freshSubWorld('subcold')
  const {world:w3,coord:c3,calls:calls3,dataDir:dir3}=cold
  const p3=(await w3.tool('orch_project',c3.id,{action:'create',title:'冷态重载项目',brief:'验证冷恢复',acceptance:'有证据'})).project
  await w3.action('updateProject',{projectId:p3.id,project:{accessMode:'workspace'}})
  const origSet3=w3.permissionPresets.set; let fail3=true
  w3.permissionPresets.set=(session,name)=>{ if(fail3) throw new Error('permission-set-failed: cold'); return origSet3(session,name) }
  const d4=await w3.tool('orch_dispatch',c3.id,{projectId:p3.id,title:'冷态重载权限任务',brief:'重载后只恢复不重建',roleRef:'developer'})
  await until(async()=>{const s=await w3.state();return s.tasks[d4.taskId].status==='blocked'},'cold permission failure blocks task')
  const cid4=d4.sessionId
  equal(calls3.activations.length,1,'cold scenario one activation before reload')
  w3.unload()
  await w3.loadAt(dir3)
  await until(()=>w3.registeredTools.has('orch_inspect'),'cold reload tools loaded')
  await until(()=>!w3.agents.get(cid4),'child disposed/offline after unload')
  fail3=false
  await w3.tool('orch_manage',c3.id,{action:'retry',taskId:d4.taskId,confirm:true})
  await until(()=>calls3.messages.some(m=>txt({content:m.content}).includes('冷态重载权限任务')),'cold retry sends real task via recovery')
  equal(calls3.activations.length,1,'cold retry did not call startActivation again')
  ok(calls3.restores>=1,'cold retry restored persisted child through sendMessage')
  await until(async()=>{const s=await w3.state();return s.tasks[d4.taskId].status==='running'},'cold retried task running')
  const stC=await w3.state()
  equal(stC.sessions[cid4].subagentActivated,true,'cold retry marks activated true')
  const coldChild=w3.agents.get(cid4)
  const coldAll=[...coldChild.followups,...(coldChild.steerCalls||[])]
  equal(coldAll.filter(f=>txt(f).includes('冷态重载权限任务')).length,1,'cold retry delivers real task exactly once')
  const coldReal=calls3.messages.filter(m=>txt({content:m.content}).includes('冷态重载权限任务'))
  equal(coldReal.length,1,'cold retry one real sendMessage')
  equal(coldReal[0].permission,'workspace','cold retry real task sent after workspace permission verified')
  const warns3=[]; const origWarn=console.warn; console.warn=(...a)=>warns3.push(a.map(String).join(' '))
  await new Promise(r=>setTimeout(r,2600))
  console.warn=origWarn
  const stC2=await w3.state()
  equal(calls3.messages.filter(m=>txt({content:m.content}).includes('冷态重载权限任务')).length,1,'cold retry: no duplicate sendMessage after retry window')
  const coldAfterChild=w3.agents.get(cid4)
  const coldAfter=[...coldAfterChild.followups,...(coldAfterChild.steerCalls||[])]
  equal(coldAfter.filter(f=>txt(f).includes('冷态重载权限任务')).length,1,'cold retry: child executes real task once after retry window')
  equal(stC2.sessions[cid4].subagentActivated,true,'cold retry: still activated after retry window')
  const coldMsg=stC2.inbox.find(m=>m.taskId===d4.taskId&&m.kind==='assigned')
  ok(coldMsg&&coldMsg.deliveredAt&&coldMsg.messageId,'cold retry: delivery recorded after retry window')
  equal(coldMsg.deliveryError,undefined,'cold retry: no delivery error after send')
  equal(coldMsg.deliveryFailures,0,'cold retry: no retry failures after send')
  ok(!warns3.some(w=>/TypeError|cannot read properties|deliverPending error/.test(w)),'cold retry: post-send cleanup throws nothing')
  w3.unload()

  // MF1 fallback: startActivation reports DUPLICATE_CHILD for an already persisted childId
  // must fall back to recovery and deliver the real task once, not repeat activation.
  const dup=await freshSubWorld('subdup')
  const {world:w4,coord:c4,calls:calls4}=dup
  const p4=(await w4.tool('orch_project',c4.id,{action:'create',title:'重复子会话项目',brief:'验证回退',acceptance:'有证据'})).project
  let dupOnce=true
  w4.subagents.startActivation=async(spec)=>{
    if(!dupOnce) throw new Error('unexpected second startActivation')
    dupOnce=false; calls4.activations.push(spec)
    const s=w4.ensureSession(spec.childId,{preset:spec.agentPreset,model:spec.agentOptions})
    s.header.origin='subagent'; s.header.parentSession=spec.parent.id; s.header.delegationDepth=1
    throw new Error('subagent "'+spec.childId+'" already exists (DUPLICATE_CHILD)')
  }
  const d5=await w4.tool('orch_dispatch',c4.id,{projectId:p4.id,title:'重复子会话恢复任务',brief:'回退恢复',roleRef:'developer'})
  await until(()=>calls4.messages.some(m=>txt({content:m.content}).includes('重复子会话恢复任务')),'DUPLICATE_CHILD fallback sends real task')
  equal(calls4.activations.length,1,'DUPLICATE_CHILD fallback does not retry startActivation')
  equal(calls4.messages.filter(m=>txt({content:m.content}).includes('重复子会话恢复任务')).length,1,'DUPLICATE_CHILD fallback real task exactly once')
  await until(async()=>{const s=await w4.state();return s.tasks[d5.taskId].status==='running'},'DUPLICATE_CHILD fallback task running')
  const stD=await w4.state()
  equal(stD.sessions[d5.sessionId].subagentActivated,true,'DUPLICATE_CHILD fallback marks activated true')
  const dupChild=w4.agents.get(d5.sessionId)
  const dupAll=[...dupChild.followups,...(dupChild.steerCalls||[])]
  equal(dupAll.filter(f=>txt(f).includes('重复子会话恢复任务')).length,1,'DUPLICATE_CHILD fallback child executes real task once')
  const warns4=[]; const origWarn4=console.warn; console.warn=(...a)=>warns4.push(a.map(String).join(' '))
  await new Promise(r=>setTimeout(r,2600))
  console.warn=origWarn4
  const stD2=await w4.state()
  equal(calls4.messages.filter(m=>txt({content:m.content}).includes('重复子会话恢复任务')).length,1,'DUPLICATE_CHILD fallback: no duplicate sendMessage after retry window')
  const dupAfterChild=w4.agents.get(d5.sessionId)
  const dupAfter=[...dupAfterChild.followups,...(dupAfterChild.steerCalls||[])]
  equal(dupAfter.filter(f=>txt(f).includes('重复子会话恢复任务')).length,1,'DUPLICATE_CHILD fallback: child executes task once after retry window')
  equal(stD2.sessions[d5.sessionId].subagentActivated,true,'DUPLICATE_CHILD fallback: still activated after retry window')
  const dupMsg=stD2.inbox.find(m=>m.taskId===d5.taskId&&m.kind==='assigned')
  ok(dupMsg&&dupMsg.deliveredAt&&dupMsg.messageId,'DUPLICATE_CHILD fallback: delivery recorded after retry window')
  equal(dupMsg.deliveryError,undefined,'DUPLICATE_CHILD fallback: no delivery error after send')
  equal(dupMsg.deliveryFailures,0,'DUPLICATE_CHILD fallback: no retry failures after send')
  ok(!warns4.some(w=>/TypeError|cannot read properties|deliverPending error/.test(w)),'DUPLICATE_CHILD fallback: post-send cleanup throws nothing')
  w4.unload()

  console.log('test-subagent-members all passed, assertions: '+passed)
}
await main()
