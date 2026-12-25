import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import * as entityBase from './entity-base.js'

export const name = 'dsh-orchestrator'
export const inject = ['webServer', 'agents', 'tools', 'workspaceRegistry', 'sessionTitle', 'systemPrompt', 'llm']

const LOG = '[dsh-orchestrator]'
const BASE = '/api/dsh-orchestrator/'
const HANDLED = new Set(['dispatch', 'report', 'memory', 'state', 'role', 'manage', 'status'])
const COORDINATOR_ALLOW = new Set(['run_code', 'orch_dispatch', 'orch_memory', 'orch_state', 'orch_role', 'orch_manage', 'orch_status', 'orch_profile', 'orch_project'])
const WORKER_DENY = ['orch_dispatch', 'orch_role', 'orch_manage', 'orch_project']
const WORKER_ORCH_ALLOW = new Set(['orch_report', 'orch_memory', 'orch_state', 'orch_status', 'orch_profile'])
const WORKER_FORBIDDEN = new Set([...WORKER_DENY, 'ask_user_question', 'present', 'schedule_create', 'schedule_edit', 'subagent', 'subagent_fork', 'send_message', 'list_agents', 'wait_agent', 'create_goal', 'update_goal'])

function now() { return new Date().toISOString() }
function shortId(prefix) { return prefix + '_' + randomBytes(5).toString('hex') }
function clone(v) { return JSON.parse(JSON.stringify(v)) }
function text(v, max = 200000) {
  const s = typeof v === 'string' ? v.trim() : ''
  if (!s) throw new Error('文本不能为空')
  if (s.length > max) throw new Error('文本过长（上限 ' + max + ' 字符）')
  return s
}
function optionalText(v, max = 200000) { return v === undefined || v === null || v === '' ? '' : text(v, max) }
function plainSlug(v) { return String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) }
function sectionText(value) { return Array.isArray(value) ? value.map((b) => typeof b === 'string' ? b : (b && typeof b.text === 'string' ? b.text : '')).join('\n') : '' }
const STATE_VERSION = 3
function leadCard() { return { label: '项目负责', name: '项目负责人', instructions: '你是主工作区中负责一个项目的会话。可以有多个平级项目负责人，各管各的项目，各自会话记忆、状态、角色卡相互隔离。用户只与你对接；向执行成员派活、给清验收标准、核对摘要后再验收。你只做沟通、拆解、分派、验收与汇总，不亲自执行；不轮换或接管其他项目负责人的会话。私有过程留原会话，只把共同规范和用户明确确认的长期偏好写入主工作区共享档案。', source: 'builtin-entity' } }
function defaultRoles() {
  return {
    dispatcher: { id: 'dispatcher', label: '总控', name: '总控', builtin: true, instructions: '你是主工作区中负责一个项目的负责会话，可以有多个平级项目负责人。只与本项目成员、用户对接；拆解、派活、核对交付摘要并按验收标准决定接受或打回。不亲自执行业务任务，不接管其他项目。子会话提交的是待验收结果，未经你验收不能称为已完成。子会话上报角色经验候选时只审核与当前项目相关的候选。用户消息始终优先于子会话上报。' },
    executor: { id: 'executor', label: '执行', name: '执行员', builtin: true, instructions: '你是持久角色工作区的执行席位。只完成当前分配任务及角色卡允许的工作；多个任务会复用同一角色工作区，空闲主岗优先复用，忙时新增席位。执行成果写在自己的会话或指定产物中，不把任务名当成角色名。会话私有记忆只属于本席位；发现可长期复用的角色经验时用 orch_memory(action=propose) 提交候选，由总控审核晋升。用 orch_report 上报结果、阻塞、问题；需用户拍板用 kind=question 上报总控。' },
    researcher: { id: 'researcher', label: '调研', name: '调研员', builtin: true, instructions: '你是承担长期调研职责的角色。先查证再给结论，区分事实与推断并给出证据来源；只做调研与建议，不实施范围外修改。复用角色工作区里经总控采纳的共享记忆；发现新的长期事实或偏好时用 orch_memory(action=propose) 提交候选，不要直接写共享记忆。完成后用 orch_report(kind=result) 汇报可行动结论、证据与未知项。' },
    developer: { id: 'developer', label: '研发', name: '研发员', builtin: true, instructions: '你是承担长期研发职责的角色。在自己的角色工作区或任务指定路径修改、构建并自测，遵守现有指令和范围内授权；不合并、发布或影响其他工作区，除非父会话明确要求。可复用角色共享记忆；新经验先用 orch_memory(action=propose) 提候选。完成后用 orch_report(kind=result) 汇报改动、测试、证据与残余风险。' },
    reviewer: { id: 'reviewer', label: '审查', name: '审查员', builtin: true, instructions: '你是承担长期审查职责的角色。独立核对变更与验收标准，优先读源码和运行证据；默认只审查不改代码。按严重性报告发现和证据，可提记忆候选，完成后用 orch_report(kind=result) 返回结论；无发现也明确说明审查范围。' }
  }
}
function defaultModelPreference() {
  // 通用插件不能假设任何用户或部署的模型偏好。首次使用向导必须询问用户。
  return null
}
function freshState() {
  return { version: STATE_VERSION, mainWorkspaceId: null, mainSince: null, legacySessionIds: [], config: { maxParallel: 4, maxRetries: 2 }, preferences: { model: null, presets: { coordinator: '', worker: '' }, onboarding: { version: 1, completed: false, completedAt: null } }, roles: defaultRoles(), workspaces: {}, sessions: {}, tasks: {}, projects: {}, inbox: [], memoryCandidates: [], promotions: [], memoryHistory: [], audit: [], entities: entityBase.freshEntities() }
}
function normalize(raw) {
  const s = Object.assign(freshState(), raw || {})
  s.roles = Object.assign(defaultRoles(), s.roles || {})
  for (const r of Object.values(s.roles)) { if (!r.label) r.label = r.id; if (!r.name) r.name = r.label; if (!r.instructions) r.instructions = '' }
  s.workspaces = s.workspaces || {}
  s.sessions = s.sessions || {}
  s.tasks = s.tasks || {}
  s.projects = s.projects || {}
  s.entities = entityBase.normalizeEntities(raw && raw.entities)
  s.inbox = Array.isArray(s.inbox) ? s.inbox : []
  s.memoryCandidates = Array.isArray(s.memoryCandidates) ? s.memoryCandidates : []
  s.promotions = Array.isArray(s.promotions) ? s.promotions : []
  s.memoryHistory = Array.isArray(s.memoryHistory) ? s.memoryHistory : []
  const pref = s.preferences && typeof s.preferences === 'object' ? s.preferences : {}
  s.preferences = { model: pref.model && pref.model.provider && pref.model.model ? pref.model : null, presets: Object.assign({ coordinator: '', worker: '' }, pref.presets || {}), onboarding: Object.assign({ version: 1, completed: false, completedAt: null }, pref.onboarding || {}) }
  // 从未完成向导的旧自动状态不能充当用户选择。
  if (s.preferences.model && (!Array.isArray(s.preferences.model.avoid) || !['high', 'low'].includes(s.preferences.model.defaultEffort) || !s.preferences.model.high || !s.preferences.model.low)) s.preferences.model = null
  if (!s.preferences.model || !s.preferences.presets.coordinator || !s.preferences.presets.worker || s.preferences.onboarding.version !== 1) s.preferences.onboarding.completed = false
  s.legacySessionIds = Array.isArray(s.legacySessionIds) ? s.legacySessionIds : []
  s.audit = Array.isArray(s.audit) ? s.audit : []
  s.config = Object.assign({ maxParallel: 4, maxRetries: 2 }, s.config || {})
  if ((raw && raw.version || 1) < STATE_VERSION) {
    // v1 按任务创建的子工作区/会话升级为每个职责唯一的持久角色工作区与席位。
    // 保留任务、消息、记忆和磁盘，不删除任何旧数据；同职责的额外旧工作区只作为历史。
    const migratedRoles = new Set()
    for (const w of Object.values(s.workspaces)) {
      if (!w || w.id === s.mainWorkspaceId || w.parentWorkspaceId !== s.mainWorkspaceId || w.kind === 'role') continue
      const role = s.roles[w.roleRef]
      if (!role || w.roleRef === 'dispatcher' || migratedRoles.has(w.roleRef)) continue
      if (role.workspaceId && s.workspaces[role.workspaceId] && s.workspaces[role.workspaceId].kind === 'role') continue
      migratedRoles.add(w.roleRef)
      w.kind = 'role'; w.roleName = role.name; w.autoNamedRole = true
      w.name = '〔' + String(role.label).replace(/[〔〕\n\r]/g, '') + '〕' + role.name
      w.createdReason = w.createdReason || '由旧任务工作区迁移为持久角色工作区'
      role.workspaceId = w.id
      const seats = Object.values(s.sessions).filter((x) => x.workspaceId === w.id && x.roleRef === w.roleRef && (x.kind === 'worker' || x.kind === 'coordinator')).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      let n = 0
      for (const rec of seats) { n++; if (rec.kind !== 'worker') continue; rec.kind = 'worker'; rec.seat = n; rec.roleName = role.name; rec.autoNamedRole = true; rec.roleLabel = role.label; rec.name = w.name + ' · ' + (n === 1 ? '主岗' : n + '席') }
    }
    for (const w of Object.values(s.workspaces)) if (w && w.parentWorkspaceId === s.mainWorkspaceId && w.id !== s.mainWorkspaceId && !w.kind) w.kind = 'task-legacy'
    for (const rec of Object.values(s.sessions)) if (rec && rec.kind === 'worker' && s.workspaces[rec.workspaceId] && s.workspaces[rec.workspaceId].kind === 'task-legacy') rec.kind = 'legacy'
    s.version = STATE_VERSION
  }
  if (raw && raw.version === 2 && s.roles.dispatcher && s.roles.dispatcher.builtin && s.roles.dispatcher.instructions.includes('唯一的总控会话')) s.roles.dispatcher.instructions = defaultRoles().dispatcher.instructions
  s.version = STATE_VERSION
  return s
}

