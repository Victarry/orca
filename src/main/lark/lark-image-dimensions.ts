// Lightweight image header dimension parser for Feishu/Lark uploadImage spec checks (PNG, GIF, JPEG, WebP).
export type LarkImageFormat = 'png' | 'gif' | 'jpeg' | 'webp'

export type LarkImageDimensions = {
  format: LarkImageFormat
  width: number
  height: number
}

// Official Feishu/Lark im/v1/images pixel limits:
// GIF <= 2000 x 2000; static formats (PNG/JPEG/WebP/etc.) <= 12000 x 12000.
export const LARK_MAX_GIF_DIMENSION = 2_000
export const LARK_MAX_STATIC_IMAGE_DIMENSION = 12_000

function parsePngDimensions(bytes: Buffer): LarkImageDimensions | null {
  if (
    bytes.byteLength < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a ||
    bytes.toString('ascii', 12, 16) !== 'IHDR'
  ) {
    return null
  }
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  return width > 0 && height > 0 ? { format: 'png', width, height } : null
}

function parseGifDimensions(bytes: Buffer): LarkImageDimensions | null {
  if (bytes.byteLength < 10) {
    return null
  }
  const header = bytes.toString('ascii', 0, 6)
  if (header !== 'GIF87a' && header !== 'GIF89a') {
    return null
  }
  const width = bytes.readUInt16LE(6)
  const height = bytes.readUInt16LE(8)
  return width > 0 && height > 0 ? { format: 'gif', width, height } : null
}

function isJpegSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  )
}

function parseJpegDimensions(bytes: Buffer): LarkImageDimensions | null {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null
  }
  let offset = 2
  while (offset + 3 < bytes.byteLength) {
    while (offset < bytes.byteLength && bytes[offset] !== 0xff) {
      offset += 1
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) {
      offset += 1
    }
    if (offset >= bytes.byteLength) {
      return null
    }
    const marker = bytes[offset]!
    offset += 1
    if (marker === 0xd9 || marker === 0xda) {
      return null
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue
    }
    if (offset + 2 > bytes.byteLength) {
      return null
    }
    const segmentLen = bytes.readUInt16BE(offset)
    if (segmentLen < 2 || offset + segmentLen > bytes.byteLength) {
      return null
    }
    if (isJpegSofMarker(marker) && segmentLen >= 7) {
      const height = bytes.readUInt16BE(offset + 3)
      const width = bytes.readUInt16BE(offset + 5)
      return width > 0 && height > 0 ? { format: 'jpeg', width, height } : null
    }
    offset += segmentLen
  }
  return null
}

function parseWebpDimensions(bytes: Buffer): LarkImageDimensions | null {
  if (
    bytes.byteLength < 30 ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    return null
  }
  const chunkType = bytes.toString('ascii', 12, 16)
  if (chunkType === 'VP8X') {
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16))
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16))
    return width > 0 && height > 0 ? { format: 'webp', width, height } : null
  }
  if (chunkType === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    const width = bytes.readUInt16LE(26) & 0x3fff
    const height = bytes.readUInt16LE(28) & 0x3fff
    return width > 0 && height > 0 ? { format: 'webp', width, height } : null
  }
  if (chunkType === 'VP8L' && bytes[20] === 0x2f) {
    const bits = bytes.readUInt32LE(21)
    const width = (bits & 0x3fff) + 1
    const height = ((bits >> 14) & 0x3fff) + 1
    return width > 0 && height > 0 ? { format: 'webp', width, height } : null
  }
  return null
}

export function parseLarkImageDimensions(bytes: Buffer): LarkImageDimensions | null {
  return (
    parsePngDimensions(bytes) ??
    parseGifDimensions(bytes) ??
    parseJpegDimensions(bytes) ??
    parseWebpDimensions(bytes)
  )
}

export function isWithinFeishuImageDimensionLimits(dims: LarkImageDimensions): boolean {
  const maxDim = dims.format === 'gif' ? LARK_MAX_GIF_DIMENSION : LARK_MAX_STATIC_IMAGE_DIMENSION
  return dims.width <= maxDim && dims.height <= maxDim
}
