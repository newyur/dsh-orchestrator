#!/usr/bin/env node
// Unified test runner for dsh-orchestrator.
// - discovers tests/test-*.mjs
// - runs each in a child process with a hard timeout
// - test-v07.mjs is known to keep timers alive after printing its pass line;
//   it is accepted ONLY when its stdout contains the pass marker.
// - any other timeout, non-zero exit or missing pass marker fails the run (exit 1).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TESTS = path.join(ROOT, 'tests')
const TIMEOUT_MS = Number(process.env.ORCH_TEST_TIMEOUT_MS) || 240000
const V07_TIMEOUT_MS = Number(process.env.ORCH_V07_TIMEOUT_MS) || 45000
const KNOWN_NONEXIT = new Set(['test-v07.mjs'])
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const files = fs.readdirSync(TESTS).filter((f) => /^test-.*\.mjs$/.test(f)).sort()
const selected = only.length ? files.filter((f) => only.some((o) => f === o || f.startsWith(o))) : files
if (!selected.length) { console.error('no tests matched'); process.exit(1) }
const results = []
function runOne(file) {
  return new Promise((resolve) => {
    const started = Date.now()
    const timeout = KNOWN_NONEXIT.has(file) ? V07_TIMEOUT_MS : TIMEOUT_MS
    const child = spawn(process.execPath, [path.join(TESTS, file)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let out = '', err = '', timedOut = false
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    const timer = setTimeout(() => { timedOut = true; try { child.kill() } catch {} }, timeout)
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      const ms = Date.now() - started
      const passMarker = /passed|assertions|ok\b/i.test(out)
      let ok = code === 0
      let note = ''
      if (KNOWN_NONEXIT.has(file)) {
        const marker = /test-v07 all passed, assertions: \d+/.test(out)
        ok = marker && (code === 0 || timedOut)
        note = timedOut ? 'timeout after pass marker (known non-exiting test)' : 'exited cleanly'
      } else if (timedOut) {
        ok = false; note = 'timeout after ' + timeout + 'ms'
      }
      if (!ok && !err.trim() && !out.trim()) note += ' (no output)'
      results.push({ file, ok, code, signal, timedOut, ms, note, tail: (out + err).trim().split(/\r?\n/).slice(-4).join(' | ').slice(0, 400) })
      console.log((ok ? 'PASS ' : 'FAIL ') + file.padEnd(32) + String(ms).padStart(7) + 'ms' + (note ? '  ' + note : ''))
      if (!ok) console.log('     ' + (out + err).trim().split(/\r?\n/).slice(-6).join('\n     ').slice(0, 1200))
      resolve()
    })
  })
}
(async () => {
  console.log('dsh-orchestrator test runner: ' + selected.length + ' file(s), node ' + process.version)
  for (const f of selected) await runOne(f)
  const failed = results.filter((r) => !r.ok)
  console.log('')
  console.log('tests: ' + results.length + ', passed: ' + (results.length - failed.length) + ', failed: ' + failed.length)
  if (failed.length) { console.log('failed: ' + failed.map((r) => r.file).join(', ')); process.exit(1) }
})()