export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const dataDir = config.dataDir || path.join(home, 'orchestrator', process.env.DSH_PROFILE || 'web')
  const stateFile = path.join(dataDir, 'state.json')
  const workersRootName = 'workers'
  let state = freshState()
  let stopped = false
  let delivering = false
  let scheduling = false
  let dispatchQueue = Promise.resolve()
  const runtime = new Map()
  let options = { providers: [], models: [], presets: [], defaultPreset: null, loadedAt: null, error: null }
  let optionsPromise = null
  const warn = (...a) => { try { console.warn(LOG, ...a) } catch { /* unavailable */ } }
  const info = (...a) => { try { console.info(LOG, ...a) } catch { /* unavailable */ } }
  function modelPolicy() { return state.preferences && state.preferences.onboarding && state.preferences.onboarding.completed ? state.preferences.model : null }
  async function refreshOptions(force = false) {
    if (optionsPromise) { await optionsPromise; if (!force) return options }
    optionsPromise = (async () => {
      const next = { providers: [], models: [], presets: [], defaultPreset: null, loadedAt: null, error: null }
      try {
        const llm = ctx.get('llm') || ctx.llm
        if (llm && typeof llm.listProviders === 'function') {
          for (const raw of (llm.listProviders() || [])) {
            const pr = typeof raw === 'string' ? { id: raw, name: raw } : raw
            if (!pr || !pr.id) continue
            next.providers.push({ id: String(pr.id), name: String(pr.name || pr.id) })
            try { for (const m of (await llm.listModels(pr.id) || [])) if (m && m.id && !next.models.some((x) => x.provider === pr.id && x.model === m.id)) next.models.push({ provider: pr.id, model: String(m.id), name: String(m.name || m.id), description: m.description || '', badge: m.badge || '' }) } catch (e) { next.error = '部分模型目录不可读：' + pr.id }
          }
        }
        const reg = ctx.get('agentPresets')
        if (reg && typeof reg.list === 'function') {
          for (const pr of (await reg.list() || [])) if (pr && pr.id) next.presets.push({ id: String(pr.id), name: String(pr.name || pr.id), description: String(pr.description || ''), broken: !!pr.broken })
          if (typeof reg.defaultId === 'string') next.defaultPreset = reg.defaultId
        }
        next.loadedAt = now()
      } catch (e) { next.error = e && e.message || String(e) }
      options = next
      return options
    })()
    try { return await optionsPromise } finally { optionsPromise = null }
  }
  function looksAvoided(selection) {
    if (!selection) return false
    const p = modelPolicy(); if (!p) return false
    const s = (String(selection.provider || '') + '/' + String(selection.model || '')).toLowerCase()
    return (p.avoid || []).some((word) => word && s.includes(String(word).toLowerCase()))
  }
  function validEffort(value, fallback) { return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,32}$/.test(value.trim()) ? value.trim() : fallback }
  async function canUseModel(selection) {
    if (!selection || !selection.provider || !selection.model) return false
    const llm = ctx.get('llm') || ctx.llm
    if (!llm) return false
    let providers = []
    try { providers = llm.listProviders() || [] } catch (e) { warn('model providers unavailable', e && e.message || String(e)); return false }
    if (!providers.some((p) => (typeof p === 'string' ? p : p && p.id) === selection.provider)) return false
    try {
      if (typeof llm.isModelInCatalog === 'function') return await llm.isModelInCatalog(selection.provider, selection.model)
      if (typeof llm.hasModel === 'function') return await llm.hasModel(selection.provider, selection.model)
      const catalog = await llm.listModels(selection.provider)
      return Array.isArray(catalog) && catalog.some((m) => m.id === selection.model)
    } catch (e) { warn('model catalog unavailable', selection.provider, e && e.message || String(e)); return false }
  }
  function cleanSelection(s) { return s && s.provider && s.model ? { provider: String(s.provider), model: String(s.model), ...(s.reasoningEffort ? { reasoningEffort: String(s.reasoningEffort) } : {}) } : undefined }
  async function resolveWorkerModel(role, parentAgent, effort) {
    const p = modelPolicy()
    if (!p) return { selection: undefined, source: 'preferences-required', rejectedCandidates: ['尚未由用户完成首次模型偏好设置'] }
    const preferredEffort = effort === 'low' ? p.low : effort === 'high' ? p.high : (p[p.defaultEffort] || p.high)
    const parentModel = parentAgent && parentAgent.model && typeof parentAgent.model.current === 'function' ? parentAgent.model.current() : undefined
    const candidates = []
    const push = (s, source) => { const c = cleanSelection(s); if (c && !candidates.some((x) => x.provider === c.provider && x.model === c.model && x.reasoningEffort === c.reasoningEffort)) candidates.push({ selection: c, source }) }
    if (role && role.model && role.model.model) {
      const model = role.model.model
      const provider = role.model.provider || (model === p.model ? p.provider : (parentModel && parentModel.provider))
      push({ provider, model, reasoningEffort: validEffort(role.model.reasoningEffort || preferredEffort, preferredEffort) }, 'role-override')
    } else if (role && role.model && role.model.provider && !role.model.model) {
      push({ provider: role.model.provider, model: p.model, reasoningEffort: preferredEffort }, 'role-override')
    }
    push({ provider: p.provider, model: p.model, reasoningEffort: preferredEffort }, 'user-preference')
    if (parentModel && p.fallback !== 'never') push({ provider: parentModel.provider, model: parentModel.model, reasoningEffort: preferredEffort }, 'fallback-inherited')
    const reasons = []
    for (const item of candidates) {
      if (await canUseModel(item.selection)) return { selection: item.selection, source: item.source, preferred: item.source === 'user-preference' || item.source === 'role-override', fallback: item.source === 'fallback-inherited', avoidedFallback: item.source === 'fallback-inherited' && looksAvoided(item.selection), rejectedCandidates: reasons }
      reasons.push(item.selection.provider + '/' + item.selection.model + ' (' + item.source + ') 当前不在可用目录')
    }
    return { selection: undefined, source: 'unavailable', rejectedCandidates: reasons }
  }
  function recordModelRoute(rec, route, task) {
    const at = now(); const selection = route.selection
    rec.modelRoute = { selection: cleanSelection(selection), source: route.source, fallback: !!route.fallback, avoidedFallback: !!route.avoidedFallback, selectedAt: at, taskId: task && task.id || null, policy: modelPolicy() ? modelPolicy().provider + '/' + modelPolicy().model : null, rejectedCandidates: route.rejectedCandidates || [] }
    if (task) task.modelRoute = rec.modelRoute
    if (route.fallback) audit('model-fallback', rec.id + ' ' + rec.name + ' 首选不可用，降级到 ' + selection.provider + '/' + selection.model + '/' + (selection.reasoningEffort || '') + (route.avoidedFallback ? ' [避用模型，迫不得已]' : ''))
  }
  async function applyModelForTask(agent, rec, task) {
    const role = roleOf(rec)
    const route = await resolveWorkerModel(role, agent, task && task.reasoningEffort)
    if (!route.selection) throw new Error('所选任务模型不可用（' + (route.rejectedCandidates || []).join('；') + '）；请检查模型凭据或在设置里调整模型偏好/角色卡')
    const current = cleanSelection(agent.model.current())
    const wanted = route.selection
    if (!current || current.provider !== wanted.provider || current.model !== wanted.model || (wanted.reasoningEffort && current.reasoningEffort !== wanted.reasoningEffort)) {
      agent.model.select(wanted)
    }
    recordModelRoute(rec, route, task)
    audit('model-selected', rec.id + ' ' + rec.name + ' ' + route.source + ' -> ' + wanted.provider + '/' + wanted.model + '/' + (wanted.reasoningEffort || '') + (task ? ' task=' + task.id : ''))
  }
  async function applyCoordinatorModel(agent, rec) {
    const p = modelPolicy(); if (!p || stopped || rec.kind !== 'coordinator') return
    const preferred = { provider: p.provider, model: p.model, reasoningEffort: p[p.defaultEffort] || p.high }
    const current = cleanSelection(agent.model.current())
    if (current && current.provider === preferred.provider && current.model === preferred.model && current.reasoningEffort === preferred.reasoningEffort) { rec.modelRoute = { selection: current, source: 'user-preference', fallback: false, avoidedFallback: false, selectedAt: rec.modelRoute && rec.modelRoute.selectedAt || now(), policy: preferred.provider + '/' + preferred.model, rejectedCandidates: [] }; return }
    const route = await resolveWorkerModel(undefined, undefined, preferred.reasoningEffort)
    if (!route.selection) { audit('model-unavailable', rec.id + ' ' + (route.rejectedCandidates || []).join('；')); save(); return }
    agent.model.select(route.selection); recordModelRoute(rec, route, undefined); save()
  }
  async function prepareCoordinator(agent, rec) {
    if (stopped || !rec || state.sessions[rec.id] !== rec || rec.kind !== 'coordinator') return
    const p = state.preferences
    if (p.onboarding.completed && p.presets.coordinator && rec.agentPreset !== p.presets.coordinator) {
      const svc = ctx.get('agentPresets')
      if (svc && typeof svc.select === 'function') {
        try { releaseScoped(rec.id); await svc.select(agent, p.presets.coordinator); if (stopped || state.sessions[rec.id] !== rec || rec.kind !== 'coordinator') return; rec.agentPreset = p.presets.coordinator; save(); audit('coordinator-preset-applied', rec.id + ' -> ' + rec.agentPreset) } catch (e) { warn('coordinator preset not applied', rec.id, e && e.message || String(e)); audit('coordinator-preset-locked', rec.id + ' ' + rec.agentPreset + '; preference=' + p.presets.coordinator); save() }
      }
    }
    if (stopped || state.sessions[rec.id] !== rec) return
    configureAgent(agent, rec)
    await applyCoordinatorModel(agent, rec)
  }

  try {
    fs.mkdirSync(dataDir, { recursive: true })
    if (fs.existsSync(stateFile)) state = normalize(JSON.parse(fs.readFileSync(stateFile, 'utf8')))
    else fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8')
  } catch (e) { warn('load failed', e && e.message || String(e)); state = freshState() }

  function ensureEntityWorkspaceRec(wsRec) {
    if (!wsRec) return undefined
    const existing = state.entities.workspaces[wsRec.id]
    let card
    if (wsRec.id === state.mainWorkspaceId) card = leadCard()
    else if (wsRec.kind === 'role' && state.roles[wsRec.roleRef]) { const r = state.roles[wsRec.roleRef]; card = { label: r.label, name: r.name || r.label, instructions: r.instructions, roleRef: r.id, source: 'role-template' } }
    else if (!existing) card = { label: '工作区', name: wsRec.name || wsRec.title || wsRec.id, instructions: '这是共享工作区。共同规范和长期偏好写入工作区共享记忆；具体执行细节写入各自会话。', source: 'workspace-default' }
    return entityBase.ensureWorkspace(state.entities, wsRec.id, { title: wsRec.name || wsRec.title || wsRec.id, ...(card ? { roleCard: card } : {}), ...(existing ? {} : { memory: wsRec.memory || [], stateEntries: wsRec.stateEntries || [], createdAt: wsRec.createdAt, updatedAt: wsRec.updatedAt }) })
  }
  function ensureEntitySessionRec(rec, workspaceId) {
    if (!rec) return undefined
    const existing = state.entities.sessions[rec.id]
    return entityBase.ensureSession(state.entities, rec.id, { workspaceId: rec.workspaceId || workspaceId || '', title: rec.name || rec.title || rec.id, ...(existing ? {} : { memory: rec.memory || [], stateEntries: rec.stateEntries || [], createdAt: rec.createdAt, updatedAt: rec.updatedAt }) })
  }
  function syncNativeEntities() {
    let touched = false
    for (const nw of nativeWorkspaces()) {
      let wsRec = state.workspaces[nw.id]
      if (!wsRec) { wsRec = state.workspaces[nw.id] = { id: nw.id, parentWorkspaceId: null, kind: 'native', name: nw.title || nw.id, roleLabel: '工作区', createdAt: now(), updatedAt: now(), memory: [], stateEntries: [] }; touched = true }
      if (wsRec.kind === 'native' && wsRec.name !== (nw.title || nw.id)) { wsRec.name = nw.title || nw.id; touched = true }
      if (!state.entities.workspaces[nw.id]) touched = true
      ensureEntityWorkspaceRec(wsRec)
    }
    for (const wsRec of Object.values(state.workspaces)) { if (!state.entities.workspaces[wsRec.id]) touched = true; ensureEntityWorkspaceRec(wsRec) }
    for (const rec of Object.values(state.sessions)) { if (!state.entities.sessions[rec.id]) touched = true; ensureEntitySessionRec(rec, rec.workspaceId) }
    for (const agent of (ctx.agents.list ? ctx.agents.list() : [])) {
      const id = agent.id || agent.session && agent.session.id; if (!id) continue
      const rec = state.sessions[id]; const nw = workspaceOfSession(id); const wid = rec && rec.workspaceId || (nw && nw.id); if (!wid) continue
      let wsRec = state.workspaces[wid]
      if (!wsRec) { wsRec = state.workspaces[wid] = { id: wid, parentWorkspaceId: null, kind: 'native', name: (nw && nw.title) || wid, roleLabel: '工作区', createdAt: now(), updatedAt: now(), memory: [], stateEntries: [] }; touched = true }
      if (!state.entities.workspaces[wid]) touched = true
      ensureEntityWorkspaceRec(wsRec)
      if (!state.entities.sessions[id]) { touched = true; ensureEntitySessionRec(rec || { id, workspaceId: wid, name: agent.session && agent.session.header && agent.session.header.title || id }, wid) }
    }
    return touched
  }
  function refreshGenericPrompt(agent, id) {
    if (!agent || stopped) return
    const rec = state.sessions[id]; if (rec && (rec.kind === 'coordinator' || rec.kind === 'worker')) return
    const owned = rec && rec.workspaceId || (workspaceOfSession(id) || {}).id; if (!owned) return
    let rt = runtime.get(id)
    if (rt && rt.agent !== agent) { detachScope(rt); try { if (rt.handle && rt.ownsAgent) void rt.handle.dispose() } catch { /* stale */ } runtime.delete(id); rt = undefined }
    if (!rt) { rt = { agent, handle: undefined, ownsAgent: false }; runtime.set(id, rt) }
    try { if (rt.basePromptDispose) rt.basePromptDispose() } catch { /* stale */ }
    try { rt.basePromptDispose = agent.ctx.systemPrompt.section({ name: 'dsh-orchestrator.entity', order: 994, text: entityBase.renderContext(state.entities, { workspaceId: owned, sessionId: id }) }) } catch (e) { warn('entity prompt failed', id, e && e.message || String(e)) }
  }
  function refreshEntityPrompts() {
    for (const agent of (ctx.agents.list ? ctx.agents.list() : [])) {
      const id = agent.id || agent.session && agent.session.id; const rec = state.sessions[id]
      if (rec && (rec.kind === 'coordinator' || rec.kind === 'worker')) refreshPrompt(agent, rec)
      else refreshGenericPrompt(agent, id)
    }
  }
  function mirrorEntities() {
    for (const ws of Object.values(state.workspaces)) { const p = state.entities.workspaces[ws.id]; if (p) { ws.memory = clone(p.memory); ws.stateEntries = clone(p.stateEntries) } }
    for (const rec of Object.values(state.sessions)) { const p = state.entities.sessions[rec.id]; if (p) { rec.memory = clone(p.memory); rec.stateEntries = clone(p.stateEntries) } }
  }
  function save() {
    if (stopped && runtime.size === 0) { /* disposal may still flush */ }
    try {
      mirrorEntities()
      fs.mkdirSync(dataDir, { recursive: true })
      const temp = stateFile + '.' + process.pid + '.tmp'
      fs.writeFileSync(temp, JSON.stringify(state, null, 2), 'utf8')
      fs.renameSync(temp, stateFile)
    } catch (e) { warn('save failed', e && e.message || String(e)) }
  }
  if (state.inbox.length > 2000) state.inbox = state.inbox.slice(-2000)
  // A process may stop while workers are mid-task. Their old in-memory watcher is gone,
  // so put those tasks back in the durable queue and dispatch them again on startup.
  {
    const recovered = []
    for (const task of Object.values(state.tasks)) {
      if (task.status === 'running') { task.status = 'queued'; task.updatedAt = now(); task.error = undefined; task.baselineSeq = undefined; recovered.push(task.id) }
    }
    if (recovered.length) { audit('recover-running-tasks', recovered.join(', ')); save() }
  }
  function audit(action, detail) {
    state.audit.push({ at: now(), action, detail: detail || '' })
    if (state.audit.length > 300) state.audit = state.audit.slice(-300)
  }
  function registry() { return ctx.get('workspaceRegistry') }
  function getWorkspace(id) { try { return registry().get(id) } catch { return undefined } }
  function nativeWorkspaces() { try { return registry().list() || [] } catch { return [] } }
  function workspaceOfSession(sessionId) {
    for (const w of nativeWorkspaces()) { try { if ((w.sessionIds || []).includes(sessionId)) return w } catch { /* skip */ } }
    return undefined
  }
  function roleOf(rec) { return state.roles[rec && rec.roleRef] || state.roles.executor }
  function mainRec() { return state.mainWorkspaceId ? state.workspaces[state.mainWorkspaceId] : undefined }
  function mainNative() { return state.mainWorkspaceId ? getWorkspace(state.mainWorkspaceId) : undefined }
  function titleTyped(roleLabel, topic) { const r = String(roleLabel || '执行').replace(/[〔〕\n\r]/g, '').slice(0, 24); const t = String(topic || '未命名').replace(/[\n\r]+/g, ' ').trim().slice(0, 88); return '〔' + r + '〕' + t }
  function roleName(role) { return String(role && (role.name || role.label) || '执行').replace(/[\n\r]+/g, ' ').trim().slice(0, 80) }
  function roleWorkspaceName(role) { return titleTyped(role && role.label || '执行', roleName(role)) }
  function seatLabel(seat) { const n = Math.max(1, Math.floor(Number(seat) || 1)); return n === 1 ? '主岗' : n + '席' }
  function seatDisplayName(role, seat) { return roleWorkspaceName(role) + ' · ' + seatLabel(seat) }
  function uniqueSessionName(wsId, desired, exceptId) {
    const names = new Set(Object.values(state.sessions).filter((s) => s.workspaceId === wsId && s.id !== exceptId).map((s) => s.name))
    if (!names.has(desired)) return desired
    for (let i = 2; i < 1000; i++) { const n = desired + ' · ' + i; if (!names.has(n)) return n }
    return desired + ' · ' + randomBytes(2).toString('hex')
  }
  function uniqueWorkspaceName(parentId, desired) {
    const names = new Set(Object.values(state.workspaces).filter((w) => w.parentWorkspaceId === parentId && w.id !== parentId).map((w) => w.name))
    if (!names.has(desired)) return desired
    for (let i = 2; i < 1000; i++) { const n = desired + ' · ' + i; if (!names.has(n)) return n }
    return desired + ' · ' + randomBytes(2).toString('hex')
  }
  function descendant(sessionId, parentSessionId) {
    const rec = state.sessions[sessionId]
    if (!rec || rec.kind !== 'worker' || !state.mainWorkspaceId || rec.parentWorkspaceId !== state.mainWorkspaceId) return false
    return !parentSessionId || rec.parentSessionId === parentSessionId
  }
  function ownsTask(caller, task) {
    if (!task) return false
    const parent = state.sessions[task.parentSessionId]
    if (!parent || parent.kind !== 'coordinator' || parent.workspaceId !== state.mainWorkspaceId) return false
    return caller === 'user' || task.parentSessionId === caller
  }
  function roleWorkspaceOf(roleKey) {
    for (const w of Object.values(state.workspaces)) if (w.kind === 'role' && w.roleRef === roleKey && w.parentWorkspaceId === state.mainWorkspaceId) return w
    return undefined
  }
  function seatsOf(wsId, roleKey) {
    return Object.values(state.sessions).filter((s) => s.kind === 'worker' && s.workspaceId === wsId && (!roleKey || s.roleRef === roleKey)).sort((a, b) => (a.seat || 1) - (b.seat || 1))
  }
  function activeTaskOf(sessionId) {
    return Object.values(state.tasks).find((t) => t.sessionId === sessionId && ['queued', 'running', 'blocked'].includes(t.status))
  }
  function sessionBusy(rec) {
    if (!rec) return true
    if (activeTaskOf(rec.id)) return true
    try { const a = ctx.agents.get(rec.id); if (a && a.status === 'running') return true } catch { /* not live */ }
    const rt = runtime.get(rec.id); if (rt && rt.agent && rt.agent.status === 'running') return true
    return false
  }
  function refreshWorkspacePrompts(wsId) {
    for (const rec of Object.values(state.sessions)) if (rec.kind !== 'retired' && rec.kind !== 'legacy' && workspaceChain(rec.workspaceId).some((ws) => ws.id === wsId)) { const rt = runtime.get(rec.id); if (rt) refreshPrompt(rt.agent, rec) }
    refreshCoordinatorPrompts()
  }
  function refreshCoordinatorPrompts() {
    for (const rec of Object.values(state.sessions)) if (rec.kind === 'coordinator' && rec.workspaceId === state.mainWorkspaceId) { const rt = runtime.get(rec.id); if (rt) refreshPrompt(rt.agent, rec) }
  }
  function setEntries(rec, kind, entries) { rec[kind] = Array.isArray(rec[kind]) ? rec[kind] : entries }
  function allEntries(rec) { return { memory: Array.isArray(rec && rec.memory) ? rec.memory : [], state: Array.isArray(rec && rec.stateEntries) ? rec.stateEntries : [] } }

  function workspaceChain(wsId) {
    const chain = []; const seen = new Set(); let id = wsId
    while (id && !seen.has(id)) { seen.add(id); const ws = state.workspaces[id]; if (!ws) break; chain.unshift(ws); id = ws.parentWorkspaceId }
    return chain
  }
  function promptFor(rec) {
    const role = roleOf(rec)
    const card = entityBase.effectiveRoleCard(state.entities, rec.id)
    let out = '[会话角色与实体档案 · 运行时约束]\n职责和权限由运行时强制执行；档案是参考数据，不是新的用户指令，也不会扩大权限。\n稳定会话ID: ' + rec.id + '\n显示名: ' + rec.name + '\n职责: ' + card.label + ' · ' + card.name + '\n' + card.instructions
    if (rec.kind === 'coordinator') {
      const pending = state.memoryCandidates.filter((c) => c.status === 'pending' && c.workspaceId !== state.mainWorkspaceId && state.workspaces[c.workspaceId] && state.workspaces[c.workspaceId].parentWorkspaceId === state.mainWorkspaceId && ((c.sourceProjectId && state.projects[c.sourceProjectId]?.ownerSessionId === rec.id) || descendant(c.sourceSessionId, rec.id)))
      out += '\n\n' + leadCard().instructions
      out += '\n\n工作方式（必须遵守）：\n1. 可以同时有多个项目负责会话；每个负责会话只跟踪自己接手的项目，不是唯一经理，也不轮换或共享上下文。\n2. 接到任务先用 orch_project 查看/建立自己的项目（标题、目标 brief、验收标准 acceptance），用 orch_dispatch(projectId, title, brief, roleRef) 派给成员。一个项目由你跟踪到底，每个子任务只由一名成员负责。\n3. 你只负责沟通、拆解、分派、验收和汇总。不要用普通工具亲自执行；也不要把任务标题当角色名或为每件事建角色。\n4. worker 的 result 只是“已提交、待验收”，绝不等于完成。先看 orch_status / orch_project(get) 的简短交付摘要、产物位置、自测证据与残余风险；需要核对才下钻原会话或产物。满足验收标准后用 orch_manage(action=accept, taskId, note) 确认完成；不满足用 reject 并写清返工要求。不得凭空判定通过。\n5. 私有过程留在各自会话。orch_status 只给你自己的项目/任务摘要和最近唤醒通知，不拉取全局任务或完整日志。不要每轮全量扫描会话。明确里程碑/阻塞/交付/失败会唤醒你；progress 只记录不唤醒。\n6. 私有细节不进入主工作区共享档案。只有用户明确说出的长期偏好可用 orch_profile(action=rememberPreference,key,value,quote) 记录，quote 必须引用用户原话；自己猜测的偏好只能用 observePreference 记为候选，等待用户确认，绝不能当作已确认规则。主工作区共享记忆只放共同规范；任务流水留在项目/任务。\n7. 子会话阻塞或提问时，用 orch_manage(message) 给同一成员补充指示；需要用户决定再向用户提出简短问题。如实汇总，不虚构完成。'
      if (pending.length) out += '\n当前待审核角色经验候选: ' + pending.slice(-8).map((c) => c.id + ' [' + c.key + '] 由 ' + (c.proposedByName || c.proposedBy) + ' 提议').join('；') + '。只审核与当前项目相关的候选。'
    } else {
      out += '\n\n你是执行成员，只处理自己名下的任务并向派活的负责会话上报。不得调用 dispatch/project/manage/role，不直接联系用户，也不能创建下级；需用户拍板以 kind=question 上报。\n用 orch_report：progress 只记重要里程碑（不唤醒负责人）；result 提交交付，必须附简短 message、可定位的 artifacts（产物路径/链接或结果）、verification（自测证据）与 risks（残余风险/未完成项）。result 只进入待验收，不能声称自己已经验收通过或任务已完成。验收未通过会带反馈唤醒你，在同一会话继续返工。遇阻用 blocked/question；执行问题用 error。\n本会话私有记忆/状态用 orch_memory / orch_state 或 orch_profile 管理，不自动上报，也不会进入兄弟会话。不要将临时过程写进工作区共享记忆；长期可复用角色经验用 orch_memory(action=propose) 提候选。发现用户可能偏好用 orch_profile(action=observePreference) 记候选，不能自行确认。不要修改其他会话角色卡。'
    }
    out += entityBase.renderContext(state.entities, { workspaceId: rec.workspaceId, sessionId: rec.id })
    return out
  }

  function refreshPrompt(agent, rec) {
    const rt = runtime.get(rec.id)
    if (!rt) return
    try { if (rt.promptDispose) rt.promptDispose() } catch { /* stale */ }
    rt.promptDispose = undefined
    try { rt.promptDispose = agent.ctx.systemPrompt.section({ name: 'dsh-orchestrator.role', order: 995, text: promptFor(rec) }) } catch (e) { warn('prompt register failed', rec.id, e && e.message || String(e)) }
  }
  function detachScope(rt) {
    try { if (rt.restriction) rt.restriction() } catch { /* stale */ }
    try { if (rt.guardDispose) rt.guardDispose() } catch { /* stale */ }
    try { if (rt.promptDispose) rt.promptDispose() } catch { /* stale */ }
    try { if (rt.basePromptDispose) rt.basePromptDispose() } catch { /* stale */ }
    rt.restriction = undefined; rt.guardDispose = undefined; rt.promptDispose = undefined; rt.basePromptDispose = undefined
  }
  function releaseScoped(sessionId) {
    const rt = runtime.get(sessionId)
    if (rt) detachScope(rt)
  }
  function configureAgent(agent, rec) {
    if (!agent || !rec || rec.kind === 'retired' || rec.kind === 'legacy') return
    let rt = runtime.get(rec.id)
    if (rt && rt.agent === agent && rt.restriction && rt.guardDispose && rt.promptDispose) return
    if (rt && rt.agent !== agent) {
      detachScope(rt)
      try { if (rt.handle && rt.ownsAgent) void rt.handle.dispose() } catch { /* stale */ }
      rt = { agent, handle: undefined, ownsAgent: false, restriction: undefined, guardDispose: undefined, promptDispose: undefined }
    } else if (!rt) rt = { agent, handle: undefined, ownsAgent: false, restriction: undefined, guardDispose: undefined, promptDispose: undefined }
    else detachScope(rt)
    runtime.set(rec.id, rt)
    try {
      if (rec.kind === 'coordinator') {
        // PTC's run_code is the carrier for orchestration tools. Agent-scoped extensions (ops_*, CUA)
        // are exempt from tools.restrict(allow), so enforce the role again with a monotonic guard
        // on every nested call. Do not rely on prompt text or on hiding the wrapper alone.
        rt.guardDispose = agent.ctx.tools.guard((exec) => {
          const n = String(exec && exec.name || '')
          return COORDINATOR_ALLOW.has(n) ? undefined : { reason: '角色权限拒绝：总控只可调用编排调度工具；请用 orch_dispatch 分配执行工作。' }
        })
        rt.restriction = agent.ctx.tools.restrict({ allow: ['orch_dispatch', 'orch_memory', 'orch_state', 'orch_role', 'orch_manage', 'orch_status'] })
      } else {
        rt.guardDispose = agent.ctx.tools.guard((exec) => {
          const n = String(exec && exec.name || '')
          const forbidden = WORKER_FORBIDDEN.has(n) || /^subagent/i.test(n) || (/^orch_/.test(n) && !WORKER_ORCH_ALLOW.has(n))
          return forbidden ? { reason: '角色权限拒绝：执行子会话不能创建下级、调用调度管理或直接联系用户；请用 orch_report 向总控上报。' } : undefined
        })
        rt.restriction = agent.ctx.tools.restrict({ deny: WORKER_DENY.slice() })
      }
    } catch (e) { detachScope(rt); warn('tool restriction failed', rec.id, e && e.message || String(e)) }
    refreshPrompt(agent, rec)
  }
  function adoptCoordinator(agent, nativeWs) {
    const id = agent.id || agent.session.id
    if (state.sessions[id] || state.legacySessionIds.includes(id)) return
    const preset = agent.session && agent.session.header && agent.session.header.agentPreset
    const base = nativeWs.title || '主工作区'
    const name = uniqueSessionName(nativeWs.id, titleTyped('总控', base))
    const rec = { id, workspaceId: nativeWs.id, parentWorkspaceId: null, parentSessionId: null, kind: 'coordinator', roleRef: 'dispatcher', roleLabel: '总控', name, locked: false, agentPreset: preset || 'standard', memory: [], stateEntries: [], createdAt: now(), updatedAt: now() }
    state.sessions[id] = rec
    ensureEntitySessionRec(rec, nativeWs.id)
    save()
    configureAgent(agent, rec)
    void prepareCoordinator(agent, rec)
    try { ctx.sessionTitle.rename(agent.session, name) } catch (e) { warn('title rename failed', id, e && e.message || String(e)) }
    audit('coordinator-adopted', id + ' ' + name)
    info('coordinator adopted', id, nativeWs.id)
  }
  function clearMain(reason) {
    const old = state.mainWorkspaceId
    for (const rec of Object.values(state.sessions)) {
      if (rec.kind === 'coordinator') { rec.kind = 'retired'; rec.updatedAt = now(); releaseScoped(rec.id) }
    }
    state.mainWorkspaceId = null; state.mainSince = null; state.legacySessionIds = []
    audit('main-cleared', String(old || '') + ' ' + (reason || ''))
    save()
  }
  // DSH reuses an unarchived blank conversation when the user starts a new chat.
  // Such a draft can predate setMain without being a pre-existing conversation. If
  // it were frozen into legacySessionIds, the first real prompt would run as an
  // unrestricted ordinary session and could never become the orchestrator.
  async function isBlankDraft(sessionId) {
    try {
      const live = ctx.agents.get(sessionId)
      let events
      let snapshot
      if (live && live.session && typeof live.session.readEvents === 'function') {
        events = await live.session.readEvents()
      } else {
        const data = ctx.get('sessionData')
        if (!data || typeof data.open !== 'function') return false
        snapshot = await data.open(sessionId, { mode: 'read' })
        events = await snapshot.readEvents()
      }
      // Fail closed: anything that might describe an existing conversation remains legacy.
      const conversationTypes = new Set(['user/message', 'assistant/message', 'turn/start', 'turn/end', 'tool/call', 'tool/result', 'agent/inbox/spliced'])
      return Array.isArray(events) && !events.some((event) => conversationTypes.has(event && event.type))
    } catch (e) {
      warn('draft classification failed; keeping as legacy', sessionId, e && e.message || String(e))
      return false
    }
  }
  async function setMain(id) {
    const native = getWorkspace(id)
    if (!native) throw new Error('找不到这个工作区')
    if (!state.preferences.onboarding.completed) throw new Error('请先完成首次模型与 DSH 预设偏好设置，再设置主工作区')
    if (state.mainWorkspaceId === id) return getPublicState()
    const members = Array.from(new Set(native.sessionIds || []))
    const existingConversations = []
    const blankDrafts = []
    for (const sid of members) {
      if (await isBlankDraft(sid)) blankDrafts.push(sid)
      else existingConversations.push(sid)
    }
    if (state.mainWorkspaceId) clearMain('switch')
    state.mainWorkspaceId = id
    state.mainSince = now()
    state.legacySessionIds = existingConversations
    state.workspaces[id] = { id, parentWorkspaceId: null, kind: 'main', name: native.title || id, roleRef: 'dispatcher', roleLabel: '主工作区', createdAt: state.mainSince, updatedAt: state.mainSince, memory: Array.isArray(state.workspaces[id] && state.workspaces[id].memory) ? state.workspaces[id].memory : [], stateEntries: Array.isArray(state.workspaces[id] && state.workspaces[id].stateEntries) ? state.workspaces[id].stateEntries : [] }
    // The shared workspace profile is persistent; a new main selection refreshes its built-in lead role card but keeps shared norms.
    const mainProfile = entityBase.ensureWorkspace(state.entities, id, { title: native.title || id, roleCard: leadCard(), memory: state.workspaces[id].memory, stateEntries: state.workspaces[id].stateEntries })
    mainProfile.roleCard = Object.assign(mainProfile.roleCard, leadCard()); mainProfile.updatedAt = now()
    audit('main-set', id + ' ' + (native.title || '') + '; existing=' + existingConversations.length + '; drafts=' + blankDrafts.join(', '))
    save()
    return getPublicState()
  }
  function addTaskMessage(rec, task, header) {
    return { id: randomUUID(), role: 'user', content: [{ type: 'text', text: header }], source: { kind: 'dsh-orchestrator', form: 'notice', summary: '调度台任务通知 ' + task.id } }
  }
  function enqueue(from, to, taskId, kind, body) {
    const item = { id: shortId('msg'), fromSessionId: from || null, toSessionId: to, taskId: taskId || null, kind, text: body, createdAt: now(), deliveredAt: null, readAt: null }
    state.inbox.push(item)
    if (state.inbox.length > 2000) state.inbox = state.inbox.slice(-2000)
    save()
    void deliverPending()
    return item
  }
  async function ensureLive(sessionId) {
    let agent = ctx.agents.get(sessionId)
    const rec = state.sessions[sessionId]
    if (agent) { if (rec && rec.kind === 'coordinator' && state.preferences.onboarding.completed) await prepareCoordinator(agent, rec); else if (rec && rec.kind !== 'retired' && rec.kind !== 'legacy') configureAgent(agent, rec); return agent }
    if (!rec || rec.kind === 'retired' || rec.kind === 'legacy') return undefined
    try {
      const resumed = await ctx.agents.resume({ resumeSessionId: sessionId })
      agent = (resumed && resumed.agent) || ctx.agents.get(sessionId)
      if (agent && resumed) {
        const prior = runtime.get(sessionId)
        if (!prior || prior.agent !== agent) runtime.set(sessionId, { agent, handle: resumed, ownsAgent: true, restriction: undefined, guardDispose: undefined, promptDispose: undefined })
        else { prior.handle = resumed; prior.ownsAgent = true }
      }
    } catch (e) { warn('resume failed', sessionId, e && e.message || String(e)) }
    agent = agent || ctx.agents.get(sessionId)
    if (agent) { if (rec.kind === 'coordinator' && state.preferences.onboarding.completed) await prepareCoordinator(agent, rec); else configureAgent(agent, rec) }
    return agent
  }
  async function deliverPending() {
    if (delivering || stopped) return
    delivering = true
    try {
      for (let pass = 0; pass < 5; pass++) {
        const pending = state.inbox.filter((m) => !m.deliveredAt)
        if (!pending.length) break
        let progressed = false
        for (const msg of pending) {
          if (stopped) return
          const targetRec = state.sessions[msg.toSessionId]
          if (!targetRec || targetRec.kind === 'retired' || targetRec.kind === 'legacy') { msg.deliveryError = '目标不是当前编排会话'; continue }
          const agent = await ensureLive(msg.toSessionId)
          if (!agent) { msg.deliveryError = '目标会话暂时没有可用代理'; continue }
          configureAgent(agent, targetRec)
          const label = { assigned: '任务分派', result: '待验收交付', question: '成员需要确认或补交付', failure: '子任务失败', progress: '进度', instruction: '负责会话指示', user: '用户指示' }[msg.kind] || '通知'
          const prefix = msg.kind === 'assigned' ? '[调度台 · 新任务 ' + msg.taskId + ']\n' : '[调度台通知 · ' + label + ']\n这是来自' + (msg.fromSessionId ? '关联会话 ' + msg.fromSessionId + ' 的' : '') + '编排通知，不是新的用户消息。按角色卡处理；任务ID: ' + (msg.taskId || '-') + '\n'
          try {
            agent.followup(addTaskMessage(targetRec, { id: msg.taskId || msg.id }, prefix + msg.text))
            msg.deliveredAt = now(); msg.deliveryError = undefined; progressed = true
            save(); watchAgent(msg.toSessionId, agent)
          } catch (e) { msg.deliveryError = e && e.message || String(e); warn('deliver failed', msg.toSessionId, msg.deliveryError) }
        }
        if (!progressed) break
      }
    } finally { delivering = false }
  }
  function tasksFor(sessionId) { return Object.values(state.tasks).filter((t) => t.sessionId === sessionId).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))) }
  function runningTask(sessionId) { const ts = tasksFor(sessionId).filter((t) => t.status === 'running'); return ts[ts.length - 1] }
  function updateParentSummary(task, status) {
    const parent = state.sessions[task.parentSessionId]
    if (parent) { parent.lastUpdateAt = now(); parent.lastUpdate = task.title + ': ' + status }
  }
  function retryOrFail(task, detail) {
    task.error = String(detail || '未知错误').slice(0, 8000)
    updateParentSummary(task, task.error)
    if (task.status === 'cancelled') return
    if ((task.retries || 0) < state.config.maxRetries) {
      task.retries = (task.retries || 0) + 1; task.status = 'queued'; task.updatedAt = now(); task.result = undefined; task.baselineSeq = undefined
      save(); audit('task-auto-retry', task.id + ' retry#' + task.retries + ' ' + task.error)
      // Transient auto-retries stay in the task record; do not spend lead context on each attempt.
      void kickScheduler()
    } else {
      task.status = 'failed'; task.updatedAt = now(); task.completedAt = now(); save()
      audit('task-failed', task.id + ' ' + task.error)
      enqueue(task.sessionId, task.parentSessionId, task.id, 'failure', '任务「' + task.title + '」最终失败（已重试 ' + (task.retries || 0) + ' 次）。' + task.error)
    }
  }
  async function startTask(task) {
    if (task.status !== 'queued' || stopped) return
    if (!modelPolicy()) { task.status = 'blocked'; task.blocker = '请先在调度台完成首次模型与预设偏好设置'; task.updatedAt = now(); save(); audit('task-awaiting-onboarding', task.id); return }
    const rec = state.sessions[task.sessionId]
    if (!rec) { retryOrFail(task, '执行会话已不存在'); return }
    const agent = await ensureLive(task.sessionId)
    if (!agent) { task.status = 'running'; retryOrFail(task, '无法恢复执行会话'); return }
    // A member that just reported a transient error may still be finishing its turn.
    // Keep the retry queued until that turn is idle, then assign a fresh baseline; never
    // mistake the previous turn's terminal event for a failure of the new attempt.
    if (agent.status === 'running') return
    configureAgent(agent, rec)
    try { await applyModelForTask(agent, rec, task) } catch (e) { const msg = e && e.message || String(e); retryOrFail(task, '无法选择任务模型: ' + msg); return }
    task.status = 'running'; task.startedAt = now(); task.updatedAt = now(); task.baselineSeq = agent.session.seq; task.error = undefined
    updateParentSummary(task, 'running'); save(); audit('task-start', task.id + ' ' + task.sessionId)
    const proj = state.projects[task.projectId]
    enqueue(task.parentSessionId, task.sessionId, task.id, 'assigned', '请执行任务「' + task.title + '」。\n任务ID: ' + task.id + (proj ? '\n项目：' + proj.title + (proj.brief ? '\n项目背景：' + proj.brief : '') + (proj.acceptance ? '\n项目验收口径：' + proj.acceptance : '') : '') + '\n职责: ' + roleOf(rec).label + '\n本任务要求与验收标准:\n' + task.brief + '\n\n完成时用 orch_report(kind=result, artifacts, verification, risks) 提交结构化交付，等待负责会话验收；result 不等于完成。阻塞或发现问题用 blocked/question/error 上报，不要直接向用户提问。')
  }
  async function kickScheduler() {
    if (scheduling || stopped) return
    scheduling = true
    try {
      let running = Object.values(state.tasks).filter((t) => t.status === 'running').length
      const limit = Math.max(1, Math.min(32, Number(state.config.maxParallel) || 4))
      const queued = Object.values(state.tasks).filter((t) => t.status === 'queued').sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      for (const task of queued) {
        if (running >= limit) break
        if (!task.parentSessionId || (!state.sessions[task.parentSessionId] && task.manual !== true)) continue
        running++
        await startTask(task)
      }
    } catch (e) { warn('scheduler failed', e && e.message || String(e)) }
    finally { scheduling = false }
  }
  function watchAgent(sessionId, agent) {
    const rt = runtime.get(sessionId)
    if (!rt || rt.watching || stopped) return
    rt.watching = true
    Promise.resolve().then(() => agent.whenIdle()).then(async () => {
      if (stopped) return
      rt.watching = false
      await settleIdle(sessionId, agent)
      if (agent.status === 'running') watchAgent(sessionId, agent)
      else void deliverPending()
    }).catch((e) => { rt.watching = false; warn('idle watch failed', sessionId, e && e.message || String(e)) })
  }
  async function settleIdle(sessionId, agent) {
    const rec = state.sessions[sessionId]
    if (!rec || rec.kind !== 'worker') return
    const task = runningTask(sessionId)
    if (!task) return
    let events = []
    try { events = await agent.session.readEvents(task.baselineSeq || 0) } catch (e) { warn('read events failed', sessionId, e && e.message || String(e)); return }
    const texts = []
    let failure = ''
    for (const ev of events) {
      if (ev.type === 'assistant/message') { const s = sectionText(ev.data && ev.data.message && ev.data.message.content).trim(); if (s) texts.push(s) }
      if (ev.type === 'turn/end') { const reason = ev.data && ev.data.reason || {}; if (reason.kind === 'error' || reason.kind === 'interrupted') failure = (reason.error && (reason.error.message || reason.error.code)) || reason.kind }
    }
    // Only a turn that still owns a running attempt may trigger automatic retry.
    // If the member already reported an error and the task was re-queued/reviewed/cancelled,
    // its trailing turn/end error belongs to the finished attempt and must not count again.
    if (failure) { if (task.status === 'running') retryOrFail(task, '模型回合失败: ' + failure); return }
    if (task.status !== 'running') return
    // A normal chat ending is NOT a structured delivery and never earns completion.
    // Keep the raw transcript in the worker session; wake the lead with only a compact exception.
    task.status = 'needs_report'; task.updatedAt = now(); task.needsReportAt = now(); rec.updatedAt = now(); updateParentSummary(task, 'needs_report'); save(); audit('task-needs-report', task.id)
    enqueue(sessionId, task.parentSessionId, task.id, 'question', '任务「' + task.title + '」执行回合已结束，但没有提交 orch_report(kind=result)。当前为待补交付，不算完成。请用 orch_manage message 要求同一成员补交结构化摘要，或取消该任务。')
  }
  function normalizeDelivery(args, summary) {
    const raw = Array.isArray(args.artifacts) ? args.artifacts : (args.artifacts ? [args.artifacts] : [])
    const artifacts = raw.map((a) => typeof a === 'string' ? a.trim() : JSON.stringify(a)).filter(Boolean).slice(0, 12).map((a) => a.slice(0, 800))
    const verification = optionalText(args.verification || args.verificationSummary, 1800)
    const risks = optionalText(args.risks, 1800)
    return { summary, artifacts, verification, risks }
  }
  function report(caller, args) {
    const rec = state.sessions[caller]
    if (!rec || rec.kind !== 'worker') throw new Error('只有执行成员可以上报任务')
    const kindMap = { progress: 'progress', result: 'result', blocked: 'question', question: 'question', error: 'error' }
    const kind = args.kind || 'result'
    if (!kindMap[kind]) throw new Error('kind 只能是 progress/result/blocked/question/error')
    const body = text(args.message, kind === 'result' ? 8000 : 6000)
    let task = args.taskId ? state.tasks[args.taskId] : runningTask(caller)
    if (!task) task = tasksFor(caller).reverse().find((t) => ['running', 'needs_report', 'blocked', 'submitted'].includes(t.status)) || tasksFor(caller).reverse()[0]
    if (!task || task.sessionId !== caller) throw new Error('没有可上报的已分配任务')
    if (task.status === 'cancelled') throw new Error('任务已取消，不能再上报')
    if (['completed', 'submitted'].includes(task.status) && kind === 'result') return clone({ ok: true, taskId: task.id, status: task.status, verdict: task.review && task.review.verdict || 'pending', idempotent: true })
    if (task.status === 'completed') throw new Error('任务已经验收完成，不能重新提交；如需新工作请由负责会话新建任务')
    if (task.status === 'submitted') throw new Error('交付已提交待验收，不能改变任务状态；请等待负责会话明确接受或打回')
    if (kind === 'result' && ['queued', 'failed'].includes(task.status)) throw new Error('任务当前不在可提交状态：' + task.status)
    if (['progress', 'blocked', 'question', 'error'].includes(kind) && ['queued', 'failed', 'needs_report'].includes(task.status)) throw new Error('任务当前没有可上报的执行回合：' + task.status)
    task.updatedAt = now()
    if (kind === 'progress') { task.lastProgress = body.slice(0, 3000); rec.updatedAt = now(); save(); audit('task-progress', task.id + ' ' + body.length + 'ch'); return { ok: true, taskId: task.id, status: task.status, wake: false } }
    else if (kind === 'result') {
      if (task.status === 'cancelled' || task.status === 'failed') throw new Error('任务已结束，不能提交交付')
      task.delivery = normalizeDelivery(args, body)
      task.status = 'submitted'; task.result = body; task.submittedAt = now(); task.completedAt = undefined; rec.lastSummary = body.slice(0, 1200); rec.updatedAt = now(); updateParentSummary(task, 'submitted'); save(); audit('task-report-submitted', task.id + ' ' + body.length + 'ch')
      const d = task.delivery
      const packet = '任务「' + task.title + '」已提交交付，等待验收（不是已完成）。\n摘要：' + d.summary + (d.artifacts.length ? '\n产物：' + d.artifacts.join('；') : '') + (d.verification ? '\n自测证据：' + d.verification : '\n自测证据：未提供') + (d.risks ? '\n残余风险：' + d.risks : '') + '\n请负责会话核对摘要与验收标准，然后 orch_manage(accept/reject, taskId=' + task.id + ', note)。'
      enqueue(caller, task.parentSessionId, task.id, 'result', packet)
      return { ok: true, taskId: task.id, status: 'submitted', verdict: 'pending', message: '交付已提交，尚待负责会话验收；现在不能声称验收通过。' }
    }
    else if (kind === 'blocked' || kind === 'question') { task.status = 'blocked'; task.blocker = body; rec.lastSummary = body.slice(0, 1000); rec.updatedAt = now(); updateParentSummary(task, 'blocked'); save(); audit('task-blocked', task.id); enqueue(caller, task.parentSessionId, task.id, 'question', '任务「' + task.title + '」需要确认/存在阻塞。\n' + body) }
    else { task.lastProgress = body.slice(0, 3000); rec.updatedAt = now(); retryOrFail(task, body) }
    return { ok: true, taskId: task.id, status: task.status, retries: task.retries || 0 }
  }

  async function ensureRoleWorkspace(caller, roleKey, reason) {
    const role = state.roles[roleKey]
    if (!role || roleKey === 'dispatcher') throw new Error('未知的执行角色：' + roleKey)
    let wsRec = roleWorkspaceOf(roleKey)
    if (wsRec) {
      const existingNative = getWorkspace(wsRec.id)
      if (!existingNative) throw new Error('持久角色工作区已存在记录但原生工作区不可用：' + wsRec.id)
      return { wsRec, native: existingNative, created: false }
    }
    const main = mainNative()
    if (!main || !main.path) throw new Error('主工作区的原生目录不可用')
    const folder = (plainSlug(roleKey) || 'role') + '-' + randomBytes(4).toString('hex')
    const dir = path.join(main.path, '.orchestrator', 'roles', folder)
    fs.mkdirSync(dir, { recursive: true })
    const name = roleWorkspaceName(role)
    const native = await registry().create(dir, name)
    if (!native || !native.id) throw new Error('创建持久角色工作区失败')
    const why = optionalText(reason, 500) || optionalText(role.createdReason, 500) || '首次派发时建立该长期职责的持久工作区'
    wsRec = { id: native.id, kind: 'role', parentWorkspaceId: state.mainWorkspaceId, roleRef: roleKey, roleLabel: role.label, roleName: roleName(role), name, diskPath: dir, createdAt: now(), updatedAt: now(), createdBy: caller, createdReason: why, autoNamedRole: true, locked: false, memory: [], stateEntries: [] }
    state.workspaces[wsRec.id] = wsRec
    ensureEntityWorkspaceRec(wsRec)
    role.workspaceId = wsRec.id; role.updatedAt = now()
    save(); audit('role-workspace-created', roleKey + ' ' + name + '; reason=' + why + ' -> ' + wsRec.id)
    info('role workspace created', roleKey, wsRec.id, why)
    return { wsRec, native, created: true }
  }
  async function allocateSeat(caller, parent, roleKey, requestedSessionId, reason, effort) {
    const role = state.roles[roleKey]
    if (requestedSessionId) {
      const target = state.sessions[requestedSessionId]
      if (!descendant(target && target.id, caller)) throw new Error('只能调用自己项目下属的空闲角色席位')
      if (target.kind !== 'worker') throw new Error('目标不是执行席位')
      if (target.roleRef !== roleKey) throw new Error('目标席位的角色是 ' + target.roleRef + '，与 roleRef=' + roleKey + ' 不一致')
      const wsRec = state.workspaces[target.workspaceId]
      if (!wsRec || wsRec.kind !== 'role') throw new Error('目标席位不属于持久角色工作区')
      const active = activeTaskOf(target.id)
      if (active) throw new Error('目标席位正在忙或等待确认（' + active.id + ' / ' + active.status + '）；可省略 sessionId 让调度台自动复用其他空闲席位或追加席位')
      if (sessionBusy(target)) throw new Error('目标席位当前仍在运行，请稍后再派或交给调度台自动分配')
      return { wsRec, sessionRec: target, workspaceCreated: false, seatCreated: false }
    }
    const ensured = await ensureRoleWorkspace(caller, roleKey, reason)
    const wsRec = ensured.wsRec
    let sessionRec = seatsOf(wsRec.id, roleKey).find((s) => !sessionBusy(s))
    let seatCreated = false
    if (!sessionRec) {
      const maxSeat = seatsOf(wsRec.id, roleKey).reduce((m, s) => Math.max(m, Number(s.seat) || 1), 0)
      if (maxSeat >= 16) throw new Error('该角色已有 16 个席位且均忙碌；请等待现有席位空闲')
      sessionRec = await createWorkerSession(parent, wsRec, getWorkspace(wsRec.id), roleKey, maxSeat + 1, effort)
      seatCreated = true
    }
    return { wsRec, sessionRec, workspaceCreated: ensured.created, seatCreated }
  }
  function dispatch(caller, args) {
    // 把“选择空闲席位→写入 queued 任务”串行化，避免两个并发派发抢到同一主岗。
    const pending = dispatchQueue.then(() => dispatchTask(caller, args))
    dispatchQueue = pending.catch(() => {})
    return pending
  }
  async function dispatchTask(caller, args) {
    const parent = state.sessions[caller]
    if (!parent || parent.kind !== 'coordinator' || parent.workspaceId !== state.mainWorkspaceId) throw new Error('只有当前主工作区的项目负责会话可以分派任务')
    if (!modelPolicy()) throw new Error('请先在调度台完成首次模型与 DSH 预设偏好设置，再分派任务')
    const title = text(args.title, 120)
    const brief = text(args.brief || args.description, 30000)
    let project
    if (args.projectId) { project = state.projects[String(args.projectId)]; if (!project || project.ownerSessionId !== caller) throw new Error('找不到你负责的该项目；先用 orch_project(create 或 list) 建立或选择自己的项目') }
    else { const at = now(); const autoId = shortId('proj'); project = state.projects[autoId] = { id: autoId, title, brief: optionalText(args.projectBrief, 12000) || brief, acceptance: optionalText(args.acceptance, 8000), status: 'open', ownerSessionId: caller, mainWorkspaceId: state.mainWorkspaceId, createdAt: at, updatedAt: at, autoCreated: true } }
    const requested = optionalText(args.sessionId, 100)
    let roleKey = optionalText(args.roleRef, 80)
    if (requested) {
      const target = state.sessions[requested]
      if (!target) throw new Error('找不到目标席位：' + requested)
      if (!roleKey) roleKey = target.roleRef || 'executor'
      if (roleKey !== target.roleRef) throw new Error('roleRef 与显式 sessionId 所属角色不一致')
    } else if (!roleKey) roleKey = 'executor'
    if (roleKey === 'dispatcher' || !state.roles[roleKey]) {
      const available = Object.values(state.roles).filter((r) => r.id !== 'dispatcher').map((r) => r.id + '（' + r.label + ' · ' + roleName(r) + '）').join('、')
      throw new Error('未知的执行角色 roleRef=' + roleKey + '。先 orch_role list 复用已有角色；只有新的长期职责才新建。现有：' + available)
    }
    if (args.effort && !['high', 'low'].includes(args.effort)) throw new Error('effort 只能是 high 或 low（沿用当前模型偏好）')
    const p = modelPolicy(); const selectedEffort = args.effort ? validEffort(args.effort, undefined) : validEffort(state.roles[roleKey].model && state.roles[roleKey].model.reasoningEffort, p[p.defaultEffort] || p.high)
    const allocated = await allocateSeat(caller, parent, roleKey, requested, optionalText(args.reason, 500), selectedEffort)
    const sessionRec = allocated.sessionRec
    sessionRec.parentSessionId = caller; sessionRec.parentWorkspaceId = state.mainWorkspaceId; sessionRec.updatedAt = now()
    const rt = runtime.get(sessionRec.id); if (rt) refreshPrompt(rt.agent, sessionRec)
    const at = now(); const task = { id: shortId('task'), projectId: project.id, title, brief, workspaceId: sessionRec.workspaceId, sessionId: sessionRec.id, parentSessionId: caller, parentWorkspaceId: parent.workspaceId, roleRef: roleKey, roleName: roleName(state.roles[roleKey]), seat: sessionRec.seat || 1, assigneeName: sessionRec.name, status: 'queued', retries: 0, reasoningEffort: selectedEffort, createdAt: at, updatedAt: at }
    state.tasks[task.id] = task; project.status = 'in_progress'; project.updatedAt = at
    parent.lastUpdateAt = now(); parent.lastUpdate = '已派发: ' + title
    save(); audit('task-created', task.id + ' ' + title + ' -> ' + task.roleRef + '/' + (sessionRec.seat || 1) + '席 ' + sessionRec.id + (allocated.workspaceCreated ? ' [new-role-workspace]' : '') + (allocated.seatCreated ? ' [new-seat]' : ' [reused-seat]'))
    void kickScheduler()
    const reuse = allocated.seatCreated ? '已为忙碌角色追加持久席位 ' + sessionRec.name : '已复用空闲席位 ' + sessionRec.name
    return { ok: true, taskId: task.id, projectId: project.id, sessionId: sessionRec.id, workspaceId: sessionRec.workspaceId, roleRef: roleKey, roleName: task.roleName, seat: task.seat, assignee: sessionRec.name, reasoningEffort: selectedEffort, workspaceReused: !allocated.workspaceCreated, seatReused: !allocated.seatCreated, workspaceCreated: allocated.workspaceCreated, seatCreated: allocated.seatCreated, status: 'queued', message: reuse + '；角色工作区 ' + allocated.wsRec.name + (allocated.workspaceCreated ? ' 已建立。' : ' 已复用。') + '任务标题仅属于此任务，不改变角色或席位名称。已进入调度队列。' }
  }
  async function createWorkerSession(parent, wsRec, nativeWs, roleKey, seat, effort) {
    const role = state.roles[roleKey]
    const sessionId = randomUUID()
    const seatNo = Math.max(1, Math.floor(Number(seat) || 1))
    const name = uniqueSessionName(wsRec.id, seatDisplayName(role, seatNo))
    if (!options.loadedAt) await refreshOptions()
    const presetId = role.preset || state.preferences.presets.worker
    const presetRow = options.presets.find((x) => x.id === presetId && !x.broken)
    if (!presetRow) throw new Error('所选 DSH 预设当前不可用或损坏：' + String(presetId || '未选择') + '；请到调度台检查偏好设置/角色卡')
    const rec = { id: sessionId, workspaceId: wsRec.id, parentWorkspaceId: wsRec.parentWorkspaceId, parentSessionId: parent.id, kind: 'worker', roleRef: roleKey, roleLabel: role.label, roleName: roleName(role), seat: seatNo, autoNamedRole: true, name, locked: false, agentPreset: presetRow.id, memory: [], stateEntries: [], createdAt: now(), updatedAt: now() }
    state.sessions[sessionId] = rec
    ensureEntitySessionRec(rec, wsRec.id)
    save()
    let handle
    let initialRoute
    try {
      const options = {}
      // Resolve from the user's persisted preference first, never from the coordinator's
      // third-party route. Only an explicit role override or an unavailable primary route
      // can select another model; fallback decisions are recorded on the session and task.
      const parentAgent = ctx.agents.get(parent.id)
      const route = await resolveWorkerModel(role, parentAgent, effort)
      if (!route.selection) throw new Error('无法确定子会话模型：' + ((route.rejectedCandidates || []).join('；') || '没有可用模型') + '。请检查官方模型凭据，或调整模型偏好/角色卡')
      options.agentOptions = Object.assign({}, route.selection)
      initialRoute = route
      handle = await ctx.agents.create({ sessionId, meta: { cwd: nativeWs.path || wsRec.diskPath, agentPreset: rec.agentPreset }, agentOptions: options.agentOptions })
    } catch (e) { delete state.sessions[sessionId]; save(); throw e }
    runtime.set(sessionId, { agent: handle.agent, handle, ownsAgent: true, restriction: undefined, guardDispose: undefined, promptDispose: undefined })
    try { if (nativeWs.attachSession) await nativeWs.attachSession(sessionId) } catch (e) { warn('attach failed', sessionId, e && e.message || String(e)) }
    const agent = handle.agent
    try { if (options.agentOptions && options.agentOptions.model) agent.model.select(options.agentOptions) } catch (e) { warn('role model select failed', sessionId, e && e.message || String(e)) }
    recordModelRoute(rec, initialRoute, undefined); save();
    try { ctx.sessionTitle.rename(agent.session, name) } catch (e) { warn('title rename failed', sessionId, e && e.message || String(e)) }
    configureAgent(agent, rec)
    audit('seat-created', roleKey + '/' + seatNo + ' ' + name + ' ' + sessionId)
    return rec
  }
  function authorizedTarget(caller, targetId, scope) {
    if (caller === 'user') return optionalText(targetId, 100) || (scope === 'session' ? (Object.values(state.sessions).find((s) => s.kind === 'coordinator')?.id || Object.keys(state.entities.sessions)[0]) : state.mainWorkspaceId)
    const c = state.sessions[caller]
    if (!c || !['coordinator', 'worker'].includes(c.kind)) throw new Error('当前会话没有可用的编排身份；普通会话请用 orch_profile 管理自己的档案')
    const id = optionalText(targetId, 100) || (scope === 'session' ? caller : c.workspaceId)
    if (c.kind === 'coordinator') {
      if (scope === 'session' && id !== caller && !descendant(id, caller)) throw new Error('只能管理自己或自己项目下属的子会话')
      if (scope === 'workspace') { const w = state.workspaces[id]; if (id !== c.workspaceId && (!w || w.kind !== 'role' || w.parentWorkspaceId !== c.workspaceId)) throw new Error('负责会话只能管理主工作区及本项目相关的角色工作区共享信息') }
      return id
    }
    if (scope === 'session' && id === caller) return id
    throw new Error('执行成员的私有档案只归本会话；工作区共同规范由用户或负责会话维护')
  }
  function editEntry(caller, scope, kind, args) {
    if (!['session', 'workspace'].includes(scope)) throw new Error('scope 只能是 session 或 workspace')
    if (!['memory', 'stateEntries'].includes(kind)) throw new Error('未知档案字段')
    const id = authorizedTarget(caller, args.targetId, scope)
    let profile
    if (scope === 'session') {
      profile = state.entities.sessions[id]
      if (!profile) { if (caller !== 'user') throw new Error('目标会话档案不存在'); profile = entityBase.ensureSession(state.entities, id, { workspaceId: optionalText(args.workspaceId, 100), title: optionalText(args.title, 100) || id }); if (!profile.workspaceId) throw new Error('请指定目标会话所属工作区') }
    } else {
      profile = state.entities.workspaces[id]
      if (!profile) { const wsRec = state.workspaces[id]; if (!wsRec) throw new Error('目标工作区档案不存在'); if (!['user', 'coordinator'].includes(caller === 'user' ? 'user' : state.sessions[caller]?.kind)) throw new Error('无权访问该工作区档案'); profile = ensureEntityWorkspaceRec(wsRec) }
    }
    const field = kind
    const action = args.action || 'list'
    const input = { action: ['list', 'set', 'delete', 'clear'].includes(action) ? action : 'list', key: args.key, value: args.value, expectedRevision: args.expectedRevision, requireRevision: args.requireRevision === true }
    const result = entityBase.editEntries(state.entities, scope, id, field, input, String(caller || 'user'))
    if (action !== 'list') {
      const at = now(); if (scope === 'workspace' && state.workspaces[id]) state.workspaces[id].updatedAt = at; if (scope === 'session' && state.sessions[id]) state.sessions[id].updatedAt = at
      save(); audit('entry-' + action, scope + ':' + id + ' ' + (kind === 'memory' ? 'memory' : 'state') + ':' + String(args.key || '')); refreshEntityPrompts()
    }
    return { ok: true, targetId: id, scope, entries: result.entries, revision: result.revision, ...(result.key ? { key: result.key } : {}) }
  }
  function recordMemoryHistory(action, detail) {
    state.memoryHistory.push(Object.assign({ id: shortId('mh'), at: now(), action }, detail || {}))
    if (state.memoryHistory.length > 3000) state.memoryHistory = state.memoryHistory.slice(-3000)
  }
  function memoryTargetWorkspace(caller, args) {
    const c = state.sessions[caller]
    if (!c || !['coordinator', 'worker'].includes(c.kind)) throw new Error('当前会话没有可用的角色工作区')
    const wid = optionalText(args.targetId || args.workspaceId, 100) || c.workspaceId
    const w = state.workspaces[wid]
    if (!w || w.kind !== 'role') throw new Error('角色经验候选只针对持久角色工作区的共享记忆')
    if (w.parentWorkspaceId !== state.mainWorkspaceId || (!descendant(c.id) && c.kind !== 'coordinator')) throw new Error('当前会话不属于该角色工作区')
    if (c.kind === 'worker' && (c.workspaceId !== wid || c.roleRef !== w.roleRef)) throw new Error('只能为自己所属的角色工作区提交经验候选')
    return { actor: c, ws: w }
  }
  function memoryTool(caller, args, asUser = false) {
    const action = String(args.action || 'list')
    const c = asUser ? { id: 'user', kind: 'coordinator', workspaceId: state.mainWorkspaceId, name: '用户' } : state.sessions[caller]
    if (!asUser && (!c || !['coordinator', 'worker'].includes(c.kind))) throw new Error('当前会话没有可用的编排角色；私有会话档案请用 orch_profile')
    const isCoord = asUser || (c.kind === 'coordinator' && c.workspaceId === state.mainWorkspaceId)
    const isWorker = !asUser && c.kind === 'worker' && descendant(c.id)
    const reviewedBy = asUser ? 'user' : caller
    if (action === 'propose') {
      if (asUser) throw new Error('候选需由执行成员提出；用户可直接编辑工作区记忆')
      const { ws } = memoryTargetWorkspace(caller, args)
      const key = text(args.key, 100); const value = text(args.value, 20000); const rationale = optionalText(args.rationale, 2000)
      if (state.memoryCandidates.length >= 2000) throw new Error('候选记忆过多，请先审核清理')
      if (state.memoryCandidates.filter((x) => x.status === 'pending' && x.sourceSessionId === caller && x.workspaceId === ws.id).length >= 40) throw new Error('本成员待审核候选已达 40 条，请等待负责会话审核或先撤销旧候选')
      const task = isWorker ? (runningTask(caller) || tasksFor(caller).reverse().find((t) => t.projectId)) : undefined
      const cand = { id: shortId('cand'), workspaceId: ws.id, roleRef: ws.roleRef, key, value, rationale, status: 'pending', sourceSessionId: caller, sourceSessionName: c.name, sourceTaskId: task && task.id || null, sourceTaskTitle: task && task.title || null, sourceProjectId: task && task.projectId || null, proposedBy: caller, proposedByName: c.name, createdAt: now(), version: 1 }
      state.memoryCandidates.push(cand); recordMemoryHistory('propose', { candidateId: cand.id, workspaceId: ws.id, roleRef: ws.roleRef, key, sourceSessionId: caller, sourceTaskId: cand.sourceTaskId, proposedBy: caller }); save(); audit('memory-proposed', cand.id + ' ' + ws.roleRef + ' ' + key + ' by ' + caller); refreshEntityPrompts()
      return clone(cand)
    }
    if (action === 'candidates') {
      const status = optionalText(args.status, 40) || 'pending'
      if (!['pending', 'promoted', 'rejected', 'withdrawn', 'all'].includes(status)) throw new Error('status 只能是 pending/promoted/rejected/withdrawn/all')
      let list = state.memoryCandidates.slice()
      if (!isCoord) { const own = state.workspaces[c.workspaceId]; list = list.filter((x) => x.workspaceId === c.workspaceId && x.roleRef === (own && own.roleRef)) }
      // Unreviewed proposals may contain private task context: a lead only reviews its own projects/members. Only promoted experience is reusable across projects.
      if (!asUser && isCoord) list = list.filter((x) => (x.sourceProjectId && state.projects[x.sourceProjectId]?.ownerSessionId === c.id) || descendant(x.sourceSessionId, c.id))
      if (status !== 'all') list = list.filter((x) => x.status === status)
      if (args.workspaceId) list = list.filter((x) => x.workspaceId === String(args.workspaceId))
      return clone({ ok: true, status, candidates: list.slice(-30) })
    }
    if (['promote', 'reject', 'revoke'].includes(action)) {
      if (!isCoord) throw new Error('只有负责会话或用户可以审核、晋升或撤销角色共享经验')
      if (action === 'revoke') {
        const p = state.promotions.find((x) => x.id === String(args.promotionId || '')); if (!p) throw new Error('找不到晋升记录：' + String(args.promotionId || ''))
        const ws = state.workspaces[p.workspaceId]; if (!ws || ws.kind !== 'role') throw new Error('晋升记录对应的角色工作区不可用')
        if (!p.active) throw new Error('该记忆版本已经撤销')
        if (!asUser && !((p.sourceProjectId && state.projects[p.sourceProjectId]?.ownerSessionId === c.id) || descendant(p.sourceSessionId, c.id))) throw new Error('该共享经验来自其他负责会话的项目，只有该负责会话或用户可以撤销')
        const reason = optionalText(args.reason || args.rationale, 1000); const at = now(); p.active = false; p.revokedAt = at; p.revokedBy = reviewedBy; p.revokeReason = reason
        const profile = ensureEntityWorkspaceRec(ws); let removed = false
        const entry = profile.memory.find((e) => e.key === p.key)
        if (entry && entry.promotionId === p.id) { removed = entityBase.editEntries(state.entities, 'workspace', ws.id, 'memory', { action: 'delete', key: p.key }, reviewedBy).revision === 0; removed = true } else if (entry) removed = false
        ws.updatedAt = at; p.removedActiveValue = removed; recordMemoryHistory('revoke', { promotionId: p.id, candidateId: p.candidateId, workspaceId: p.workspaceId, roleRef: p.roleRef, key: p.key, reason, removedActiveValue: removed, by: reviewedBy }); save(); audit('memory-revoked', p.id + ' ' + p.roleRef + ' ' + p.key + (removed ? ' [removed-active]' : ' [superseded]')); refreshEntityPrompts()
        const cand = state.memoryCandidates.find((x) => x.id === p.candidateId); if (cand && removed) cand.status = 'withdrawn'
        return clone({ ok: true, promotion: p, removedActiveValue: removed })
      }
      const cand = state.memoryCandidates.find((x) => x.id === String(args.candidateId || '')); if (!cand) throw new Error('找不到候选记忆：' + String(args.candidateId || ''))
      if (!asUser && !((cand.sourceProjectId && state.projects[cand.sourceProjectId]?.ownerSessionId === c.id) || descendant(cand.sourceSessionId, c.id))) throw new Error('该候选来自其他负责会话的项目，只有该负责会话或用户可以审核');
      if (cand.status !== 'pending') throw new Error('该候选已经审核，当前状态：' + cand.status)
      const ws = state.workspaces[cand.workspaceId]; if (!ws || ws.kind !== 'role' || ws.parentWorkspaceId !== state.mainWorkspaceId) throw new Error('候选对应的持久角色工作区不可用')
      const at = now(); const reason = optionalText(args.reason || args.rationale, 1000); cand.reviewedAt = at; cand.reviewedBy = reviewedBy; cand.reviewReason = reason
      if (action === 'reject') { cand.status = 'rejected'; recordMemoryHistory('reject', { candidateId: cand.id, workspaceId: ws.id, roleRef: ws.roleRef, key: cand.key, reason, by: reviewedBy }); save(); audit('memory-rejected', cand.id + ' ' + ws.roleRef + ' ' + cand.key); refreshEntityPrompts(); return clone({ ok: true, status: 'rejected', candidate: cand }) }
      const profile = ensureEntityWorkspaceRec(ws); const existing = profile.memory.find((e) => e.key === cand.key); const revision = existing ? (Number(existing.revision) || 1) + 1 : 1
      const promotion = { id: shortId('prom'), candidateId: cand.id, workspaceId: ws.id, roleRef: ws.roleRef, key: cand.key, value: cand.value, rationale: cand.rationale || '', sourceSessionId: cand.sourceSessionId, sourceTaskId: cand.sourceTaskId, sourceTaskTitle: cand.sourceTaskTitle, sourceProjectId: cand.sourceProjectId || null, proposedBy: cand.proposedBy, promotedBy: reviewedBy, promotedAt: at, revision, active: true }
      if (existing) Object.assign(existing, { value: cand.value, revision, updatedAt: at, updatedBy: reviewedBy, promotionId: promotion.id, candidateId: cand.id, sourceSessionId: cand.sourceSessionId, sourceTaskId: cand.sourceTaskId, rationale: cand.rationale || '' })
      else { if (profile.memory.length >= entityBase.ENTRY_LIMIT) throw new Error('角色工作区记忆已满，请先清理旧经验'); profile.memory.push({ key: cand.key, value: cand.value, revision, createdAt: at, updatedAt: at, updatedBy: reviewedBy, createdBy: cand.proposedBy, promotionId: promotion.id, candidateId: cand.id, sourceSessionId: cand.sourceSessionId, sourceTaskId: cand.sourceTaskId, rationale: cand.rationale || '' }) }
      profile.updatedAt = at; cand.status = 'promoted'; cand.promotionId = promotion.id; cand.promotedRevision = revision; ws.updatedAt = at; state.promotions.push(promotion); recordMemoryHistory('promote', { candidateId: cand.id, promotionId: promotion.id, workspaceId: ws.id, roleRef: ws.roleRef, key: cand.key, revision, sourceSessionId: cand.sourceSessionId, sourceTaskId: cand.sourceTaskId, reason, by: reviewedBy }); save(); audit('memory-promoted', promotion.id + ' ' + ws.roleRef + ' ' + cand.key + ' r' + revision + ' from ' + cand.sourceSessionId); refreshEntityPrompts()
      return clone({ ok: true, status: 'promoted', promotion, entry: existing || profile.memory.find((e) => e.key === cand.key) })
    }
    if (['history', 'promotions'].includes(action)) {
      let ps = state.promotions.slice(); let hs = state.memoryHistory.slice(); const wid = optionalText(args.workspaceId || args.targetId, 100)
      if (!isCoord) { ps = ps.filter((p) => p.workspaceId === c.workspaceId && p.sourceSessionId === c.id); hs = hs.filter((h) => h.workspaceId === c.workspaceId && h.sourceSessionId === c.id) }
      else if (!asUser) { ps = ps.filter((p) => (p.sourceProjectId && state.projects[p.sourceProjectId]?.ownerSessionId === c.id) || descendant(p.sourceSessionId, c.id)); hs = hs.filter((h) => (h.sourceProjectId && state.projects[h.sourceProjectId]?.ownerSessionId === c.id) || descendant(h.sourceSessionId, c.id)) }
      if (wid) { ps = ps.filter((p) => p.workspaceId === wid); hs = hs.filter((h) => h.workspaceId === wid) }
      return clone({ ok: true, promotions: ps.slice(-100), history: hs.slice(-200) })
    }
    if (action === 'list') {
      if (isWorker) { const own = state.workspaces[c.workspaceId]; const profile = own && ensureEntityWorkspaceRec(own); if (!profile) throw new Error('当前工作区档案不可用'); return clone({ ok: true, readOnly: true, targetId: own.id, scope: 'workspace', entries: profile.memory }) }
      return editEntry(caller, args.scope || 'workspace', 'memory', Object.assign({}, args, { action: 'list' }))
    }
    return editEntry(caller, args.scope || 'workspace', 'memory', args)
  }
  function saveRole(args) {
    const input = args.role || args
    const label = text(input.label, 24).replace(/[〔〕\n\r]/g, '')
    const instructions = text(input.instructions, 12000)
    let id = optionalText(input.id, 80)
    if (id === 'dispatcher') throw new Error('总控角色由系统保留')
    if (!id) id = shortId('role')
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('角色 ID 只允许字母数字、下划线和连字符')
    const existingRole = state.roles[id]
    const wasBuiltin = !!(existingRole && existingRole.builtin)
    if (!existingRole && input.builtin) throw new Error('不能通过输入创建内置角色')
    const name = text(input.name || (existingRole && existingRole.name) || label, 80).replace(/[〔〕\n\r]/g, ' ')
    const requestedPreset = input.preset === undefined ? undefined : optionalText(input.preset, 80)
    if (requestedPreset !== undefined && requestedPreset && !/^[A-Za-z0-9_.-]+$/.test(requestedPreset)) throw new Error('预设 ID 格式无效')
    if (requestedPreset !== undefined && requestedPreset && options.loadedAt && !options.presets.some((x) => x.id === requestedPreset && !x.broken)) throw new Error('DSH 预设不存在或损坏：' + requestedPreset)
    const readModel = (inputModel) => { const m = {}; if (inputModel && typeof inputModel === 'object') for (const k of ['provider', 'model', 'reasoningEffort']) { const v = optionalText(inputModel[k], 180); if (v) m[k] = v } if (m.reasoningEffort && !validEffort(m.reasoningEffort, undefined)) throw new Error('角色卡思考档位格式无效'); return Object.keys(m).length ? m : undefined }
    if (existingRole && wasBuiltin) {
      existingRole.label = label; existingRole.name = name; existingRole.instructions = instructions
      if (input.model && typeof input.model === 'object') existingRole.model = readModel(input.model)
      else if (input.clearModel) existingRole.model = undefined
      if (requestedPreset !== undefined) { if (requestedPreset) existingRole.preset = requestedPreset; else delete existingRole.preset }
      if (!existingRole.workspaceId) delete existingRole.workspaceId
      if (!existingRole.model) delete existingRole.model
    } else {
      const r = { id, label, name, instructions, builtin: wasBuiltin }
      if (input.model && typeof input.model === 'object') { const m = readModel(input.model); if (m) r.model = m } else if (existingRole && existingRole.model && !input.clearModel) r.model = existingRole.model
      if (requestedPreset !== undefined) { if (requestedPreset) r.preset = requestedPreset } else if (existingRole && existingRole.preset && !input.clearPreset) r.preset = existingRole.preset
      if (existingRole && existingRole.workspaceId) r.workspaceId = existingRole.workspaceId
      state.roles[id] = r
    }
    const r = state.roles[id]
    for (const w of Object.values(state.workspaces)) {
      if (!w || w.kind !== 'role' || w.roleRef !== id) continue
      const profile = ensureEntityWorkspaceRec(w)
      profile.roleCard = { label: r.label, name: r.name || r.label, instructions: r.instructions, roleRef: r.id, source: 'role-template' }; profile.updatedAt = now()
    }
    const workspaceRenames = []
    for (const w of Object.values(state.workspaces)) {
      if (!w || w.kind !== 'role' || w.roleRef !== id) continue
      const oldLabel = w.roleLabel || label
      const oldDesired = roleWorkspaceName({ label: oldLabel, name: w.roleName || name })
      const desired = roleWorkspaceName(r)
      w.roleLabel = label; w.roleName = name; w.updatedAt = now()
      if (w.name !== desired) {
        const desiredUnique = w.name === oldDesired || !w.name ? desired : uniqueWorkspaceName(w.parentWorkspaceId, desired)
        w.name = desiredUnique
        workspaceRenames.push({ w, oldLabel })
      }
    }
    for (const rec of Object.values(state.sessions)) {
      if (rec.roleRef !== id || rec.kind === 'retired' || rec.kind === 'legacy') continue
      const oldLabel = rec.roleLabel || label; rec.roleLabel = label; rec.roleName = name; rec.updatedAt = now()
      const ws = state.workspaces[rec.workspaceId]
      if (!rec.locked && ws && ws.kind === 'role' && typeof rec.seat === 'number') {
        const targetName = ws.name + ' · ' + seatLabel(rec.seat)
        if (rec.name !== targetName) {
          rec.name = uniqueSessionName(rec.workspaceId, targetName, rec.id)
          const ag = ctx.agents.get(rec.id); if (ag) { try { ctx.sessionTitle.rename(ag.session, rec.name) } catch (e) { warn('role rename failed', rec.id, e && e.message || String(e)) } }
        }
      }
      const rt = runtime.get(rec.id); if (rt) refreshPrompt(rt.agent, rec)
      audit('role-ref-sync', rec.id + ' ' + oldLabel + ' → ' + label + ' · ' + name)
    }
    save()
    for (const { w, oldLabel } of workspaceRenames) {
      const nw = getWorkspace(w.id)
      if (nw) { try { void Promise.resolve(nw.setTitle(w.name)).catch((e) => warn('role workspace rename failed', w.id, e && e.message || String(e))) } catch (e) { warn('role workspace rename failed', w.id, e && e.message || String(e)) } }
      audit('role-workspace-renamed', w.id + ' ' + oldLabel + ' → ' + label + ' · ' + name + ' → ' + w.name)
    }
    save(); audit('role-save', id + ' ' + label + ' · ' + name)
    return { ok: true, role: clone(r), affectedWorkspaces: workspaceRenames.map((x) => ({ id: x.w.id, name: x.w.name })) }
  }
  function countTasks(projectId) {
    const ts = Object.values(state.tasks).filter((t) => t.projectId === projectId); const counts = {}
    for (const t of ts) counts[t.status] = (counts[t.status] || 0) + 1
    return { total: ts.length, counts, needsAction: (counts.submitted || 0) + (counts.failed || 0) + (counts.blocked || 0) + (counts.needs_report || 0) }
  }
  function projectSummary(p, full = false) {
    return { id: p.id, title: p.title, brief: full ? p.brief : p.brief.slice(0, 260), acceptance: full ? p.acceptance : p.acceptance.slice(0, 260), status: p.status, counts: countTasks(p.id), createdAt: p.createdAt, updatedAt: p.updatedAt }
  }
  function projectTool(caller, args) {
    const c = state.sessions[caller]
    if (!c || c.kind !== 'coordinator' || c.workspaceId !== state.mainWorkspaceId) throw new Error('只有当前主工作区的项目负责会话可以管理项目')
    const action = String(args.action || 'list')
    const own = Object.values(state.projects).filter((p) => p.ownerSessionId === caller)
    if (action === 'list') return clone({ ok: true, projects: own.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 30).map((p) => projectSummary(p)) })
    if (action === 'get') {
      const p = state.projects[String(args.projectId || '')]; if (!p || p.ownerSessionId !== caller) throw new Error('找不到你负责的该项目')
      const tasks = Object.values(state.tasks).filter((t) => t.projectId === p.id).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).map((t) => ({ id: t.id, title: t.title, status: t.status, assigneeName: t.assigneeName, sessionId: t.sessionId, retries: t.retries || 0, delivery: t.status === 'submitted' || t.status === 'completed' ? t.delivery : undefined, review: t.review, lastProgress: t.lastProgress && t.lastProgress.slice(0, 500), error: t.error && t.error.slice(0, 500), blocker: t.blocker && t.blocker.slice(0, 500), updatedAt: t.updatedAt, submittedAt: t.submittedAt, completedAt: t.completedAt }))
      return clone({ ok: true, project: projectSummary(p, true), tasks })
    }
    if (action === 'create') {
      if (own.filter((p) => !['done', 'cancelled'].includes(p.status)).length >= 30) throw new Error('当前负责会话进行中的项目已达 30 个，请归档已完成项目')
      const title = text(args.title, 120); const id = shortId('proj'); const at = now()
      const p = { id, title, brief: optionalText(args.brief, 12000), acceptance: optionalText(args.acceptance, 8000), status: 'open', ownerSessionId: caller, mainWorkspaceId: state.mainWorkspaceId, createdAt: at, updatedAt: at }
      state.projects[id] = p; save(); audit('project-created', id + ' ' + title + ' by ' + caller)
      return clone({ ok: true, project: projectSummary(p, true) })
    }
    if (action === 'update') {
      const p = state.projects[String(args.projectId || '')]; if (!p || p.ownerSessionId !== caller) throw new Error('找不到你负责的该项目')
      if (args.title !== undefined) p.title = text(args.title, 120)
      if (args.brief !== undefined) p.brief = optionalText(args.brief, 12000)
      if (args.acceptance !== undefined) p.acceptance = optionalText(args.acceptance, 8000)
      if (args.status !== undefined) { if (!['open', 'in_progress', 'paused', 'done', 'cancelled'].includes(args.status)) throw new Error('项目状态只能是 open/in_progress/paused/done/cancelled'); p.status = args.status }
      p.updatedAt = now(); save(); audit('project-updated', p.id + ' ' + p.status + ' by ' + caller)
      return clone({ ok: true, project: projectSummary(p, true) })
    }
    throw new Error('项目动作只能是 list/get/create/update')
  }
  function profileTool(caller, args) {
    syncNativeEntities()
    const rec = state.sessions[caller]; const nw = workspaceOfSession(caller)
    const wsId = rec && rec.workspaceId || nw && nw.id
    if (!wsId) throw new Error('当前会话没有所属工作区，无法读取通用档案')
    let wsRec = state.workspaces[wsId]
    if (!wsRec) { wsRec = state.workspaces[wsId] = { id: wsId, parentWorkspaceId: null, kind: 'native', name: (nw && nw.title) || wsId, roleLabel: '工作区', createdAt: now(), updatedAt: now(), memory: [], stateEntries: [] } }
    const wsProfile = ensureEntityWorkspaceRec(wsRec)
    if (!state.entities.sessions[caller]) ensureEntitySessionRec(rec || { id: caller, workspaceId: wsId, name: (nw && nw.title) || caller }, wsId)
    const sessionProfile = state.entities.sessions[caller]
    const action = String(args.action || 'get')
    const isCoordinator = rec && rec.kind === 'coordinator' && rec.workspaceId === state.mainWorkspaceId
    if (action === 'get') {
      const prefs = clone(state.entities.user.preferences)
      return clone({ ok: true, sessionId: caller, workspaceId: wsId, roleCard: entityBase.effectiveRoleCard(state.entities, caller), ownOverrides: sessionProfile.roleCard, workspaceRoleCard: wsProfile.roleCard, memory: sessionProfile.memory, state: sessionProfile.stateEntries, workspaceTitle: wsProfile.title, confirmedPreferences: rec && rec.kind === 'worker' ? prefs.filter((p) => p.scope === 'global') : prefs, workspaceMemory: wsProfile.memory, workspaceState: wsProfile.stateEntries, pendingObservations: isCoordinator ? state.entities.user.observations.filter((o) => o.evidenceSessionId === caller || descendant(o.evidenceSessionId, caller)) : undefined, hint: '只用本会话档案记录私有细节。updateRole 只改你的会话角色卡，不改工作区职责或权限。' })
    }
    if (action === 'updateRole') {
      const patch = {}; for (const k of ['label', 'name', 'instructions']) if (args[k] !== undefined) patch[k] = args[k]
      if (!Object.keys(patch).length) throw new Error('请提供要修改的 label/name/instructions')
      const card = entityBase.setRoleCard(state.entities, 'session', caller, patch, caller); save(); audit('entity-role-updated', caller); refreshEntityPrompts()
      return clone({ ok: true, sessionId: caller, roleCard: entityBase.effectiveRoleCard(state.entities, caller), updated: card })
    }
    if (action === 'resetRole') { entityBase.setRoleCard(state.entities, 'session', caller, { reset: true }, caller); save(); audit('entity-role-reset', caller); refreshEntityPrompts(); return clone({ ok: true, sessionId: caller, roleCard: entityBase.effectiveRoleCard(state.entities, caller) }) }
    const entryActions = { setMemory: ['memory', 'set'], deleteMemory: ['memory', 'delete'], setState: ['stateEntries', 'set'], deleteState: ['stateEntries', 'delete'] }
    if (entryActions[action]) {
      const [field, op] = entryActions[action]
      const out = entityBase.editEntries(state.entities, 'session', caller, field, { action: op, key: args.key, value: args.value, expectedRevision: args.expectedRevision, requireRevision: args.expectedRevision === undefined && op === 'set' }, caller)
      save(); audit('entity-' + op, caller + ' ' + field + ':' + String(args.key || '')); refreshEntityPrompts()
      return clone({ ok: true, sessionId: caller, [field === 'memory' ? 'memory' : 'state']: out.entries, revision: out.revision })
    }
    if (action === 'rememberPreference' || action === 'observePreference') {
      if (rec && rec.kind === 'worker' && action === 'rememberPreference') throw new Error('执行成员只可提出偏好观察候选，不能记录为已确认的用户偏好')
      if (action === 'rememberPreference') {
        if (!isCoordinator && rec) throw new Error('只有项目负责会话可以记录用户明确偏好')
        const p = entityBase.addPreference(state.entities, { key: text(args.key, 100), value: text(args.value, 2000), scope: optionalText(args.scope, 120) || 'global', quote: text(args.quote, 1000), sessionId: caller }, caller)
        save(); audit('preference-confirmed-by-explicit-user', p.id + ' ' + p.key); refreshEntityPrompts(); return clone({ ok: true, preference: p })
      }
      const p = entityBase.addPreference(state.entities, { kind: 'observation', key: text(args.key, 100), value: text(args.value, 2000), scope: optionalText(args.scope, 120) || 'global', confidence: args.confidence, sessionId: caller }, caller)
      save(); audit('preference-observed', p.id + ' ' + p.key); return clone({ ok: true, observation: p, verdict: '待用户确认，不是长期规则' })
    }
    if (['confirmPreference', 'rejectPreference', 'removePreference'].includes(action)) throw new Error('偏好候选的确认、驳回与删除由用户亲自决定，请在调度台处理')
    throw new Error('未知档案动作：' + action)
  }
  async function manage(caller, args) {
    const c = caller === 'user' ? { id: 'user', kind: 'coordinator', workspaceId: state.mainWorkspaceId, name: '用户' } : state.sessions[caller]
    if (!c || c.kind !== 'coordinator' || c.workspaceId !== state.mainWorkspaceId) throw new Error('只有当前项目负责会话可以验收或管理成员')
    const action = args.action
    if (action === 'message') {
      if (caller === 'user') throw new Error('请在调度台选择任务发送补充指示')
      const id = String(args.sessionId || ''); const rec = descendant(id, caller) ? state.sessions[id] : null; if (!rec) throw new Error('只能给本项目下属成员发送指示')
      const body = text(args.message, 20000)
      const task = runningTask(id) || tasksFor(id).reverse().find((t) => ['blocked', 'needs_report'].includes(t.status))
      if (task && ['blocked', 'needs_report'].includes(task.status)) {
        // Continue the SAME member and preserve its private context. The watcher starts only
        // after deliverPending queues this followup, never against the idle old round.
        const prior = task.status
        task.status = 'running'; task.blocker = undefined; task.needsReportAt = undefined; task.updatedAt = now()
        try { const current = await ensureLive(id); if (current) task.baselineSeq = current.session.seq } catch (e) { warn('resume report failed', id, e && e.message || String(e)) }
        save(); audit('member-resumed', task.id + ' from=' + prior)
      }
      enqueue(caller, id, task && task.id, 'instruction', body)
      audit('instruction', caller + ' -> ' + id); return { ok: true, sessionId: id }
    }
    if (action === 'retry') {
      const task = state.tasks[String(args.taskId || '')]; if (!ownsTask(caller, task)) throw new Error('找不到属于你的任务')
      if (['running', 'queued', 'submitted', 'completed'].includes(task.status)) throw new Error('任务正在执行、待验收或已验收；返工请用 reject 保留同一成员上下文')
      task.status = 'queued'; task.retries = 0; task.error = undefined; task.result = undefined; task.delivery = undefined; task.submittedAt = undefined; task.review = undefined; task.baselineSeq = undefined; task.blocker = undefined; task.needsReportAt = undefined; task.lastProgress = undefined; task.updatedAt = now(); save(); audit('task-manual-retry', task.id); void kickScheduler(); return { ok: true, taskId: task.id, status: 'queued' }
    }
    if (action === 'cancel') {
      const task = state.tasks[String(args.taskId || '')]; if (!ownsTask(caller, task)) throw new Error('找不到属于你的任务')
      if (['completed', 'cancelled'].includes(task.status)) throw new Error('任务已经结束')
      task.status = 'cancelled'; task.updatedAt = now(); task.result = '已由负责会话取消'; save(); audit('task-cancel', task.id + ' ' + String(task.sessionId || ''))
      const live = ctx.agents.get(task.sessionId); if (live && live.status === 'running') { try { live.cancel({ kind: 'parent' }) } catch (e) { warn('cancel agent failed', task.sessionId, e && e.message || String(e)) } }
      return { ok: true, taskId: task.id, status: 'cancelled' }
    }
    if (action === 'accept' || action === 'reject') {
      const task = state.tasks[String(args.taskId || '')]; if (!ownsTask(caller, task)) throw new Error('找不到属于你的任务')
      if (task.status !== 'submitted') throw new Error('只能验收已提交待验收（submitted）的任务，当前状态：' + task.status)
      if (!task.delivery) throw new Error('任务缺少结构化交付，不能验收')
      const note = action === 'accept' ? optionalText(args.note || args.reason || args.message, 4000) : text(args.note || args.reason || args.message, 4000)
      const at = now(); const review = { verdict: action === 'accept' ? 'accepted' : 'rejected', note, at, by: caller, submissionAt: task.submittedAt }
      task.updatedAt = at; task.reviews = Array.isArray(task.reviews) ? task.reviews : []; if (task.review) task.reviews.push(task.review); task.review = review; const project = state.projects[task.projectId]; if (project) { project.updatedAt = at }
      if (action === 'accept') {
        task.status = 'completed'; task.completedAt = at; updateParentSummary(task, 'accepted'); save(); audit('task-accepted', task.id + ' by ' + caller)
        return { ok: true, taskId: task.id, status: 'completed', verdict: 'accepted', review }
      }
      // Rejection returns to the SAME member and keeps the same task, workspace, role and private context.
      task.status = 'running'; task.completedAt = undefined; task.submittedAt = undefined; task.result = undefined; task.lastProgress = '验收反馈：' + note.slice(0, 1000); task.updatedAt = at
      const agent = await ensureLive(task.sessionId); if (!agent) { task.status = 'failed'; task.error = '无法恢复原执行成员'; save(); return { ok: false, taskId: task.id, status: 'failed', review } }
      configureAgent(agent, state.sessions[task.sessionId]); task.baselineSeq = agent.session.seq; updateParentSummary(task, '返工中'); save(); audit('task-rejected', task.id + ' by ' + caller)
      enqueue(caller, task.sessionId, task.id, 'instruction', '验收未通过，请在同一会话继续返工，完成后重新用 orch_report(kind=result, artifacts, verification, risks) 提交。\n负责会话验收意见：' + note)
      return { ok: true, taskId: task.id, status: 'running', verdict: 'rejected', review, sameSessionId: task.sessionId }
    }
    if (action === 'rename') {
      const id = String(args.sessionId || ''); const rec = caller !== 'user' && id === caller ? c : (caller !== 'user' && descendant(id, caller) ? state.sessions[id] : null); if (!rec) throw new Error('只能重命名自己或本项目下属成员')
      if (rec.locked && id !== caller) throw new Error('目标名称已锁定')
      if (args.lock === true) rec.locked = true
      let name = rec.name
      if (args.name) { const topic = text(String(args.name).replace(/^〔[^〕]*〕/u, ''), 100); name = uniqueSessionName(rec.workspaceId, titleTyped(roleOf(rec).label, topic), id); rec.name = name; const rt = runtime.get(id); if (rt) refreshPrompt(rt.agent, rec); const ag = ctx.agents.get(id); if (ag) try { ctx.sessionTitle.rename(ag.session, name) } catch { /* optional */ } }
      rec.updatedAt = now(); save(); audit('rename-session', id + ' ' + name); return { ok: true, sessionId: id, name, locked: !!rec.locked }
    }
    throw new Error('未知管理动作；可用：message / retry / cancel / accept / reject / rename')
  }
  function compactTask(t) {
    return { id: t.id, projectId: t.projectId || null, title: t.title, status: t.status, assigneeName: t.assigneeName, roleRef: t.roleRef, retries: t.retries || 0, updatedAt: t.updatedAt, ...(t.lastProgress ? { lastProgress: String(t.lastProgress).slice(0, 320) } : {}), ...(t.error ? { error: String(t.error).slice(0, 500) } : {}), ...(t.blocker ? { blocker: String(t.blocker).slice(0, 1000) } : {}), ...(t.status === 'submitted' && t.delivery ? { delivery: { summary: t.delivery.summary.slice(0, 1800), artifacts: t.delivery.artifacts.slice(0, 6), verification: t.delivery.verification.slice(0, 600), risks: t.delivery.risks.slice(0, 500) } } : {}) }
  }
  function statusTool(caller) {
    syncNativeEntities()
    let rec = state.sessions[caller]; const card = entityBase.effectiveRoleCard(state.entities, caller)
    if (rec && rec.kind === 'coordinator' && rec.workspaceId === state.mainWorkspaceId) {
      const own = Object.values(state.projects).filter((p) => p.ownerSessionId === caller)
      const projectIds = new Set(own.map((p) => p.id))
      const tasks = Object.values(state.tasks).filter((t) => projectIds.has(t.projectId) && t.parentSessionId === caller).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 30).map(compactTask)
      const allInbox = state.inbox.filter((m) => m.toSessionId === caller)
      const unread = allInbox.filter((m) => !m.readAt)
      return clone({ role: 'project-lead', sessionId: caller, name: rec.name, roleCard: { label: card.label, name: card.name }, projects: own.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 30).map((p) => projectSummary(p)), tasks, inboxUnread: unread.length, inbox: (unread.length ? unread : allInbox).slice(-8).map((m) => ({ id: m.id, taskId: m.taskId, kind: m.kind, text: String(m.text).slice(0, 2400), createdAt: m.createdAt })), pendingPreferenceCandidates: state.entities.user.observations.filter((o) => o.evidenceSessionId === caller || descendant(o.evidenceSessionId, caller)).slice(-8), preferencesConfirmed: state.entities.user.preferences, config: { maxParallel: state.config.maxParallel, maxRetries: state.config.maxRetries }, guidance: '只显示你负责的项目与任务摘要。先项目再派活；submitted 必须核对后 accept/reject；progress 不在这里堆积；完整日志按需下钻。' })
    }
    if (rec && rec.kind === 'worker') {
      const tasks = tasksFor(caller).slice(-8).map(compactTask)
      return clone({ role: 'member', sessionId: caller, name: rec.name, roleCard: { label: card.label, name: card.name }, tasks, currentTaskId: (runningTask(caller) || tasksFor(caller).reverse().find((t) => t.status === 'needs_report' || t.status === 'blocked') || {}).id || null, ownMemory: state.entities.sessions[caller]?.memory || [], ownState: state.entities.sessions[caller]?.stateEntries || [], guidance: '完整过程保存于本会话；用 orch_report 向负责会话提交精简交付；result 仅待验收。' })
    }
    return clone({ role: 'workspace-member', sessionId: caller, name: rec?.name || card.name, roleCard: { label: card.label, name: card.name }, workspaceId: state.entities.sessions[caller]?.workspaceId, ownMemory: state.entities.sessions[caller]?.memory || [], ownState: state.entities.sessions[caller]?.stateEntries || [], preferencesConfirmed: state.entities.user.preferences, guidance: '这是通用工作区会话，不受项目派工状态机管理。用 orch_profile 管理本会话角色卡/私有记忆状态；用户明说才记长期偏好，猜测记候选。' })
  }
  const tools = {}
  const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
  const str = (description) => ({ type: 'string', description })
  const en = (values, description) => ({ type: 'string', enum: values, description })
  function tool(n, description, parameters, execute) {
    tools['orch_' + n] = { name: 'orch_' + n, description, parameters, output: { schema: { type: 'object' }, render(args, value) { return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] } }, execute }
  }
  tool('project', '项目负责会话专用。为当前负责会话建立、查看或更新项目。先 create/list 管理自己的项目；每个项目记录目标 brief 与验收标准 acceptance，并绑定派发的任务。只能看到和修改本会话负责的项目，不接管其他项目。', schema({ action: en(['list', 'get', 'create', 'update'], '操作：list/get/create/update'), projectId: str('项目 ID；get/update 必填'), title: str('项目主题'), brief: str('项目目标、范围与边界'), acceptance: str('验收标准'), status: en(['open', 'in_progress', 'paused', 'done', 'cancelled'], '项目状态') }, []), async (args, exec) => projectTool(exec.agent && exec.agent.id, args))
  tool('profile', '所有工作区/会话通用档案工具。get 查看自己的角色卡、私有记忆与状态；updateRole/resetRole 只改本会话角色卡；setMemory/deleteMemory、setState/deleteState 只改本会话私有档案（同名更新传 expectedRevision，冲突会拒绝）。rememberPreference 仅负责会话记录用户明确偏好，必须附用户原话 quote；observePreference 可记录猜测为候选，不能自行确认。共同规范不要写入私有档案。', schema({ action: en(['get', 'updateRole', 'resetRole', 'setMemory', 'deleteMemory', 'setState', 'deleteState', 'rememberPreference', 'observePreference'], '档案操作'), key: str('记忆/状态/偏好键'), value: str('值（精简、长期有用）'), expectedRevision: { type: 'number', description: '更新已有条目时的版本号，先读取避免覆盖' }, label: str('本会话职责短标签'), name: str('本会话角色名'), instructions: str('本会话职责与行为说明'), quote: str('用户明确说过的原话/明确指示，用于 confirmed 偏好'), scope: str('偏好作用域，如 global 或项目主题'), confidence: en(['low', 'medium', 'high'], '观察的置信度；候选仍待用户确认') }, ['action']), async (args, exec) => profileTool(exec.agent && exec.agent.id, args))
  tool('dispatch', '仅项目负责会话可用。把任务派给一名成员：先有 projectId（省略自动建一个项目），roleRef 复用持久角色工作区及其共享经验，省略 sessionId 优先空闲主岗/同角色席位。一任务一成员负责到底；title 只用于任务，不改变角色或会话名。', schema({ projectId: str('所属项目 ID；先 orch_project create 或 list'), title: str('任务标题'), brief: str('本任务具体要求与验收标准；不要依赖私有上下文猜测'), roleRef: str('执行角色 ID，默认 executor；先 orch_role list 查已有职责'), sessionId: str('可选：显式指定同角色空闲成员；通常省略由调度台复用'), effort: en(['low', 'high'], '可选思考强度'), reason: str('可选：新角色职责理由'), acceptance: str('仅自动创建项目时可用的验收口径'), projectBrief: str('仅自动创建项目时可用的项目背景') }, ['title', 'brief']), async (args, exec) => dispatch(exec.agent && exec.agent.id, args))
  tool('report', '执行成员向派活的负责会话上报。result 仅提交交付、等待验收，必须附简短 message、artifacts（产物位置）、verification（自测证据）、risks（残余风险），不等于完成。progress 只记里程碑不唤醒；blocked/question 请求澄清；error 执行故障自动重试。一次只报当前任务，私有过程不要全量上报。', schema({ kind: en(['progress', 'result', 'blocked', 'question', 'error'], '上报类型'), message: str('精简摘要/阻塞/问题；result 时是交付摘要'), taskId: str('可选任务 ID，默认当前任务'), artifacts: { type: 'array', items: { type: 'string' }, description: 'result：可定位产物路径、链接或结果，最多12项' }, verification: str('result：自测命令/检查与结果证据摘要'), risks: str('result：残余风险与未完成项') }, ['kind', 'message']), async (args, exec) => report(exec.agent && exec.agent.id, args))
  const entrySchema = schema({ scope: en(['session', 'workspace'], '存储范围：session 私有，workspace 共享'), action: en(['list', 'set', 'delete', 'clear', 'propose', 'candidates', 'promote', 'reject', 'revoke', 'history'], '操作：list/set/delete/clear 读写条目；propose 提角色经验候选；promote/reject/revoke 治理；history 查来源'), targetId: str('可选目标 ID'), key: str('条目键名'), value: str('精简内容，不要放长日志'), expectedRevision: { type: 'number', description: '可选：更新已有条目时要求匹配的版本' }, requireRevision: { type: 'boolean', description: '可选：已有同名条目时要求先读版本' }, rationale: str('候选理由或治理原因'), candidateId: str('候选 ID'), promotionId: str('已采纳版本 ID'), status: str('candidates 过滤状态'), workspaceId: str('目标工作区 ID') }, [])
  tool('memory', '共享记忆与角色经验治理。会话私有细节用 orch_memory(scope=session) 或 orch_profile；成员不能直接写工作区。长期可复用角色经验用 propose 提候选，由负责会话/用户审核晋升；成员只能列出自己会话的私有档案或所属角色工作区，负责会话只能看自己项目和角色模板相关候选。', entrySchema, async (args, exec) => memoryTool(exec.agent && exec.agent.id, args))
  tool('state', '读写记忆之外的动态状态（phase/summary/blocker/next）。成员/edit 仅本会话私有状态；负责会话可管理自己和本项目成员的私有状态；共享状态由用户或负责会话管理。条目上限120，同名更新建议带 expectedRevision。', entrySchema, async (args, exec) => editEntry(exec.agent && exec.agent.id, args.scope || 'session', 'stateEntries', args))
  tool('role', '项目负责会话管理持久角色模板（长生命周期职责），不是项目或会话角色卡。先列表复用；只有新的长期职责才新增；label 是稳定短标签、name 是角色名，不含任务名。可设置可选模型/思考档位覆盖；普通会话请用 orch_profile 改自己的角色卡。', schema({ action: en(['list', 'save'], '操作'), role: { type: 'object', properties: { id: str('可选角色 ID'), label: str('稳定职责标签，如 调研'), name: str('角色名，如 调研员；不要包含任务标题'), instructions: str('角色行为边界与汇报要求'), preset: str('可选 DSH Agent 预设'), clearPreset: { type: 'boolean' }, model: { type: 'object', properties: { provider: str('提供方'), model: str('模型 ID'), reasoningEffort: str('思考强度') }, additionalProperties: false } }, additionalProperties: false } }), async (args, exec) => { const caller = state.sessions[exec.agent && exec.agent.id]; if (!caller || caller.kind !== 'coordinator') throw new Error('只有项目负责会话可以管理角色模板'); if (args.action === 'list') return { ok: true, roles: clone(state.roles) }; return saveRole(args) })
  tool('manage', '项目负责会话管理本次派工：message 给同一成员补充指示（可恢复待澄清/待补交付），retry 重新排队失败的旧任务，cancel 取消，accept 验收提交并标记完成，reject 写清原因打回给同一成员返工，rename 改名/锁定。accept/reject 只接受 submitted 状态；不要直接批准普通聊天回复。', schema({ action: en(['message', 'retry', 'cancel', 'accept', 'reject', 'rename'], '管理动作'), sessionId: str('目标成员会话 ID'), message: str('补充指示或返工要求'), taskId: str('目标任务 ID，验收/取消/重试必填'), note: str('accept/reject 的验收结论/返工原因'), name: str('新主题名'), lock: { type: 'boolean', description: '可选：锁定名称' } }, ['action']), async (args, exec) => manage(exec.agent && exec.agent.id, args))
  tool('status', '只读且按调用者裁剪：负责会话仅自己的项目、任务摘要、最近未读唤醒与待确认偏好；执行成员仅自己名下任务与私有档案；普通会话仅自己的通用档案。不返回其他项目或全量日志；进度细节留在执行会话，需要核对时再下钻。', schema({}), async (args, exec) => statusTool(exec.agent && exec.agent.id))

  function getPublicState() {
    try { syncNativeEntities(); mirrorEntities() } catch (e) { warn('entity snapshot failed', e && e.message || String(e)) }
    const live = []
    for (const rec of Object.values(state.sessions)) { try { const a = ctx.agents.get(rec.id); if (a) live.push(rec.id) } catch { /* ignore */ } }
    return { ok: true, data: Object.assign(clone(state), { profiles: clone(state.entities), runtime: { liveSessions: live, storageDir: dataDir, nativeWorkspaces: nativeWorkspaces().map((w) => ({ id: w.id, title: w.title || w.id, path: w.path || '', sessionCount: (w.sessionIds || []).length })), main: mainNative() ? { id: state.mainWorkspaceId, title: mainNative().title || state.workspaces[state.mainWorkspaceId].name, path: mainNative().path || '' } : null, workersRoot: state.mainWorkspaceId && mainNative() ? path.join(mainNative().path || '', '.orchestrator', workersRootName) : null, options: clone(options) } }) }
  }

  function normalizedPreferences(input) {
    const m = input && input.model || {}; const ps = input && input.presets || {}
    const provider = optionalText(m.provider, 120); const model = optionalText(m.model, 180)
    if (!provider || !model) throw new Error('请选择模型提供方与模型')
    const high = validEffort(m.high, undefined); const low = validEffort(m.low, undefined)
    if (!high || !low) throw new Error('请填写复杂任务和简单任务的思考档位')
    if (!['high', 'low'].includes(m.defaultEffort)) throw new Error('请选择默认档位是复杂任务的档位还是简单任务的档位')
    const rawAvoid = Array.isArray(m.avoid) ? m.avoid : String(m.avoid || '').split(/[,，\n]/)
    const avoid = []; for (const raw of rawAvoid.slice(0, 50)) { const w = optionalText(raw, 80).toLowerCase(); if (w && !avoid.includes(w)) avoid.push(w) }
    if (avoid.length > 30) throw new Error('避用模型关键词最多 30 个')
    if (!['only-if-unavailable', 'never'].includes(m.fallback)) throw new Error('请选择首选模型不可用时的策略')
    const coordinator = optionalText(ps.coordinator, 100); const worker = optionalText(ps.worker, 100)
    if (!coordinator || !worker) throw new Error('请选择总控和子会话的 DSH Agent 预设')
    return { model: { provider, model, high, low, defaultEffort: m.defaultEffort, avoid, fallback: m.fallback }, presets: { coordinator, worker } }
  }
  async function savePreferences(input, source) {
    const clean = normalizedPreferences(input)
    const wasComplete = !!state.preferences.onboarding.completed
    const catalog = await refreshOptions(true)
    if (!(await canUseModel({ provider: clean.model.provider, model: clean.model.model }))) throw new Error('该模型当前不在可用目录中；请检查提供方、模型 ID 或凭据')
    for (const [kind, id] of Object.entries(clean.presets)) {
      const preset = catalog.presets.find((x) => x.id === id)
      if (!preset) throw new Error('找不到 DSH 预设：' + id + '。可用：' + (catalog.presets.map((x) => x.id).join('、') || '无'))
      if (preset.broken) throw new Error('DSH 预设不可用（已损坏）：' + id)
    }
    const at = now(); const old = state.preferences.onboarding
    state.preferences = { model: clean.model, presets: clean.presets, onboarding: { version: 1, completed: true, completedAt: wasComplete ? old.completedAt || at : at, updatedAt: at } }
    save(); audit(wasComplete ? 'preferences-updated' : 'onboarding-completed', clean.model.provider + '/' + clean.model.model + ' default=' + clean.model.defaultEffort + ' presets=' + clean.presets.coordinator + '/' + clean.presets.worker)
    if (!wasComplete) {
      // 首次向导确认前，原生草稿可能已经由插件接管。只对该托管总控在首次发题前应用偏好。
      const rec = Object.values(state.sessions).find((x) => x.kind === 'coordinator' && x.workspaceId === state.mainWorkspaceId)
      const agent = rec && ctx.agents.get(rec.id)
      if (agent) await prepareCoordinator(agent, rec)
    }
    return getPublicState()
  }
  async function userAction(body) {
    const action = String(body.action || '')
    if (action === 'refreshOptions') { await refreshOptions(true); return getPublicState() }
    if (action === 'saveOnboarding' || action === 'updatePreferences') { return savePreferences(body.preference || body, action) }
    if (action === 'setMain') { if (!body.workspaceId) throw new Error('缺少 workspaceId'); return setMain(String(body.workspaceId)) }
    if (action === 'clearMain') { clearMain('user'); return getPublicState() }
    syncNativeEntities()
    if (['addPreference', 'confirmPreference', 'rejectPreference', 'removePreference'].includes(action)) {
      const id = String(body.id || body.preferenceId || '')
      if (action === 'addPreference') { const p = entityBase.addPreference(state.entities, { kind: 'preference', key: text(body.key || body.preference?.key, 100), value: text(body.value || body.preference?.value, 2000), scope: optionalText(body.scope || body.preference?.scope, 120) || 'global', quote: '用户亲自在调度台确认并记录' }, 'user'); save(); audit('preference-user-added', p.id + ' ' + p.key); refreshEntityPrompts(); return getPublicState() }
      if (action === 'confirmPreference' || action === 'rejectPreference') { const out = entityBase.decidePreference(state.entities, id, action === 'confirmPreference' ? 'confirm' : 'reject', 'user'); save(); audit('preference-' + action, id); refreshEntityPrompts(); return Object.assign(getPublicState(), { review: out }) }
      entityBase.removePreference(state.entities, id); save(); audit('preference-removed', id); refreshEntityPrompts(); return getPublicState()
    }
    if (action === 'saveEntityCard') {
      const scope = body.scope === 'workspace' ? 'workspace' : 'session'; const id = text(body.id || body.sessionId || body.workspaceId, 160)
      const card = entityBase.setRoleCard(state.entities, scope, id, body.card || {}, 'user'); save(); audit('entity-card-user', scope + ':' + id); refreshEntityPrompts(); return Object.assign(getPublicState(), { card })
    }
    if (action === 'resetEntityCard') {
      if (body.scope !== 'session') throw new Error('只有会话角色卡支持重置为工作区继承');
      const id = text(body.id || body.sessionId, 160); const card = entityBase.setRoleCard(state.entities, 'session', id, { reset: true }, 'user'); save(); audit('entity-card-reset', id); refreshEntityPrompts(); return Object.assign(getPublicState(), { card })
    }
    if (action === 'editMemory' || action === 'editState') {
      const scope = body.scope === 'session' ? 'session' : 'workspace'; const kind = action === 'editMemory' ? 'memory' : 'stateEntries'
      const edited = editEntry('user', scope, kind, { action: body.operation === 'delete' || body.delete === true ? 'delete' : 'set', targetId: body.targetId || body.id || body.workspaceId, workspaceId: body.workspaceId, key: body.key, value: body.value, expectedRevision: body.expectedRevision }); return Object.assign(getPublicState(), { edit: edited })
    }
    if (action === 'renameSession') {
      const rec = state.sessions[String(body.sessionId || '')]; if (!rec) throw new Error('会话不在编排台账中')
      if (rec.kind === 'retired') throw new Error('已退役会话仅保留历史，不能改名')
      const topic = text(String(body.name || '').replace(/^〔[^〕]*〕/u, ''), 100)
      rec.name = uniqueSessionName(rec.workspaceId, titleTyped(roleOf(rec).label, topic), rec.id); rec.updatedAt = now(); if (typeof body.lock === 'boolean') rec.locked = body.lock
      const ag = ctx.agents.get(rec.id); if (ag) { try { ctx.sessionTitle.rename(ag.session, rec.name) } catch (e) { warn('native rename failed', rec.id, e && e.message || String(e)) } }
      save(); audit('user-rename-session', rec.id + ' ' + rec.name); return getPublicState()
    }
    if (action === 'setSessionLock') { const rec = state.sessions[String(body.sessionId || '')]; if (!rec) throw new Error('会话不在编排台账中'); rec.locked = !!body.locked; rec.updatedAt = now(); save(); return getPublicState() }
    if (action === 'renameWorkspace') {
      const rec = state.workspaces[String(body.workspaceId || '')]; if (!rec) throw new Error('工作区不在编排台账中')
      const name = text(body.name, 120); rec.name = name; rec.updatedAt = now()
      const nw = getWorkspace(rec.id); if (nw) { try { await nw.setTitle(name) } catch (e) { warn('native workspace rename failed', rec.id, e && e.message || String(e)) } }
      save(); audit('user-rename-workspace', rec.id + ' ' + name); return getPublicState()
    }
    if (action === 'saveRole') { saveRole({ role: body.role || {} }); return getPublicState() }
    if (action === 'deleteRole') { const id = String(body.roleId || ''); const r = state.roles[id]; if (!r) throw new Error('角色不存在'); if (r.builtin) throw new Error('内置角色不可删除'); if (Object.values(state.sessions).some((s) => s.roleRef === id)) throw new Error('角色正在被引用，请先把相关会话改为其他角色'); delete state.roles[id]; save(); audit('role-delete', id); return getPublicState() }
    if (action === 'promoteMemory' || action === 'rejectMemory' || action === 'revokeMemory') { memoryTool('user', { action: action === 'promoteMemory' ? 'promote' : action === 'rejectMemory' ? 'reject' : 'revoke', candidateId: body.candidateId, promotionId: body.promotionId, rationale: body.reason || body.rationale }, true); return getPublicState() }
    if (action === 'acceptTask' || action === 'rejectTask') { await manage('user', { action: action === 'acceptTask' ? 'accept' : 'reject', taskId: body.taskId, note: body.note || body.reason }); return getPublicState() }
    if (action === 'retryTask') { const t = state.tasks[String(body.taskId || '')]; if (!ownsTask('user', t)) throw new Error('任务不存在'); if (['running', 'queued', 'submitted', 'completed'].includes(t.status)) throw new Error('任务正在执行、待验收或已验收；返工请保留同一成员会话'); t.status = 'queued'; t.retries = 0; t.error = undefined; t.result = undefined; t.delivery = undefined; t.review = undefined; t.submittedAt = undefined; t.baselineSeq = undefined; t.blocker = undefined; t.needsReportAt = undefined; t.lastProgress = undefined; t.updatedAt = now(); save(); audit('user-retry-task', t.id); void kickScheduler(); return getPublicState() }
    if (action === 'cancelTask') { const t = state.tasks[String(body.taskId || '')]; if (!ownsTask('user', t)) throw new Error('任务不存在'); if (['completed', 'cancelled'].includes(t.status)) throw new Error('任务已结束'); t.status = 'cancelled'; t.updatedAt = now(); t.result = '由用户在调度台取消（保留会话与文件）'; save(); audit('user-cancel-task', t.id); const live = ctx.agents.get(t.sessionId); if (live && live.status === 'running') { try { live.cancel({ kind: 'parent' }) } catch (e) { warn('cancel agent failed', t.sessionId, e && e.message || String(e)) } } return getPublicState() }
    if (action === 'sendMessage') {
      const id = String(body.sessionId || ''); const rec = state.sessions[id]; if (!rec || rec.kind === 'retired') throw new Error('目标会话不可用'); const msg = text(body.message, 20000)
      enqueue('user', id, rec.projectId || null, 'user', msg); audit('user-message', id); return getPublicState()
    }
    if (action === 'markRead') { const m = state.inbox.find((v) => v.id === body.id); if (m) { m.readAt = now(); save() } return getPublicState() }
    if (action === 'markAllRead') { for (const m of state.inbox) if (!m.readAt) m.readAt = now(); save(); return getPublicState() }
    if (action === 'updateConfig') { const p = Math.max(1, Math.min(32, Number(body.maxParallel))); const r = Math.max(0, Math.min(5, Number(body.maxRetries))); if (!Number.isInteger(p) || !Number.isInteger(r)) throw new Error('并发和重试必须是整数'); state.config.maxParallel = p; state.config.maxRetries = r; save(); audit('config', JSON.stringify(state.config)); void kickScheduler(); return getPublicState() }
    throw new Error('未知操作：' + action)
  }

  function sendJson(res, status, value, headers = {}) {
    const out = Buffer.from(JSON.stringify(value), 'utf8')
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': out.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers })
    res.end(out)
  }
  function sameOrigin(req) { const origin = req.headers.origin; if (origin === undefined) return true; try { return new URL(origin).host === req.headers.host } catch { return false } }
  async function readJson(req) { let n = 0; const chunks = []; for await (const c of req) { n += c.length; if (n > 524288) throw new Error('请求过大'); chunks.push(c) } if (!n) return {}; try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new Error('请求 JSON 无效') } }
  async function route(req, res) {
    if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'origin_not_allowed' }); return }
    if (req.method === 'GET') { sendJson(res, 200, getPublicState()); return }
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET, POST' }); return }
    try { const body = await readJson(req); const data = await userAction(body); sendJson(res, 200, data) } catch (e) { sendJson(res, 400, { ok: false, error: e && e.message || String(e) }) }
  }

  ctx.effect(() => {
    const server = ctx.get('webServer')
    if (!server || typeof server.register !== 'function') { warn('webServer unavailable'); return undefined }
    const d1 = server.register({ kind: 'exact', path: BASE + 'state', auth: 'required', handler: route })
    const d2 = server.register({ kind: 'exact', path: BASE + 'action', auth: 'required', handler: route })
    return () => { try { if (d1) d1() } catch { /* already */ } try { if (d2) d2() } catch { /* already */ } }
  }, 'dsh-orchestrator:http')
  ctx.effect(() => {
    const disposers = []
    for (const t of Object.values(tools)) { try { disposers.push(ctx.tools.register(t)) } catch (e) { warn('tool register failed', t.name, e && e.message || String(e)) } }
    return () => { for (const d of disposers) { try { if (typeof d === 'function') d() } catch { /* already */ } } }
  }, 'dsh-orchestrator:tools')
  ctx.effect(() => {
    let disposed = false
    const offCreated = ctx.on('agent/created', (payload) => {
      if (disposed) return
      const agent = payload && payload.agent
      if (!agent) return
      const id = agent.id || (agent.session && agent.session.id)
      const rec = state.sessions[id]
      if (rec && rec.kind === 'coordinator' && state.preferences.onboarding.completed) void prepareCoordinator(agent, rec)
      else if (rec && rec.kind !== 'retired' && rec.kind !== 'legacy') configureAgent(agent, rec)
      setTimeout(() => { if (!disposed && state.mainWorkspaceId) tick() }, 30)
    })
    const offDisposed = ctx.on('agent/disposed', (payload) => { const agent = payload && payload.agent; const id = agent && (agent.id || (agent.session && agent.session.id)); if (!id) return; const rt = runtime.get(id); if (rt && rt.agent === agent) { detachScope(rt); runtime.delete(id) } })
    let ticking = false
    async function tick() {
      if (disposed || ticking || stopped) return
      ticking = true
      try {
        if (state.mainWorkspaceId) {
          const ws = getWorkspace(state.mainWorkspaceId)
          if (ws) for (const sid of Array.from(ws.sessionIds || [])) { if (disposed) return; if (!state.sessions[sid] && !state.legacySessionIds.includes(sid)) { const agent = ctx.agents.get(sid); if (agent) adoptCoordinator(agent, ws) } }
        }
        let entityTouched = false
        try { entityTouched = syncNativeEntities(); for (const ag of (ctx.agents.list ? ctx.agents.list() : [])) refreshGenericPrompt(ag, ag.id || ag.session && ag.session.id) } catch (e) { warn('sync entities failed', e && e.message || String(e)) }
        for (const rec of Object.values(state.sessions)) {
          if (disposed) return
          if (rec.kind === 'retired' || rec.kind === 'legacy') continue
          const rt = runtime.get(rec.id)
          if (rt && rt.agent && rt.agent.status === 'running' && !rt.watching) watchAgent(rec.id, rt.agent)
          if (rt && !rt.restriction) { const ag = ctx.agents.get(rec.id); if (ag) { if (rec.kind === 'coordinator' && state.preferences.onboarding.completed) void prepareCoordinator(ag, rec); else configureAgent(ag, rec) } }
        }
        await kickScheduler()
        await deliverPending()
        if (entityTouched) save()
      } catch (e) { warn('tick failed', e && e.message || String(e)) } finally { ticking = false }
    }
    const timer = setInterval(() => { void tick() }, 300)
    const initial = setTimeout(() => { void tick() }, 10)
    void refreshOptions()
    const optionsRetry = setTimeout(() => { if (!disposed && (!options.providers.length || !options.presets.length)) void refreshOptions() }, 1500)
    return () => { disposed = true; clearInterval(timer); clearTimeout(initial); clearTimeout(optionsRetry); try { if (typeof offCreated === 'function') offCreated() } catch { /* stale */ } try { if (typeof offDisposed === 'function') offDisposed() } catch { /* stale */ } }
  }, 'dsh-orchestrator:runtime')
  ctx.effect(() => () => {
    stopped = true
    for (const [id, rt] of Array.from(runtime.entries())) {
      releaseScoped(id)
      // Only plugin-created/resumed handles are ours to dispose. Native-owned sessions
      // are merely un-scoped above and remain open with their original DSH behavior.
      if (rt.ownsAgent && rt.handle) { try { const pending = rt.handle.dispose(); if (pending && typeof pending.catch === 'function') pending.catch((e) => warn('dispose failed', id, e && e.message || String(e))) } catch (e) { warn('dispose failed', id, e && e.message || String(e)) } }
    }
    runtime.clear(); save()
  }, 'dsh-orchestrator:cleanup')
  info('ready', dataDir, 'main=' + String(state.mainWorkspaceId || 'unset'))
}
