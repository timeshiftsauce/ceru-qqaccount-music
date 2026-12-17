/**
 * QQ Music QRC lyric decryption (non-standard 3DES-EDE ECB + Zlib) and word-by-word CrLyric parser
 * with translation (`trans`) and word/line romanization (`roma`) alignment.
 *
 * Non-standard QRC DES tables adapted from `apoint123/qrc-decoder` (MIT License).
 */
import type { CrLyric, LyricLine, LyricWord, ResourceRef } from '@shiqianjiang/ceru-plugin-sdk'
import { unzlibSync } from 'fflate'
import { base64ToUtf8, decodeHtmlEntities, hexToBytes } from './hash.js'

const KEY_1 = new TextEncoder().encode('!@#)(*$%')
const KEY_2 = new TextEncoder().encode('123ZXC!@')
const KEY_3 = new TextEncoder().encode('!@#)(NHL')

// QQ Music QRC custom S-Boxes (note SBOX2[23]=15 and SBOX4[53]=10 differ from FIPS-46 DES)
const S_BOXES: readonly (readonly number[])[] = [
  [
    14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7, 0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11,
    9, 5, 3, 8, 4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0, 15, 12, 8, 2, 4, 9, 1, 7, 5,
    11, 3, 14, 10, 0, 6, 13,
  ],
  [
    15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10, 3, 13, 4, 7, 15, 2, 8, 15, 12, 0, 1, 10,
    6, 9, 11, 5, 0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15, 13, 8, 10, 1, 3, 15, 4, 2,
    11, 6, 7, 12, 0, 5, 14, 9,
  ],
  [
    10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8, 13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12,
    11, 15, 1, 13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7, 1, 10, 13, 0, 6, 9, 8, 7, 4,
    15, 14, 3, 11, 5, 2, 12,
  ],
  [
    7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15, 13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1,
    10, 14, 9, 10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4, 3, 15, 0, 6, 10, 10, 13, 8, 9,
    4, 5, 11, 12, 7, 2, 14,
  ],
  [
    2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9, 14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10,
    3, 9, 8, 6, 4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14, 11, 8, 12, 7, 1, 14, 2, 13, 6,
    15, 0, 9, 10, 4, 5, 3,
  ],
  [
    12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11, 10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14,
    0, 11, 3, 8, 9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6, 4, 3, 2, 12, 9, 5, 15, 10,
    11, 14, 1, 7, 6, 0, 8, 13,
  ],
  [
    4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1, 13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12,
    2, 15, 8, 6, 1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2, 6, 11, 13, 8, 1, 4, 10, 7, 9,
    5, 0, 15, 14, 2, 3, 12,
  ],
  [
    13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7, 1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11,
    0, 14, 9, 2, 7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8, 2, 1, 14, 7, 4, 10, 8, 13,
    15, 12, 9, 0, 3, 5, 6, 11,
  ],
]

const P_BOX = [
  16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10, 2, 8, 24, 14, 32, 27, 3, 9, 19, 13,
  30, 6, 22, 11, 4, 25,
]

const E_BOX_TABLE = [
  32, 1, 2, 3, 4, 5, 4, 5, 6, 7, 8, 9, 8, 9, 10, 11, 12, 13, 12, 13, 14, 15, 16, 17, 16, 17, 18, 19,
  20, 21, 20, 21, 22, 23, 24, 25, 24, 25, 26, 27, 28, 29, 28, 29, 30, 31, 32, 1,
]

const KEY_RND_SHIFT = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1]

const KEY_PERM_C = [
  56, 48, 40, 32, 24, 16, 8, 0, 57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51,
  43, 35,
]

const KEY_PERM_D = [
  62, 54, 46, 38, 30, 22, 14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 60, 52, 44, 36, 28, 20, 12, 4, 27,
  19, 11, 3,
]

const KEY_COMPRESSION = [
  13, 16, 10, 23, 0, 4, 2, 27, 14, 5, 20, 9, 22, 18, 11, 3, 25, 7, 15, 6, 26, 19, 12, 1, 40, 51, 30,
  36, 46, 54, 29, 39, 50, 44, 32, 47, 43, 48, 38, 55, 33, 52, 45, 41, 49, 35, 28, 31,
]

