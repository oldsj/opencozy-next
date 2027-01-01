import { createCanvas } from '@napi-rs/canvas'

export const cameras = ['garden-gate', 'pond', 'shed', 'front-step', 'den', 'garden-gate-4k']

// Both gate views share the same coordinates and wall clock.
export function scene(name) {
  const scale = name.endsWith('-4k') ? 6 : 1
  const canvas = createCanvas(640 * scale, 360 * scale)
  const c = canvas.getContext('2d')
  c.scale(scale, scale)
  function box(color, x, y, w, h) {
    c.fillStyle = color
    c.fillRect(x, y, w, h)
  }
  function oval(color, x, y, w, h = w) {
    c.fillStyle = color
    c.beginPath()
    c.ellipse(x, y, w, h, 0, 0, 2 * Math.PI)
    c.fill()
  }
  const ink = '#18354a', cream = '#fff0c5', gold = '#ffc254', red = '#cd5841'
  return () => {
    const now = new Date()
    const t = now.getTime() / 1000
    const drift = (t * 42) % 760 - 60
    box('#9fdada', 0, 0, 640, 360)
    oval(cream, 508, 78, 42)
    oval('white', drift, 87, 63, 13)
    oval('white', drift + 5, 76, 30, 19)
    for (let i = 0; i < 10; i++) oval('#498673', i * 74, 210, 63, 65 + 20 * Math.sin(i))
    box('#acc56c', 0, 215, 640, 145)

    if (name === 'pond') {
      oval('#38859a', 320, 286, 360, 95)
      for (let i = 0; i < 6; i++) oval('#8acbc3', 62 + i * 99, 260 + 40 * Math.sin(i + t), 36, 3)
      oval(cream, drift, 262, 37, 18)
      oval(cream, drift + 21, 239, 17)
      box(gold, drift + 35, 240, 17, 6)
      oval(ink, drift + 26, 236, 3)
    } else if (name === 'shed') {
      box(red, 172, 136, 295, 156)
      for (let i = 0; i < 7; i++) box(ink, 122 + i * 20, 131 - i * 12, 395 - i * 40, 13)
      box(cream, 208, 176, 88, 116)
      box(ink, 352, 171, 70, 64)
      box(gold, 358, 177, 58, 52)
      oval(ink, 279, 238, 5)
    } else if (name === 'front-step' || name === 'den') {
      const inside = name === 'den'
      box(inside ? '#efb780' : '#759ea4', 0, 0, 640, 283)
      box(ink, 227, 42, 186, 241)
      box(inside ? '#96cfdf' : red, 236, 52, 168, 231)
      box(cream, 249, 67, 142, 75)
      oval(gold, 380, 201, 9)
      box(ink, 0, 283, 640, 77)
      box(inside ? red : '#b99268', 140, 297, 360, 42)
      if (inside) {
        box('#377878', 0, 190, 270, 115)
        box('#71af9f', 0, 244, 281, 46)
      }
      const x = 330 + 121 * Math.sin(t)
      oval('#102537', x, 329, 23, 5)
      oval(gold, x, 304 - 80 * Math.abs(Math.sin(t * 3)), 19)
    } else {
      box('#dcc396', 198, 215, 244, 145)
      for (let x = 0; x < 640; x += 32) box(cream, x, 160, 24, 128)
      for (const y of [188, 250]) box('#b48158', 0, y, 640, 15)
      for (const x of [186, 432]) box(ink, x, 141, 23, 160)
      oval(gold, 391, 223, 9)
    }
    box(ink, 14, 14, 130, 34)
    c.font = 'bold 23px monospace'
    c.fillStyle = 'white'
    c.fillText(now.toTimeString().slice(0, 8), 23, 39, 112)
    return canvas.toBuffer('image/jpeg', 80)
  }
}
