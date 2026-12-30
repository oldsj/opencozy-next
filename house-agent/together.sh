#!/bin/sh
# The paths are explicit. Never load an installed house or its settings.
set -eu
check=no
if [ "${1-}" = "--check" ]; then check=yes; shift; fi
if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
    echo "Usage: together.sh [--check] HOUSE_SOURCE BUILT_PAGES [CAMERA_GUARD]" >&2
    exit 2
fi
agent=$(cd "$(dirname "$0")" && pwd -P)
house=$(cd "$1" && pwd -P)
pages=$(cd "$2" && pwd -P)
camera=
if [ "$#" -eq 3 ]; then
    camera=$(cd "$3" && pwd -P)
    if [ ! -f "$camera/watch.mjs" ] || [ ! -x "$camera/.bin/go2rtc" ]; then
        echo "Install the drawn cameras in the guard folder first." >&2
        exit 1
    fi
fi
test -f "$house/crates/house/Cargo.toml" && test -f "$pages/index.html" || {
    echo "Give the house source folder and a built folder of pages." >&2
    exit 1
}
(cd "$house" && nice -n 15 cargo build --locked --quiet -j 4 -p house --target-dir "$agent/target/house-build")
(cd "$agent" && nice -n 15 cargo build --locked --quiet -j 4 --target-dir "$agent/target")

# Own the children directly so a signal always reaches the right processes.
exec node --input-type=module - "$agent" "$pages" "$camera" "$check" <<'JS'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const [agent, pages, camera, check] = process.argv.slice(2)
const host = '127.0.0.1'
const origin = 'http://' + host + ':7220'
const house = join(agent, 'target/house-build/debug/house')
const dir = mkdtempSync(join(tmpdir(), 'pretend-house-'))
const children = []
const stop = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop.abort())

function start(program, ...args) {
  const child = spawn('nice', ['-n', '15', program, ...args], { cwd: dir, stdio: 'ignore' })
  const done = new Promise(resolve => {
    child.once('error', () => stop.abort())
    child.once('close', () => { resolve(); stop.abort() })
  })
  children.push({ child, done })
}

function settings() {
  const key = 'house_' + randomBytes(32).toString('hex')
  const hash = createHash('sha256').update(key).digest('hex')
  const save = (name, value) => writeFileSync(join(dir, name), value, { mode: 0o600, flag: 'wx' })
  save('house.key', key + '\n')
  const config = JSON.parse(readFileSync(join(agent, 'example.json')))
  config.listen = host + ':7220'
  config.house = host + ':7225'
  config.go2rtc = host + ':7240'
  config.key_file = 'house.key'
  config.pages = pages
  if (!camera) config.cameras = []
  save('agent.json', JSON.stringify(config))

  // Only pretend drivers. No bridge, network devices or outside services.
  const lines = [
    'listen = "127.0.0.1:7225"', 'time_zone = "America/New_York"',
    '[[callers]]', 'name = "agent"', 'devices = "all"',
    'may = ["read", "control", "lock", "see_garage", "see_alarm"]', 'key_hash = "' + hash + '"',
  ]
  for (const [name, kind, room, label] of [
    ['gull-fan', 'fan', 'Deck'], ['jellyfish-lamp', 'light', 'Deck'],
    ['porthole-fan', 'fan', 'Den'], ['lantern-fish', 'light', 'Den'],
    ['mermaid-fan', 'fan', 'Kitchen'], ['whale-kettle', 'plug', 'Kitchen'],
    ['kelp-sink', 'leak', 'Kitchen'], ['driftwood-door', 'door', 'Hall'],
    ['barnacle-bolt', 'lock', 'Hall'],
    ['pelican-garage', 'garage', 'Outside', 'Garage door'],
    ['foghorn-alarm', 'alarm', 'Hall', 'Alarm'],
  ]) {
    lines.push('[[devices]]', 'name = "' + name + '"', 'kind = "' + kind + '"', 'room = "' + room + '"')
    if (label) lines.push('label = "' + label + '"')
    if (['garage', 'alarm'].includes(kind)) lines.push('pretend = true')
    if (['door', 'leak', 'lock', 'garage', 'alarm'].includes(kind)) lines.push('silent_after_minutes = 5')
    if (kind === 'lock') lines.push('pretend = true', 'door = "driftwood-door"')
  }
  save('house.toml', lines.join('\n') + '\n')
}

const get = (path, options = {}, ms = 3000) => fetch(origin + path, {
  ...options, redirect: 'error', signal: AbortSignal.any([stop.signal, AbortSignal.timeout(ms)]),
})

async function snapshot() {
  const response = await get('/house/changes')
  if (!response.ok) throw Error()
  let event = ''
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    event += chunk
    if (event.includes('\n\n')) {
      const all = JSON.parse(event.split('\n')[1].slice(6))
      if (!event.startsWith('event: all\n') || all.house !== 'connected') throw Error()
      return all.devices
    }
  }
  throw Error()
}

