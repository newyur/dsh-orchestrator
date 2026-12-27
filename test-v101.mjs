// v1.0.1 release consistency tests: 版本、文案、导出、portal 标记与旧契约保留。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = path.dirname(fileURLToPath(import.meta.url))
let passed = 0
function assert(cond, label) { if (!cond) { console.error('FAIL ' + label); throw new Error('assert failed: ' + label) } passed++ }
function eq(a, b, label) { assert(a === b, label + ' expected=' + String(b) + ' got=' + String(a)) }
const pkg = JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8'))
const client = fs.readFileSync(path.join(HERE, 'client.js'), 'utf8')
const index = fs.readFileSync(path.join(HERE, 'index.js'), 'utf8')
const readme = fs.readFileSync(path.join(HERE, 'README.md'), 'utf8')
const locale = JSON.parse(fs.readFileSync(path.join(HERE, 'locale/zh-CN.json'), 'utf8'))

assert(/^\d+\.\d+\.\d+$/.test(pkg.version) && Number(pkg.version.split('.')[0]) >= 1, 'package version semver >= 1.0.0')
assert(pkg.description.includes('v' + pkg.version), 'package description mentions current version')
for (const f of ['index.js', 'client.js', 'entity-base.js', 'cordis.patch.yml', 'locale/zh-CN.json', 'icon.svg', 'README.md']) assert(fs.existsSync(path.join(HERE, f)), 'packaged file exists: ' + f)
assert(pkg.exports['./client'] === './client.js' && pkg.exports['.'] === './index.js', 'exports unchanged')

assert(readme.startsWith('# DSH Orchestrator · v' + pkg.version), 'README title current version')
assert(readme.includes('当前版本 **' + pkg.version + '**'), 'README current version')
assert(readme.includes('## 15. v1.0.0') && readme.includes('## 16. v1.0.1') && readme.includes('## 17. v1.1.0'), 'README keeps v1.0/v1.0.1 and adds v1.1 section')
for (const token of ['createPortal', 'document.body', 'v10PopoverLayout', '向上翻转', '夹紧', '底部抽屉', 'z-index:2147483200', 'HUD 概览条', 'prefers-reduced-motion', '1920x1080', '1366x768', '390x844', 'test-v101-client.mjs']) assert(readme.includes(token), 'README v1.0.1 token: ' + token)

assert(locale.meta.description.includes('v' + pkg.version), 'locale description current version')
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