const IP_RULE = [
  34, 42, 50, 58, 2, 10, 18, 26, 36, 44, 52, 60, 4, 12, 20, 28, 38, 46, 54, 62, 6, 14, 22, 30, 40,
  48, 56, 64, 8, 16, 24, 32, 33, 41, 49, 57, 1, 9, 17, 25, 35, 43, 51, 59, 3, 11, 19, 27, 37, 45,
  53, 61, 5, 13, 21, 29, 39, 47, 55, 63, 7, 15, 23, 31,
]

const INV_IP_RULE = [
  37, 5, 45, 13, 53, 21, 61, 29, 38, 6, 46, 14, 54, 22, 62, 30, 39, 7, 47, 15, 55, 23, 63, 31, 40,
  8, 48, 16, 56, 24, 64, 32, 33, 1, 41, 9, 49, 17, 57, 25, 34, 2, 42, 10, 50, 18, 58, 26, 35, 3, 43,
  11, 51, 19, 59, 27, 36, 4, 44, 12, 52, 20, 60, 28,
]

const IP_LEFT_TABLE = new Int32Array(2048)
const IP_RIGHT_TABLE = new Int32Array(2048)
const INV_IP_LEFT_TABLE = new Int32Array(2048)
const INV_IP_RIGHT_TABLE = new Int32Array(2048)
const SP_TABLE = new Int32Array(512)
const EBOX_HIGH_TABLE = new Int32Array(1024)
const EBOX_LOW_TABLE = new Int32Array(1024)

let tablesInitialized = false

function ensureQrcTables(): void {
  if (tablesInitialized) return
  tablesInitialized = true

  const applyPerm = (input: bigint, rule: readonly number[]): bigint => {
    let out = 0n
    for (let i = 0; i < 64; i++) {
      if ((input >> BigInt(64 - rule[i])) & 1n) {
        out |= 1n << BigInt(63 - i)
      }
    }
    return out
  }

  for (let pos = 0; pos < 8; pos++) {
    for (let val = 0; val < 256; val++) {
      const input = BigInt(val) << BigInt(56 - pos * 8)
      const ip = applyPerm(input, IP_RULE)
      const invIp = applyPerm(input, INV_IP_RULE)
      const idx = (pos << 8) | val
      IP_LEFT_TABLE[idx] = Number((ip >> 32n) & 0xffffffffn)
      IP_RIGHT_TABLE[idx] = Number(ip & 0xffffffffn)
      INV_IP_LEFT_TABLE[idx] = Number((invIp >> 32n) & 0xffffffffn)
      INV_IP_RIGHT_TABLE[idx] = Number(invIp & 0xffffffffn)
    }
  }

  for (let sBoxIdx = 0; sBoxIdx < 8; sBoxIdx++) {
    for (let sIn = 0; sIn < 64; sIn++) {
      const rowCol = (sIn & 0x20) | ((sIn & 0x1f) >> 1) | ((sIn & 0x01) << 4)
      const pre = S_BOXES[sBoxIdx][rowCol] << (28 - sBoxIdx * 4)
      let pOut = 0
      for (let i = 0; i < 32; i++) {
        if ((pre & (1 << (32 - P_BOX[i]))) !== 0) {
          pOut |= 1 << (31 - i)
        }
      }
      SP_TABLE[(sBoxIdx << 6) | sIn] = pOut
    }
  }

  for (let chunkIdx = 0; chunkIdx < 4; chunkIdx++) {
    const shift = (3 - chunkIdx) * 8
    for (let val = 0; val < 256; val++) {
      let hi = 0
      let lo = 0
      const input = val << shift
      for (let i = 0; i < 24; i++) {
        if ((input >>> (32 - E_BOX_TABLE[i])) & 1) hi |= 1 << (23 - i)
      }
      for (let i = 24; i < 48; i++) {
        if ((input >>> (32 - E_BOX_TABLE[i])) & 1) lo |= 1 << (47 - i)
      }
      const idx = (chunkIdx << 8) | val
      EBOX_HIGH_TABLE[idx] = hi
      EBOX_LOW_TABLE[idx] = lo
    }
  }
}

