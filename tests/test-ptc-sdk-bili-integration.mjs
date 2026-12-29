// Integration test against the real DSH tools layer (jest-free, run with node).
// Proves that with the real ToolsService + real PtcToolRegistry:
//   - the old coordinator allow-list (orch_* only) hides bili context tools from the PTC SDK
//   - the new allow-list (orch_* + bili context tools + ops tools) exposes compress/decompress/
//     search_context/acp_status in the PTC SDK bindings, while direct entries stay [run_code]
//   - renderSdk() (model-facing TypeScript declarations) contains the compress binding
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const CANDIDATES = [
  process.env.DSH_NODE_MODULES,
  'E:/dshworkspace/dsh-0.3-trial/dsh/node_modules',
  'E:/dshworkspace/dsh-0.3-trial/dsh/node_modules/@deepseek-ai',
].filter(Boolean)
function findNm() {
  for (const c of CANDIDATES) {
    const p = fs.existsSync(path.join(c, '@deepseek-ai', 'dsh-tools')) ? c : (path.basename(c) === '@deepseek-ai' ? path.dirname(c) : c)
    if (fs.existsSync(path.join(p, '@deepseek-ai', 'dsh-tools', 'lib', 'index.js'))) return p
  }
  return undefined
}
const nm = findNm()
if (!nm) { console.log('SKIP: real DSH node_modules not found'); process.exit(0) }
const mod = (rel) => pathToFileURL(path.join(nm, '@deepseek-ai', rel)).href
const { Context } = await import(mod('cordis/lib/index.js'))
const { ToolsService } = await import(mod('dsh-tools/lib/index.js'))
const { createScope } = await import(mod('dsh-scope/lib/index.js'))
const { PtcToolRegistry } = await import(mod('dsh-tool-registry-ptc/lib/index.js'))

const ORCH_TOOLS = ['orch_dispatch','orch_memory','orch_state','orch_role','orch_manage','orch_status','orch_profile','orch_project','orch_inspect','orch_specialty','orch_ask_user']
const OPS_TOOLS = ['ops_bash','ops_inspect_local_file','ops_load_sdk','ops_status']
const BILI_TOOLS = ['compress','decompress','search_context','acp_status','acp_cache','acp_read_original_image']
const OLD_ALLOW = [...ORCH_TOOLS, ...OPS_TOOLS]                     // pre-fix Coordinator allow list
const NEW_ALLOW = [...ORCH_TOOLS, ...OPS_TOOLS, ...BILI_TOOLS]     // post-fix
const UNRELATED = ['read', 'write', 'edit', 'skill', 'mcp__x__load_tools', 'ego_click', 'terminal_open']

let passed = 0
function ok(v, m) { assert.ok(v, m); passed++; return v }
function eq(a, b, m) { assert.deepEqual(a, b, m); passed++ }

function makeTool(name) {
  return {
    name, description: 'stub ' + name,
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'ok' }] },
    execute: async () => 'ok',
  }
}

const ctx = new Context()
ctx.provide('systemPrompt', { tools() {}, section() { return () => {} }, getSectionOrder() { return 0 } })
const tools = new ToolsService(ctx)
for (const n of [...BILI_TOOLS, ...OPS_TOOLS, ...ORCH_TOOLS, ...UNRELATED]) ctx.tools.register(makeTool(n))

const runtime = { language: 'typescript', programFormat: 'function-body' }
const reg = new PtcToolRegistry(ctx, { name: 'run_code', runtime })
reg.mountRoot()

function scenario(agent, allow) {
  const scope = createScope(ctx, agent)
  const dispose = scope.ctx.tools.restrict({ allow: allow.slice() })
  return { scope, dispose }
}

// --- Scenario A: old coordinator allow-list (pre-fix) ---
{
  const agent = {}
  const { dispose } = scenario(agent, OLD_ALLOW)
  const bindings = reg.bindings(agent).map((d) => d.name).sort()
  for (const n of BILI_TOOLS) ok(!bindings.includes(n), 'old allow must hide ' + n)
  ok(!bindings.includes('read'), 'old allow hides read')
  for (const n of ORCH_TOOLS) ok(bindings.includes(n), 'old allow keeps ' + n)
  eq(tools.getAll(agent).map((d) => d.name), ['run_code'], 'PTC direct entry stays run_code')
  dispose()
}

// --- Scenario B: new coordinator allow-list (post-fix) ---
{
  const agent = {}
  const { dispose } = scenario(agent, NEW_ALLOW)
  const bindings = reg.bindings(agent).map((d) => d.name).sort()
  for (const n of BILI_TOOLS) ok(bindings.includes(n), 'new allow exposes ' + n + ' to PTC SDK')
  for (const n of OPS_TOOLS) ok(bindings.includes(n), 'new allow exposes ' + n)
  for (const n of ORCH_TOOLS) ok(bindings.includes(n), 'new allow keeps ' + n)
  for (const n of UNRELATED) ok(!bindings.includes(n), 'new allow still hides ' + n)
  eq(tools.getAll(agent).map((d) => d.name), ['run_code'], 'PTC direct entry stays run_code')
  const step = { agent, declarations: tools.getAll(agent) }
  const sdk = reg.renderSdk(step)
  ok(sdk.includes('compress'), 'renderSdk mentions compress binding')
  ok(sdk.includes('acp_status'), 'renderSdk mentions acp_status binding')
  ok(sdk.includes('run_code'), 'renderSdk keeps run_code program entry')
  dispose()
}

// --- Scenario C: restrict allow known-tool check (bili not registered yet → must not throw) ---
{
  const ctx2 = new Context()
  ctx2.provide('systemPrompt', { tools() {}, section() { return () => {} }, getSectionOrder() { return 0 } })
  const tools2 = new ToolsService(ctx2)
  for (const n of OPS_TOOLS) ctx2.tools.register(makeTool(n))
  const agent = {}
  const scope = createScope(ctx2, agent)
  let threw
  try { scope.ctx.tools.restrict({ allow: OPS_TOOLS.slice() }) } catch (e) { threw = e }
  ok(!threw, 'early allow list without uncompressed bili names must not throw: ' + (threw && threw.message))
  const rejected = (() => { try { scope.ctx.tools.restrict({ allow: ['compress'] }); return false } catch { return true } })()
  ok(rejected, 'allow naming an unknown inherited tool still rejected (guards restrict contract)')
}

console.log('PTC SDK bili integration OK — assertions:', passed, '(node_modules:', nm + ')')
