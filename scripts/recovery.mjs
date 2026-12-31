// Never attach to an existing deployment, including one selected by environment variables.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { parseArgs } from 'node:util'
import assert from 'node:assert/strict'

const { values } = parseArgs({
  options: { disposable: { type: 'boolean' }, events: { type: 'string', default: '90' } },
})
const count = Number(values.events)
if (!values.disposable || !Number.isInteger(count) || count < 12 || count > 900)
  throw Error('Requires --disposable --events 12..900. Creates its own temporary project.')
const id = 'vscheck' + randomBytes(8).toString('hex')
const env = { ...process.env }
for (const k in env)
  if (/^(COMPOSE_|PG_PASSWORD|JWT_SECRET|ADMIN_PASSWORD|VIEWER_PASSWORD|WEB_PORT|COOKIE_SECURE)/i.test(k))
    delete env[k]
const port = await new Promise((resolve, reject) => {
  const server = createServer()
    .on('error', reject)
    .listen(0, '127.0.0.1', () => {
      const chosen = server.address().port
      server.close(() => resolve(chosen))
    })
})
const cwd = mkdtempSync(join(tmpdir(), id + '-'))
const run = (bin, args, input) =>
  execFileSync(bin, args, {
    env,
    cwd,
    input,
    encoding: 'utf8',
    timeout: 360000,
    stdio: ['pipe', 'pipe', 'inherit'],
    maxBuffer: 4 * 1024 * 1024,
  })
const compose = (args, input) => run('docker', ['compose', '-p', id, '-f', 'compose.yaml', ...args], input)
const fixture = (step, before = {}) => {
  const result = compose(
    [
      'exec',
      '-T',
      'gateway',
      'node',
      '--input-type=commonjs',
      '-',
      id,
      step,
      String(count),
      JSON.stringify(before),
    ],
    readFileSync('scripts/broker-fixture.cjs'),
  )
  return JSON.parse(result.trim().split('\n').at(-1))
}
let created = false
try {
  console.log('Disposable project', id, 'port', port)
  for (const path of [
    'package.json',
    'package-lock.json',
    '.dockerignore',
    'infrastructure/node.Dockerfile',
    'services',
    'frontend',
    'scripts/configure.mjs',
    'scripts/verify-cluster.mjs',
    'tests/traffic.jpg',
  ])
    cpSync(path, join(cwd, path), {
      recursive: true,
      filter: (p) => !/(^|[\\/])(dist|node_modules|__pycache__|\.env[^\\/]*|.*\.pt)$/.test(p),
    })
  const yaml = readFileSync('compose.yaml', 'utf8')
    .replace('visionstream-node:local', id + '-node:local')
    .replace('SERVICE: gateway', 'SERVICE: gateway\n      VS_TEST_ID: ' + id)
  writeFileSync(join(cwd, 'compose.yaml'), yaml)
  run(process.execPath, ['scripts/configure.mjs'])
  const dotenv = join(cwd, '.env')
  writeFileSync(dotenv, readFileSync(dotenv, 'utf8').replace('WEB_PORT=3001', 'WEB_PORT=' + port))
  const config = JSON.parse(compose(['config', '--format', 'json']))
  assert.equal(config.name, id)
  assert.equal(config.services.gateway.image, id + '-node:local')
  assert.equal(String(config.services.gateway.ports[0].published), String(port))
  for (const v of Object.values(config.volumes)) assert.ok(v.name.startsWith(id + '_') && !v.external)
  assert.equal(compose(['ps', '-aq']).trim(), '')
  created = true
  console.log('Building the two images and waiting for health')
  compose(['build', 'gateway', 'inference'])
  compose(['up', '-d', '--no-build', '--wait', '--wait-timeout', '240'])
  const verify = run(process.execPath, ['--env-file=.env', 'scripts/verify-cluster.mjs', '--video'])
  console.log(verify)
  const start = fixture('start')
  compose(['stop', 'detection'])
  const paused = fixture('paused', start)
  console.log('Backlog with detection stopped', paused.lag)
  compose(['start', 'detection'])
  const result = fixture('finish', { ...start, paused })
  result.imageToProjectionsMs = Number(verify.match(/\(ms\) (\d+)/)[1])
  mkdirSync('runs/recovery', { recursive: true })
  const path = 'runs/recovery/' + id + '.json'
  writeFileSync(path, JSON.stringify(result, null, 2), { flag: 'wx' })
  console.log('Verified', path, result)
} finally {
  try {
    if (created) {
      compose(['down', '--volumes', '--rmi', 'local'])
      if (run('docker', ['image', 'ls', '-q', id + '-node:local']).trim())
        run('docker', ['image', 'rm', id + '-node:local'])
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
  }
}