function permuteKey(key: Uint8Array, table: readonly number[]): bigint {
  let out = 0n
  let mask = 1n << BigInt(table.length - 1)
  for (let i = 0; i < table.length; i++) {
    const pos = table[i]
    const wordIdx = pos >> 5
    const bitInWord = pos & 31
    const byteIdx = wordIdx * 4 + 3 - (bitInWord >> 3)
    const bit = (key[byteIdx] >> (7 - (bitInWord & 7))) & 1
    if (bit) out |= mask
    mask >>= 1n
  }
  return out
}

function rotl28(val: bigint, amount: number): bigint {
  const m = 0xfffffff0n
  const v = val & m
  return ((v << BigInt(amount)) | (v >> BigInt(28 - amount))) & m
}

function buildKeySchedule(key: Uint8Array, decrypt: boolean): Int32Array {
  const schedule = new Int32Array(32)
  let c = permuteKey(key, KEY_PERM_C) << 4n
  let d = permuteKey(key, KEY_PERM_D) << 4n
  for (let i = 0; i < 16; i++) {
    const shift = KEY_RND_SHIFT[i]
    c = rotl28(c, shift)
    d = rotl28(d, shift)
    const slot = decrypt ? 15 - i : i
    let sub = 0n
    for (let k = 0; k < KEY_COMPRESSION.length; k++) {
      const pos = KEY_COMPRESSION[k]
      // Note `pos - 27` is QQ Music QRC DES's intentional off-by-one quirk
      const bit = pos < 28 ? (c >> BigInt(31 - pos)) & 1n : (d >> BigInt(31 - (pos - 27))) & 1n
      if (bit === 1n) sub |= 1n << BigInt(47 - k)
    }
    schedule[slot * 2] = Number((sub >> 24n) & 0xffffffn)
    schedule[slot * 2 + 1] = Number(sub & 0xffffffn)
  }
  return schedule
}

function fFunc(state: number, kHi: number, kLo: number): number {
  const b0 = (state >>> 24) & 0xff
  const b1 = (state >>> 16) & 0xff
  const b2 = (state >>> 8) & 0xff
  const b3 = state & 0xff
  const xHi =
    (EBOX_HIGH_TABLE[b0] |
      EBOX_HIGH_TABLE[256 | b1] |
      EBOX_HIGH_TABLE[512 | b2] |
      EBOX_HIGH_TABLE[768 | b3]) ^
    kHi
  const xLo =
    (EBOX_LOW_TABLE[b0] |
      EBOX_LOW_TABLE[256 | b1] |
      EBOX_LOW_TABLE[512 | b2] |
      EBOX_LOW_TABLE[768 | b3]) ^
    kLo
  return (
    SP_TABLE[(xHi >>> 18) & 0x3f] |
    SP_TABLE[64 | ((xHi >>> 12) & 0x3f)] |
    SP_TABLE[128 | ((xHi >>> 6) & 0x3f)] |
    SP_TABLE[192 | (xHi & 0x3f)] |
    SP_TABLE[256 | ((xLo >>> 18) & 0x3f)] |
    SP_TABLE[320 | ((xLo >>> 12) & 0x3f)] |
    SP_TABLE[384 | ((xLo >>> 6) & 0x3f)] |
    SP_TABLE[448 | (xLo & 0x3f)]
  )
}

