// Run from the project root after installing @resvg/resvg-js@2.6.2 in target/brand-tools.
const { Resvg } = require('../target/brand-tools/node_modules/@resvg/resvg-js')
const fs = require('node:fs')
const source = fs.readFileSync('assets/only-post.svg', 'utf8')
function render(width) {
  const svg = width < 32
    ? source.replace('H45L54 58', 'H48L56 58').replace('opacity=".27"', 'opacity="0"')
    : source
  return new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng()
}
fs.writeFileSync('assets/only-post.png', render(1024))
const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
const header = Buffer.alloc(6 + 16 * sizes.length)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(sizes.length, 4)
let offset = header.length
const frames = sizes.map((size, i) => {
  const png = render(size)
  const entry = 6 + 16 * i
  header[entry] = header[entry + 1] = size === 256 ? 0 : size
  header.writeUInt16LE(1, entry + 4)
  header.writeUInt16LE(32, entry + 6)
  header.writeUInt32LE(png.length, entry + 8)
  header.writeUInt32LE(offset, entry + 12)
  offset += png.length
  return png
})
fs.writeFileSync('assets/only-post.ico', Buffer.concat([header, ...frames]))

const horizontal = fs.readFileSync('assets/only-post-horizontal.svg', 'utf8')
fs.writeFileSync('assets/only-post-horizontal.png', new Resvg(horizontal).render().asPng())
const preview = horizontal
  .replace('1776" height="400" viewBox="0 0 444 100"', '768" height="256" viewBox="-66 -46 576 192"')
  .replace('<defs>', '<rect x="-66" y="-46" width="576" height="192" fill="#F5F6FA"/><defs>')
fs.writeFileSync('assets/preview.png', new Resvg(preview).render().asPng())
