// v1.3.1 界面数据接口自测：/api/dsh-orchestrator/state 与 /summary 的 sessionDetails 字段契约。
// 真实 HTTP 请求：把插件注册的 route handler 挂到本地 http 服务器再 fetch。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(read, label, ms = 6000) {
  const end = Date.now() + ms
  while (Date.now() < end) { try { const v = await read(); if (v) return v } catch { /* retry */ } await sleep(20) }
  throw new Error('等待超时：' + label)
}
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-orchestrator-v131-'))
let passed = 0
const ok = (v, m) => { assert.ok(v, m); passed++; return v }
const equal = (a, b, m) => { assert.equal(a, b, m); passed++ }

class World {
  constructor() {
    this.effects = []; this.listeners = new Map(); this.agents = new Map(); this.sessions = new Map(); this.workspaces = new Map(); this.routes = new Map(); this.registeredTools = new Map(); this.wsCount = 0
    this.llm = { listProviders: () => [{ id: 'mock', name: 'Mock' }], listModels: async () => [{ id: 'm1', name: 'M1' }, { id: 'm2', name: 'M2' }], isModelInCatalog: async (p, m) => p === 'mock' && ['m1', 'm2'].includes(m) }
    this.agentPresets = { list: () => [{ id: 'standard', name: 'Standard' }, { id: 'ptc', name: 'PTC' }], defaultId: 'ptc', select: async (agent, id) => { agent.session.header.agentPreset = id; return true } }
    const catalog = { options: [{ value: 'default', name: 'Standard' }, { value: 'full', name: 'Full access' }, { value: 'workspace', name: 'Workspace only' }], defaultOptions: [{ value: 'default', name: 'Standard' }], defaultPreset: 'default' }
    this.permissionPresets = { catalog: () => catalog, resolve: (n) => ({ name: n }), set: (s, n) => { if (!s) throw new Error('no live session'); s.permission = n }, current: (s) => (s && s.permission) || 'default' }
    const w = this
    this.services = {
      llm: this.llm, agentPresets: this.agentPresets, permissionPresets: this.permissionPresets,
      agents: { get: (id) => w.agents.get(id), list: () => [...w.agents.values()], create: (o) => w.createAgent(o), resume: (o) => w.resumeAgent(o) },
      tools: { register: (t) => { w.registeredTools.set(t.name, t); return () => { if (w.registeredTools.get(t.name) === t) w.registeredTools.delete(t.name) } } },
      webServer: { register: (r) => { w.routes.set(r.path, r.handler); return () => { if (w.routes.get(r.path) === r.handler) w.routes.delete(r.path) } } },
      workspaceRegistry: { create: async (d, t) => w.createWorkspace(d, t), get: (id) => w.workspaces.get(id), list: () => [...w.workspaces.values()] },
      sessionTitle: { rename: (s, t) => { s.header.title = t } },
      sessionData: { open: async (id) => ({ readEvents: async () => (w.sessions.get(id) || { events: [] }).events }) },
    }
    this.ctx = { get: (n) => this.services[n], effect: (fn) => { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d }, on: (e, fn) => { if (!this.listeners.has(e)) this.listeners.set(e, []); this.listeners.get(e).push(fn); return () => { const a = this.listeners.get(e) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1) } }, tools: this.services.tools, agents: this.services.agents, agentPresets: this.agentPresets, llm: this.llm, webServer: this.services.webServer, workspaceRegistry: this.services.workspaceRegistry, sessionTitle: this.services.sessionTitle }
  }
  emit(e, p) { for (const fn of [...(this.listeners.get(e) || [])]) fn(p) }
  ensureSession(id, opts = {}) { if (!this.sessions.has(id)) this.sessions.set(id, { id, seq: 0, events: [], header: { title: id, agentPreset: opts.preset || 'ptc' } }); return this.sessions.get(id) }
  activate(a) { this.agents.set(a.id, a); this.emit('agent/created', { agent: a }) }
  spawnNative(id) { this.ensureSession(id); const a = new MockAgent(id, this.ensureSession(id)); this.activate(a); return a }
  createWorkspace(dir, title) { const ws = { id: 'ws-' + (++this.wsCount), title: title || path.basename(dir), path: dir, sessionIds: [], setTitle(t) { this.title = t }, attachSession(id) { if (!this.sessionIds.includes(id)) this.sessionIds.push(id) } }; fs.mkdirSync(dir, { recursive: true }); this.workspaces.set(ws.id, ws); return ws }
  handle(a) { let done = false; return { agent: a, dispose: async () => { if (done) return; done = true; if (this.agents.get(a.id) === a) { this.agents.delete(a.id); a.disposed = true; this.emit('agent/disposed', { agent: a }) } } } }
  async createAgent(opts) { const s = this.ensureSession(opts.sessionId); const a = new MockAgent(opts.sessionId, this.ensureSession(opts.sessionId)); this.activate(a); return this.handle(a) }
  async resumeAgent(opts) { return this.createAgent({ sessionId: opts.resumeSessionId }) }
  tool(name, agentId, args = {}) { const t = this.registeredTools.get(name); assert.ok(t, 'missing tool ' + name); return t.execute(args, { agent: this.agents.get(agentId) || { id: agentId } }) }
  async action(action, payload = {}) { const r = await this.routePost({ action, ...payload }); assert.equal(r.status, 200, action + ': ' + JSON.stringify(r.body).slice(0, 400)); assert.ok(r.body.ok, action + ' ok'); return r.body.data }
  async routePost(body) { const route = this.routes.get('/api/dsh-orchestrator/action'); let status, out; const req = Object.assign(Object.assign([], {}), { method: 'POST', headers: { host: 'localhost', origin: 'http://localhost' }, [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)) } }); const res = { writeHead(s) { status = s }, end(b) { out = JSON.parse(Buffer.from(b).toString('utf8')) } }; await route(req, res); return { status, body: out } }
  load() { apply(this.ctx, { dataDir: path.join(base, 'data') }); return this }
  unload() { for (const d of this.effects.reverse()) { try { d() } catch { /* ignore */ } } this.effects = [] }
}
class MockAgent {
  constructor(id, session) { this.id = id; this.session = session || { id, header: { title: id } }; this.model = { current: () => ({ provider: 'mock', model: 'm1', reasoningEffort: 'low' }), select: () => {} }; this.status = 'idle'; this.disposed = false; this.restrictions = []; this.guards = []; this.sections = new Map(); this.ctx = { tools: { names: () => ({ restrictable: new Set(), known: new Set() }), restrict: (s) => { this.restrictions.push(s); return () => {} }, guard: (f) => { this.guards.push(f); return () => {} } }, systemPrompt: { section: (s) => { this.sections.set(s.name, s); return () => {} } } } }
  followup() {}
  cancel() {}
  whenIdle() { return Promise.resolve() }
  guard(n) { for (const g of this.guards) { const r = g({ name: n }); if (r && r.reason) return r.reason } return undefined }
}