function desBlock(input: Uint8Array, inOffset: number, output: Uint8Array, outOffset: number, ks: Int32Array): void {
  let left = 0
  let right = 0
  for (let i = 0; i < 8; i++) {
    const idx = (i << 8) | input[inOffset + i]
    left |= IP_LEFT_TABLE[idx]
    right |= IP_RIGHT_TABLE[idx]
  }
  for (let i = 0; i < 15; i++) {
    const tmp = right
    right = (left ^ fFunc(right, ks[i * 2], ks[i * 2 + 1])) >>> 0
    left = tmp
  }
  left = (left ^ fFunc(right, ks[30], ks[31])) >>> 0

  let outL = 0
  let outR = 0
  for (let i = 0; i < 4; i++) {
    const idxL = (i << 8) | ((left >>> (24 - i * 8)) & 0xff)
    outL |= INV_IP_LEFT_TABLE[idxL]
    outR |= INV_IP_RIGHT_TABLE[idxL]
    const idxR = ((i + 4) << 8) | ((right >>> (24 - i * 8)) & 0xff)
    outL |= INV_IP_LEFT_TABLE[idxR]
    outR |= INV_IP_RIGHT_TABLE[idxR]
  }
  output[outOffset] = (outL >>> 24) & 0xff
  output[outOffset + 1] = (outL >>> 16) & 0xff
  output[outOffset + 2] = (outL >>> 8) & 0xff
  output[outOffset + 3] = outL & 0xff
  output[outOffset + 4] = (outR >>> 24) & 0xff
  output[outOffset + 5] = (outR >>> 16) & 0xff
  output[outOffset + 6] = (outR >>> 8) & 0xff
  output[outOffset + 7] = outR & 0xff
}

let cachedDecSchedules: [Int32Array, Int32Array, Int32Array] | undefined

function getDecryptSchedules(): [Int32Array, Int32Array, Int32Array] {
  if (!cachedDecSchedules) {
    ensureQrcTables()
    cachedDecSchedules = [
      buildKeySchedule(KEY_3, true),
      buildKeySchedule(KEY_2, false),
      buildKeySchedule(KEY_1, true),
    ]
  }
  return cachedDecSchedules
}

const MAX_QRC_UNCOMPRESSED_BYTES = 4 * 1024 * 1024

/**
 * Decrypts a hex-encoded QQ Music QRC payload into UTF-8 XML / QRC text.
 */
export function decryptQrcHex(hexInput: string): string {
  const clean = hexInput.trim()
  if (!clean || clean.length % 16 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error('Invalid QRC hex payload')
  }
  const encrypted = hexToBytes(clean)
  const decrypted = new Uint8Array(encrypted.length)
  const [ks0, ks1, ks2] = getDecryptSchedules()
  const t1 = new Uint8Array(8)
  const t2 = new Uint8Array(8)

  for (let offset = 0; offset < encrypted.length; offset += 8) {
    desBlock(encrypted, offset, t1, 0, ks0)
    desBlock(t1, 0, t2, 0, ks1)
    desBlock(t2, 0, decrypted, offset, ks2)
  }

  const inflated = unzlibSync(decrypted)
  if (inflated.byteLength > MAX_QRC_UNCOMPRESSED_BYTES) {
    throw new Error('Decompressed QRC exceeds safety limit')
  }
  const slice =
    inflated.length >= 3 && inflated[0] === 0xef && inflated[1] === 0xbb && inflated[2] === 0xbf
      ? inflated.subarray(3)
      : inflated
  return new TextDecoder('utf-8').decode(slice)
}

/**
 * Decodes a `GetPlayLyricInfo` field which may be hex-encrypted QRC, plain XML/QRC, or Base64 LRC.
 */
export function decodeQqLyricPayload(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('[') || trimmed.startsWith('<')) return trimmed

  if (trimmed.length >= 16 && trimmed.length % 16 === 0 && /^[0-9a-fA-F]+$/.test(trimmed)) {
    try {
      return decryptQrcHex(trimmed)
    } catch {
      // Fall through to base64 attempt if hex-shaped base64 string
    }
  }

  try {
    const decoded = base64ToUtf8(trimmed)
    if (decoded && !/\uFFFD{3,}/.test(decoded)) {
      return decoded.replace(/^\uFEFF/, '')
    }
  } catch {
    // Ignore
  }
  return ''
}

/**
 * Tolerantly extracts `LyricContent="..."` from `<QrcInfos>...<LyricInfo LyricContent="..." />...</QrcInfos>`,
 * handling QQ Music's unescaped inner quotes inside `[ti:...]` attributes.
 */
