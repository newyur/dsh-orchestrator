window.__ModuleLoader__.load({
  id: 'dsh-orchestrator',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useMemo } = React
    const PANEL_ID = 'dsh-orchestrator.panel'
    const API = '/api/dsh-orchestrator/'
    let snapshot = { loading: true, state: null, error: '' }
    const listeners = new Set()
    const POLL_MS = 5000
    let hostCtx = null
    const VIEW_KEY = 'dsh-orchestrator.view'
    const VIEW_LISTENERS = new Set()
    // v1.1.1：开关语义改为「显示已归档/隐藏项」；未归档成员会话与角色工作区默认始终显示，不再有默认隐藏的内部会话。
    const SHOW_ARCHIVED_KEY = 'dsh-orchestrator.showArchivedHidden'
    const SHOW_ARCHIVED_LISTENERS = new Set()
    function readShowArchivedHidden() { try { return window.localStorage.getItem(SHOW_ARCHIVED_KEY) === '1' } catch { return false } }
    function writeShowArchivedHidden(v) { try { window.localStorage.setItem(SHOW_ARCHIVED_KEY, v ? '1' : '0') } catch { /* 存储不可用时仅本次生效 */ } for (const fn of Array.from(SHOW_ARCHIVED_LISTENERS)) fn(); try { updateSidebarHidden(snapshot.state) } catch { /* ignore */ } }
    function onShowArchivedHidden(fn) { SHOW_ARCHIVED_LISTENERS.add(fn); return () => { SHOW_ARCHIVED_LISTENERS.delete(fn) } }
    // 旧命名兼容别名（v1.1.0 曾导出 readShowInternal/writeShowInternal/onShowInternal/SHOW_INTERNAL_KEY）
    const SHOW_INTERNAL_KEY = SHOW_ARCHIVED_KEY
    const readShowInternal = readShowArchivedHidden
    const writeShowInternal = writeShowArchivedHidden
    const onShowInternal = onShowArchivedHidden
    function readView() { try { const v = window.localStorage.getItem(VIEW_KEY); return v === 'native' ? 'native' : 'workbench' } catch { return 'workbench' } }
    function writeView(v) { const mode = v === 'native' ? 'native' : 'workbench'; try { window.localStorage.setItem(VIEW_KEY, mode) } catch { /* 存储不可用时仅在内存中切换 */ } for (const fn of Array.from(VIEW_LISTENERS)) fn(mode) }
    function onView(fn) { VIEW_LISTENERS.add(fn); return () => { VIEW_LISTENERS.delete(fn) } }
    let pollTimer = null
    let lastSummarySig = ''
    function subscribe(fn) {
      listeners.add(fn); fn(snapshot)
      if (!pollTimer) { refreshSummary(); pollTimer = setInterval(refreshSummary, POLL_MS) }
      return () => { listeners.delete(fn); if (!listeners.size && pollTimer) { clearInterval(pollTimer); pollTimer = null } }
    }
    function uiWorkspace() {
      try {
        const c = hostCtx
        const raw = c && (c.uiWorkspace || (typeof c.get === 'function' && c.get('uiWorkspace')))
        const ws = raw && raw.uiWorkspace ? raw.uiWorkspace : raw
        return ws && typeof ws.openSession === 'function' ? ws : null
      } catch { return null }
    }
    function openNativeSession(sessionId) {
      try {
        const ws = uiWorkspace()
        if (ws) { Promise.resolve(ws.openSession(String(sessionId))).catch((e) => publish({ error: '无法打开会话：' + (e && e.message || String(e)) })); return true }
        publish({ error: '无法打开会话：当前 DSH 版本未提供 uiWorkspace.openSession' })
      } catch (e) { publish({ error: '无法打开会话：' + (e && e.message || String(e)) }) }
      return false
    }
    function selectNativePanel() {
      try {
        const c = hostCtx
        const l = c && (c.layout || (typeof c.get === 'function' && c.get('layout')))
        if (l && typeof l.selectPanel === 'function') l.selectPanel(null)
      } catch { /* 宿主不提供 layout 时仅关闭覆盖层 */ }
    }
    function publish(next) { snapshot = Object.assign({}, snapshot, next); try { updateSidebarHidden(snapshot.state) } catch { /* ignore */ } for (const fn of Array.from(listeners)) fn(snapshot) }
    async function fetchJson(path, options) {
      const r = await fetch(API + path, Object.assign({ credentials: 'same-origin', cache: 'no-store' }, options || {}))
      let value
      try { value = await r.json() } catch { throw new Error('调度台响应格式错误（HTTP ' + r.status + '）') }
      if (!r.ok || value.ok === false) throw new Error(value.error || ('请求失败（HTTP ' + r.status + '）'))
      return value.data !== undefined ? value.data : value
    }
    // 轻量摘要轮询：只覆盖摘要字段，保留已按需取回的完整任务/通知/档案数据。
    function mergeSummary(prev, summary) {
      const base = Object.assign({}, prev || {})
      if (!summary || typeof summary !== 'object') return base
      const merged = Object.assign({}, base, summary)
      for (const k of ['tasks', 'inbox', 'audit', 'entities', 'profiles', 'memCandidates', 'roles', 'legacySessionIds', 'mainSince', 'version']) {
        if (base[k] !== undefined && summary[k] === undefined) merged[k] = base[k]
      }
      const prevSessions = base.sessions || {}
      const sessions = {}
      for (const id of Object.keys(summary.sessions || {})) sessions[id] = Object.assign({}, prevSessions[id] || {}, summary.sessions[id])
      merged.sessions = Object.assign({}, prevSessions, sessions)
      const prevProjects = base.projects || {}
      const projects = {}
      for (const id of Object.keys(summary.projects || {})) projects[id] = Object.assign({}, prevProjects[id] || {}, summary.projects[id])
      merged.projects = Object.assign({}, prevProjects, projects)
      return merged
    }
    async function request(path, options) {
      const data = await fetchJson(path, options)
      if (path === 'state' || path === 'action') publish({ loading: false, state: data, error: '' })
      return data
    }
    async function refreshSummary() {
      try {
        const summary = await fetchJson('summary')
        const merged = mergeSummary(snapshot.state, summary)
        let sig = ''
        try { sig = JSON.stringify(merged) } catch { sig = '' }
        if (sig && sig === lastSummarySig) return
        lastSummarySig = sig
        publish({ loading: false, state: merged, error: '' })
      } catch (e) {
        const msg = e && e.message || String(e)
        if (snapshot.error !== msg) publish({ loading: false, error: msg })
      }
    }
    async function refresh() { try { await request('state') } catch (e) { publish({ loading: false, error: e && e.message || String(e) }) } }
    async function act(action, payload) { try { return await request('action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ action }, payload || {})) }) } catch (e) { publish({ error: e && e.message || String(e) }); throw e } }
    function fmt(t) { if (!t) return '—'; try { return new Date(t).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) } catch { return String(t) } }
    const STATUS = { waiting: ['等待依赖', 'gray'], queued: ['排队', 'gray'], running: ['执行中', 'blue'], needs_report: ['待补交付', 'amber'], submitted: ['待验收', 'amber'], completed: ['已完成', 'green'], failed: ['失败', 'red'], blocked: ['待确认', 'amber'], cancelled: ['已取消', 'gray'], interrupted: ['中断待确认', 'amber'] }
    const KINDS = { result: ['待验收交付', 'amber'], progress: ['进度', 'blue'], question: ['需要确认', 'amber'], failure: ['失败', 'red'], assigned: ['任务分派', 'purple'], instruction: ['成员补充', 'purple'], user: ['用户消息', 'gray'], dependency: ['依赖就绪', 'green'], dependency_blocked: ['依赖受阻提醒', 'amber'], timeout: ['长时间无进展提醒', 'amber'], cancelled: ['已取消', 'gray'] }
    function chip(label, tone) { return h('span', { className: 'orch-chip orch-' + tone }, label) }
    function icon(size) { return h('svg', { width: size || 20, height: size || 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('rect', { x: 8, y: 2.5, width: 8, height: 5, rx: 1.5 }), h('rect', { x: 2, y: 16.5, width: 7, height: 5, rx: 1.5 }), h('rect', { x: 15, y: 16.5, width: 7, height: 5, rx: 1.5 }), h('path', { d: 'M12 7.5v4M5.5 16.5v-3h13v3' })) }
    const CSS = [
      '.orch-root { height: 100%; overflow: auto; color: #e7e9ee; background: radial-gradient(1000px 360px at 18% -10%, rgba(80,125,255,.12), transparent 65%), #121418; font-family: Inter, "Segoe UI", "Microsoft YaHei", sans-serif; box-sizing: border-box; }',
      '.orch-root * { box-sizing: border-box; } .orch-wrap { max-width: 1220px; margin: 0 auto; padding: 26px 28px 60px; }',
      '.orch-head { display:flex; align-items:center; justify-content:space-between; gap:16px; margin-bottom:20px; } .orch-brand { display:flex; align-items:center; gap:12px; } .orch-logo { width:40px; height:40px; display:grid; place-items:center; border-radius:11px; color:#98b9ff; background:rgba(92,139,255,.13); border:1px solid rgba(125,165,255,.22); }',
      '.orch-title { margin:0; font-size:21px; font-weight:680; letter-spacing:.2px; } .orch-sub { color:#8f98a8; font-size:12px; margin-top:4px; }',
      'button, input, textarea, select { font:inherit; } .orch-btn { border:1px solid #343946; color:#dce1ed; background:#1e222a; padding:7px 12px; border-radius:8px; cursor:pointer; font-size:12px; line-height:1.3; transition:.15s; white-space:nowrap; } .orch-btn:hover:not(:disabled) { border-color:#53617b; background:#272d38; } .orch-btn:disabled { opacity:.42; cursor:default; } .orch-btn.primary { background:#4778ed; border-color:#608cff; color:white; } .orch-btn.primary:hover:not(:disabled) { background:#5b89f5; } .orch-btn.danger { color:#ff9f9f; border-color:rgba(245,105,105,.28); background:rgba(245,105,105,.07); } .orch-btn.small { padding:4px 9px; font-size:11px; }',
      '.orch-banner { background:rgba(250,110,110,.09); border:1px solid rgba(250,110,110,.25); color:#ffb0b0; padding:10px 13px; border-radius:10px; margin-bottom:14px; font-size:12px; display:flex; justify-content:space-between; gap:12px; }',
      '.orch-card { background:linear-gradient(145deg, rgba(31,35,43,.96), rgba(24,27,34,.96)); border:1px solid #2b303b; border-radius:14px; overflow:hidden; }',
      '.orch-hero { padding:19px 21px; margin-bottom:17px; position:relative; border-color:rgba(111,146,255,.32); background:linear-gradient(110deg, rgba(62,97,210,.18), rgba(28,32,42,.97) 55%); } .orch-hero-top { display:flex; justify-content:space-between; gap:12px; align-items:flex-start; flex-wrap:wrap; } .orch-kicker { color:#8baaff; font-size:10px; text-transform:uppercase; letter-spacing:1.5px; font-weight:700; margin-bottom:6px; } .orch-hero-name { margin:0; font-size:18px; font-weight:660; } .orch-path { margin-top:7px; font-family:ui-monospace,Consolas,monospace; color:#8893a7; font-size:11px; overflow-wrap:anywhere; }',
      '.orch-stats { display:grid; grid-template-columns:repeat(5,minmax(100px,1fr)); gap:10px; margin-bottom:18px; } .orch-stat { padding:12px 14px; border-radius:11px; background:#1a1d24; border:1px solid #292e38; } .orch-stat-n { font-size:22px; font-weight:680; font-variant-numeric:tabular-nums; } .orch-stat-l { color:#8d97a8; font-size:11px; margin-top:2px; }',
      '.orch-tabs { display:flex; gap:4px; margin-bottom:15px; border-bottom:1px solid #292e38; overflow-x:auto; } .orch-tab { border:0; background:transparent; color:#8d97a8; padding:10px 15px 11px; cursor:pointer; font-size:13px; border-bottom:2px solid transparent; white-space:nowrap; } .orch-tab.active { color:#dbe6ff; border-bottom-color:#6e9aff; } .orch-tab:hover { color:#cdd5e4; }',
      '.orch-chip { display:inline-flex; align-items:center; border-radius:999px; padding:2px 8px; font-size:10px; font-weight:600; letter-spacing:.2px; white-space:nowrap; } .orch-blue { color:#9bc0ff; background:rgba(82,135,255,.14); border:1px solid rgba(98,147,255,.25); } .orch-green { color:#81dcad; background:rgba(68,190,125,.12); border:1px solid rgba(80,200,135,.22); } .orch-red { color:#ff9d9d; background:rgba(240,95,95,.12); border:1px solid rgba(244,100,100,.22); } .orch-amber { color:#f3c879; background:rgba(236,172,68,.12); border:1px solid rgba(236,172,68,.23); } .orch-purple { color:#c5b3ff; background:rgba(144,111,245,.15); border:1px solid rgba(144,111,245,.25); } .orch-gray { color:#a2acbc; background:rgba(140,150,165,.1); border:1px solid rgba(140,150,165,.19); }',
      '.orch-split { display:grid; grid-template-columns:minmax(270px, 37%) minmax(0,1fr); gap:14px; align-items:start; } .orch-list { padding:7px; max-height:calc(100vh - 270px); overflow:auto; } .orch-item { padding:12px 12px; border-radius:9px; cursor:pointer; border:1px solid transparent; margin-bottom:3px; } .orch-item:hover { background:#20242d; } .orch-item.active { background:rgba(83,126,241,.12); border-color:rgba(99,142,255,.28); } .orch-item-title { font-size:13px; font-weight:590; display:flex; justify-content:space-between; gap:8px; align-items:flex-start; } .orch-item-meta { color:#8691a4; font-size:11px; margin-top:6px; display:flex; gap:7px; align-items:center; flex-wrap:wrap; } .orch-detail { padding:20px 22px; min-height:250px; } .orch-detail h3 { margin:0 0 7px; font-size:17px; font-weight:650; } .orch-detail h4 { margin:18px 0 7px; color:#a8b2c5; font-size:11px; font-weight:650; letter-spacing:.6px; text-transform:uppercase; } .orch-pre { white-space:pre-wrap; overflow-wrap:anywhere; color:#c5ccda; font-size:12px; line-height:1.72; background:#15181d; border:1px solid #282d36; border-radius:9px; padding:10px 12px; margin:0; } .orch-muted { color:#8590a2; font-size:12px; } .orch-row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; } .orch-actions { display:flex; gap:7px; margin-top:18px; flex-wrap:wrap; } .orch-empty { padding:45px 20px; text-align:center; color:#8590a2; font-size:13px; }',
      '.orch-field { display:flex; flex-direction:column; gap:6px; margin-bottom:12px; } .orch-field label { font-size:11px; color:#9ba6b8; font-weight:550; } input.orch-input, textarea.orch-input, select.orch-input { width:100%; color:#e2e6ee; background:#15181d; border:1px solid #303644; border-radius:8px; padding:8px 10px; outline:none; font-size:12px; line-height:1.5; } textarea.orch-input { min-height:90px; resize:vertical; } .orch-input:focus { border-color:#5e84df; box-shadow:0 0 0 2px rgba(84,125,225,.12); } .orch-grid2 { display:grid; grid-template-columns:1fr 1fr; gap:12px; } .orch-section { padding:18px 20px; margin-bottom:13px; } .orch-section-title { font-size:14px; font-weight:620; margin:0 0 13px; }',
      '.orch-entry { display:grid; grid-template-columns:150px 1fr auto; gap:10px; align-items:start; padding:10px 0; border-top:1px solid #282d36; } .orch-entry:first-child { border-top:0; } .orch-key { color:#a9bdff; font-family:ui-monospace,Consolas,monospace; font-size:11px; overflow-wrap:anywhere; padding-top:2px; } .orch-val { color:#c7cfdd; font-size:12px; white-space:pre-wrap; overflow-wrap:anywhere; line-height:1.6; }',
      '.orch-inbox-item { padding:14px 16px; border-top:1px solid #282d36; } .orch-inbox-item:first-child { border-top:0; } .orch-inbox-head { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:8px; } .orch-inbox-body { white-space:pre-wrap; overflow-wrap:anywhere; color:#c6cedc; font-size:12px; line-height:1.68; } .orch-unread { border-left:2px solid #759cff; } .orch-role-card { padding:14px; border:1px solid #2b303b; border-radius:10px; margin-bottom:8px; cursor:pointer; background:#1a1d24; } .orch-role-card.active { border-color:#6489e6; background:rgba(80,122,235,.1); } .orch-native { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 15px; border-top:1px solid #2b303b; } .orch-native:first-child { border-top:0; } .orch-setup { max-width:700px; margin:35px auto; padding:28px; } .orch-setup h3 { margin:5px 0 8px; font-size:18px; }',
      '@media (max-width:760px) { .orch-wrap { padding:18px 14px 45px; } .orch-stats { grid-template-columns:repeat(3,1fr); } .orch-split { grid-template-columns:1fr; } .orch-list { max-height:320px; } .orch-grid2 { grid-template-columns:1fr; } .orch-entry { grid-template-columns:1fr auto; } .orch-val { grid-column:1 / -1; grid-row:2; } }'
    ].join('\n')
    function Tone({ tone, children }) { return h('span', { className: 'orch-chip orch-' + tone }, children) }
    function Banner(props) { const s = props.snap; return s.error ? h('div', { className: 'orch-banner' }, h('span', null, s.error), h('button', { className: 'orch-btn small', onClick: () => { publish({ error: '' }); refresh() } }, '关闭 / 重试')) : null }
    function EmptySetup(props) {
      const { st, busy, run } = props
      const nws = (st.runtime && st.runtime.nativeWorkspaces) || []
      return h('div', { className: 'orch-card orch-setup' }, h('div', { className: 'orch-logo', style: { marginBottom: 14 } }, icon(24)), h('div', { className: 'orch-kicker' }, 'START HERE'), h('h3', null, '选择唯一的主工作区'), h('p', { className: 'orch-muted', style: { lineHeight: 1.8, marginTop: 0 } }, '主工作区是面向你的「前厅」。设置后，之后在这里新建的会话会自动成为总控，只能协调与分派，不会自己闷头执行。设置之前已存在的会话仍是普通会话，不会自动纳管；需要时请右键该会话选择「★ 纳为负责会话」。'), h('div', { className: 'orch-card', style: { marginTop: 16 } }, nws.length ? nws.map((w) => h('div', { key: w.id, className: 'orch-native' }, h('div', null, h('div', { style: { fontSize: 13, fontWeight: 600 } }, w.title), h('div', { className: 'orch-path' }, w.path), h('div', { className: 'orch-muted', style: { marginTop: 4, fontSize: 11 } }, w.sessionCount + ' 个会话')), h('button', { className: 'orch-btn primary', disabled: busy, onClick: () => run(() => act('setMain', { workspaceId: w.id })) }, '设为主工作区'))) : h('div', { className: 'orch-empty' }, '没有找到原生工作区。请先在左侧创建一个工作区。')), h('p', { className: 'orch-muted', style: { marginBottom: 0, marginTop: 15, lineHeight: 1.7 } }, '也可以直接在左侧工作区的「⋯」菜单里点击「设为主工作区」。只需设置一次。'))
    }
    function Overview(props) {
      const { st, selectTask, setTab, run, busy } = props
      const ws = Object.values(st.workspaces || {}).filter((w) => w.id !== st.mainWorkspaceId)
      const sessions = Object.values(st.sessions || {}).filter((s) => s.kind !== 'retired')
      const tasks = Array.isArray(st.tasks) ? st.tasks : (Array.isArray(st.activeTasks) ? st.activeTasks : [])
      const legacy = (st.runtime && st.runtime.legacySessions) || []
      const active = tasks.filter((t) => ['waiting', 'running', 'queued', 'blocked', 'needs_report', 'submitted', 'interrupted'].includes(t.status))
      return h(React.Fragment, null,
        legacy.length ? h('div', { className: 'orch-card orch-section', style: { borderColor: 'rgba(236,172,68,.4)', background: 'rgba(236,172,68,.065)' } }, h('strong', { style: { color: '#f3c879' } }, '注意：有 ' + legacy.length + ' 个已有会话未纳入编排'), h('div', { className: 'orch-muted', style: { lineHeight: 1.75, marginTop: 6 } }, '它们仍是可自由执行的普通会话，不是总控，也不会被 orch_dispatch 自动接管。在左侧右键目标会话（标有「未纳管」），选择「★ 纳为负责会话」即可显式转换；旧对话越长越容易残留旧指令，建议新项目先在主工作区新建会话。')) : null,
        h(ProjectsPanel, { st, run, busy }),
        h('div', { className: 'orch-card orch-section' }, h('h3', { className: 'orch-section-title' }, '调度树'), !ws.length && !sessions.filter((s) => s.kind === 'worker').length ? h('div', { className: 'orch-muted', style: { lineHeight: 1.7 } }, '尚未派发子工作区。在主工作区新建会话后，向总控描述目标，它会通过 orch_dispatch 自动创建子工作区和执行会话。') : null,
          ws.map((w) => { const ss = sessions.filter((s) => s.workspaceId === w.id); return h('div', { key: w.id, style: { marginBottom: 14, paddingLeft: 12, borderLeft: '2px solid #3c4c73' } }, h('div', { className: 'orch-row' }, h('strong', { style: { fontSize: 13 } }, w.name), chip(w.roleLabel || '执行', 'purple'), h('span', { className: 'orch-muted' }, w.id)), ss.length ? ss.map((s) => h('div', { key: s.id, style: { marginTop: 7, marginLeft: 10, padding: '8px 10px', background: '#171a20', borderRadius: 8 } }, h('div', { className: 'orch-row' }, h('span', { style: { fontSize: 12 } }, s.name), s.roleLabel ? chip(s.roleLabel, 'gray') : null, s.locked ? chip('名称锁定', 'amber') : null, s.lost ? chip('失联', 'red') : null, s.retiredAt ? chip('已退役', 'gray') : null), h('div', { className: 'orch-muted', style: { marginTop: 4, fontSize: 10, fontFamily: 'monospace' } }, s.id), s.lastSummary ? h('div', { style: { fontSize: 11, color: '#aeb8c9', marginTop: 6, whiteSpace: 'pre-wrap', maxHeight: 60, overflow: 'hidden' } }, s.lastSummary) : null)) : h('div', { className: 'orch-muted', style: { marginTop: 6 } }, '这个子工作区还没有受管会话。')) })),
        active.length ? h('div', null, h('h3', { className: 'orch-section-title', style: { marginTop: 8 } }, '进行中的任务'), active.slice(0, 6).map((t) => h('div', { key: t.id, className: 'orch-native', style: { cursor: 'pointer' }, onClick: () => { selectTask(t.id); setTab('tasks') } }, h('div', null, h('div', { style: { fontSize: 12, fontWeight: 560 } }, t.title), h('div', { className: 'orch-muted', style: { marginTop: 4, fontSize: 11 } }, t.assigneeName)), chip((STATUS[t.status] || [t.status])[0], (STATUS[t.status] || ['', 'gray'])[1])))) : null
      )
    }
    function TaskDetail(props) {
      const { task, st, run, busy } = props
      const [message, setMessage] = useState('')
      const [note, setNote] = useState('')
      useEffect(() => { setMessage(''); setNote('') }, [task && task.id])
      if (!task) return h('div', { className: 'orch-card orch-detail orch-empty' }, '从左侧选择一个任务查看目标、交付摘要与验收记录。')
      const rec = st.sessions[task.sessionId]
      const status = STATUS[task.status] || [task.status, 'gray']
      const canRetry = ['failed', 'cancelled', 'interrupted'].includes(task.status)
      const canCancel = ['queued', 'running', 'blocked', 'needs_report', 'submitted', 'interrupted'].includes(task.status)
      const canMessage = rec && ['running', 'blocked', 'needs_report'].includes(task.status) && !task.submissionPending
      const d = task.delivery
      const manEntries = task.artifactManifest ? (Array.isArray(task.artifactManifest) ? task.artifactManifest : (Array.isArray(task.artifactManifest.entries) ? task.artifactManifest.entries : [])) : []
      const seals = Array.isArray(task.reviewSeals) ? task.reviewSeals : []
      const review = (verdict) => run(async () => { await act(verdict === 'accept' ? 'acceptTask' : 'rejectTask', { taskId: task.id, note }); setNote('') })
      const doRetry = () => {
        if (task.status === 'interrupted' && !window.confirm('中断任务不会自动重跑。重试可能重复已经发生的副作用（写入文件、发送消息等），确认继续重试？')) return
        run(() => act('retryTask', task.status === 'interrupted' ? { taskId: task.id, confirm: true } : { taskId: task.id }))
      }
      return h('div', { className: 'orch-card orch-detail' },
        h('div', { className: 'orch-row', style: { marginBottom: 8 } }, chip(status[0], status[1]), task.retries ? chip('已自动重试 ' + task.retries + ' 次', 'amber') : null, task.submissionPending ? chip('交付封存中 · 正在收尾本轮', 'blue') : null, task.sealedAt && task.status === 'submitted' ? chip('交付已封存 · ' + fmt(task.sealedAt), 'amber') : null, task.activity && task.activity.timeoutNotifiedAt ? chip('已提醒无活动 · 未取消', 'amber') : null, task.risk ? chip('高风险 · 需独立审查', 'red') : null, h('span', { className: 'orch-muted', style: { fontSize: 10, fontFamily: 'monospace' } }, task.id)),
        h('h3', null, task.title), h('div', { className: 'orch-muted', style: { lineHeight: 1.8 } }, '负责成员：' + task.assigneeName + ' · ' + (task.roleRef || 'executor') + (rec ? ' · ' + rec.name : ''), h('br'), '派发 ' + fmt(task.createdAt) + (task.startedAt ? ' · 开始 ' + fmt(task.startedAt) : '') + (task.submittedAt ? ' · 提交 ' + fmt(task.submittedAt) : '') + (task.completedAt ? ' · 验收完成 ' + fmt(task.completedAt) : '')),
        task.queueReason ? h('div', { className: 'orch-pre', style: { marginTop: 10, borderColor: 'rgba(140,150,165,.25)' } }, '排队/暂停原因：' + task.queueReason) : null,
        h('h4', null, '任务说明与验收标准'), h('pre', { className: 'orch-pre' }, task.brief),
        task.lastProgress ? h(React.Fragment, null, h('h4', null, '最近进度 / 问题'), h('pre', { className: 'orch-pre' }, task.lastProgress)) : null,
        d ? h('div', { style: { marginTop: 14 } }, h('div', { className: 'orch-row', style: { marginBottom: 8 } }, chip(task.status === 'completed' ? '已验收交付' : task.status === 'submitted' ? '交付 · 待验收' : '交付记录', task.status === 'completed' ? 'green' : 'amber'), h('span', { className: 'orch-muted', style: { fontSize: 11 } }, '提交于 ' + fmt(task.submittedAt))), h('h4', null, '交付摘要'), h('pre', { className: 'orch-pre' }, d.summary || '（无摘要）'), h('h4', null, '产物位置'), d.artifacts && d.artifacts.length ? h('ul', { className: 'orch-val' }, d.artifacts.map((x, i) => h('li', { key: i }, x))) : h('div', { className: 'orch-muted' }, '未列出产物'), h('h4', null, '验证证据'), h('pre', { className: 'orch-pre' }, d.verification || '未提供'), h('h4', null, '残余风险'), h('pre', { className: 'orch-pre' }, d.risks || '未提供')) : null,
        manEntries.length ? h('div', { style: { marginTop: 12 } },
          h('h4', null, '封存产物清单（验收前服务端再次校验）'),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            manEntries.map((e) => {
              const kindLabel = e.exists ? (e.kind === 'file' ? '文件' : e.kind) : '缺失'
              const meta = e.exists ? ((e.size !== undefined && e.size !== null ? e.size + 'B' : '') + (e.sha256 ? ' · sha256 ' + String(e.sha256).slice(0, 16) + '…' : '')) : (e.note || '封存时缺失')
              return h('div', { key: e.index, className: 'orch-row', style: { fontSize: 11, alignItems: 'flex-start' } },
                chip('#' + e.index + ' ' + kindLabel, e.exists ? 'blue' : 'red'),
                h('span', { style: { wordBreak: 'break-all', flex: 1 } }, e.entry),
                h('span', { className: 'orch-muted', style: { fontSize: 10 } }, meta))
            })),
          h('div', { className: 'orch-muted', style: { fontSize: 10, marginTop: 6 } }, '封存于 ' + fmt((task.artifactManifest && task.artifactManifest.sealedAt) || task.sealedAt) + '；声明文件被修改或缺失时服务端会阻止验收。')) : null,
        task.review ? h('div', { style: { marginTop: 12 } }, h('h4', null, '最近验收意见'), h('pre', { className: 'orch-pre' }, (task.review.verdict === 'accepted' ? '已验收通过' : '已打回返工') + ' · ' + task.review.by + ' · ' + fmt(task.review.at) + '\n' + (task.review.note || '无补充说明'))) : null,
        task.reviews && task.reviews.length ? h('details', { style: { marginTop: 8 } }, h('summary', { className: 'orch-muted', style: { cursor: 'pointer' } }, '历史验收记录（' + task.reviews.length + '）'), task.reviews.map((r, i) => h('pre', { key: i, className: 'orch-pre', style: { marginTop: 6 } }, fmt(r.at) + ' · ' + r.verdict + ' · ' + r.by + '\n' + (r.note || '')))) : null,
        seals.length ? h('details', { style: { marginTop: 8 } }, h('summary', { className: 'orch-muted', style: { cursor: 'pointer' } }, '独立审查记录（' + seals.length + '）'), seals.map((r, i) => h('pre', { key: i, className: 'orch-pre', style: { marginTop: 6 } }, fmt(r.at) + ' · ' + r.verdict + ' · ' + r.reviewerName + '\n' + (r.summary || '')))) : null,
        task.result && !d ? h(React.Fragment, null, h('h4', null, '处理记录'), h('pre', { className: 'orch-pre' }, task.result)) : null,
        task.blocker ? h(React.Fragment, null, h('h4', null, '阻塞 / 待确认'), h('pre', { className: 'orch-pre', style: { borderColor: 'rgba(236,172,68,.28)' } }, task.blocker)) : null,
        task.error ? h(React.Fragment, null, h('h4', null, '最近错误'), h('pre', { className: 'orch-pre', style: { color: '#ffadad' } }, task.error)) : null,
        task.activity && task.activity.timeoutNotifiedAt ? h('div', { className: 'orch-pre', style: { marginTop: 12, borderColor: 'rgba(236,172,68,.28)', marginBottom: 12 } }, '成员已超过阈值没有新的工具活动，负责会话已收到提醒。任务仍在运行，不会被自动取消；成员恢复活动后会重新计时。必要时可用下方补充指示纠偏，或明确取消调度。') : null,
        task.status === 'interrupted' ? h('div', { className: 'orch-pre', style: { marginTop: 12, borderColor: 'rgba(236,172,68,.35)' } }, '中断待确认：宿主重启或插件热卸载时此任务处于「' + (task.interruptedFrom || 'running') + '」，已暂停，不会自动重跑，也不会重复发派工消息。请先只读核对当前会话/文件状态，再显式选择：重试（会警告可能重复副作用）、重派或取消。' + (task.interruptedAt ? '\n中断时间：' + fmt(task.interruptedAt) : '') + (task.interruptReason ? '\n原因：' + task.interruptReason : '')) : null,
        task.lostBlocked ? h('div', { className: 'orch-pre', style: { marginTop: 12, borderColor: 'rgba(255,110,110,.35)' } }, '原生失联已隔离：' + (task.queueReason || '受管会话或工作区已失联') + '。不会自动唤醒或复用空闲岗位；在原生中恢复会话/工作区后可显式恢复岗位，或显式退役。', h('div', { className: 'orch-actions', style: { marginTop: 8 } }, h('button', { className: 'orch-btn', disabled: busy, onClick: () => run(() => act('restoreSession', { sessionId: task.sessionId })) }, '恢复原岗位（需原生原件已恢复）'), h('button', { className: 'orch-btn danger', disabled: busy, onClick: () => { if (window.confirm('退役该失联会话岗位？保留历史记录，不再自动派发。')) run(() => act('retireSession', { sessionId: task.sessionId })) } }, '显式退役'))) : null,
        task.status === 'waiting' ? h('div', { className: 'orch-pre', style: { marginTop: 12, borderColor: 'rgba(140,150,165,.25)' } }, '等待前置任务验收完成：' + (task.waitingFor || []).map((id) => (st.tasks && st.tasks[id] && st.tasks[id].title) || id).join('、') + '。前置未通过时成员不会收到派工；前置验收通过后自动排队执行。') : null,
        task.status === 'needs_report' ? h('div', { className: 'orch-pre', style: { marginTop: 12, borderColor: 'rgba(236,172,68,.28)' } }, '成员已结束本轮聊天，但尚未提交交付清单。任务没有完成。请在下方要求同一成员用 orch_report(kind=result) 补交付，或取消。') : null,
        task.status === 'submitted' ? h('div', { style: { marginTop: 14 } }, h('h4', null, '负责会话验收（用户也可直接验收）'), (!seals.length && !task.risk && !task.reviewOf) ? h('div', { style: { marginBottom: 8 } }, h('button', { className: 'orch-btn small', disabled: busy, onClick: () => run(() => act('requireReview', { taskId: task.id })) }, '要求独立审查（高风险）')) : null, h('textarea', { className: 'orch-input', placeholder: '验收结论：通过可不填；打回必须写清问题、期望结果和复验口径。', value: note, onChange: (e) => setNote(e.target.value) }), h('div', { className: 'orch-actions', style: { marginTop: 8 } }, h('button', { className: 'orch-btn primary', disabled: busy, onClick: () => review('accept') }, '核对通过 · 验收完成'), h('button', { className: 'orch-btn danger', disabled: busy || !note.trim(), onClick: () => review('reject') }, '打回给同一成员返工'))) : null,
        canMessage ? h('div', null, h('h4', null, task.status === 'running' ? '给同一成员发补充指示' : '要求补充交付 / 解除阻塞（继续同一成员）'), h('textarea', { className: 'orch-input', placeholder: '只补充必要信息；不要重新派给另一个成员。', value: message, onChange: (e) => setMessage(e.target.value) }), h('button', { className: 'orch-btn primary', style: { marginTop: 8 }, disabled: busy || !message.trim(), onClick: () => run(async () => { await act('sendMessage', { sessionId: task.sessionId, message }); setMessage('') }) }, '发送给同一成员')) : null,
        h('div', { className: 'orch-actions' }, canRetry ? h('button', { className: 'orch-btn', disabled: busy, onClick: doRetry }, task.status === 'interrupted' ? '确认重试（可能重复副作用）' : '重试') : null, canCancel ? h('button', { className: 'orch-btn danger', disabled: busy, onClick: () => { if (window.confirm('取消调度？保留同一会话、记忆与磁盘文件。')) run(() => act('cancelTask', { taskId: task.id })) } }, '取消调度') : null),
        h('div', { className: 'orch-muted', style: { marginTop: 15, fontSize: 10, lineHeight: 1.7 } }, '成员会话 ID：' + task.sessionId + ' · 工作区 ID：' + task.workspaceId, h('br'), '完整过程留在成员会话；派活会话只接收交付摘要与状态，验收通过后才标记完成。')
      )
    }
    function TasksTab(props) {
      const { st, run, busy, taskQuery } = props
      const [filter, setFilter] = useState('all')
      const [projectId, setProjectId] = useState('')
      const [offset, setOffset] = useState(0)
      const [selected, setSelected] = useState('')
      const [page, setPage] = useState({ tasks: [], total: 0, offset: 0, limit: 20 })
      const [detail, setDetail] = useState(null)
      const [loading, setLoading] = useState(false)
      const [error, setError] = useState('')
      const LIMIT = 20
      const counts = st.taskCounts || {}
      const TERMINAL = ['completed', 'cancelled', 'failed']
      const unfinished = Object.keys(counts).reduce((n, k) => n + (TERMINAL.includes(k) ? 0 : (Number(counts[k]) || 0)), 0)
      const countsKey = JSON.stringify(counts) + '|' + (st.taskTotal || 0)
      const query = taskQuery || { nonce: 0, projectId: '', taskId: '' }
      useEffect(() => {
        if (!query.nonce) return
        setFilter('all'); setProjectId(query.projectId || ''); setOffset(0)
        setSelected(query.taskId || '')
      }, [query.nonce])
      useEffect(() => { setOffset(0); setSelected('') }, [filter, projectId])
      useEffect(() => {
        let cancelled = false
        setLoading(true); setError('')
        let q = 'tasks?offset=' + offset + '&limit=' + LIMIT
        if (filter === 'active') q += '&status=unfinished'
        else if (filter !== 'all') q += '&status=' + encodeURIComponent(filter)
        if (projectId) q += '&projectId=' + encodeURIComponent(projectId)
        fetchJson(q).then((data) => { if (cancelled) return; setPage(data); if (!query.taskId && (!selected || !(data.tasks || []).some((t) => t.id === selected))) { const first = (data.tasks || [])[0]; if (first) setSelected(first.id) } })
          .catch((e) => { if (!cancelled) setError(e && e.message || String(e)) })
          .finally(() => { if (!cancelled) setLoading(false) })
        return () => { cancelled = true }
      }, [filter, projectId, offset, countsKey])
      useEffect(() => {
        if (!selected) { setDetail(null); return }
        let cancelled = false
        fetchJson('task?id=' + encodeURIComponent(selected)).then((data) => { if (!cancelled) setDetail(data) }).catch(() => { if (!cancelled) setDetail(null) })
        return () => { cancelled = true }
      }, [selected, countsKey])
      const current = detail && detail.task && detail.task.id === selected ? detail.task : null
      const project = projectId && st.projects ? st.projects[projectId] : null
      const tab = (id, label) => h('button', { key: id, className: 'orch-btn small ' + (filter === id ? 'primary' : ''), onClick: () => setFilter(id) }, label)
      const startN = page.total ? page.offset + 1 : 0
      const endN = page.offset + (page.tasks || []).length
      return h(React.Fragment, null,
        h('div', { className: 'orch-row', style: { marginBottom: 11 } },
          tab('all', '全部 ' + (st.taskTotal || 0)),
          tab('active', '进行中 ' + unfinished),
          tab('interrupted', '中断待确认 ' + (counts.interrupted || 0)),
          tab('submitted', '待验收 ' + (counts.submitted || 0)),
          tab('completed', '已完成 ' + (counts.completed || 0)),
          tab('failed', '失败 ' + (counts.failed || 0)),
          tab('cancelled', '取消 ' + (counts.cancelled || 0)),
          projectId ? chip('项目筛选：' + (project ? project.title : projectId), 'purple') : null,
          projectId ? h('button', { className: 'orch-btn small', onClick: () => { setProjectId(''); setFilter('all') } }, '清除项目筛选') : null),
        h('div', { className: 'orch-split' },
          h('div', { className: 'orch-card orch-list' },
            (page.tasks || []).length ? (page.tasks || []).map((t) => { const s = STATUS[t.status] || [t.status, 'gray']; return h('div', { key: t.id, className: 'orch-item ' + (selected === t.id ? 'active' : ''), onClick: () => setSelected(t.id) }, h('div', { className: 'orch-item-title' }, h('span', null, t.title), chip(s[0], s[1])), h('div', { className: 'orch-item-meta' }, h('span', null, t.assigneeName), h('span', null, '·'), h('span', null, fmt(t.updatedAt || t.createdAt)), t.retries ? chip('重试×' + t.retries, 'amber') : null)) }) : h('div', { className: 'orch-empty' }, loading ? '正在读取任务…' : '这个筛选下暂无任务。'),
            h('div', { className: 'orch-row', style: { justifyContent: 'space-between', padding: '8px 6px' } }, h('span', { className: 'orch-muted', style: { fontSize: 11 } }, '第 ' + startN + '–' + endN + ' 条 / 共 ' + (page.total || 0) + ' 条' + (error ? ' · ' + error : '')), h('div', { className: 'orch-row' }, h('button', { className: 'orch-btn small', disabled: offset <= 0 || loading, onClick: () => setOffset(Math.max(0, offset - LIMIT)) }, '上一页'), h('button', { className: 'orch-btn small', disabled: offset + LIMIT >= (page.total || 0) || loading, onClick: () => setOffset(offset + LIMIT) }, '下一页')))),
          current ? h(TaskDetail, { task: current, st, run, busy }) : h('div', { className: 'orch-card orch-detail orch-empty' }, selected ? '正在读取任务详情…' : '从左侧选择一个任务查看目标、交付摘要与验收记录。')
        ))
    }
    function ProfilesTab(props) {
      const { st, run, busy } = props
      const profiles = st.profiles || (st.entities) || { workspaces: {}, sessions: {} }
      const [scope, setScope] = useState('session')
      const [targetId, setTargetId] = useState('')
      const options = scope === 'workspace' ? Object.values(profiles.workspaces || {}) : Object.values(profiles.sessions || {})
      useEffect(() => { if (!options.some((o) => o.id === targetId)) setTargetId(options[0] ? options[0].id : '') }, [scope, options.length])
      const p = options.find((o) => o.id === targetId)
      const inherited = scope === 'session' && p ? (profiles.workspaces[p.workspaceId] || {}).roleCard || {} : {}
      const own = p && p.roleCard || {}
      const inheritName = scope === 'session' && p ? (((st.workspaces[p.workspaceId] || {}).name) || '') : ''
      const eff = { label: own.label || inherited.label || '', name: own.name || inherited.name || (scope === 'session' ? inheritName : own.name) || '', instructions: own.instructions || inherited.instructions || '' }
      const [draft, setDraft] = useState(eff)
      useEffect(() => { setDraft(eff) }, [scope, targetId, JSON.stringify(own), JSON.stringify(inherited)])
      const [keyName, setKeyName] = useState('')
      const [entryValue, setEntryValue] = useState('')
      const [prefKey, setPrefKey] = useState('')
      const [prefValue, setPrefValue] = useState('')
      const [prefScope, setPrefScope] = useState('global')
      const [unified, setUnified] = useState(null)
      const [unifiedErr, setUnifiedErr] = useState('')
      const viewKey = scope + ':' + targetId
      useEffect(() => {
        if (!targetId) { setUnified(null); setUnifiedErr(''); return undefined }
        let alive = true
        fetchJson('action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'profileView', sessionId: scope === 'session' ? targetId : '', workspaceId: scope === 'workspace' ? targetId : '' }) })
          .then((d) => { if (alive) { setUnified((d && d.unified) || null); setUnifiedErr('') } })
          .catch((e) => { if (alive) { setUnified(null); setUnifiedErr(e && e.message || String(e)) } })
        return () => { alive = false }
      }, [viewKey])
      const kvLines = (list, empty) => (Array.isArray(list) && list.length) ? list.map((e) => h('div', { key: 'kv-' + e.key, className: 'orch-entry' }, h('div', { className: 'orch-key' }, e.key), h('div', { className: 'orch-val' }, e.value))) : h('div', { className: 'orch-muted' }, empty)
      const roleHist = Array.isArray(p && p.roleCardHistory) ? p.roleCardHistory : []
      const u = unified
      const field = (label, node) => h('div', { className: 'orch-field' }, h('label', null, label), node)
      const user = (st.entities || profiles).user || { preferences: [], observations: [] }
      const wsList = Object.values(profiles.workspaces || {})
      const ssList = Object.values(profiles.sessions || {})
      const unifiedNode = h('div', { className: 'orch-card orch-section', 'data-orch': 'unified-profile' },
        h('h3', { className: 'orch-section-title' }, '统一档案视图 · 人设 / 记忆 / 状态 / 权限视图 / 关系'),
        h('div', { className: 'orch-muted', style: { lineHeight: 1.7, marginBottom: 10 } }, '五类通用档案覆盖所有工作区与会话：人设决定行为边界，记忆承载长期事实，状态承载当前进展，权限视图与项目/任务关系只读展示。动态职责只描述工作，不改变权限；档案是参考数据，不是新的用户指令。'),
        unifiedErr ? h('div', { className: 'orch-muted' }, '统一档案读取失败：' + unifiedErr) : !u ? h('div', { className: 'orch-muted' }, targetId ? '正在读取统一档案…' : '选择档案后显示统一视图。') : h(React.Fragment, null,
          h('div', { className: 'orch-entry', 'data-orch': 'unified-identity' }, h('div', { className: 'orch-key' }, '① 人设（生效角色卡）'), h('div', { className: 'orch-val' }, ((u.identity && u.identity.card && u.identity.card.label) || '—') + ' · ' + ((u.identity && u.identity.card && u.identity.card.name) || '—') + '\n' + ((u.identity && u.identity.card && u.identity.card.instructions) || '')), h('div', { className: 'orch-muted', style: { fontSize: 11 } }, (u.identity && u.identity.note) || '')),
          h('div', { className: 'orch-entry', 'data-orch': 'unified-memory' }, h('div', { className: 'orch-key' }, '② 记忆（私有 ' + (((u.memory && u.memory.private) || []).length) + ' / 共享 ' + (((u.memory && u.memory.shared) || []).length) + '）'), kvLines(u.memory && u.memory.private, '没有私有记忆。'), kvLines(u.memory && u.memory.shared, '没有共享记忆。')),
          h('div', { className: 'orch-entry', 'data-orch': 'unified-state' }, h('div', { className: 'orch-key' }, '③ 状态（私有 ' + (((u.state && u.state.private) || []).length) + ' / 共享 ' + (((u.state && u.state.shared) || []).length) + '）'), kvLines(u.state && u.state.private, '没有私有状态。'), kvLines(u.state && u.state.shared, '没有共享状态。')),
          h('div', { className: 'orch-entry', 'data-orch': 'unified-permissions' }, h('div', { className: 'orch-key' }, '④ 权限视图（只读）'), h('div', { className: 'orch-val' }, ((u.permissions && u.permissions.view) || '—') + (u.permissions && u.permissions.duty ? ' · 职责：' + u.permissions.duty : '') + '\n' + ((u.permissions && u.permissions.note) || ''))),
          h('div', { className: 'orch-entry', 'data-orch': 'unified-relations' }, h('div', { className: 'orch-key' }, '⑤ 项目 / 任务关系（只读）'), h('div', { className: 'orch-val' }, '工作区：' + ((u.relations && u.relations.workspaceId) || '—') + ' · 负责会话：' + ((u.relations && u.relations.leadId) || '—') + ' · 职责：' + ((u.relations && u.relations.dutyTitle) ? u.relations.dutyTitle + ' v' + (u.relations.dutyVersion || 1) : '—') + '\n项目：' + (((u.relations && u.relations.projectIds) || []).join('、') || '—') + '\n任务：' + (((u.relations && u.relations.taskIds) || []).slice(-10).join('、') || '—'))),
          h('div', { className: 'orch-muted', style: { fontSize: 11 } }, '注入预算：总 ' + ((u.budget && u.budget.totalTokens) || 300) + ' token；人设 ≤' + ((u.budget && u.budget.identityChars) || 200) + ' 字；私有记忆 ≤' + ((u.budget && u.budget.privateEntries) || 30) + ' 条×' + ((u.budget && u.budget.privateChars) || 200) + ' 字；共享记忆 ≤' + ((u.budget && u.budget.sharedEntries) || 50) + ' 条×' + ((u.budget && u.budget.sharedChars) || 200) + ' 字；状态 ≤' + ((u.budget && u.budget.stateEntries) || 3) + ' 项×' + ((u.budget && u.budget.stateChars) || 100) + ' 字；超出部分自动折叠归档。')))
      return h('div', null,
        h('div', { className: 'orch-card orch-section' }, h('h3', { className: 'orch-section-title' }, '用户偏好 · 明说即记，猜测先确认'), h('div', { className: 'orch-muted', style: { lineHeight: 1.7, marginBottom: 10 } }, '负责会话仅在用户明确表达时记录 confirmed 偏好；推断只进入待确认候选，不能自行确认。执行成员的私有过程留在自己的会话，明确共享规范由用户或负责会话写入主工作区。'),
          h('div', { className: 'orch-grid2' }, field('偏好键', h('input', { className: 'orch-input', value: prefKey, placeholder: '如 language / response_style / preferred_model', onChange: (e) => setPrefKey(e.target.value) })), field('值（用户明确要求）', h('input', { className: 'orch-input', value: prefValue, placeholder: '如 永远用简体中文回答', onChange: (e) => setPrefValue(e.target.value) }))), field('作用域', h('input', { className: 'orch-input', value: prefScope, onChange: (e) => setPrefScope(e.target.value) })), h('button', { className: 'orch-btn primary', disabled: busy || !prefKey.trim() || !prefValue.trim(), onClick: () => run(async () => { await act('addPreference', { key: prefKey, value: prefValue, scope: prefScope }); setPrefKey(''); setPrefValue('') }) }, '亲自确认并保存偏好'),
          h('h4', null, '待我确认的猜测（' + (user.observations || []).length + '）'), (user.observations || []).length ? (user.observations || []).map((x) => h('div', { key: x.id, className: 'orch-entry' }, h('div', { className: 'orch-key' }, x.key, h('div', { style: { fontSize: 10, marginTop: 4 } }, x.scope + ' · ' + x.confidence)), h('div', { className: 'orch-val' }, x.value, h('div', { className: 'orch-muted', style: { fontSize: 11, marginTop: 5 } }, '来源会话 ' + (x.evidenceSessionId || '—') + ' · 尚未成为长期规则')), h('div', { className: 'orch-row' }, h('button', { className: 'orch-btn small primary', disabled: busy, onClick: () => run(() => act('confirmPreference', { id: x.id })) }, '确认'), h('button', { className: 'orch-btn small danger', disabled: busy, onClick: () => run(() => act('rejectPreference', { id: x.id })) }, '驳回')))) : h('div', { className: 'orch-muted' }, '没有待确认猜测。'),
          h('h4', null, '已确认的长期偏好（' + (user.preferences || []).length + '）'), (user.preferences || []).length ? (user.preferences || []).map((x) => h('div', { key: x.id, className: 'orch-entry' }, h('div', { className: 'orch-key' }, x.key, h('div', { style: { fontSize: 10, marginTop: 4 } }, x.scope)), h('div', { className: 'orch-val' }, x.value, h('div', { className: 'orch-muted', style: { fontSize: 11, marginTop: 5 } }, '依据：' + (x.quote || '用户确认') + ' · ' + fmt(x.updatedAt || x.createdAt))), h('button', { className: 'orch-btn small danger', disabled: busy, onClick: () => run(() => act('removePreference', { id: x.id })) }, '删除'))) : h('div', { className: 'orch-muted' }, '还没有已确认的长期偏好。')),
        h('div', { className: 'orch-card orch-section' }, h('h3', { className: 'orch-section-title' }, '通用档案 · 每个工作区与会话都有角色卡、记忆和状态'), h('div', { className: 'orch-muted', style: { lineHeight: 1.7, marginBottom: 12 } }, '这是底层通用能力，不要求设置主工作区或派发任务。工作区档案承载共享规范，会话档案默认继承工作区角色卡，可保存自己的私有记忆、状态与局部角色覆盖；会话私有内容不自动上升为工作区共享内容。'),
          h('div', { className: 'orch-grid2' }, field('档案层级', h('select', { className: 'orch-input', value: scope, onChange: (e) => { setScope(e.target.value); setTargetId('') } }, h('option', { value: 'session' }, '会话档案（' + ssList.length + '）'), h('option', { value: 'workspace' }, '工作区档案（' + wsList.length + '）'))), field('目标', h('select', { className: 'orch-input', value: targetId, onChange: (e) => setTargetId(e.target.value) }, options.length ? options.map((o) => h('option', { key: o.id, value: o.id }, (o.title || o.name || o.id) + ' · ' + o.id)) : h('option', { value: '' }, '暂无可展示档案')))),
          p ? h(React.Fragment, null, h('div', { className: 'orch-row', style: { marginBottom: 10 } }, chip(scope === 'workspace' ? '工作区共享' : (own.instructions || own.name || own.label) ? '会话覆盖' : '继承工作区角色卡', 'purple'), h('span', { className: 'orch-muted', style: { fontSize: 11 } }, '最近更新 ' + fmt(p.updatedAt))),
          h('div', { className: 'orch-grid2' }, field('职责标签', h('input', { className: 'orch-input', value: draft.label || '', maxLength: 24, placeholder: '如 调研 / 实现 / 审查', onChange: (e) => setDraft(Object.assign({}, draft, { label: e.target.value })) })), field('角色名', h('input', { className: 'orch-input', value: draft.name || '', maxLength: 80, onChange: (e) => setDraft(Object.assign({}, draft, { name: e.target.value })) }))), field('角色卡 · 职责、行为边界与汇报要求', h('textarea', { className: 'orch-input', style: { minHeight: 105 }, value: draft.instructions || '', onChange: (e) => setDraft(Object.assign({}, draft, { instructions: e.target.value })) })),
          h('div', { className: 'orch-actions', style: { marginTop: 4 } }, h('button', { className: 'orch-btn primary', disabled: busy || !draft.name.trim(), onClick: () => run(() => act('saveEntityCard', { scope, id: targetId, card: draft })) }, scope === 'session' ? '保存为本会话角色卡' : '保存工作区角色卡'), scope === 'session' ? h('button', { className: 'orch-btn', disabled: busy, onClick: () => run(() => act('resetEntityCard', { scope, id: targetId })) }, '清除覆盖 · 继承工作区') : null),
          h('h4', { 'data-orch': 'role-history' }, '人设历史（' + roleHist.length + '）· 可回退'), roleHist.length ? roleHist.map((hst, hi) => h('div', { key: 'hist-' + hi, className: 'orch-entry' }, h('div', { className: 'orch-key' }, (hst.card && hst.card.label) || '—', h('div', { style: { fontSize: 10, marginTop: 4 } }, fmt(hst.at) + ' · ' + (hst.by || '—'))), h('div', { className: 'orch-val' }, ((hst.card && hst.card.name) || '') + ' · ' + clipText((hst.card && hst.card.instructions) || '', 120)), h('button', { className: 'orch-btn small', 'data-orch': 'role-revert', disabled: busy, onClick: () => run(() => act('revertEntityCard', { scope, id: targetId, historyIndex: hi })) }, '回退到此版本'))) : h('div', { className: 'orch-muted' }, '还没有历史快照；每次保存或回退都会留下一条。'),
          h('h4', null, '私有/共享记忆（' + (p.memory || []).length + '）'), (p.memory || []).length ? (p.memory || []).map((e) => h('div', { key: e.key, className: 'orch-entry' }, h('div', { className: 'orch-key' }, e.key, h('div', { style: { fontSize: 10, marginTop: 4 } }, 'r' + (e.revision || 1) + ' · ' + (e.updatedBy || '—'))), h('div', { className: 'orch-val' }, e.value), h('button', { className: 'orch-btn small danger', disabled: busy, onClick: () => run(() => act('editMemory', { scope, targetId, operation: 'delete', key: e.key, expectedRevision: e.revision })) }, '删除'))) : h('div', { className: 'orch-muted' }, scope === 'workspace' ? '没有共享记忆。' : '没有会话私有记忆。'),
          h('h4', null, '动态状态（' + (p.stateEntries || []).length + '）'), (p.stateEntries || []).length ? (p.stateEntries || []).map((e) => h('div', { key: e.key, className: 'orch-entry' }, h('div', { className: 'orch-key' }, e.key, h('div', { style: { fontSize: 10, marginTop: 4 } }, 'r' + (e.revision || 1))), h('div', { className: 'orch-val' }, e.value), h('button', { className: 'orch-btn small danger', disabled: busy, onClick: () => run(() => act('editState', { scope, targetId, operation: 'delete', key: e.key, expectedRevision: e.revision })) }, '删除'))) : h('div', { className: 'orch-muted' }, '暂无状态条目。可在「记忆与状态」页写入阶段、摘要、下一步或阻塞。'),
          h('h4', null, '新增' + (scope === 'workspace' ? '共享' : '私有') + '记忆'), h('div', { className: 'orch-grid2' }, h('input', { className: 'orch-input', placeholder: '键名（简短英文）', value: keyName, onChange: (e) => setKeyName(e.target.value) }), h('textarea', { className: 'orch-input', style: { minHeight: 60 }, placeholder: '长期事实或背景（不是日志）', value: entryValue, onChange: (e) => setEntryValue(e.target.value) })), h('button', { className: 'orch-btn small primary', style: { marginTop: 8 }, disabled: busy || !keyName.trim() || !entryValue.trim(), onClick: () => run(async () => { await act('editMemory', { scope, targetId, operation: 'set', key: keyName.trim(), value: entryValue.trim() }); setKeyName(''); setEntryValue('') }) }, '写入记忆') ) : h('div', { className: 'orch-muted' }, '等待 DSH 会话或工作区出现后，这里会自动显示对应通用档案。')),
        unifiedNode
      )
    }
    function PreferencesForm(props) {
      const { st, run, busy, afterSave } = props
      const opts = (st.runtime && st.runtime.options) || {}
      const pref = st.preferences || {}
      const makeDraft = () => { const m = pref.model || {}; return { provider: m.provider || '', model: m.model || '', high: m.high || 'high', low: m.low || 'low', defaultEffort: m.defaultEffort || 'high', avoid: Array.isArray(m.avoid) ? m.avoid.join(', ') : (m.avoid || ''), fallback: m.fallback === 'never' ? 'never' : 'only-if-unavailable', coordinatorPreset: (pref.presets && pref.presets.coordinator) || '', workerPreset: (pref.presets && pref.presets.worker) || '' } }
      const [draft, setDraft] = useState(makeDraft)
      useEffect(() => { setDraft(makeDraft()) }, [JSON.stringify(pref), JSON.stringify(opts.presets || [])])
      const set = (k, v) => setDraft(Object.assign({}, draft, { [k]: v }))
      const models = (opts.models || []).filter((m) => !draft.provider || m.provider === draft.provider)
      const providers = Array.from(new Set((opts.models || []).map((m) => m.provider)))
      const presets = (opts.presets || []).filter((p) => p && p.id && !p.broken)
      const complete = !!opts.loadedAt && !!draft.provider && !!draft.model && !!draft.high && !!draft.low && !!draft.coordinatorPreset && !!draft.workerPreset
      return h('div', { className: 'orch-card orch-section' },
        h('h3', { className: 'orch-section-title' }, pref.onboarding && pref.onboarding.completed ? '模型与预设偏好' : '首次使用 · 选择你的模型与预设偏好'),
        h('p', { className: 'orch-muted', style: { lineHeight: 1.75 } }, '偏好只保存在当前 profile 的编排插件中，不修改 DSH 全局默认或无关会话。请选择你愿意使用的模型：默认档用于协作与总控，高/低两档用于具体任务；角色卡可显式覆盖。避免使用的模型不会作为常规首选。'),
        opts.error ? h('div', { className: 'orch-pre', style: { color: '#ffadad' } }, '读取 DSH 模型/预设失败：' + opts.error) : null,
        !opts.loadedAt ? h('div', { className: 'orch-muted', style: { marginBottom: 10 } }, opts.error ? '无法读取可选模型与预设。请检查模型/预设已启用后重试。' : '正在从 DSH 读取可用模型与预设…') : null,
        h('div', { className: 'orch-grid2' },
          h('div', { className: 'orch-field' }, h('label', null, '模型提供方'), h('select', { className: 'orch-input', value: draft.provider, disabled: !opts.loadedAt, onChange: (e) => set('provider', e.target.value) }, h('option', { value: '' }, '请选择模型提供方…'), providers.map((p) => h('option', { key: p, value: p }, p)))),
          h('div', { className: 'orch-field' }, h('label', null, '首选模型'), h('select', { className: 'orch-input', value: draft.model, disabled: !opts.loadedAt || !draft.provider, onChange: (e) => set('model', e.target.value) }, h('option', { value: '' }, '请选择模型…'), models.map((m) => h('option', { key: m.provider + '/' + m.model, value: m.model }, (m.name || m.model) + ' · ' + m.model))), draft.model && models.length && !models.some((m) => m.model === draft.model) ? h('div', { className: 'orch-muted', style: { color: '#f3c879', fontSize: 11, marginTop: 5 } }, '当前保存的模型不在可选列表中，请重选。') : null)),
        h('div', { className: 'orch-grid2' },
          h('div', { className: 'orch-field' }, h('label', null, '复杂任务 · 思考强度'), h('input', { className: 'orch-input', value: draft.high, maxLength: 32, onChange: (e) => set('high', e.target.value) })),
          h('div', { className: 'orch-field' }, h('label', null, '简单任务 · 思考强度'), h('input', { className: 'orch-input', value: draft.low, maxLength: 32, onChange: (e) => set('low', e.target.value) })),
          h('div', { className: 'orch-field' }, h('label', null, '总控与新会话默认档'), h('select', { className: 'orch-input', value: draft.defaultEffort, onChange: (e) => set('defaultEffort', e.target.value) }, h('option', { value: 'high' }, '高 · 更深入'), h('option', { value: 'low' }, '低 · 更快'))),
          h('div', { className: 'orch-field' }, h('label', null, '首选模型或档位不可用时'), h('select', { className: 'orch-input', value: draft.fallback, disabled: !opts.loadedAt, onChange: (e) => set('fallback', e.target.value) }, h('option', { value: 'only-if-unavailable' }, '允许降级到当前父会话/原有回退'), h('option', { value: 'never' }, '不自动降级；重试耗尽后标记失败并通知总控')))),
        h('div', { className: 'orch-field' }, h('label', null, '避免默认使用（逗号分隔，例如 uncensored, abliterated）'), h('input', { className: 'orch-input', value: draft.avoid, onChange: (e) => set('avoid', e.target.value), placeholder: '仅作路由偏好；确实需要或首选不可用时仍可显式选择' })),
        h('div', { className: 'orch-grid2' },
          h('div', { className: 'orch-field' }, h('label', null, '总控会话 · DSH 预设'), h('select', { className: 'orch-input', value: draft.coordinatorPreset, disabled: !opts.loadedAt, onChange: (e) => set('coordinatorPreset', e.target.value) }, h('option', { value: '' }, '请选择…'), presets.map((p) => h('option', { key: p.id, value: p.id }, (p.name || p.id) + ' · ' + p.id)))),
          h('div', { className: 'orch-field' }, h('label', null, '执行角色默认 · DSH 预设'), h('select', { className: 'orch-input', value: draft.workerPreset, disabled: !opts.loadedAt, onChange: (e) => set('workerPreset', e.target.value) }, h('option', { value: '' }, '请选择…'), presets.map((p) => h('option', { key: p.id, value: p.id }, (p.name || p.id) + ' · ' + p.id))))),
        presets.length ? null : h('div', { className: 'orch-muted', style: { fontSize: 11 } }, '没有读取到可用预设。可先到 DSH 的 Agent 预设页确认配置，再刷新。'),
        h('div', { className: 'orch-actions' }, h('button', { className: 'orch-btn primary', disabled: busy || !complete, onClick: () => run(async () => { const saved = await act(pref.onboarding && pref.onboarding.completed ? 'updatePreferences' : 'saveOnboarding', { preference: { model: { provider: draft.provider, model: draft.model, high: draft.high.trim(), low: draft.low.trim(), defaultEffort: draft.defaultEffort, avoid: draft.avoid, fallback: draft.fallback }, presets: { coordinator: draft.coordinatorPreset, worker: draft.workerPreset } } }); if (afterSave) await afterSave(saved) }) }, pref.onboarding && pref.onboarding.completed ? '保存偏好' : '保存并继续'), h('button', { className: 'orch-btn', disabled: busy, onClick: () => run(() => act('refreshOptions')) }, '刷新模型与预设列表')),
        h('div', { className: 'orch-muted', style: { fontSize: 11, lineHeight: 1.7, marginTop: 10 } }, '高/低档位由模型支持情况校验；保存后用于之后创建或启动的受管会话。不会热切正在运行的任务，不会改你的原生全局默认选择。')
      )
    }
    function MemoryGovernance(props) {
      const { st, run, busy } = props
      const [reason, setReason] = useState('')
      const candidates = (st.memoryCandidates || []).slice().reverse()
      const promotions = (st.promotions || []).slice().reverse()
      const wsName = (id) => (st.workspaces[id] && st.workspaces[id].name) || id
      return h(React.Fragment, null,
        h('div', { className: 'orch-card orch-section' }, h('h3', { className: 'orch-section-title' }, '候选记忆 · 审核后进入角色共享记忆'), h('div', { className: 'orch-muted', style: { lineHeight: 1.7, marginBottom: 10 } }, '执行席位在任务中可提出候选，只有总控或你审核后才晋升为角色的长期共享记忆。候选保留来源席位、任务、理由与版本；不会覆盖席位私有记忆或自动跨角色传播。'),
          candidates.length ? candidates.map((c) => h('div', { key: c.id, className: 'orch-entry' }, h('div', { className: 'orch-key' }, wsName(c.workspaceId), h('div', { style: { fontSize: 10, marginTop: 4 } }, c.key + ' · ' + c.status + ' · ' + fmt(c.createdAt))), h('div', { className: 'orch-val' }, c.value, h('div', { className: 'orch-muted', style: { fontSize: 11, marginTop: 6 } }, '提出者：' + (c.proposedByName || c.proposedBy) + ' · 任务：' + (c.sourceTaskTitle || c.sourceTaskTitle === '' ? c.sourceTaskTitle : '—') + (c.rationale ? ' · 理由：' + c.rationale : ''))), h('div', { className: 'orch-row' }, c.status === 'pending' ? h(React.Fragment, null, h('button', { className: 'orch-btn small primary', disabled: busy, onClick: () => { const r = window.prompt('晋升理由（可选）', ''); if (r !== null) run(() => act('promoteMemory', { candidateId: c.id, reason: r })) } }, '晋升'), h('button', { className: 'orch-btn small danger', disabled: busy, onClick: () => { const r = window.prompt('拒绝理由（可选）', ''); if (r !== null) run(() => act('rejectMemory', { candidateId: c.id, reason: r })) } }, '拒绝')) : chip(c.status, c.status === 'promoted' ? 'green' : 'gray')))) : h('div', { className: 'orch-empty' }, '暂无候选记忆。')),
        h('div', { className: 'orch-card orch-section' }, h('h3', { className: 'orch-section-title' }, '记忆来源与撤销'), promotions.length ? promotions.map((p) => h('div', { key: p.id, className: 'orch-entry' }, h('div', { className: 'orch-key' }, wsName(p.workspaceId), h('div', { style: { fontSize: 10, marginTop: 4 } }, p.key + ' · r' + p.revision + (p.active ? ' · 生效来源' : ' · 已撤销'))), h('div', { className: 'orch-val' }, p.value, h('div', { className: 'orch-muted', style: { fontSize: 11, marginTop: 5 } }, '来源：' + (p.sourceTaskTitle || p.sourceTaskId || p.sourceSessionId || '—') + ' · 由 ' + p.promotedBy + ' 于 ' + fmt(p.promotedAt) + ' 晋升' + (p.revokeReason ? ' · 撤销理由：' + p.revokeReason : ''))), h('div', null, p.active ? h('button', { className: 'orch-btn small danger', disabled: busy, onClick: () => { const r = window.prompt('撤销理由（可选）', ''); if (r !== null) run(() => act('revokeMemory', { promotionId: p.id, reason: r })) } }, '撤销此来源') : null))) : h('div', { className: 'orch-empty' }, '还没有晋升记录。手动编辑的共享记忆不会伪装成候选晋升；晋升版本可保留追溯。')),
        h('div', { className: 'orch-muted', style: { fontSize: 11, lineHeight: 1.7 } }, '撤销会移除由该版本写入的当前值（若之后已被其他版本或手动修改替代，只标来源为历史，不回滚新值）。'));
    }
    function RolesTab(props) {
      const { st, run, busy } = props
      const roles = Object.values(st.roles || {})
      const [selected, setSelected] = useState('executor')
      const role = st.roles[selected] || roles[0]
      const roleId = (role && role.id) || 'executor'
      const [form, setForm] = useState(() => JSON.parse(JSON.stringify(role)))
      useEffect(() => { setForm(JSON.parse(JSON.stringify(st.roles[selected] || roles[0]))) }, [selected, JSON.stringify(st.roles[selected] || {})])
      const lockedRole = form.id === 'dispatcher'
      const set = (k, v) => setForm(Object.assign({}, form, { [k]: v }))
      const setModel = (k, v) => setForm(Object.assign({}, form, { model: Object.assign({}, form.model || {}, { [k]: v }) }))
      return h('div', { className: 'orch-split' }, h('div', null, roles.map((r) => h('div', { key: r.id, className: 'orch-role-card ' + (r.id === selected ? 'active' : ''), onClick: () => setSelected(r.id) }, h('div', { className: 'orch-row', style: { justifyContent: 'space-between' } }, h('strong', { style: { fontSize: 13 } }, '〔' + r.label + '〕'), chip(r.builtin ? '内置' : '自定义', r.builtin ? 'gray' : 'purple')), h('div', { className: 'orch-muted', style: { fontSize: 11, marginTop: 6, lineHeight: 1.55, maxHeight: 56, overflow: 'hidden', whiteSpace: 'pre-wrap' } }, r.instructions), h('div', { className: 'orch-muted', style: { fontSize: 10, marginTop: 6, fontFamily: 'monospace' } }, r.id + (r.model && r.model.model ? ' · ' + r.model.model : '')))), h('button', { className: 'orch-btn', style: { width: '100%', marginTop: 5 }, onClick: () => { const id = 'role_' + Date.now().toString(36); const fresh = { id, label: '新职责', instructions: '说明这个角色的职责、允许的操作和汇报要求。', builtin: false }; setForm(fresh); setSelected(id) } }, '+ 新建角色卡')), h('div', { style: { minWidth: 0 } }, h('div', { className: 'orch-card orch-section' }, h('h3', { className: 'orch-section-title' }, selected && !st.roles[selected] ? '新建角色卡' : '编辑角色卡'), lockedRole ? h('div', { className: 'orch-pre', style: { marginBottom: 12 } }, '〔总控〕由系统保留：唯一主工作区的新会话自动使用此角色，并只允许协调工具。该角色说明暂不支持编辑。') : null,
          h('div', { className: 'orch-grid2' }, h('div', { className: 'orch-field' }, h('label', null, '职责标签（显示名使用〔标签〕）'), h('input', { className: 'orch-input', value: form.label || '', maxLength: 24, disabled: lockedRole, onChange: (e) => set('label', e.target.value) })), h('div', { className: 'orch-field' }, h('label', null, '稳定角色 ID'), h('input', { className: 'orch-input', value: form.id || '', disabled: true }))),
          h('div', { className: 'orch-field' }, h('label', null, '角色卡 · 职责与行为边界'), h('textarea', { className: 'orch-input', style: { minHeight: 145 }, value: form.instructions || '', disabled: lockedRole, onChange: (e) => set('instructions', e.target.value) })),
          h('div', { className: 'orch-muted', style: { marginBottom: 11, lineHeight: 1.65 } }, '标签用于命名，权限由稳定角色 ID 绑定；执行者不能自行改名或切换为总控。模型与思考强度为可选的新会话默认值，不会改动全局默认模型。'),
          h('div', { className: 'orch-grid2' }, h('div', { className: 'orch-field' }, h('label', null, '角色名称（用于持久角色工作区）'), h('input', { className: 'orch-input', value: form.name || '', maxLength: 80, onChange: (e) => set('name', e.target.value) })), h('div', { className: 'orch-field' }, h('label', null, 'DSH 预设（留空沿用执行默认）'), h('select', { className: 'orch-input', value: form.preset || '', onChange: (e) => set('preset', e.target.value) }, h('option', { value: '' }, '沿用偏好中的执行角色默认'), (((st.runtime || {}).options || {}).presets || []).filter((p) => p.id && !p.broken).map((p) => h('option', { key: p.id, value: p.id }, (p.name || p.id) + ' · ' + p.id))))),
          h('div', { className: 'orch-muted', style: { marginBottom: 10, fontSize: 11, lineHeight: 1.7 } }, '角色名称与职责标签决定角色工作区的显示名，任务标题独立。预设留空使用执行角色默认；执行者不能自行改预设或提权。'),
          h('div', { className: 'orch-grid2' }, h('div', { className: 'orch-field' }, h('label', null, '模型覆盖（可选）'), h('select', { className: 'orch-input', value: form.model && form.model.model ? JSON.stringify([form.model.provider || '', form.model.model]) : '', onChange: (e) => { if (!e.target.value) { set('model', undefined); return } const pair = JSON.parse(e.target.value); set('model', Object.assign({}, form.model || {}, { provider: pair[0], model: pair[1] })) } }, h('option', { value: '' }, '沿用用户偏好（新会话默认）'), ((((st.runtime || {}).options || {}).models) || []).map((m) => h('option', { key: m.provider + '/' + m.model, value: JSON.stringify([m.provider, m.model]) }, m.provider + ' · ' + (m.name || m.model))), form.model && form.model.model && !((((st.runtime || {}).options || {}).models) || []).some((m) => m.model === form.model.model && m.provider === form.model.provider) ? h('option', { value: JSON.stringify([form.model.provider || '', form.model.model]) }, (form.model.provider || '?') + ' · ' + form.model.model + '（当前已不可用）') : null)), h('div', { className: 'orch-field' }, h('label', null, '角色覆盖思考强度（可选）'), h('input', { className: 'orch-input', placeholder: '留空沿用任务的 high / low 偏好', value: (form.model && form.model.reasoningEffort) || '', onChange: (e) => setModel('reasoningEffort', e.target.value) }))),
          h('div', { className: 'orch-muted', style: { marginBottom: 10, fontSize: 11 } }, '模型覆盖只影响新建或新启动的任务，不能绕过模型目录可用性检查；首选或覆盖模型不可用时按偏好的 fallback 策略处理。'),
          h('div', { className: 'orch-actions', style: { marginTop: 4 } }, h('button', { className: 'orch-btn primary', disabled: busy || lockedRole, onClick: () => run(() => act('saveRole', { role: { id: form.id, label: form.label, name: form.name || form.label, instructions: form.instructions, preset: form.preset || '', model: form.model, clearModel: !form.model || !form.model.model } })) }, '保存角色卡'), !form.builtin ? h('button', { className: 'orch-btn danger', disabled: busy, onClick: () => { if (window.confirm('删除自定义角色卡？正在被引用时系统会阻止删除。')) run(() => act('deleteRole', { roleId: form.id })) } }, '删除') : null)), h(SpecialtiesPanel, { st, run, busy, roleId }))
      )
    }
    function MemoryTab(props) {
      const { st, run, busy } = props
      const [scope, setScope] = useState('workspace')
      const [kind, setKind] = useState('memory')
      const [targetId, setTargetId] = useState(st.mainWorkspaceId || '')
      const [keyName, setKeyName] = useState('')
      const [value, setValue] = useState('')
      const options = useMemo(() => scope === 'workspace' ? Object.values(st.workspaces || {}) : Object.values(st.sessions || {}).filter((s) => s.kind !== 'retired'), [st, scope])
      useEffect(() => { if (!options.some((o) => o.id === targetId)) setTargetId(options[0] ? options[0].id : '') }, [scope, options.length])
      const target = options.find((o) => o.id === targetId)
      const entries = target ? (kind === 'memory' ? target.memory : target.stateEntries) || [] : []
      const action = kind === 'memory' ? 'editMemory' : 'editState'
      return h('div', null, h('div', { className: 'orch-card orch-section' }, h('h3', { className: 'orch-section-title' }, '记忆与动态状态'), h('div', { className: 'orch-muted', style: { lineHeight: 1.7, marginBottom: 14 } }, '角色工作区的共享记忆与状态由同角色席位长期继承，并向下继承主工作区的共享内容；会话私有内容不向兄弟席位或角色工作区自动上升。长期记忆变更应优先走候选、审核与带来源晋升。记忆保存长期事实、偏好和背景；状态保存当前阶段、摘要、阻塞与下一步。键值写入会立即持久化并刷新对应会话的角色提示。'),
          h('div', { className: 'orch-grid2' }, h('div', { className: 'orch-field' }, h('label', null, '存储范围'), h('select', { className: 'orch-input', value: scope, onChange: (e) => { setScope(e.target.value); setTargetId('') } }, h('option', { value: 'workspace' }, '工作区级 · 共享') , h('option', { value: 'session' }, '会话级 · 独有'))), h('div', { className: 'orch-field' }, h('label', null, '内容类型'), h('select', { className: 'orch-input', value: kind, onChange: (e) => setKind(e.target.value) }, h('option', { value: 'memory' }, '记忆 · 长期事实/偏好'), h('option', { value: 'state' }, '状态 · 当前进展/阻塞')))), h('div', { className: 'orch-field' }, h('label', null, '目标'), h('select', { className: 'orch-input', value: targetId, onChange: (e) => setTargetId(e.target.value) }, options.length ? options.map((o) => h('option', { key: o.id, value: o.id }, (o.name || o.title || o.id) + '  ·  ' + o.id)) : h('option', { value: '' }, '暂无可用目标'))),
          h('div', { className: 'orch-grid2' }, h('div', { className: 'orch-field' }, h('label', null, '键名（建议简短英文，如 preference、phase、summary、blocker）'), h('input', { className: 'orch-input', value: keyName, onChange: (e) => setKeyName(e.target.value), maxLength: 100 })), h('div', { className: 'orch-field' }, h('label', null, '值'), h('textarea', { className: 'orch-input', style: { minHeight: 74 }, value: value, onChange: (e) => setValue(e.target.value) }))),
          h('div', { className: 'orch-row' }, h('button', { className: 'orch-btn primary', disabled: busy || !targetId || !keyName.trim() || !value.trim(), onClick: () => run(async () => { await act(action, { scope, targetId, operation: 'set', key: keyName.trim(), value }); setKeyName(''); setValue('') }) }, '写入 / 更新键值'), h('span', { className: 'orch-muted', style: { fontSize: 11 } }, '同一键更新会保留修订号与更新者；不会覆盖其他键。'))),
        h('div', { className: 'orch-card orch-section' }, h('h3', { className: 'orch-section-title' }, (target ? (target.name || target.title) : '未选择目标') + ' · ' + (kind === 'memory' ? '记忆' : '状态') + '（' + entries.length + '）'), entries.length ? entries.map((e) => h('div', { key: e.key, className: 'orch-entry' }, h('div', { className: 'orch-key' }, e.key, h('div', { style: { color: '#637089', fontSize: 10, marginTop: 4 } }, 'r' + (e.revision || 1) + ' · ' + fmt(e.updatedAt))), h('div', { className: 'orch-val' }, e.value), h('div', { className: 'orch-row' }, h('button', { className: 'orch-btn small', onClick: () => { setKeyName(e.key); setValue(e.value) } }, '编辑'), h('button', { className: 'orch-btn small danger', disabled: busy, onClick: () => { if (window.confirm('删除条目「' + e.key + '」？')) run(() => act(action, { scope, targetId, operation: 'delete', key: e.key })) } }, '删除')))) : h('div', { className: 'orch-empty' }, '这里还没有条目。')), h(MemoryGovernance, { st, run, busy }))
    }
    function InboxTab(props) {
      const { st, run, busy } = props
      const [offset, setOffset] = useState(0)
      const [unreadOnly, setUnreadOnly] = useState(false)
      const [page, setPage] = useState({ inbox: [], total: 0, offset: 0, limit: 20, unread: 0 })
      const [loading, setLoading] = useState(false)
      const [error, setError] = useState('')
      const LIMIT = 20
      const key = (st.unread || 0) + '|' + (st.inboxTotal || 0)
      useEffect(() => { setOffset(0) }, [unreadOnly])
      useEffect(() => {
        let cancelled = false
        setLoading(true); setError('')
        fetchJson('inbox?offset=' + offset + '&limit=' + LIMIT + (unreadOnly ? '&unread=1' : ''))
          .then((data) => { if (!cancelled) setPage(data) })
          .catch((e) => { if (!cancelled) setError(e && e.message || String(e)) })
          .finally(() => { if (!cancelled) setLoading(false) })
        return () => { cancelled = true }
      }, [offset, unreadOnly, key])
      const inbox = page.inbox || []
      const unreadTotal = Number(page.unread) || 0
      const startN = page.total ? page.offset + 1 : 0
      const endN = page.offset + inbox.length
      return h('div', { className: 'orch-card' },
        h('div', { className: 'orch-row', style: { padding: '14px 16px', justifyContent: 'space-between' } },
          h('div', null, h('strong', { style: { fontSize: 14 } }, '通知收件箱'), h('span', { className: 'orch-muted', style: { marginLeft: 9, fontSize: 11 } }, '共 ' + (page.total || 0) + ' 条 · ' + unreadTotal + ' 条未读（摘要口径 ' + (st.inboxTotal || 0) + ' / ' + (st.unread || 0) + '）')),
          h('div', { className: 'orch-row' },
            h('button', { className: 'orch-btn small ' + (unreadOnly ? 'primary' : ''), disabled: busy, onClick: () => setUnreadOnly(!unreadOnly) }, unreadOnly ? '查看全部' : '只看未读'),
            h('button', { className: 'orch-btn small', disabled: busy || !(st.unread || 0), onClick: () => run(() => act('markAllRead')) }, '全部标为已读'))),
        inbox.length ? inbox.map((m) => { const k = KINDS[m.kind] || [m.kind, 'gray']; const from = st.sessions[m.fromSessionId]; const to = st.sessions[m.toSessionId]; return h('div', { key: m.id, className: 'orch-inbox-item ' + (!m.readAt ? 'orch-unread' : '') }, h('div', { className: 'orch-inbox-head' }, chip(k[0], k[1]), h('span', { className: 'orch-muted', style: { fontSize: 11 } }, (from ? from.name : m.fromSessionId || '用户') + ' → ' + (to ? to.name : m.toName || m.toSessionId)), h('span', { className: 'orch-muted', style: { fontSize: 10, marginLeft: 'auto' } }, fmt(m.createdAt)), !m.readAt ? h('button', { className: 'orch-btn small', disabled: busy, onClick: () => run(() => act('markRead', { id: m.id })) }, '标为已读') : chip('已读', 'gray')), h('div', { className: 'orch-inbox-body' }, m.text), h('div', { className: 'orch-muted', style: { fontSize: 10, marginTop: 8 } }, m.acknowledgedAt ? '已确认进入目标会话上下文 ' + fmt(m.acknowledgedAt) + ' · 首次送达 ' + fmt(m.deliveredAt) + (m.attempts > 1 ? ' · 重发 ' + m.attempts + ' 次' : '') : m.deliveredAt ? '已投递，等待目标会话确认；被取消或丢弃会自动重发 ' + fmt(m.deliveredAt) : ('等待送达' + (m.deliveryError ? '：' + m.deliveryError : '（目标会话恢复后自动重试）')))) }) : h('div', { className: 'orch-empty' }, loading ? '正在读取通知…' : (unreadOnly ? '没有未读通知。' : '还没有通知。子会话上报完成、阻塞或失败时，会自动唤醒总控并出现在这里。')),
        h('div', { className: 'orch-row', style: { padding: '10px 16px', justifyContent: 'space-between', borderTop: '1px solid #282d36' } },
          h('span', { className: 'orch-muted', style: { fontSize: 11 } }, '第 ' + startN + '–' + endN + ' 条 / 共 ' + (page.total || 0) + ' 条' + (loading ? ' · 加载中…' : '') + (error ? ' · ' + error : '')),
          h('div', { className: 'orch-row' }, h('button', { className: 'orch-btn small', disabled: offset <= 0 || loading, onClick: () => setOffset(Math.max(0, offset - LIMIT)) }, '上一页'), h('button', { className: 'orch-btn small', disabled: offset + LIMIT >= (page.total || 0) || loading, onClick: () => setOffset(offset + LIMIT) }, '下一页'))))
    }
    function SettingsTab(props) {
      const { st, run, busy } = props
      const [parallel, setParallel] = useState(String(st.config.maxParallel))
      const [retries, setRetries] = useState(String(st.config.maxRetries))
      const [inactivity, setInactivity] = useState(String(Math.round((st.config.inactivityTimeoutMs || 600000) / 1000)))
      const [switchId, setSwitchId] = useState('')
      const [notice, setNotice] = useState('')
      const rt = st.runtime || {}
      const nws = (rt.nativeWorkspaces || []).filter((w) => w.id !== st.mainWorkspaceId)
      const describeHandover = (hinfo) => {
        const inflight = hinfo && Array.isArray(hinfo.inflightTasks) ? hinfo.inflightTasks : []
        const projs = hinfo && Array.isArray(hinfo.projects) ? hinfo.projects : []
        return '切换主工作区需要交接：\n· 未结束任务 ' + inflight.length + ' 个（确认后取消在途任务、暂停其项目并转交新总控）\n· 未完成项目 ' + projs.length + ' 个：' + (projs.map((p) => p.title).join('、') || '无') + '\n· 已完成项目与历史保留可查。\n\n确认移交？'
      }
      return h(React.Fragment, null,
        h(PreferencesForm, { st, run, busy }),
        h('div', { className: 'orch-card orch-section' }, h('h3', { className: 'orch-section-title' }, '调度约束'), h('div', { className: 'orch-grid2' }, h('div', { className: 'orch-field' }, h('label', null, '最大并行执行数（1–32）'), h('input', { className: 'orch-input', type: 'number', min: 1, max: 32, value: parallel, onChange: (e) => setParallel(e.target.value) })), h('div', { className: 'orch-field' }, h('label', null, '失败后自动重试次数（0–5）'), h('input', { className: 'orch-input', type: 'number', min: 0, max: 5, value: retries, onChange: (e) => setRetries(e.target.value) })), h('div', { className: 'orch-field' }, h('label', null, '成员持续无活动时提醒负责会话（秒，1–86400）'), h('input', { className: 'orch-input', type: 'number', min: 1, max: 86400, value: inactivity, onChange: (e) => setInactivity(e.target.value) }))), h('div', { className: 'orch-actions', style: { marginTop: 2 } }, h('button', { className: 'orch-btn primary', disabled: busy, onClick: () => run(() => act('updateConfig', { maxParallel: Number(parallel), maxRetries: Number(retries), inactivityTimeoutMs: Math.round(Number(inactivity) * 1000) })) }, '保存调度约束')), h('p', { className: 'orch-muted', style: { lineHeight: 1.7, marginBottom: 0, marginTop: 12 } }, '这是并发名额、自动重试和无活动提醒阈值，不是精确金额预算。超过并发时任务持久排队（按项目轮转公平取任务）；空闲名额出现后自动开始。成员长时间无工具活动只提醒负责会话，不取消任务；真实活动或新回报会重新计时。')),
        h('div', { className: 'orch-card orch-section' }, h('h3', { className: 'orch-section-title' }, '主工作区'), h('p', { className: 'orch-muted', style: { lineHeight: 1.75, marginTop: 0 } }, '每个 profile 只允许一个主工作区标记。切换前若仍有未结束任务或未完成项目，会先要求确认交接：停止在途任务、暂停未完成项目并转交新总控；已完成项目保留为可查历史。切换后，旧主工作区的总控会话退役为普通历史记录并释放工具限制；新主工作区已有会话保持原生不变，只接管标记之后新建的会话；已有会话显示「未纳管」，可右键「★ 纳为负责会话」。'),
        notice ? h('div', { className: 'orch-muted', style: { color: '#81dcad', marginBottom: 8, fontSize: 12 } }, notice) : null,
        nws.length ? h('div', { className: 'orch-row' }, h('select', { className: 'orch-input', style: { maxWidth: 360 }, value: switchId, onChange: (e) => setSwitchId(e.target.value) }, h('option', { value: '' }, '选择一个其他工作区…'), nws.map((w) => h('option', { key: w.id, value: w.id }, w.title))), h('button', { className: 'orch-btn', disabled: busy || !switchId, onClick: () => run(async () => {
          const id = switchId
          const r = await act('handoverMain', { workspaceId: id, confirm: false })
          if (r && r.handover && r.handover.requiresConfirm) { if (!window.confirm(describeHandover(r.handover))) return }
          await act('handoverMain', { workspaceId: id, confirm: true })
          setSwitchId(''); setNotice('主工作区已切换并完成交接（未完成项目已转交新总控，历史保留）。')
        }) }, '切换主工作区（先确认交接）')) : h('div', { className: 'orch-muted' }, '没有其他可选的原生工作区。'),
        h('div', { className: 'orch-actions' }, h('button', { className: 'orch-btn danger', disabled: busy, onClick: () => run(async () => {
          if (!window.confirm('取消主工作区标记前需要确认：未结束任务将被取消、未完成项目将暂停并保留记录。继续？')) return
          await act('clearMain', { confirm: true })
          setNotice('已取消主工作区标记：未完成项目已暂停保留，历史可查。')
        }) }, '取消主工作区标记（需确认收尾）'))),
        h('div', { className: 'orch-card orch-section' }, h('h3', { className: 'orch-section-title' }, '持久化与卸载'), h('div', { className: 'orch-field' }, h('label', null, '插件自有数据目录（独立于 DSH 原生数据）'), h('div', { className: 'orch-path' }, rt.storageDir || '—')), h('div', { className: 'orch-field' }, h('label', null, '自动创建的子工作区磁盘位置'), h('div', { className: 'orch-path' }, rt.workersRoot || '—')), st.storage && st.storage.fatalError ? h('div', { className: 'orch-banner' }, st.storage.fatalError) : null, h('p', { className: 'orch-muted', style: { lineHeight: 1.75, marginBottom: 0 } }, '禁用或卸载插件会撤掉页面、工作区菜单贡献、徽标样式、提示词、工具与所有会话的工具限制；不修改 DSH 原生源码。任务记录保留在独立数据目录，方便以后重新启用。打开着的受管旧会话若仍带着本次运行添加的提示词，刷新页面/重启后恢复原生。取消调度不等于删除工作区、会话或磁盘文件。'))
      )
    }
    function LeadWaitPanel(props) {
      const { st, selectProjectTasks, openSession } = props
      const lw = st.leadWait || { coordinators: [], waitingLeads: 0 }
      const coords = Array.isArray(lw.coordinators) ? lw.coordinators : []
      if (!coords.length) return h('div', { className: 'orch-card orch-section' }, h('h3', { className: 'orch-section-title', style: { marginBottom: 6 } }, '负责会话状态'), h('div', { className: 'orch-muted', style: { lineHeight: 1.7 } }, '当前主工作区还没有有效已纳管的负责会话。在主工作区新建会话后会自动成为总控。'))
      const label = (c) => c.state === 'attention' ? ['待总控处理', 'amber'] : c.state === 'waiting' ? ['等待子会话', 'blue'] : ['空闲', 'gray']
      return h('div', { className: 'orch-card orch-section', 'data-orch': 'lead-wait' },
        h('div', { className: 'orch-row', style: { justifyContent: 'space-between', marginBottom: 8 } },
          h('h3', { className: 'orch-section-title', style: { margin: 0 } }, '负责会话状态'),
          h('div', { className: 'orch-row' }, chip((Number(lw.waitingLeads) || 0) > 0 ? lw.waitingLeads + ' 个会话等待中' : '全部空闲', (Number(lw.waitingLeads) || 0) > 0 ? 'blue' : 'gray'), h('span', { className: 'orch-muted', style: { fontSize: 11 } }, '每 5 秒自动更新'))),
        coords.map((c) => {
          const meta = label(c)
          const owned = Object.values(st.projects || {}).filter((p) => p.ownerSessionId === c.sessionId)
          const projects = (c.projects && c.projects.length ? c.projects : owned).map((p) => Object.assign({}, p, owned.find((x) => x.id === p.id) || {}))
          const tasks = Array.isArray(c.tasks) ? c.tasks : []
          return h('div', { key: c.sessionId, 'data-orch-coord': c.sessionId, style: { borderTop: '1px solid #282d36', padding: '10px 0' } },
            h('div', { className: 'orch-row', style: { justifyContent: 'space-between' } },
              h('div', { className: 'orch-row' }, h('strong', { style: { fontSize: 13 } }, c.name || c.sessionId), chip(meta[0], meta[1]), (Number(c.awaiting) || 0) > 0 ? chip('等待 ' + c.awaiting, 'blue') : null, (Number(c.attention) || 0) > 0 ? chip('待处理 ' + c.attention, 'amber') : null),
              h('button', { className: 'orch-btn small', onClick: () => openSession(c.sessionId) }, '打开会话')),
            h('div', { className: 'orch-row', style: { marginTop: 6, alignItems: 'flex-start' } }, h('span', { className: 'orch-muted', style: { fontSize: 11 } }, '项目：'),
              projects.length ? projects.map((p) => h('span', { key: p.id, className: 'orch-chip orch-purple', style: { gap: 4 } }, p.title + '（' + (p.status || 'unknown') + '）', h('button', { className: 'orch-btn small', style: { padding: '1px 6px' }, onClick: () => selectProjectTasks(p.id, '') }, '看任务'))) : h('span', { className: 'orch-muted', style: { fontSize: 11 } }, '名下暂无项目')),
            tasks.length ? h('div', { style: { marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 } }, tasks.slice(0, 10).map((t) => { const ts = STATUS[t.status] || [t.status, 'gray']; return h('div', { key: t.id, className: 'orch-row', style: { fontSize: 11, cursor: 'pointer' }, onClick: () => selectProjectTasks(t.projectId || '', t.id) }, h('span', { style: { color: '#c7cfdd' } }, t.title), chip(ts[0], ts[1]), t.queueReason ? h('span', { className: 'orch-muted' }, t.queueReason) : null) })) : null,
            h('div', { className: 'orch-muted', style: { marginTop: 4, fontSize: 10, fontFamily: 'monospace' } }, '会话 ID：' + c.sessionId))
        }))
    }
    function AuditTab(props) {
      const [offset, setOffset] = useState(0)
      const [page, setPage] = useState({ audit: [], total: 0, offset: 0, limit: 30 })
      const [loading, setLoading] = useState(false)
      const [error, setError] = useState('')
      const LIMIT = 30
      useEffect(() => {
        let cancelled = false
        setLoading(true); setError('')
        fetchJson('audit?offset=' + offset + '&limit=' + LIMIT).then((data) => { if (!cancelled) setPage(data) }).catch((e) => { if (!cancelled) setError(e && e.message || String(e)) }).finally(() => { if (!cancelled) setLoading(false) })
        return () => { cancelled = true }
      }, [offset, props.refreshKey])
      const list = page.audit || []
      const startN = page.total ? page.offset + 1 : 0
      const endN = page.offset + list.length
      return h('div', { className: 'orch-card' },
        h('div', { className: 'orch-row', style: { padding: '14px 16px', justifyContent: 'space-between' } },
          h('div', null, h('strong', { style: { fontSize: 14 } }, '审计记录'), h('span', { className: 'orch-muted', style: { marginLeft: 9, fontSize: 11 } }, '只追加 · 不自动删除 · 共 ' + (page.total || 0) + ' 条')),
          h('div', { className: 'orch-row' }, h('span', { className: 'orch-muted', style: { fontSize: 11 } }, '第 ' + startN + '–' + endN + ' 条' + (loading ? ' · 加载中…' : '') + (error ? ' · ' + error : '')), h('button', { className: 'orch-btn small', disabled: offset <= 0 || loading, onClick: () => setOffset(Math.max(0, offset - LIMIT)) }, '上一页'), h('button', { className: 'orch-btn small', disabled: offset + LIMIT >= (page.total || 0) || loading, onClick: () => setOffset(offset + LIMIT) }, '下一页'))),
        list.length ? list.map((a, i) => h('div', { key: String(a.at) + ':' + i, className: 'orch-inbox-item' }, h('div', { className: 'orch-inbox-head' }, chip(String(a.action || 'event'), 'gray'), h('span', { className: 'orch-muted', style: { fontSize: 10, marginLeft: 'auto' } }, fmt(a.at))), h('div', { className: 'orch-inbox-body' }, String(a.detail || '')))) : h('div', { className: 'orch-empty' }, '暂无审计记录。'))
    }
    const ACCESS = { full: ['完全访问 · danger-full-access', 'red'], workspace: ['仅工作区内 · workspace-write', 'blue'] }
    function RoleProposalPanel(props) {
      const { st, run, busy } = props
      const all = Array.isArray(st.roleProposals) ? st.roleProposals : []
      const pending = all.filter((p) => p.status === 'pending')
      const decided = all.filter((p) => p.status !== 'pending').sort((a, b) => String(b.decidedAt || '').localeCompare(String(a.decidedAt || ''))).slice(0, 3)
      if (!pending.length && !decided.length) return null
      const roleLabel = (id) => (st.roles && st.roles[id] && st.roles[id].label) || id
      const approve = (p) => run(() => act('approveProposal', { proposalId: p.id }))
      const reject = (p) => { const reason = window.prompt('拒绝理由（可选，会转告总控）：', ''); if (reason === null) return; run(() => act('rejectProposal', { proposalId: p.id, reason })) }
      return h('div', { className: 'orch-card orch-section', 'data-orch': 'role-proposals' },
        h('div', { className: 'orch-row', style: { justifyContent: 'space-between', marginBottom: 8 } },
          h('h3', { className: 'orch-section-title', style: { margin: 0 } }, '待确认的专长提案'),
          h('div', { className: 'orch-row' }, chip(pending.length + ' 个待确认', pending.length ? 'amber' : 'gray'), h('span', { className: 'orch-muted', style: { fontSize: 11 } }, '仅用户可批准或拒绝；总控只能提议'))),
        pending.length ? pending.map((p) => h('div', { key: p.id, 'data-orch-proposal': p.id, style: { borderTop: '1px solid #282d36', padding: '10px 0' } },
          h('div', { className: 'orch-row' }, h('strong', { style: { fontSize: 13 } }, '〔' + p.label + '〕' + (p.name || '')), chip('角色：' + roleLabel(p.roleRef), 'purple'), chip(p.kind === 'update' ? '修改专长' : '新增专长', 'gray')),
          h('div', { style: { marginTop: 6 } }, h('div', { className: 'orch-muted', style: { fontSize: 11 } }, '职责 / 范围'), h('pre', { className: 'orch-pre' }, p.instructions || '')),
          p.reason ? h('div', { style: { marginTop: 6 } }, h('div', { className: 'orch-muted', style: { fontSize: 11 } }, '理由'), h('pre', { className: 'orch-pre' }, p.reason)) : null,
          h('div', { className: 'orch-muted', style: { fontSize: 10, marginTop: 6 } }, '提出者：' + (p.createdByName || p.createdBy || '—') + ' · ' + fmt(p.createdAt || p.updatedAt)),
          h('div', { className: 'orch-actions', style: { marginTop: 8 } },
            h('button', { className: 'orch-btn primary', disabled: busy, onClick: () => approve(p) }, '批准并创建'),
            h('button', { className: 'orch-btn danger', disabled: busy, onClick: () => reject(p) }, '拒绝')))) : h('div', { className: 'orch-muted' }, '当前没有待确认的专长提案。'),
        decided.length ? h('details', { style: { marginTop: 10 } }, h('summary', { className: 'orch-muted', style: { cursor: 'pointer', fontSize: 11 } }, '最近处理（' + decided.length + '）'), decided.map((p) => h('div', { key: p.id, className: 'orch-row', style: { marginTop: 6, fontSize: 11 } }, chip(p.status === 'approved' ? '已批准' : '已拒绝', p.status === 'approved' ? 'green' : 'gray'), h('span', null, '〔' + p.label + '〕' + (p.name || '')), p.decisionReason ? h('span', { className: 'orch-muted' }, ' · ' + p.decisionReason) : null))) : null
      )
    }
    function SpecialtiesPanel(props) {
      const { st, run, busy, roleId } = props
      const all = Object.values(st.specialties || {}).filter((s) => s.roleRef === roleId).sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0) || String(a.label).localeCompare(String(b.label)))
      const [form, setForm] = useState(null)
      const [detail, setDetail] = useState(null)
      const [memKey, setMemKey] = useState('')
      const [memVal, setMemVal] = useState('')
      const [err, setErr] = useState('')
      useEffect(() => { setForm(null); setDetail(null); setErr('') }, [roleId])
      const openDetail = (sp) => {
        if (detail && detail.id === sp.id) { setDetail(null); return }
        setErr('')
        fetchJson('specialty?id=' + encodeURIComponent(sp.id)).then((data) => setDetail(data.specialty)).catch((e) => setErr(e && e.message || String(e)))
      }
      const reloadDetail = (id) => fetchJson('specialty?id=' + encodeURIComponent(id)).then((data) => { setDetail(data.specialty); return data.specialty })
      const startNew = () => { setErr(''); setDetail(null); setForm({ label: '', name: '', instructions: '' }) }
      const startEdit = (sp) => {
        setErr(''); setDetail(null)
        fetchJson('specialty?id=' + encodeURIComponent(sp.id)).then((data) => setForm({ id: sp.id, label: data.specialty.label, name: data.specialty.name, instructions: data.specialty.instructions })).catch((e) => setErr(e && e.message || String(e)))
      }
      const saveForm = () => run(async () => { await act('saveSpecialty', { specialty: { id: form.id, roleRef: roleId, label: form.label.trim(), name: form.name.trim(), instructions: form.instructions.trim() } }); setForm(null) })
      return h('div', { className: 'orch-card orch-section', 'data-orch': 'specialties' },
        h('div', { className: 'orch-row', style: { justifyContent: 'space-between', marginBottom: 8 } },
          h('h3', { className: 'orch-section-title', style: { margin: 0 } }, '角色专长（' + all.length + '）'),
          h('button', { className: 'orch-btn small primary', disabled: busy, onClick: startNew }, '+ 新建专长')),
        h('div', { className: 'orch-muted', style: { fontSize: 11, lineHeight: 1.7, marginBottom: 8 } }, '每次修改都会生成新版本，只影响之后的新派发；正在运行或待验收的任务保持原版本快照。总控不能直接创建或修改专长，只能在任务里提出建议，由你在本页批准。'),
        err ? h('div', { className: 'orch-banner' }, err) : null,
        all.length ? all.map((sp) => {
          const taskRefs = Number((sp.usage && sp.usage.tasks) || 0)
          const seatRefs = Number((sp.usage && sp.usage.sessions) || 0)
          const activeTasks = Number((sp.usage && sp.usage.activeTasks) || 0)
          const disableWhy = sp.isDefault ? '默认专长不能停用：它保证旧调用与新派发始终有可用入口。' : ''
          const deleteWhy = sp.isDefault ? '默认专长不可删除，只能修改或保留。' : taskRefs > 0 ? '仍被 ' + taskRefs + ' 个任务引用，不能删除，可改为停用。' : seatRefs > 0 ? '仍被 ' + seatRefs + ' 个会话席位引用，不能删除，可改为停用。' : ''
          return h('div', { key: sp.id, 'data-orch-specialty': sp.id, style: { borderTop: '1px solid #282d36', padding: '10px 0' } },
            h('div', { className: 'orch-row', style: { justifyContent: 'space-between' } },
              h('div', { className: 'orch-row' }, h('strong', { style: { fontSize: 13 } }, '〔' + sp.label + '〕' + (sp.name || '')), sp.isDefault ? chip('默认', 'blue') : null, chip('v' + sp.version, 'purple'), chip(sp.status === 'active' ? '启用中' : '已停用', sp.status === 'active' ? 'green' : 'gray')),
              h('div', { className: 'orch-row' },
                h('button', { className: 'orch-btn small', disabled: busy, onClick: () => startEdit(sp) }, '编辑'),
                sp.status === 'active'
                  ? h('button', { className: 'orch-btn small', disabled: busy || sp.isDefault, title: disableWhy || '停用后不再派发新任务，在途任务继续使用旧版本', onClick: () => run(() => act('disableSpecialty', { specialtyId: sp.id })) }, '停用')
                  : h('button', { className: 'orch-btn small', disabled: busy, title: '重新启用该专长', onClick: () => run(() => act('enableSpecialty', { specialtyId: sp.id })) }, '启用'),
                h('button', { className: 'orch-btn small danger', disabled: busy || !!deleteWhy, title: deleteWhy || '不被引用时可删除', onClick: () => run(() => act('deleteSpecialty', { specialtyId: sp.id })) }, '删除'))),
            h('pre', { className: 'orch-pre', style: { marginTop: 8 } }, (sp.instructions || '').slice(0, 300) + ((sp.instructions || '').length > 300 ? '…' : '')),
            h('div', { className: 'orch-muted', style: { fontSize: 11, marginTop: 6 } }, '使用中：任务 ' + taskRefs + '（进行中 ' + activeTasks + '）· 会话席位 ' + seatRefs + ' · 共享经验 ' + (sp.memoryCount || 0) + ' 条 · 更新 ' + fmt(sp.updatedAt)),
            (disableWhy || deleteWhy) ? h('div', { className: 'orch-muted', style: { fontSize: 10, marginTop: 3 } }, [disableWhy, deleteWhy].filter(Boolean).join(' ')) : null,
            h('div', { className: 'orch-actions', style: { marginTop: 6 } }, h('button', { className: 'orch-btn small', onClick: () => openDetail(sp) }, (detail && detail.id === sp.id ? '收起共享经验' : '共享经验（' + (sp.memoryCount || 0) + '）'))),
            detail && detail.id === sp.id ? h('div', { style: { marginTop: 8 } },
              (detail.memory || []).length ? detail.memory.map((e) => h('div', { key: e.key, className: 'orch-entry' }, h('div', { className: 'orch-key' }, e.key), h('div', { className: 'orch-val' }, e.value), h('button', { className: 'orch-btn small danger', disabled: busy, onClick: () => run(async () => { await act('editMemory', { scope: 'specialty', targetId: sp.id, operation: 'delete', key: e.key }); await reloadDetail(sp.id) }) }, '删除'))) : h('div', { className: 'orch-muted', style: { fontSize: 11 } }, '该专长还没有共享经验记忆。'),
              h('div', { className: 'orch-grid2', style: { marginTop: 8 } }, h('input', { className: 'orch-input', placeholder: '共享经验键名', value: memKey, onChange: (e) => setMemKey(e.target.value) }), h('input', { className: 'orch-input', placeholder: '值（该专长在所有项目可见）', value: memVal, onChange: (e) => setMemVal(e.target.value) })),
              h('div', { className: 'orch-actions', style: { marginTop: 6 } }, h('button', { className: 'orch-btn small primary', disabled: busy || !memKey.trim() || !memVal.trim(), onClick: () => run(async () => { await act('editMemory', { scope: 'specialty', targetId: sp.id, operation: 'set', key: memKey.trim(), value: memVal.trim() }); setMemKey(''); setMemVal(''); await reloadDetail(sp.id) }) }, '写入专长共享记忆')),
              h('details', { style: { marginTop: 8 } }, h('summary', { className: 'orch-muted', style: { fontSize: 11, cursor: 'pointer' } }, '版本历史（' + ((detail.versionHistory || []).length || 1) + '）'), (detail.versionHistory || []).map((v) => h('div', { key: v.version, className: 'orch-muted', style: { fontSize: 11, marginTop: 4 } }, 'v' + v.version + ' · ' + (v.label || '') + ' · ' + (v.by || '—') + ' · ' + fmt(v.at))))) : null
          )
        }) : h('div', { className: 'orch-muted' }, '这个角色还没有专长。'),
        form ? h('div', { style: { marginTop: 12, paddingTop: 12, borderTop: '1px solid #282d36' } },
          h('h4', null, form.id ? '编辑专长（保存后版本 +1）' : '新建专长'),
          h('div', { className: 'orch-grid2' },
            h('div', { className: 'orch-field' }, h('label', null, '专长名称（也用作成员会话名称）'), h('input', { className: 'orch-input', value: form.label, maxLength: 24, onChange: (e) => setForm(Object.assign({}, form, { label: e.target.value })) })),
            h('div', { className: 'orch-field' }, h('label', null, '成员显示名（可选）'), h('input', { className: 'orch-input', value: form.name, maxLength: 80, onChange: (e) => setForm(Object.assign({}, form, { name: e.target.value })) }))),
          h('div', { className: 'orch-field' }, h('label', null, '职责 / 范围 / 汇报要求'), h('textarea', { className: 'orch-input', style: { minHeight: 110 }, value: form.instructions, onChange: (e) => setForm(Object.assign({}, form, { instructions: e.target.value })) })),
          h('div', { className: 'orch-actions', style: { marginTop: 4 } },
            h('button', { className: 'orch-btn primary', disabled: busy || !form.label.trim() || !form.instructions.trim(), onClick: saveForm }, form.id ? '保存（生成新版本）' : '创建专长'),
            h('button', { className: 'orch-btn', disabled: busy, onClick: () => setForm(null) }, '取消'))) : null
      )
    }
    function ProjectsPanel(props) {
      const { st, run, busy } = props
      const projects = Object.values(st.projects || {})
      const [editId, setEditId] = useState('')
      const [detail, setDetail] = useState(null)
      const [draft, setDraft] = useState(null)
      const [loadErr, setLoadErr] = useState('')
      const [memKey, setMemKey] = useState('')
      const [memVal, setMemVal] = useState('')
      const open = (id) => {
        if (editId === id) { setEditId(''); setDetail(null); setDraft(null); return }
        setEditId(id); setLoadErr(''); setDetail(null); setDraft(null)
        fetchJson('project?id=' + encodeURIComponent(id)).then((data) => {
          const p = data.project
          setDetail(p)
          setDraft({ title: p.title || '', brief: p.brief || '', acceptance: p.acceptance || '', accessMode: p.accessMode || 'full', members: (p.members || []).map((m) => (typeof m === 'string' ? m : (m.sessionId || m.id || ''))).join('\n') })
        }).catch((e) => setLoadErr(e && e.message || String(e)))
      }
      const reload = (id) => fetchJson('project?id=' + encodeURIComponent(id)).then((data) => { setDetail(data.project); return data.project })
      if (!projects.length) return null
      return h('div', { className: 'orch-card orch-section', 'data-orch': 'projects' },
        h('h3', { className: 'orch-section-title' }, '项目（' + projects.length + '）'),
        h('div', { className: 'orch-muted', style: { fontSize: 11, lineHeight: 1.7, marginBottom: 10 } }, '访问模式只影响之后新派发的成员会话：完全访问使用 DSH 的 danger-full-access，仅工作区内使用 workspace-write；已派发的任务保持原样。完全访问不是 OS 沙箱。'),
        projects.map((p) => { const am = ACCESS[p.accessMode] || ACCESS.full; return h('div', { key: p.id, 'data-orch-project': p.id, style: { borderTop: '1px solid #282d36', padding: '10px 0' } },
          h('div', { className: 'orch-row', style: { justifyContent: 'space-between' } },
            h('div', { className: 'orch-row' }, h('strong', { style: { fontSize: 13 } }, p.title), chip(am[0], am[1]), chip(p.status || 'unknown', 'gray'), (p.members || []).length ? chip('成员 ' + p.members.length, 'purple') : null),
            h('button', { className: 'orch-btn small', disabled: busy, onClick: () => open(p.id) }, editId === p.id ? '收起' : '修改项目')),
          h('div', { className: 'orch-muted', style: { fontSize: 11, marginTop: 5, whiteSpace: 'pre-wrap' } }, (p.brief || '').slice(0, 200) + ((p.brief || '').length > 200 ? '…' : '')),
          editId === p.id ? h('div', { style: { marginTop: 10 } },
            loadErr ? h('div', { className: 'orch-banner' }, loadErr) : null,
            !draft ? h('div', { className: 'orch-muted' }, '正在读取项目详情…') : h(React.Fragment, null,
              h('div', { className: 'orch-field' }, h('label', null, '标题'), h('input', { className: 'orch-input', value: draft.title, maxLength: 120, onChange: (e) => setDraft(Object.assign({}, draft, { title: e.target.value })) })),
              h('div', { className: 'orch-field' }, h('label', null, '目标'), h('textarea', { className: 'orch-input', value: draft.brief, onChange: (e) => setDraft(Object.assign({}, draft, { brief: e.target.value })) })),
              h('div', { className: 'orch-field' }, h('label', null, '验收标准'), h('textarea', { className: 'orch-input', value: draft.acceptance, onChange: (e) => setDraft(Object.assign({}, draft, { acceptance: e.target.value })) })),
              h('div', { className: 'orch-grid2' },
                h('div', { className: 'orch-field' }, h('label', null, '成员会话 ID（每行一个）'), h('textarea', { className: 'orch-input', style: { minHeight: 60 }, value: draft.members, onChange: (e) => setDraft(Object.assign({}, draft, { members: e.target.value })) })),
                h('div', { className: 'orch-field' }, h('label', null, '访问模式（仅影响之后派发）'), h('select', { className: 'orch-input', value: draft.accessMode, onChange: (e) => setDraft(Object.assign({}, draft, { accessMode: e.target.value })) }, h('option', { value: 'full' }, '完全访问 · danger-full-access（不是 OS 沙箱）'), h('option', { value: 'workspace' }, '仅工作区内 · workspace-write')))),
              h('div', { className: 'orch-actions', style: { marginTop: 2 } }, h('button', { className: 'orch-btn primary', disabled: busy, onClick: () => run(async () => { await act('updateProject', { projectId: p.id, project: { title: draft.title.trim(), brief: draft.brief.trim(), acceptance: draft.acceptance.trim(), accessMode: draft.accessMode, members: draft.members.split(/\n+/).map((x) => x.trim()).filter(Boolean) } }); setEditId('') }) }, '保存项目修改')),
              h('h4', null, '项目记忆（' + ((detail && detail.memory) || []).length + '）'),
              ((detail && detail.memory) || []).length ? (detail.memory || []).map((e) => h('div', { key: e.key, className: 'orch-entry' }, h('div', { className: 'orch-key' }, e.key), h('div', { className: 'orch-val' }, e.value), h('button', { className: 'orch-btn small danger', disabled: busy, onClick: () => run(async () => { await act('editMemory', { scope: 'project', targetId: p.id, operation: 'delete', key: e.key }); await reload(p.id) }) }, '删除'))) : h('div', { className: 'orch-muted', style: { fontSize: 11 } }, '这个项目还没有项目记忆。'),
              h('div', { className: 'orch-grid2', style: { marginTop: 8 } }, h('input', { className: 'orch-input', placeholder: '记忆键名', value: memKey, onChange: (e) => setMemKey(e.target.value) }), h('input', { className: 'orch-input', placeholder: '值（仅本项目可见）', value: memVal, onChange: (e) => setMemVal(e.target.value) })),
              h('div', { className: 'orch-muted', style: { fontSize: 11, marginTop: 5 } }, '项目记忆只供本项目负责会话/成员读取，不会自动出现在其他项目或角色共享记忆里；跨项目晋升需用户确认。'),
              h('div', { className: 'orch-actions', style: { marginTop: 8 } }, h('button', { className: 'orch-btn small primary', disabled: busy || !memKey.trim() || !memVal.trim(), onClick: () => run(async () => { await act('editMemory', { scope: 'project', targetId: p.id, operation: 'set', key: memKey.trim(), value: memVal.trim() }); setMemKey(''); setMemVal(''); await reload(p.id) }) }, '写入项目记忆')))) : null)
        }))
    }

    // v1.0.0 高级管理 · 已归档负责人（隐藏/归档原因 + 恢复）
    function ArchivesPanel(props) {
      const { st, run, busy } = props
      const list = Array.isArray(st && st.archivedLeads) ? st.archivedLeads : []
      if (!list.length) return null
      const reasonText = (a) => {
        if (a.reason === 'empty') return '空壳负责人（名下无项目）'
        const base = a.reasonLabel || (a.reason === 'native' ? 'DSH 原生归档' : '插件归档')
        return base + (!a.nativeArchived && a.reason === 'plugin' ? '（已隐藏）' : '')
      }
      return h('div', { className: 'ov10-archives', 'data-orch': 'archived-leads' },
        h('h3', { className: 'ov10-archives-title' }, '已归档负责人（' + String(list.length) + '）'),
        h('div', { className: 'ov10-archives-sub' }, '归档或隐藏的负责人不在首页、负责人列表、全部项目与 KPI 中显示；底层数据完整保留。恢复后其项目回到列表（保持暂停/待确认状态，不自动重跑任务），已取消任务不会复活。'),
        list.map((a) => h('div', { key: a.id, className: 'ov10-archive-row', 'data-orch': 'archived-lead', 'data-orch-lead': a.id },
          h('div', { className: 'ov10-archive-info' },
            h('span', { className: 'ov10-archive-name' }, a.name || '负责人'),
            h('span', { className: 'ov10-archive-meta' }, reasonText(a) + ' · 项目 ' + String(a.projectCount !== undefined ? a.projectCount : (Array.isArray(a.projectIds) ? a.projectIds.length : 0)) + ' · 已取消任务 ' + String(a.cancelledTaskCount || 0) + ' · 归档于 ' + fmt(a.archivedAt)),
            a.lost ? h('span', { className: 'ov10-archive-meta' }, '会话失联' + (a.lostReason ? '：' + a.lostReason : '')) : null,
            a.nativeArchived ? h('span', { className: 'ov10-archive-meta' }, 'DSH 原生会话已归档') : null),
          h('div', { className: 'ov10-arch-actions' },
            h('button', { type: 'button', className: 'orch-btn small primary', disabled: busy, 'data-orch': 'restore-lead', onClick: () => run(async () => { await act('restoreLead', { leadId: a.id }); await refresh() }) }, '恢复负责人')))))
    }

    // v1.1.1 原生侧栏显示设置：未归档成员会话与角色工作区默认显示；开关只控制是否显示已归档/已隐藏旧项
    function SidebarVisibilityPanel(props) {
      const st = props && props.st
      const [show, setShow] = useState(readShowArchivedHidden())
      useEffect(() => onShowArchivedHidden(() => setShow(readShowArchivedHidden())), [])
      const hidden = computeSidebarHidden(st)
      return h('div', { className: 'orch-card orch-section', 'data-orch': 'sidebar-visibility' },
        h('h3', { className: 'orch-section-title' }, '原生侧栏显示'),
        h('div', { className: 'orch-muted', style: { lineHeight: 1.7, marginBottom: 10 } }, '未归档的成员会话（常驻成员）与角色工作区默认正常显示。当前只隐藏已归档/已退役的旧项：旧会话 ' + String(hidden.sessions.length) + ' 个、旧工作区 ' + String(hidden.workspaces.length) + ' 个。关闭或卸载插件后原生侧栏自动恢复。'),
        h('label', { className: 'orch-row', style: { cursor: 'pointer', gap: 8 } },
          h('input', { type: 'checkbox', 'data-orch': 'show-archived-toggle', checked: show, onChange: (e) => writeShowArchivedHidden(!!(e && e.target && e.target.checked)) }),
          h('span', { style: { fontSize: 12 } }, '显示已归档/隐藏项（归档负责人 / 旧会话）')))
    }
    function Page(props) {
      const [snap, setSnap] = useState(snapshot)
      const [tab, setTab] = useState('overview')
      const [busy, setBusy] = useState(false)
      const [taskQuery, setTaskQuery] = useState({ nonce: 0, projectId: '', taskId: '' })
      useEffect(() => subscribe(setSnap), [])
      useEffect(() => { if (tab === 'profiles' || tab === 'memory') refresh() }, [tab])
      async function run(fn) { if (busy) return; setBusy(true); publish({ error: '' }); try { await fn() } catch (e) { publish({ error: e && e.message || String(e) }) } finally { setBusy(false) } }
      const st = snap.state
      const onboarded = !!(st && st.preferences && st.preferences.onboarding && st.preferences.onboarding.completed)
      if (!st) return h('div', { className: 'orch-root' }, h('style', null, CSS), h('div', { className: 'orch-wrap' }, h('div', { className: 'orch-head' }, h('div', { className: 'orch-brand' }, h('div', { className: 'orch-logo' }, icon()), h('div', null, h('h1', { className: 'orch-title' }, '工作区与会话协作台'), h('div', { className: 'orch-sub' }, '角色可复用 · 主从编排 · 记忆治理与持久通知'))), h('button', { className: 'orch-btn', onClick: refresh }, '刷新')), h(Banner, { snap }), snap.loading ? h('div', { className: 'orch-empty' }, '正在读取调度状态…') : h('div', { className: 'orch-empty' }, '调度台暂时不可用；点击刷新重试。')))
      const count = (s) => Number((st.taskCounts && st.taskCounts[s]) || 0)
      const total = st.taskTotal !== undefined ? st.taskTotal : Object.keys(st.tasks || {}).length
      const unread = st.unread !== undefined ? st.unread : (st.inbox || []).filter((m) => !m.readAt).length
      const active = st.runtime && st.runtime.main
      const tabs = [['overview', '总览'], ['tasks', '任务 ' + total], ['profiles', '通用档案与偏好'], ['roles', '角色与专长'], ['memory', '记忆与状态（高级）'], ['inbox', '通知' + (unread ? ' · ' + unread : '')], ['audit', '审计'], ['settings', '设置']]
      const selectTask = (id) => { setTaskQuery((q) => ({ nonce: q.nonce + 1, projectId: '', taskId: id || '' })); setTab('tasks') }
      const selectProjectTasks = (projectId, taskId) => { setTaskQuery((q) => ({ nonce: q.nonce + 1, projectId: projectId || '', taskId: taskId || '' })); setTab('tasks') }
      const openSession = (sessionId) => { openNativeSession(sessionId) }
      return h('div', { className: 'orch-root' }, h('style', null, CSS), h('div', { className: 'orch-wrap' },
        h('div', { className: 'orch-head' }, h('div', { className: 'orch-brand' }, h('div', { className: 'orch-logo' }, icon()), h('div', null, h('h1', { className: 'orch-title' }, props && props.onBack ? '高级管理' : '主从调度台'), h('div', { className: 'orch-sub' }, props && props.onBack ? '项目工作台 · 全部既有调度、治理与调试功能' : '通用档案 · 明说才记 · 一任务一负责成员 · 可插拔'))), h('div', { className: 'orch-row' }, unread ? chip(unread + ' 条未读通知', 'amber') : null, props && props.onBack ? h('button', { className: 'orch-btn', onClick: props.onBack }, '← 返回项目工作台') : null, h('button', { className: 'orch-btn', disabled: busy, onClick: refresh }, '刷新'))),
        h(Banner, { snap }), busy ? h('div', { className: 'orch-muted', style: { marginBottom: 8, fontSize: 11 } }, '正在提交…') : null,
        !onboarded ? h(PreferencesForm, { st, run, busy }) : !st.mainWorkspaceId ? h(EmptySetup, { st, busy, run }) : h(React.Fragment, null,
          h('div', { className: 'orch-card orch-hero' }, h('div', { className: 'orch-hero-top' }, h('div', null, h('div', { className: 'orch-kicker' }, 'PRIMARY WORKSPACE'), h('h2', { className: 'orch-hero-name' }, active ? active.title : (st.workspaces[st.mainWorkspaceId] || {}).name || st.mainWorkspaceId), h('div', { className: 'orch-path' }, active ? active.path : '')), h('div', { className: 'orch-row' }, chip('★ 唯一主工作区', 'blue'), chip('新建会话 → 总控', 'purple'), chip('仅协调工具', 'gray')))),
          h(RoleProposalPanel, { st, run, busy }),
          h(LeadWaitPanel, { st, selectProjectTasks, openSession }),
          h(ArchivesPanel, { st, run, busy }),
          h(SidebarVisibilityPanel, { st }),
          h('div', { className: 'orch-stats' }, [['执行中', count('running'), '#9bc0ff'], ['排队', count('queued'), '#aeb8c9'], ['待确认', count('blocked') + count('interrupted'), '#f3c879'], ['已完成', count('completed'), '#81dcad'], ['未读通知', unread, '#c5b3ff']].map((s) => h('div', { key: s[0], className: 'orch-stat' }, h('div', { className: 'orch-stat-n', style: { color: s[2] } }, s[1]), h('div', { className: 'orch-stat-l' }, s[0])))),
          h('div', { className: 'orch-tabs' }, tabs.map((t) => h('button', { key: t[0], className: 'orch-tab ' + (tab === t[0] ? 'active' : ''), onClick: () => setTab(t[0]) }, t[1]))),
          tab === 'overview' ? h(Overview, { st, selectTask, setTab, run, busy }) : null,
          tab === 'tasks' ? h(TasksTab, { st, run, busy, taskQuery }) : null,
          tab === 'profiles' ? h(ProfilesTab, { st, run, busy }) : null,
          tab === 'roles' ? h(RolesTab, { st, run, busy }) : null,
          tab === 'memory' ? h(MemoryTab, { st, run, busy }) : null,
          tab === 'inbox' ? h(InboxTab, { st, run, busy }) : null,
          tab === 'audit' ? h(AuditTab, { refreshKey: (st.auditTotal || 0) + '|' + total }) : null,
          tab === 'settings' ? h(SettingsTab, { st, run, busy }) : null
        )
      ))
    }
    // ===================== v0.8 AI 项目指挥台 =====================
    const V8_STATE_META = {
      awaiting_user: { label: '等你决定', tone: 'violet', icon: 'wait' },
      error: { label: '异常', tone: 'red', icon: 'alert' },
      paused: { label: '已暂停', tone: 'gray', icon: 'pause' },
      active: { label: '推进中', tone: 'cyan', icon: 'pulse' },
      lead_idle: { label: '待负责人推进', tone: 'amber', icon: 'lead' },
      done: { label: '已完成', tone: 'green', icon: 'check' },
      cancelled: { label: '已取消', tone: 'gray', icon: 'close' },
    }
    const V8_TEAM_LABELS = { lost: '会话失联', running: '执行中', submitted: '待验收', blocked: '待指示', needs_report: '待补交付', interrupted: '中断待确认', queued: '排队中', waiting: '等前置任务', completed: '已完成', failed: '失败', cancelled: '已取消', idle: '待命' }
    const V8_TEAM_ORDER = ['lost', 'running', 'submitted', 'blocked', 'needs_report', 'interrupted', 'queued', 'waiting']
    const V8_ROLE_HINT = '项目负责人 · 负责拆解、分派与验收'
    const V8_ICONS = {
      dot: [['circle', { cx: 12, cy: 12, r: 4, fill: 'currentColor', stroke: 'none' }]],
      wait: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 7v5l3 2' }]],
      alert: [['path', { d: 'M12 3l9 16H3z' }], ['path', { d: 'M12 10v4' }], ['circle', { cx: 12, cy: 16.8, r: 0.7, fill: 'currentColor' }]],
      pause: [['rect', { x: 7, y: 5, width: 3.4, height: 14, rx: 1.2 }], ['rect', { x: 13.6, y: 5, width: 3.4, height: 14, rx: 1.2 }]],
      play: [['path', { d: 'M8 5l11 7-11 7z' }]],
      pulse: [['path', { d: 'M3 12h4l2.5-6 4 12 2.5-6h5' }]],
      lead: [['circle', { cx: 12, cy: 8, r: 3.4 }], ['path', { d: 'M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5' }]],
      check: [['path', { d: 'M5 12.5l4.5 4.5L19 7.5' }]],
      close: [['path', { d: 'M6 6l12 12M18 6L6 18' }]],
      edit: [['path', { d: 'M4 20h4l10-10-4-4L4 16z' }], ['path', { d: 'M13.5 5.5l4 4' }]],
      open: [['path', { d: 'M7 17L17 7M9 7h8v8' }]],
      user: [['circle', { cx: 12, cy: 8, r: 3.6 }], ['path', { d: 'M4.5 20c1-4 4-6 7.5-6s6.5 2 7.5 6' }]],
      team: [['circle', { cx: 9, cy: 8, r: 3 }], ['path', { d: 'M2.5 19c.7-3 3-4.6 6.5-4.6s5.8 1.6 6.5 4.6' }], ['circle', { cx: 17, cy: 9, r: 2.4 }], ['path', { d: 'M16 14.6c2.6.2 4.3 1.5 5 3.9' }]],
      clock: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 7.5V12l3 1.8' }]],
      branch: [['circle', { cx: 6, cy: 5, r: 2.2 }], ['circle', { cx: 6, cy: 19, r: 2.2 }], ['circle', { cx: 18, cy: 12, r: 2.2 }], ['path', { d: 'M6 7.2v9.6M8.2 5h3.3c3 0 4.3 2.5 4.3 5v.5M8.2 19h3.3c3 0 4.3-2.5 4.3-5v-.5' }]],
      chevron: [['path', { d: 'M9 6l6 6-6 6' }]],
      spark: [['path', { d: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z' }]],
      flag: [['path', { d: 'M5 21V4M5 4h12l-2.5 4L17 12H5' }]],
    }
    function v8Icon(name, size) {
      const s = size || 14
      const parts = V8_ICONS[name] || V8_ICONS.dot
      return h('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false' }, parts.map((p, i) => h(p[0], Object.assign({ key: i }, p[1]))))
    }
    function v8StateMeta(state) { return V8_STATE_META[state] || { label: state || '未知', tone: 'gray', icon: 'dot' } }
    function v8Clip(v, n) { const s = String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s }
    function v8Initial(name, fallback) {
      const s = String(name === undefined || name === null ? '' : name).replace(/^[〔\[\(【\s]+/, '').replace(/^[^0-9A-Za-z\u4e00-\u9fa5]+/, '')
      return (s[0] || fallback || '·').toUpperCase()
    }
    function v8TeamTone(state) {
      if (state === 'lost' || state === 'interrupted' || state === 'failed') return 'red'
      if (state === 'submitted' || state === 'blocked' || state === 'needs_report') return 'amber'
      if (state === 'running' || state === 'queued' || state === 'waiting') return 'cyan'
      return 'gray'
    }
    function v8TaskTone(status) {
      const t = STATUS[status] && STATUS[status][1]
      const map = { blue: 'cyan', amber: 'amber', red: 'red', green: 'green', purple: 'violet', gray: 'gray' }
      return map[t] || 'gray'
    }
    function v8SessionKey(t) { return t.sessionId || ('name:' + (t.assigneeName || '') + ':' + (t.roleRef || '') + ':' + (t.seat || 1)) }
    function v8RoleName(roles, rid) { const r = roles && roles[rid]; return (r && (r.label || r.name)) || rid || '' }
    // 无服务端 signal 时的客户端兜底推导（与后端 deriveProjectSignal 同一套优先级与分类）
    function v8DeriveSignal(p, st) {
      const s = st || {}
      const allTasks = Array.isArray(s.tasks) ? s.tasks : (s.activeTasks || [])
      const tasks = (allTasks || []).filter((t) => t && t.projectId === p.id)
      const questions = (Array.isArray(s.userQuestions) ? s.userQuestions : Object.values(s.userQuestions || {})).filter((q) => q && q.projectId === p.id && (q.status === undefined || q.status === 'open'))
      const proposals = (Array.isArray(s.roleProposals) ? s.roleProposals : []).filter((r) => r && r.status === 'pending' && r.projectId === p.id)
      const roles = s.roles || {}
      const lostSessions = new Set()
      for (const id of Object.keys(s.sessions || {})) if (s.sessions[id] && s.sessions[id].lost) lostSessions.add(id)
      const waiting = { question: questions.length, proposal: proposals.length, running: 0, review: 0, owner: 0, dependency: 0, queued: 0, interrupt: 0, lost: 0, failed: 0 }
      const teamMap = new Map(); const byCat = {}; let lastActivityAt = p.updatedAt || null
      const bump = (v) => { if (v && String(v).localeCompare(String(lastActivityAt || '')) > 0) lastActivityAt = v }
      for (const t of tasks) {
        bump(t.updatedAt); if (t.activity && t.activity.lastActivityAt) bump(t.activity.lastActivityAt)
        let cat = null
        if (t.status === 'failed') { waiting.failed++; (byCat.failed = byCat.failed || []).push(t); continue }
        if (t.status === 'interrupted') cat = 'interrupt'
        else if (t.lostBlocked || ((t.status === 'running' || t.status === 'queued' || t.status === 'waiting') && t.sessionId && lostSessions.has(t.sessionId))) cat = 'lost'
        else if (t.status === 'submitted') cat = 'review'
        else if (t.status === 'blocked' || t.status === 'needs_report') cat = 'owner'
        else if (t.status === 'running') cat = 'running'
        else if (t.status === 'queued') cat = 'queued'
        else if (t.status === 'waiting') cat = 'dependency'
        if (!cat) continue
        waiting[cat]++
        ;(byCat[cat] = byCat[cat] || []).push(t)
        const key = v8SessionKey(t)
        const cur = teamMap.get(key)
        const state = cat === 'lost' ? 'lost' : t.status
        const rec = t.sessionId && s.sessions && s.sessions[t.sessionId] || null
        const entry = {
          key, sessionId: t.sessionId || null, name: t.assigneeName || (rec && rec.name) || t.roleRef || '成员',
          roleRef: t.roleRef || (rec && rec.roleRef) || null,
          roleLabel: (rec && rec.roleLabel) || v8RoleName(roles, t.roleRef || (rec && rec.roleRef)),
          specialtyRef: t.specialtyRef || (rec && rec.specialtyRef) || null,
          specialtyLabel: t.specialtyLabel || (rec && rec.specialtyLabel) || null,
          seat: Number(t.seat || (rec && rec.seat) || 1) || 1,
          state, stateLabel: V8_TEAM_LABELS[state] || state, category: cat, taskId: t.id,
          taskTitle: v8Clip(t.title, 80), progress: v8Clip(t.lastProgress || t.blocker || t.error || '', 100),
          updatedAt: t.updatedAt || null, lastActivityAt: (t.activity && t.activity.lastActivityAt) || null, taskCount: 1,
        }
        if (!cur) teamMap.set(key, entry)
        else { cur.taskCount++; const ci = V8_TEAM_ORDER.indexOf(cur.state); const ni = V8_TEAM_ORDER.indexOf(state); if (ni >= 0 && (ci < 0 || ni < ci)) { const n = cur.taskCount; Object.assign(cur, entry, { taskCount: n }) } }
      }
      const team = Array.from(teamMap.values()).sort((a, b) => { const ai = V8_TEAM_ORDER.indexOf(a.state); const bi = V8_TEAM_ORDER.indexOf(b.state); return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) })
      const ownerRec = p.ownerSessionId && s.sessions && s.sessions[p.ownerSessionId] || null
      if (ownerRec && ownerRec.lastUpdateAt) bump(ownerRec.lastUpdateAt)
      const owner = p.ownerSessionId ? {
        sessionId: p.ownerSessionId, name: (ownerRec && ownerRec.name) || '未指定负责会话',
        roleRef: (ownerRec && ownerRec.roleRef) || 'dispatcher',
        roleLabel: (ownerRec && ownerRec.roleLabel) || v8RoleName(roles, (ownerRec && ownerRec.roleRef) || 'dispatcher') || '负责人',
        lost: !!(ownerRec && ownerRec.lost), found: !!ownerRec,
      } : null
      let state
      if (waiting.question + waiting.proposal > 0) state = 'awaiting_user'
      else if (waiting.interrupt + waiting.lost + waiting.failed > 0) state = 'error'
      else if (p.status === 'paused') state = 'paused'
      else if (waiting.running + waiting.queued + waiting.dependency > 0) state = 'active'
      else if (p.status === 'done') state = 'done'
      else if (p.status === 'cancelled') state = 'cancelled'
      else state = 'lead_idle'
      const first = (c) => (byCat[c] || [])[0] || {}
      let stuck
      if (waiting.question > 0) stuck = { kind: 'question', text: '等你决定：' + v8Clip(questions[0].question, 60) }
      else if (waiting.proposal > 0) stuck = { kind: 'proposal', text: '等你批准专长提案：' + v8Clip(proposals[0].name || proposals[0].label || '', 40) }
      else if (waiting.lost > 0) stuck = { kind: 'lost', text: '会话失联，等负责人处理「' + v8Clip(first('lost').title, 40) + '」' }
      else if (waiting.interrupt > 0) stuck = { kind: 'interrupt', text: '中断待确认：' + v8Clip(first('interrupt').title, 40) }
      else if (waiting.failed > 0) stuck = { kind: 'failed', text: '任务失败待处理：' + v8Clip(first('failed').title, 40) }
      else if (state === 'paused') stuck = { kind: 'paused', text: '项目已暂停，继续后才会恢复推进' }
      else if (waiting.review > 0) stuck = { kind: 'review', text: '已提交，等负责人验收「' + v8Clip(first('review').title, 40) + '」' }
      else if (waiting.owner > 0) stuck = { kind: 'owner', text: '等负责人处理「' + v8Clip(first('owner').title, 40) + '」' }
      else if (waiting.running > 0) stuck = { kind: 'running', text: '等' + (first('running').assigneeName || '成员') + '完成「' + v8Clip(first('running').title, 40) + '」' }
      else if (waiting.queued > 0) stuck = { kind: 'queued', text: '排队等待并发名额「' + v8Clip(first('queued').title, 40) + '」' }
      else if (waiting.dependency > 0) stuck = { kind: 'dependency', text: '等前置任务完成「' + v8Clip(first('dependency').title, 40) + '」' }
      else if (state === 'done') stuck = { kind: 'done', text: '项目已完成' }
      else if (state === 'cancelled') stuck = { kind: 'cancelled', text: '项目已取消' }
      else stuck = { kind: 'lead_idle', text: '暂无在途任务，待负责人推进' }
      const doneTasks = tasks.filter((t) => t.status === 'completed').sort((a, b) => String(b.completedAt || b.updatedAt || '').localeCompare(String(a.completedAt || a.updatedAt || '')))
      const dt = doneTasks[0]
      const latestDone = dt ? { taskId: dt.id, title: v8Clip(dt.title, 80), assigneeName: dt.assigneeName || '', completedAt: dt.completedAt || dt.updatedAt || null } : null
      if (latestDone && latestDone.completedAt) bump(latestDone.completedAt)
      return { state, stateLabel: v8StateMeta(state).label, waiting, team, owner, stuck, lastActivityAt, latestDone, activeCount: waiting.running + waiting.queued + waiting.dependency }
    }
    function v8Signal(p, st) {
      if (p && p.state && p.waiting && Array.isArray(p.team)) {
        const w = p.waiting || {}
        return { state: p.state, stateLabel: p.stateLabel || v8StateMeta(p.state).label, waiting: w, team: p.team, owner: p.owner || null, stuck: p.stuck || null, lastActivityAt: p.lastActivityAt || p.updatedAt || null, latestDone: p.latestDone || null, activeCount: Number(p.activeCount) || ((Number(w.running) || 0) + (Number(w.queued) || 0) + (Number(w.dependency) || 0)) }
      }
      return v8DeriveSignal(p, st)
    }
    function v8WaitingPills(sig) {
      const w = (sig && sig.waiting) || {}
      const n = (k) => Number(w[k]) || 0
      const out = []
      if (n('question') + n('proposal') > 0) out.push({ key: 'question', label: '等你决定 ' + (n('question') + n('proposal')), tone: 'violet' })
      if (n('running') > 0) out.push({ key: 'running', label: '等成员执行 ' + n('running'), tone: 'cyan' })
      if (n('review') > 0) out.push({ key: 'review', label: '等负责人验收 ' + n('review'), tone: 'amber' })
      if (n('owner') > 0) out.push({ key: 'owner', label: '等负责人处理 ' + n('owner'), tone: 'amber' })
      if (n('queued') > 0) out.push({ key: 'queued', label: '排队等待 ' + n('queued'), tone: 'gray' })
      if (n('dependency') > 0) out.push({ key: 'dependency', label: '等前置任务 ' + n('dependency'), tone: 'gray' })
      if (n('interrupt') > 0) out.push({ key: 'interrupt', label: '中断待确认 ' + n('interrupt'), tone: 'red' })
      if (n('lost') > 0) out.push({ key: 'lost', label: '会话失联 ' + n('lost'), tone: 'red' })
      if (n('failed') > 0) out.push({ key: 'failed', label: '失败待处理 ' + n('failed'), tone: 'red' })
      return out
    }
    function v8Kpis(st, projects, questions, proposals) {
      const list = Array.isArray(projects) ? projects : Object.values(projects || {})
      const active = list.filter((p) => !['done', 'cancelled'].includes(p.status))
      const qLen = Array.isArray(questions) ? questions.length : 0
      const pLen = Array.isArray(proposals) ? proposals.length : 0
      let qn = 0, pn = 0, running = 0, review = 0, ownerWait = 0, queued = 0, dep = 0, err = 0
      for (const p of active) {
        const w = v8Signal(p, st).waiting || {}
        qn += Number(w.question) || 0; pn += Number(w.proposal) || 0
        running += Number(w.running) || 0; review += Number(w.review) || 0; ownerWait += Number(w.owner) || 0
        queued += Number(w.queued) || 0; dep += Number(w.dependency) || 0
        err += (Number(w.interrupt) || 0) + (Number(w.lost) || 0) + (Number(w.failed) || 0)
      }
      const q = Math.max(qn, qLen); const pp = Math.max(pn, pLen)
      return [
        { key: 'active', label: '进行中项目', value: active.length, hint: '尚未完成或取消', tone: 'cyan', icon: 'pulse', filter: 'all' },
        { key: 'decide', label: '等你决定', value: q + pp, hint: '问题 ' + q + ' · 专长提案 ' + pp, tone: 'violet', icon: 'wait', filter: 'decide' },
        { key: 'running', label: '成员执行中', value: running, hint: '正在执行的任务', tone: 'cyan', icon: 'team', filter: 'running' },
        { key: 'owner', label: '待负责人处理', value: review + ownerWait, hint: '待验收 ' + review + ' · 待处理 ' + ownerWait, tone: 'amber', icon: 'lead', filter: 'owner' },
        { key: 'queue', label: '排队与前置等待', value: queued + dep, hint: '排队 ' + queued + ' · 等前置 ' + dep, tone: 'gray', icon: 'clock', filter: 'queue' },
        { key: 'error', label: '异常卡点', value: err, hint: '失联 ' + active.reduce((n, p) => n + (Number((v8Signal(p, st).waiting || {}).lost) || 0), 0) + ' · 中断/失败 ' + active.reduce((n, p) => n + (Number((v8Signal(p, st).waiting || {}).interrupt) || 0) + (Number((v8Signal(p, st).waiting || {}).failed) || 0), 0), tone: 'red', icon: 'alert', filter: 'error' },
      ]
    }
    function v8MatchFilter(sig, filter) {
      if (!filter || filter === 'all') return true
      const w = (sig && sig.waiting) || {}
      if (filter === 'decide') return sig.state === 'awaiting_user' || (Number(w.question) || 0) + (Number(w.proposal) || 0) > 0
      if (filter === 'running') return (Number(w.running) || 0) > 0
      if (filter === 'owner') return (Number(w.review) || 0) + (Number(w.owner) || 0) > 0
      if (filter === 'queue') return (Number(w.queued) || 0) + (Number(w.dependency) || 0) > 0
      if (filter === 'error') return sig.state === 'error' || (Number(w.interrupt) || 0) + (Number(w.lost) || 0) + (Number(w.failed) || 0) > 0
      return true
    }
    function v8PauseAction(p) {
      const s = p && p.status
      if (s === 'paused') return { action: 'resume', label: '继续项目', next: 'open', disabled: false, reason: '' }
      if (s === 'open' || s === 'in_progress') return { action: 'pause', label: '暂停项目', next: 'paused', disabled: false, reason: '' }
      if (s === 'done') return { action: 'pause', label: '暂停项目', next: 'paused', disabled: true, reason: '项目已完成，不能暂停或继续' }
      if (s === 'cancelled') return { action: 'pause', label: '暂停项目', next: 'paused', disabled: true, reason: '项目已取消，不能暂停或继续' }
      return { action: 'pause', label: '暂停项目', next: 'paused', disabled: true, reason: '当前状态不支持暂停或继续' }
    }
    function v8Lanes(team, tasks) {
      const list = Array.isArray(tasks) ? tasks : []
      const byKey = new Map()
      for (const m of (team || [])) {
        const key = m.key || v8SessionKey(m)
        byKey.set(key, { key, member: m, active: [], done: [] })
      }
      for (const t of list) {
        if (!t) continue
        const key = v8SessionKey(t)
        if (!byKey.has(key)) {
          if (['completed', 'cancelled'].includes(t.status)) continue
          byKey.set(key, { key, member: { key, sessionId: t.sessionId || null, name: t.assigneeName || t.roleRef || '成员', roleRef: t.roleRef || null, roleLabel: v8TeamRoleLabel(t), specialtyLabel: t.specialtyLabel || null, seat: t.seat || 1, state: t.lostBlocked ? 'lost' : t.status, stateLabel: V8_TEAM_LABELS[t.status] || t.status }, active: [], done: [] })
        }
        const lane = byKey.get(key)
        if (t.status === 'completed') lane.done.push(t)
        else if (t.status !== 'cancelled') lane.active.push(t)
      }
      for (const lane of byKey.values()) {
        lane.active.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
        lane.done.sort((a, b) => String(b.completedAt || b.updatedAt || '').localeCompare(String(a.completedAt || a.updatedAt || '')))
      }
      return Array.from(byKey.values())
    }
    function v8TeamRoleLabel(t) { return t && (t.roleLabel || t.roleRef || '') || '' }
    function v8Avatar(name, label, tone, size) {
      const cls = 'ov8-avatar' + (tone ? ' ov8-tone-' + tone : '')
      const stl = size ? { width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.4)) } : null
      return h('div', { className: cls, style: stl, 'aria-hidden': 'true' }, v8Initial(name, v8Initial(label, '·')))
    }
    // ===================== v0.8 AI 项目指挥台 · 样式 =====================
    const V8_CSS = [
      '.ov8 { --ov8-bg:#0a0e17; --ov8-text:#e9edf6; --ov8-text-2:#b9c2d4; --ov8-muted:#7e899e; --ov8-line:rgba(148,163,184,.16); --ov8-line-2:rgba(148,163,184,.09); --ov8-panel:rgba(148,163,184,.075); --ov8-panel-2:rgba(148,163,184,.045); --ov8-radius:20px; --ov8-shadow:0 18px 50px rgba(2,6,16,.45); color:var(--ov8-text); background-color:var(--ov8-bg); background-image: radial-gradient(1100px 520px at 8% -12%, rgba(99,102,241,.26), transparent 62%), radial-gradient(900px 480px at 96% -10%, rgba(45,212,191,.14), transparent 62%), radial-gradient(760px 420px at 58% 4%, rgba(168,85,247,.16), transparent 66%); font-family: "Inter", "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif; min-height:100%; position:relative; -webkit-font-smoothing:antialiased; }',
      '.ov8, .ov8 * { box-sizing:border-box; } .ov8 .ov8-wrap { max-width:1480px; margin:0 auto; padding:28px 32px 56px; }',
      '.ov8 .ov8-head { display:flex; flex-wrap:wrap; align-items:flex-end; justify-content:space-between; gap:16px; margin-bottom:18px; } .ov8 .ov8-brand { display:flex; align-items:center; gap:14px; min-width:0; } .ov8 .ov8-logo { width:46px; height:46px; display:grid; place-items:center; border-radius:14px; color:#dfe6ff; background:linear-gradient(140deg, rgba(124,140,255,.35), rgba(79,209,197,.16)); border:1px solid rgba(160,180,255,.28); box-shadow:0 8px 24px rgba(80,100,255,.18); flex:0 0 auto; } .ov8 .ov8-title { margin:0; font-size:32px; line-height:1.15; font-weight:680; letter-spacing:-.2px; background-image:linear-gradient(92deg,#f4f7ff 0%,#c7d2ff 55%,#a7f0e4 100%); -webkit-background-clip:text; background-clip:text; color:transparent; -webkit-text-fill-color:transparent; } .ov8 .ov8-sub { margin-top:6px; font-size:13px; color:var(--ov8-muted); } .ov8 .ov8-head-actions { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }',
      '.ov8 .ov8-btn { display:inline-flex; align-items:center; justify-content:center; gap:6px; height:36px; padding:0 14px; border-radius:11px; border:1px solid var(--ov8-line); background:var(--ov8-panel); color:var(--ov8-text); font-size:13px; font-weight:520; cursor:pointer; white-space:nowrap; transition:background .18s ease, border-color .18s ease, transform .18s ease, box-shadow .18s ease; } .ov8 .ov8-btn:hover:not(:disabled) { background:rgba(148,163,184,.15); border-color:rgba(148,163,184,.3); } .ov8 .ov8-btn:disabled { opacity:.42; cursor:not-allowed; } .ov8 .ov8-btn.primary { border-color:rgba(140,158,255,.5); background:linear-gradient(135deg, rgba(99,102,241,.88), rgba(59,130,246,.78)); color:#f5f7ff; box-shadow:0 6px 18px rgba(79,90,230,.25); } .ov8 .ov8-btn.ghost { background:transparent; } .ov8 .ov8-btn.cta { height:42px; padding:0 18px; font-size:14px; font-weight:640; border-radius:13px; border-color:rgba(175,150,255,.55); background:linear-gradient(120deg, #6d5efc 0%, #4f7dfb 45%, #2ec5c0 100%); color:#fff; box-shadow:0 10px 30px rgba(86,102,255,.35); } .ov8 .ov8-btn.cta:hover:not(:disabled) { transform:translateY(-1px); box-shadow:0 14px 34px rgba(86,102,255,.42); background:linear-gradient(120deg, #7a6cff 0%, #5b88ff 45%, #38d2cc 100%); } .ov8 .ov8-btn.small { height:30px; padding:0 11px; font-size:12px; border-radius:9px; } .ov8 .ov8-btn.danger { border-color:rgba(255,123,138,.35); color:#ffb3bd; background:rgba(255,123,138,.08); }',
      '.ov8 .ov8-tone-cyan { --tc:#5ad4f0; --tc-bg:rgba(90,212,240,.12); --tc-line:rgba(90,212,240,.34); } .ov8 .ov8-tone-violet { --tc:#b39bff; --tc-bg:rgba(179,155,255,.13); --tc-line:rgba(179,155,255,.36); } .ov8 .ov8-tone-amber { --tc:#f5b85a; --tc-bg:rgba(245,184,90,.12); --tc-line:rgba(245,184,90,.34); } .ov8 .ov8-tone-red { --tc:#ff8494; --tc-bg:rgba(255,132,148,.12); --tc-line:rgba(255,132,148,.36); } .ov8 .ov8-tone-green { --tc:#5bd69a; --tc-bg:rgba(91,214,154,.12); --tc-line:rgba(91,214,154,.34); } .ov8 .ov8-tone-gray { --tc:#9aa6bb; --tc-bg:rgba(154,166,187,.10); --tc-line:rgba(154,166,187,.26); }',
      '.ov8 .ov8-kpis { display:grid; grid-template-columns:repeat(6, minmax(0,1fr)); gap:10px; margin:4px 0 24px; } .ov8 .ov8-kpi { --tc:#9aa6bb; --tc-bg:rgba(154,166,187,.10); --tc-line:rgba(154,166,187,.26); display:flex; align-items:center; gap:12px; text-align:left; padding:14px 16px; border-radius:16px; border:1px solid var(--ov8-line); background:var(--ov8-panel); backdrop-filter:blur(14px); -webkit-backdrop-filter:blur(14px); color:var(--ov8-text); cursor:pointer; transition:transform .18s ease, border-color .18s ease, background .18s ease, box-shadow .18s ease; min-width:0; } .ov8 .ov8-kpi:hover { transform:translateY(-2px); border-color:var(--tc-line); box-shadow:0 10px 26px rgba(2,6,16,.35); } .ov8 .ov8-kpi.active { border-color:var(--tc-line); background:var(--tc-bg); box-shadow:0 0 0 1px var(--tc-line) inset, 0 10px 26px rgba(2,6,16,.3); } .ov8 .ov8-kpi-icon { flex:0 0 auto; width:34px; height:34px; display:grid; place-items:center; border-radius:11px; color:var(--tc); background:var(--tc-bg); border:1px solid var(--tc-line); } .ov8 .ov8-kpi-body { display:flex; flex-direction:column; min-width:0; line-height:1.2; } .ov8 .ov8-kpi-value { font-size:24px; font-weight:700; font-variant-numeric:tabular-nums; letter-spacing:-.3px; } .ov8 .ov8-kpi-label { font-size:12px; color:var(--ov8-text-2); margin-top:3px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; } .ov8 .ov8-kpi-hint { font-size:10.5px; color:var(--ov8-muted); margin-top:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.ov8 .ov8-badge { display:inline-flex; align-items:center; gap:6px; padding:4px 10px 4px 8px; border-radius:999px; font-size:11.5px; font-weight:620; color:var(--tc); background:var(--tc-bg); border:1px solid var(--tc-line); white-space:nowrap; flex:0 0 auto; } .ov8 .ov8-badge-icon { display:inline-flex; align-items:center; } .ov8 .ov8-pulse { width:7px; height:7px; border-radius:50%; background:var(--tc); flex:0 0 auto; } .ov8 .ov8-pulse.on { animation:ov8-breathe 2.4s ease-in-out infinite; } @keyframes ov8-breathe { 0%,100% { opacity:.45; transform:scale(.82); } 50% { opacity:1; transform:scale(1.18); } }',
      '.ov8 .ov8-sec-head { display:flex; align-items:center; justify-content:space-between; gap:12px; margin:6px 0 12px; flex-wrap:wrap; } .ov8 .ov8-sec-title { display:flex; align-items:center; gap:8px; margin:0; font-size:18px; font-weight:650; } .ov8 .ov8-sec-count { font-size:12px; color:var(--ov8-muted); font-variant-numeric:tabular-nums; } .ov8 .ov8-section { margin-bottom:22px; } .ov8 .ov8-filter-chip { display:inline-flex; align-items:center; gap:6px; font-size:12px; color:var(--ov8-text-2); }',
      '.ov8 .ov8-decide-list { display:grid; grid-template-columns:repeat(auto-fill, minmax(320px, 1fr)); gap:12px; } .ov8 .ov8-decide { border:1px solid rgba(179,155,255,.32); background:linear-gradient(150deg, rgba(179,155,255,.14), rgba(148,163,184,.05)); border-radius:18px; padding:16px 18px; display:flex; flex-direction:column; gap:8px; backdrop-filter:blur(14px); -webkit-backdrop-filter:blur(14px); } .ov8 .ov8-decide-title { font-size:12px; font-weight:650; color:#c9b6ff; letter-spacing:.2px; } .ov8 .ov8-decide-q { font-size:14px; line-height:1.65; white-space:pre-wrap; overflow-wrap:anywhere; } .ov8 .ov8-decide-meta { font-size:12px; color:var(--ov8-muted); white-space:pre-wrap; overflow-wrap:anywhere; }',
      '.ov8 .ov8-grid { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:16px; }',
      '.ov8 .ov8-card { --tc:#9aa6bb; --tc-bg:rgba(154,166,187,.10); --tc-line:rgba(154,166,187,.26); position:relative; display:flex; flex-direction:column; border-radius:var(--ov8-radius); border:1px solid var(--ov8-line); background:linear-gradient(160deg, rgba(148,163,184,.10), rgba(148,163,184,.04)); backdrop-filter:blur(18px) saturate(1.2); -webkit-backdrop-filter:blur(18px) saturate(1.2); box-shadow:0 1px 0 rgba(255,255,255,.04) inset, 0 12px 32px rgba(2,6,16,.28); overflow:hidden; transition:transform .2s ease, border-color .2s ease, box-shadow .2s ease; min-width:0; } .ov8 .ov8-card::before { content:""; position:absolute; inset:0 0 auto 0; height:2px; background:linear-gradient(90deg, transparent, var(--tc), transparent); opacity:.75; pointer-events:none; } .ov8 .ov8-card:hover { transform:translateY(-3px); border-color:var(--tc-line); box-shadow:0 0 0 1px var(--tc-line) inset, 0 22px 48px rgba(2,6,16,.45), 0 0 40px -18px var(--tc); } .ov8 .ov8-card-main { display:flex; flex-direction:column; gap:14px; padding:20px 22px 16px; cursor:pointer; outline:none; flex:1 1 auto; min-width:0; } .ov8 .ov8-card-main:focus-visible { box-shadow:inset 0 0 0 2px var(--tc-line); border-radius:18px; } .ov8 .ov8-card-top { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; } .ov8 .ov8-card-title { margin:0; font-size:18px; font-weight:660; line-height:1.35; overflow-wrap:anywhere; }',
      '.ov8 .ov8-owner { display:flex; align-items:center; gap:10px; min-width:0; } .ov8 .ov8-avatar { --tc:#b39bff; --tc-bg:rgba(179,155,255,.13); --tc-line:rgba(179,155,255,.36); flex:0 0 auto; width:34px; height:34px; border-radius:50%; display:grid; place-items:center; font-size:13px; font-weight:700; color:var(--tc); background:var(--tc-bg); border:1px solid var(--tc-line); } .ov8 .ov8-owner-body { min-width:0; flex:1 1 auto; } .ov8 .ov8-owner-name { font-size:13.5px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; } .ov8 .ov8-owner-hint { font-size:11.5px; color:var(--ov8-muted); margin-top:2px; }',
      '.ov8 .ov8-team { display:flex; flex-direction:column; gap:8px; } .ov8 .ov8-team-cap { display:flex; align-items:center; gap:6px; font-size:11px; letter-spacing:.4px; color:var(--ov8-muted); font-weight:600; } .ov8 .ov8-team-list { display:flex; flex-direction:column; gap:6px; } .ov8 .ov8-mchip { --tc:#9aa6bb; --tc-bg:rgba(154,166,187,.10); --tc-line:rgba(154,166,187,.24); border:1px solid var(--tc-line); background:var(--tc-bg); border-radius:12px; padding:8px 10px; display:flex; flex-direction:column; gap:3px; min-width:0; } .ov8 .ov8-mchip-top { display:flex; align-items:center; gap:7px; flex-wrap:wrap; min-width:0; } .ov8 .ov8-mchip-dot { width:7px; height:7px; border-radius:50%; background:var(--tc); flex:0 0 auto; } .ov8 .ov8-mchip-name { font-size:12.5px; font-weight:620; } .ov8 .ov8-mchip-role { font-size:11px; color:var(--ov8-text-2); } .ov8 .ov8-mchip-state { margin-left:auto; font-size:11px; font-weight:620; color:var(--tc); } .ov8 .ov8-mchip-task { font-size:12px; color:var(--ov8-text-2); overflow-wrap:anywhere; line-height:1.5; } .ov8 .ov8-mchip-taskcap { color:var(--ov8-muted); margin-right:6px; font-size:11px; } .ov8 .ov8-mchip-prog { font-size:11.5px; color:var(--ov8-muted); overflow-wrap:anywhere; } .ov8 .ov8-seat { font-size:10.5px; color:var(--ov8-muted); border:1px solid var(--ov8-line); border-radius:6px; padding:0 5px; } .ov8 .ov8-team-empty { display:flex; align-items:center; gap:8px; font-size:12.5px; color:var(--ov8-muted); border:1px dashed var(--ov8-line); border-radius:12px; padding:12px; } .ov8 .ov8-more { align-self:flex-start; background:none; border:0; padding:2px 0; color:#9fb0ff; font-size:12px; cursor:pointer; } .ov8 .ov8-more:hover { text-decoration:underline; }',
      '.ov8 .ov8-wait { display:flex; align-items:center; gap:8px; flex-wrap:wrap; } .ov8 .ov8-wait-cap { display:flex; align-items:center; gap:5px; font-size:11px; color:var(--ov8-muted); } .ov8 .ov8-wait-pills { display:flex; flex-wrap:wrap; gap:6px; } .ov8 .ov8-pill { --tc:#9aa6bb; --tc-bg:rgba(154,166,187,.10); --tc-line:rgba(154,166,187,.24); display:inline-flex; align-items:center; gap:5px; padding:3px 9px; border-radius:999px; font-size:11.5px; font-weight:600; color:var(--tc); background:var(--tc-bg); border:1px solid var(--tc-line); white-space:nowrap; } .ov8 .ov8-stuck-mini { display:flex; align-items:flex-start; gap:6px; font-size:12.5px; color:var(--ov8-text-2); line-height:1.55; overflow-wrap:anywhere; } .ov8 .ov8-stuck-mini svg { flex:0 0 auto; margin-top:2px; color:var(--tc); }',
      '.ov8 .ov8-card-foot { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:12px 18px; border-top:1px solid var(--ov8-line-2); background:rgba(10,14,23,.25); } .ov8 .ov8-updated { display:flex; align-items:center; gap:6px; font-size:11.5px; color:var(--ov8-muted); font-variant-numeric:tabular-nums; white-space:nowrap; } .ov8 .ov8-card-actions { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-left:auto; }',
      '.ov8 .ov8-room-backdrop { position:fixed; inset:0; z-index:55; background:rgba(4,7,14,.58); backdrop-filter:blur(6px); -webkit-backdrop-filter:blur(6px); display:flex; justify-content:flex-end; animation:ov8-fade .18s ease; } .ov8 .ov8-room { width:min(760px, 100%); height:100%; overflow:auto; background:linear-gradient(170deg, #121827, #0b0f18 60%); border-left:1px solid var(--ov8-line); box-shadow:-24px 0 60px rgba(2,6,16,.55); display:flex; flex-direction:column; color:var(--ov8-text); animation:ov8-slide .22s cubic-bezier(.2,.8,.2,1); } .ov8 .ov8-room-inner { padding:24px 26px 40px; display:flex; flex-direction:column; gap:18px; } @keyframes ov8-slide { from { transform:translateX(24px); opacity:.4; } to { transform:none; opacity:1; } } @keyframes ov8-fade { from { opacity:0; } to { opacity:1; } }',
      '.ov8 .ov8-room-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; } .ov8 .ov8-room-kicker { display:flex; align-items:center; gap:6px; font-size:11px; letter-spacing:1px; text-transform:uppercase; color:#a5b4ff; font-weight:650; } .ov8 .ov8-room-title { margin:6px 0 8px; font-size:24px; font-weight:680; line-height:1.25; overflow-wrap:anywhere; } .ov8 .ov8-room-meta { display:flex; align-items:center; gap:10px; flex-wrap:wrap; } .ov8 .ov8-iconbtn { width:34px; height:34px; border-radius:10px; border:1px solid var(--ov8-line); background:var(--ov8-panel); color:var(--ov8-text-2); display:grid; place-items:center; cursor:pointer; flex:0 0 auto; } .ov8 .ov8-iconbtn:hover { background:rgba(148,163,184,.16); color:#fff; } .ov8 .ov8-room-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; } .ov8 .ov8-pause-reason { font-size:12px; color:var(--ov8-muted); }',
      '.ov8 .ov8-stuck { --tc:#f5b85a; --tc-bg:rgba(245,184,90,.10); --tc-line:rgba(245,184,90,.32); display:flex; align-items:flex-start; gap:10px; border:1px solid var(--tc-line); background:var(--tc-bg); border-radius:16px; padding:14px 16px; color:var(--tc); } .ov8 .ov8-stuck svg { flex:0 0 auto; margin-top:3px; } .ov8 .ov8-stuck-cap { font-size:11px; letter-spacing:.6px; font-weight:650; opacity:.85; } .ov8 .ov8-stuck-text { font-size:14px; font-weight:560; line-height:1.55; margin-top:3px; overflow-wrap:anywhere; }',
      '.ov8 .ov8-room-decide { border:1px solid rgba(179,155,255,.34); background:rgba(179,155,255,.10); border-radius:16px; padding:14px 16px; display:flex; flex-direction:column; gap:10px; } .ov8 .ov8-room-decide-title { display:flex; align-items:center; gap:6px; font-size:12.5px; font-weight:650; color:#c9b6ff; } .ov8 .ov8-room-decide-item { display:flex; flex-direction:column; gap:8px; padding-top:10px; border-top:1px solid rgba(179,155,255,.18); } .ov8 .ov8-room-decide-q { font-size:13.5px; line-height:1.6; overflow-wrap:anywhere; white-space:pre-wrap; }',
      '.ov8 .ov8-tree { display:flex; flex-direction:column; } .ov8 .ov8-node { --tc:#b39bff; --tc-bg:rgba(179,155,255,.13); --tc-line:rgba(179,155,255,.36); display:flex; align-items:center; gap:12px; border:1px solid var(--ov8-line); background:var(--ov8-panel); border-radius:16px; padding:12px 14px; } .ov8 .ov8-node-user { --tc:#5ad4f0; --tc-bg:rgba(90,212,240,.12); --tc-line:rgba(90,212,240,.34); } .ov8 .ov8-node-lead { border-color:var(--tc-line); } .ov8 .ov8-node-body { min-width:0; flex:1 1 auto; } .ov8 .ov8-node-name { font-size:14px; font-weight:640; overflow-wrap:anywhere; } .ov8 .ov8-node-hint { font-size:12px; color:var(--ov8-muted); margin-top:2px; } .ov8 .ov8-edge { width:1px; height:18px; margin-left:30px; background:linear-gradient(180deg, var(--ov8-line), rgba(148,163,184,.35)); } .ov8 .ov8-flag { --tc:#ff8494; --tc-bg:rgba(255,132,148,.12); --tc-line:rgba(255,132,148,.36); display:inline-flex; align-items:center; gap:4px; font-size:11px; font-weight:600; color:var(--tc); background:var(--tc-bg); border:1px solid var(--tc-line); border-radius:999px; padding:2px 8px; white-space:nowrap; }',
      '.ov8 .ov8-lanes { display:flex; flex-direction:column; gap:10px; margin-left:16px; padding-left:16px; border-left:1px dashed rgba(148,163,184,.24); } .ov8 .ov8-lane { --tc:#b39bff; --tc-bg:rgba(179,155,255,.12); --tc-line:rgba(179,155,255,.34); border:1px solid var(--ov8-line); background:linear-gradient(160deg, rgba(148,163,184,.08), rgba(148,163,184,.03)); border-radius:16px; padding:12px 14px; display:flex; flex-direction:column; gap:10px; } .ov8 .ov8-lane-head { display:flex; align-items:center; gap:10px; flex-wrap:wrap; } .ov8 .ov8-lane-id { display:flex; align-items:center; gap:8px; flex-wrap:wrap; min-width:0; } .ov8 .ov8-lane-name { font-size:13.5px; font-weight:640; } .ov8 .ov8-lane-role { font-size:11.5px; color:var(--ov8-text-2); } .ov8 .ov8-lane-head > .ov8-pill { margin-left:auto; } .ov8 .ov8-tasks { display:flex; flex-direction:column; gap:8px; } .ov8 .ov8-task { --tc:#9aa6bb; --tc-bg:rgba(154,166,187,.10); --tc-line:rgba(154,166,187,.24); border:1px solid var(--ov8-line-2); background:rgba(10,14,23,.32); border-radius:12px; padding:10px 12px; display:flex; flex-direction:column; gap:6px; } .ov8 .ov8-task-top { display:flex; align-items:center; gap:8px; flex-wrap:wrap; } .ov8 .ov8-task-title { font-size:13px; font-weight:560; overflow-wrap:anywhere; } .ov8 .ov8-task-prog { display:flex; align-items:flex-start; gap:6px; font-size:12px; color:var(--ov8-text-2); line-height:1.55; overflow-wrap:anywhere; } .ov8 .ov8-task-prog svg { flex:0 0 auto; margin-top:3px; color:var(--tc); } .ov8 .ov8-task-meta { display:flex; gap:8px; flex-wrap:wrap; font-size:11px; color:var(--ov8-muted); font-variant-numeric:tabular-nums; } .ov8 .ov8-lane-empty { font-size:12px; color:var(--ov8-muted); } .ov8 .ov8-done-toggle { align-self:flex-start; background:none; border:0; color:#9fb0ff; font-size:12px; cursor:pointer; padding:0; } .ov8 .ov8-done-toggle:hover { text-decoration:underline; } .ov8 .ov8-lanes-empty { display:flex; align-items:center; gap:8px; border:1px dashed var(--ov8-line); border-radius:14px; padding:14px; color:var(--ov8-muted); font-size:13px; }',
      '.ov8 .ov8-finished { margin-top:22px; border:1px solid var(--ov8-line-2); border-radius:16px; background:rgba(148,163,184,.04); padding:4px 16px; } .ov8 .ov8-finished summary { cursor:pointer; font-size:13px; color:var(--ov8-text-2); padding:10px 0; } .ov8 .ov8-finished-item { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:10px 0; border-top:1px solid var(--ov8-line-2); font-size:13px; } .ov8 .ov8-foot { margin-top:26px; display:flex; justify-content:center; font-size:12px; color:var(--ov8-muted); } .ov8 .ov8-empty { display:flex; flex-direction:column; align-items:center; gap:8px; padding:44px 20px; text-align:center; color:var(--ov8-muted); font-size:13px; border:1px dashed var(--ov8-line); border-radius:18px; }',
      '.ov8 .ov8-goal { border:1px solid var(--ov8-line-2); border-radius:14px; padding:4px 14px; background:rgba(148,163,184,.04); } .ov8 .ov8-goal summary { cursor:pointer; font-size:12.5px; color:var(--ov8-text-2); padding:9px 0; } .ov8 .ov8-goal-text { font-size:12.5px; line-height:1.7; color:var(--ov8-text-2); white-space:pre-wrap; overflow-wrap:anywhere; padding-bottom:10px; }',
      '.ov8 .orch-btn { border-color:var(--ov8-line); background:var(--ov8-panel); color:var(--ov8-text); border-radius:10px; } .ov8 .orch-btn:hover:not(:disabled) { background:rgba(148,163,184,.16); border-color:rgba(148,163,184,.32); } .ov8 .orch-btn.primary { background:linear-gradient(135deg, rgba(99,102,241,.9), rgba(59,130,246,.8)); border-color:rgba(140,158,255,.5); color:#f4f6ff; } .ov8 .orch-btn.danger { color:#ffb3bd; border-color:rgba(255,123,138,.34); background:rgba(255,123,138,.08); } .ov8 .orch-modal-backdrop { background:rgba(4,7,14,.6); backdrop-filter:blur(6px); -webkit-backdrop-filter:blur(6px); align-items:center; z-index:70; } .ov8 .orch-modal { background:linear-gradient(170deg, #151b2b, #0c111c); color:var(--ov8-text); border:1px solid var(--ov8-line); border-radius:18px; box-shadow:var(--ov8-shadow); } .ov8 .orch-modal-title { font-size:18px; font-weight:650; } .ov8 .orch-muted { color:var(--ov8-muted); } .ov8 .orch-banner { background:rgba(255,123,138,.10); border-color:rgba(255,123,138,.32); color:#ffb3bd; border-radius:12px; } .ov8 .orch-field label { color:var(--ov8-text-2); } .ov8 .orch-input { background:rgba(10,14,23,.55); border-color:var(--ov8-line); color:var(--ov8-text); border-radius:10px; } .ov8 .orch-input:focus { border-color:rgba(140,158,255,.6); box-shadow:0 0 0 3px rgba(99,102,241,.18); } .ov8 .orch-key { color:#b9c6ff; } .ov8 .orch-val { color:var(--ov8-text-2); } .ov8 .orch-entry { border-top-color:var(--ov8-line-2); }',
      '@media (min-width: 1720px) { .ov8 .ov8-grid { grid-template-columns:repeat(3, minmax(0,1fr)); } }',
      '@media (max-width: 1180px) { .ov8 .ov8-kpis { grid-template-columns:repeat(3, minmax(0,1fr)); } }',
      '@media (max-width: 860px) { .ov8 .ov8-grid { grid-template-columns:1fr; } }',
      '@media (max-width: 640px) { .ov8 .ov8-wrap { padding:18px 14px 44px; } .ov8 .ov8-title { font-size:26px; } .ov8 .ov8-kpis { grid-template-columns:repeat(2, minmax(0,1fr)); } .ov8 .ov8-kpi { padding:12px; gap:10px; } .ov8 .ov8-kpi-value { font-size:20px; } .ov8 .ov8-head-actions { width:100%; } .ov8 .ov8-head-actions .ov8-btn { flex:1 1 auto; min-height:40px; } .ov8 .ov8-card-main { padding:16px; } .ov8 .ov8-card-foot { padding:10px 14px; } .ov8 .ov8-room { width:100%; border-left:0; } .ov8 .ov8-room-inner { padding:18px 16px 32px; } .ov8 .ov8-lanes { margin-left:6px; padding-left:12px; } .ov8 .ov8-card-actions { width:100%; } .ov8 .ov8-card-actions .ov8-btn { flex:1 1 auto; } .ov8 .ov8-decide-list { grid-template-columns:1fr; } }',
      '@media (prefers-reduced-motion: reduce) { .ov8 *, .ov8 *::before, .ov8 *::after { animation:none !important; transition:none !important; scroll-behavior:auto !important; } .ov8 .ov8-card:hover, .ov8 .ov8-kpi:hover, .ov8 .ov8-btn.cta:hover:not(:disabled) { transform:none; } }',
    ].join('\n')
    // ===================== v0.9 赛博朋克指挥台 · 样式 =====================
    const V9_CSS = [
      '.ov8 { --ov8-bg:#05070f; --ov8-text:#dbe9ff; --ov8-text-2:#a9bcdd; --ov8-muted:#6c82a6; --ov8-line:rgba(34,211,238,.26); --ov8-line-2:rgba(34,211,238,.10); --ov8-panel:rgba(10,20,40,.66); --ov8-panel-2:rgba(10,20,40,.42); --ov8-radius:4px; --ov8-shadow:0 18px 50px rgba(0,0,0,.55), 0 0 0 1px rgba(34,211,238,.07), 0 0 34px rgba(34,211,238,.07); --v9-cyan:#22d3ee; --v9-violet:#b26bff; --v9-magenta:#ff4fd8; --v9-green:#3dfca8; --v9-amber:#ffb547; --v9-red:#ff5c7a; --v9-mono:"JetBrains Mono","Cascadia Mono","SFMono-Regular",Consolas,"Liberation Mono",monospace; --v9-sans:"Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif; position:relative; isolation:isolate; min-height:100vh; background:#05070f !important; color:var(--ov8-text); font-family:var(--v9-sans); }',
      '.ov8::before { content:""; position:fixed; inset:0; z-index:-2; pointer-events:none; background: radial-gradient(1100px 620px at 10% -12%, rgba(34,211,238,.16), transparent 62%), radial-gradient(900px 520px at 100% -6%, rgba(178,107,255,.15), transparent 58%), radial-gradient(900px 600px at 50% 118%, rgba(255,79,216,.10), transparent 60%), linear-gradient(rgba(34,211,238,.05) 1px, transparent 1px) 0 0/44px 44px, linear-gradient(90deg, rgba(34,211,238,.05) 1px, transparent 1px) 0 0/44px 44px; }',
      '.ov8::after { content:""; position:fixed; inset:0; z-index:-1; pointer-events:none; background: repeating-linear-gradient(0deg, rgba(255,255,255,.022) 0 1px, transparent 1px 3px); }',
      // v0.9.1 滚动修复：工作台根 overlay 必须是受限高度的滚动容器（v0.8 重写 CSS 时丢失此规则，导致内容被宿主 frame 的 overflow:hidden 裁切、滚轮无法滚动）
      '.orch-overlay { position:absolute; inset:0; z-index:30; overflow-y:auto; overflow-x:hidden; pointer-events:auto; overscroll-behavior:contain; -webkit-overflow-scrolling:touch; background:var(--ov8-bg,#05070f); color:var(--ov8-text,#dbe9ff); }',
      '.orch-overlay[data-orch="admin"] { position:fixed; inset:0; z-index:60; overflow-y:auto; overflow-x:hidden; background:#05070f; color:var(--ov8-text,#dbe9ff); }',
      '.ov8 .ov8-wrap { position:relative; max-width:1480px; margin:0 auto; padding:26px 32px 68px; overflow-x:clip; }',
      '.ov8 .ov8-head { border-bottom:1px solid var(--ov8-line-2); padding-bottom:16px; }',
      '.ov8 .ov8-logo { border-radius:6px; clip-path:polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px); color:var(--v9-cyan); background:linear-gradient(140deg, rgba(34,211,238,.18), rgba(178,107,255,.14)); border:1px solid rgba(34,211,238,.42); box-shadow:0 0 24px rgba(34,211,238,.28), inset 0 0 14px rgba(34,211,238,.12); }',
      '.ov8 .ov8-title { font-family:var(--v9-mono); font-weight:700; letter-spacing:1.5px; background-image:linear-gradient(92deg,#eafcff 0%,#22d3ee 46%,#b26bff 82%,#ff4fd8 100%); filter:drop-shadow(0 0 14px rgba(34,211,238,.28)); }',
      '.ov8 .ov8-title:after { content:" // COMMAND CENTER"; font-size:.36em; letter-spacing:3px; color:var(--v9-cyan); opacity:.72; vertical-align:middle; white-space:nowrap; }',
      '.ov8 .ov8-sub { color:var(--ov9-muted); font-family:var(--v9-mono); font-size:11.5px; letter-spacing:.6px; }',
      '.ov8 .ov8-btn { border-radius:3px; border:1px solid rgba(34,211,238,.30); background:linear-gradient(180deg, rgba(34,211,238,.10), rgba(8,16,31,.75)); color:#d7f6ff; font-family:var(--v9-mono); font-size:11.5px; letter-spacing:.4px; clip-path:polygon(7px 0, 100% 0, 100% calc(100% - 7px), calc(100% - 7px) 100%, 0 100%, 0 7px); transition:border-color .18s ease, box-shadow .18s ease, background .18s ease, transform .18s ease; }',
      '.ov8 .ov8-btn:hover:not(:disabled) { background:linear-gradient(180deg, rgba(34,211,238,.22), rgba(8,16,31,.8)); border-color:var(--v9-cyan); box-shadow:0 0 16px rgba(34,211,238,.34), inset 0 0 10px rgba(34,211,238,.10); transform:translateY(-1px); }',
      '.ov8 .ov8-btn:focus-visible { outline:2px solid var(--v9-magenta); outline-offset:2px; }',
      '.ov8 .ov8-btn:disabled { opacity:.38; filter:grayscale(.6); }',
      '.ov8 .ov8-btn.primary { background:linear-gradient(120deg, rgba(34,211,238,.90), rgba(64,120,255,.82)); border-color:rgba(120,230,255,.75); color:#02121a; font-weight:700; box-shadow:0 0 18px rgba(34,211,238,.32); }',
      '.ov8 .ov8-btn.primary:hover:not(:disabled) { background:linear-gradient(120deg, rgba(110,232,255,1), rgba(120,150,255,.92)); }',
      '.ov8 .ov8-btn.cta { background:linear-gradient(120deg, rgba(178,107,255,.92), rgba(255,79,216,.86)); border-color:rgba(255,150,240,.75); color:#0b0514; font-weight:700; height:40px; padding:0 18px; box-shadow:0 0 24px rgba(255,79,216,.34); }',
      '.ov8 .ov8-btn.cta:hover:not(:disabled) { box-shadow:0 0 30px rgba(255,79,216,.55); }',
      '.ov8 .ov8-btn.danger, .ov8 .ov9-btn-danger { border-color:rgba(255,92,122,.5); background:rgba(255,92,122,.10); color:#ffc2cd; }',
      '.ov8 .ov8-btn.danger:hover:not(:disabled), .ov8 .ov9-btn-danger:hover:not(:disabled) { border-color:var(--v9-red); box-shadow:0 0 16px rgba(255,92,122,.36); background:rgba(255,92,122,.2); }',
      '.ov8 .ov8-btn.ghost { background:transparent; border-color:rgba(34,211,238,.18); }',
      '.ov8 .ov8-kpis { gap:12px; }',
      '.ov8 .ov8-kpi { --tc:#22d3ee; --tc-bg:rgba(34,211,238,.07); --tc-line:rgba(34,211,238,.26); position:relative; border-radius:3px; background:linear-gradient(160deg, rgba(12,24,46,.82), rgba(6,12,24,.7)); backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); border:1px solid var(--tc-line); clip-path:polygon(12px 0, 100% 0, 100% calc(100% - 12px), calc(100% - 12px) 100%, 0 100%, 0 12px); box-shadow:inset 0 0 24px rgba(34,211,238,.05); transition:transform .18s ease, box-shadow .18s ease; }',
      '.ov8 .ov8-kpi:hover { transform:translateY(-2px); box-shadow:0 0 22px rgba(34,211,238,.20), inset 0 0 24px rgba(34,211,238,.08); }',
      '.ov8 .ov8-kpi.active { border-color:var(--tc); box-shadow:0 0 22px rgba(34,211,238,.32), inset 0 0 26px rgba(34,211,238,.12); }',
      '.ov8 .ov8-kpi:before { content:""; position:absolute; left:0; top:0; width:18px; height:2px; background:var(--tc); box-shadow:0 0 8px var(--tc); }',
      '.ov8 .ov8-kpi-value { font-family:var(--v9-mono); font-variant-numeric:tabular-nums; font-weight:700; color:#f2fbff; text-shadow:0 0 12px rgba(34,211,238,.35); }',
      '.ov8 .ov8-kpi-label { font-family:var(--v9-mono); letter-spacing:.6px; color:#bfe6ff; }',
      '.ov8 .ov8-kpi-hint { color:var(--ov8-muted); }',
      '.ov8 .ov8-tone-cyan { --tc:#22d3ee; --tc-bg:rgba(34,211,238,.09); --tc-line:rgba(34,211,238,.30); }',
      '.ov8 .ov8-tone-violet { --tc:#b26bff; --tc-bg:rgba(178,107,255,.10); --tc-line:rgba(178,107,255,.36); }',
      '.ov8 .ov8-tone-amber { --tc:#ffb547; --tc-bg:rgba(255,181,71,.09); --tc-line:rgba(255,181,71,.32); }',
      '.ov8 .ov8-tone-red { --tc:#ff5c7a; --tc-bg:rgba(255,92,122,.10); --tc-line:rgba(255,92,122,.36); }',
      '.ov8 .ov8-tone-green { --tc:#3dfca8; --tc-bg:rgba(61,252,168,.08); --tc-line:rgba(61,252,168,.30); }',
      '.ov8 .ov8-tone-gray { --tc:#8ba0c2; --tc-bg:rgba(139,160,194,.08); --tc-line:rgba(139,160,194,.22); }',
      '.ov8 .ov8-badge, .ov8 .ov8-pill { border-radius:2px; font-family:var(--v9-mono); font-size:10.5px; letter-spacing:.6px; color:var(--tc); background:var(--tc-bg); border:1px solid var(--tc-line); text-transform:uppercase; }',
      '.ov8 .ov8-pulse.on { animation:ov9pulse 1.8s ease-in-out infinite; box-shadow:0 0 10px var(--tc); }',
      '.ov8 .ov8-card { --tc:#22d3ee; border-radius:3px; background:linear-gradient(165deg, rgba(10,20,40,.84), rgba(5,9,20,.78)); backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); border:1px solid var(--ov8-line); clip-path:polygon(16px 0, 100% 0, 100% calc(100% - 16px), calc(100% - 16px) 100%, 0 100%, 0 16px); box-shadow:inset 0 0 30px rgba(34,211,238,.045); transition:transform .2s ease, box-shadow .2s ease, border-color .2s ease; }',
      '.ov8 .ov8-card:hover { transform:translateY(-2px); border-color:rgba(34,211,238,.55); box-shadow:0 0 0 1px rgba(34,211,238,.22), 0 14px 36px rgba(0,0,0,.5), 0 0 28px rgba(34,211,238,.20), inset 0 0 34px rgba(34,211,238,.07); }',
      '.ov8 .ov8-card:before { content:""; position:absolute; left:0; top:0; right:22px; height:2px; background:linear-gradient(90deg, var(--tc), rgba(178,107,255,.5), transparent); opacity:.85; }',
      '.ov8 .ov8-card:after { content:""; position:absolute; right:0; top:0; width:16px; height:16px; background:linear-gradient(225deg, var(--tc) 0 48%, transparent 50%); opacity:.75; }',
      '.ov8 .ov8-card-title { font-family:var(--v9-mono); letter-spacing:.4px; color:#eefaff; text-shadow:0 0 14px rgba(34,211,238,.18); overflow-wrap:anywhere; }',
      '.ov8 .ov8-card-main { background:transparent; }',
      '.ov8 .ov8-card-foot { background:rgba(4,9,20,.62); border-top:1px solid var(--ov8-line-2); }',
      '.ov8 .ov8-card-actions { flex-wrap:wrap; gap:6px; }',
      '.ov8 .ov8-owner-name, .ov8 .ov8-node-name { font-family:var(--v9-mono); color:#d9f4ff; }',
      '.ov8 .ov8-owner-hint, .ov8 .ov8-node-hint { color:var(--ov8-muted); }',
      '.ov8 .ov8-avatar { border-radius:3px; clip-path:polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px); font-family:var(--v9-mono); border:1px solid var(--tc-line); color:var(--tc); background:var(--tc-bg); box-shadow:inset 0 0 12px var(--tc-bg); }',
      '.ov8 .ov8-mchip { border-radius:2px; background:rgba(10,20,40,.55); border:1px solid var(--ov8-line-2); border-left:2px solid var(--tc); }',
      '.ov8 .ov8-mchip-name { color:#dcf5ff; font-weight:600; }',
      '.ov8 .ov8-mchip-role, .ov8 .ov8-mchip-taskcap { font-family:var(--v9-mono); color:var(--ov8-muted); }',
      '.ov8 .ov8-mchip-task, .ov8 .ov8-mchip-prog { color:var(--ov8-text-2); overflow-wrap:anywhere; }',
      '.ov8 .ov8-mchip-state { color:var(--tc); font-family:var(--v9-mono); }',
      '.ov8 .ov8-team-cap, .ov8 .ov8-wait-cap { font-family:var(--v9-mono); letter-spacing:.8px; color:var(--ov8-muted); text-transform:uppercase; }',
      '.ov8 .ov8-team-empty, .ov8 .ov8-lanes-empty { font-family:var(--v9-mono); color:var(--ov8-muted); border:1px dashed var(--ov8-line); background:rgba(10,20,40,.35); border-radius:3px; }',
      '.ov8 .ov8-sec-title { font-family:var(--v9-mono); letter-spacing:1px; color:#eafcff; }',
      '.ov8 .ov8-sec-title:before { content:""; width:3px; height:16px; background:var(--v9-cyan); box-shadow:0 0 10px var(--v9-cyan); display:inline-block; margin-right:8px; }',
      '.ov8 .ov8-sec-count { font-family:var(--v9-mono); font-size:11px; color:var(--v9-cyan); border:1px solid rgba(34,211,238,.28); background:rgba(34,211,238,.07); padding:3px 8px; border-radius:2px; }',
      '.ov8 .ov8-decide { border-radius:3px; background:linear-gradient(165deg, rgba(34,20,58,.82), rgba(8,10,24,.8)); border:1px solid rgba(178,107,255,.4); clip-path:polygon(14px 0, 100% 0, 100% calc(100% - 14px), calc(100% - 14px) 100%, 0 100%, 0 14px); box-shadow:inset 0 0 26px rgba(178,107,255,.08); }',
      '.ov8 .ov8-decide-title { font-family:var(--v9-mono); color:#e3c8ff; }',
      '.ov8 .ov8-decide-meta, .ov8 .ov8-decide-q { color:var(--ov8-text-2); }',
      '.ov8 .ov8-empty { border-radius:3px; border:1px dashed var(--ov8-line); background:rgba(8,16,31,.5); color:var(--ov8-muted); font-family:var(--v9-mono); letter-spacing:.5px; }',
      '.ov8 .ov8-finished { border-radius:3px; border:1px solid var(--ov8-line-2); background:rgba(8,16,31,.5); }',
      '.ov8 .ov8-finished summary { font-family:var(--v9-mono); color:var(--ov8-text-2); letter-spacing:.5px; }',
      '.ov8 .ov8-goal { border-radius:3px; border:1px solid var(--ov8-line-2); background:rgba(8,16,31,.45); }',
      '.ov8 .ov8-filter-chip { font-family:var(--v9-mono); color:var(--v9-cyan); }',
      '.ov8 .ov8-foot { font-family:var(--v9-mono); }',
      '.ov8 .ov8-room-backdrop { background:rgba(2,4,10,.72); backdrop-filter:blur(8px); -webkit-backdrop-filter:blur(8px); }',
      '.ov8 .ov8-room { background:linear-gradient(175deg, rgba(9,18,36,.97), rgba(4,8,18,.98)); border-left:1px solid rgba(34,211,238,.4); box-shadow:-24px 0 60px rgba(0,0,0,.6), -1px 0 30px rgba(34,211,238,.18); color:var(--ov8-text); }',
      '.ov8 .ov8-room-kicker { font-family:var(--v9-mono); letter-spacing:2px; color:var(--v9-cyan); text-transform:uppercase; }',
      '.ov8 .ov8-room-title { font-family:var(--v9-mono); color:#f0fcff; text-shadow:0 0 18px rgba(34,211,238,.3); overflow-wrap:anywhere; }',
      '.ov8 .ov8-room-actions { gap:8px; flex-wrap:wrap; padding-bottom:12px; border-bottom:1px solid var(--ov8-line-2); }',
      '.ov8 .ov8-node { border-radius:3px; background:rgba(10,20,40,.72); border:1px solid var(--tc-line); clip-path:polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px); }',
      '.ov8 .ov8-edge { background:linear-gradient(90deg, transparent, var(--v9-cyan), transparent); opacity:.55; }',
      '.ov8 .ov8-lanes { border-left:1px dashed rgba(34,211,238,.28); }',
      '.ov8 .ov8-lane { border-radius:3px; background:rgba(8,16,32,.6); border:1px solid var(--ov8-line-2); border-left:2px solid var(--tc); }',
      '.ov8 .ov8-lane-name { font-family:var(--v9-mono); color:#e0f7ff; }',
      '.ov8 .ov8-lane-role { font-family:var(--v9-mono); color:var(--ov8-muted); }',
      '.ov8 .ov8-task { border-radius:2px; background:rgba(8,16,32,.55); border:1px solid var(--ov8-line-2); border-left:2px solid var(--tc); }',
      '.ov8 .ov8-task-title { color:#e6f6ff; }',
      '.ov8 .ov8-task-prog, .ov8 .ov8-task-meta { color:var(--ov8-text-2); overflow-wrap:anywhere; }',
      '.ov8 .ov8-stuck { border-radius:3px; border:1px solid var(--tc-line); background:var(--tc-bg); clip-path:polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px); }',
      '.ov8 .ov8-stuck-cap { font-family:var(--v9-mono); letter-spacing:.8px; color:var(--tc); }',
      '.ov8 .ov8-stuck-text { color:var(--ov8-text); }',
      '.ov8 .ov8-room-decide { border-radius:3px; border:1px solid rgba(178,107,255,.4); background:rgba(178,107,255,.08); }',
      '.ov8 .orch-modal-backdrop { position:fixed; inset:0; display:flex; align-items:center; justify-content:center; padding:24px 12px; overflow:auto; overscroll-behavior:contain; background:rgba(2,4,10,.74); backdrop-filter:blur(8px); -webkit-backdrop-filter:blur(8px); z-index:70; }',
      '.ov8 .orch-modal { position:relative; box-sizing:border-box; width:100%; max-width:620px; max-height:calc(100vh - 48px); max-height:calc(100dvh - 48px); overflow:auto; overscroll-behavior:contain; -webkit-overflow-scrolling:touch; margin:0; padding:18px 20px; background:linear-gradient(170deg, rgba(12,24,48,.98), rgba(5,10,22,.99)); color:var(--ov8-text); border:1px solid rgba(34,211,238,.45); border-radius:3px; clip-path:polygon(18px 0, 100% 0, 100% calc(100% - 18px), calc(100% - 18px) 100%, 0 100%, 0 18px); box-shadow:0 0 0 1px rgba(34,211,238,.14), 0 24px 70px rgba(0,0,0,.7), 0 0 44px rgba(34,211,238,.18); }',
      '.ov8 .orch-modal-title { margin:0 0 12px; font-size:17px; font-family:var(--v9-mono); letter-spacing:1px; color:#eafcff; }',
      '.ov8 .orch-input, .ov8 input.orch-input, .ov8 textarea.orch-input, .ov8 select.orch-input { background:rgba(4,10,22,.85) !important; border:1px solid rgba(34,211,238,.28) !important; color:#e2f6ff !important; border-radius:3px; font-family:var(--v9-mono); font-size:12px; }',
      '.ov8 .orch-input:focus { border-color:var(--v9-cyan) !important; box-shadow:0 0 0 2px rgba(34,211,238,.22), inset 0 0 12px rgba(34,211,238,.08) !important; }',
      '.ov8 .orch-field label { font-family:var(--v9-mono); font-size:11px; letter-spacing:.6px; color:#9fdcf0 !important; }',
      '.ov8 .orch-muted { color:var(--ov8-muted) !important; }',
      '.ov8 .orch-banner { background:rgba(255,92,122,.10) !important; border:1px solid rgba(255,92,122,.4) !important; color:#ffc2cd !important; border-radius:3px; }',
      '.ov8 .orch-card { background:rgba(10,20,40,.66); border:1px solid var(--ov8-line-2); border-radius:3px; }',
      '.ov8 .orch-btn { border-radius:3px; border-color:rgba(34,211,238,.3); background:rgba(10,20,40,.7); color:#d7f6ff; font-family:var(--v9-mono); }',
      '.ov8 .orch-btn:hover:not(:disabled) { border-color:var(--v9-cyan); background:rgba(34,211,238,.14); }',
      '.ov8 .orch-btn.primary { background:linear-gradient(120deg, rgba(34,211,238,.9), rgba(64,120,255,.85)); border-color:rgba(120,230,255,.7); color:#02121a; }',
      '.ov8 .orch-btn.danger { color:#ffc2cd; border-color:rgba(255,92,122,.4); background:rgba(255,92,122,.1); }',
      '.ov9-viewtabs { display:inline-flex; gap:2px; padding:3px; margin:14px 0 18px; border:1px solid rgba(34,211,238,.24); background:rgba(6,12,24,.7); border-radius:3px; clip-path:polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px); }',
      '.ov9-tab { display:inline-flex; align-items:center; gap:7px; height:34px; padding:0 18px; border:0; background:transparent; color:var(--ov8-text-2); font-family:var(--v9-mono); font-size:12px; letter-spacing:1px; cursor:pointer; border-radius:2px; transition:background .15s ease, color .15s ease; }',
      '.ov9-tab:hover { color:#e6fbff; background:rgba(34,211,238,.08); }',
      '.ov9-tab.active { color:#031018; background:linear-gradient(120deg, var(--v9-cyan), #5b8bff); box-shadow:0 0 18px rgba(34,211,238,.4); font-weight:700; }',
      '.ov9-tab.active:nth-child(2) { background:linear-gradient(120deg, var(--v9-violet), var(--v9-magenta)); box-shadow:0 0 18px rgba(255,79,216,.4); color:#14061f; }',
      '.ov9-tab-count { font-variant-numeric:tabular-nums; font-size:10.5px; padding:1px 6px; border:1px solid currentColor; border-radius:2px; opacity:.85; }',
      '.ov9-lead-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(360px, 100%), 1fr)); gap:16px; }',
      '.ov9-lead-card { position:relative; display:flex; flex-direction:column; gap:10px; padding:18px 18px 14px; background:linear-gradient(165deg, rgba(11,22,44,.86), rgba(5,9,20,.8)); backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); border:1px solid var(--ov8-line); border-top:2px solid var(--tc); clip-path:polygon(16px 0, 100% 0, 100% calc(100% - 16px), calc(100% - 16px) 100%, 0 100%, 0 16px); box-shadow:inset 0 0 30px rgba(34,211,238,.05); cursor:pointer; transition:transform .2s ease, box-shadow .2s ease, border-color .2s ease; outline:none; }',
      '.ov9-lead-card:hover, .ov9-lead-card:focus-visible { transform:translateY(-2px); border-color:rgba(34,211,238,.6); box-shadow:0 0 0 1px rgba(34,211,238,.24), 0 16px 40px rgba(0,0,0,.55), 0 0 30px rgba(34,211,238,.22), inset 0 0 34px rgba(34,211,238,.08); }',
      '.ov9-lead-card:before { content:""; position:absolute; right:0; top:0; width:16px; height:16px; background:linear-gradient(225deg, var(--tc) 0 48%, transparent 50%); opacity:.7; }',
      '.ov9-lead-top { display:flex; align-items:center; gap:12px; min-width:0; }',
      '.ov9-lead-id { flex:1 1 auto; min-width:0; }',
      '.ov9-lead-name { font-family:var(--v9-mono); font-size:16px; font-weight:700; letter-spacing:.4px; color:#f0fcff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; text-shadow:0 0 14px rgba(34,211,238,.25); }',
      '.ov9-lead-role { margin-top:2px; font-family:var(--v9-mono); font-size:10.5px; letter-spacing:.5px; color:var(--ov8-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.ov9-led-state { flex:0 0 auto; display:inline-flex; align-items:center; gap:6px; padding:3px 9px; border:1px solid var(--tc-line); background:var(--tc-bg); color:var(--tc); border-radius:2px; font-family:var(--v9-mono); font-size:10.5px; letter-spacing:.6px; white-space:nowrap; }',
      '.ov9-dot { width:6px; height:6px; border-radius:50%; background:var(--tc); box-shadow:0 0 8px var(--tc); }',
      '.ov9-dot.pulse { animation:ov9pulse 1.6s ease-in-out infinite; }',
      '.ov9-lead-duty { font-size:12.5px; line-height:1.6; color:var(--ov8-text-2); padding:8px 10px; border-left:2px solid var(--tc); background:rgba(8,16,32,.5); overflow-wrap:anywhere; }',
      '.ov9-lead-stats { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:8px; }',
      '.ov9-stat { border:1px solid var(--ov8-line-2); background:rgba(6,12,24,.55); padding:8px 8px 6px; border-radius:2px; display:flex; flex-direction:column; gap:2px; min-width:0; }',
      '.ov9-stat-num { font-family:var(--v9-mono); font-variant-numeric:tabular-nums; font-size:22px; line-height:1.1; font-weight:700; color:#eafcff; text-shadow:0 0 14px rgba(34,211,238,.35); }',
      '.ov9-stat-cap { font-family:var(--v9-mono); font-size:10px; letter-spacing:.6px; color:#8fdcf0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.ov9-stat-sub { font-size:10.5px; color:var(--ov8-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.ov9-lead-projs { display:flex; flex-direction:column; gap:5px; }',
      '.ov9-lead-proj { display:flex; align-items:center; gap:8px; padding:5px 8px; border:1px solid var(--ov8-line-2); background:rgba(6,12,24,.5); border-radius:2px; font-size:12px; min-width:0; }',
      '.ov9-proj-dot { flex:0 0 auto; width:5px; height:5px; border-radius:50%; background:var(--tc); box-shadow:0 0 6px var(--tc); }',
      '.ov9-tone-cyan { --tc:#22d3ee; } .ov9-tone-violet { --tc:#b26bff; } .ov9-tone-magenta { --tc:#ff4fd8; } .ov9-tone-green { --tc:#3dfca8; } .ov9-tone-amber { --tc:#ffb547; } .ov9-tone-red { --tc:#ff5c7a; } .ov9-tone-gray { --tc:#8ba0c2; }',
      '.ov9-proj-name { flex:1 1 auto; min-width:0; color:#dcf3ff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.ov9-proj-state { font-family:var(--v9-mono); font-size:10.5px; color:var(--tc); flex:0 0 auto; }',
      '.ov9-proj-team { font-family:var(--v9-mono); font-size:10.5px; color:var(--ov8-muted); flex:0 0 auto; }',
      '.ov9-lead-empty, .ov9-expert-empty { font-family:var(--v9-mono); font-size:11.5px; color:var(--ov8-muted); padding:8px 10px; border:1px dashed var(--ov8-line-2); border-radius:2px; }',
      '.ov9-lead-foot { display:flex; flex-wrap:wrap; gap:6px; margin-top:auto; padding-top:4px; }',
      '.ov9-lead-foot .ov8-btn { height:30px; padding:0 10px; }',
      '.ov9-detail { display:flex; flex-direction:column; gap:16px; }',
      '.ov9-detail-head { position:relative; padding:18px 20px; background:linear-gradient(150deg, rgba(12,24,48,.88), rgba(5,9,20,.82)); border:1px solid rgba(34,211,238,.3); border-top:2px solid var(--v9-cyan); clip-path:polygon(18px 0, 100% 0, 100% calc(100% - 18px), calc(100% - 18px) 100%, 0 100%, 0 18px); box-shadow:inset 0 0 34px rgba(34,211,238,.06); }',
      '.ov9-detail-top { display:flex; align-items:center; gap:12px; flex-wrap:wrap; }',
      '.ov9-detail-name { font-family:var(--v9-mono); font-size:22px; font-weight:700; color:#f2fcff; letter-spacing:.5px; text-shadow:0 0 18px rgba(34,211,238,.3); overflow-wrap:anywhere; min-width:0; }',
      '.ov9-kicker { font-family:var(--v9-mono); font-size:10.5px; letter-spacing:2.4px; color:var(--v9-cyan); text-transform:uppercase; }',
      '.ov9-detail-duty { margin-top:10px; padding:10px 12px; border-left:2px solid var(--v9-violet); background:rgba(8,16,32,.55); font-size:12.5px; line-height:1.65; color:var(--ov8-text-2); white-space:pre-wrap; overflow-wrap:anywhere; }',
      '.ov9-detail-actions { display:flex; flex-wrap:wrap; gap:8px; margin-top:12px; }',
      '.ov9-kpis { display:grid; grid-template-columns:repeat(5, minmax(0,1fr)); gap:10px; }',
      '.ov9-kpi { border:1px solid var(--ov8-line-2); background:linear-gradient(160deg, rgba(10,20,40,.7), rgba(5,10,22,.6)); padding:10px 12px; border-radius:3px; min-width:0; }',
      '.ov9-kpi-num { font-family:var(--v9-mono); font-variant-numeric:tabular-nums; font-size:22px; font-weight:700; color:#eafcff; line-height:1.15; text-shadow:0 0 12px rgba(34,211,238,.3); }',
      '.ov9-kpi-cap { font-family:var(--v9-mono); font-size:10.5px; letter-spacing:.6px; color:#8fdcf0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.ov9-subhead { display:flex; align-items:baseline; justify-content:space-between; gap:10px; flex-wrap:wrap; margin:4px 0 0; }',
      '.ov9-subtitle { font-family:var(--v9-mono); font-size:14px; letter-spacing:1.2px; color:#eafcff; margin:0; display:flex; align-items:center; gap:8px; }',
      '.ov9-subtitle:before { content:""; width:3px; height:14px; background:var(--v9-violet); box-shadow:0 0 10px var(--v9-violet); display:inline-block; }',
      '.ov9-subhint { font-family:var(--v9-mono); font-size:10.5px; color:var(--ov8-muted); letter-spacing:.6px; }',
      '.ov9-expert-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(340px, 1fr)); gap:14px; }',
      '.ov9-expert { position:relative; display:flex; flex-direction:column; gap:8px; padding:16px; background:linear-gradient(165deg, rgba(10,20,40,.84), rgba(5,9,20,.78)); border:1px solid var(--ov8-line); border-left:2px solid var(--tc); backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); clip-path:polygon(14px 0, 100% 0, 100% calc(100% - 14px), calc(100% - 14px) 100%, 0 100%, 0 14px); box-shadow:inset 0 0 28px rgba(34,211,238,.04); transition:transform .2s ease, box-shadow .2s ease; }',
      '.ov9-expert:hover { transform:translateY(-2px); box-shadow:0 0 22px rgba(34,211,238,.18), inset 0 0 30px rgba(34,211,238,.06); }',
      '.ov9-expert-top { display:flex; align-items:center; gap:10px; min-width:0; }',
      '.ov9-expert-id { flex:1 1 auto; min-width:0; }',
      '.ov9-expert-name { font-family:var(--v9-mono); font-size:14.5px; font-weight:700; color:#eefcff; letter-spacing:.4px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.ov9-expert-role { font-family:var(--v9-mono); font-size:10.5px; color:var(--ov8-muted); letter-spacing:.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.ov9-expert-duty { font-size:12px; line-height:1.6; color:var(--ov8-text-2); padding:7px 10px; background:rgba(8,16,32,.5); border:1px solid var(--ov8-line-2); border-radius:2px; overflow-wrap:anywhere; }',
      '.ov9-expert-meta { display:flex; flex-wrap:wrap; gap:6px; font-family:var(--v9-mono); font-size:10.5px; color:var(--ov8-muted); letter-spacing:.4px; }',
      '.ov9-linkbtn { border:0; background:transparent; color:var(--v9-cyan); font-family:var(--v9-mono); font-size:10.5px; letter-spacing:.4px; cursor:pointer; padding:0 0 0 6px; text-decoration:underline; text-underline-offset:2px; }',
      '.ov9-linkbtn:hover { color:#9ff0ff; text-shadow:0 0 10px rgba(34,211,238,.5); }',
      '.ov9-threads { display:flex; flex-direction:column; gap:6px; }',
      '.ov9-thread { border:1px solid var(--ov8-line-2); border-left:2px solid var(--tc); background:rgba(6,12,24,.55); padding:8px 10px; border-radius:2px; display:flex; flex-direction:column; gap:3px; min-width:0; }',
      '.ov9-thread-top { display:flex; align-items:center; justify-content:space-between; gap:8px; min-width:0; }',
      '.ov9-thread-proj { font-family:var(--v9-mono); font-size:11.5px; color:#dcf3ff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.ov9-thread-state { font-family:var(--v9-mono); font-size:10px; color:var(--tc); flex:0 0 auto; letter-spacing:.4px; }',
      '.ov9-thread-task { font-size:12px; color:var(--ov8-text-2); overflow-wrap:anywhere; }',
      '.ov9-thread-prog { font-size:11.5px; color:var(--ov8-muted); overflow-wrap:anywhere; }',
      '.ov9-thread-time { font-family:var(--v9-mono); font-size:10px; color:var(--ov8-muted); display:flex; align-items:center; gap:4px; }',
      '.ov9-notice { display:flex; align-items:center; justify-content:space-between; gap:10px; margin:0 0 14px; padding:10px 14px; border:1px solid rgba(61,252,168,.36); background:rgba(61,252,168,.08); color:#b9ffe0; border-radius:3px; font-family:var(--v9-mono); font-size:11.5px; letter-spacing:.4px; clip-path:polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px); overflow-wrap:anywhere; }',
      '.ov9-reason { font-family:var(--v9-mono); font-size:10.5px; color:#ffb547; letter-spacing:.3px; padding:2px 6px; border:1px dashed rgba(255,181,71,.4); border-radius:2px; }',
      '.ov9-confirm-box { padding:10px 12px; border:1px solid rgba(255,92,122,.42); background:rgba(255,92,122,.08); color:#ffd0d8; border-radius:3px; font-size:12px; line-height:1.65; overflow-wrap:anywhere; }',
      '.ov9-option-row { display:grid; grid-template-columns:repeat(auto-fill, minmax(200px, 1fr)); gap:8px; }',
      '.ov9-option { display:flex; flex-direction:column; gap:3px; text-align:left; padding:9px 10px; border:1px solid var(--ov8-line-2); background:rgba(6,12,24,.6); color:var(--ov8-text); border-radius:3px; cursor:pointer; font-family:var(--v9-mono); font-size:11.5px; transition:border-color .15s ease, box-shadow .15s ease; }',
      '.ov9-option:hover { border-color:rgba(34,211,238,.5); box-shadow:0 0 14px rgba(34,211,238,.16); }',
      '.ov9-option.active { border-color:var(--v9-cyan); background:rgba(34,211,238,.10); box-shadow:0 0 16px rgba(34,211,238,.24); color:#eafcff; }',
      '.ov9-option small { color:var(--ov8-muted); font-size:10px; letter-spacing:.3px; }',
      '@keyframes ov9pulse { 0%, 100% { opacity:1; } 50% { opacity:.42; } }',
      '@keyframes ov9scan { 0% { transform:translateY(-100%); } 100% { transform:translateY(100%); } }',
      '@media (max-width: 1180px) { .ov9-lead-grid { grid-template-columns:repeat(auto-fill, minmax(300px, 1fr)); } .ov9-kpis { grid-template-columns:repeat(3, minmax(0,1fr)); } }',
      '@media (max-width: 860px) { .ov9-lead-grid, .ov9-expert-grid { grid-template-columns:1fr; } }',
      '.ov9-lead-id { min-width:0; flex:1 1 auto; } .ov9-lead-card, .ov9-expert { min-width:0; max-width:100%; } .ov9-lead-top { flex-wrap:wrap; row-gap:6px; }',
      '.ov8 .ov8-room .ov8-pill { white-space:normal; max-width:100%; height:auto; overflow-wrap:anywhere; text-align:left; } .ov8 .ov8-room .ov8-row { flex-wrap:wrap; min-width:0; } .ov8 .ov8-room-inner { max-width:100%; min-width:0; }',
      // v1.0.0 clean HUD patch applied
      "/* ===== v1.0 clean cyber HUD layer ===== */",
      ".ov8 { --v10-line:rgba(148,163,184,.14); --v10-line-2:rgba(148,163,184,.08); --v10-panel:rgba(13,21,38,.72); --v10-text:#e8f0fb; --v10-text-2:#a9b8cf; --v10-muted:#7184a0; --ov8-bg:#060912; background:#060912 !important; color:var(--v10-text); }",
      ".ov8::after { display:none; }",
      ".ov8::before { background: radial-gradient(900px 520px at 10% -8%, rgba(34,211,238,.13), transparent 62%), radial-gradient(760px 480px at 96% -4%, rgba(139,92,246,.12), transparent 60%), radial-gradient(700px 460px at 50% 112%, rgba(236,72,153,.06), transparent 62%), linear-gradient(rgba(148,163,184,.035) 1px, transparent 1px) 0 0/56px 56px, linear-gradient(90deg, rgba(148,163,184,.035) 1px, transparent 1px) 0 0/56px 56px; background-size: 130% 130%, 130% 130%, 130% 130%, 56px 56px, 56px 56px; animation: ov10-aurora 28s ease-in-out infinite alternate; }",
      "@keyframes ov10-aurora { from { background-position: 0% 0%, 100% 0%, 50% 100%, 0 0, 0 0; } to { background-position: 14% 8%, 86% 6%, 44% 92%, 22px 28px, 28px 22px; } }",
      "@keyframes ov10-rise { from { opacity:0; transform:translateY(10px); } to { opacity:1; transform:translateY(0); } }",
      "@keyframes ov10-breathe { 0%,100% { opacity:1; } 50% { opacity:.38; } }",
      "@keyframes ov10-flow { 0% { background-position:0% 50%; } 100% { background-position:200% 50%; } }",
      "@keyframes ov10-popnum { from { opacity:.25; transform:translateY(-2px); } to { opacity:1; transform:translateY(0); } }",
      ".ov8 .ov8-wrap { max-width:1180px; padding:40px 32px 84px; overflow-x:clip; }",
      ".ov8 .ov8-head { align-items:center; border-bottom:0; padding-bottom:0; margin-bottom:26px; }",
      ".ov8 .ov8-logo { width:40px; height:40px; border-radius:12px; clip-path:none; color:#9feaf7; background:linear-gradient(150deg, rgba(34,211,238,.16), rgba(139,92,246,.12)); border:1px solid rgba(34,211,238,.28); box-shadow:0 6px 20px rgba(34,211,238,.10); }",
      ".ov8 .ov8-title { font-family:var(--v9-sans); font-size:27px; font-weight:620; letter-spacing:.4px; background-image:linear-gradient(92deg,#f2f8ff 0%,#b7ecf7 55%,#c9b8ff 100%); filter:none; }",
      ".ov8 .ov8-title:after { content:none; }",
      ".ov8 .ov8-sub { font-family:var(--v9-sans); margin-top:5px; font-size:12.5px; letter-spacing:.2px; color:var(--v10-muted); }",
      ".ov8 .ov8-head-actions { gap:8px; }",
      ".ov8 .ov8-btn { height:34px; padding:0 14px; border-radius:10px; border:1px solid rgba(148,163,184,.18); background:rgba(148,163,184,.06); color:#d7e4f5; font-family:var(--v9-sans); font-size:12.5px; letter-spacing:0; font-weight:500; clip-path:none; transition:background .22s ease, border-color .22s ease, box-shadow .22s ease, transform .22s ease, color .22s ease; }",
      ".ov8 .ov8-btn:hover:not(:disabled) { background:rgba(34,211,238,.10); border-color:rgba(34,211,238,.42); color:#eefcff; box-shadow:0 0 0 1px rgba(34,211,238,.08), 0 6px 18px rgba(34,211,238,.08); transform:translateY(-1px); }",
      ".ov8 .ov8-btn:focus-visible, .ov8 .ov9-tab:focus-visible, .ov8 .ov10-info:focus-visible, .ov8 .ov9-linkbtn:focus-visible, .ov8 .ov10-lead:focus-visible { outline:2px solid rgba(34,211,238,.75); outline-offset:2px; }",
      ".ov8 .ov8-btn.primary { border-color:rgba(34,211,238,.5); background:linear-gradient(120deg, rgba(34,211,238,.86), rgba(99,102,241,.82)); color:#03131c; font-weight:650; box-shadow:0 6px 20px rgba(34,211,238,.16); }",
      ".ov8 .ov8-btn.cta { height:36px; padding:0 16px; border-radius:11px; border:1px solid rgba(34,211,238,.42); background:linear-gradient(120deg, rgba(34,211,238,.16), rgba(139,92,246,.16)); color:#e6fbff; font-weight:600; font-size:13px; box-shadow:none; }",
      ".ov8 .ov8-btn.cta:hover:not(:disabled) { background:linear-gradient(120deg, rgba(34,211,238,.26), rgba(139,92,246,.24)); border-color:rgba(34,211,238,.7); box-shadow:0 8px 24px rgba(34,211,238,.14); }",
      ".ov8 .ov8-btn.small { height:28px; padding:0 10px; font-size:11.5px; border-radius:8px; }",
      ".ov8 .ov8-btn.ghost { background:transparent; border-color:rgba(148,163,184,.14); color:var(--v10-text-2); }",
      ".ov8 .ov8-btn.danger { border-color:rgba(255,110,130,.4); background:rgba(255,110,130,.08); color:#ffc4ce; }",
      ".ov8 .ov9-viewtabs { display:inline-flex; gap:4px; padding:4px; margin:0 0 24px; border:1px solid rgba(148,163,184,.12); background:rgba(9,14,26,.6); border-radius:12px; clip-path:none; backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); }",
      ".ov8 .ov9-tab { height:32px; padding:0 15px; gap:8px; border:0; border-radius:8px; background:transparent; color:var(--v10-text-2); font-family:var(--v9-sans); font-size:12.5px; letter-spacing:0; transition:background .22s ease, color .22s ease; }",
      ".ov8 .ov9-tab:hover { background:rgba(148,163,184,.08); color:#eef7ff; }",
      ".ov8 .ov9-tab.active, .ov8 .ov9-tab.active:nth-child(2) { background:linear-gradient(120deg, rgba(34,211,238,.16), rgba(139,92,246,.16)); color:#eafcff; box-shadow:inset 0 0 0 1px rgba(34,211,238,.28); font-weight:600; }",
      ".ov8 .ov9-tab-count { border:0; padding:0 6px; min-width:20px; border-radius:99px; background:rgba(148,163,184,.12); font-size:10.5px; opacity:.9; }",
      ".ov8 .ov8-section { margin-top:6px; }",
      ".ov8 .ov8-sec-head { margin-bottom:16px; }",
      ".ov8 .ov8-sec-title { font-family:var(--v9-sans); font-size:15px; font-weight:600; letter-spacing:.2px; color:#eef6ff; }",
      ".ov8 .ov8-sec-title:before { display:none; }",
      ".ov8 .ov8-sec-count { font-family:var(--v9-sans); font-size:11.5px; letter-spacing:0; color:var(--v10-muted); border:0; background:transparent; padding:0; }",
      ".ov8 .ov8-foot { margin-top:16px; }",
      ".ov8 .ov10-lead-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(300px, 430px)); justify-content:center; gap:18px; align-items:start; }",
      ".ov8 .ov10-lead { position:relative; display:flex; flex-direction:column; gap:14px; padding:18px 18px 14px; border-radius:18px; background:linear-gradient(165deg, rgba(19,29,52,.80), rgba(9,14,27,.76)); border:1px solid rgba(148,163,184,.13); box-shadow:0 14px 34px rgba(0,0,0,.30), inset 0 1px 0 rgba(255,255,255,.035); backdrop-filter:blur(12px); -webkit-backdrop-filter:blur(12px); cursor:pointer; transition:transform .3s cubic-bezier(.2,.7,.2,1), border-color .3s ease, box-shadow .3s ease; animation:ov10-rise .6s cubic-bezier(.2,.7,.2,1) both; clip-path:none; }",
      ".ov8 .ov10-lead:hover, .ov8 .ov10-lead:focus-visible { transform:translateY(-3px); border-color:rgba(34,211,238,.36); box-shadow:0 20px 46px rgba(0,0,0,.38), 0 0 0 1px rgba(34,211,238,.12), 0 10px 34px rgba(34,211,238,.10); }",
      ".ov8 .ov10-lead::after { content:\"\"; position:absolute; left:14px; right:14px; top:-1px; height:1px; background:linear-gradient(90deg, transparent, rgba(34,211,238,.85), rgba(167,139,250,.75), rgba(244,114,182,.6), transparent); background-size:200% 100%; opacity:0; transition:opacity .35s ease; animation:ov10-flow 3.2s linear infinite; pointer-events:none; }",
      ".ov8 .ov10-lead:hover::after, .ov8 .ov10-lead:focus-within::after { opacity:.95; }",
      ".ov8 .ov10-top { display:flex; align-items:center; gap:12px; min-width:0; }",
      ".ov8 .ov10-lead .ov8-avatar { width:38px; height:38px; flex:0 0 auto; border-radius:12px; clip-path:none; font-family:var(--v9-sans); font-weight:650; font-size:15px; border:1px solid rgba(34,211,238,.26); background:linear-gradient(145deg, rgba(34,211,238,.18), rgba(139,92,246,.14)); color:#d9f7ff; box-shadow:none; }",
      ".ov8 .ov10-id { flex:1 1 auto; min-width:0; }",
      ".ov8 .ov10-name { font-family:var(--v9-sans); font-size:15.5px; font-weight:620; letter-spacing:.2px; color:#f0f7ff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }",
      ".ov8 .ov10-dot { flex:0 0 auto; width:8px; height:8px; border-radius:50%; background:var(--tc, #8ba0c2); box-shadow:0 0 10px var(--tc, #8ba0c2); }",
      ".ov8 .ov10-dot.is-live { animation:ov10-breathe 2.4s ease-in-out infinite; }",
      ".ov8 .ov10-tone-cyan { --tc:#22d3ee; } .ov8 .ov10-tone-violet { --tc:#a78bfa; } .ov8 .ov10-tone-amber { --tc:#f5b556; } .ov8 .ov10-tone-red { --tc:#fb7185; } .ov8 .ov10-tone-gray { --tc:#7b8da8; } .ov8 .ov10-tone-green { --tc:#34d399; }",
      ".ov8 .ov10-info { flex:0 0 auto; width:28px; height:28px; display:grid; place-items:center; padding:0; border-radius:9px; border:1px solid rgba(148,163,184,.16); background:rgba(148,163,184,.05); color:var(--v10-text-2); cursor:pointer; font:600 12px/1 var(--v9-sans); transition:background .2s ease, color .2s ease, border-color .2s ease; }",
      ".ov8 .ov10-info:hover, .ov8 .ov10-info[aria-expanded=\"true\"] { background:rgba(34,211,238,.12); border-color:rgba(34,211,238,.4); color:#c9f6ff; }",
      ".ov8 .ov10-stats { display:flex; align-items:center; gap:18px; }",
      ".ov8 .ov10-stat { display:inline-flex; align-items:center; gap:6px; font-size:12.5px; color:var(--v10-text-2); }",
      ".ov8 .ov10-stat svg { color:var(--v10-muted); flex:0 0 auto; }",
      ".ov8 .ov10-stat-num { font-family:var(--v9-sans); font-variant-numeric:tabular-nums; font-weight:620; font-size:14px; color:#e9f6ff; animation:ov10-popnum .32s ease; }",
      ".ov8 .ov10-stat.is-zero { opacity:.32; }",
      ".ov8 .ov10-foot { display:flex; flex-wrap:wrap; align-items:center; gap:6px; padding-top:12px; border-top:1px solid rgba(148,163,184,.08); margin-top:auto; }",
      ".ov8 .ov10-foot .ov8-btn { height:28px; padding:0 10px; font-size:11.5px; border-radius:8px; }",
      ".ov8 .ov10-pop { position:absolute; top:calc(100% + 10px); left:50%; transform:translateX(-50%) translateY(-4px); width:min(340px, calc(100vw - 32px)); z-index:24; display:flex; flex-direction:column; gap:10px; padding:14px 15px; border-radius:14px; background:rgba(9,15,28,.94); border:1px solid rgba(34,211,238,.22); box-shadow:0 22px 50px rgba(0,0,0,.5), 0 0 0 1px rgba(255,255,255,.03), 0 0 34px rgba(34,211,238,.08); backdrop-filter:blur(16px); -webkit-backdrop-filter:blur(16px); opacity:0; visibility:hidden; pointer-events:none; transition:opacity .22s ease, transform .22s ease, visibility .22s ease; text-align:left; cursor:default; }",
      ".ov8 .ov10-lead:hover .ov10-pop, .ov8 .ov10-lead:focus-within .ov10-pop, .ov8 .ov10-lead.is-open .ov10-pop { opacity:1; visibility:visible; pointer-events:auto; transform:translateX(-50%) translateY(0); }",
      ".ov8 .ov10-pop-head { display:flex; align-items:center; gap:8px; justify-content:space-between; }",
      ".ov8 .ov10-pop-title { font-size:13px; font-weight:620; color:#f0f7ff; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }",
      ".ov8 .ov10-pop-close { display:none; width:26px; height:26px; place-items:center; padding:0; border-radius:8px; border:1px solid rgba(148,163,184,.18); background:rgba(148,163,184,.06); color:#dbe7f5; cursor:pointer; font-size:14px; line-height:1; }",
      ".ov8 .ov10-pop-duty { font-size:12px; line-height:1.6; color:var(--v10-text-2); }",
      ".ov8 .ov10-pop-sec { display:flex; flex-direction:column; gap:5px; padding-top:9px; border-top:1px solid rgba(148,163,184,.09); }",
      ".ov8 .ov10-pop-cap { font-size:10.5px; letter-spacing:.6px; color:var(--v10-muted); }",
      ".ov8 .ov10-pop-row { display:flex; align-items:center; gap:8px; font-size:12px; color:#dce9f8; min-width:0; }",
      ".ov8 .ov10-pop-proj { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }",
      ".ov8 .ov10-pop-state { font-size:11px; color:var(--tc, var(--v10-muted)); flex:0 0 auto; white-space:nowrap; }",
      ".ov8 .ov10-pop-people { display:flex; flex-wrap:wrap; gap:6px; }",
      ".ov8 .ov10-chip { display:inline-flex; align-items:center; gap:5px; padding:3px 8px; border-radius:99px; border:1px solid rgba(148,163,184,.14); background:rgba(148,163,184,.05); font-size:11px; color:#cfe0f3; }",
      ".ov8 .ov10-chip i { width:5px; height:5px; border-radius:50%; background:var(--tc, #7b8da8); display:inline-block; flex:0 0 auto; }",
      ".ov8 .ov10-pop-wait { font-size:12px; line-height:1.6; color:#cbd9ec; overflow-wrap:anywhere; }",
      ".ov8 .ov10-pop-empty { font-size:11.5px; color:var(--v10-muted); }",
      ".ov8 .ov9-detail { gap:18px; }",
      ".ov8 .ov9-detail-head { padding:20px 20px; border-radius:18px; border:1px solid rgba(148,163,184,.13); border-top:1px solid rgba(34,211,238,.28); background:linear-gradient(165deg, rgba(19,29,52,.78), rgba(9,14,27,.74)); clip-path:none; box-shadow:0 14px 34px rgba(0,0,0,.28); backdrop-filter:blur(12px); -webkit-backdrop-filter:blur(12px); }",
      ".ov8 .ov9-kicker { display:none; }",
      ".ov8 .ov9-detail-name { font-family:var(--v9-sans); font-size:24px; font-weight:640; letter-spacing:.2px; color:#f2f8ff; text-shadow:none; }",
      ".ov8 .ov9-detail-duty { border-left:0; background:rgba(148,163,184,.05); border:1px solid rgba(148,163,184,.10); border-radius:12px; padding:12px 14px; margin-top:14px; color:var(--v10-text-2); font-size:13px; }",
      ".ov8 .ov9-detail-actions { gap:8px; margin-top:14px; }",
      ".ov8 .ov9-kpi { border-radius:12px; border:1px solid rgba(148,163,184,.10); background:rgba(148,163,184,.04); padding:10px 12px; }",
      ".ov8 .ov9-kpi-num { font-family:var(--v9-sans); font-size:21px; font-weight:630; text-shadow:none; color:#f0f8ff; }",
      ".ov8 .ov9-kpi-cap { font-family:var(--v9-sans); letter-spacing:0; font-size:11px; color:var(--v10-muted); }",
      ".ov8 .ov9-lead-role { font-family:var(--v9-sans); letter-spacing:0; color:var(--v10-muted); }",
      ".ov8 .ov9-subtitle { font-family:var(--v9-sans); font-size:14px; font-weight:600; letter-spacing:.2px; color:#eef6ff; }",
      ".ov8 .ov9-subtitle:before { display:none; }",
      ".ov8 .ov9-subhint { font-family:var(--v9-sans); letter-spacing:0; color:var(--v10-muted); }",
      ".ov8 .ov9-expert { border-radius:14px; border:1px solid rgba(148,163,184,.11); background:rgba(15,23,42,.56); clip-path:none; backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); }",
      ".ov8 .ov9-expert-name, .ov8 .ov9-expert-role, .ov8 .ov9-expert-meta, .ov8 .ov9-expert-duty { font-family:var(--v9-sans); letter-spacing:0; }",
      ".ov8 .ov9-expert-name { font-size:14px; font-weight:620; }",
      ".ov8 .ov9-expert-duty { border-radius:10px; }",
      ".ov8 .ov9-thread { border-radius:10px; }",
      ".ov8 .ov8-card { border-radius:14px; clip-path:none; background:rgba(15,23,42,.56); border:1px solid rgba(148,163,184,.11); box-shadow:none; backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); }",
      ".ov8 .ov8-card:before, .ov8 .ov8-card:after { display:none; }",
      ".ov8 .ov8-card:hover { transform:translateY(-2px); border-color:rgba(34,211,238,.34); box-shadow:0 14px 34px rgba(0,0,0,.34); }",
      ".ov8 .ov8-card-title { font-family:var(--v9-sans); letter-spacing:.1px; text-shadow:none; }",
      ".ov8 .ov8-card-foot { background:transparent; border-top:1px solid rgba(148,163,184,.08); }",
      ".ov8 .ov8-kpi { border-radius:14px; clip-path:none; background:rgba(148,163,184,.045); border:1px solid rgba(148,163,184,.10); box-shadow:none; backdrop-filter:none; -webkit-backdrop-filter:none; }",
      ".ov8 .ov8-kpi:before { display:none; }",
      ".ov8 .ov8-kpi:hover, .ov8 .ov8-kpi.active { transform:translateY(-1px); box-shadow:none; border-color:rgba(34,211,238,.34); background:rgba(34,211,238,.06); }",
      ".ov8 .ov8-kpi-value { font-family:var(--v9-sans); text-shadow:none; }",
      ".ov8 .ov8-kpi-label { font-family:var(--v9-sans); letter-spacing:0; color:var(--v10-text-2); }",
      ".ov8 .ov9-notice { border-radius:12px; clip-path:none; font-family:var(--v9-sans); letter-spacing:0; border-color:rgba(52,211,153,.3); background:rgba(52,211,153,.07); color:#c6f6e2; }",
      ".ov8 .orch-input, .ov8 input.orch-input, .ov8 textarea.orch-input, .ov8 select.orch-input { border-radius:10px !important; font-family:var(--v9-sans) !important; border:1px solid rgba(148,163,184,.2) !important; background:rgba(6,10,20,.8) !important; color:#e6f1ff !important; }",
      ".ov8 .orch-field label { font-family:var(--v9-sans) !important; letter-spacing:0; color:var(--v10-text-2) !important; }",
      ".ov8 .orch-modal { border-radius:18px; border:1px solid rgba(148,163,184,.16); background:linear-gradient(170deg, rgba(17,26,46,.98), rgba(7,11,22,.99)); font-family:var(--v9-sans); }",
      ".ov8 .orch-modal-title { font-family:var(--v9-sans); letter-spacing:.2px; font-weight:620; }",
      ".ov8 .orch-muted { font-family:var(--v9-sans); }",
      ".ov8 .ov9-option { border-radius:10px; font-family:var(--v9-sans); }",
      ".ov8 .ov9-confirm-box { border-radius:12px; }",
      ".ov8 .ov8-empty { border-radius:14px; font-family:var(--v9-sans); letter-spacing:0; }",
      ".ov8 .ov9-lead-empty, .ov8 .ov9-expert-empty { font-family:var(--v9-sans); border-radius:10px; }",
      ".ov8 .ov8-decide { border-radius:14px; clip-path:none; }",
      ".ov8 .ov8-decide-title { font-family:var(--v9-sans); }",
      ".ov8 .ov8-room { background:linear-gradient(175deg, rgba(12,18,34,.98), rgba(6,9,18,.99)); border-left:1px solid rgba(148,163,184,.16); box-shadow:-24px 0 60px rgba(0,0,0,.5); }",
      ".ov8 .ov8-room-title, .ov8 .ov8-room-kicker { font-family:var(--v9-sans); text-shadow:none; letter-spacing:.3px; }",
      ".ov8 .ov8-avatar { border-radius:10px; clip-path:none; font-family:var(--v9-sans); box-shadow:none; }",
      ".ov8 .ov9-dot { box-shadow:none; }",
      ".ov8 .ov10-rename { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-top:14px; padding:10px 12px; border-radius:12px; border:1px solid rgba(148,163,184,.12); background:rgba(148,163,184,.04); }",
      ".ov8 .ov10-rename label { font-size:11.5px; color:var(--v10-muted); flex:0 0 auto; }",
      ".ov8 .ov10-rename input { flex:1 1 200px; min-width:0; height:32px; padding:0 10px; border-radius:9px; border:1px solid rgba(148,163,184,.2); background:rgba(6,10,20,.8); color:#e9f4ff; font:inherit; font-size:12.5px; outline:none; }",
      ".ov8 .ov10-rename input:focus { border-color:rgba(34,211,238,.55); box-shadow:0 0 0 2px rgba(34,211,238,.12); }",
      ".ov8 .ov10-rename-hint { flex:1 1 100%; font-size:11.5px; color:var(--v10-muted); line-height:1.55; }",
      ".ov8 .ov10-rename-err { flex:1 1 100%; font-size:11.5px; color:#ffb3bd; }",
      ".ov8 .ov10-arch { margin-top:12px; padding:12px 14px; border-radius:12px; border:1px dashed rgba(251,113,133,.28); background:rgba(251,113,133,.04); display:flex; flex-wrap:wrap; align-items:center; gap:10px; justify-content:space-between; }",
      ".ov8 .ov10-arch-text { flex:1 1 220px; font-size:12px; line-height:1.6; color:var(--v10-text-2); }",
      ".ov8 .ov10-arch-actions { display:flex; flex-wrap:wrap; gap:8px; }",
      ".ov8 .ov10-archives { margin-bottom:18px; padding:16px 18px; border-radius:16px; border:1px solid rgba(148,163,184,.14); background:rgba(13,21,38,.66); }",
      ".ov8 .ov10-archives-title { margin:0 0 4px; font-size:14px; font-weight:620; color:#eef6ff; }",
      ".ov8 .ov10-archives-sub { font-size:12px; color:var(--v10-muted); line-height:1.6; margin-bottom:10px; }",
      ".ov8 .ov10-archive-row { display:flex; flex-wrap:wrap; align-items:center; gap:10px; justify-content:space-between; padding:10px 12px; border-radius:12px; border:1px solid rgba(148,163,184,.10); background:rgba(148,163,184,.03); margin-top:8px; }",
      ".ov8 .ov10-archive-info { flex:1 1 240px; min-width:0; display:flex; flex-direction:column; gap:3px; }",
      ".ov8 .ov10-archive-name { font-size:13px; font-weight:600; color:#eaf4ff; }",
      ".ov8 .ov10-archive-meta { font-size:11.5px; color:var(--v10-muted); line-height:1.55; overflow-wrap:anywhere; }",
      ".ov8 .ov10-pulse-legend { display:inline-flex; align-items:center; gap:6px; font-size:11.5px; color:var(--v10-muted); }",
      ".ov8 .ov10-pulse-legend i { width:7px; height:7px; border-radius:50%; background:#22d3ee; display:inline-block; animation:ov10-breathe 2.4s ease-in-out infinite; }",
      "@media (max-width: 640px) { .ov8 .ov8-wrap { padding:22px 14px 64px; } .ov8 .ov8-head { gap:10px; margin-bottom:18px; } .ov8 .ov8-title { font-size:22px; } .ov8 .ov8-head-actions { gap:6px; } .ov8 .ov10-lead-grid { grid-template-columns:minmax(0,1fr); } .ov8 .ov10-lead { padding:16px 16px 12px; } .ov8 .ov10-pop { width:calc(100vw - 30px); } .ov8 .ov10-pop-close { display:inline-grid; } .ov8 .ov9-kpis { grid-template-columns:repeat(2, minmax(0,1fr)); } .ov8 .ov9-detail-head { padding:16px 14px; } .ov8 .ov9-detail-name { font-size:19px; } .ov8 .ov9-expert-grid { grid-template-columns:minmax(0,1fr); } .ov8 .ov10-stats { gap:14px; } }",
      "@media (prefers-reduced-motion: reduce) { .ov8::before, .ov8 .ov10-lead, .ov8 .ov10-lead::after, .ov8 .ov10-dot.is-live, .ov8 .ov10-stat-num, .ov8 .ov10-pulse-legend i { animation:none !important; } .ov8 .ov10-lead, .ov8 .ov10-lead:hover, .ov8 .ov9-expert:hover, .ov8 .ov8-card:hover, .ov8 .ov8-btn:hover:not(:disabled) { transform:none !important; } .ov8 .ov10-pop, .ov8 .ov10-lead, .ov8 .ov8-btn, .ov8 .ov9-tab { transition:none !important; } }",
      ".ov10-archives { margin:14px 0 18px; padding:16px 18px; border-radius:16px; border:1px solid rgba(148,163,184,.14); background:rgba(13,21,38,.66); color:#e8f0fb; }",
      ".ov10-archives-title { margin:0 0 4px; font-size:14px; font-weight:620; color:#eef6ff; }",
      ".ov10-archives-sub { font-size:12px; color:#8a9bb5; line-height:1.6; margin-bottom:10px; }",
      ".ov10-archive-row { display:flex; flex-wrap:wrap; align-items:center; gap:10px; justify-content:space-between; padding:10px 12px; border-radius:12px; border:1px solid rgba(148,163,184,.10); background:rgba(148,163,184,.03); margin-top:8px; }",
      ".ov10-archive-info { flex:1 1 240px; min-width:0; display:flex; flex-direction:column; gap:3px; }",
      ".ov10-archive-name { font-size:13px; font-weight:600; color:#eaf4ff; }",
      ".ov10-archive-meta { font-size:11.5px; color:#8a9bb5; line-height:1.55; overflow-wrap:anywhere; }",
      '@media (max-width: 860px) { .ov9-lead-grid, .ov9-expert-grid { grid-template-columns:minmax(0,1fr); } }',
      '@media (max-width: 640px) { .ov8 .ov8-wrap { padding:16px 12px 48px; } .ov8 .ov8-title { font-size:22px; } .ov8 .ov8-title:after { display:block; font-size:10px; letter-spacing:2px; margin-top:4px; } .ov8 .ov8-kpis { grid-template-columns:repeat(2, minmax(0,1fr)); } .ov9-kpis { grid-template-columns:repeat(2, minmax(0,1fr)); } .ov9-lead-grid, .ov9-expert-grid { grid-template-columns:1fr; } .ov9-tab { padding:0 12px; height:32px; font-size:11px; } .ov9-lead-card, .ov9-expert, .ov9-detail-head { padding:14px; } .ov9-detail-name { font-size:18px; } .ov9-lead-name { font-size:14px; } .ov9-option-row { grid-template-columns:1fr; } .ov8 .ov8-card-actions { width:100%; } .ov8 .ov8-card-actions .ov8-btn { flex:1 1 auto; } .ov8 .orch-modal-backdrop { padding:12px 8px; } .ov8 .orch-modal { max-height:calc(100vh - 24px); max-height:calc(100dvh - 24px); padding:14px 12px; } }',
      '@media (prefers-reduced-motion: reduce) { .ov9-dot.pulse, .ov8 .ov8-pulse.on { animation:none !important; } .ov9-lead-card:hover, .ov9-expert:hover, .ov8 .ov8-card:hover, .ov8 .ov8-kpi:hover, .ov8 .ov8-btn:hover:not(:disabled) { transform:none !important; } }',
      // ===== v1.0.1 visual polish · 浮窗顶层 portal 层（顶层选择器，不依赖 .ov8 祖先）=====
      "/* ===== v1.0.1 cleaner, larger, more refined cyber HUD + top-layer popover ===== */",
      "@keyframes ov11-scan { 0% { transform:translateY(-32vh); opacity:0; } 12% { opacity:.85; } 88% { opacity:.85; } 100% { transform:translateY(112vh); opacity:0; } }",
      "@keyframes ov11-pop-in { from { opacity:0; transform:translateY(5px) scale(.985); } to { opacity:1; transform:none; } }",
      "@keyframes ov11-fade { from { opacity:0; } to { opacity:1; } }",
      "@keyframes ov11-halo { 0%,100% { opacity:.55; box-shadow:0 0 0 4px rgba(34,211,238,.07); } 50% { opacity:1; box-shadow:0 0 0 6px rgba(34,211,238,.13); } }",
      ".ov8::before { background: radial-gradient(1200px 720px at 12% -10%, rgba(34,211,238,.20), transparent 62%), radial-gradient(1000px 640px at 96% -6%, rgba(139,92,246,.19), transparent 60%), radial-gradient(940px 620px at 50% 116%, rgba(236,72,153,.10), transparent 62%), radial-gradient(1.8px 1.8px at 18% 22%, rgba(190,240,255,.55), transparent 60%), radial-gradient(1.6px 1.6px at 72% 16%, rgba(200,180,255,.5), transparent 60%), radial-gradient(1.5px 1.5px at 38% 68%, rgba(160,240,255,.42), transparent 60%), radial-gradient(1.4px 1.4px at 86% 74%, rgba(255,170,240,.42), transparent 60%), linear-gradient(rgba(148,163,184,.04) 1px, transparent 1px) 0 0/52px 52px, linear-gradient(90deg, rgba(148,163,184,.04) 1px, transparent 1px) 0 0/52px 52px; background-size: 130% 130%, 130% 130%, 130% 130%, 1400px 1000px, 1400px 1000px, 1400px 1000px, 1400px 1000px, 52px 52px, 52px 52px; animation: ov10-aurora 36s ease-in-out infinite alternate; }",
      ".ov8::after { display:block; content:\"\"; position:fixed; left:0; right:0; top:0; height:160px; z-index:-1; pointer-events:none; background:linear-gradient(180deg, transparent, rgba(34,211,238,.045) 42%, rgba(34,211,238,.085) 50%, rgba(34,211,238,.045) 58%, transparent); animation:ov11-scan 16s linear infinite; }",
      ".ov8 .ov8-wrap { max-width:1320px; padding:36px 36px 96px; }",
      ".ov8 .ov8-head { gap:16px; margin-bottom:22px; align-items:center; }",
      ".ov8 .ov8-brand { gap:14px; align-items:center; }",
      ".ov8 .ov8-logo { width:46px; height:46px; border-radius:14px; }",
      ".ov8 .ov8-title { font-size:32px; font-weight:680; letter-spacing:.6px; }",
      ".ov8 .ov11-title-row { display:flex; align-items:center; gap:12px; flex-wrap:wrap; }",
      ".ov8 .ov11-tag { display:inline-flex; align-items:center; gap:6px; height:24px; padding:0 10px; border-radius:99px; border:1px solid rgba(34,211,238,.34); background:rgba(34,211,238,.08); color:#9feaf7; font-size:11.5px; letter-spacing:.6px; white-space:nowrap; }",
      ".ov8 .ov11-tag i { width:6px; height:6px; border-radius:50%; background:#22d3ee; box-shadow:0 0 8px #22d3ee; animation:ov10-breathe 2.2s ease-in-out infinite; }",
      ".ov8 .ov8-sub { font-size:13px; margin-top:6px; letter-spacing:.4px; }",
      ".ov8 .ov8-head-actions .ov8-btn { height:38px; padding:0 16px; font-size:13px; border-radius:11px; }",
      ".ov8 .ov11-hud { display:grid; grid-template-columns:repeat(4, minmax(0,1fr)); gap:14px; margin:0 0 20px; }",
      ".ov8 .ov11-hud-cell { --hc:#7fe9ff; --hbg:rgba(34,211,238,.08); --hbd:rgba(34,211,238,.24); position:relative; display:flex; align-items:center; gap:12px; padding:14px 16px; border-radius:16px; border:1px solid rgba(148,163,184,.13); background:linear-gradient(160deg, rgba(19,29,52,.74), rgba(9,14,27,.62)); backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); overflow:hidden; }",
      ".ov8 .ov11-hud-cell::after { content:\"\"; position:absolute; left:0; top:0; bottom:0; width:2px; background:linear-gradient(180deg, var(--hc), transparent); opacity:.8; }",
      ".ov8 .ov11-hud-cell.tone-violet { --hc:#c4b5fd; --hbg:rgba(167,139,250,.10); --hbd:rgba(167,139,250,.28); }",
      ".ov8 .ov11-hud-cell.tone-green { --hc:#6ee7b7; --hbg:rgba(52,211,153,.09); --hbd:rgba(52,211,153,.26); }",
      ".ov8 .ov11-hud-cell.tone-amber { --hc:#f7c069; --hbg:rgba(245,181,86,.09); --hbd:rgba(245,181,86,.28); }",
      ".ov8 .ov11-hud-icon { width:38px; height:38px; flex:0 0 auto; display:grid; place-items:center; border-radius:12px; color:var(--hc); background:var(--hbg); border:1px solid var(--hbd); }",
      ".ov8 .ov11-hud-body { display:flex; flex-direction:column; gap:2px; min-width:0; }",
      ".ov8 .ov11-hud-num { font-family:var(--v9-sans); font-size:24px; font-weight:680; line-height:1.1; color:#f1f8ff; font-variant-numeric:tabular-nums; animation:ov10-popnum .32s ease; }",
      ".ov8 .ov11-hud-label { font-size:12.5px; color:var(--v10-text-2); letter-spacing:.2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }",
      ".ov8 .ov9-viewtabs { margin:0 0 22px; padding:5px; border-radius:14px; }",
      ".ov8 .ov9-tab { height:36px; padding:0 18px; font-size:13.5px; border-radius:10px; }",
      ".ov8 .ov9-tab-count { font-size:11.5px; padding:1px 7px; }",
      ".ov8 .ov8-sec-head { margin-bottom:18px; }",
      ".ov8 .ov8-sec-title { font-size:17px; }",
      ".ov8 .ov8-btn.cta { height:40px; padding:0 18px; border-radius:12px; font-size:13.5px; }",
      // 负责人卡（三列/两列自适应，卡片 340-410，居中均衡）
      ".ov8 .ov10-lead-grid { gap:24px; align-items:stretch; grid-template-columns:repeat(auto-fit, minmax(340px, 410px)); justify-content:center; }",
      ".ov8 .ov10-lead { position:relative; gap:18px; padding:24px 24px 18px; border-radius:22px; min-height:200px; background:linear-gradient(160deg, rgba(20,32,58,.86), rgba(8,13,26,.82)); border:1px solid rgba(148,163,184,.15); box-shadow:0 20px 46px rgba(0,0,0,.36), inset 0 1px 0 rgba(255,255,255,.05); backdrop-filter:blur(14px); -webkit-backdrop-filter:blur(14px); transition:transform .32s cubic-bezier(.2,.7,.2,1), border-color .3s ease, box-shadow .3s ease; }",
      ".ov8 .ov10-lead::before { content:\"\"; position:absolute; left:14px; top:14px; width:16px; height:16px; border-left:2px solid rgba(34,211,238,.7); border-top:2px solid rgba(34,211,238,.7); border-top-left-radius:4px; opacity:.75; pointer-events:none; }",
      ".ov8 .ov10-lead::after { left:20px; right:20px; height:2px; }",
      ".ov8 .ov10-lead:hover, .ov8 .ov10-lead:focus-visible { transform:translateY(-5px); border-color:rgba(34,211,238,.5); box-shadow:0 26px 60px rgba(0,0,0,.44), 0 0 0 1px rgba(34,211,238,.2), 0 18px 44px rgba(34,211,238,.16); }",
      ".ov8 .ov10-top { gap:14px; }",
      ".ov8 .ov10-lead .ov8-avatar { width:48px; height:48px; border-radius:15px; font-size:19px; font-weight:680; border:1px solid rgba(34,211,238,.36); background:linear-gradient(145deg, rgba(34,211,238,.24), rgba(139,92,246,.2)); color:#e8fbff; box-shadow:0 0 0 4px rgba(34,211,238,.07); animation:ov11-halo 4.8s ease-in-out infinite; }",
      ".ov8 .ov10-name { font-size:19px; font-weight:680; letter-spacing:.3px; line-height:1.25; }",
      ".ov8 .ov10-state { flex:0 0 auto; display:inline-flex; align-items:center; gap:6px; height:28px; padding:0 10px; border-radius:99px; border:1px solid rgba(148,163,184,.16); background:rgba(148,163,184,.05); color:var(--tc, #9db1cf); font-size:12.5px; font-weight:600; white-space:nowrap; }",
      ".ov8 .ov10-state.is-live { border-color:var(--tc, rgba(34,211,238,.4)); background:rgba(148,163,184,.06); }",
      ".ov8 .ov10-state-txt { color:#e2eefc; }",
      ".ov8 .ov10-dot { width:9px; height:9px; }",
      ".ov8 .ov10-info { width:34px; height:34px; border-radius:11px; font-size:14px; }",
      ".ov8 .ov10-stats { gap:22px; padding:14px 16px; border-radius:14px; background:rgba(148,163,184,.045); border:1px solid rgba(148,163,184,.08); }",
      ".ov8 .ov10-stat { gap:8px; font-size:13px; color:var(--v10-text-2); }",
      ".ov8 .ov10-stat svg { width:16px; height:16px; }",
      ".ov8 .ov10-stat-num { font-size:20px; font-weight:700; color:#f2faff; }",
      ".ov8 .ov10-stat.is-zero { opacity:.42; }",
      ".ov8 .ov10-foot { gap:8px; padding-top:14px; }",
      ".ov8 .ov10-foot .ov8-btn { height:32px; padding:0 12px; font-size:12.5px; border-radius:10px; }",
      // 详情、项目、作战室、弹窗统一质感
      ".ov8 .ov9-detail { gap:20px; }",
      ".ov8 .ov9-detail-head { padding:26px 26px; border-radius:22px; background:linear-gradient(160deg, rgba(20,32,58,.84), rgba(8,13,26,.8)); box-shadow:0 20px 46px rgba(0,0,0,.34); }",
      ".ov8 .ov9-detail-name { font-size:28px; font-weight:680; }",
      ".ov8 .ov9-detail-duty { font-size:14px; line-height:1.7; padding:14px 16px; border-radius:14px; margin-top:16px; }",
      ".ov8 .ov9-detail-actions { gap:10px; margin-top:16px; }",
      ".ov8 .ov9-kpi { border-radius:14px; padding:12px 14px; }",
      ".ov8 .ov9-kpi-num { font-size:24px; }",
      ".ov8 .ov9-kpi-cap { font-size:12px; }",
      ".ov8 .ov9-subtitle { font-size:16px; }",
      ".ov8 .ov9-expert { border-radius:16px; padding:16px; background:rgba(17,26,46,.6); }",
      ".ov8 .ov9-expert-name { font-size:15px; }",
      ".ov8 .ov8-card { border-radius:18px; padding:20px; background:linear-gradient(160deg, rgba(19,29,52,.74), rgba(9,14,27,.64)); box-shadow:0 14px 34px rgba(0,0,0,.24); }",
      ".ov8 .ov8-card-title { font-size:16px; }",
      ".ov8 .ov8-kpi { border-radius:16px; padding:14px 16px; }",
      ".ov8 .ov8-kpi-value { font-size:26px; }",
      ".ov8 .ov8-kpi-label { font-size:12.5px; }",
      ".ov8 .ov8-room { background:linear-gradient(175deg, rgba(14,21,40,.985), rgba(6,9,18,.995)); }",
      ".ov8 .ov8-room-title { font-size:18px; }",
      ".ov8 .orch-modal { border-radius:20px; box-shadow:0 30px 80px rgba(0,0,0,.62), 0 0 0 1px rgba(34,211,238,.08); }",
      ".ov8 .orch-modal-title { font-size:17px; }",
      ".ov8 .orch-input, .ov8 input.orch-input, .ov8 textarea.orch-input, .ov8 select.orch-input { min-height:38px; font-size:14px !important; }",
      // 顶层浮窗（portal 挂 body，必须在任何 .ov8 祖先之外也可用）
      ".ov10-pop-layer { position:fixed; z-index:2147483200; display:flex; flex-direction:column; gap:12px; padding:18px 18px 16px; border-radius:18px; background:linear-gradient(165deg, rgba(17,27,48,.975), rgba(7,11,22,.975)); border:1px solid rgba(34,211,238,.32); box-shadow:0 30px 70px rgba(0,0,0,.62), 0 0 0 1px rgba(255,255,255,.04), 0 0 44px rgba(34,211,238,.12); backdrop-filter:blur(18px); -webkit-backdrop-filter:blur(18px); color:#e8f0fb; font-family:\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",system-ui,sans-serif; font-size:13.5px; line-height:1.55; opacity:1; visibility:visible; pointer-events:auto; transform:none; text-align:left; cursor:default; overflow-y:auto; overscroll-behavior:contain; animation:ov11-pop-in .18s ease both; }",
      ".ov10-pop-layer.is-sheet { border-radius:22px 22px 18px 18px; border-bottom-color:rgba(34,211,238,.45); box-shadow:0 -18px 60px rgba(0,0,0,.6), 0 0 0 1px rgba(34,211,238,.22); }",
      ".ov10-pop-mask { position:fixed; inset:0; z-index:2147483100; background:rgba(3,6,14,.55); backdrop-filter:blur(2px); -webkit-backdrop-filter:blur(2px); animation:ov11-fade .18s ease both; }",
      ".ov10-pop-layer .ov10-pop-head { display:flex; align-items:center; gap:10px; justify-content:space-between; }",
      ".ov10-pop-layer .ov10-pop-title { flex:1 1 auto; font-size:16px; font-weight:660; color:#f3f9ff; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }",
      ".ov10-pop-layer .ov10-pop-close { display:inline-grid; place-items:center; flex:0 0 auto; width:30px; height:30px; padding:0; border-radius:9px; border:1px solid rgba(148,163,184,.2); background:rgba(148,163,184,.07); color:#dbe7f5; cursor:pointer; font-size:16px; line-height:1; transition:background .2s ease, border-color .2s ease; }",
      ".ov10-pop-layer .ov10-pop-close:hover { background:rgba(34,211,238,.14); border-color:rgba(34,211,238,.45); color:#eefcff; }",
      ".ov10-pop-layer .ov10-pop-duty { font-size:13.5px; line-height:1.65; color:#bccbe0; }",
      ".ov10-pop-layer .ov10-pop-sec { display:flex; flex-direction:column; gap:6px; padding-top:11px; border-top:1px solid rgba(148,163,184,.1); }",
      ".ov10-pop-layer .ov10-pop-cap { font-size:11.5px; letter-spacing:.5px; color:#8095b2; }",
      ".ov10-pop-layer .ov10-pop-row { display:flex; align-items:center; gap:8px; font-size:13px; color:#dfeaf8; min-width:0; }",
      ".ov10-pop-layer .ov10-pop-proj { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }",
      ".ov10-pop-layer .ov10-pop-state { font-size:12px; color:var(--tc, #8095b2); flex:0 0 auto; white-space:nowrap; }",
      ".ov10-pop-layer .ov10-pop-people { display:flex; flex-wrap:wrap; gap:6px; }",
      ".ov10-pop-layer .ov10-chip { display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:99px; border:1px solid rgba(148,163,184,.16); background:rgba(148,163,184,.06); font-size:12px; color:#d6e4f6; }",
      ".ov10-pop-layer .ov10-chip i { width:6px; height:6px; border-radius:50%; background:var(--tc, #7b8da8); display:inline-block; flex:0 0 auto; }",
      ".ov10-pop-layer .ov10-pop-wait { font-size:13px; line-height:1.6; color:#d3e0f1; overflow-wrap:anywhere; }",
      ".ov10-pop-layer .ov10-pop-empty { font-size:12px; color:#7d90ac; }",
      ".ov10-pop-layer .ov10-dot { flex:0 0 auto; display:inline-block; width:8px; height:8px; border-radius:50%; background:var(--tc, #8ba0c2); box-shadow:0 0 8px var(--tc, #8ba0c2); }",
      ".ov10-pop-layer .ov10-tone-cyan { --tc:#22d3ee; } .ov10-pop-layer .ov10-tone-violet { --tc:#a78bfa; } .ov10-pop-layer .ov10-tone-amber { --tc:#f5b556; } .ov10-pop-layer .ov10-tone-red { --tc:#fb7185; } .ov10-pop-layer .ov10-tone-gray { --tc:#7b8da8; } .ov10-pop-layer .ov10-tone-green { --tc:#34d399; }",
      ".ov10-pop-layer .ov9-led-state { flex:0 0 auto; display:inline-flex; align-items:center; gap:6px; padding:3px 9px; border:1px solid var(--tc-line, rgba(148,163,184,.3)); background:var(--tc-bg, rgba(148,163,184,.1)); color:var(--tc, #cfe0f3); border-radius:99px; font-size:12px; white-space:nowrap; }",
      ".ov10-pop-layer .ov9-dot { width:6px; height:6px; border-radius:50%; background:var(--tc, #8ba0c2); box-shadow:0 0 8px var(--tc, #8ba0c2); }",
      "@media (max-width: 1100px) { .ov8 .ov11-hud { grid-template-columns:repeat(2, minmax(0,1fr)); } }",
      "@media (max-width:640px) { .ov8 .ov8-wrap { padding:20px 14px 72px; } .ov8 .ov8-title { font-size:25px; } .ov8 .ov8-logo { width:40px; height:40px; border-radius:12px; } .ov8 .ov8-head { flex-wrap:wrap; gap:10px; margin-bottom:16px; } .ov8 .ov8-head-actions .ov8-btn { height:34px; padding:0 12px; font-size:12px; } .ov8 .ov8-sub { font-size:12px; } .ov8 .ov11-hud { gap:10px; margin-bottom:16px; } .ov8 .ov11-hud-cell { padding:10px 12px; gap:10px; border-radius:14px; } .ov8 .ov11-hud-num { font-size:20px; } .ov8 .ov11-hud-label { font-size:12px; } .ov8 .ov11-hud-icon { width:32px; height:32px; border-radius:10px; } .ov8 .ov10-lead { padding:20px 18px 16px; border-radius:18px; min-height:0; } .ov8 .ov10-name { font-size:18px; } .ov8 .ov10-lead .ov8-avatar { width:42px; height:42px; font-size:17px; border-radius:13px; } .ov8 .ov10-state { height:26px; padding:0 8px; font-size:12px; } .ov8 .ov10-info { width:32px; height:32px; } .ov8 .ov9-tab { height:36px; padding:0 14px; font-size:13px; } .ov8 .ov10-stats { gap:16px; padding:12px 14px; } .ov8 .ov9-detail-head { padding:18px 16px; } .ov8 .ov9-detail-name { font-size:22px; } .ov10-pop-layer { font-size:14px; padding:18px 16px 16px; } }",
      "@media (prefers-reduced-motion: reduce) { .ov8 .ov10-lead .ov8-avatar, .ov8 .ov11-tag i, .ov8::after, .ov8 .ov11-hud-num, .ov10-pop-layer, .ov10-pop-mask { animation:none !important; } .ov8 .ov10-lead .ov8-avatar { box-shadow:0 0 0 4px rgba(34,211,238,.07) !important; } }",
"/* ===== v1.0.1 polish: balanced 3-column stage, larger cards, calmer header, richer atmosphere ===== */",
".ov8 .ov8-wrap { max-width:1360px; padding:26px 36px 84px; }",
".ov8 .ov8-head { margin-bottom:16px; gap:14px; align-items:center; }",
".ov8 .ov8-title { font-size:30px; letter-spacing:.8px; }",
".ov8 .ov8-sub { font-size:13.5px; color:#93a6c4; }",
".ov8 .ov8-head-actions { gap:10px; flex-wrap:wrap; }",
".ov8 .ov8-head-actions .ov11-cta { height:40px; padding:0 18px; font-size:13.5px; border-radius:12px; }",
".ov8 .ov11-topbar { display:flex; align-items:center; justify-content:space-between; gap:14px; flex-wrap:wrap; margin:0 0 20px; }",
".ov8 .ov11-topbar .ov9-viewtabs { margin:0; }",
".ov8 .ov11-topbar .ov11-hud { margin:0; }",
"/* HUD 概览：紧凑药丸条 */",
".ov8 .ov11-hud { display:flex; align-items:center; gap:2px; padding:5px; border-radius:14px; border:1px solid rgba(148,163,184,.13); background:linear-gradient(160deg, rgba(16,26,48,.72), rgba(8,13,26,.6)); backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); }",
".ov8 .ov11-hud-cell { position:relative; display:inline-flex; align-items:center; gap:8px; padding:6px 14px 6px 12px; border-radius:10px; border:0; background:transparent; overflow:hidden; }",
".ov8 .ov11-hud-cell + .ov11-hud-cell::before { content:''; position:absolute; left:0; top:22%; bottom:22%; width:1px; background:rgba(148,163,184,.16); }",
".ov8 .ov11-hud-cell::after { display:none; }",
".ov8 .ov11-hud-icon { width:auto; height:auto; flex:0 0 auto; display:grid; place-items:center; border-radius:0; color:var(--hc); background:transparent; border:0; }",
".ov8 .ov11-hud-body { display:inline-flex; align-items:baseline; gap:6px; min-width:0; }",
".ov8 .ov11-hud-num { font-size:20px; font-weight:700; line-height:1.1; }",
".ov8 .ov11-hud-label { font-size:12px; color:var(--v10-text-2); letter-spacing:.2px; white-space:nowrap; }",
"/* 负责人网格：3 列均衡 / 2 人居中 / 1 人居中 */",
".ov8 .ov10-lead-grid { grid-template-columns:repeat(3, minmax(0,1fr)); gap:24px; align-items:stretch; justify-content:stretch; }",
".ov8 .ov10-lead-grid.is-one { grid-template-columns:minmax(0,420px); justify-content:center; }",
".ov8 .ov10-lead-grid.is-two { grid-template-columns:repeat(2, minmax(0,420px)); justify-content:center; }",
"/* 负责人卡：更大、更清晰、更克制 */",
".ov8 .ov10-lead { min-height:276px; padding:26px 24px 22px; gap:18px; border-radius:24px; justify-content:space-between; background:linear-gradient(158deg, rgba(22,35,64,.88) 0%, rgba(10,16,32,.86) 55%, rgba(8,12,24,.9) 100%); border:1px solid rgba(148,163,184,.16); box-shadow:0 24px 54px rgba(0,0,0,.42), inset 0 1px 0 rgba(255,255,255,.06); backdrop-filter:blur(16px); -webkit-backdrop-filter:blur(16px); }",
".ov8 .ov10-lead::before { left:16px; top:16px; width:18px; height:18px; border-left-width:2px; border-top-width:2px; }",
".ov8 .ov10-lead:hover, .ov8 .ov10-lead:focus-visible { transform:translateY(-6px); }",
".ov8 .ov10-top { gap:16px; align-items:flex-start; }",
".ov8 .ov10-lead .ov8-avatar { width:56px; height:56px; border-radius:18px; font-size:22px; font-weight:700; }",
".ov8 .ov10-id { display:flex; flex-direction:column; align-items:flex-start; gap:8px; }",
".ov8 .ov10-name { font-size:20px; font-weight:700; letter-spacing:.3px; line-height:1.3; max-width:100%; }",
".ov8 .ov10-state { height:28px; padding:0 11px; font-size:12.5px; gap:7px; }",
".ov8 .ov10-state-txt { font-size:12.5px; }",
".ov8 .ov10-dot { width:8px; height:8px; }",
".ov8 .ov10-info { width:36px; height:36px; border-radius:12px; font-size:15px; }",
".ov8 .ov10-stats { justify-content:space-around; align-items:center; gap:8px; padding:16px 12px; border-radius:16px; background:linear-gradient(180deg, rgba(148,163,184,.07), rgba(148,163,184,.03)); border:1px solid rgba(148,163,184,.1); }",
".ov8 .ov10-stat { flex-direction:column; gap:4px; font-size:12px; color:var(--v10-text-2); min-width:56px; }",
".ov8 .ov10-stat svg { width:18px; height:18px; }",
".ov8 .ov10-stat-num { font-size:24px; font-weight:700; line-height:1.1; }",
".ov8 .ov10-foot { gap:10px; padding-top:16px; }",
".ov8 .ov10-foot .ov8-btn { height:36px; padding:0 14px; font-size:13px; border-radius:11px; flex:1 1 auto; }",
"/* 详情 / 项目 / 作战室 / 弹窗统一质感 */",
".ov8 .ov9-detail-head { background:linear-gradient(158deg, rgba(22,35,64,.86), rgba(8,12,24,.88)); border-radius:24px; }",
".ov8 .ov9-detail-name { font-size:30px; letter-spacing:.3px; }",
".ov8 .ov8-card { background:linear-gradient(158deg, rgba(22,35,64,.8), rgba(8,12,24,.84)); border-radius:20px; border:1px solid rgba(148,163,184,.14); }",
".ov8 .ov9-expert { background:linear-gradient(158deg, rgba(20,32,58,.78), rgba(8,12,24,.82)); border-radius:18px; }",
".ov8 .ov8-kpi { background:linear-gradient(158deg, rgba(20,32,58,.74), rgba(8,12,24,.7)); border-radius:16px; }",
".ov8 .ov8-room { border-left:1px solid rgba(34,211,238,.28); }",
".ov8 .ov10-lead:focus-visible { outline:2px solid rgba(34,211,238,.7); outline-offset:3px; }",
"@media (max-width:1160px) { .ov8 .ov10-lead-grid, .ov8 .ov10-lead-grid.is-two { grid-template-columns:repeat(2, minmax(0,420px)); justify-content:center; } }",
"@media (max-width:700px) { .ov8 .ov8-wrap { padding:18px 14px 64px; } .ov8 .ov8-title { font-size:24px; } .ov8 .ov8-head { margin-bottom:14px; } .ov8 .ov8-head-actions { width:100%; gap:8px; } .ov8 .ov8-head-actions .ov8-btn { height:36px; padding:0 12px; font-size:12.5px; flex:1 1 auto; } .ov8 .ov11-topbar { gap:10px; margin-bottom:16px; } .ov8 .ov11-topbar .ov9-viewtabs { flex:1 1 100%; justify-content:center; } .ov8 .ov11-hud { width:100%; gap:0; flex-wrap:wrap; } .ov8 .ov11-hud-cell { flex:1 1 50%; padding:6px 10px; } .ov8 .ov11-hud-num { font-size:19px; } .ov8 .ov11-hud-label { font-size:11.5px; } .ov8 .ov10-lead-grid, .ov8 .ov10-lead-grid.is-two, .ov8 .ov10-lead-grid.is-one { grid-template-columns:minmax(0,1fr); } .ov8 .ov10-lead { min-height:0; padding:20px 18px 16px; border-radius:20px; } .ov8 .ov10-name { font-size:19px; } .ov8 .ov10-lead .ov8-avatar { width:50px; height:50px; border-radius:16px; font-size:19px; } .ov8 .ov10-stat-num { font-size:22px; } .ov8 .ov10-foot .ov8-btn { height:34px; font-size:12.5px; } .ov8 .ov9-detail-name { font-size:22px; } }",
"@media (prefers-reduced-motion: reduce) { .ov8 .ov11-cta, .ov8 .ov11-hud-num, .ov8 .ov10-lead:hover, .ov8 .ov10-lead:focus-visible { animation:none !important; transform:none !important; } }",
".ov12-linked-grid { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:14px; }",
      ".ov12-linked-col { display:flex; flex-direction:column; gap:8px; padding:14px 16px; border-radius:16px; border:1px solid rgba(148,163,184,.12); background:linear-gradient(160deg, rgba(18,28,52,.66), rgba(9,14,28,.6)); min-width:0; }",
      ".ov8 .ov12-linked-cap { display:flex; align-items:center; gap:8px; font-size:13px; font-weight:600; color:#eaf6ff; letter-spacing:.3px; }",
      ".ov8 .ov12-linked-count { display:inline-grid; place-items:center; min-width:22px; height:20px; padding:0 6px; border-radius:999px; font-size:11px; font-weight:600; color:#9fe8ff; background:rgba(34,211,238,.12); border:1px solid rgba(34,211,238,.22); }",
      ".ov8 .ov12-link-item { display:flex; align-items:center; gap:10px; padding:9px 11px; border-radius:11px; border:1px solid rgba(148,163,184,.10); background:rgba(8,13,26,.5); min-width:0; color:#a9c6e8; }",
      ".ov8 .ov12-link-body { flex:1 1 auto; min-width:0; display:flex; flex-direction:column; gap:2px; }",
      ".ov8 .ov12-link-name { font-size:13px; color:#e8f4ff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }",
      ".ov8 .ov12-link-meta { font-size:11px; color:#7f97b8; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }",
      ".ov8 .ov12-link-tag { flex:0 0 auto; font-size:10.5px; color:#8aa2c4; padding:2px 7px; border-radius:999px; border:1px dashed rgba(148,163,184,.28); }",
      ".ov8 .ov12-linked-empty { font-size:12px; color:#7f97b8; padding:6px 2px; }",
      "@media (max-width:700px) { .ov12-linked-grid { grid-template-columns:minmax(0,1fr); } }",
      /* 浮窗更紧凑，常见视口下可完整容纳 */
      ".ov10-pop-layer { padding:14px 16px 12px; gap:9px; }",
      ".ov10-pop-layer .ov10-pop-sec { padding-top:8px; gap:5px; }",
      ".ov10-pop-layer .ov10-pop-row { font-size:12.5px; }",
      ".ov10-pop-layer .ov10-pop-wait { font-size:12.5px; line-height:1.5; }",
      ".ov10-pop-layer .ov10-pop-name { font-size:15px; }",
    ].join('\n')

    function V8Badge(props) {
      const m = v8StateMeta(props.state)
      const breathe = props.state === 'active' || props.state === 'awaiting_user'
      return h('span', { className: 'ov8-badge ov8-tone-' + m.tone, 'data-orch': 'badge', 'data-orch-state': props.state || '' },
        h('span', { className: 'ov8-pulse' + (breathe ? ' on' : '') }),
        h('span', { className: 'ov8-badge-icon' }, v8Icon(m.icon, 13)),
        h('span', null, props.label || m.label))
    }
    function V8Kpis(props) {
      const { kpis, filter, onFilter } = props
      return h('div', { className: 'ov8-kpis', 'data-orch': 'kpis', role: 'group', 'aria-label': '实时概览' }, (kpis || []).map((k) => h('button', {
        key: k.key, type: 'button', className: 'ov8-kpi ov8-tone-' + k.tone + (filter === k.filter && filter !== 'all' ? ' active' : ''),
        'data-orch-kpi': k.key, 'aria-pressed': filter === k.filter && filter !== 'all' ? 'true' : 'false', title: k.label + ' · ' + k.hint,
        onClick: () => { if (typeof onFilter === 'function') onFilter(k.filter === 'all' ? 'all' : (filter === k.filter ? 'all' : k.filter)) },
      },
        h('span', { className: 'ov8-kpi-icon' }, v8Icon(k.icon, 15)),
        h('span', { className: 'ov8-kpi-body' },
          h('span', { className: 'ov8-kpi-value' }, String(k.value)),
          h('span', { className: 'ov8-kpi-label' }, k.label),
          h('span', { className: 'ov8-kpi-hint' }, k.hint)))))
    }
    function v8MemberRole(m) { return [m && m.roleLabel, m && m.specialtyLabel].filter(Boolean).join(' · ') }
    function V8Team(props) {
      const team = Array.isArray(props.team) ? props.team : []
      const [expanded, setExpanded] = useState(false)
      if (!team.length) return h('div', { className: 'ov8-team-empty', 'data-orch': 'team-empty' }, v8Icon('team', 14), h('span', null, '暂无成员执行，等待负责人拆解或派活'))
      const limit = props.limit || 3
      const shown = expanded ? team : team.slice(0, limit)
      const more = team.length - limit
      return h('div', { className: 'ov8-team' },
        h('div', { className: 'ov8-team-cap' }, v8Icon('team', 13), h('span', null, '团队成员 · 干活的人')),
        h('div', { className: 'ov8-team-list' }, shown.map((m) => {
          const role = v8MemberRole(m)
          const tone = v8TeamTone(m.state)
          return h('div', { key: m.key || m.name, className: 'ov8-mchip ov8-tone-' + tone, 'data-orch': 'member', 'data-orch-member-state': m.state || '' },
            h('div', { className: 'ov8-mchip-top' },
              h('span', { className: 'ov8-mchip-dot' }),
              h('span', { className: 'ov8-mchip-name' }, m.name || '成员'),
              m.seat > 1 ? h('span', { className: 'ov8-seat' }, '#' + m.seat) : null,
              role ? h('span', { className: 'ov8-mchip-role' }, role) : null,
              h('span', { className: 'ov8-mchip-state' }, m.stateLabel || V8_TEAM_LABELS[m.state] || m.state || '')),
            m.taskTitle ? h('div', { className: 'ov8-mchip-task' }, h('span', { className: 'ov8-mchip-taskcap' }, '任务'), m.taskTitle) : null,
            m.progress ? h('div', { className: 'ov8-mchip-prog' }, m.progress) : null)
        })),
        more > 0 ? h('button', { type: 'button', className: 'ov8-more', 'data-orch': 'team-more', onClick: () => setExpanded(!expanded) }, expanded ? '收起成员' : ('＋' + more + ' 展开全部 ' + team.length + ' 名成员')) : null)
    }
    function V8Card(props) {
      const { p, sig, busy, onOpen, onCoordinator, onEdit, onAppend, onComplete, onTerminate } = props
      const meta = v8StateMeta(sig.state)
      const owner = sig.owner
      const ownerLabel = owner ? ('〔' + (owner.roleLabel || '负责人') + '〕' + owner.name) : '未指定负责会话'
      const finished = ['done', 'cancelled'].includes(p.status)
      const openCount = Number(p.openTaskCount !== undefined ? p.openTaskCount : (sig.openTaskCount || 0))
      const completeReason = finished ? '' : (openCount > 0 ? ('项目还有 ' + openCount + ' 个未结束任务，请先完成或取消这些任务') : '所有任务已结束，可标记项目完成')
      const pills = v8WaitingPills(sig)
      const clickCard = onOpen
      return h('article', { key: p.id, className: 'ov8-card ov8-tone-' + meta.tone, 'data-orch-card': p.id, 'data-orch-state': sig.state },
        h('div', { className: 'ov8-card-main', role: 'button', tabIndex: 0, 'aria-label': '查看分工：' + p.title, onClick: clickCard, onKeyDown: (e) => { if (e && (e.key === 'Enter' || e.key === ' ')) { if (typeof e.preventDefault === 'function') e.preventDefault(); clickCard() } } },
          h('div', { className: 'ov8-card-top' }, h('h2', { className: 'ov8-card-title' }, p.title), V8Badge({ state: sig.state })),
          h('div', { className: 'ov8-owner' },
            v8Avatar(owner && owner.name, owner && owner.roleLabel, 'violet', 34),
            h('div', { className: 'ov8-owner-body' },
              h('div', { className: 'ov8-owner-name' }, ownerLabel),
              h('div', { className: 'ov8-owner-hint' }, V8_ROLE_HINT)),
            owner && owner.lost ? h('span', { className: 'ov8-flag ov8-tone-red' }, v8Icon('alert', 12), '会话失联') : null),
          h(V8Team, { team: sig.team, limit: 3 }),
          h('div', { className: 'ov8-wait' },
            h('span', { className: 'ov8-wait-cap' }, v8Icon('branch', 13), h('span', null, '在等什么')),
            h('div', { className: 'ov8-wait-pills' }, pills.length ? pills.map((x) => h('span', { key: x.key, className: 'ov8-pill ov8-tone-' + x.tone, 'data-orch': 'wait-pill', 'data-orch-wait': x.key }, x.label)) : h('span', { className: 'ov8-pill ov8-tone-gray' }, '无等待卡点'))),
          sig.stuck ? h('div', { className: 'ov8-stuck-mini' }, v8Icon('flag', 12), h('span', null, sig.stuck.text)) : null),
        h('div', { className: 'ov8-card-foot' },
          h('span', { className: 'ov8-updated' }, v8Icon('clock', 12), h('span', null, '最近更新 ' + fmt(sig.lastActivityAt))),
          h('div', { className: 'ov8-card-actions' },
            h('button', { type: 'button', className: 'ov8-btn ghost small', disabled: busy, onClick: onOpen }, '查看分工'),
            h('button', { type: 'button', className: 'ov8-btn primary small', disabled: busy || !owner || !owner.sessionId, 'data-orch': 'open-coordinator', onClick: onCoordinator }, '打开负责会话'),
            h('button', { type: 'button', className: 'ov8-btn small', disabled: busy, 'data-orch': 'edit-project', onClick: onEdit }, '修改项目'),
            finished ? null : h('button', { type: 'button', className: 'ov8-btn small', disabled: busy, 'data-orch': 'append-project', onClick: onAppend }, '追加内容'),
            finished ? null : h('button', { type: 'button', className: 'ov8-btn primary small', disabled: busy || openCount > 0, 'data-orch': 'complete-project', 'data-orch-complete-reason': openCount > 0 ? completeReason : '', title: completeReason, onClick: onComplete }, '完成'),
            finished ? null : h('button', { type: 'button', className: 'ov8-btn danger small', disabled: busy, 'data-orch': 'terminate-project', onClick: onTerminate }, '终止'),
            finished ? h('span', { className: 'ov8-updated', 'data-orch': 'projects-readonly' }, '已结束 · 只读') : null)),
        (!finished && openCount > 0) ? h('div', { className: 'ov8-pause-reason', 'data-orch': 'complete-reason' }, completeReason) : null)
    }
    function v8StuckTone(stuck, state) {
      const k = stuck && stuck.kind
      if (k === 'question' || k === 'proposal') return 'violet'
      if (k === 'lost' || k === 'interrupt' || k === 'failed') return 'red'
      if (k === 'paused' || k === 'cancelled') return 'gray'
      if (k === 'review' || k === 'owner' || k === 'lead_idle') return 'amber'
      if (k === 'running') return 'cyan'
      if (k === 'done') return 'green'
      if (k === 'queued' || k === 'dependency') return 'gray'
      return state === 'error' ? 'red' : 'amber'
    }
    function V8TaskRow(t) {
      const label = (STATUS[t.status] && STATUS[t.status][0]) || t.status || '未知'
      const tone = v8TaskTone(t.status)
      const prog = t.lastProgress || t.blocker || t.error || (t.review && t.review.note) || ''
      return h('div', { key: t.id, className: 'ov8-task ov8-tone-' + tone, 'data-orch-task': t.id, 'data-orch-task-state': t.status || '' },
        h('div', { className: 'ov8-task-top' },
          h('span', { className: 'ov8-pill ov8-tone-' + tone }, label),
          h('span', { className: 'ov8-task-title' }, t.title || '未命名任务'),
          t.seat > 1 ? h('span', { className: 'ov8-seat' }, '#' + t.seat) : null,
          t.reviewOf ? h('span', { className: 'ov8-seat' }, '审查') : null),
        prog ? h('div', { className: 'ov8-task-prog' }, v8Icon('pulse', 11), h('span', null, v8Clip(prog, 160))) : null,
        h('div', { className: 'ov8-task-meta' },
          h('span', null, '更新 ' + fmt(t.updatedAt)),
          t.dependsOn && t.dependsOn.length ? h('span', null, '· 依赖 ' + t.dependsOn.length + ' 项') : null,
          t.retries ? h('span', null, '· 重试 ' + t.retries) : null))
    }
    function ProjectRoom(props) {
      const { projectId, st, questions, proposals, onClose, onCoordinator, onEdit, onPause, onAppend, onComplete, onTerminate, act, run, busy, roleLabel, initialDetail } = props
      const [detail, setDetail] = useState(initialDetail || null)
      const [error, setError] = useState('')
      const [doneOpen, setDoneOpen] = useState({})
      const load = () => { fetchJson('project?id=' + encodeURIComponent(projectId)).then((data) => { setDetail(data.project || null); setError('') }).catch((e) => setError(e && e.message || String(e))) }
      useEffect(() => { load() }, [projectId])
      const live = (st && st.projects && st.projects[projectId]) || null
      const base = detail || {}
      const p = Object.assign({}, base, live || {})
      const sig = v8Signal(p, st)
      const tasks = Array.isArray(base.tasks) ? base.tasks : (Array.isArray(p.tasks) ? p.tasks : [])
      const lanes = v8Lanes(sig.team, tasks)
      if (!sig.latestDone) { const doneT = tasks.filter((t) => t && t.status === 'completed').sort((a, b) => String(b.completedAt || b.updatedAt || '').localeCompare(String(a.completedAt || a.updatedAt || ''))); if (doneT.length) sig.latestDone = { taskId: doneT[0].id, title: v8Clip(doneT[0].title, 80), assigneeName: doneT[0].assigneeName || '', completedAt: doneT[0].completedAt || doneT[0].updatedAt || null } }
      const pa = v8PauseAction(p)
      const finished = ['done', 'cancelled'].includes(p.status)
      const openCount = tasks.length ? tasks.filter((t) => t && !['completed', 'cancelled'].includes(t.status)).length : Number(p.openTaskCount || sig.openTaskCount || 0)
      const completeReason = finished ? '' : (openCount > 0 ? ('还有 ' + openCount + ' 个未结束任务，暂时不能标记完成') : '所有任务已结束，可标记项目完成')
      const qs = (questions || []).filter((q) => q && q.projectId === projectId)
      const ps = (proposals || []).filter((r) => r && r.projectId === projectId)
      const stuckTone = v8StuckTone(sig.stuck, sig.state)
      const toggleDone = (key) => setDoneOpen(Object.assign({}, doneOpen, { [key]: !doneOpen[key] }))
      const head = h('div', { className: 'ov8-room-head' },
        h('div', null,
          h('div', { className: 'ov8-room-kicker' }, v8Icon('spark', 13), h('span', null, '项目作战室')),
          h('h2', { className: 'ov8-room-title' }, p.title || '项目'),
          h('div', { className: 'ov8-room-meta' }, V8Badge({ state: sig.state }), h('span', { className: 'ov8-updated' }, v8Icon('clock', 12), h('span', null, '最近更新 ' + fmt(sig.lastActivityAt))))),
        h('button', { type: 'button', className: 'ov8-iconbtn', 'aria-label': '关闭项目作战室', title: '关闭（Esc）', 'data-orch': 'room-close', onClick: onClose }, v8Icon('close', 16)))
      const actions = h('div', { className: 'ov8-room-actions' },
        h('button', { type: 'button', className: 'ov8-btn primary', disabled: busy || !sig.owner || !sig.owner.sessionId, 'data-orch': 'room-coordinator', onClick: onCoordinator }, '打开负责人会话'),
        h('button', { type: 'button', className: 'ov8-btn', disabled: busy, 'data-orch': 'room-edit', onClick: onEdit }, '修改项目'),
        h('button', { type: 'button', className: 'ov8-btn', disabled: busy || pa.disabled, 'data-orch': 'pause-toggle', 'data-orch-pause-reason': pa.disabled ? pa.reason : '', title: pa.disabled ? pa.reason : (pa.action === 'resume' ? '恢复项目推进' : '暂停项目推进'), onClick: () => onPause(p) }, v8Icon(pa.action === 'resume' ? 'play' : 'pause', 13), h('span', null, pa.label)),
        pa.disabled ? h('span', { className: 'ov8-pause-reason', 'data-orch': 'pause-reason' }, pa.reason) : null,
        finished ? null : h('button', { type: 'button', className: 'ov8-btn', disabled: busy, 'data-orch': 'room-append', onClick: () => onAppend(p) }, '追加内容'),
        finished ? null : h('button', { type: 'button', className: 'ov8-btn primary', disabled: busy || openCount > 0, 'data-orch': 'room-complete', 'data-orch-complete-reason': openCount > 0 ? completeReason : '', title: completeReason, onClick: () => onComplete(p) }, '完成'),
        finished ? null : h('button', { type: 'button', className: 'ov8-btn danger', disabled: busy, 'data-orch': 'room-terminate', onClick: () => onTerminate(p) }, '终止'),
        finished ? h('span', { className: 'ov9-reason', 'data-orch': 'room-readonly' }, '已结束 · 只读') : (openCount > 0 ? h('span', { className: 'ov8-pause-reason', 'data-orch': 'complete-reason' }, completeReason) : null))
      const stuck = h('div', { className: 'ov8-stuck ov8-tone-' + stuckTone, 'data-orch': 'stuck' },
        v8Icon('flag', 15),
        h('div', null, h('div', { className: 'ov8-stuck-cap' }, '当前卡在哪'), h('div', { className: 'ov8-stuck-text' }, sig.stuck ? sig.stuck.text : '暂无在途任务，待负责人推进')))
      const decide = (qs.length || ps.length) ? h('div', { className: 'ov8-room-decide', 'data-orch': 'room-decide' },
        h('div', { className: 'ov8-room-decide-title' }, v8Icon('wait', 14), h('span', null, '等你决定 · ' + (qs.length + ps.length) + ' 项')),
        qs.map((q) => h('div', { key: q.id, className: 'ov8-room-decide-item', 'data-orch-question': q.id },
          h('div', { className: 'ov8-room-decide-q' }, v8Clip(q.question, 320)),
          h('button', { type: 'button', className: 'ov8-btn primary small', disabled: busy, onClick: () => onCoordinator(q.sessionId || (sig.owner && sig.owner.sessionId)) }, '打开对话回答'))),
        ps.map((r) => h('div', { key: r.id, className: 'ov8-room-decide-item', 'data-orch-proposal': r.id },
          h('div', { className: 'ov8-room-decide-q' }, '待确认专长提案：' + roleLabel(r.roleRef) + ' · ' + (r.name || r.label || '—')),
          h('div', { className: 'ov8-actions' },
            h('button', { type: 'button', className: 'ov8-btn primary small', disabled: busy, onClick: () => run(() => act('approveProposal', { proposalId: r.id })) }, '批准'),
            h('button', { type: 'button', className: 'ov8-btn danger small', disabled: busy, onClick: () => { const reason = (typeof window.prompt === 'function') ? window.prompt('拒绝理由（可选，会转告负责会话）：', '') : ''; if (reason === null) return; run(() => act('rejectProposal', { proposalId: r.id, reason })) } }, '拒绝'))))) : null
      const tree = h('div', { className: 'ov8-tree' },
        h('div', { className: 'ov8-node ov8-node-user' },
          v8Avatar('你', '你', 'cyan', 34),
          h('div', { className: 'ov8-node-body' },
            h('div', { className: 'ov8-node-name' }, '你'),
            h('div', { className: 'ov8-node-hint' }, '只做决策' + ((qs.length + ps.length) ? (' · 有 ' + (qs.length + ps.length) + ' 项等你拍板') : ' · 其余交给负责人')))),
        h('div', { className: 'ov8-edge' }),
        h('div', { className: 'ov8-node ov8-node-lead' + (sig.owner && sig.owner.lost ? ' ov8-tone-red' : '') },
          v8Avatar(sig.owner && sig.owner.name, '负', 'violet', 34),
          h('div', { className: 'ov8-node-body' },
            h('div', { className: 'ov8-node-name' }, sig.owner ? ('〔' + (sig.owner.roleLabel || '总控') + '〕' + sig.owner.name) : '未指定负责会话'),
            h('div', { className: 'ov8-node-hint' }, V8_ROLE_HINT),
            sig.owner && sig.owner.lost ? h('span', { className: 'ov8-flag ov8-tone-red' }, v8Icon('alert', 12), '会话失联') : null)),
        h('div', { className: 'ov8-edge' }),
        h('div', { className: 'ov8-lanes', 'data-orch': 'lanes' },
          lanes.length ? lanes.map((lane) => {
            const m = lane.member
            const tone = v8TeamTone(m.state)
            const role = v8MemberRole(m)
            const open = !!doneOpen[lane.key]
            return h('div', { key: lane.key, className: 'ov8-lane ov8-tone-' + tone, 'data-orch': 'lane' },
              h('div', { className: 'ov8-lane-head' },
                v8Avatar(m.name, m.roleRef, null, 28),
                h('div', { className: 'ov8-lane-id' },
                  h('span', { className: 'ov8-lane-name' }, m.name || '成员'),
                  role ? h('span', { className: 'ov8-lane-role' }, role) : null,
                  m.seat > 1 ? h('span', { className: 'ov8-seat' }, '#' + m.seat) : null),
                h('span', { className: 'ov8-pill ov8-tone-' + tone }, m.stateLabel || V8_TEAM_LABELS[m.state] || m.state || '')),
              lane.active.length ? h('div', { className: 'ov8-tasks' }, lane.active.map((t) => V8TaskRow(t))) : h('div', { className: 'ov8-lane-empty' }, '该成员当前没有活跃任务'),
              lane.done.length ? h('button', { type: 'button', className: 'ov8-done-toggle', 'data-orch': 'lane-done-toggle', onClick: () => toggleDone(lane.key) }, (open ? '收起已完成（' : '查看已完成（') + lane.done.length + '）') : null,
              open && lane.done.length ? h('div', { className: 'ov8-tasks', 'data-orch': 'lane-done' }, lane.done.map((t) => V8TaskRow(t))) : null)
          }) : h('div', { className: 'ov8-lanes-empty', 'data-orch': 'lanes-empty' }, v8Icon('team', 16), h('div', null, '暂无成员执行，等待负责人拆解或派活'))))
      const latest = sig.latestDone ? h('div', { className: 'ov8-pill ov8-tone-green' }, '最新完成：' + sig.latestDone.title + (sig.latestDone.assigneeName ? ' · ' + sig.latestDone.assigneeName : '') + ' · ' + fmt(sig.latestDone.completedAt)) : null
      const goal = (base.brief || base.acceptance) ? h('details', { className: 'ov8-goal' },
        h('summary', null, '项目目标与验收标准'),
        base.brief ? h('div', { className: 'ov8-goal-text' }, h('div', { className: 'ov8-team-cap' }, '目标'), base.brief) : null,
        base.acceptance ? h('div', { className: 'ov8-goal-text' }, h('div', { className: 'ov8-team-cap' }, '验收标准'), base.acceptance) : null) : null
      const pills = v8WaitingPills(sig)
      return h('div', { className: 'ov8-room-backdrop', 'data-orch': 'room-backdrop', onClick: (e) => { if (e && e.target === e.currentTarget) onClose() } },
        h('aside', { className: 'ov8-room', role: 'dialog', 'aria-modal': 'true', 'aria-label': '项目作战室：' + (p.title || ''), 'data-orch': 'room', 'data-orch-project': projectId },
          h('div', { className: 'ov8-room-inner' },
            head, actions,
            error ? h('div', { className: 'orch-banner', role: 'alert' }, h('span', null, '读取项目详情失败：' + error), h('span', null, '')) : null,
            !p.id && !error ? h('div', { className: 'ov8-empty' }, '正在读取项目详情…') : null,
            p.id ? h(React.Fragment, null,
              stuck, decide,
              h('div', { className: 'ov8-wait' }, h('span', { className: 'ov8-wait-cap' }, v8Icon('branch', 13), h('span', null, '在等什么')), h('div', { className: 'ov8-wait-pills' }, pills.length ? pills.map((x) => h('span', { key: x.key, className: 'ov8-pill ov8-tone-' + x.tone }, x.label)) : h('span', { className: 'ov8-pill ov8-tone-gray' }, '无等待卡点'))),
              tree,
              latest ? h('div', { className: 'ov8-row', style: { display: 'flex', flexWrap: 'wrap', gap: 8 } }, latest) : null,
              goal
            ) : null)))
    }
    // ===================== v0.8 AI 项目指挥台 · 视图 =====================
    const PROJECT_STATUS = { open: ['推进中', 'blue'], in_progress: ['推进中', 'blue'], paused: ['已暂停', 'amber'], done: ['已完成', 'green'], cancelled: ['已取消', 'gray'] }
    function projectStatusMeta(p, questions) {
      if ((questions || []).some((q) => q && q.projectId === p.id && q.status !== 'answered' && q.status !== 'resolved' && q.status !== 'withdrawn')) return ['等你决定', 'amber']
      return PROJECT_STATUS[(p && p.status) || ''] || [(p && p.status) || '未知', 'gray']
    }
    function ownerStats(st, ownerSessionId) {
      const coords = st && st.leadWait && Array.isArray(st.leadWait.coordinators) ? st.leadWait.coordinators : []
      const c = coords.find((x) => x && x.sessionId === ownerSessionId)
      if (c) return { awaiting: Number(c.awaiting) || 0, attention: Number(c.attention) || 0 }
      let awaiting = 0, attention = 0
      for (const t of (st && st.activeTasks) || []) {
        if (!t || t.parentSessionId !== ownerSessionId) continue
        if (['queued', 'running', 'waiting'].includes(t.status)) awaiting++
        else if (['submitted', 'blocked', 'needs_report', 'interrupted'].includes(t.status)) attention++
      }
      return { awaiting, attention }
    }
    function clipText(v, n) { const s = String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s }
    function progressOf(p, st) {
      const rec = p && p.recent
      if (rec) { const body = rec.lastProgress || rec.title || ''; if (body) return clipText(body, 90) }
      const s = (st && st.sessions && st.sessions[p.ownerSessionId]) || null
      return clipText(s && (s.lastUpdate || s.lastSummary) || '', 90) || '暂无进展'
    }
    const V8_FILTER_LABEL = { all: '全部', decide: '等你决定', running: '成员执行中', owner: '待负责人处理', queue: '排队与前置等待', error: '异常卡点' }
    const V8_STATE_ORDER = { awaiting_user: 0, error: 1, paused: 2, active: 3, lead_idle: 4 }
    // ===================== v0.9 负责人 → 专家团队 → 项目 =====================
    const V9_LEAD_TONE = { awaiting_user: 'violet', error: 'red', working: 'cyan', idle: 'gray' }
    function v9Leads(st) { return (st && Array.isArray(st.leads)) ? st.leads : [] }
    function v9Clip(v, n) { const s = String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s }
    function v9CleanName(roleLabel, rawName) {
      let name = String(rawName || '').replace(/^〔[^〕]*〕\s*/u, '').trim()
      const rl = String(roleLabel || '总控').trim()
      for (let i = 0; i < 4; i++) {
        const before = name
        name = name.replace(/^(总控|负责人|coordinator)[\s:：·\-—]+/iu, '').trim()
        if (rl && name.startsWith(rl)) name = name.slice(rl.length).replace(/^[\s:：·\-—]+/u, '').trim()
        if (name === before) break
      }
      return name || String(rawName || '').trim() || '负责人'
    }
    function v9LeadStateLabel(lead) { return (lead && lead.stateLabel) || ({ awaiting_user: '等你决定', working: '处理中', error: '异常', idle: '空闲' })[lead && lead.state] || '空闲' }
    function v9ToneForState(state) {
      if (state === 'awaiting_user' || state === 'submitted') return 'violet'
      if (state === 'working' || state === 'running' || state === 'active') return 'cyan'
      if (state === 'error' || state === 'lost' || state === 'failed' || state === 'interrupted') return 'red'
      if (state === 'queued' || state === 'waiting' || state === 'blocked' || state === 'needs_report') return 'amber'
      if (state === 'done' || state === 'completed') return 'green'
      return 'gray'
    }
    function V9LeadState(props) {
      const lead = props.lead || {}
      const tone = V9_LEAD_TONE[lead.state] || 'gray'
      const pulse = lead.state === 'awaiting_user' || lead.state === 'working' || lead.state === 'error'
      return h('span', { className: 'ov9-led-state ov8-tone-' + tone, 'data-orch': props.orch || 'lead-state', 'data-orch-lead-state': lead.state || '' },
        h('span', { className: 'ov9-dot' + (pulse ? ' pulse' : '') }), h('span', null, v9LeadStateLabel(lead)))
    }
    // v1.0.0 极简负责人卡 + 简介浮窗（悬停 / 键盘 focus / 移动端点按 i）
    // v1.0.1：浮窗改为顶层 portal 浮层（挂 document.body，fixed 定位），完全脱离卡片/祖先 overflow/transform/z-index 限制；
    //         下方空间不足自动向上翻转、水平夹紧视口 16px 安全边距、滚动/resize 重新定位或关闭、窄屏(<=640px)底部抽屉 + 关闭按钮 + Esc。
    let __v10ReactDOM = null
    try { __v10ReactDOM = require('react-dom') } catch (e) { __v10ReactDOM = null }
    function v10CanPortal() {
      try { return !!(__v10ReactDOM && typeof __v10ReactDOM.createPortal === 'function' && typeof document !== 'undefined' && document.body && typeof document.createElement === 'function') } catch (e) { return false }
    }
    function v10UseRef(init) { return (typeof React.useRef === 'function') ? React.useRef(init) : { current: init } }
    function v10UseIsoLayout(fn, deps) { return (typeof React.useLayoutEffect === 'function') ? React.useLayoutEffect(fn, deps) : useEffect(fn, deps) }
    function v10ClampNum(v, lo, hi) { const n = Number(v); const x = isFinite(n) ? n : lo; return Math.max(lo, Math.min(hi, x)) }
    function v10Viewport() {
      let w = 0; let h = 0
      try { w = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 0; h = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 0 } catch (e) { /* no window */ }
      return { width: w || 1280, height: h || 800 }
    }
    // 纯函数：anchor 为触发卡片的视口矩形（left/right/top/bottom），vp 为视口，opts.height 为浮窗实测高度。
    // 宽屏：fixed 浮动层，优先下方；下方放不下（<min(内容高,180)）且上方更宽裕 → 向上翻转；水平居中并夹紧在 [margin, vw-margin-width]。
    // 窄屏（<=sheet）：底部抽屉（left/right/bottom = margin），高度上限 min(内容高, 72vh)。
    function v10PopoverLayout(anchor, vp, opts) {
      const o = opts || {}
      const gap = o.gap === undefined ? 12 : o.gap
      const margin = o.margin === undefined ? 16 : o.margin
      const sheet = o.sheet === undefined ? 640 : o.sheet
      const vw = Math.max(1, Number(vp && vp.width) || 0)
      const vh = Math.max(1, Number(vp && vp.height) || 0)
      const a = anchor || { left: 0, right: 0, top: 0, bottom: 0 }
      const wantW = Math.max(220, Number(o.width) || 380)
      const popH = Math.max(60, Number(o.height) || 220)
      if (vw <= sheet) {
        const width = Math.max(140, vw - margin * 2)
        const cap = Math.max(120, Math.floor(vh * 0.72))
        const maxHeight = Math.max(120, Math.min(popH, cap))
        return { mode: 'sheet', placement: 'sheet', left: Math.round(margin), right: Math.round(margin), bottom: Math.round(margin), top: Math.round(Math.max(margin, vh - margin - maxHeight)), width: Math.round(width), maxHeight: Math.round(maxHeight) }
      }
      const width = Math.min(wantW, vw - margin * 2)
      const spaceBelow = vh - Number(a.bottom) - gap - margin
      const spaceAbove = Number(a.top) - gap - margin
      // v1.0.1b popover fit: 优先放在能完整容纳内容的一侧；两侧都放不下时选更宽裕的一侧（必要时浮窗内部滚动）
      const fitsBelow = spaceBelow >= popH
      const fitsAbove = spaceAbove >= popH
      const below = fitsBelow ? true : (fitsAbove ? false : spaceBelow >= spaceAbove)
      const space = Math.max(120, below ? spaceBelow : spaceAbove)
      const maxHeight = Math.max(120, Math.min(Math.floor(space), Math.floor(vh - margin * 2)))
      const h = Math.min(popH, maxHeight)
      let top = below ? Number(a.bottom) + gap : Number(a.top) - gap - h
      top = v10ClampNum(top, margin, Math.max(margin, vh - margin - h))
      const center = (Number(a.left) + Number(a.right)) / 2
      const left = v10ClampNum(center - width / 2, margin, Math.max(margin, vw - margin - width))
      return { mode: 'floating', placement: below ? 'bottom' : 'top', left: Math.round(left), top: Math.round(top), right: 0, bottom: 0, width: Math.round(width), maxHeight: Math.round(maxHeight) }
    }
    // 纯函数：定位结果 → 行内样式。pos 为空时渲染在视口外不可见位置（供挂载后测量高度）。
    function v10PopoverStyle(pos, vp) {
      const base = { position: 'fixed', zIndex: 2147483200, opacity: 1, visibility: 'visible', boxSizing: 'border-box' }
      if (!pos) {
        const vw = (vp && vp.width) || 1280
        const vh = (vp && vp.height) || 800
        return Object.assign({}, base, { left: '-12000px', top: '0px', width: Math.max(180, Math.min(380, vw - 32)) + 'px', maxHeight: Math.max(120, vh - 32) + 'px', visibility: 'hidden', pointerEvents: 'none' })
      }
      if (pos.mode === 'sheet') return Object.assign({}, base, { left: pos.left + 'px', right: pos.right + 'px', bottom: pos.bottom + 'px', maxHeight: pos.maxHeight + 'px' })
      return Object.assign({}, base, { left: pos.left + 'px', top: pos.top + 'px', width: pos.width + 'px', maxHeight: pos.maxHeight + 'px' })
    }
    function v10LeadTone(lead) { return (lead && lead.lost) ? 'red' : (V9_LEAD_TONE[lead && lead.state] || 'gray') }
    function v10LeadStateText(lead) { return (lead && lead.lost) ? '失联' : v9LeadStateLabel(lead) }
    function V10LeadCard(props) {
      const { lead, busy, onDetail, onNew, onCoordinator } = props
      const [infoOpen, setInfoOpen] = useState(false)
      const [popPos, setPopPos] = useState(null)
      const portalOn = v10CanPortal()
      const cardRef = v10UseRef(null)
      const popRef = v10UseRef(null)
      const pinnedRef = v10UseRef(false)
      const closeTimer = v10UseRef(0)
      const openTimer = v10UseRef(0)
      const clearTimers = () => {
        try { if (closeTimer.current) clearTimeout(closeTimer.current); if (openTimer.current) clearTimeout(openTimer.current) } catch (e) { /* ignore */ }
        closeTimer.current = 0; openTimer.current = 0
      }
      const closeNow = () => { clearTimers(); pinnedRef.current = false; setInfoOpen(false); setPopPos(null) }
      const cancelClose = () => { try { if (closeTimer.current) clearTimeout(closeTimer.current) } catch (e) { /* ignore */ } closeTimer.current = 0 }
      // 延迟关闭：鼠标从卡片移到浮窗（portal 在 body 下）时保持打开
      const scheduleClose = () => {
        try {
          if (closeTimer.current) clearTimeout(closeTimer.current)
          closeTimer.current = setTimeout(() => { closeTimer.current = 0; if (!pinnedRef.current) { setInfoOpen(false); setPopPos(null) } }, 180)
        } catch (e) { if (!pinnedRef.current) setInfoOpen(false) }
      }
      const scheduleOpen = () => {
        if (infoOpen) { cancelClose(); return }
        try {
          if (openTimer.current) clearTimeout(openTimer.current)
          openTimer.current = setTimeout(() => { openTimer.current = 0; setInfoOpen(true) }, 120)
        } catch (e) { setInfoOpen(true) }
      }
      const toggleFromButton = () => {
        cancelClose()
        if (infoOpen) { pinnedRef.current = false; setInfoOpen(false); setPopPos(null) }
        else { pinnedRef.current = true; setInfoOpen(true) }
      }
      const openByFocus = () => { cancelClose(); if (!infoOpen) setInfoOpen(true) }
      // 定位：打开时、滚动、resize 重新计算；卡片滚出视口则关闭
      v10UseIsoLayout(function () {
        if (!portalOn || !infoOpen) return undefined
        let raf = 0
        const place = () => {
          const vp = v10Viewport()
          const card = cardRef.current
          if (!card || typeof card.getBoundingClientRect !== 'function') return
          const r = card.getBoundingClientRect()
          if (r.bottom < 4 || r.top > vp.height - 4 || r.right < 4 || r.left > vp.width - 4) { setInfoOpen(false); setPopPos(null); return }
          const pop = popRef.current
          let measured = 0
          try { measured = pop && typeof pop.getBoundingClientRect === 'function' ? Math.ceil(pop.getBoundingClientRect().height || 0) : 0 } catch (e) { measured = 0 }
          const lay = v10PopoverLayout({ left: r.left, right: r.right, top: r.top, bottom: r.bottom }, vp, { height: measured || 220, width: 380, gap: 12, margin: 16, sheet: 640 })
          setPopPos((prev) => (prev && prev.mode === lay.mode && prev.placement === lay.placement && prev.left === lay.left && prev.top === lay.top && prev.width === lay.width && prev.maxHeight === lay.maxHeight) ? prev : lay)
        }
        place()
        try { if (typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(() => { raf = 0; place() }) } catch (e) { /* ignore */ }
        const onMove = () => place()
        try { window.addEventListener('resize', onMove); window.addEventListener('scroll', onMove, true) } catch (e) { /* no window */ }
        return () => {
          try {
            if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
            window.removeEventListener('resize', onMove); window.removeEventListener('scroll', onMove, true)
          } catch (e) { /* ignore */ }
        }
      }, [portalOn, infoOpen])
      useEffect(() => {
        if (!infoOpen) return undefined
        const onDoc = (e) => {
          try {
            const t = e && e.target
            if (t && typeof t.closest === 'function' && (t.closest('[data-orch="lead-card"]') || t.closest('[data-orch="lead-pop"]') || t.closest('[data-orch="pop-mask"]'))) return
          } catch (err) { /* ignore */ }
          clearTimers(); pinnedRef.current = false; setInfoOpen(false); setPopPos(null)
        }
        const onKey = (e) => { if (e && e.key === 'Escape') closeNow() }
        try { document.addEventListener('click', onDoc); document.addEventListener('keydown', onKey) } catch (err) { /* no dom */ }
        return () => { try { document.removeEventListener('click', onDoc); document.removeEventListener('keydown', onKey) } catch (err) { /* ignore */ } }
      }, [infoOpen])
      if (!lead) return null
      const counts = lead.counts || {}
      const projects = Array.isArray(lead.projects) ? lead.projects : []
      const experts = Array.isArray(lead.experts) ? lead.experts : []
      const ordered = projects.slice().sort((a, b) => {
        const fa = (a.state === 'done' || a.state === 'cancelled') ? 1 : 0
        const fb = (b.state === 'done' || b.state === 'cancelled') ? 1 : 0
        return fa - fb || String(b.lastActivityAt || b.updatedAt || '').localeCompare(String(a.lastActivityAt || a.updatedAt || ''))
      })
      const tone = v10LeadTone(lead)
      const stateText = v10LeadStateText(lead)
      const live = !lead.lost && (lead.state === 'awaiting_user' || lead.state === 'working' || lead.state === 'error')
      const stop = (e) => { if (e && typeof e.stopPropagation === 'function') e.stopPropagation() }
      const delay = (Number(props.index) || 0) * 70
      const stat = (key, iconName, n, cap) => {
        const v = Number(n) || 0
        return h('span', { className: 'ov10-stat' + (v === 0 ? ' is-zero' : ''), 'data-orch': 'lead-stat', 'data-orch-stat': key, title: cap + '：' + String(v), 'aria-label': cap + ' ' + String(v) },
          v8Icon(iconName, 15), h('span', { key: key + ':' + String(v), className: 'ov10-stat-num' }, String(v)))
      }
      const popProjects = ordered.slice(0, 2)
      const popExperts = experts.slice(0, 6)
      const vp = v10Viewport()
      const popId = 'ov10-pop-' + String(lead.id || '')
      const popBody = [
        h('div', { className: 'ov10-pop-head' },
          h('span', { className: 'ov10-pop-title' }, lead.name || '负责人'),
          V9LeadState({ lead, orch: 'pop-state' }),
          h('button', { type: 'button', className: 'ov10-pop-close', 'data-orch': 'pop-close', 'aria-label': '关闭简介', onClick: (e) => { stop(e); closeNow() } }, '×')),
        h('div', { className: 'ov10-pop-sec' }, h('span', { className: 'ov10-pop-cap' }, '负责方向'),
          h('div', { className: 'ov10-pop-duty' }, v9Clip(lead.dutyFull || lead.duty || '尚未填写职责方向', 140))),
        h('div', { className: 'ov10-pop-sec' }, h('span', { className: 'ov10-pop-cap' }, '项目'),
          popProjects.length ? popProjects.map((lp) => h('div', { key: lp.id, className: 'ov10-pop-row ov10-tone-' + v9ToneForState(lp.state), 'data-orch': 'lead-project', 'data-orch-project-id': lp.id, 'data-orch-state': lp.state || '' },
            h('span', { className: 'ov10-dot' }), h('span', { className: 'ov10-pop-proj' }, lp.title || '未命名项目'),
            h('span', { className: 'ov10-pop-state' }, (lp.stateLabel || lp.status || '') + (lp.taskCount ? ' · ' + lp.taskCount + ' 任务' : '')))) : h('span', { className: 'ov10-pop-empty' }, '名下暂无项目')),
        h('div', { className: 'ov10-pop-sec' }, h('span', { className: 'ov10-pop-cap' }, '成员 ' + String(experts.length)),
          popExperts.length ? h('div', { className: 'ov10-pop-people' }, popExperts.map((ex) => h('span', { key: ex.key || ex.name, className: 'ov10-chip ov10-tone-' + v9ToneForState(ex.state), 'data-orch': 'pop-expert' }, h('i', null), ex.name || '成员', ex.stateLabel ? ' · ' + ex.stateLabel : ''))) : h('span', { className: 'ov10-pop-empty' }, '暂无成员')),
        (lead.summary || lead.lost) ? h('div', { className: 'ov10-pop-sec' }, h('span', { className: 'ov10-pop-cap' }, '待处理'),
          h('div', { className: 'ov10-pop-wait' }, lead.lost && !lead.summary ? ('会话失联' + (lead.lostReason ? '：' + lead.lostReason : '')) : v9Clip(lead.summary, 160))) : null,
      ]
      const popClass = 'ov10-pop' + (portalOn ? ' ov10-pop-layer ov10-tone-' + tone + (popPos ? ' is-' + popPos.mode + ' is-place-' + popPos.placement : '') : '')
      const popProps = portalOn
        ? { key: 'pop', id: popId, ref: popRef, className: popClass, 'data-orch': 'lead-pop', role: 'dialog', 'aria-label': '负责人简介与摘要', 'aria-modal': 'false', style: v10PopoverStyle(popPos, vp), onMouseEnter: cancelClose, onMouseLeave: scheduleClose, onFocus: cancelClose }
        : { key: 'pop', id: popId, className: popClass, 'data-orch': 'lead-pop', role: 'dialog', 'aria-label': '负责人简介与摘要', 'aria-hidden': infoOpen ? 'false' : 'true' }
      const popEl = h('div', popProps, ...popBody)
      const bodyTarget = (typeof document !== 'undefined' && document.body) ? document.body : null
      const portalEl = (portalOn && infoOpen && bodyTarget) ? __v10ReactDOM.createPortal(
        h(React.Fragment, null,
          popPos && popPos.mode === 'sheet' ? h('div', { key: 'mask', className: 'ov10-pop-mask', 'data-orch': 'pop-mask', 'aria-hidden': 'true', onClick: (e) => { stop(e); closeNow() } }) : null,
          popEl),
        bodyTarget) : null
      return h('article', {
        ref: portalOn ? cardRef : undefined,
        className: 'ov10-lead ov10-tone-' + tone + (live ? ' is-live' : '') + (infoOpen ? ' is-open' : ''),
        'data-orch': 'lead-card', 'data-orch-lead': lead.id, 'data-orch-lead-state': lead.state || '', 'data-orch-info-open': infoOpen ? 'true' : 'false',
        style: { animationDelay: String(delay) + 'ms' }, tabIndex: 0, role: 'button', 'aria-label': '负责人 ' + (lead.name || '') + ' · 查看详情',
        onMouseEnter: portalOn ? scheduleOpen : undefined,
        onMouseLeave: portalOn ? scheduleClose : undefined,
        onClick: (e) => { const t = e && e.target; if (t && typeof t.closest === 'function' && t.closest('button, a, input, textarea, select')) return; onDetail() },
        onKeyDown: (e) => {
          if (!e) return
          if (e.key === 'Escape') { closeNow(); const cur = e.currentTarget; const ae = typeof document !== 'undefined' ? document.activeElement : null; if (cur && ae && typeof cur.contains === 'function' && cur.contains(ae) && typeof ae.blur === 'function') ae.blur(); return }
          const t = e.target
          if (t && typeof t.closest === 'function' && t.closest('button, a, input, textarea, select')) return
          if (e.key === 'Enter' || e.key === ' ') { if (typeof e.preventDefault === 'function') e.preventDefault(); onDetail() }
        },
      },
        h('div', { className: 'ov10-top' },
          v8Avatar(lead.name, lead.roleLabel, 'violet', 56),
          h('div', { className: 'ov10-id' },
            h('div', { className: 'ov10-name', title: lead.rawName || lead.name || '' }, lead.name || '负责人'),
            h('span', { className: 'ov10-state ov10-tone-' + tone + (live ? ' is-live' : '') },
              h('span', { className: 'ov10-dot', role: 'img', title: '状态：' + stateText, 'aria-label': '状态：' + stateText, 'data-orch': 'lead-light', 'data-orch-lead-state': lead.state || '' }),
              h('span', { className: 'ov10-state-txt' }, stateText))),
          h('button', { type: 'button', className: 'ov10-info', 'data-orch': 'lead-info', 'aria-label': '负责人简介：' + (lead.name || ''), 'aria-expanded': infoOpen ? 'true' : 'false', 'aria-controls': popId, onClick: (e) => { stop(e); toggleFromButton() }, onFocus: openByFocus, onBlur: portalOn ? scheduleClose : undefined }, 'i')),
        h('div', { className: 'ov10-stats', 'data-orch': 'lead-stats' },
          stat('projects', 'spark', counts.projects !== undefined ? counts.projects : projects.length, '项目'),
          stat('experts', 'team', counts.experts !== undefined ? counts.experts : experts.length, '成员'),
          stat('waiting', 'wait', counts.awaitingUser || 0, '等待')),
        h('div', { className: 'ov10-foot' },
          h('button', { type: 'button', className: 'ov8-btn primary small', disabled: busy, 'data-orch': 'lead-detail', onClick: (e) => { stop(e); onDetail() } }, '查看详情'),
          h('button', { type: 'button', className: 'ov8-btn small', disabled: busy, 'data-orch': 'lead-new-project', onClick: (e) => { stop(e); onNew() } }, '＋ 新建项目'),
          h('button', { type: 'button', className: 'ov8-btn ghost small', disabled: busy || !lead.id, 'data-orch': 'lead-open-session', onClick: (e) => { stop(e); onCoordinator(lead.id) } }, '打开会话')),
        ...(portalOn ? [portalEl] : [popEl]))
    }
    function V9LeadCard(props) { return h(V10LeadCard, props) }
    function V9ExpertCard(props) {
      const { ex, st, busy, onOpenProject } = props
      const [openDuty, setOpenDuty] = useState(false)
      const [openDetail, setOpenDetail] = useState(false)
      if (!ex) return null
      const tone = v9ToneForState(ex.state)
      const duty = String(ex.dutyFull || ex.duty || '')
      const threads = Array.isArray(ex.threads) ? ex.threads : []
      const counts = ex.counts || {}
      const sid = ex.sessionId || ex.memberId || ''
      const sessionRec = (st && st.sessions && sid && st.sessions[sid]) || null
      const explicitKind = ex.kind || (sessionRec && sessionRec.kind) || ''
      // 非编排会话不显示为成员
      if (explicitKind && explicitKind !== 'coordinator' && explicitKind !== 'worker') return null
      const fallbackRec = { id: sid, kind: explicitKind || 'worker', name: ex.name || '', displayName: ex.name || '', workspaceId: ex.workspaceId || '', workspaceName: ex.workspaceName || '', roleRef: ex.roleRef || '', roleLabel: ex.label || ex.roleRef || '', specialtyRef: ex.specialtyRef || '', dutyId: ex.dutyId || '', dutyTitle: ex.dutyTitle || '', parentSessionId: ex.parentSessionId || '', ownerLeadId: ex.leadId || '', lastSummary: ex.lastSummary || ex.lastUpdate || '' }
      const rec = sessionRec ? Object.assign({}, fallbackRec, sessionRec) : fallbackRec
      const d = sessDetailOf(st || {}, rec)
      // 用成员台账字段兜底（summary 字段缺失时仍可展示）
      const dWorkspace = (d.workspaceName && d.workspaceName !== '未知工作区') ? d.workspaceName : (ex.workspaceName || '未知工作区')
      const dSession = (d.sessionName && d.sessionName !== sid) ? d.sessionName : (ex.name || d.sessionName || '—')
      const dDutyName = (d.dutyName && d.dutyName !== '—') ? d.dutyName : (ex.dutyTitle || '—')
      const dBadges = d.badges.length ? d.badges : ((ex.stateLabel || ex.state) ? [{ label: '状态：' + (ex.stateLabel || ex.state), tone: tone }] : [])
      const dStats = (d.stats && d.stats !== '名下任务 0 个 · 负责项目 0 个') ? d.stats : ('参与项目 ' + String(counts.projects || threads.length || 0) + ' 个 · 任务 ' + String(counts.done || 0) + ' 完成 / 共 ' + String(counts.tasks || 0) + ' 个')
      const threadLines = threads.map((th) => (th.projectTitle || th.projectId || '项目') + '：' + (th.taskTitle || th.lastTaskTitle || '暂无任务') + (th.stateLabel ? '（' + th.stateLabel + '）' : ''))
      const projectNames = d.ownedProjects || threads.map((th) => th.projectTitle).filter(Boolean).join('、') || '—'
      const relationText = '上级/所属主会话：' + (d.parentId ? (d.parentName || d.parentId) + (d.parentId ? '（' + d.parentId + '）' : '') : (ex.leadId ? '负责人 ' + ex.leadId : '无（顶级）')) + '；下级/下属成员：' + (d.childrenNames || '无') + (d.ownerLeadName ? '；所属负责人：' + d.ownerLeadName : '')
      const toggle = (e) => { if (e && typeof e.stopPropagation === 'function') e.stopPropagation(); setOpenDetail(!openDetail) }
      const onCardClick = (e) => { const t = e && e.target; if (t && typeof t.closest === 'function' && t.closest('button, a, input, textarea, select, summary')) return; setOpenDetail(!openDetail) }
      const onCardKey = (e) => { if (!e) return; const t = e.target; if (t && typeof t.closest === 'function' && t.closest('button, a, input, textarea, select, summary')) return; if (e.key === 'Enter' || e.key === ' ') { if (typeof e.preventDefault === 'function') e.preventDefault(); setOpenDetail(!openDetail) } }
      return h('article', {
        className: 'ov9-expert ov9-tone-' + tone + ' is-clickable' + (openDetail ? ' is-open' : ''),
        'data-orch': 'expert-card', 'data-orch-expert': ex.key || ex.name || '', 'data-orch-expert-state': ex.state || '', 'data-orch-lead': ex.leadId || '',
        'data-orch-expert-id': sid || ex.key || '', 'data-orch-expert-open': openDetail ? 'true' : 'false',
        tabIndex: 0, role: 'button', 'aria-expanded': openDetail ? 'true' : 'false',
        'aria-label': (ex.name || '成员') + ' · 点击' + (openDetail ? '收起' : '展开') + '全部成员信息',
        onClick: onCardClick, onKeyDown: onCardKey,
      },
        h('div', { className: 'ov9-expert-top' },
          v8Avatar(ex.name, '专', 'cyan', 34),
          h('div', { className: 'ov9-expert-id' },
            h('div', { className: 'ov9-expert-name', title: ex.name || '' }, ex.name || '成员'),
            h('div', { className: 'ov9-expert-role' }, (ex.label || ex.roleRef || '成员'))),
          h('span', { className: 'ov9-led-state ov8-tone-' + tone, 'data-orch': 'expert-state', 'data-orch-expert-state': ex.state || '' }, h('span', { className: 'ov9-dot' + (ex.state === 'running' || ex.state === 'working' ? ' pulse' : '') }), h('span', null, ex.stateLabel || ex.state || '待命'))),
        h('div', { className: 'ov9-expert-meta ov9-expert-summary-meta' },
          h('span', { 'data-orch-expert-field': 'workspaceName' }, '工作区：' + dWorkspace),
          h('span', null, '·'),
          h('span', { 'data-orch-expert-field': 'sessionName' }, '会话：' + dSession),
          h('span', null, '·'),
          h('span', { 'data-orch-expert-field': 'dutyName' }, '职责：' + dDutyName, d.dutyArchived ? chip('已归档', 'gray') : null)),
        duty ? h('div', { className: 'ov9-expert-duty' }, openDuty ? duty : v9Clip(duty, 84),
          duty.length > 84 ? h('button', { type: 'button', className: 'ov9-linkbtn', 'data-orch': 'expert-duty-more', 'aria-expanded': openDuty ? 'true' : 'false', onClick: (e) => { if (e && typeof e.stopPropagation === 'function') e.stopPropagation(); setOpenDuty(!openDuty) } }, openDuty ? '收起职责' : '查看完整职责') : null) : null,
        h('div', { className: 'ov9-expert-meta' },
          h('span', null, '参与项目 ' + String(counts.projects || threads.length || 0)),
          h('span', null, '·'),
          h('span', null, '任务 ' + String(counts.done || 0) + ' 完成 / 共 ' + String(counts.tasks || 0)),
          ex.lastActivityAt ? h('span', null, '· 最近活动 ' + fmt(ex.lastActivityAt)) : null),
        h('button', { type: 'button', className: 'ov8-btn small ov9-expert-toggle', 'data-orch': 'expert-toggle', 'aria-expanded': openDetail ? 'true' : 'false', 'aria-label': (openDetail ? '收起 ' : '展开 ') + (ex.name || '成员') + ' 的全部信息', onClick: toggle }, openDetail ? '收起全部信息' : '展开全部信息'),
        openDetail ? h('div', { className: 'orch-session-details ov9-expert-detail', 'data-orch': 'expert-details', 'data-orch-expert-id': sid || ex.key || '' },
          sessField('所属工作区名', dWorkspace, 'workspaceName'),
          sessField('会话名（显示名）', dSession, 'sessionName'),
          sessField('会话ID', sid || d.id || '—', 'sessionId'),
          sessField('主/子会话', d.kindLabel + '（' + (rec.kind || 'worker') + '）' + (ex.resident ? ' · 常驻成员' : ' · 成员'), 'kind'),
          sessField('职责名', [dDutyName, d.dutyArchived ? chip('已归档', 'gray') : null], 'dutyName'),
          sessField('职责状态', d.dutyArchived ? '已归档' : (d.dutyStatus === 'active' ? '生效中' : '—'), 'dutyStatus'),
          sessFoldField('职责说明', (d.dutyDesc && d.dutyDesc !== '—') ? d.dutyDesc : (duty || '—'), 'dutyDesc'),
          sessField('角色名', d.roleName || ex.label || '—', 'roleName'),
          sessFoldField('角色说明', d.roleDesc, 'roleDesc'),
          sessField('专长名', d.specialtyName || '—', 'specialtyName'),
          sessField('专长说明', d.specialtyDesc || '—', 'specialtyDesc'),
          sessField('父子关系', relationText, 'relation'),
          sessField('状态与标记', dBadges.length ? dBadges.map((b) => b.label).join('、') : '无', 'badges'),
          sessField('当前项目', d.currentProjectName || '—', 'currentProject'),
          sessField('当前任务', d.currentTask || (threads[0] && (threads[0].taskTitle || threads[0].lastTaskTitle)) || '无', 'currentTask'),
          sessField('项目与任务统计', dStats + (projectNames !== '—' ? '；负责项目：' + projectNames : ''), 'stats'),
          sessField('项目与任务列表', threadLines.length ? threadLines.join('；') : '暂无参与项目', 'projectTaskList'),
          sessField('私有记忆', sessEntryList(d.privateMemory, '无私有记忆', 'privateMemory'), 'privateMemory'),
          sessField('私有状态', sessEntryList(d.privateState, '无私有状态', 'privateState'), 'privateState'),
          sessField('适用共享记忆', sessEntryList(d.sharedMemory, '无适用共享记忆', 'sharedMemory'), 'sharedMemory'),
          sessField('创建时间', fmt(d.createdAt), 'createdAt'),
          sessField('更新时间', fmt(d.updatedAt) + (d.rawUpdatedAt && d.rawUpdatedAt !== d.updatedAt ? '（原始 updatedAt：' + fmt(d.rawUpdatedAt) + '）' : ''), 'updatedAt'),
          sessField('最近摘要', d.lastSummary || '—', 'lastSummary')) : null,
        threads.length ? h('div', { className: 'ov9-threads' }, threads.map((th) => {
          const tTone = v9ToneForState(th.state === 'completed' ? 'done' : (th.projectStatus === 'done' ? 'done' : (th.projectStatus === 'cancelled' ? 'idle' : th.state)))
          return h('div', { key: (th.projectId || '') + ':' + (th.sessionId || ''), className: 'ov9-thread ov9-tone-' + tTone, 'data-orch': 'expert-thread', 'data-orch-project': th.projectId || '', 'data-orch-thread-state': th.state || '' },
            h('div', { className: 'ov9-thread-top' },
              h('span', { className: 'ov9-thread-proj' }, v9Clip(th.projectTitle || th.projectId || '项目', 24)),
              h('span', { className: 'ov9-thread-state' }, th.stateLabel || th.state || '')),
            h('div', { className: 'ov9-thread-task' }, v9Clip(th.taskTitle || th.lastTaskTitle || '暂无活跃任务 · 待命中', 64)),
            th.progress ? h('div', { className: 'ov9-thread-prog' }, v9Clip(th.progress, 88)) : null,
            h('div', { className: 'ov9-thread-time' }, v8Icon('clock', 10), h('span', null, fmt(th.lastActivityAt || th.updatedAt)),
              th.projectId && typeof onOpenProject === 'function' ? h('button', { type: 'button', className: 'ov9-linkbtn', disabled: busy, 'data-orch': 'expert-open-project', onClick: (e) => { if (e && typeof e.stopPropagation === 'function') e.stopPropagation(); onOpenProject(th.projectId) } }, '作战室 →') : null))
        })) : h('div', { className: 'ov9-expert-empty' }, '暂无参与项目 · 等待负责人派活'))
    }
    function V9LeadDetail(props) {
      const { lead, st, busy, onBack, onOpen, onCoordinator, onNewProject, onEdit, onAppend, onComplete, onTerminate, onRename, onArchive } = props
      const [draft, setDraft] = useState((lead && lead.name) || '')
      const [renaming, setRenaming] = useState(false)
      const [renameErr, setRenameErr] = useState('')
      const [confirmArch, setConfirmArch] = useState(false)
      const [archiving, setArchiving] = useState(false)
      const [archErr, setArchErr] = useState('')
      if (!lead) return null
      const counts = lead.counts || {}
      const experts = Array.isArray(lead.experts) ? lead.experts : []
      const projects = Object.values((st && st.projects) || {}).filter((p) => p && p.ownerSessionId === lead.id)
      const sortP = (a, b) => {
        const fa = ['done', 'cancelled'].includes(a.status) ? 1 : 0; const fb = ['done', 'cancelled'].includes(b.status) ? 1 : 0
        return fa - fb || String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
      }
      projects.sort(sortP)
      const active = projects.filter((p) => !['done', 'cancelled'].includes(p.status))
      const done = projects.filter((p) => ['done', 'cancelled'].includes(p.status))
      const cardOf = (p) => {
        const sig = v8Signal(p, st)
        return h(V8Card, { key: p.id, p, sig, busy, onOpen: () => onOpen(p.id), onCoordinator: () => onCoordinator(p.ownerSessionId || (sig.owner && sig.owner.sessionId)), onEdit: () => onEdit(p), onAppend: () => onAppend(p), onComplete: () => onComplete(p), onTerminate: () => onTerminate(p) })
      }
      const renameBlocked = !lead.id || lead.found === false || !!lead.lost
      const renameReason = renameBlocked ? '该负责人的 DSH 会话不存在或已失联，暂时不能改名。请先恢复会话。' : ''
      const submitRename = async () => {
        if (renaming || busy || renameBlocked) return
        const next = String(draft || '').trim()
        if (!next) { setRenameErr('名称不能为空'); return }
        if (next === String(lead.name || '')) { setRenameErr('名称没有变化'); return }
        setRenameErr(''); setRenaming(true)
        try {
          const saved = typeof onRename === 'function' ? await onRename(next) : next
          setDraft(saved || next)
        } catch (e) { setRenameErr((e && e.message) || String(e)) } finally { setRenaming(false) }
      }
      const doArchive = async () => {
        if (archiving || busy) return
        setArchErr(''); setArchiving(true)
        try { if (typeof onArchive === 'function') await onArchive() } catch (e) { setArchErr((e && e.message) || String(e)); setArchiving(false) }
      }
      const linkedWs = Array.isArray(lead.linkedWorkspaces) ? lead.linkedWorkspaces : []
      const linkedSess = Array.isArray(lead.linkedSessions) ? lead.linkedSessions : []
      // v1.3 动态职责：负责会话按项目动态定义，这里只读展示（定义/改名/归档由负责会话的 orch_team 完成）
      const duties = Array.isArray(lead.duties) ? lead.duties : []
      const allDuties = ((st && st.duties) || []).filter((d) => d && d.leadId === lead.id && d.status !== 'archived')
      const dutyRules = allDuties.length ? allDuties : duties
      const dutySection = dutyRules.length ? h('div', { 'data-orch': 'lead-duties' },
        h('div', { className: 'ov9-subhead' },
          h('h3', { className: 'ov9-subtitle' }, '动态职责 · 按项目拆解'),
          h('span', { className: 'ov9-subhint' }, '职责只描述工作内容，不改变权限；定义/修改由负责会话完成')),
        h('div', { className: 'ov12-linked-grid' },
          h('div', { className: 'ov12-linked-col', 'data-orch': 'duty-list' },
            h('div', { className: 'ov12-linked-cap' }, v8Icon('team', 13), '职责', h('span', { className: 'ov12-linked-count' }, String(dutyRules.length))),
            dutyRules.map((d, i) => h('div', { key: d.id || i, className: 'ov12-link-item', 'data-orch': 'duty-item' },
              h('div', { className: 'ov12-link-body' },
                h('div', { className: 'ov12-link-name' }, (d.title || '未命名职责') + ' · v' + (d.version || 1)),
                d.description ? h('div', { className: 'ov12-link-meta' }, v9Clip(d.description, 120)) : null)))))) : null
      const linkedSection = (linkedWs.length || linkedSess.length) ? h('div', { 'data-orch': 'lead-linked' },
        h('div', { className: 'ov9-subhead' },
          h('h3', { className: 'ov9-subtitle' }, '关联资源 · 逻辑收编'),
          h('span', { className: 'ov9-subhint' }, '仅展示归属，不改变原生位置、权限或任务归属')),
        h('div', { className: 'ov12-linked-grid' },
          h('div', { className: 'ov12-linked-col', 'data-orch': 'linked-workspaces' },
            h('div', { className: 'ov12-linked-cap' }, v8Icon('team', 13), '关联工作区', h('span', { className: 'ov12-linked-count' }, String(linkedWs.length))),
            linkedWs.length ? linkedWs.map((w, i) => h('div', { key: w.id || w.nativeWorkspaceId || w.name || i, className: 'ov12-link-item', 'data-orch': 'linked-workspace' },
              v8Icon('team', 13),
              h('div', { className: 'ov12-link-body' },
                h('div', { className: 'ov12-link-name' }, w.name || w.title || '未命名工作区'),
                w.path ? h('div', { className: 'ov12-link-meta' }, w.path) : null))) : h('div', { className: 'ov12-linked-empty' }, '无关联工作区')),
          h('div', { className: 'ov12-linked-col', 'data-orch': 'linked-sessions' },
            h('div', { className: 'ov12-linked-cap' }, v8Icon('open', 13), '关联会话', h('span', { className: 'ov12-linked-count' }, String(linkedSess.length))),
            linkedSess.length ? linkedSess.map((x, i) => {
              const sid = x.sessionId || x.id || ''
              const openable = !!sid && x.openable !== false
              return h('div', { key: sid || x.key || x.path || x.name || i, className: 'ov12-link-item', 'data-orch': 'linked-session' },
                v8Icon('open', 13),
                h('div', { className: 'ov12-link-body' },
                  h('div', { className: 'ov12-link-name' }, x.name || x.title || (sid ? '会话 · ' + sid.slice(-8) : '未命名会话')),
                  h('div', { className: 'ov12-link-meta' }, (x.workspaceName ? x.workspaceName + ' · ' : '') + (x.path ? x.path : (sid ? '会话 ' + sid.slice(0, 8) + '…' : '')) + (openable ? '' : ' · 仅关联，不可直接打开'))),
                openable ? h('button', { type: 'button', className: 'ov8-btn small', 'data-orch': 'linked-open-session', 'data-session-id': sid, onClick: () => onCoordinator(sid) }, '打开会话') : h('span', { className: 'ov12-link-tag' }, '仅关联'))
            }) : h('div', { className: 'ov12-linked-empty' }, '无关联会话')))) : null
      const working = busy || renaming || archiving
      return h('section', { className: 'ov9-detail', 'data-orch': 'lead-detail', 'data-orch-lead': lead.id },
        h('div', { className: 'ov9-detail-head' },
          h('div', { className: 'ov9-kicker' }, 'LEAD NODE // 负责人节点'),
          h('div', { className: 'ov9-detail-top' },
            h('button', { type: 'button', className: 'ov8-btn small', disabled: busy, 'data-orch': 'lead-back', onClick: onBack }, '← 返回负责人列表'),
            v8Avatar(lead.name, lead.roleLabel, 'violet', 44),
            h('div', { style: { minWidth: 0, flex: '1 1 220px' } },
              h('div', { className: 'ov9-detail-name', 'data-orch': 'detail-lead-name' }, lead.name || '负责人'),
              h('div', { className: 'ov9-lead-role' }, '〔' + (lead.roleLabel || '负责人') + '〕' + (lead.workspaceName ? ' · ' + lead.workspaceName : '') + (lead.rawName ? ' · 源会话名：' + lead.rawName : ''))),
            V9LeadState({ lead }),
            lead.lost ? h('span', { className: 'ov8-flag ov8-tone-red' }, v8Icon('alert', 12), '会话失联' + (lead.lostReason ? '：' + v9Clip(lead.lostReason, 60) : '')) : null),
          h('div', { className: 'ov9-detail-duty' }, lead.dutyFull || lead.duty || '尚未填写职责方向'),
          h('div', { className: 'ov9-detail-actions' },
            h('button', { type: 'button', className: 'ov8-btn primary', disabled: busy || !lead.id, 'data-orch': 'detail-open-session', onClick: () => onCoordinator(lead.id) }, '打开负责人会话'),
            h('button', { type: 'button', className: 'ov8-btn cta', disabled: busy, 'data-orch': 'detail-new-project', onClick: () => onNewProject(lead.id) }, '＋ 新建项目（归此负责人）')),
          h('div', { className: 'ov10-rename', 'data-orch': 'lead-rename' },
            h('label', { htmlFor: 'ov10-rename-input' }, '负责人名字（= DSH 会话标题）'),
            h('input', { id: 'ov10-rename-input', className: 'orch-input', 'data-orch': 'rename-input', value: draft, maxLength: 60, disabled: working || renameBlocked, placeholder: '输入新的会话标题', onChange: (e) => { setDraft(e && e.target ? e.target.value : '') }, onKeyDown: (e) => { if (e && e.key === 'Enter') submitRename() } }),
            h('button', { type: 'button', className: 'ov8-btn small primary', disabled: working || renameBlocked || String(draft || '').trim() === String(lead.name || ''), 'data-orch': 'rename-submit', onClick: submitRename }, renaming ? '正在重命名…' : '改名并同步会话标题'),
            renameBlocked ? h('div', { className: 'ov10-rename-hint', 'data-orch': 'rename-disabled-reason' }, renameReason) : h('div', { className: 'ov10-rename-hint' }, '改名会直接重命名该负责人的 DSH 原生会话标题，并同步到首页、全部项目与详情。'),
            renameErr ? h('div', { className: 'ov10-rename-err', role: 'alert', 'data-orch': 'rename-error' }, renameErr) : null),
          h('div', { className: 'ov9-kpis', style: { marginTop: 14 } },
            h('div', { className: 'ov9-kpi' }, h('div', { className: 'ov9-kpi-num' }, String(counts.activeProjects || 0)), h('div', { className: 'ov9-kpi-cap' }, '进行中项目')),
            h('div', { className: 'ov9-kpi' }, h('div', { className: 'ov9-kpi-num' }, String(counts.projects || 0)), h('div', { className: 'ov9-kpi-cap' }, '名下项目')),
            h('div', { className: 'ov9-kpi' }, h('div', { className: 'ov9-kpi-num' }, String(counts.experts || 0)), h('div', { className: 'ov9-kpi-cap' }, '成员')),
            h('div', { className: 'ov9-kpi' }, h('div', { className: 'ov9-kpi-num' }, String(counts.awaitingUser || 0)), h('div', { className: 'ov9-kpi-cap' }, '等你决定')),
            h('div', { className: 'ov9-kpi' }, h('div', { className: 'ov9-kpi-num' }, String(counts.review || 0)), h('div', { className: 'ov9-kpi-cap' }, '待验收'))),
          lead.summary ? h('div', { className: 'ov9-lead-summary', style: { marginTop: 10 } }, v8Icon('pulse', 12), h('span', null, lead.summary)) : null,
          h('div', { className: 'ov10-arch', 'data-orch': 'lead-archive' },
            h('div', { className: 'ov10-arch-text' }, confirmArch
              ? '确认归档「' + (lead.name || '') + '」？其名下项目会随负责人一起隐藏，未结束任务（' + String(counts.activeProjects || 0) + ' 个进行中项目）将被取消并保留记录，不会自动重跑。归档后可在「高级管理 → 已归档负责人」恢复。'
              : '归档负责人：默认视图与 KPI 隐藏其本人及名下所有项目；记录保留，可在高级管理中恢复。'),
            h('div', { className: 'ov10-arch-actions' },
              confirmArch ? h('button', { type: 'button', className: 'ov8-btn danger small', disabled: working, 'data-orch': 'archive-confirm', onClick: doArchive }, archiving ? '正在归档…' : '确认归档负责人') : null,
              confirmArch ? h('button', { type: 'button', className: 'ov8-btn small', disabled: working, 'data-orch': 'archive-cancel', onClick: () => { setConfirmArch(false); setArchErr('') } }, '取消') : null,
              !confirmArch ? h('button', { type: 'button', className: 'ov8-btn small', disabled: busy || !lead.id, 'data-orch': 'lead-archive-btn', onClick: () => { setConfirmArch(true); setArchErr('') } }, '归档负责人') : null),
            archErr ? h('div', { className: 'ov10-rename-err', role: 'alert', 'data-orch': 'archive-error' }, archErr) : null)),
        h('div', null,
          h('div', { className: 'ov9-subhead' },
            h('h3', { className: 'ov9-subtitle' }, '成员 · 常驻在岗'),
            h('span', { className: 'ov9-subhint' }, '在岗成员 ' + experts.length + ' 人 · 每个岗位一条常驻会话，跨项目复用，忙时任务排队')),
          h('div', { className: 'ov9-expert-grid', 'data-orch': 'lead-experts', style: { marginTop: 10 } },
            experts.length ? experts.map((ex) => h(V9ExpertCard, { key: ex.key || ex.name, ex, st, busy, onOpenProject: (pid) => onOpen(pid) }))
              : h('div', { className: 'ov9-lead-empty', 'data-orch': 'experts-empty' }, '名下暂无成员 · 负责人派活后会在这里固定下来'))),
        linkedSection,
        dutySection,
        h('div', null,
          h('div', { className: 'ov9-subhead' },
            h('h3', { className: 'ov9-subtitle' }, '负责项目 · 作战节点'),
            h('span', { className: 'ov9-subhint' }, 'PROJECTS ' + projects.length + ' · 进行中 ' + active.length)),
          h('div', { className: 'ov8-grid', 'data-orch': 'lead-projects', style: { marginTop: 10 } },
            active.length ? active.map(cardOf) : h('div', { className: 'ov8-empty', 'data-orch': 'lead-projects-empty' }, v8Icon('spark', 20), h('span', null, '该负责人名下暂无进行中的项目。'))),
          done.length ? h('details', { className: 'ov8-finished' },
            h('summary', null, '已完成 / 已取消（' + done.length + '）'),
            h('div', { className: 'ov8-grid', style: { marginTop: 10, marginBottom: 12 } }, done.map(cardOf))) : null))
    }

    // ==== 会话视图（v1.4）：每个编排会话的摘要卡片 + 可展开全部细节；5 秒轮询 state，数据有变化才重画 ====
    const SESSION_POLL_MS = 5000
    function orchSessionList(st) {
      const sessions = (st && st.sessions) || {}
      const list = Object.keys(sessions).map((k) => sessions[k]).filter((s) => s && (s.kind === 'coordinator' || s.kind === 'worker'))
      return list.sort((a, b) => {
        const ka = a.kind === 'coordinator' ? 0 : 1; const kb = b.kind === 'coordinator' ? 0 : 1
        if (ka !== kb) return ka - kb
        return String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id).localeCompare(String(b.id))
      })
    }
    function sessVal(v) {
      if (v === undefined || v === null || v === '') return '—'
      if (typeof v === 'string') return v
      try { return typeof v === 'object' ? JSON.stringify(v) : String(v) } catch { return String(v) }
    }
    function sessEntries(v) {
      if (!v) return []
      if (Array.isArray(v)) return v.filter((it) => it !== undefined && it !== null).map((it) => (it && typeof it === 'object' && !Array.isArray(it)) ? it : { key: '', value: it })
      if (typeof v === 'object') return Object.keys(v).map((k) => ({ key: k, value: v[k] }))
      return []
    }
    function sessMergeEntries() {
      const out = []; const seen = {}
      for (let i = 0; i < arguments.length; i++) {
        for (const it of sessEntries(arguments[i])) {
          const k = it && it.key !== undefined && it.key !== null ? String(it.key) : ''
          if (k && seen[k]) continue
          if (k) seen[k] = 1
          out.push(it)
        }
      }
      return out
    }
    function sessEntryList(entries, empty, hook) {
      return h('div', { className: 'orch-session-entries', 'data-orch-session-field': hook || undefined },
        entries.length ? entries.map((it, i) => h('div', { className: 'orch-session-entry', key: (it.key || 'e') + i },
          h('span', { className: 'orch-session-entry-key' }, (it.sourceName || it.source ? '[' + (it.sourceName || it.source) + '] ' : '') + ((it.key !== undefined && it.key !== null && it.key !== '') ? String(it.key) : '条目 ' + (i + 1))),
          h('span', { className: 'orch-session-entry-val' }, sessVal(it.value !== undefined ? it.value : it)),
          (it.revision !== undefined || it.updatedBy) ? h('span', { className: 'orch-session-entry-meta' }, [it.revision !== undefined ? 'v' + it.revision : '', it.updatedBy ? 'by ' + it.updatedBy : ''].filter(Boolean).join(' · ')) : null)) : h('span', { className: 'orch-session-empty' }, empty || '无'))
    }
    function sessField(label, value, hook) {
      return h('div', { className: 'orch-session-field', key: hook || label },
        h('div', { className: 'orch-session-field-label' }, label),
        h('div', { className: 'orch-session-field-value', 'data-orch-session-field': hook || undefined }, value))
    }
    function sessDetailOf(st, rec) {
      st = st || {}; rec = rec || {}
      const profiles = st.profiles || st.entities || {}
      const pe = (profiles.sessions && rec.id && profiles.sessions[rec.id]) || {}
      const ws = (st.workspaces && rec.workspaceId && st.workspaces[rec.workspaceId]) || {}
      const we = (profiles.workspaces && rec.workspaceId && profiles.workspaces[rec.workspaceId]) || {}
      const role = (st.roles && rec.roleRef && st.roles[rec.roleRef]) || {}
      const specialty = (st.specialties && rec.specialtyRef && st.specialties[rec.specialtyRef]) || {}
      const card = pe.roleCard || rec.roleCard || we.roleCard || {}
      const sd = (st.sessionDetails && rec.id && st.sessionDetails[rec.id]) || {}
      const duties = Array.isArray(st.duties) ? st.duties : Object.keys(st.duties || {}).map((k) => st.duties[k])
      // P1: 只认会话自身的 dutyId（sd.dutyId / rec.dutyId）；不用 duties.leadId/sessionId 回退，避免把下属职责错显到主会话
      const ownDutyId = sd.dutyId || rec.dutyId || ''
      const duty = ownDutyId ? (duties.find((d) => d && d.id === ownDutyId) || {}) : {}
      const allSessions = (st.sessions && Object.keys(st.sessions).map((k) => st.sessions[k])) || []
      const parentId = sd.parentSessionId || rec.parentSessionId || ''
      const parent = parentId ? (allSessions.find((s) => s && s.id === parentId) || null) : null
      const parentName = sd.parentSessionName || (parent ? (parent.displayName || parent.name || parent.id) : '')
      const children = allSessions.filter((s) => s && s.id !== rec.id && (s.parentSessionId === rec.id || s.ownerLeadId === rec.id))
      const allTasks = Array.isArray(st.tasks) ? st.tasks : Object.keys(st.tasks || {}).map((k) => st.tasks[k])
      const ownedProjects = Object.keys(st.projects || {}).map((k) => st.projects[k]).filter((p) => p && (p.ownerSessionId === rec.id || p.leadSessionId === rec.id))
      const directTasks = allTasks.filter((t) => t && (t.sessionId === rec.id || t.parentSessionId === rec.id))
      const sdProjectIds = Array.isArray(sd.projectIds) ? sd.projectIds : []
      const statusCount = {}
      for (const t of directTasks) { const s = (t && t.status) || 'unknown'; statusCount[s] = (statusCount[s] || 0) + 1 }
      let stats
      const projectCount = sd.projectCount !== undefined ? sd.projectCount : (sdProjectIds.length || ownedProjects.length)
      if (sd.taskCounts && typeof sd.taskCounts === 'object') {
        const tc = sd.taskCounts
        stats = '名下任务 ' + (tc.total !== undefined ? tc.total : directTasks.length) + ' 个 · 进行中 ' + (tc.active || 0) + ' · 已完成 ' + (tc.done || 0) + ' · 失败 ' + (tc.failed || 0) + ' · 已取消 ' + (tc.cancelled || 0) + ' · 负责项目 ' + projectCount + ' 个'
      } else {
        const statsArr = ['名下任务 ' + directTasks.length + ' 个']
        const seenSt = {}
        for (const k of Object.keys(STATUS)) { seenSt[k] = 1; if (statusCount[k]) statsArr.push((STATUS[k][0] || k) + ' ' + statusCount[k]) }
        for (const k of Object.keys(statusCount)) if (!seenSt[k]) statsArr.push(k + ' ' + statusCount[k])
        statsArr.push('负责项目 ' + projectCount + ' 个')
        stats = statsArr.join(' · ')
      }
      // P2: 当前项目只认 projectId/projectTitle；无 projectId 时优先进行中项目（open/in_progress/running/active），否则「—」
      const curProjId = sd.projectId || rec.projectId || ''
      const currentProject = curProjId ? ((st.projects && st.projects[curProjId]) || null) : null
      const activeOwned = ownedProjects.filter((p) => p && ['in_progress', 'running', 'open', 'active'].includes(p.status))
      let currentProjectName = sd.projectTitle || ''
      if (!currentProjectName && currentProject) currentProjectName = (currentProject.title || currentProject.name || currentProject.id) + (currentProject.status ? '（' + currentProject.status + '）' : '')
      if (!currentProjectName && !curProjId && activeOwned.length) currentProjectName = activeOwned.map((p) => (p.title || p.name || p.id) + (p.status ? '（' + p.status + '）' : '')).join('、')
      if (!currentProjectName) currentProjectName = '—'
      const wsName = sd.workspaceName || rec.workspaceName || ws.name || ws.title || we.title || we.name || rec.workspaceId || '未知工作区'
      const sessionName = sd.displayName || sd.name || rec.displayName || rec.name || pe.title || pe.name || rec.id || '(未命名会话)'
      const roleName = sd.roleName || sd.roleLabel || rec.roleLabel || role.label || role.name || card.label || card.name || '—'
      const roleLabel = sd.roleLabel || rec.roleLabel || role.label || card.label || ''
      const roleDesc = role.instructions || card.instructions || pe.instructions || '—'
      const specialtyName = sd.specialtyLabel || sd.specialtyName || rec.specialtyLabel || [specialty.label, specialty.name].filter(Boolean).join(' · ') || '—'
      const specialtyDesc = specialty.description || specialty.instructions || '—'
      const kind = rec.kind || sd.kind || ''
      const explicitDutyName = sd.dutyName || sd.dutyTitle || rec.dutyTitle || duty.title || pe.dutyTitle || ''
      const dutyRoleFallback = !explicitDutyName
      // P1/P6: 无职责→角色名或「—」；旧 worker 按角色回退时标注（按角色）
      const dutyName = (explicitDutyName || roleLabel || roleName || '—') + (dutyRoleFallback && kind === 'worker' ? '（按角色）' : '')
      const dutyDesc = sd.dutyDescription || rec.dutyDescription || duty.description || pe.dutyDescription || '—'
      // 职责归档状态：dutyArchived=true 或 dutyStatus='archived'；字段缺失时视为非归档
      const dutyStatus = sd.dutyStatus || rec.dutyStatus || null
      const dutyArchived = sd.dutyArchived === true || rec.dutyArchived === true || dutyStatus === 'archived'
      const badges = []
      if (sd.stateLabel) badges.push({ label: '状态：' + sd.stateLabel, tone: ['lost', 'failed', 'blocked'].includes(sd.state) ? 'red' : (sd.state === 'running' ? 'blue' : 'gray') })
      else if (rec.status) badges.push({ label: '状态：' + rec.status, tone: 'blue' })
      if (sd.resident) badges.push({ label: '常驻', tone: 'green' })
      if (sd.seat !== undefined && sd.seat !== null) badges.push({ label: '席位 ' + sd.seat, tone: 'purple' })
      if (sd.archived || rec.archived) badges.push({ label: '已归档', tone: 'gray' })
      if (sd.retiredAt || rec.retiredAt) badges.push({ label: '已退役', tone: 'gray' })
      if (sd.locked || rec.locked) badges.push({ label: '名称锁定', tone: 'amber' })
      if (sd.lost || rec.lost) badges.push({ label: '失联', tone: 'red' })
      if (sd.frozen || rec.frozen) badges.push({ label: '已冻结', tone: 'gray' })
      return {
        id: rec.id, kind: rec.kind || sd.kind, kindLabel: (rec.kind || sd.kind) === 'coordinator' ? '主会话' : '子会话',
        workspaceId: sd.workspaceId || rec.workspaceId || '', workspaceName: wsName, sessionName,
        roleName, roleLabel, roleDesc, specialtyName, specialtyDesc, dutyName, dutyDesc, dutyStatus, dutyArchived,
        parentId, parentName, ownerLeadName: sd.ownerLeadName || '',
        childrenNames: children.map((s) => (s.displayName || s.name || s.id)).join('、'),
        badges,
        currentProjectName,
        currentProjectId: curProjId,
        stats,
        currentTask: sd.currentTaskTitle || '',
        ownedProjects: ownedProjects.map((p) => p.title || p.name || p.id).join('、'),
        privateMemory: sessMergeEntries(sd.memory, rec.memory, pe.memory, rec.privateMemory),
        privateState: sessMergeEntries(sd.stateEntries, rec.stateEntries, pe.stateEntries, rec.state, rec.privateState),
        sharedMemory: sessMergeEntries(sd.sharedMemory, ws.memory, we.memory, we.sharedMemory, ws.sharedMemory),
        createdAt: sd.createdAt || rec.createdAt || pe.createdAt || '',
        updatedAt: sd.lastUpdateAt || rec.lastUpdateAt || pe.lastUpdateAt || sd.updatedAt || rec.updatedAt || pe.updatedAt || '',
        rawUpdatedAt: sd.updatedAt || rec.updatedAt || pe.updatedAt || '',
        lastSummary: sd.lastSummary || rec.lastSummary || pe.lastSummary || pe.summary || sd.lastUpdate || rec.lastUpdate || pe.lastUpdate || ''
      }
    }
    function sessViewSig(st) {
      st = st || {}
      const profiles = st.profiles || st.entities || {}
      const sessions = {}; const extras = {}; const tasks = {}; const projects = {}; const details = {}
      const list = orchSessionList(st)
      for (const s of list) {
        sessions[s.id] = s
        if (st.sessionDetails && st.sessionDetails[s.id]) details[s.id] = st.sessionDetails[s.id]
        if (s.workspaceId) {
          extras['w:' + s.workspaceId] = (st.workspaces && st.workspaces[s.workspaceId]) || null
          extras['we:' + s.workspaceId] = (profiles.workspaces && profiles.workspaces[s.workspaceId]) || null
        }
        extras['pe:' + s.id] = (profiles.sessions && profiles.sessions[s.id]) || null
      }
      const allProjects = st.projects || {}
      for (const id of Object.keys(allProjects)) {
        const p = allProjects[id]
        if (p && (sessions[p.ownerSessionId] || sessions[p.leadSessionId] || sessions[p.sessionId])) projects[id] = p
      }
      const allTasks = Array.isArray(st.tasks) ? st.tasks : Object.keys(st.tasks || {}).map((k) => st.tasks[k])
      for (const t of allTasks) {
        if (t && (sessions[t.sessionId] || projects[t.projectId])) tasks[t.id] = t
      }
      try {
        return JSON.stringify({ sessions, details, extras, projects, tasks, roles: st.roles || {}, specialties: st.specialties || {}, duties: st.duties || [] })
      } catch { return String(Date.now()) }
    }
    function sessFoldField(label, value, hook) {
      const text = value === undefined || value === null || value === '' ? '—' : String(value)
      return h('div', { className: 'orch-session-field', key: hook || label },
        h('div', { className: 'orch-session-field-label' }, label),
        h('details', { className: 'orch-session-fold', 'data-orch-session-fold': hook || undefined },
          h('summary', null, '展开查看完整说明'),
          h('div', { className: 'orch-session-field-value', 'data-orch-session-field': hook || undefined }, text)))
    }
    function SessionCard(props) {
      const { st, rec, open, onToggle } = props
      const d = sessDetailOf(st, rec)
      return h('div', { className: 'orch-session-card', 'data-orch': 'session-card', 'data-orch-session-id': rec.id, 'data-orch-session-kind': rec.kind },
        h('div', { className: 'orch-session-card-main' },
          h('div', { style: { minWidth: 0, flex: '1 1 320px' } },
            h('div', { className: 'orch-session-card-title' },
              h('span', { className: 'orch-session-name', 'data-orch-session-field': 'sessionName' }, d.sessionName),
              chip(d.kindLabel, rec.kind === 'coordinator' ? 'purple' : 'blue'),
              d.badges.map((b, i) => chip(b.label, b.tone))),
            h('div', { className: 'orch-session-card-meta' },
              h('span', null, h('b', null, '工作区：'), h('span', { 'data-orch-session-field': 'workspaceName' }, d.workspaceName)),
              h('span', null, h('b', null, '职责：'), h('span', { 'data-orch-session-field': 'dutyName' }, d.dutyName), d.dutyArchived ? chip('已归档', 'gray') : null),
              h('span', null, h('b', null, '角色：'), h('span', { 'data-orch-session-field': 'roleName' }, d.roleLabel && d.roleLabel !== d.roleName ? d.roleLabel + ' / ' + d.roleName : d.roleName)),
              h('span', null, h('b', null, '专长：'), h('span', { 'data-orch-session-field': 'specialtyName' }, d.specialtyName))),
            d.lastSummary ? h('div', { className: 'orch-session-brief', 'data-orch-session-field': 'summaryBrief' }, d.lastSummary) : null),
          h('button', { type: 'button', className: 'orch-btn small', 'data-orch': 'session-toggle', 'data-orch-session-id': rec.id, 'aria-expanded': open ? 'true' : 'false', 'aria-label': (open ? '收起 ' : '展开 ') + d.sessionName + ' 的全部细节', onClick: onToggle }, open ? '收起细节' : '展开全部细节')),
        open ? h('div', { className: 'orch-session-details', 'data-orch': 'session-details', 'data-orch-session-id': rec.id },
          sessField('所属工作区名', d.workspaceName, 'workspaceName'),
          sessField('会话名（显示名）', d.sessionName, 'sessionName'),
          sessField('会话ID', d.id, 'sessionId'),
          sessField('主/子会话', d.kindLabel + '（' + d.kind + '）', 'kind'),
          sessField('职责名', [d.dutyName, d.dutyArchived ? chip('已归档', 'gray') : null], 'dutyName'),
          sessFoldField('职责说明', d.dutyDesc, 'dutyDesc'),
          sessField('角色名', d.roleName, 'roleName'),
          sessFoldField('角色说明', d.roleDesc, 'roleDesc'),
          sessField('专长名', d.specialtyName, 'specialtyName'),
          sessField('专长说明', d.specialtyDesc, 'specialtyDesc'),
          sessField('父子关系', (d.parentId ? '上级：' + (d.parentName || d.parentId) + '（' + d.parentId + '）' : '上级：无（顶级）') + '；下级：' + (d.childrenNames || '无') + (d.ownerLeadName ? '；所属负责人：' + d.ownerLeadName : ''), 'relation'),
          sessField('状态与标记', d.badges.length ? d.badges.map((b) => b.label).join('、') : '无', 'badges'),
          sessField('当前项目', d.currentProjectName || '无', 'currentProject'),
          sessField('当前任务', d.currentTask || '无', 'currentTask'),
          sessField('项目与任务统计', d.stats + (d.ownedProjects ? '；负责项目：' + d.ownedProjects : ''), 'stats'),
          sessField('私有记忆', sessEntryList(d.privateMemory, '无私有记忆', 'privateMemory'), 'privateMemory'),
          sessField('私有状态', sessEntryList(d.privateState, '无私有状态', 'privateState'), 'privateState'),
          sessField('适用共享记忆', sessEntryList(d.sharedMemory, '无适用共享记忆', 'sharedMemory'), 'sharedMemory'),
          sessField('创建时间', fmt(d.createdAt), 'createdAt'),
          sessField('更新时间', fmt(d.updatedAt) + (d.rawUpdatedAt && d.rawUpdatedAt !== d.updatedAt ? '（原始 updatedAt：' + fmt(d.rawUpdatedAt) + '）' : ''), 'updatedAt'),
          sessField('最近摘要', d.lastSummary || '—', 'lastSummary')) : null)
    }
    function SessionView(props) {
      const st = props.st || {}
      const [live, setLive] = useState(null)
      const [openMap, setOpenMap] = useState({})
      useEffect(() => {
        let stopped = false
        let lastSig = sessViewSig(st)
        const poll = async () => {
          try {
            const full = await fetchJson('state')
            if (!full || typeof full !== 'object') return
            const sig = sessViewSig(full)
            if (stopped || sig === lastSig) return
            lastSig = sig
            setLive(full)
          } catch { /* 容错：保留上一次数据 */ }
        }
        poll()
        const timer = setInterval(poll, SESSION_POLL_MS)
        return () => { stopped = true; clearInterval(timer) }
      }, [])
      const data = live || st
      const list = orchSessionList(data)
      const toggle = (id) => setOpenMap((prev) => Object.assign({}, prev, { [id]: !prev[id] }))
      return h('section', { className: 'orch-session-view', 'data-orch': 'sessions', 'aria-label': '编排会话' },
        h('div', { className: 'ov8-sec-head' },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
            h('h2', { className: 'ov8-sec-title' }, v8Icon('lead', 17), h('span', null, '会话 · 全部细节')),
            h('span', { className: 'ov8-sec-count' }, list.length + ' 个编排会话')),
          h('span', { className: 'orch-muted', 'data-orch': 'session-poll-note' }, '默认摘要 · 点开看全部细节 · 每 5 秒自动刷新，有变化才重画')),
        list.length ? h('div', { className: 'orch-session-list' }, list.map((rec) => h(SessionCard, { key: rec.id, st: data, rec, open: !!openMap[rec.id], onToggle: () => toggle(rec.id) }))) : h('div', { className: 'ov8-empty', 'data-orch': 'sessions-empty' }, '暂无编排会话。只展示主会话与子会话，非编排会话不在此列出。'))
    }
    const SESSION_CSS = [
      '.orch-session-view { margin-bottom:18px; }',
      '.orch-session-list { display:flex; flex-direction:column; gap:10px; margin-top:10px; }',
      '.orch-session-card { border:1px solid #2b303b; border-radius:12px; background:linear-gradient(145deg, rgba(31,35,43,.96), rgba(24,27,34,.96)); padding:13px 15px; }',
      '.orch-session-card-main { display:flex; justify-content:space-between; gap:12px; align-items:flex-start; flex-wrap:wrap; }',
      '.orch-session-card-title { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }',
      '.orch-session-name { font-size:14px; font-weight:640; color:#e7e9ee; overflow-wrap:anywhere; }',
      '.orch-session-card-meta { display:flex; gap:6px 16px; flex-wrap:wrap; margin-top:7px; color:#9aa6ba; font-size:12px; line-height:1.6; }',
      '.orch-session-card-meta b { color:#7f8ba0; font-weight:500; }',
      '.orch-session-brief { color:#b7c1d2; font-size:12px; line-height:1.65; white-space:pre-wrap; overflow-wrap:anywhere; margin-top:6px; display:-webkit-box; -webkit-line-clamp:3; line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; max-height:4.95em; }',
      '.orch-session-fold summary { cursor:pointer; color:#8fa3c8; font-size:12px; user-select:none; }',
      '.orch-session-fold[open] summary { margin-bottom:4px; }',
      '.orch-session-details { margin-top:12px; padding-top:12px; border-top:1px dashed #333a48; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px 18px; }',
      '.orch-session-field { min-width:0; }',
      '.orch-session-field-label { color:#8090a8; font-size:11px; margin-bottom:3px; }',
      '.orch-session-field-value { color:#cfd6e3; font-size:12px; line-height:1.65; white-space:pre-wrap; overflow-wrap:anywhere; }',
      '.orch-session-entries { display:flex; flex-direction:column; gap:5px; }',
      '.orch-session-entry { display:flex; gap:6px; flex-wrap:wrap; align-items:baseline; }',
      '.orch-session-entry-key { color:#a9bdff; font-family:ui-monospace,Consolas,monospace; font-size:11px; }',
      '.orch-session-entry-val { color:#c7cfdd; font-size:12px; white-space:pre-wrap; overflow-wrap:anywhere; }',
      '.orch-session-entry-meta { color:#7d889b; font-size:10px; }',
      '.orch-session-empty { color:#7d889b; font-size:12px; }',
      '.ov9-expert.is-clickable { cursor:pointer; } .ov9-expert.is-clickable:hover { box-shadow:0 0 0 1px rgba(96,165,250,.35), inset 0 0 28px rgba(34,211,238,.04); } .ov9-expert.is-open { box-shadow:0 0 0 1px rgba(96,165,250,.5), inset 0 0 28px rgba(34,211,238,.05); }',
      '.ov9-expert-toggle { align-self:flex-start; } .ov9-expert-detail { width:100%; margin-top:8px; padding-top:12px; border-top:1px dashed #333a48; } .ov9-expert-detail .orch-session-details { margin-top:0; } .ov9-expert-summary-meta { margin-top:0; }',
      '@media (max-width:760px) { .orch-session-details { grid-template-columns:1fr; } }'
    ].join('\n')
    function Workbench(props) {
      const [snap, setSnap] = useState(snapshot)
      const [busy, setBusy] = useState(false)
      const [admin, setAdmin] = useState(false)
      const [modal, setModal] = useState(null) // 'new' | { edit: projectId } | { append: projectId } | { complete: projectId } | { terminate: projectId }
      const [form, setForm] = useState(null)
      const [detail, setDetail] = useState(null)
      const [formError, setFormError] = useState('')
      const [submitting, setSubmitting] = useState(false)
      const [memKey, setMemKey] = useState('')
      const [memVal, setMemVal] = useState('')
      const [filter, setFilter] = useState('all')
      const [roomId, setRoomId] = useState(null)
      const [view, setView] = useState(null) // null=自动（有负责人时默认负责人视图）
      const [leadId, setLeadId] = useState(null)
      const [notice, setNotice] = useState(null)
      useEffect(() => subscribe(setSnap), [])
      const closeModal = () => { if (!submitting) { setModal(null); setForm(null); setDetail(null); setFormError(''); setMemKey(''); setMemVal('') } }
      useEffect(() => {
        if (!modal) return undefined
        const onKey = (e) => { if (e && e.key === 'Escape') closeModal() }
        try { window.addEventListener('keydown', onKey) } catch { /* 无事件环境 */ }
        const t = setTimeout(() => { try { const el = document.querySelector && document.querySelector('[data-orch-first-field]'); if (el && typeof el.focus === 'function') el.focus() } catch { /* 忽略 */ } }, 0)
        return () => { try { window.removeEventListener('keydown', onKey) } catch { /* 忽略 */ } clearTimeout(t) }
      }, [modal, submitting])
      useEffect(() => {
        if (!roomId) return undefined
        const onKey = (e) => { if (e && e.key === 'Escape' && !modal) setRoomId(null) }
        try { window.addEventListener('keydown', onKey) } catch { /* 无事件环境 */ }
        return () => { try { window.removeEventListener('keydown', onKey) } catch { /* 忽略 */ } }
      }, [roomId, modal])
      if (admin) return h('div', { className: 'orch-overlay', 'data-orch': 'admin' }, h('style', null, CSS + ' ' + V8_CSS + ' ' + V9_CSS), h(Page, { onBack: () => setAdmin(false) }))
      const st = snap.state
      const run = async (fn) => { if (busy) return; setBusy(true); publish({ error: '' }); try { await fn() } catch (e) { publish({ error: e && e.message || String(e) }) } finally { setBusy(false) } }
      const flash = (msg, sessionId) => { setNotice({ text: msg || '', sessionId: sessionId || null }); try { setTimeout(() => setNotice(null), 15000) } catch { /* 忽略 */ } }
      const openWorkbenchAndNative = () => { writeView('native'); selectNativePanel() }
      const openCoordinator = (sessionId) => { if (!sessionId) { publish({ error: '这个项目还没有负责会话' }); return } writeView('native'); selectNativePanel(); openNativeSession(sessionId) }
      const openRoom = (id) => { setRoomId(id); publish({ error: '' }) }
      const leads = v9Leads(st)
      const curView = view || (leads.length ? 'leads' : 'projects')
      const openLead = (id) => { setLeadId(id); setView('leads'); publish({ error: '' }) }
      const closeLead = () => { setLeadId(null); publish({ error: '' }) }
      const brandHead = h('header', { className: 'ov8-head' },
        h('div', { className: 'ov8-brand' },
          h('div', { className: 'ov8-logo' }, icon(24)),
          h('div', { className: 'ov8-brand-text' },
            h('div', { className: 'ov11-title-row' },
              h('h1', { className: 'ov8-title' }, 'AI 项目指挥台'),
              h('span', { className: 'ov11-tag', 'data-orch': 'v11-tag' }, h('i', null), '指挥中枢 · 在线')),
            h('div', { className: 'ov8-sub' }, '项目 · 负责人 · 成员 · 实时协同'))),
        h('div', { className: 'ov8-head-actions' },
          h('button', { type: 'button', className: 'ov8-btn cta ov11-cta', disabled: busy || submitting, 'data-orch-primary': 'new-project', onClick: () => openNew() }, '＋ 发起新项目'),
          h('button', { type: 'button', className: 'ov8-btn', onClick: () => setAdmin(true) }, '高级管理'),
          h('button', { type: 'button', className: 'ov8-btn', onClick: openWorkbenchAndNative }, '切回 DSH 原生界面')))
      if (!st) return h('div', { className: 'orch-wb ov8', 'data-orch': 'workbench' }, h('style', null, CSS + ' ' + V8_CSS + ' ' + V9_CSS), h('div', { className: 'ov8-wrap' }, brandHead, h(Banner, { snap }), snap.loading ? h('div', { className: 'ov8-empty' }, '正在读取项目状态…') : h('div', { className: 'ov8-empty' }, '项目指挥台暂时不可用；请稍候重试或切回原生界面。')))
      const onboarded = !!(st.preferences && st.preferences.onboarding && st.preferences.onboarding.completed)
      const projects = Object.values(st.projects || {}).filter((p) => p && !p.hidden)
      const visibleProjectIds = new Set(projects.map((p) => p.id))
      const questions = (Array.isArray(st.userQuestions) ? st.userQuestions : Object.values(st.userQuestions || {})).filter((q) => q && (q.status === undefined || q.status === 'open') && (!q.projectId || visibleProjectIds.has(q.projectId)))
      const proposals = (Array.isArray(st.roleProposals) ? st.roleProposals : []).filter((p) => p && p.status === 'pending' && (!p.projectId || visibleProjectIds.has(p.projectId)))
      const sessionOf = (id) => (st.sessions && st.sessions[id]) || null
      const roleLabel = (rid) => (st.roles && st.roles[rid] && (st.roles[rid].label || st.roles[rid].name)) || rid || '—'
      const enriched = projects.map((p) => ({ p, sig: v8Signal(p, st) }))
      const isFinished = (p) => ['done', 'cancelled'].includes(p.status)
      const sortMine = (a, b) => (V8_STATE_ORDER[a.sig.state] === undefined ? 9 : V8_STATE_ORDER[a.sig.state]) - (V8_STATE_ORDER[b.sig.state] === undefined ? 9 : V8_STATE_ORDER[b.sig.state]) || String(b.sig.lastActivityAt || b.p.updatedAt || '').localeCompare(String(a.sig.lastActivityAt || a.p.updatedAt || ''))
      const mine = enriched.filter((x) => !isFinished(x.p)).sort(sortMine)
      const finished = enriched.filter((x) => isFinished(x.p)).sort((a, b) => String(b.p.updatedAt || '').localeCompare(String(a.p.updatedAt || '')))
      const kpis = v8Kpis(st, projects, questions, proposals)
      const shownMine = filter === 'all' ? mine : mine.filter((x) => v8MatchFilter(x.sig, filter))
      const leadById = (id) => leads.find((l) => l && l.id === id) || null
      const openNew = (ownerOpt) => {
        const preset = typeof ownerOpt === 'string' && leadById(ownerOpt) ? ownerOpt : ''
        setForm({ title: '', brief: '', acceptance: '', accessMode: 'full', ownerChoice: preset }); setDetail(null); setFormError(''); setModal('new')
      }
      const openEdit = (p) => {
        setModal({ edit: p.id }); setForm(null); setDetail(null); setFormError(''); setMemKey(''); setMemVal('')
        fetchJson('project?id=' + encodeURIComponent(p.id)).then((data) => {
          const d = data.project || {}
          setDetail(d)
          setForm({ title: d.title || '', brief: d.brief || '', acceptance: d.acceptance || '', accessMode: d.accessMode || 'full', members: (d.members || []).map((m) => (typeof m === 'string' ? m : (m.sessionId || m.id || ''))).join('\n') })
        }).catch((e) => setFormError(e && e.message || String(e)))
      }
      const openAppend = (p) => { setModal({ append: p.id }); setForm({ instruction: '' }); setFormError(''); setSubmitting(false) }
      const openComplete = (p) => { setModal({ complete: p.id }); setForm(null); setFormError(''); setSubmitting(false) }
      const openTerminate = (p) => { setModal({ terminate: p.id }); setForm({ reason: '', ack: false }); setFormError(''); setSubmitting(false) }
      const reloadDetail = (id) => fetchJson('project?id=' + encodeURIComponent(id)).then((data) => { setDetail(data.project); return data.project })
      const refreshQuiet = async () => { try { await refreshSummary() } catch { /* 忽略 */ } }
      const pauseProject = (p) => {
        const a = v8PauseAction(p)
        if (a.disabled) return
        const next = p.status === 'paused' ? 'open' : 'paused'
        run(async () => { await act('updateProject', { projectId: p.id, project: { status: next } }); await refreshSummary() })
      }
      const submitNew = async () => {
        if (submitting) return
        const f = form || {}
        const title = String(f.title || '').trim(); const brief = String(f.brief || '').trim()
        if (!title) { setFormError('请填写项目名'); return }
        if (!brief) { setFormError('请填写项目目标'); return }
        const choice = String(f.ownerChoice || '') || (leads.length === 0 ? '__new__' : '')
        if (!choice && leads.length > 0) { setFormError('请先选择由哪位负责人接手这个项目，或显式选择「新建负责人」'); return }
        setFormError(''); setSubmitting(true)
        try {
          const payload = { title, brief, acceptance: String(f.acceptance || '').trim(), accessMode: f.accessMode === 'workspace' ? 'workspace' : 'full' }
          if (choice === '__new__') {
            const r = await act('createProject', payload)
            const created = r && r.created
            setModal(null); setForm(null); setDetail(null); setSubmitting(false)
            await refreshQuiet()
            setView('leads')
            flash('已新建负责人会话并创建项目：' + title, created && created.sessionId)
            if (leads.length === 0 && created && created.sessionId) openCoordinator(created.sessionId)
          } else {
            const lead = leadById(choice)
            const r = await act('createProjectForLead', Object.assign({ ownerSessionId: choice }, payload))
            const created = r && r.created
            setModal(null); setForm(null); setDetail(null); setSubmitting(false)
            await refreshQuiet()
            setView('leads')
            flash('项目「' + title + '」已交给负责人 ' + ((lead && lead.name) || choice) + '，初始项目消息已发送至其会话', (created && created.sessionId) || choice)
          }
        } catch (e) { setFormError(e && e.message || String(e)); setSubmitting(false) }
      }
      const submitAppend = async () => {
        if (submitting || !modal || !modal.append) return
        const pid = modal.append
        const f = form || {}
        const instruction = String(f.instruction || '').trim()
        if (!instruction) { setFormError('请填写要追加的内容'); return }
        const p = (st.projects && st.projects[pid]) || {}
        setFormError(''); setSubmitting(true)
        try {
          await act('appendProjectInstruction', { projectId: pid, instruction })
          setModal(null); setForm(null); setSubmitting(false)
          await refreshQuiet()
          flash('追加内容已记录并通知负责人更新计划（项目：' + (p.title || pid) + '）', p.ownerSessionId || null)
        } catch (e) { setFormError(e && e.message || String(e)); setSubmitting(false) }
      }
      const submitComplete = async () => {
        if (submitting || !modal || !modal.complete) return
        const pid = modal.complete
        const p = (st.projects && st.projects[pid]) || {}
        setFormError(''); setSubmitting(true)
        try {
          await act('completeProject', { projectId: pid })
          setModal(null); setForm(null); setSubmitting(false)
          await refreshQuiet()
          flash('项目「' + (p.title || pid) + '」已标记完成，完成时间与审计已记录', p.ownerSessionId || null)
        } catch (e) { setFormError(e && e.message || String(e)); setSubmitting(false) }
      }
      const submitTerminate = async () => {
        if (submitting || !modal || !modal.terminate) return
        const pid = modal.terminate
        const p = (st.projects && st.projects[pid]) || {}
        const f = form || {}
        if (!f.ack) { setFormError('请勾选确认：终止项目将取消其所有未结束任务'); return }
        setFormError(''); setSubmitting(true)
        try {
          const r = await act('terminateProject', { projectId: pid, reason: String(f.reason || '').trim() })
          const term = r && r.terminated
          setModal(null); setForm(null); setSubmitting(false)
          await refreshQuiet()
          flash('项目「' + (p.title || pid) + '」已终止' + (term && Array.isArray(term.cancelledTasks) ? '，取消了 ' + term.cancelledTasks.length + ' 个未结束任务' : '') + '，历史与产物已保留', p.ownerSessionId || null)
        } catch (e) { setFormError(e && e.message || String(e)); setSubmitting(false) }
      }
      const submitEdit = async () => {
        if (submitting || !modal || !modal.edit || !form) return
        const f = form
        if (!String(f.title || '').trim()) { setFormError('标题不能为空'); return }
        if (!String(f.brief || '').trim()) { setFormError('目标不能为空'); return }
        setFormError(''); setSubmitting(true)
        try {
          await act('updateProject', { projectId: modal.edit, project: { title: String(f.title).trim(), brief: String(f.brief).trim(), acceptance: String(f.acceptance || '').trim(), accessMode: f.accessMode === 'workspace' ? 'workspace' : 'full', members: String(f.members || '').split(/\n+/).map((x) => x.trim()).filter(Boolean) } })
          setModal(null); setForm(null); setDetail(null); setSubmitting(false)
        } catch (e) { setFormError(e && e.message || String(e)); setSubmitting(false) }
      }
      const decideCards = []
      questions.forEach((q) => {
        const p = (st.projects && st.projects[q.projectId]) || {}
        const owner = sessionOf(q.sessionId || p.ownerSessionId) || {}
        decideCards.push(h('div', { key: 'q-' + q.id, className: 'ov8-decide', 'data-orch-question': q.id },
          h('div', { className: 'ov8-decide-title' }, '需要你决定 · ' + (p.title || '项目')),
          h('div', { className: 'ov8-decide-meta' }, '负责会话：' + (owner.name || '—')),
          h('div', { className: 'ov8-decide-q' }, clipText(q.question, 600)),
          q.context ? h('div', { className: 'ov8-decide-meta' }, clipText(q.context, 500)) : null,
          h('div', null, h('button', { type: 'button', className: 'ov8-btn primary small', disabled: busy, onClick: () => openCoordinator(q.sessionId || p.ownerSessionId) }, '打开对话回答'))))
      })
      proposals.forEach((p) => {
        decideCards.push(h('div', { key: 'p-' + p.id, className: 'ov8-decide', 'data-orch-proposal': p.id },
          h('div', { className: 'ov8-decide-title' }, '待确认专长提案'),
          h('div', { className: 'ov8-decide-q' }, '所属角色：' + roleLabel(p.roleRef) + ' · 建议名称：' + (p.name || p.label || '—')),
          h('div', { className: 'ov8-decide-meta' }, '范围：' + clipText(p.instructions, 300)),
          p.reason ? h('div', { className: 'ov8-decide-meta' }, '理由：' + clipText(p.reason, 300)) : null,
          h('div', { className: 'ov8-actions', style: { display: 'flex', gap: 8, marginTop: 2 } },
            h('button', { type: 'button', className: 'ov8-btn primary small', disabled: busy, onClick: () => run(() => act('approveProposal', { proposalId: p.id })) }, '批准'),
            h('button', { type: 'button', className: 'ov8-btn danger small', disabled: busy, onClick: () => { const reason = (typeof window.prompt === 'function') ? window.prompt('拒绝理由（可选，会转告负责会话）：', '') : ''; if (reason === null) return; run(() => act('rejectProposal', { proposalId: p.id, reason })) } }, '拒绝'))))
      })
      const cardNode = (x) => h(V8Card, {
        key: x.p.id, p: x.p, sig: x.sig, busy: busy || submitting,
        onOpen: () => openRoom(x.p.id),
        onCoordinator: () => openCoordinator(x.p.ownerSessionId || (x.sig.owner && x.sig.owner.sessionId)),
        onEdit: () => openEdit(x.p),
        onAppend: () => openAppend(x.p),
        onComplete: () => openComplete(x.p),
        onTerminate: () => openTerminate(x.p),
      })
      const curLead = leadId ? leadById(leadId) : null
      const modalFields = (() => {
        if (!modal) return null
        const isEdit = !!(modal && modal.edit)
        const isAppend = !!(modal && modal.append)
        const isComplete = !!(modal && modal.complete)
        const isTerminate = !!(modal && modal.terminate)
        const f = form || {}
        const setF = (k, v) => setForm(Object.assign({}, form || {}, { [k]: v }))
        const field = (label, node) => h('div', { className: 'orch-field' }, h('label', null, label), node)
        const btn = (label, onClick, opt) => h('button', { type: 'button', className: 'orch-btn' + (opt && opt.cls ? ' ' + opt.cls : ''), disabled: (opt && opt.disabled) || submitting || busy, 'data-orch': opt && opt.orch, onClick: onClick }, label)
        let title = '发起新项目'; let body = null; let actions = null; let aria = '发起新项目'; let kind = 'new'
        if (isEdit) kind = 'edit'; if (isAppend) kind = 'append'; if (isComplete) kind = 'complete'; if (isTerminate) kind = 'terminate'
        if (kind === 'new') {
          const choice = String(f.ownerChoice || '')
          const opts = leads.map((l) => h('button', { key: l.id, type: 'button', className: 'ov9-option' + (choice === l.id ? ' active' : ''), 'data-orch': 'owner-option', 'data-orch-owner': l.id, 'aria-pressed': choice === l.id ? 'true' : 'false', disabled: submitting, onClick: () => setF('ownerChoice', l.id) },
            h('span', null, l.name || '负责人'), h('small', null, '〔' + (l.roleLabel || '负责人') + '〕' + v9LeadStateLabel(l) + ' · 进行中 ' + String((l.counts || {}).activeProjects || 0) + ' 项目')))
          const opts2 = opts.concat([h('button', { key: '__new__', type: 'button', className: 'ov9-option' + (choice === '__new__' ? ' active' : ''), 'data-orch': 'owner-option', 'data-orch-owner': '__new__', 'aria-pressed': choice === '__new__' ? 'true' : 'false', disabled: submitting, onClick: () => setF('ownerChoice', '__new__') },
            h('span', null, '＋ 新建负责人'), h('small', null, '新开一个负责人会话专门负责此项目（v0.7 流程）'))])
          body = h(React.Fragment, null,
            field('交给哪位负责人（必选）', h('div', { className: 'ov9-option-row', 'data-orch': 'owner-options', role: 'radiogroup', 'aria-label': '选择负责人' }, opts2)),
            !choice ? h('div', { className: 'orch-muted', style: { fontSize: 11.5, marginTop: 6, lineHeight: 1.6 } }, '默认复用现有负责人：在其名下创建项目并向该负责人会话发送初始项目消息，不新建负责人会话；如确需新负责人，请显式选择「＋ 新建负责人」。') : null,
            field('项目名', h('input', { className: 'orch-input', 'data-orch-first-field': '', value: f.title || '', maxLength: 120, disabled: submitting, onChange: (e) => setF('title', e.target.value) })),
            field('目标（必填）', h('textarea', { className: 'orch-input', style: { minHeight: 80 }, value: f.brief || '', disabled: submitting, onChange: (e) => setF('brief', e.target.value) })),
            field('验收标准（可选）', h('textarea', { className: 'orch-input', style: { minHeight: 60 }, value: f.acceptance || '', disabled: submitting, onChange: (e) => setF('acceptance', e.target.value) })),
            field('成员权限', h('select', { className: 'orch-input', value: f.accessMode || 'full', disabled: submitting, onChange: (e) => setF('accessMode', e.target.value) }, h('option', { value: 'full' }, '完全权限（默认）'), h('option', { value: 'workspace' }, '仅工作区内修改'))))
          actions = h(React.Fragment, null,
            btn(submitting ? '正在提交…' : (leads.length === 0 ? '创建并打开负责会话' : (choice === '__new__' ? '新建负责人并创建项目' : '创建项目并发送给负责人')), submitNew, { cls: 'primary', disabled: submitting, orch: 'submit-new' }),
            btn('取消', closeModal, { orch: 'modal-cancel' }))
        } else if (kind === 'edit') {
          title = '修改项目'; aria = '修改项目'
          body = (!form) ? h('div', { className: 'orch-muted' }, formError ? formError : '正在读取项目详情…') : h(React.Fragment, null,
            field('项目名', h('input', { className: 'orch-input', 'data-orch-first-field': '', value: f.title || '', maxLength: 120, disabled: submitting, onChange: (e) => setF('title', e.target.value) })),
            field('目标（goal brief）', h('textarea', { className: 'orch-input', style: { minHeight: 80 }, value: f.brief || '', disabled: submitting, onChange: (e) => setF('brief', e.target.value) })),
            field('验收标准（可选）', h('textarea', { className: 'orch-input', style: { minHeight: 60 }, value: f.acceptance || '', disabled: submitting, onChange: (e) => setF('acceptance', e.target.value) })),
            field('成员权限', h('select', { className: 'orch-input', value: f.accessMode || 'full', disabled: submitting, onChange: (e) => setF('accessMode', e.target.value) }, h('option', { value: 'full' }, '完全权限（默认）'), h('option', { value: 'workspace' }, '仅工作区内修改'))),
            field('成员会话 ID（每行一个，可选）', h('textarea', { className: 'orch-input', style: { minHeight: 54 }, value: f.members || '', disabled: submitting, onChange: (e) => setF('members', e.target.value) })),
            detail ? h('div', { style: { marginTop: 8 } },
              h('div', { className: 'orch-muted', style: { fontSize: 12, marginBottom: 4 } }, '项目记忆（' + ((detail.memory || []).length) + '）'),
              ((detail.memory || []).length ? (detail.memory || []).map((e) => h('div', { key: e.key, className: 'orch-entry' }, h('div', { className: 'orch-key' }, e.key), h('div', { className: 'orch-val' }, e.value), h('button', { type: 'button', className: 'orch-btn small danger', disabled: submitting || busy, onClick: () => run(async () => { await act('editMemory', { scope: 'project', targetId: modal.edit, operation: 'delete', key: e.key }); await reloadDetail(modal.edit) }) }, '删除'))) : h('div', { className: 'orch-muted', style: { fontSize: 12 } }, '这个项目还没有项目记忆。')),
              h('div', { className: 'orch-grid2', style: { marginTop: 6 } },
                h('input', { className: 'orch-input', placeholder: '记忆键名', value: memKey, disabled: submitting, onChange: (e) => setMemKey(e.target.value) }),
                h('input', { className: 'orch-input', placeholder: '值（仅本项目可见）', value: memVal, disabled: submitting, onChange: (e) => setMemVal(e.target.value) })),
              h('div', { className: 'orch-actions', style: { marginTop: 6 } }, h('button', { type: 'button', className: 'orch-btn small primary', disabled: submitting || busy || !memKey.trim() || !memVal.trim(), onClick: () => run(async () => { await act('editMemory', { scope: 'project', targetId: modal.edit, operation: 'set', key: memKey.trim(), value: memVal.trim() }); setMemKey(''); setMemVal(''); await reloadDetail(modal.edit) }) }, '写入项目记忆'))) : null)
          actions = h(React.Fragment, null,
            btn(submitting ? '正在提交…' : '保存修改', submitEdit, { cls: 'primary', disabled: submitting || !form || busy, orch: 'submit-edit' }),
            btn('取消', closeModal, { orch: 'modal-cancel' }))
        }
        else if (kind === 'append') {
          const p = (st.projects && st.projects[modal.append]) || {}
          const lead = sessionOf(p.ownerSessionId)
          title = '追加内容 · ' + (p.title || p.id); aria = '追加项目内容'
          body = h(React.Fragment, null,
            h('div', { className: 'orch-muted', style: { fontSize: 12, marginBottom: 10, lineHeight: 1.65 } }, '追加要求或背景会写入项目更新记录与审计，并向该项目的负责人会话（' + (lead ? (lead.roleLabel || '总控') + ' · ' + v9CleanName(lead.roleLabel, lead.name) : '负责人') + '）发送清晰消息，请其更新计划与安排。不会新建负责人或专家，也不会自动下发新任务。'),
            field('追加内容（必填）', h('textarea', { className: 'orch-input', 'data-orch-first-field': '', style: { minHeight: 110 }, value: f.instruction || '', disabled: submitting, onChange: (e) => setF('instruction', e.target.value) })),
            h('div', { className: 'orch-muted', style: { fontSize: 11.5, marginTop: 4 } }, '发送给负责人的消息会包含：项目名 + 追加内容 +「请更新计划与安排」。'))
          actions = h(React.Fragment, null,
            btn(submitting ? '正在发送…' : '确认追加并通知负责人', submitAppend, { cls: 'primary', disabled: submitting, orch: 'submit-append' }),
            btn('取消', closeModal, { orch: 'modal-cancel' }))
        } else if (kind === 'complete') {
          const p = (st.projects && st.projects[modal.complete]) || {}
          title = '完成项目 · ' + (p.title || p.id); aria = '完成项目'
          const openCount = Number(p.openTaskCount || 0)
          body = h('div', { className: 'ov9-confirm-box' },
            openCount > 0 ? ('当前仍有 ' + openCount + ' 个未结束任务，项目暂时不能标记完成。请先在项目中结束这些任务（完成或取消）。') : '确认将该项目的状态设为「已完成」？将记录完成时间与操作审计；项目卡和作战室随即转为只读（已完成）。所有历史任务、消息与产物都会保留。')
          actions = h(React.Fragment, null,
            btn(submitting ? '正在完成…' : '确认完成', submitComplete, { cls: 'primary', disabled: submitting || openCount > 0, orch: 'confirm-complete' }),
            btn('取消', closeModal, { orch: 'modal-cancel' }))
        } else if (kind === 'terminate') {
          const p = (st.projects && st.projects[modal.terminate]) || {}
          title = '终止项目 · ' + (p.title || p.id); aria = '终止项目'
          body = h(React.Fragment, null,
            h('div', { className: 'ov9-confirm-box', 'data-orch': 'terminate-warning' },
              h('div', null, '危险操作：终止后项目状态将变为「已取消」，以下影响会立即发生：'),
              h('div', null, '· 该项目所有未结束任务（排队 / 等待 / 执行中 / 阻塞 / 待验收 / 已提交 / 中断等）会被取消；'),
              h('div', null, '· 相关正在运行的成员 agent 会收到取消信号并停止当前执行；'),
              h('div', null, '· 所有历史任务、消息、审计与产物记录都会保留，不会删除；'),
              h('div', null, '· 只影响本项目的任务与成员，不会影响其他项目或负责人会话。')),
            field('终止原因（可选）', h('input', { className: 'orch-input', value: f.reason || '', maxLength: 200, disabled: submitting, onChange: (e) => setF('reason', e.target.value) })),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#ffd0d8', marginTop: 4 } },
              h('input', { type: 'checkbox', 'data-orch': 'terminate-ack', checked: !!f.ack, disabled: submitting, onChange: (e) => setF('ack', !!(e && e.target && e.target.checked)) }),
              h('span', null, '我确认终止该项目，并取消其所有未结束任务')))
          actions = h(React.Fragment, null,
            btn(submitting ? '正在终止…' : '确认终止项目', submitTerminate, { cls: 'danger', disabled: submitting || !f.ack, orch: 'confirm-terminate' }),
            btn('取消', closeModal, { orch: 'modal-cancel' }))
        }
        return h('div', { className: 'orch-modal-backdrop', onClick: (e) => { if (e && e.target === e.currentTarget) closeModal() } },
          h('div', { className: 'orch-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': aria, 'data-orch-modal': kind },
            h('h2', { className: 'orch-modal-title' }, title),
            body,
            formError ? h('div', { className: 'orch-banner', role: 'alert', style: { marginTop: 8 } }, formError) : null,
            h('div', { className: 'orch-row', style: { marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' } }, actions)))
      })()
      const filterChip = filter !== 'all' ? h('span', { className: 'ov8-filter-chip', 'data-orch': 'filter-chip' }, '筛选：' + (V8_FILTER_LABEL[filter] || filter), h('button', { type: 'button', className: 'ov8-btn ghost small', onClick: () => setFilter('all') }, '清除筛选')) : null
      const finishedBlock = h('details', { className: 'ov8-finished' },
        h('summary', null, '已完成 / 已取消（' + finished.length + '）'),
        finished.length ? finished.map((x) => {
          const p = x.p; const owner = sessionOf(p.ownerSessionId)
          return h('div', { key: p.id, className: 'ov8-finished-item', 'data-orch-card': p.id, 'data-orch-state': x.sig.state },
            h('span', null, p.title + ' · 负责人：' + ((owner && owner.name) || '—')),
            h('span', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('span', { className: 'ov9-reason', 'data-orch': 'projects-readonly' }, '已结束 · 只读'),
              V8Badge({ state: x.sig.state }),
              h('button', { type: 'button', className: 'ov8-btn ghost small', disabled: busy, onClick: () => openRoom(p.id) }, '查看分工'),
              owner ? h('button', { type: 'button', className: 'ov8-btn small', onClick: () => openCoordinator(p.ownerSessionId) }, '打开会话') : null))
        }) : h('div', { className: 'orch-muted', style: { fontSize: 12, padding: '6px 0' } }, '还没有已完成或已取消的项目。'))
      const room = roomId ? h(ProjectRoom, {
        projectId: roomId, st, questions, proposals, busy: busy || submitting, run, act, roleLabel,
        onClose: () => setRoomId(null),
        onCoordinator: () => {
          const live = (st.projects && st.projects[roomId]) || null
          const sid = (live && live.ownerSessionId) || null
          setRoomId(null)
          openCoordinator(sid)
        },
        onEdit: () => { const live = (st.projects && st.projects[roomId]) || null; if (live) openEdit(live) },
        onPause: pauseProject,
        onAppend: (p) => { openAppend(p) },
        onComplete: (p) => { openComplete(p) },
        onTerminate: (p) => { openTerminate(p) },
      }) : null
      const hudWaitTotal = leads.reduce((n, l) => n + Number((l && l.counts && l.counts.awaitingUser) || 0), 0)
      const hudCells = [
        { key: 'leads', tone: 'cyan', icon: 'lead', num: leads.length, label: '有效负责人' },
        { key: 'projects', tone: 'violet', icon: 'spark', num: projects.length, label: '全部项目' },
        { key: 'active', tone: 'green', icon: 'pulse', num: mine.length, label: '进行中' },
        { key: 'waiting', tone: 'amber', icon: 'wait', num: hudWaitTotal, label: '等你决定' },
      ]
      const hudBar = (onboarded && st.mainWorkspaceId) ? h('div', { className: 'ov11-hud', 'data-orch': 'hud', role: 'group', 'aria-label': '指挥台概览' },
        hudCells.map((c) => h('div', { key: c.key, className: 'ov11-hud-cell tone-' + c.tone, 'data-orch-hud': c.key, 'data-orch-hud-num': String(c.num) },
          h('span', { className: 'ov11-hud-icon' }, v8Icon(c.icon, 18)),
          h('span', { className: 'ov11-hud-body' },
            h('span', { key: 'n' + String(c.num), className: 'ov11-hud-num' }, String(c.num)),
            h('span', { className: 'ov11-hud-label' }, c.label))))) : null
      const viewTabs = (onboarded && st.mainWorkspaceId) ? h('div', { className: 'ov9-viewtabs', 'data-orch': 'view-tabs', role: 'tablist', 'aria-label': '视图切换' },
        h('button', { type: 'button', role: 'tab', 'aria-selected': curView === 'leads' ? 'true' : 'false', className: 'ov9-tab' + (curView === 'leads' ? ' active' : ''), 'data-orch-view': 'leads', onClick: () => { setView('leads'); setLeadId(null) } }, v8Icon('lead', 15), h('span', null, '负责人'), h('span', { className: 'ov9-tab-count' }, leads.length)),
        h('button', { type: 'button', role: 'tab', 'aria-selected': curView === 'projects' ? 'true' : 'false', className: 'ov9-tab' + (curView === 'projects' ? ' active' : ''), 'data-orch-view': 'projects', onClick: () => { setView('projects'); setLeadId(null) } }, v8Icon('spark', 15), h('span', null, '全部项目'), h('span', { className: 'ov9-tab-count' }, projects.length)),
        h('button', { type: 'button', role: 'tab', 'aria-selected': curView === 'sessions' ? 'true' : 'false', className: 'ov9-tab' + (curView === 'sessions' ? ' active' : ''), 'data-orch-view': 'sessions', onClick: () => { setView('sessions'); setLeadId(null) } }, v8Icon('lead', 15), h('span', null, '会话'), h('span', { className: 'ov9-tab-count', 'data-orch': 'session-count' }, orchSessionList(st).length))) : null
      const noticeBar = notice && notice.text ? h('div', { className: 'ov9-notice', 'data-orch': 'notice', role: 'status' },
        h('span', null, notice.text),
        h('span', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
          notice.sessionId ? h('button', { type: 'button', className: 'ov8-btn primary small', 'data-orch': 'notice-open-session', onClick: () => openCoordinator(notice.sessionId) }, '打开负责人会话') : null,
          h('button', { type: 'button', className: 'ov8-btn ghost small', 'data-orch': 'notice-close', onClick: () => setNotice(null) }, '知道了'))) : null
      const leadsSection = h('section', { className: 'ov8-section', 'data-orch': 'leads', 'aria-label': '负责人总览' },
        leads.length ? h('div', { className: 'ov9-lead-grid ov10-lead-grid' + (leads.length === 1 ? ' is-one' : (leads.length === 2 ? ' is-two' : '')), 'data-orch': 'lead-grid' }, leads.map((l, i) => h(V10LeadCard, {
          key: l.id, lead: l, index: i, busy: busy || submitting,
          onDetail: () => openLead(l.id),
          onNew: () => openNew(l.id),
          onCoordinator: (sid) => openCoordinator(sid || l.id),
        }))) : h('div', { className: 'ov8-empty', 'data-orch': 'leads-empty' }, v8Icon('lead', 20), h('span', null, '当前主工作区还没有负责人会话。可点击「＋ 发起新项目」并选择「新建负责人」开始。')),
        h('div', { className: 'ov8-foot' }, h('button', { type: 'button', className: 'ov8-btn ghost small', onClick: () => setView('projects') }, '查看全部项目 →')))
      const projectsSection = h('section', { className: 'ov8-section', 'data-orch': 'projects', 'aria-label': '我的项目' },
        h('div', { className: 'ov8-sec-head' },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' } }, h('h2', { className: 'ov8-sec-title' }, v8Icon('lead', 17), h('span', null, '我的项目 · 全部项目')), h('span', { className: 'ov8-sec-count' }, '进行中 ' + mine.length + ' · 显示 ' + shownMine.length), filterChip)),
        mine.length ? (shownMine.length ? h('div', { className: 'ov8-grid' }, shownMine.map(cardNode)) : h('div', { className: 'ov8-empty' }, '当前筛选「' + (V8_FILTER_LABEL[filter] || filter) + '」下没有项目。', h('button', { type: 'button', className: 'ov8-btn small', onClick: () => setFilter('all') }, '清除筛选'))) : h('div', { className: 'ov8-empty' }, v8Icon('spark', 20), h('span', null, '还没有进行中的项目。点击「发起新项目」开始第一个项目。')),
        finishedBlock,
        h('div', { className: 'ov8-foot' }, h('button', { type: 'button', className: 'ov8-btn ghost small', onClick: () => setAdmin(true) }, '高级管理 · 调度台设置与全部旧功能')))
      const detailSection = (curView === 'leads' && curLead) ? h(V9LeadDetail, {
        key: curLead.id, lead: curLead, st, busy: busy || submitting,
        onBack: closeLead,
        onOpen: (pid) => openRoom(pid),
        onCoordinator: (sid) => openCoordinator(sid || curLead.id),
        onNewProject: (id) => openNew(id),
        onEdit: (p) => openEdit(p),
        onAppend: (p) => openAppend(p),
        onComplete: (p) => openComplete(p),
        onTerminate: (p) => openTerminate(p),
        onRename: async (name) => {
          const r = await act('renameLead', { leadId: curLead.id, name })
          await refreshQuiet()
          const titled = (r && r.lead && r.lead.name) || name
          flash('负责人已改名为「' + titled + '」，DSH 会话标题已同步', curLead.id)
          return titled
        },
        onArchive: async () => {
          const who = curLead
          const r = await act('archiveLead', { leadId: who.id })
          await refreshQuiet()
          setLeadId(null); setView('leads')
          const n = r && r.archive && Array.isArray(r.archive.cancelledTasks) ? r.archive.cancelledTasks.length : 0
          flash('已归档负责人「' + (who.name || '') + '」：其项目已随负责人隐藏' + (n ? '，取消了 ' + n + ' 个未结束任务（记录保留）' : ''))
        },
      }) : null
      return h('div', { className: 'orch-wb ov8', 'data-orch': 'workbench', 'data-orch-view-active': curView },
        h('style', null, CSS + ' ' + V8_CSS + ' ' + V9_CSS + ' ' + SESSION_CSS),
        h('div', { className: 'ov8-wrap' },
          brandHead,
          h(Banner, { snap }),
          noticeBar,
          h('div', { className: 'ov11-topbar' }, viewTabs, hudBar),
          !onboarded ? h('div', { className: 'orch-card orch-section' }, h('div', { className: 'orch-muted', style: { lineHeight: 1.7, marginBottom: 8 } }, '第一次使用需要先完成模型与预设初始化。'), h(PreferencesForm, { st, run: (fn) => run(fn), busy })) : null,
          !st.mainWorkspaceId ? h('div', { className: 'orch-card orch-section' }, h('div', { className: 'orch-muted', style: { lineHeight: 1.7 } }, '还没有设置主工作区。请进入「高级管理」设置主工作区后再发起项目。')) : null,
          decideCards.length ? h('section', { className: 'ov8-section', 'data-orch': 'decide', 'aria-label': '需要你决定' },
            h('div', { className: 'ov8-sec-head' }, h('h2', { className: 'ov8-sec-title' }, v8Icon('wait', 17), h('span', null, '需要你决定')), h('span', { className: 'ov8-sec-count' }, decideCards.length + ' 项')),
            h('div', { className: 'ov8-decide-list' }, decideCards)) : null,
          onboarded && st.mainWorkspaceId && curView === 'leads' && !curLead ? leadsSection : null,
          onboarded && st.mainWorkspaceId && curView === 'leads' && curLead ? detailSection : null,
          onboarded && st.mainWorkspaceId && curView === 'projects' ? h(React.Fragment, null, h(V8Kpis, { kpis, filter, onFilter: setFilter }), projectsSection) : null,
          onboarded && st.mainWorkspaceId && curView === 'sessions' ? h(SessionView, { st }) : null),
        room,
        modalFields)
    }
    const VIEW_CSS = '.orch-return-btn { display:inline-flex; align-items:center; gap:4px; height:28px; padding:0 10px; border-radius:8px; border:1px solid rgba(127,140,160,.35); background:rgba(127,140,160,.12); color:inherit; font-size:12px; cursor:pointer; white-space:nowrap; } .orch-return-btn:hover { background:rgba(127,140,160,.22); }'
    function WorkbenchOverlay() {
      const [view, setView] = useState(readView())
      useEffect(() => onView(setView), [])
      if (view !== 'workbench') return null
      return h('div', { className: 'orch-overlay', 'data-orch': 'overlay', onClick: (e) => { if (e && typeof e.stopPropagation === 'function') e.stopPropagation() }, onMouseDown: (e) => { if (e && typeof e.stopPropagation === 'function') e.stopPropagation() } }, h(Workbench, { overlay: true }))
    }
    function MainPanelWindow() {
      const [view, setView] = useState(readView())
      useEffect(() => onView(setView), [])
      useEffect(() => { if (view !== 'workbench') writeView('workbench') }, [view])
      if (view === 'workbench') return h('div', { className: 'orch-root' }, h('style', null, CSS), h('div', { className: 'orch-wrap' }, h('div', { className: 'orch-empty' }, '正在打开项目工作台…')))
      return h('div', { className: 'orch-root' }, h(Workbench, { embedded: true }))
    }
    function HeaderReturn() {
      const [view, setView] = useState(readView())
      useEffect(() => onView(setView), [])
      if (view === 'workbench') return null
      return h(React.Fragment, null, h('style', null, VIEW_CSS), h('button', { type: 'button', className: 'orch-return-btn', title: '返回项目工作台', 'aria-label': '返回项目工作台', 'data-orch': 'return', onClick: () => writeView('workbench') }, '← 返回项目'))
    }
    // v1.1.1 原生侧栏隐藏：只隐藏明确归档/退役/隐藏的旧项（归档/空壳负责人、其名下已归档成员的旧会话、退役/旧版会话、旧版工作区）。
    // 所有未归档的成员会话（含常驻成员会话）及其角色工作区一律保持显示——不再有“未归档但被插件默认隐藏”的内部会话。
    // 纯插件自有 <style>（id=dsh-orchestrator-sidebar-hide），不修改原生源码；禁用/卸载插件时 effect 清理即恢复原生侧栏。
    function computeSidebarHidden(st) {
      const hiddenSessions = []; const hiddenWorkspaces = []
      if (!st || typeof st !== 'object') return { sessions: hiddenSessions, workspaces: hiddenWorkspaces }
      const seenS = new Set(); const seenW = new Set()
      const archivedIds = new Set()
      if (Array.isArray(st.archivedLeads)) { for (const a of st.archivedLeads) { if (a && a.id) archivedIds.add(String(a.id)) } }
      else if (st.archivedLeads && typeof st.archivedLeads === 'object') { for (const k of Object.keys(st.archivedLeads)) archivedIds.add(String(k)) }
      let validLeads
      if (Array.isArray(st.leads)) {
        validLeads = new Set(st.leads.filter(Boolean).map((l) => String(l.id)))
      } else {
        // 完整 state（无 leads 字段）时的等价推导：未归档且有项目的负责人
        validLeads = new Set()
        for (const p of Object.values(st.projects || {})) { if (p && p.ownerSessionId) { const oid = String(p.ownerSessionId); if (!archivedIds.has(oid)) validLeads.add(oid) } }
      }
      for (const rec of Object.values(st.sessions || {})) {
        if (!rec || !rec.id) continue
        const id = String(rec.id); if (seenS.has(id)) continue
        const kind = rec.kind
        const retired = kind === 'retired' || kind === 'legacy' || !!rec.retiredAt
        const archived = !!rec.archived || archivedIds.has(id)
        let hide = false
        if (retired || archived) hide = true
        else if (kind === 'coordinator') hide = !validLeads.has(id) // 归档或空壳负责人（非有效负责人）
        else if (rec.ownerLeadId || rec.parentSessionId) hide = !validLeads.has(String(rec.ownerLeadId || rec.parentSessionId)) // 归属已归档/隐藏负责人的旧子会话随之隐藏
        if (hide) { seenS.add(id); hiddenSessions.push(id) }
      }
      for (const wr of Object.values(st.workspaces || {})) {
        if (!wr || !wr.id) continue
        const id = String(wr.id); if (seenW.has(id)) continue
        if (wr.kind === 'role' && (wr.archived || wr.hidden || wr.retiredAt)) { seenW.add(id); hiddenWorkspaces.push(id); continue }
        if (wr.kind === 'task-legacy' || wr.kind === 'legacy' || wr.kind === 'retired' || wr.archived || wr.hidden) { seenW.add(id); hiddenWorkspaces.push(id) }
      }
      return { sessions: hiddenSessions, workspaces: hiddenWorkspaces }
    }
    function buildSidebarHideCss(hidden) {
      const safe = (v) => String(v).replace(/[^a-zA-Z0-9_.:-]/g, '')
      const out = []
      for (const id of (hidden && hidden.sessions) || []) { const k = safe(id); if (k) out.push('[data-row-key="session:' + k + '"]') }
      for (const id of (hidden && hidden.workspaces) || []) { const k = safe(id); if (k) out.push('[data-row-key="workspace:' + k + '"]') }
      if (!out.length) return ''
      return out.join(',\n') + ' { display: none !important; visibility: hidden !important; }'
    }
    function updateSidebarHidden(st) {
      if (typeof document === 'undefined' || !document.head) return
      const elId = 'dsh-orchestrator-sidebar-hide'
      let el = document.getElementById(elId)
      let css = ''
      if (st && !readShowArchivedHidden()) css = buildSidebarHideCss(computeSidebarHidden(st))
      if (!css) { if (el) el.remove(); return }
      if (!el) { el = document.createElement('style'); el.id = elId; el.setAttribute('data-orch', 'sidebar-hide'); document.head.appendChild(el) }
      if (el.textContent !== css) el.textContent = css
    }
    function buildBadgeCss(mainId, legacySessions, leadWait) {
      const esc = String(mainId).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
      const row = '[data-row-key="workspace:' + esc + '"]'
      const lw = leadWait || { coordinators: [], waitingLeads: 0 }
      const waitingLeads = Number(lw.waitingLeads) || 0
      const summary = waitingLeads > 0 ? ' · ' + waitingLeads + ' 个会话等待中' : ''
      let css = row + ' { background: linear-gradient(90deg, rgba(88,140,255,.16), rgba(88,140,255,.025) 82%) !important; box-shadow: inset 2px 0 0 #6f9bff; } ' + row + ' > span[class*="_projectText"] > span[class*="_title"]::after { content: " ★ 主' + summary + '"; display: inline-block; margin-left: 6px; padding: 1px 6px; border-radius: 99px; font-size: 10px; font-weight: 600; line-height: 16px; vertical-align: 1px; color: #b6ceff; background: rgba(88,140,255,.17); border: 1px solid rgba(113,157,255,.32); white-space: nowrap; }'
      for (const c of (Array.isArray(lw.coordinators) ? lw.coordinators : [])) {
        const id = String(c && c.sessionId || '').replace(/[^a-zA-Z0-9_.:-]/g, '')
        if (!id) continue
        const awaiting = Number(c.awaiting) || 0; const attention = Number(c.attention) || 0
        if (!awaiting && !attention) continue
        const sr = '[data-row-key="session:' + id + '"]'
        const base = ' display:inline-block; flex:0 0 auto; padding:1px 5px; border-radius:99px; font-size:9px; line-height:15px; font-weight:600; white-space:nowrap; '
        if (attention > 0) css += ' ' + sr + '::before { content:"待处理 ' + attention + '"; margin-left:auto; order:2;' + base + 'color:#f3c879; background:rgba(236,172,68,.14); border:1px solid rgba(236,172,68,.26); }'
        if (awaiting > 0) css += ' ' + sr + '::after { content:"等待 ' + awaiting + '"; ' + (attention > 0 ? 'margin-left:4px; ' : 'margin-left:auto; ') + 'order:3;' + base + 'color:#b6ceff; background:rgba(88,140,255,.17); border:1px solid rgba(113,157,255,.32); }'
      }
      for (const legacy of (Array.isArray(legacySessions) ? legacySessions : [])) {
        const id = String(legacy && legacy.id || legacy || '').replace(/[^a-zA-Z0-9_.:-]/g, '')
        if (!id) continue
        const sr = '[data-row-key="session:' + id + '"]'
        css += ' ' + sr + ' { box-shadow: inset 2px 0 0 #e3a85a; background: linear-gradient(90deg, rgba(236,172,68,.095), transparent 82%); } ' + sr + '::after { content: "未纳管"; margin-left: auto; flex: 0 0 auto; padding: 1px 5px; border-radius: 99px; color: #f3c879; background: rgba(236,172,68,.14); border: 1px solid rgba(236,172,68,.26); font-size: 9px; line-height: 15px; white-space: nowrap; }'
      }
      return css
    }
    function updateBadge(mainId, legacySessions, leadWait) {
      if (typeof document === 'undefined' || !document.head) return
      let el = document.getElementById('dsh-orchestrator-badge-style')
      if (!mainId) { if (el) el.remove(); return }
      if (!el) { el = document.createElement('style'); el.id = 'dsh-orchestrator-badge-style'; document.head.appendChild(el) }
      el.textContent = buildBadgeCss(mainId, legacySessions, leadWait)
    }
    if (typeof globalThis !== 'undefined' && globalThis.__ORCH_CLIENT_TEST__) {
      globalThis.__ORCH_CLIENT_TEST__ = { V10LeadCard, v10PopoverLayout, v10PopoverStyle, v10CanPortal, SessionView, SessionCard, sessDetailOf, sessViewSig, orchSessionList, SESSION_POLL_MS, SESSION_CSS, v10LeadTone, v10LeadStateText, ArchivesPanel, mergeSummary, buildBadgeCss, LeadWaitPanel, Overview, TaskDetail, TasksTab, InboxTab, AuditTab, Page, STATUS, KINDS, RoleProposalPanel, SpecialtiesPanel, ProfilesTab, ProjectsPanel, ACCESS, Workbench, WorkbenchOverlay, MainPanelWindow, HeaderReturn, projectStatusMeta, ownerStats, progressOf, readView, writeView, VIEW_KEY, v8StateMeta, v8Signal, v8DeriveSignal, v8WaitingPills, v8Kpis, v8MatchFilter, v8PauseAction, v8Lanes, v8Clip, v8SessionKey, V8Badge, V8Kpis, V8Team, V8Card, ProjectRoom, V8_STATE_META, V8_FILTER_LABEL, V9_CSS, V9LeadCard, V9LeadDetail, V9ExpertCard, V9LeadState, v9Leads, v9Clip, v9CleanName, v9LeadStateLabel, v9ToneForState, computeSidebarHidden, buildSidebarHideCss, updateSidebarHidden, readShowArchivedHidden, writeShowArchivedHidden, onShowArchivedHidden, SHOW_ARCHIVED_KEY, readShowInternal, writeShowInternal, onShowInternal, SHOW_INTERNAL_KEY, SidebarVisibilityPanel }
    }
    return {
      inject: ['slots', 'contextMenus', 'uiWorkspace', 'layout'],
      apply(ctx) {
        hostCtx = ctx
        ctx.effect(() => {
          const timer = setInterval(() => {
            const st = snapshot.state
            if (st && st.mainWorkspaceId) updateBadge(st.mainWorkspaceId, (st.runtime && st.runtime.legacySessions) || [], st.leadWait)
            else updateBadge(null)
          }, 800)
          return () => { clearInterval(timer); updateBadge(null) }
        }, 'dsh-orchestrator:badge')
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: () => '项目' }, () => icon(19))), 'dsh-orchestrator:sidebar')
        ctx.effect(() => { try { updateSidebarHidden(snapshot.state) } catch { /* ignore */ } return () => { try { const el = document.getElementById('dsh-orchestrator-sidebar-hide'); if (el) el.remove() } catch { /* ignore */ } } }, 'dsh-orchestrator:sidebar-hide')
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, MainPanelWindow)), 'dsh-orchestrator:main')
        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: PANEL_ID + '.workbench' }, WorkbenchOverlay)), 'dsh-orchestrator:overlay')
        ctx.effect(() => ctx.slots.inject('conversation.header.leading', () => ctx.slots.register({ name: 'conversation.header.leading' }, HeaderReturn)), 'dsh-orchestrator:header-leading')
        ctx.effect(() => ctx.contextMenus.register({
          id: 'dsh-orchestrator.workspace', target: 'workspace', order: 40,
          resolve: async (target) => {
            if (!target || !target.workspaceId) return []
            let current = snapshot.state && snapshot.state.mainWorkspaceId
            try { const s = await request('state'); current = s.mainWorkspaceId } catch { /* menu still opens without cached state */ }
            const isMain = current === target.workspaceId
            return [{ id: 'set-main', label: isMain ? '★ 主工作区（当前）' : '★ 设为主工作区', disabled: isMain, separatorBefore: true, failureLabel: '设置主工作区失败', run: async () => { await act('setMain', { workspaceId: target.workspaceId }); updateBadge(target.workspaceId); await refreshSummary(); ctx.contextMenus.notify('已设为主工作区；在这里新建的会话会自动成为只协调不执行的总控。', true) } }]
          }
        }), 'dsh-orchestrator:workspace-menu')
        ctx.effect(() => ctx.contextMenus.register({
          id: 'dsh-orchestrator.session', target: 'session', order: 41,
          resolve: async (target) => {
            if (!target || !target.sessionId) return []
            let s = snapshot.state
            try { s = await request('state') } catch { /* cached state may still identify a legacy session */ }
            if (!s || !s.mainWorkspaceId) return []
            const rec = s.sessions && s.sessions[target.sessionId]
            if (rec && rec.kind === 'coordinator' && rec.workspaceId === s.mainWorkspaceId) return [{ id: 'coordinator-current', label: '★ 负责会话（已纳管）', disabled: true }]
            const legacy = ((s.runtime && s.runtime.legacySessions) || []).some((item) => item.id === target.sessionId)
            if (!legacy) return []
            return [{ id: 'promote-legacy', label: '★ 纳为负责会话（仅协调，不执行）', separatorBefore: true, failureLabel: '纳管负责会话失败', run: async () => { await act('promoteLegacySession', { sessionId: target.sessionId }); ctx.contextMenus.notify('已纳为负责会话，后续消息按总控规则派发。若旧对话很长，建议另开新会话。', true) } }]
          }
        }), 'dsh-orchestrator:session-menu')
        refreshSummary()
      }
    }
  }
})
