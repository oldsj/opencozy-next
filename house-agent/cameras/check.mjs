import assert from 'node:assert/strict'
import { get } from 'node:http'

const base = 'http://127.0.0.1:7240'
assert.equal((await fetch('http://127.0.0.1:7241/den')).status, 403)
for (const path of ['/', '/api/streams', '/api/config', '/api/frame.jpeg?src=missing',
  '/api/frame.jpeg?src=pond&name=new', '/api/stream.mjpeg?src=pond&src=den']) {
  assert.equal((await fetch(base + path)).status, 404)
}
for (const path of ['/api/frame.jpeg', '/api/stream.mjpeg']) {
  assert.equal((await fetch(base + path + '?src=pond', { method: 'POST' })).status, 404)
  const locked = await fetch(base + path + '?src=den')
  assert.equal(locked.status, 403)
  assert.equal((await locked.json()).error.code, 'pin_needed')
}
for (const headers of [{ Origin: 'http://example.test' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
  for (const url of [base + '/api/frame.jpeg?src=pond', 'http://127.0.0.1:7241/pond']) {
    const status = await new Promise((resolve, reject) => {
      get(url, { headers, agent: false }, res => { res.destroy(); resolve(res.statusCode) }).on('error', reject)
    })
    assert.equal(status, 404)
  }
}
const still = await fetch(base + '/api/frame.jpeg?src=garden-gate-4k', { signal: AbortSignal.timeout(5000) })
assert.equal(still.headers.get('content-type'), 'image/jpeg')
const jpeg = Buffer.from(await still.arrayBuffer())
const header = jpeg.indexOf(Buffer.from([0xff, 0xc0]))
assert.ok(header >= 0)
assert.equal(jpeg.readUInt16BE(header + 5), 2160)
assert.equal(jpeg.readUInt16BE(header + 7), 3840)