export function extractQrcLyricContent(xmlOrText: string): string {
  const marker = 'LyricContent='
  const markerIdx = xmlOrText.indexOf(marker)
  if (markerIdx === -1) return decodeHtmlEntities(xmlOrText)

  let start = markerIdx + marker.length
  while (start < xmlOrText.length && /\s/.test(xmlOrText[start])) start++
  const quote = xmlOrText[start]
  if (quote !== '"' && quote !== "'") return decodeHtmlEntities(xmlOrText)
  start += 1

  // Scan backwards from closing `/>` or `>` of `<LyricInfo ... />`
  let endTag = xmlOrText.indexOf('/>', start)
  if (endTag === -1) endTag = xmlOrText.indexOf('>', start)
  if (endTag === -1) endTag = xmlOrText.length

  let closeQuote = xmlOrText.lastIndexOf(quote, endTag)
  if (closeQuote < start) closeQuote = endTag
  return decodeHtmlEntities(xmlOrText.slice(start, closeQuote))
}

interface ParsedQrcWord {
  text: string
  startTimeMs: number
  endTimeMs: number
}

interface ParsedTimedLine {
  startTimeMs: number
  endTimeMs?: number
  text: string
  words?: ParsedQrcWord[]
}

/**
 * Parses word tokens `word(startMs,durMs)` inside a QRC line while preserving literal parentheses
 * such as `花田错 ((342,114)Live)`.
 */
function parseQrcLineWords(body: string, lineStartMs: number, lineEndMs: number): ParsedQrcWord[] {
  const words: ParsedQrcWord[] = []
  let cursor = 0
  let prevStart = lineStartMs

  while (cursor < body.length) {
    const closeIdx = body.indexOf(')', cursor)
    if (closeIdx === -1) break
    const openIdx = body.lastIndexOf('(', closeIdx)
    if (openIdx < cursor) {
      cursor = closeIdx + 1
      continue
    }
    const timingSpec = body.slice(openIdx + 1, closeIdx)
    const commaMatch = /^(\d+),(\d+)$/.exec(timingSpec)
    if (!commaMatch) {
      cursor = closeIdx + 1
      continue
    }
    const wordText = body.slice(cursor, openIdx)
    const rawStart = Number.parseInt(commaMatch[1], 10)
    const rawDur = Number.parseInt(commaMatch[2], 10)
    const start = Math.max(prevStart, rawStart)
    const end = Math.max(start, Math.min(Math.max(lineEndMs, start + rawDur), rawStart + rawDur))
    prevStart = start
    if (wordText.length > 0) {
      words.push({
        text: wordText,
        startTimeMs: start,
        endTimeMs: end,
      })
    }
    cursor = closeIdx + 1
  }

  return words
}

function extractSongwriters(lines: string[]): string[] {
  const writers = new Set<string>()
  for (const raw of lines) {
    const trimmed = raw.trim()
    const m = /^(?:\[\d+,\d+\]|\[\d+:\d+(?:[.:]\d+)?\])?\s*(?:作词|作曲|编曲|词|曲|制作人)\s*[：:]\s*(.+)$/u.exec(
      trimmed.replace(/\(\d+,\d+\)/g, ''),
    )
    if (m && m[1]) {
      const clean = m[1].trim()
      if (clean && clean.length <= 64) writers.add(clean)
    }
  }
  return [...writers]
}

