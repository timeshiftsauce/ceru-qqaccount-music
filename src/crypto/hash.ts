import { createHash } from '@shiqianjiang/ceru-plugin-sdk/compat/crypto'
import { zlibSync } from 'fflate'

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return globalThis.btoa(binary)
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '')
  const binary = globalThis.atob(clean)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i) & 0xff
  }
  return out
}

export function base64ToUtf8(b64: string): string {
  return new TextDecoder('utf-8').decode(base64ToBytes(b64))
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim()
  const out = new Uint8Array(clean.length >>> 1)
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

/**
 * QQ Music DJB-variant 31-bit hash used for `g_tk` (seed = 5381) and `ptqrtoken` (seed = 0).
 */
export function hash33(input: string, seed = 5381): number {
  let h = seed
  for (let i = 0; i < input.length; i++) {
    h = ((h << 5) + h + input.charCodeAt(i)) & 0x7fffffff
  }
  return h
}

const ZZC_PART1_IDX = [23, 14, 6, 36, 16, 7, 19] as const
const ZZC_PART2_IDX = [16, 1, 32, 12, 19, 27, 8, 5] as const
const ZZC_SCRAMBLE = [
  89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121, 179,
] as const

/**
 * Computes uppercase or lowercase MD5 hex digest for UTF-8 strings (used by `stat6.y.qq.com` `timekey`).
 */
export function md5Hex(input: string): string {
  return String(createHash('md5').update(input).digest('hex')).toLowerCase()
}

/**
 * Computes QQ Music `musics.fcg` `sign` (`zzc...`, 44 lowercase characters) for a serialized JSON body.
 */
export function zzcSign(payload: string): string {
  const hex = String(createHash('sha1').update(payload).digest('hex')).toUpperCase()
  let part1 = ''
  for (const idx of ZZC_PART1_IDX) part1 += hex[idx] || ''
  let part2 = ''
  for (const idx of ZZC_PART2_IDX) part2 += hex[idx] || ''

  const scrambled = new Uint8Array(20)
  for (let i = 0; i < 20; i++) {
    const byteVal = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    scrambled[i] = ZZC_SCRAMBLE[i] ^ byteVal
  }
  const b64 = bytesToBase64(scrambled).replace(/[/\\+=]/g, '')
  return `zzc${part1}${b64}${part2}`.toLowerCase()
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

/**
 * Decodes HTML/XML entities (e.g. `R&#38;B`, `&#10;`, `&apos;`, `&#x27;`) commonly returned by QQ Music CGIs.
 */
export function decodeHtmlEntities(input: unknown): string {
  if (typeof input !== 'string' || !input) return ''
  if (!input.includes('&')) return input
  return input.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g, (full, dec, hex, named) => {
    if (dec) {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full
    }
    if (hex) {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full
    }
    if (named && Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, named)) {
      return NAMED_HTML_ENTITIES[named]
    }
    return full
  })
}

/**
 * Fresh randomized `searchid` required by `DoSearchForQQMusicMobile` / `SmartBoxCgi` to avoid cache/empty rejection.
 */
export function createSearchId(): string {
  const a = BigInt(Math.floor(Math.random() * 20) + 1) * 18014398509481984n
  const b = BigInt(Math.floor(Math.random() * 4194304)) * 4294967296n
  const c = BigInt(Date.now() % 86400000)
  return String(a + b + c)
}

export function randomHex(bytesLen: number): string {
  const bytes = new Uint8Array(bytesLen)
  globalThis.crypto.getRandomValues(bytes)
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0')
  }
  return out
}

export function ensureHttpsUrl(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('//')) return 'https:' + trimmed
  if (trimmed.startsWith('http://')) return 'https://' + trimmed.slice(7)
  return trimmed
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
  return out
}

let cachedFallbackPng: string | undefined

/**
 * Generates a valid 64x64 solid-white PNG data URL passing Host `checkQrImage` validation
 * (`data:image/png;base64,...`, PNG signature + IHDR + IDAT + IEND) when upstream QR image is still loading.
 */
export function createFallbackPngDataUrl(): string {
  if (cachedFallbackPng) return cachedFallbackPng
  const width = 64
  const height = 64
  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, width, false)
  ihdrView.setUint32(4, height, false)
  ihdr[8] = 8
  ihdr[9] = 0
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const rawScanlines = new Uint8Array(height * (1 + width))
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width)
    rawScanlines[rowStart] = 0
    rawScanlines.fill(0xf7, rowStart + 1, rowStart + 1 + width)
  }
  const idatData = zlibSync(rawScanlines, { level: 6 })

  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const cIhdr = pngChunk('IHDR', ihdr)
  const cIdat = pngChunk('IDAT', idatData)
  const cIend = pngChunk('IEND', new Uint8Array(0))

  const total = new Uint8Array(signature.length + cIhdr.length + cIdat.length + cIend.length)
  let offset = 0
  for (const part of [signature, cIhdr, cIdat, cIend]) {
    total.set(part, offset)
    offset += part.length
  }
  cachedFallbackPng = 'data:image/png;base64,' + bytesToBase64(total)
  return cachedFallbackPng
}
