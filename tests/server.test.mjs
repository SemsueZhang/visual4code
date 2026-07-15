import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { test } from 'node:test'
import { analyzeCode, analyzeProject, createServer } from '../server.mjs'

const require = createRequire(import.meta.url)
const { resolveProjectConfiguration } = require('../extension/projectConfig.cjs')
const { runProjectBuild } = require('../extension/projectBuild.cjs')
const testDirectory = dirname(fileURLToPath(import.meta.url))
const makeProjectRoot = join(testDirectory, 'fixtures', 'make-project')
const hasProjectToolchain = ['make', 'g++', 'gdb'].every(command => (
  spawnSync(command, ['--version'], { encoding: 'utf8' }).status === 0
))

test('semantic analysis produces an array trace without executing code', async () => {
  const trace = await analyzeCode('int main() { int values[3] = {1, 2, 3}; }', { mode: 'semantic' })

  assert.equal(trace.layoutHint, 'array_horizontal')
  assert.equal(trace.trace.length, 1)
  assert.equal(trace.trace[0].stack.values.kind, 'array')
})

test('analysis rejects full-width C/C++ punctuation with a useful location', async () => {
  await assert.rejects(
    analyzeCode('int main（） { return 0; }', { mode: 'semantic' }),
    /第 1 行，第 9 列/
  )
})

test('project configuration expands the workspace folder and requires an executable', () => {
  const project = resolveProjectConfiguration({
    buildCommand: 'make debug',
    workingDirectory: '${workspaceFolder}/native',
    executable: '${workspaceFolder}/build/app.exe',
    arguments: ['--input', '${workspaceFolder}/data.txt'],
  }, 'C:/workspace/demo')

  assert.equal(project.buildCommand, 'make debug')
  assert.match(project.workingDirectory.replace(/\\/g, '/'), /C:\/workspace\/demo\/native$/)
  assert.match(project.executable.replace(/\\/g, '/'), /C:\/workspace\/demo\/build\/app\.exe$/)
  assert.deepEqual(project.args, ['--input', 'C:/workspace/demo/data.txt'])
  assert.equal(resolveProjectConfiguration({}, 'C:/workspace/demo').executable, '')
})

test('project build reports a failed Make command', async () => {
  await assert.rejects(
    runProjectBuild('make definitely-not-a-target', makeProjectRoot),
    /项目构建失败/
  )
})

test('project analysis traces source steps across Make-built files', { skip: !hasProjectToolchain }, async () => {
  try {
    const build = spawnSync('make', [], { cwd: makeProjectRoot, encoding: 'utf8' })
    assert.equal(build.status, 0, build.stderr || build.stdout)

    const trace = await analyzeProject({
      workspaceRoot: makeProjectRoot,
      executablePath: 'build/project-demo.exe',
      args: ['--visual4code-test'],
    })
    const sourcePaths = new Set(trace.trace.map(step => step.sourcePath?.replace(/\\/g, '/')))

    assert.equal(trace.mode, 'project')
    assert.ok([...sourcePaths].some(sourcePath => sourcePath?.endsWith('/main.cpp')))
    assert.ok([...sourcePaths].some(sourcePath => sourcePath?.endsWith('/list.cpp')))
  } finally {
    spawnSync('make', ['clean'], { cwd: makeProjectRoot, encoding: 'utf8' })
  }
})

test('HTTP API serves health checks and delegates code analysis', async () => {
  const server = createServer({
    analyze: async code => ({ code, trace: [], title: 'test trace' }),
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  try {
    const { port } = server.address()
    const health = await fetch(`http://127.0.0.1:${port}/api/health`)
    assert.deepEqual(await health.json(), { ok: true })

    const response = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'int main() {}' }),
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      code: 'int main() {}',
      trace: [],
      title: 'test trace',
    })
  } finally {
    server.close()
    await once(server, 'close')
  }
})