export function parseQrcOrLrcLines(
  rawText: string,
  enableWordTiming = true,
): { lines: ParsedTimedLine[]; offsetMs: number; songwriters: string[] } {
  const normalized = extractQrcLyricContent(rawText)
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
  const rawLines = normalized.split('\n')
  const songwriters = extractSongwriters(rawLines)
  let offsetMs = 0
  const out: ParsedTimedLine[] = []

  for (const rawLine of rawLines) {
    const line = rawLine.trim()
    if (!line) continue

    const offsetMatch = /^\[offset:\s*(-?\d+)\s*\]$/i.exec(line)
    if (offsetMatch) {
      const parsedOffset = Number.parseInt(offsetMatch[1], 10)
      if (Number.isSafeInteger(parsedOffset)) offsetMs = parsedOffset
      continue
    }

    // Metadata tags `[ti:...]`, `[ar:...]`, `[al:...]`, `[by:...]`, `[kana:...]`
    if (/^\[[a-zA-Z_]+:[^\]]*\]$/.test(line)) {
      continue
    }

    // QRC line format: `[startMs,durationMs]word(startMs,durMs)...`
    const qrcHeader = /^\[(\d+),(\d+)\](.*)$/.exec(line)
    if (qrcHeader) {
      const startMs = Number.parseInt(qrcHeader[1], 10)
      const durMs = Number.parseInt(qrcHeader[2], 10)
      const endMs = startMs + Math.max(0, durMs)
      const body = qrcHeader[3]
      const words = parseQrcLineWords(body, startMs, endMs)
      const plainText = words.length
        ? words.map((w) => w.text).join('')
        : body.replace(/\(\d+,\d+\)/g, '')
      if (!plainText.trim()) continue
      out.push({
        startTimeMs: startMs,
        endTimeMs: Math.max(endMs, words.length ? words[words.length - 1].endTimeMs : endMs),
        text: plainText,
        ...(enableWordTiming && words.length ? { words } : {}),
      })
      continue
    }

    // Standard LRC line format: `[mm:ss.xx][mm:ss.xxx]content`
    const lrcTags = [...line.matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)]
    if (lrcTags.length > 0) {
      const content = decodeHtmlEntities(line.replace(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g, '').trim())
      if (!content || content === '//') continue
      for (const tag of lrcTags) {
        const min = Number.parseInt(tag[1], 10)
        const sec = Number.parseInt(tag[2], 10)
        const fracStr = tag[3] || '0'
        const frac = Number.parseInt(fracStr, 10) / Math.pow(10, fracStr.length)
        const startMs = Math.max(0, Math.round((min * 60 + sec + frac) * 1000))
        out.push({
          startTimeMs: startMs,
          text: content,
        })
      }
    }
  }

  out.sort((a, b) => a.startTimeMs - b.startTimeMs)
  return { lines: out, offsetMs, songwriters }
}

/**
 * Matches companion lines (translation or romanization) within a <= 500 ms mutual nearest-neighbor window.
 */
function alignCompanionLines(
  primary: ParsedTimedLine[],
  companion: ParsedTimedLine[],
  maxWindowMs = 500,
): Map<number, ParsedTimedLine> {
  const matched = new Map<number, ParsedTimedLine>()
  if (!primary.length || !companion.length) return matched

  for (let pIdx = 0; pIdx < primary.length; pIdx++) {
    const pTime = primary[pIdx].startTimeMs
    let bestC: ParsedTimedLine | undefined
    let bestDiff = maxWindowMs + 1

    for (const c of companion) {
      const diff = Math.abs(c.startTimeMs - pTime)
      if (diff <= maxWindowMs && diff < bestDiff) {
        bestDiff = diff
        bestC = c
      }
    }
    if (!bestC) continue

    // Verify no other primary line is strictly closer to `bestC`
    let closerPrimaryExists = false
    for (let otherIdx = 0; otherIdx < primary.length; otherIdx++) {
      if (otherIdx === pIdx) continue
      if (Math.abs(primary[otherIdx].startTimeMs - bestC.startTimeMs) < bestDiff) {
        closerPrimaryExists = true
        break
      }
    }
    if (!closerPrimaryExists) {
      matched.set(pIdx, bestC)
    }
  }
  return matched
}

export interface BuildCrLyricOptions {
  track: ResourceRef
  lyricRaw?: string
  transRaw?: string
  romaRaw?: string
  enableWordTiming?: boolean
  enableTranslation?: boolean
  enableRomanization?: boolean
}

export type CrLyricWithSongwriters = CrLyric & { songwriters?: string[] }

/**
 * Decodes QQ Music `lyric` + `trans` + `roma` into a strictly validated `CrLyric` document for CeruMusic AMLL.
 */
