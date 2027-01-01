/**
 * Removes what cameras and programs write into pictures besides the picture: where it was
 * taken, when and with what. Returns null when the file is damaged. The picture itself is
 * copied as it is, so nothing gets worse and no image library is needed.
 */
export function stripImage(data: Buffer, kind: string): Buffer | null {
  try {
    return kind === 'jpg' ? stripJpeg(data) : kind === 'png' ? stripPng(data) : kind === 'webp' ? stripWebp(data) : data
  } catch {
    return null
  }
}

function stripJpeg(data: Buffer): Buffer {
  const parts = [data.subarray(0, 2)]
  let at = 2
  let turned = 1
  for (;;) {
    while (data[at] === 0xff && data[at + 1] === 0xff) at++
    if (data[at] !== 0xff) throw new Error('not a marker')
    const marker = data[at + 1]!
    const length = data.readUInt16BE(at + 2)
    if (length < 2 || at + 2 + length > data.length) throw new Error('too short')
    const part = data.subarray(at, at + 2 + length)
    // APP1 is Exif and XMP, APP13 Photoshop, FE a comment. APP0, APP2 (colours) and APP14 change how it looks.
    const app = marker >= 0xe0 && marker <= 0xef
    if (marker === 0xe1) turned = orientation(part) ?? turned
    else if (marker !== 0xfe && (!app || [0xe0, 0xe2, 0xee].includes(marker))) parts.push(part)
    at += 2 + length
    // The picture starts here. Phones add a second one after its end, sometimes with the place in it.
    if (marker === 0xda) break
  }
  const end = endOfJpeg(data, at)
  parts.push(data.subarray(at, end))
  if (turned > 1) parts.splice(1, 0, exifWith(turned))
  return Buffer.concat(parts)
}

/** Skips the picture data and any further parts of a progressive JPEG. */
function endOfJpeg(data: Buffer, from: number): number {
  for (let at = from; at < data.length - 1; at++) {
    if (data[at] !== 0xff) continue
    const marker = data[at + 1]!
    if (marker === 0xd9) return at + 2
    // 00 is a plain FF in the data, D0 to D7 mark places to start again.
    if (marker === 0 || marker === 0xff || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (marker >= 0xe0 || marker === 0xd8) throw new Error('not expected here')
    at += 1 + data.readUInt16BE(at + 2)
  }
  return data.length
}

/** How a phone was held, from Exif. Without it pictures would lie on their side. */
function orientation(part: Buffer): number | null {
  if (part.toString('latin1', 4, 10) !== 'Exif\0\0') return null
  const tiff = part.subarray(10)
  const little = tiff.toString('latin1', 0, 2) === 'II'
  const u16 = (i: number) => (little ? tiff.readUInt16LE(i) : tiff.readUInt16BE(i))
  const u32 = (i: number) => (little ? tiff.readUInt32LE(i) : tiff.readUInt32BE(i))
  try {
    const start = u32(4)
    for (let i = 0; i < u16(start); i++) {
      const entry = start + 2 + i * 12
      if (u16(entry) === 0x0112) return u16(entry + 8) <= 8 ? u16(entry + 8) : null
    }
  } catch { /* A broken Exif part only costs the orientation. */ }
  return null
}
const exifWith = (turned: number) => Buffer.concat([
  Buffer.from([0xff, 0xe1, 0, 34]), Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0', 'latin1'), Buffer.from([turned, 0, 0, 0, 0, 0, 0]),
])

function stripPng(data: Buffer): Buffer {
  const parts = [data.subarray(0, 8)]
  for (let at = 8; ;) {
    const end = at + 12 + data.readUInt32BE(at)
    if (end > data.length) throw new Error('too short')
    const type = data.toString('latin1', at + 4, at + 8)
    if (!['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME'].includes(type)) parts.push(data.subarray(at, end))
    at = end
    if (type === 'IEND') return Buffer.concat(parts)
  }
}

function stripWebp(data: Buffer): Buffer {
  const parts: Buffer[] = []
  for (let at = 12; at + 8 <= data.length;) {
    const size = data.readUInt32LE(at + 4)
    const end = at + 8 + size + (size % 2)
    if (at + 8 + size > data.length) throw new Error('too short')
    const type = data.toString('latin1', at, at + 4)
    const part = Buffer.from(data.subarray(at, end))
    // The first byte says which parts follow: 8 is Exif and 4 is XMP.
    if (type === 'VP8X') part[8]! &= ~0x0c
    if (type !== 'EXIF' && type !== 'XMP ') parts.push(part)
    at = end
  }
  const body = Buffer.concat(parts)
  const head = Buffer.from('RIFF\0\0\0\0WEBP', 'latin1')
  head.writeUInt32LE(body.length + 4, 4)
  return Buffer.concat([head, body])
}