const preference = { model: { provider: 'mock', model: 'm1', high: 'high', low: 'low', defaultEffort: 'high', avoid: ['bad'], fallback: 'only-if-unavailable' }, presets: { coordinator: 'standard', worker: 'ptc' } }
let world, server
try {
  world = new World()
  const main = world.createWorkspace(path.join(base, 'main'), '研发主工作区')
  // v1.3.1 补测职责归档状态：预置职责/成员夹具（duty_a5391b8e89 / 09d8ccf8…）
  const seedAt = new Date().toISOString()
  fs.mkdirSync(path.join(base, 'data'), { recursive: true })
  fs.writeFileSync(path.join(base, 'data', 'state.json'), JSON.stringify({
    duties: { duty_a5391b8e89: { id: 'duty_a5391b8e89', leadId: 'coord-v131', title: '界面数据接口（归档夹具）', description: '职责归档状态字段测试', version: 1, status: 'active', createdAt: seedAt, updatedAt: seedAt, history: [] } },
    workspaces: { [main.id]: { id: main.id, parentWorkspaceId: null, kind: 'native', name: '研发主工作区', roleLabel: '工作区', createdAt: seedAt, updatedAt: seedAt, memory: [], stateEntries: [] } },
    sessions: { '09d8ccf8-c4f1-42ae-9d52-9030b997349d': { id: '09d8ccf8-c4f1-42ae-9d52-9030b997349d', kind: 'worker', parentSessionId: 'coord-v131', ownerLeadId: 'coord-v131', workspaceId: main.id, dutyId: 'duty_a5391b8e89', dutyTitle: '界面数据接口（归档夹具）', dutyVersion: 1, roleRef: 'executor', name: '界面数据接口（归档夹具）', resident: true, seat: 1, createdAt: seedAt, updatedAt: seedAt, memory: [], stateEntries: [] } }
  }, null, 2))
  world.load()
  await until(() => world.registeredTools.has('orch_profile'), 'plugin load')
  await world.action('saveOnboarding', { preference })
  await world.action('setMain', { workspaceId: main.id })
  const coord = world.spawnNative('coord-v131'); main.attachSession('coord-v131')
  await until(() => coord.restrictions.length > 0, 'coordinator configured')
  // 非编排会话：不在主工作区，也不进入编排台账。
  const outside = world.createWorkspace(path.join(base, 'outside'), '普通工作区')
  const plain = world.spawnNative('plain-session-1'); outside.attachSession('plain-session-1')

  const p = (await world.tool('orch_project', 'coord-v131', { action: 'create', title: '数据接口测试项目', brief: 'b', acceptance: 'a' })).project
  const d = await world.tool('orch_dispatch', 'coord-v131', { projectId: p.id, title: '补齐字段', brief: 'b', roleRef: 'developer' })
  await until(() => world.agents.get(d.sessionId), 'worker spawned')
  const workerId = d.sessionId
  await sleep(50)

  // 真实 HTTP 服务器挂插件 route
  server = http.createServer(async (req, res) => { const route = world.routes.get(req.url.split('?')[0]); if (!route) { res.writeHead(404); res.end(); return } await route(req, res) })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const getJson = async (p) => JSON.parse(await (await fetch(`http://127.0.0.1:${port}/api/dsh-orchestrator/${p}`)).text())
  const stateHttp = async () => { const j = await getJson('state'); ok(j.ok, 'http state ok'); return j.data }
  const summaryHttp = async () => { const j = await getJson('summary'); ok(j.ok, 'http summary ok'); return j.data }

  let st = await stateHttp()
  ok(st.sessionDetails && typeof st.sessionDetails === 'object', 'state.sessionDetails exists')
  const cd = st.sessionDetails['coord-v131']
  ok(cd, 'coordinator detail present')
  equal(cd.kind, 'coordinator', 'coordinator kind')
  equal(cd.workspaceId, main.id, 'coordinator workspaceId')
  equal(cd.workspaceName, '研发主工作区', 'coordinator workspaceName')
  ok(cd.name && typeof cd.name === 'string', 'coordinator name')
  ok(cd.displayName, 'coordinator displayName')
  ok(cd.roleRef === 'dispatcher' || !!cd.roleLabel, 'coordinator role fields')
  ok('roleName' in cd && 'specialtyRef' in cd && 'specialtyLabel' in cd && 'specialtyVersion' in cd, 'role/specialty fields present')
  ok('dutyId' in cd && 'dutyTitle' in cd && 'dutyDescription' in cd && 'dutyVersion' in cd, 'duty fields present')
  equal(cd.dutyStatus, null, 'coordinator (no duty) dutyStatus=null')
  equal(cd.dutyArchived, false, 'coordinator (no duty) dutyArchived=false')
  const seedMemberId = '09d8ccf8-c4f1-42ae-9d52-9030b997349d'
  const sdSeed = st.sessionDetails[seedMemberId]
  ok(sdSeed, 'seeded duty member detail present')
  equal(sdSeed.dutyId, 'duty_a5391b8e89', 'seeded duty member dutyId')
  equal(sdSeed.dutyStatus, 'active', 'active duty member dutyStatus=active')
  equal(sdSeed.dutyArchived, false, 'active duty member dutyArchived=false')
  ok('parentSessionId' in cd && 'ownerLeadId' in cd, 'parent/owner fields present')
  ok(cd.state && cd.stateLabel, 'state + label')
  ok('resident' in cd && 'seat' in cd && 'locked' in cd && 'archived' in cd && 'frozen' in cd, 'flags present')
  ok(cd.projectId === null || cd.projectId === p.id, 'coordinator projectId')
  ok(cd.projectIds.includes(p.id) && cd.projectCount >= 1, 'coordinator projectIds/projectCount')
  ok(Array.isArray(cd.taskIds) && cd.taskCount >= 1 && cd.taskCounts && cd.taskCounts.total === cd.taskCount, 'coordinator task stats')
  ok(Array.isArray(cd.memory) && Array.isArray(cd.stateEntries) && Array.isArray(cd.sharedMemory), 'memory/state/shared arrays')
  ok(cd.createdAt && cd.updatedAt && 'lastSummary' in cd, 'timestamps + summary')

  const wd = st.sessionDetails[workerId]
  ok(wd, 'worker detail present')
  equal(wd.kind, 'worker', 'worker kind')
  ok(wd.workspaceId && wd.workspaceName, 'worker workspace name')
  ok(wd.parentSessionId === 'coord-v131' || wd.ownerLeadId === 'coord-v131', 'worker parent/owner')
  ok(wd.roleRef && wd.roleLabel !== undefined && 'roleName' in wd, 'worker role')
  ok('specialtyRef' in wd && 'specialtyLabel' in wd, 'worker specialty')
  ok('dutyId' in wd && 'dutyTitle' in wd && 'dutyDescription' in wd, 'worker duty')
  equal(wd.dutyStatus, null, 'worker without duty dutyStatus=null')
  equal(wd.dutyArchived, false, 'worker without duty dutyArchived=false')
  ok(wd.seat !== undefined && 'resident' in wd && 'locked' in wd && 'archived' in wd, 'worker flags')
  equal(wd.projectId, p.id, 'worker projectId')
  ok(wd.taskIds.includes(d.taskId) && wd.taskCounts.total >= 1, 'worker task stats')
  ok(wd.createdAt && wd.updatedAt && 'lastSummary' in wd, 'worker timestamps')
  ok(!st.sessionDetails['plain-session-1'], 'non-orchestrated session not extended')
  ok(!st.sessionDetails[outside.id], 'non-orchestrated workspace not in details')

  // 写共享记忆：主工作区 / 工作区 / 项目
  await world.action('editMemory', { scope: 'workspace', targetId: main.id, operation: 'set', key: 'main-norm', value: '主区规范' })
  await world.action('editMemory', { scope: 'project', targetId: p.id, operation: 'set', key: 'proj-note', value: '项目记忆' })
  await world.action('editMemory', { scope: 'session', targetId: workerId, operation: 'set', key: 'priv-k', value: '私有记忆值' })
  await world.action('editState', { scope: 'session', targetId: workerId, operation: 'set', key: 'phase', value: '进行中' })
  const workerWsId = wd.workspaceId
  if (workerWsId && workerWsId !== main.id) await world.action('editMemory', { scope: 'workspace', targetId: workerWsId, operation: 'set', key: 'ws-norm', value: '角色工作区记忆' })
  st = await stateHttp()
  const wd2 = st.sessionDetails[workerId]
  ok(wd2.memory.some((e) => e.key === 'priv-k' && e.value === '私有记忆值'), 'private memory reflected in state')
  ok(wd2.stateEntries.some((e) => e.key === 'phase' && e.value === '进行中'), 'private state reflected in state')
  ok(wd2.sharedMemory.some((e) => e.source === 'main' && e.key === 'main-norm'), 'main shared memory reflected')
  ok(wd2.sharedMemory.some((e) => e.source === 'project' && e.key === 'proj-note'), 'project shared memory reflected')
  if (wd2.workspaceId !== main.id) ok(wd2.sharedMemory.some((e) => e.source !== 'main' && e.source !== 'project' && e.sourceId === wd2.workspaceId), 'own workspace shared memory reflected')

  // 改会话名后接口随之变化
  await world.action('renameSession', { sessionId: workerId, name: '数据接口·改名验证' })
  st = await stateHttp()
  ok(st.sessionDetails[workerId].name.includes('数据接口·改名验证'), 'session rename reflected')

  // summary 接口同样带 sessionDetails
  const sum = await summaryHttp()
  ok(sum.sessionDetails && sum.sessionDetails[workerId] && sum.sessionDetails[workerId].name.includes('数据接口·改名验证'), 'summary.sessionDetails reflected')
  ok(sum.sessions[workerId] && Object.keys(sum.sessions[workerId]).length > 0, 'summary.sessions legacy intact')

  // 职责归档后：成员 sessionDetails 的 dutyStatus/dutyArchived 随之变化（state 与 summary 同步）
  await world.tool('orch_team', 'coord-v131', { action: 'archive', dutyId: 'duty_a5391b8e89' })
  st = await stateHttp()
  const sdArchived = st.sessionDetails[seedMemberId]
  equal(sdArchived.dutyStatus, 'archived', 'archived duty member dutyStatus=archived')
  equal(sdArchived.dutyArchived, true, 'archived duty member dutyArchived=true')
  const sumArchived = await summaryHttp()
  equal(sumArchived.sessionDetails[seedMemberId].dutyStatus, 'archived', 'summary.sessionDetails archived dutyStatus')
  equal(sumArchived.sessionDetails[seedMemberId].dutyArchived, true, 'summary.sessionDetails archived dutyArchived')
  equal(sumArchived.sessionDetails['coord-v131'].dutyStatus, null, 'summary coordinator dutyStatus null')

  console.log('v1.3.1 session-details OK — assertions:', passed)
} finally {
  try { server && server.close() } catch { /* ignore */ }
  try { world && world.unload() } catch { /* ignore */ }
}