export function buildQqCrLyric(options: BuildCrLyricOptions): CrLyricWithSongwriters {
  const lyricDecoded = decodeQqLyricPayload(options.lyricRaw)
  const transDecoded = options.enableTranslation !== false ? decodeQqLyricPayload(options.transRaw) : ''
  const romaDecoded = options.enableRomanization !== false ? decodeQqLyricPayload(options.romaRaw) : ''

  if (!lyricDecoded) {
    return {
      format: 'crlyric',
      version: 1,
      track: options.track,
      offsetMs: 0,
      lines: [],
    }
  }

  const primaryParsed = parseQrcOrLrcLines(lyricDecoded, options.enableWordTiming !== false)
  if (!primaryParsed.lines.length) {
    const plain = extractQrcLyricContent(lyricDecoded).trim()
    return {
      format: 'crlyric',
      version: 1,
      track: options.track,
      offsetMs: 0,
      lines: [],
      ...(plain ? { plainText: plain } : {}),
    }
  }

  const transParsed = transDecoded ? parseQrcOrLrcLines(transDecoded, false).lines : []
  const romaParsed = romaDecoded ? parseQrcOrLrcLines(romaDecoded, true).lines : []

  const transMap = alignCompanionLines(primaryParsed.lines, transParsed, 500)
  const romaMap = alignCompanionLines(primaryParsed.lines, romaParsed, 500)

  let prevLineStart = 0
  const lines: LyricLine[] = primaryParsed.lines.map((item, idx, arr) => {
    const startTimeMs = Math.max(prevLineStart, item.startTimeMs)
    prevLineStart = startTimeMs
    const nextLineStart = arr[idx + 1]?.startTimeMs
    const fallbackEnd =
      nextLineStart !== undefined && nextLineStart > startTimeMs ? nextLineStart : startTimeMs + 4000
    let endTimeMs =
      item.endTimeMs !== undefined && item.endTimeMs >= startTimeMs ? item.endTimeMs : fallbackEnd

    const companionTrans = transMap.get(idx)
    const companionRoma = romaMap.get(idx)

    let words: LyricWord[] | undefined
    let hasWordRoma = false
    if (item.words && item.words.length > 0) {
      let wordPrev = startTimeMs
      const romaWords = companionRoma?.words || []
      words = item.words.map((w, wIdx) => {
        const wStart = Math.max(wordPrev, w.startTimeMs)
        wordPrev = wStart
        const wEnd = Math.max(wStart, w.endTimeMs)
        if (wEnd > endTimeMs) endTimeMs = wEnd

        // Match word-level romanization when QRC roma has matching word count or overlapping timing
        let wordRoma: string | undefined
        if (romaWords.length === item.words!.length) {
          const rw = romaWords[wIdx]?.text?.trim()
          if (rw) wordRoma = rw
        } else if (romaWords.length > 0) {
          const mid = (wStart + wEnd) / 2
          const matchedRw = romaWords.find(
            (rw) => mid >= rw.startTimeMs - 120 && mid <= rw.endTimeMs + 120,
          )
          if (matchedRw?.text?.trim()) wordRoma = matchedRw.text.trim()
        }
        if (wordRoma) hasWordRoma = true

        return {
          startTimeMs: wStart,
          endTimeMs: wEnd,
          text: w.text,
          ...(wordRoma ? { romanization: wordRoma } : {}),
        }
      })
    }

    const cleanTrans = companionTrans?.text?.replace(/^\/\/$/, '').trim()
    const cleanRoma = companionRoma?.text?.trim()

    return {
      startTimeMs,
      endTimeMs,
      text: item.text,
      ...(words ? { words } : {}),
      ...(cleanTrans ? { translation: cleanTrans } : {}),
      ...(!hasWordRoma && cleanRoma ? { romanization: cleanRoma } : {}),
    }
  })

  return {
    format: 'crlyric',
    version: 1,
    track: options.track,
    offsetMs: primaryParsed.offsetMs,
    lines,
    ...(primaryParsed.songwriters.length ? { songwriters: primaryParsed.songwriters } : {}),
  }
}
