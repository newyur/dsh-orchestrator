// v1.0.1 release consistency tests: 版本、文案、导出、portal 标记与旧契约保留。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = path.dirname(fileURLToPath(import.meta.url))
let passed = 0
function assert(cond, label) { if (!cond) { console.error('FAIL ' + label); throw new Error('assert failed: ' + label) } passed++ }
function eq(a, b, label) { assert(a === b, label + ' expected=' + String(b) + ' got=' + String(a)) }
const pkg = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8'))
const client = fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8')
const index = fs.readFileSync(path.join(HERE, '..', 'index.js'), 'utf8')
const readme = fs.readFileSync(path.join(HERE, '..', 'README.md'), 'utf8')
const locale = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'locale/zh-CN.json'), 'utf8'))

assert(/^\d+\.\d+\.\d+$/.test(pkg.version) && Number(pkg.version.split('.')[0]) >= 1, 'package version semver >= 1.0.0')
assert(typeof pkg.description === 'string' && pkg.description.length > 10 && pkg.description.length < 160, 'package description is a concise public summary')
assert(pkg.license === 'MIT' && pkg.repository && String(pkg.repository.url).includes('github.com/newyur/dsh-orchestrator'), 'package metadata: MIT license + repository')
assert(pkg.scripts && typeof pkg.scripts.test === 'string' && pkg.scripts.test.includes('run-tests'), 'package test script uses unified runner')
for (const f of ['index.js', 'client.js', 'entity-base.js', 'cordis.patch.yml', 'locale/zh-CN.json', 'icon.svg', 'README.md', 'LICENSE', 'CHANGELOG.md', 'docs/ARCHITECTURE.md', 'docs/USAGE.md', 'docs/TESTING.md', 'docs/assets/banner.svg']) assert(fs.existsSync(path.join(HERE, '..', f)), 'packaged file exists: ' + f)
assert(pkg.exports['./client'] === './client.js' && pkg.exports['.'] === './index.js', 'exports unchanged')

assert((/^#\s/m.test(readme) || /<h1[^>]*>[\s\S]*DSH Orchestrator[\s\S]*<\/h1>/i.test(readme)) && readme.includes('DSH Orchestrator'), 'README has a title')
for (const token of ['docs/assets/banner.svg', 'docs/USAGE.md', 'docs/ARCHITECTURE.md', 'docs/TESTING.md', 'CHANGELOG.md', 'LICENSE', 'npm test', '0.3.0-rc.4', 'prefers-reduced-motion', 'docs/assets/dashboard.png', 'docs/assets/lead-detail.png', 'docs/assets/project-room.png']) assert(readme.includes(token), 'README public token: ' + token)
for (const [name, text] of [['README.md', readme], ['CHANGELOG.md', fs.readFileSync(path.join(HERE, '..', 'CHANGELOG.md'), 'utf8')], ['docs/ARCHITECTURE.md', fs.readFileSync(path.join(HERE, '..', 'docs', 'ARCHITECTURE.md'), 'utf8')], ['docs/USAGE.md', fs.readFileSync(path.join(HERE, '..', 'docs', 'USAGE.md'), 'utf8')], ['docs/TESTING.md', fs.readFileSync(path.join(HERE, '..', 'docs', 'TESTING.md'), 'utf8')]]) {
  assert(!/delivery-v\d/.test(text), name + ' has no internal delivery paths')
  assert(!/session-[0-9a-f]{8}-/.test(text), name + ' has no real session ids')
  assert(!/[A-Za-z]:\\/.test(text), name + ' has no local drive paths')
  assert(!/\bm0\d{4,5}\b/.test(text), name + ' has no internal message refs')
}
assert(!/(负责人1|负责人2|负责人3|负责人1-3)/.test(readme + fs.readFileSync(path.join(HERE, '..', 'CHANGELOG.md'), 'utf8')), 'public docs avoid machine-specific lead numbering')
assert(!readme.includes('delivery-v') && !readme.includes('E:\\'), 'README free of delivery and local paths')

assert(typeof locale.meta.description === 'string' && locale.meta.description.length > 10, 'locale description present')
for (const k of ['hudLeads', 'hudProjects', 'hudActive', 'hudWaiting', 'hudTag', 'renameLead', 'archiveLead', 'restoreLead']) assert(typeof locale.workbench[k] === 'string' && locale.workbench[k].length > 0, 'locale key ' + k)
eq(locale.workbench.subtitle, '项目 · 负责人 · 成员 · 实时协同', 'locale subtitle matches HUD sub')

for (const token of ['__v10ReactDOM.createPortal(', "require('react-dom')", 'v10PopoverLayout', 'v10PopoverStyle', 'v10CanPortal', "document.body", 'data-orch-hud', 'data-orch-hud-num', 'v11-tag', 'ov11-hud-cell', 'ov10-pop-mask', 'aria-controls', 'aria-expanded', 'scroll', 'resize', 'Escape']) assert(client.includes(token), 'client v1.0.1 token: ' + token)
assert(client.includes('globalThis.__ORCH_CLIENT_TEST__ = { V10LeadCard, v10PopoverLayout, v10PopoverStyle, v10CanPortal,'), 'client exports layout helpers')
assert(client.includes("!!(__v10ReactDOM && typeof __v10ReactDOM.createPortal === 'function' && typeof document !== 'undefined' && document.body"), 'portal capability guard')
assert(/function v10PopoverStyle[\s\S]*?position: 'fixed'[\s\S]*?zIndex: 2147483200/.test(client), 'portal style uses fixed + top-most z-index')
assert(!client.includes("ov8-sec-count' }, leads.length"), 'duplicate lead section count removed')
assert(client.includes("'data-orch': 'lead-pop'"), 'legacy popover hook kept')

// 旧后端契约仍存在（摘要字段、动作、原生重命名）
for (const token of ['archivedLeads', 'hiddenLeads', 'renameLead', 'archiveLead', 'restoreLead', 'sessionTitle.rename', 'lead-archived', 'lead-restored', 'reconcileNative']) assert(index.includes(token), 'index legacy contract token: ' + token)

// 测试脚本齐备
for (const f of ['test-v101.mjs', 'test-v101-client.mjs', 'test-v10.mjs', 'test-v10-client.mjs', 'test-v09-client.mjs', 'test-v09.mjs']) assert(fs.existsSync(path.join(HERE, f)), 'test file exists: ' + f)

console.log('test-v101 passed, assertions: ' + passed)
process.exit(0)