async function ready() {
  const devices = await snapshot()
  if (devices.length !== 11 || devices.some(d => d.state === 'unknown')) throw Error()
  const wall = await get('/display')
  if (!wall.ok || !(await wall.text())) throw Error()
  if (camera) {
    const still = await get('/house/cameras/pond/still.jpg?t=1')
    if (!still.ok || still.headers.get('content-type') !== 'image/jpeg' || !(await still.bytes()).length) throw Error()
  }
}

async function offlineFiles() {
  if (!existsSync(join(pages, 'sw.js'))) return
  const worker = await (await get('/sw.js')).text()
  const files = JSON.parse(worker.match(/const files = (\[.*?\]);/)[1])
  let fonts = 0
  for (const path of files) {
    if (!/^\/(?:assets\/[\w.-]+|favicon\.svg)?$/.test(path)) throw Error()
    const file = await get(path)
    if (!file.ok || !(await file.bytes()).length) throw Error()
    if (path.endsWith('.ttf')) {
      if (file.headers.get('content-type') !== 'font/ttf') throw Error()
      fonts++
    }
  }
  console.log(files.length + ' offline files received, including ' + fonts + ' fonts.')
}

async function orders() {
  const patch = (name, state) => get('/house/devices/' + name, {
    method: 'PATCH', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ state }),
  }, 39000)
  step = 'The fan check failed.'
  const fan = await patch('gull-fan', { on: true, speed: 60 })
  console.log('Fan response', fan.status)
  if (fan.status !== 204) throw Error()
  step = 'The lock check failed.'
  let lock = await patch('barnacle-bolt', 'locked')
  // The pretend driver starts with a fixed sequence of missed orders.
  // Exercise that failure as well as a separate successful request.
  if (lock.status === 504 && (await lock.json()).error.code === 'no_answer') {
    console.log('The pretend lock missed a request (504). Sending a second test order.')
    lock = await patch('barnacle-bolt', 'locked')
  }
  console.log('Lock response', lock.status)
  if (lock.status !== 204) throw Error()
  step = 'The unlock refusal check failed.'
  const denied = await patch('barnacle-bolt', 'unlocked')
  if (denied.status !== 403 || (await denied.json()).error.code !== 'door_needs_app') throw Error()
  step = 'The garage door or alarm check failed.'
  const before = await snapshot()
  const guarded = [['pelican-garage', 'garage', 'closed'], ['foghorn-alarm', 'alarm', 'off']]
  for (const [name, kind, state] of guarded) {
    if (!before.some(d => d.name === name && d.kind === kind && d.state === state)) throw Error()
    for (const word of ['open', 'off', 'on']) {
      const reply = await patch(name, word)
      if (reply.status !== 403 || (await reply.json()).error.code !== 'needs_app') throw Error()
    }
  }
  step = 'The devices did not report the requested states.'
  const devices = await snapshot()
  if (devices.find(d => d.name === 'gull-fan').state.speed !== 60 ||
      devices.find(d => d.name === 'barnacle-bolt').state !== 'locked') throw Error()
  for (const [name, , state] of guarded) {
    if (devices.find(d => d.name === name).state !== state) throw Error()
  }
  console.log('All six orders refused with 403. Garage still closed. Alarm still off.')
  console.log('Fan at 60%. Lock confirmed. Unlock refused with 403. Both states read back.')
}

let step = 'Check that the test ports are free.'
try {
  for (const port of [7220, 7225, ...(camera ? [7240, 7241] : [])]) {
    await new Promise((resolve, reject) => {
      const probe = createServer()
      probe.once('error', reject)
      probe.listen(port, host, () => probe.close(resolve))
    })
  }
  step = 'The pretend services could not start.'
  settings()
  start(house, 'run', 'house.toml')
  if (camera) start(process.execPath, join(camera, 'watch.mjs'))
  start(join(agent, 'target/debug/house-agent'), 'agent.json')
  const until = Date.now() + 15000
  for (;;) {
    stop.signal.throwIfAborted()
    try { await ready(); break } catch {
      if (Date.now() >= until) throw Error()
      await delay(150)
    }
  }
  console.log(origin + '/display')
  if (check === 'yes') {
    console.log('Eleven devices on the house stream. Wall ready.' + (camera ? ' Pond still received.' : ''))
    step = 'An offline file was missing.'
    await offlineFiles()
    await orders()
  } else {
    await new Promise(resolve => stop.signal.addEventListener('abort', resolve, { once: true }))
  }
} catch {
  console.error(step)
  process.exitCode = 1
} finally {
  for (const {child} of children.reverse()) child.kill('SIGTERM')
  await Promise.all(children.map(({done}) => done))
  rmSync(dir, { recursive: true, force: true })
}
JS
