import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { pipeline } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { cameras, scene } from './scenes.mjs'

const host = '127.0.0.1'
const multipart = 'multipart/x-mixed-replace; boundary=frame'
const paths = ['/api/frame.jpeg', '/api/stream.mjpeg']
const routes = new Map()
const streams = {}
for (const name of cameras) {
  streams[name] = 'http://127.0.0.1:7241/' + name
  for (const path of paths) routes.set(path + '?src=' + name, name)
}

function locked(res) {
  res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end('{"error":{"code":"pin_needed","message":"Enter the PIN to see this camera."}}')
}

function reject(res, status = 404) {
  res.writeHead(status, { 'Cache-Control': 'no-store' }).end()
}

// Only the agent and go2rtc ask here. A page in a browser, whatever name it
// uses for this computer, sends another host or says that it is a page.
function outsider(req, port) {
  return req.headers.host !== host + ':' + port || 'origin' in req.headers || 'sec-fetch-site' in req.headers
}

// Only draw while go2rtc holds a source open. A slow reader skips frames.
const drawings = createServer((req, res) => {
  const name = cameras.find(n => req.url === '/' + n)
  if (!name || req.method !== 'GET' || outsider(req, 7241)) return reject(res)
  if (name === 'den') return locked(res)
  const draw = scene(name)
  res.writeHead(200, { 'Content-Type': multipart, 'Cache-Control': 'no-store' })
  function frame() {
    if (res.writableNeedDrain) return
    const jpg = draw()
    res.write('--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ' + jpg.length + '\r\n\r\n')
    res.write(jpg)
    res.write('\r\n')
  }
  const timer = setInterval(frame, 200)
  res.on('close', () => clearInterval(timer))
  frame()
})

const dir = mkdtempSync('/tmp/drawn-cameras-')
const socketPath = dir + '/api.sock'
const config = {
  app: { modules: ['api', 'http', 'mjpeg'] },
  api: { listen: '', unix_listen: socketPath, allow_paths: paths },
  log: { level: 'disabled' },
  streams,
}

// No request may supply a URL, a second parameter, a method or any headers
// to go2rtc. Its JPEG handler can otherwise create a source on demand.
const guard = createServer((req, res) => {
  const name = routes.get(req.url)
  if (req.method !== 'GET' || !name || outsider(req, 7240)) return reject(res)
  if (name === 'den') return locked(res)
  const type = req.url.startsWith(paths[0]) ? 'image/jpeg' : multipart
  const upstream = request({ socketPath, path: req.url, agent: false }, reply => {
    if (reply.statusCode !== 200 || reply.headers['content-type'] !== type) {
      reply.destroy()
      return reject(res, 502)
    }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' })
    pipeline(reply, res, () => {})
  })
  upstream.setTimeout(4000, () => upstream.destroy())
  upstream.on('error', () => {
    if (!res.headersSent) reject(res, 502)
    else res.destroy()
  })
  res.on('close', () => upstream.destroy())
  upstream.end()
})

const binary = fileURLToPath(new URL('./.bin/go2rtc', import.meta.url))
const child = spawn(binary, ['-config', JSON.stringify(config)], {
  stdio: 'ignore', env: { GOMAXPROCS: '2' },
})
process.on('exit', () => {
  child.kill()
  rmSync(dir, { recursive: true, force: true })
})
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0))
child.on('exit', () => process.exit(1))
drawings.listen(7241, host, () => guard.listen(7240, host))
