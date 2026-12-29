import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { apply } from '../index.js'
const ORCH_TOOLS = ['orch_dispatch','orch_memory','orch_state','orch_role','orch_manage','orch_status','orch_profile','orch_project','orch_inspect','orch_specialty','orch_ask_user']
const BILI_TOOLS = ['compress','decompress','search_context','acp_status','acp_cache','acp_read_original_image']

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
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-orchestrator-bili-'))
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
  unload() { for (const d of this.effects.reverse()) { try { d() } catch (e) { throw new Error('unload failed: ' + e.message) } } this.effects = [] }
}

class MockAgent {
  constructor(world, session, selected) {
    this.world = world; this.id = session.id; this.session = session; this.status = 'idle'; this.disposed = false; session.readEvents = (fromSeq = 0, toSeqExclusive = Infinity) => session.events.filter((e) => e.seq >= fromSeq && e.seq < toSeqExclusive); this.followups = []; this.waiters = []; this.restrictions = []; this.guards = []; this.sections = new Map()
    this.restrictable = new Set(ORCH_TOOLS); this.restrictCalls = []; this.ownTools = []
    if (selected && selected.provider && selected.model) session.model = { ...selected }
    this.model = { current: () => session.model ? { ...session.model } : undefined, select: (s) => { session.model = { ...s } } }
    this.ctx = {
      tools: {
        names: (scope) => ({ restrictable: new Set(this.restrictable), known: new Set([...this.restrictable, ...this.ownTools || []]) }),
        restrict: (spec) => {
          this.restrictCalls.push({ ...spec, allow: spec.allow ? [...spec.allow] : undefined })
          if (Array.isArray(spec.allow)) {
            const unknown = spec.allow.filter((n) => !this.restrictable.has(n))
            if (unknown.length) throw new Error('tools.restrict() names unknown inherited tool ' + unknown.map((n) => '"' + n + '"').join(', '))
          }
          if (spec.run_code || (spec.allow || []).includes('run_code') || (spec.deny || []).includes('run_code')) throw new Error('reserved run_code')
          const item = { ...spec, allow: spec.allow ? [...spec.allow] : undefined, deny: spec.deny ? [...spec.deny] : undefined }
          this.restrictions.push(item); return () => { const i = this.restrictions.indexOf(item); if (i >= 0) this.restrictions.splice(i, 1) }
        },
        guard: (fn) => { this.guards.push(fn); return () => { const i = this.guards.indexOf(fn); if (i >= 0) this.guards.splice(i, 1) } },
      },
      systemPrompt: { section: (spec) => { const item = { ...spec }; this.sections.set(spec.name, item); return () => { if (this.sections.get(spec.name) === item) this.sections.delete(spec.name) } } },
    }
  }
  cancel(cause) { this.cancels = this.cancels || []; this.cancels.push(cause) }
  followup(message) { if (this.disposed) throw new Error('agent disposed'); this.followups.push(message); this.status = 'running' }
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


const preference = { model: { provider: 'mock', model: 'm1', high: 'high', low: 'low', defaultEffort: 'high', avoid: ['bad'], fallback: 'only-if-unavailable' }, presets: { coordinator: 'standard', worker: 'ptc' } }
let world
try {
  world = new World()
  const main = world.createWorkspace(path.join(base, 'main'), '研发主工作区')
  world.load()
  await until(() => world.registeredTools.has('orch_profile'), 'plugin load')
  await world.action('saveOnboarding', { preference })
  await world.action('setMain', { workspaceId: main.id })
  const c1 = world.spawnNative('coord-bili'); main.attachSession('coord-bili')
  await until(() => c1.restrictions.length > 0, 'coordinator configured')

  // 1. Guard allows the bili context tools and still denies plain host tools.
  for (const n of BILI_TOOLS) equal(c1.guard(n), undefined, 'guard allows ' + n)
  ok(c1.guard('ops_bash'), 'guard still blocks ops_bash')
  ok(c1.guard('read'), 'guard still blocks read')
  equal(c1.guard('orch_dispatch'), undefined, 'guard allows orch_dispatch')

  // 2. At configure time bili tools were not registered yet: the allow list must not throw
  //    (the mock throws on unknown allow names, like real dsh-tools) and must contain orch tools only.
  const first = c1.restrictions.find((r) => Array.isArray(r.allow))
  ok(first, 'has allow restriction')
  ok(!first.allow.includes('compress'), 'early allow excludes not-yet-registered compress')
  equal(first.allow.length, ORCH_TOOLS.length, 'early allow = orch tools')

  // 3. Late registration (bili manifest arrives) + tools/change refresh: allow widens to include bili.
  for (const n of BILI_TOOLS) c1.restrictable.add(n)
  const callsBefore = c1.restrictCalls.length
  world.emit('tools/change', {})
  await until(() => c1.restrictions.length === 1 && c1.restrictions[0].allow.includes('compress'), 'allow refreshed with bili tools')
  const now = c1.restrictions[0].allow
  for (const n of BILI_TOOLS) ok(now.includes(n), 'allow includes ' + n)
  for (const n of ORCH_TOOLS) ok(now.includes(n), 'allow keeps ' + n)
  ok(!now.includes('run_code'), 'allow excludes run_code')
  equal(c1.restrictCalls.length, callsBefore + 1, 'one new restrict call')
  ok(c1.guard('compress') === undefined && c1.guard('decompress') === undefined, 'guard allows after refresh')

  // 4. Repeated tools/change with no surface change must not churn restrictions.
  world.emit('tools/change', {})
  await sleep(60)
  equal(c1.restrictCalls.length, callsBefore + 1, 'no redundant re-restrict')

  // 5. Worker sessions: deny restriction does not include bili names, guard permits compress.
  let p1 = (await world.tool('orch_project', 'coord-bili', { action: 'create', title: 'PTC测试', brief: 'b', acceptance: 'a' })).project
  let d = await world.tool('orch_dispatch', 'coord-bili', { projectId: p1.id, title: '压缩测试', brief: 'b', roleRef: 'developer' })
  await until(() => d && d.sessionId && world.agents.get(d.sessionId), 'worker spawned')
  const w = world.agents.get(d.sessionId)
  await until(() => w.guard('compress') === undefined && w.restrictions.length > 0, 'worker configured')
  equal(w.guard('compress'), undefined, 'worker guard allows compress')
  ok(!w.restrictions.some((r) => Array.isArray(r.deny) && r.deny.some((n) => BILI_TOOLS.includes(n))), 'worker deny does not block bili')

  console.log('bili context tools allow-list OK — assertions:', passed)
} finally {
  try { world && world.unload() } catch {}
}
