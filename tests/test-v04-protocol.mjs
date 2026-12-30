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
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-orchestrator-v04-'))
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
      workspaceRegistry: { create: async (dir, title) => world.createWorkspace(dir, title), get: (id) => world.workspaces.get(id), list: () => Array.from(world.workspaces.values()) },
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
  load() { apply(this.ctx, { dataDir: path.join(base, 'data') }); return this }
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
  followup(message) { if (this.disposed) throw new Error('agent disposed'); this.followups.push(message); if (!this.pendingTurn) { this.pendingTurn=[]; this.pendingStep=[]; this.steerCalls=[]; } const start=this.pendingTurn.length; this.pendingTurn.push(message.id); this.world.emitInbox(this,'next-turn',start,[],[message]); this.status = 'running' }
  steer(message) { if (this.disposed) throw new Error('agent disposed'); if (!this.pendingTurn) { this.pendingTurn=[]; this.pendingStep=[]; this.steerCalls=[]; } this.steerCalls.push(message); const start=this.pendingStep.length; this.pendingStep.push(message.id); this.world.emitInbox(this,'next-step',start,[],[message]); }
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


const P=()=>({model:{provider:'mock',model:'m1',high:'high',low:'low',defaultEffort:'high',avoid:['bad'],fallback:'only-if-unavailable'},presets:{coordinator:'standard',worker:'ptc'}})
const followups=(a)=>a.followups.map(txt)
const txt=(m)=>m.content.filter(x=>x.type==='text').map(x=>x.text).join('')
const inbox=(st,pred)=>st.inbox.filter(pred)
let world,coord,worker,main,proj,task,roleWs
try {
  world=new World(); main=world.createWorkspace(path.join(base,'main'),'验收主区'); world.load();
  await until(()=>world.registeredTools.has('orch_inspect'),'v0.4 loaded');
  await world.action('saveOnboarding',{preference:P()}); await world.action('setMain',{workspaceId:main.id});
  coord=world.spawnNative('coord-v4'); main.attachSession(coord.id);
  await until(async()=> (await world.state()).sessions[coord.id]?.kind==='coordinator' && coord.guards.length,'coordinator ready');
  equal(coord.guard('orch_inspect'),undefined,'coordinator may inspect'); ok(coord.restrictions.some(r=>r.allow?.includes('orch_inspect')),'inspect in native allow list');
  proj=(await world.tool('orch_project',coord.id,{action:'create',title:'v0.4协议验收',brief:'测试可靠交付',acceptance:'有证据'})).project;
  await world.action('updateConfig',{maxRetries:0,inactivityTimeoutMs:120,deliveryRetryMs:20,maxParallel:4}); let st=await world.state(); equal(st.config.inactivityTimeoutMs,120,'timeout saved'); equal(st.config.maxRetries,0,'retries saved'); ok(st.audit.some(a=>a.action==='config'),'config update audited'); await rejects(()=>world.action('updateConfig',{maxParallel:4,maxRetries:0,inactivityTimeoutMs:1}),/50|inactivity|超时/);

  // Active member correction uses steer; acknowledged only after native claim.
  let d=await world.tool('orch_dispatch',coord.id,{projectId:proj.id,title:'核心实现',brief:'完成工作并交付',roleRef:'developer'}); task=d.taskId; worker=await until(()=>world.agents.get(d.sessionId),'worker created'); roleWs=d.workspaceId;
  let assigned=await until(async()=>{const s=await world.state();return inbox(s,m=>m.taskId===task&&m.kind==='assigned'&&m.messageId)[0]},'assigned delivered'); equal((await world.state()).tasks[task].status,'running','task running');
  world.claim(worker,'next-turn',assigned.messageId);
  await until(async()=>inbox(await world.state(),m=>m.id===assigned.id&&m.acknowledgedAt).length,'assigned receipt acknowledged');
  await world.tool('orch_manage',coord.id,{action:'message',sessionId:worker.id,message:'补充：保留现有字段名，下一工具步骤检查边界。'});
  await until(()=>worker.steerCalls.length===1,'instruction steered'); ok(txt(worker.steerCalls[0]).includes('不必等当前任务结束')&&txt(worker.steerCalls[0]).includes('保留现有字段名'),'steer content and timing hint'); equal(worker.status,'running','steer leaves running turn active'); ok(!worker.followups.some(m=>txt(m).includes('保留现有字段名')),'correction not queued as next-turn'); st=await world.state(); let corr=st.inbox.find(m=>m.kind==='instruction'); equal(corr.mode,'steer','transport mode recorded'); equal(corr.taskId,task,'correction attached to current task');
  await sleep(50); st=await world.state(); ok(st.inbox.find(m=>m.id===corr.id).acknowledgedAt===null,'queued steer is delivered but not yet acknowledged'); world.claim(worker,'next-step',corr.messageId); await until(async()=>inbox(await world.state(),m=>m.id===corr.id&&m.acknowledgedAt).length,'steer acknowledged after native claim');

  // Structured report pending freeze; only the report carrier remains allowed.
  const art=path.join(world.workspaces.get(roleWs).path,'artifact.txt'); fs.writeFileSync(art,'V04_READ_OK\nline2\n');
  let early=await world.tool('orch_report',worker.id,{kind:'result',message:'早期草稿',artifacts:['artifact.txt']}); equal(early.submission,'awaiting-seal','report pending seal');
  ok(/冻结|收妥/.test(worker.guard('ops_bash')||''),'ordinary execution frozen after result'); ok(/冻结|收妥/.test(worker.guard('orch_memory')||''),'memory mutation frozen'); equal(worker.guard('orch_report'),undefined,'idempotent report carrier stays allowed'); ok(worker.guard('orch_inspect')?.includes('冻结'),'frozen guard 也拒绝 inspect');
  await rejects(()=>world.tool('orch_inspect',worker.id,{taskId:task,action:'stat'}),/负责|coordinator|无权|只有/);
  let idemPending=await world.tool('orch_report',worker.id,{kind:'result',message:'不应覆盖早期草稿',artifacts:['other']}); ok(idemPending.idempotent,'pending report idempotent'); await rejects(()=>world.tool('orch_report',worker.id,{kind:'progress',message:'不应改'}),/收妥|不能改变/); await rejects(()=>world.tool('orch_manage',coord.id,{action:'message',sessionId:worker.id,message:'不应插入'}),/封存|待验收/); await rejects(()=>world.tool('orch_manage',coord.id,{action:'accept',taskId:task}),/封存|待验收/); await rejects(()=>world.tool('orch_inspect',coord.id,{taskId:task,action:'read'}),/封存|待验收|submitted/);

  worker.completeTurn('已提交，交由负责会话验收'); await until(async()=>{const x=await world.state();return x.tasks[task]?.status==='submitted'&&x.tasks[task]?.sealedAt},'submission sealed at turn end');
  st=await world.state(); let sealed=st.tasks[task]; equal(sealed.delivery.summary,'早期草稿','first submission preserved'); equal(worker.guard('ops_bash')?.includes('冻结'),true,'worker frozen while submitted'); let resultMsg=inbox(st,m=>m.taskId===task&&m.kind==='result')[0]; ok(resultMsg,'result notification created only after seal'); await until(async()=>inbox(await world.state(),m=>m.id===resultMsg.id&&m.messageId).length,'result delivery attempted'); let rd=inbox(await world.state(),m=>m.id===resultMsg.id)[0]; world.claim(coord,'next-turn',rd.messageId); await until(async()=>inbox(await world.state(),m=>m.id===resultMsg.id&&m.acknowledgedAt).length,'result receipt claimed'); await rejects(()=>world.tool('orch_report',worker.id,{kind:'progress',message:'封存后不能改'}),/待验收|不能改变/);

  // Bounded read-only inspection: hash/stat/read, no writes, declared artifacts only.
  let inf=await world.tool('orch_inspect',coord.id,{taskId:task,artifact:'artifact.txt',action:'read',offset:0,length:12}); let raw=JSON.stringify(inf); ok(raw.includes('V04_READ_OK'),'read returns declared file excerpt'); ok(raw.includes('totalBytes'),'read returns totalBytes'); let hs=await world.tool('orch_inspect',coord.id,{taskId:task,artifact:'artifact.txt',action:'hash'}); ok(/([a-f0-9]{64})/.test(JSON.stringify(hs)),'hash returns digest'); let stats=await world.tool('orch_inspect',coord.id,{taskId:task,artifact:'artifact.txt',action:'stat'}); ok(JSON.stringify(stats).includes('modifiedAt'),'stat metadata'); await rejects(()=>world.tool('orch_inspect',coord.id,{taskId:task,artifact:'artifact.txt',action:'read',length:40000}),/32768|长度|length|最多/); await rejects(()=>world.tool('orch_inspect',coord.id,{taskId:task,artifact:'../secret.txt',action:'read'}),/未声明|找不到|不在|artifact/); await rejects(()=>world.tool('orch_inspect',coord.id,{taskId:task,artifact:'C:/Windows/win.ini',action:'read'}),/未声明|找不到|不在|绝对|artifact/);
  await rejects(()=>world.tool('orch_manage','other',{action:'accept',taskId:task}),/负责|找不到|无权/);

  // Reject unlocks and steers/followups the exact same idle worker context; a second submit can then be accepted.
  let rej=await world.tool('orch_manage',coord.id,{action:'reject',taskId:task,note:'请核对超出根目录的产物声明，并把交付摘要写清楚'}); equal(rej.sameSessionId,worker.id,'rework stays same member'); await until(()=>followups(worker).some(s=>s.includes('超出根目录的产物声明')),'rework sent to same worker'); equal(worker.guard('ops_bash'),undefined,'reject unlocks tools'); st=await world.state(); equal(st.tasks[task].status,'running','rework running'); ok(Array.isArray(st.tasks[task].reviews)&&st.tasks[task].reviews.length===0&&st.tasks[task].review.verdict==='rejected','review verdict stored'); let rw=inbox(st,m=>m.taskId===task&&m.kind==='instruction').at(-1); world.claim(worker,'next-turn',rw.messageId);
  const outside=path.join(main.path,'outside-main.txt'); fs.writeFileSync(outside,'PRIVATE_OUTSIDE'); fs.writeFileSync(art,'SECOND_VERSION\n');
  let res2=await world.tool('orch_report',worker.id,{kind:'result',message:'第二次交付摘要',artifacts:['artifact.txt',outside,'https://example.invalid/x','../escape.txt'],verification:'读取测试通过',risks:'无'}); equal(res2.submission,'awaiting-seal','second report pending'); await until(async()=>{const x=await world.state();return x.tasks[task].sealedAt===undefined},'reject cleared old seal'); ok(worker.guard('ops_bash'),'freeze re-applied'); worker.completeTurn('第二次交付完成'); await until(async()=>{const x=await world.state();return x.tasks[task]?.status==='submitted'&&x.tasks[task]?.sealedAt},'second submission sealed'); st=await world.state(); resultMsg=inbox(st,m=>m.taskId===task&&m.kind==='result').at(-1); await until(async()=>inbox(await world.state(),m=>m.id===resultMsg.id&&m.messageId).length,'second result attempted'); rd=inbox(await world.state(),m=>m.id===resultMsg.id)[0]; world.claim(coord,'next-turn',rd.messageId); await until(async()=>inbox(await world.state(),m=>m.id===resultMsg.id&&m.acknowledgedAt).length,'second result ack');
  await rejects(()=>world.tool('orch_inspect',coord.id,{taskId:task,artifact:outside,action:'read'}),/根目录|范围|逃逸|不在|无权|拒绝|声明/); await rejects(()=>world.tool('orch_inspect',coord.id,{taskId:task,artifact:'https://example.invalid/x',action:'read'}),/URL|不支持|未声明|声明|网络/); await rejects(()=>world.tool('orch_inspect',coord.id,{taskId:task,artifact:'../escape.txt',action:'read'}),/根目录|范围|逃逸|不存在|声明/); let second=await world.tool('orch_inspect',coord.id,{taskId:task,artifact:0,action:'read'}); ok(JSON.stringify(second).includes('SECOND_VERSION'),'explicit zero-based integer index reads updated content'); await rejects(()=>world.tool('orch_inspect',coord.id,{taskId:task,action:'read'}),/artifact|多条|指定|选择/);
  let acc=await world.tool('orch_manage',coord.id,{action:'accept',taskId:task,note:'核对通过'}); st=await world.state(); equal(st.tasks[task].status,'completed','accepted after rework'); equal(st.tasks[task].review.verdict,'accepted','accepted verdict saved'); await rejects(()=>world.tool('orch_inspect',coord.id,{taskId:task,artifact:'artifact.txt',action:'read'}),/封存|待验收|submitted/);


  // Dependencies: failure blocks and warns; retry preserves waiting; only acceptance releases downstream.
  let up=await world.tool('orch_dispatch',coord.id,{projectId:proj.id,title:'上游接口',brief:'提供接口',roleRef:'developer'}); let down=await world.tool('orch_dispatch',coord.id,{projectId:proj.id,title:'下游联调',brief:'验收后进行联调',roleRef:'reviewer',dependsOn:[up.taskId]}); equal(up.sessionId,worker.id,'idle seat reused for next project task'); st=await world.state(); equal(st.tasks[down.taskId].status,'waiting','dependent initially waiting'); ok(JSON.stringify(st.tasks[down.taskId].waitingFor).includes(up.taskId),'waitingFor projects unmet dependency');
  let ua=await until(async()=>{const x=await world.state();return inbox(x,m=>m.taskId===up.taskId&&m.kind==='assigned'&&m.messageId)[0]},'upstream assignment delivered'); world.claim(worker,'next-turn',ua.messageId); await until(async()=>inbox(await world.state(),m=>m.id===ua.id&&m.acknowledgedAt).length,'upstream assignment ack');
  await world.tool('orch_report',worker.id,{kind:'error',message:'供应商接口暂不可用'}); await until(async()=>{const x=await world.state();return x.tasks[up.taskId].status==='failed'},'upstream terminal failure'); st=await world.state(); equal(st.tasks[up.taskId].retries||0,0,'maxRetries zero honored'); equal(st.tasks[down.taskId].status,'waiting','failure does not release downstream'); ok(st.audit.some(a=>a.action==='dependency-blocked'),'dependency warning audited'); ok(inbox(st,m=>m.taskId===down.taskId&&m.kind==='dependency_blocked').length===1,'lead warned once for blocked downstream'); let downRec=st.sessions[down.sessionId]; let downAgent=world.agents.get(down.sessionId); ok(!downAgent || downAgent.followups.length===0,'waiting task is not dispatched to member'); worker.completeTurn('无法继续，等待重试指示');
  let rr=await world.tool('orch_manage',coord.id,{action:'retry',taskId:up.taskId}); equal(rr.status,'queued','failed upstream retried'); await until(async()=>{const x=await world.state();return x.tasks[up.taskId].status==='running'},'retry assigned'); st=await world.state(); equal(st.tasks[down.taskId].status,'waiting','downstream stays waiting during retry'); let ua2=await until(async()=>{const x=await world.state();return inbox(x,m=>m.taskId===up.taskId&&m.kind==='assigned'&&m.messageId&&m.attempts>=1&&m.id!==ua.id)[0]},'retry assignment delivered'); world.claim(worker,'next-turn',ua2.messageId); await until(async()=>inbox(await world.state(),m=>m.id===ua2.id&&m.acknowledgedAt).length,'retry assignment ack');
  await world.tool('orch_report',worker.id,{kind:'result',message:'上游接口已经通过自测',artifacts:['artifact.txt'],verification:'模拟自测'}); worker.completeTurn('上游交付已提交'); await until(async()=>{const x=await world.state();return x.tasks[up.taskId].status==='submitted'},'upstream sealed'); st=await world.state(); equal(st.tasks[down.taskId].status,'waiting','sealed is not accepted: downstream remains waiting'); await world.tool('orch_manage',coord.id,{action:'accept',taskId:up.taskId}); await until(async()=>{const x=await world.state();return x.tasks[down.taskId].status==='running'},'accept releases downstream'); downAgent=await until(()=>world.agents.get(down.sessionId),'downstream agent exists'); await until(()=>downAgent.followups.some(m=>txt(m).includes('请执行任务「下游联调」')),'downstream receives assignment'); st=await world.state(); ok(st.audit.some(a=>a.action==='dependency-ready'),'dependency-ready audited'); ok(inbox(st,m=>m.taskId===down.taskId&&m.kind==='dependency').length===1,'lead receives one dependency-ready notice'); let da=inbox(st,m=>m.taskId===down.taskId&&m.kind==='assigned')[0]; if (da.messageId) { world.claim(downAgent,'next-turn',da.messageId); await until(async()=>inbox(await world.state(),m=>m.id===da.id&&m.acknowledgedAt).length,'downstream assignment ack'); }
  await world.tool('orch_manage',coord.id,{action:'cancel',taskId:down.taskId}); st=await world.state(); equal(st.tasks[down.taskId].status,'cancelled','dependent cancelled cleanly'); ok(Array.isArray(downAgent.cancels)&&downAgent.cancels.some(c=>c.kind==='parent'),'cancel aborts active member through agent.cancel');

  // Delivery failure: canceled native inbox item is retried with backoff and requires a fresh claim.
  let st7=await world.tool('orch_dispatch',coord.id,{projectId:proj.id,title:'可靠唤醒测试',brief:'验证消息被 DSH 丢弃后的重发',roleRef:'developer'}); let a7=await until(async()=>{const x=await world.state();return inbox(x,m=>m.taskId===st7.taskId&&m.kind==='assigned'&&m.messageId&&m.id!==ua.id&&m.id!==ua2.id)[0]},'task7 assigned'); world.claim(worker,'next-turn',a7.messageId); await until(async()=>inbox(await world.state(),m=>m.id===a7.id&&m.acknowledgedAt).length,'task7 assignment ack');
  await world.tool('orch_manage',coord.id,{action:'message',sessionId:worker.id,message:'必须保留的纠偏指示，不能静默丢失。'}); await until(()=>worker.steerCalls.length===2,'second steer sent'); let lossy=worker.steerCalls[1]; world.claim(worker,'next-step',lossy.id,'canceled'); await until(()=>worker.steerCalls.length>=3,'dropped steer re-sent'); let resent=worker.steerCalls[2]; ok(resent.id!==lossy.id,'retry uses a fresh native message id'); st=await until(async()=>{const x=await world.state();const m=x.inbox.find(v=>v.kind==='instruction'&&v.taskId===st7.taskId);return m&&m.droppedCount>=1?x:null},'drop recorded'); let mi=inbox(st,m=>m.kind==='instruction'&&m.taskId===st7.taskId)[0]; ok(mi.attempts>=2,'delivery attempts incremented'); ok(st.audit.some(a=>a.action==='inbox-dropped'),'drop audited'); ok(inbox(st,m=>m.id===mi.id)[0].acknowledgedAt===null,'resend not acknowledged before claim'); world.claim(worker,'next-step',resent.id); await until(async()=>inbox(await world.state(),m=>m.id===mi.id&&m.acknowledgedAt).length,'resent message claimed and acknowledged'); ok(txt(resent).includes('必须保留的纠偏指示'),'retried content preserved'); await world.tool('orch_report',worker.id,{kind:'result',message:'丢消息重发后仍收到指示',artifacts:['artifact.txt'],verification:'重发成功'}); worker.completeTurn('可靠唤醒验证完毕'); await until(async()=>{const x=await world.state();return x.tasks[st7.taskId].status==='submitted'},'task7 sealed'); await world.tool('orch_manage',coord.id,{action:'accept',taskId:st7.taskId}); equal((await world.state()).tasks[st7.taskId].status,'completed','task7 accepted before next dispatch');

  // Quiet worker times out without being canceled; real activity resets, another quiet interval can alert again.
  let wd=await world.tool('orch_dispatch',coord.id,{projectId:proj.id,title:'无活动提醒测试',brief:'验证提醒不会终止任务',roleRef:'researcher'}); let wa=await until(async()=>{const x=await world.state();return inbox(x,m=>m.taskId===wd.taskId&&m.kind==='assigned'&&m.messageId)[0]},'watchdog task assigned'); let wAgent=await until(()=>world.agents.get(wd.sessionId),'watchdog worker live'); world.claim(wAgent,'next-turn',wa.messageId); await until(async()=>inbox(await world.state(),m=>m.id===wa.id&&m.acknowledgedAt).length,'watchdog assignment ack');
  st=await until(async()=>{const x=await world.state();return inbox(x,m=>m.taskId===wd.taskId&&m.kind==='timeout').length>=1?x:null},'inactivity notice sent'); equal(st.tasks[wd.taskId].status,'running','timeout only alerts and preserves running task'); ok(st.tasks[wd.taskId].timeoutNotifiedAt,'timeout time persisted'); ok(!(wAgent.cancels?.length),'watchdog does not cancel worker'); ok(st.audit.some(a=>a.action==='task-inactivity-timeout'),'timeout audited'); let notified=st.tasks[wd.taskId].timeoutNotifiedAt;
  wAgent.session.events.push({seq:wAgent.session.events.length,type:'tool/call',data:{name:'mock_tool'}}); wAgent.session.seq=wAgent.session.events.length; await until(async()=>{const t=(await world.state()).tasks[wd.taskId];return t.lastActivitySeq>=wAgent.session.seq-1&&!t.timeoutNotifiedAt},'real activity resets quiet timer'); st=await until(async()=>{const x=await world.state();return inbox(x,m=>m.taskId===wd.taskId&&m.kind==='timeout').length>=2?x:null},'second quiet window alerts'); equal(st.tasks[wd.taskId].status,'running','still running after second alert'); await world.tool('orch_manage',coord.id,{action:'cancel',taskId:wd.taskId});

  // Restart: unload revokes guards and disposes plugin-owned live worker; reapply restores state, worker and watcher.
  let rtTask=await world.tool('orch_dispatch',coord.id,{projectId:proj.id,title:'重启恢复测试',brief:'确认交付在宿主重启后继续',roleRef:'developer'}); let ra=await until(async()=>{const x=await world.state();return inbox(x,m=>m.taskId===rtTask.taskId&&m.kind==='assigned'&&m.messageId)[0]},'restart task assigned'); world.claim(worker,'next-turn',ra.messageId); await until(async()=>inbox(await world.state(),m=>m.id===ra.id&&m.acknowledgedAt).length,'restart task assignment ack');
  const dataDir=path.join(base,'data'); world.unload(); ok(worker.disposed,'unload disposed plugin-owned worker handle'); ok(world.registeredTools.size===0,'unload removed registered orchestration tools'); ok(world.routes.size===0,'unload removed HTTP routes');
  // v0.5: reload marks the in-flight task interrupted (never auto-resumes/requeues); a confirmed explicit retry resumes the original member.
  await world.loadAt(dataDir); await until(()=>world.registeredTools.has('orch_inspect'),'reloaded host tools');
  await until(async()=>{const x=await world.state();return x.tasks[rtTask.taskId]?.status==='interrupted'},'reloaded task marked interrupted');
  ok(!world.agents.get(worker.id),'interrupted worker was not auto-resumed');
  await until(()=>world.agents.get(coord.id),'coordinator restored for notice');
  await rejects(()=>world.tool('orch_manage',coord.id,{action:'retry',taskId:rtTask.taskId}),/confirm/);
  let rtRetry=await world.tool('orch_manage',coord.id,{action:'retry',taskId:rtTask.taskId,confirm:true}); equal(rtRetry.status,'queued','confirmed retry requeues interrupted task');
  const rtWorkerId=worker.id; await until(async()=>{const live=world.agents.get(rtWorkerId); if(live) worker=live; const x=await world.state(); return live&&x.tasks[rtTask.taskId]?.status==='running'&&live.restrictions.length>0},'interrupted task resumes after confirmed retry'); 
  ok(worker.guard('orch_dispatch'),'recovered worker guard installed'); equal(worker.guard('ops_bash'),undefined,'ordinary work allowed before submission'); await sleep(150); st=await world.state(); equal(st.tasks[rtTask.taskId].status,'running','recovered task still running'); await world.tool('orch_report',worker.id,{kind:'result',message:'重启之后仍能提交交付',artifacts:['artifact.txt'],verification:'恢复后自检'}); worker.completeTurn('恢复后提交完毕'); await until(async()=>{const x=await world.state();return x.tasks[rtTask.taskId].status==='submitted'},'recovered task seals after resume'); await world.tool('orch_manage',coord.id,{action:'accept',taskId:rtTask.taskId}); st=await world.state(); equal(st.tasks[rtTask.taskId].status,'completed','recovered delivery accepted'); ok(st.tasks[rtTask.taskId].review.verdict==='accepted','recovered review correct'); let statusView=await world.tool('orch_status',coord.id,{}); equal(statusView.tasks.find(t=>t.id===rtTask.taskId).review.verdict,'accepted','compact status exposes actual review verdict');

  // v0.4.1: existing native sessions are explicitly marked legacy, not silently treated as coordinators. User can promote them through the API behind the session context menu.
  let legacyMain=world.createWorkspace(path.join(base,'legacy-main'),'旧主工作区'); let legacyAgent=world.spawnNative('legacy-1',{events:[{type:'user/message'}],preset:'standard'}); legacyAgent.session.header.title='为什么主会话自己干活'; legacyMain.attachSession('legacy-1');
  await world.tool('orch_project',coord.id,{action:'update',projectId:proj.id,status:'done'});
  await world.action('setMain',{workspaceId:legacyMain.id}); st=await world.state();
  ok(st.runtime.legacySessions.some(x=>x.id==='legacy-1'&&x.title==='为什么主会话自己干活'),'legacy live session listed with title for warning UI'); ok(!st.sessions['legacy-1'],'legacy is not silently recorded as coordinator'); equal(legacyAgent.guards.length,0,'legacy remains unrestricted native conversation'); equal(legacyAgent.restrictions.length,0,'legacy has no coordinator allow-list'); equal((await world.tool('orch_status',legacyAgent.id,{})).legacyMainSession,true,'status explicitly tells model it is legacy'); ok((await world.tool('orch_status',legacyAgent.id,{})).guidance.includes('不是负责会话'),'status guidance warns model not to pretend to orchestrate');
  await rejects(()=>world.action('promoteLegacySession',{sessionId:'foreign-session'}),/只能纳管|待处理|主工作区/); await rejects(()=>world.action('promoteLegacySession',{sessionId:coord.id}),/已在编排台账|不能重复/);
  st=await world.action('promoteLegacySession',{sessionId:'legacy-1'}); let promoted=st.sessions['legacy-1']; equal(promoted.kind,'coordinator','user explicitly promotes legacy to coordinator'); equal(promoted.workspaceId,legacyMain.id,'promoted role bound to current main workspace'); equal(promoted.roleRef,'dispatcher','promoted to dispatcher roleRef'); equal(promoted.name,'〔总控〕为什么主会话自己干活','promoted display name uses dedicated role prefix and original topic'); ok(!st.runtime.legacySessions.some(x=>x.id==='legacy-1'),'promoted session removed from unmanaged warning list'); ok(!st.legacySessionIds.includes('legacy-1'),'legacy marker cleared'); equal(st.entities.sessions['legacy-1'].workspaceId,legacyMain.id,'entity profile attached to main workspace'); ok(promoted.agentPreset,'preset retained or preferred');
  ok(legacyAgent.guards.length>0&&legacyAgent.restrictions.some(r=>Array.isArray(r.allow)&&r.allow.includes('orch_dispatch')),'promotion immediately applies coordinator restriction'); ok((legacyAgent.guard('ops_bash')||'').includes('负责会话只可'), 'promoted coordinator cannot directly execute shell'); equal(legacyAgent.guard('orch_dispatch'),undefined,'promoted coordinator can dispatch'); equal(legacyAgent.guard('run_code'),undefined,'PTC carrier remains available alongside nested-call guard'); equal(legacyAgent.session.header.title,promoted.name,'native title updated with explicit role badge'); ok(legacyAgent.prompt().includes('orch_dispatch'),'coordinator role prompt installed instead of ordinary-only context'); ok(st.audit.some(a=>a.action==='legacy-promoted'&&a.detail?.includes?.('legacy-1')||a.text?.includes?.('legacy-1')),'promotion audit recorded');
  let again=await world.action('promoteLegacySession',{sessionId:'legacy-1'}); equal(again.sessions['legacy-1'].name,promoted.name,'idempotent repeat does not duplicate name or role'); equal(Object.values(again.sessions).filter(x=>x.kind==='coordinator').length,1,'exactly one active coordinator after conversion');
  world.unload(); equal(legacyAgent.guards.length,0,'unload removes promoted-session guard'); equal(legacyAgent.restrictions.length,0,'unload restores native capabilities'); ok(!world.routes.size,'unload removes routes including promotion endpoint'); ok(!legacyAgent.sections.has('dsh-orchestrator.role'),'unload removes coordinator role prompt');
  await world.loadAt(path.join(base,'data')); await until(()=>legacyAgent.guards.length>0&&legacyAgent.restrictions.length>0,'reloaded host reinstalls coordinator scope for promoted legacy'); equal((await world.state()).sessions['legacy-1'].kind,'coordinator','promotion persists across reload'); ok((legacyAgent.guard('ops_bash')||'').includes('负责会话只可'),'reinstalled guard still rejects native execution');
  console.log('v0.4 protocol OK — '+passed+' assertions');
} catch(e) { console.error(e); process.exitCode=1 } finally { try { world?.unload() } catch(e){console.error('cleanup',e)} try { fs.rmSync(base,{recursive:true,force:true}) } catch {} }
