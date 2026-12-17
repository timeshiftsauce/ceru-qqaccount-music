/**
 * QMCv2 audio stream decryption (`ekey` TC-TEA derivation + QMC2 Map & 5120-byte Segmented RC4)
 * wired to CeruMusic's `StreamTransformFactory` (`seekable: true` for arbitrary HTTP Range seeking).
 */
import type { StreamTransformFactory } from '@shiqianjiang/ceru-plugin-sdk'
import { base64ToBytes } from './hash.js'

const ENC_V2_PREFIX = 'QQMusic EncV2,Key:'
const V2_MIX_KEY_1 = new Uint8Array([
  0x33, 0x38, 0x36, 0x5a, 0x4a, 0x59, 0x21, 0x40, 0x23, 0x2a, 0x24, 0x25, 0x5e, 0x26, 0x29, 0x28,
])
const V2_MIX_KEY_2 = new Uint8Array([
  0x2a, 0x2a, 0x23, 0x21, 0x28, 0x23, 0x24, 0x25, 0x26, 0x5e, 0x61, 0x31, 0x63, 0x5a, 0x2c, 0x54,
])

// `int(abs(tan(106 + i * 0.1)) * 100) & 0xFF` for i = 0..7
export const SIMPLE_KEY_106 = new Uint8Array([0x69, 0x56, 0x46, 0x38, 0x2b, 0x20, 0x15, 0x0b])

const TEA_DELTA = 0x9e3779b9

function teaDecryptEcbBlock(block: Uint8Array, offset: number, keyU32: Uint32Array, out: Uint8Array): void {
  const view = new DataView(block.buffer, block.byteOffset + offset, 8)
  let y = view.getUint32(0, false)
  let z = view.getUint32(4, false)
  let sum = (TEA_DELTA * 16) >>> 0

  const k0 = keyU32[0]
  const k1 = keyU32[1]
  const k2 = keyU32[2]
  const k3 = keyU32[3]

  for (let i = 0; i < 16; i++) {
    z = (z - ((((y << 4) + k2) >>> 0) ^ ((y + sum) >>> 0) ^ (((y >>> 5) + k3) >>> 0))) >>> 0
    y = (y - ((((z << 4) + k0) >>> 0) ^ ((z + sum) >>> 0) ^ (((z >>> 5) + k1) >>> 0))) >>> 0
    sum = (sum - TEA_DELTA) >>> 0
  }

  const outView = new DataView(out.buffer, out.byteOffset, 8)
  outView.setUint32(0, y, false)
  outView.setUint32(4, z, false)
}

/**
 * Tencent TC-TEA 16-round CBC-like decryption with 1-byte padlen + 2-byte salt + 7 trailing zero verification.
 */
export function tcTeaDecrypt(cipher: Uint8Array, key16: Uint8Array): Uint8Array | null {
  if (key16.length !== 16 || cipher.length < 16 || cipher.length % 8 !== 0) {
    return null
  }
  const keyView = new DataView(key16.buffer, key16.byteOffset, 16)
  const keyU32 = new Uint32Array([
    keyView.getUint32(0, false),
    keyView.getUint32(4, false),
    keyView.getUint32(8, false),
    keyView.getUint32(12, false),
  ])

  const plain = new Uint8Array(cipher.length)
  const prevPreXor = new Uint8Array(8)
  const xoredIn = new Uint8Array(8)
  const decBlock = new Uint8Array(8)

  // Block 0: direct ECB decrypt
  teaDecryptEcbBlock(cipher, 0, keyU32, decBlock)
  plain.set(decBlock, 0)
  prevPreXor.set(decBlock)

  // Subsequent 8-byte blocks
  for (let offset = 8; offset < cipher.length; offset += 8) {
    for (let j = 0; j < 8; j++) {
      xoredIn[j] = cipher[offset + j] ^ prevPreXor[j]
    }
    teaDecryptEcbBlock(xoredIn, 0, keyU32, decBlock)
    for (let j = 0; j < 8; j++) {
      plain[offset + j] = decBlock[j] ^ cipher[offset - 8 + j]
    }
    prevPreXor.set(decBlock)
  }

  const padLen = plain[0] & 7
  const start = 1 + padLen + 2
  const end = plain.length - 7
  if (start > end) return null

  for (let i = end; i < plain.length; i++) {
    if (plain[i] !== 0) return null
  }
  return plain.subarray(start, end)
}

export function deriveTeaKeyFromHeader(header8: Uint8Array): Uint8Array {
  const out = new Uint8Array(16)
  for (let i = 0; i < 8; i++) {
    out[i * 2] = SIMPLE_KEY_106[i]
    out[i * 2 + 1] = header8[i]
  }
  return out
}

/**
 * Unwraps a Base64 QQ Music `ekey` (EncV2 or EncV1) into the raw QMC2 cipher key bytes.
 */
export function deriveQmc2KeyFromEkey(ekey: string): Uint8Array {
  const trimmed = ekey.trim()
  if (!trimmed) throw new Error('Empty QMC2 ekey')
  let decoded = base64ToBytes(trimmed)

  const prefixBytes = new TextEncoder().encode(ENC_V2_PREFIX)
  let isEncV2 = decoded.length > prefixBytes.length
  if (isEncV2) {
    for (let i = 0; i < prefixBytes.length; i++) {
      if (decoded[i] !== prefixBytes[i]) {
        isEncV2 = false
        break
      }
    }
  }

  if (isEncV2) {
    const stage1 = tcTeaDecrypt(decoded.subarray(prefixBytes.length), V2_MIX_KEY_1)
    if (!stage1) throw new Error('QMC2 EncV2 stage 1 TEA decryption failed')
    const stage2 = tcTeaDecrypt(stage1, V2_MIX_KEY_2)
    if (!stage2) throw new Error('QMC2 EncV2 stage 2 TEA decryption failed')
    const innerB64 = new TextDecoder('ascii').decode(stage2).trim()
    decoded = base64ToBytes(innerB64)
  }

  if (decoded.length < 8) {
    return decoded
  }

  const header = decoded.subarray(0, 8)
  const rest = decoded.subarray(8)
  const teaKey = deriveTeaKeyFromHeader(header)
  const body = tcTeaDecrypt(rest, teaKey)
  if (!body) {
    // Raw unencrypted key fallback
    return decoded
  }

  const masterKey = new Uint8Array(8 + body.length)
  masterKey.set(header, 0)
  masterKey.set(body, 8)
  return masterKey
}

export interface Qmc2Cipher {
  decryptInPlace(buf: Uint8Array, startOffset: number): void
}

export class Qmc2MapCipher implements Qmc2Cipher {
  private readonly key: Uint8Array
  private readonly n: number

  constructor(key: Uint8Array) {
    if (!key.length) throw new Error('QMC2 Map key cannot be empty')
    this.key = key
    this.n = key.length
  }

  maskAt(offset: number): number {
    const o = offset <= 0x7fff ? offset : offset % 0x7fff
    const idx = (o * o + 71214) % this.n
    const rot = (idx + 4) & 7
    const v = this.key[idx]
    return ((v << rot) & 0xff) | (v >>> rot)
  }

  decryptInPlace(buf: Uint8Array, startOffset: number): void {
    for (let i = 0; i < buf.length; i++) {
      buf[i] ^= this.maskAt(startOffset + i)
    }
  }
}

const RC4_FIRST_SEGMENT_SIZE = 0x80 // 128 bytes
const RC4_SEGMENT_SIZE = 0x1400 // 5120 bytes

export class Qmc2Rc4Cipher implements Qmc2Cipher {
  private readonly key: Uint8Array
  private readonly n: number
  private readonly hash: number
  private readonly baseSBox: Uint8Array

  constructor(key: Uint8Array) {
    if (!key.length) throw new Error('QMC2 RC4 key cannot be empty')
    this.key = key
    this.n = key.length
    this.hash = Qmc2Rc4Cipher.computeKeyHash(key)

    // Precompute KSA S-box once per track since KSA depends only on `key`
    const s = new Uint8Array(this.n)
    for (let i = 0; i < this.n; i++) s[i] = i & 0xff
    let j = 0
    for (let i = 0; i < this.n; i++) {
      j = (j + s[i] + key[i]) % this.n
      const tmp = s[i]
      s[i] = s[j]
      s[j] = tmp
    }
    this.baseSBox = s
  }

  static computeKeyHash(key: Uint8Array): number {
    let h = 1 >>> 0
    for (let i = 0; i < key.length; i++) {
      const b = key[i]
      if (b === 0) continue
      const next = Math.imul(h, b) >>> 0
      if (next === 0 || next <= h) break
      h = next
    }
    return h
  }

  private segmentSkip(segId: number, seed: number): number {
    if (seed === 0) return 0
    return Math.floor((this.hash / ((segId + 1) * seed)) * 100.0)
  }

  decryptInPlace(buf: Uint8Array, startOffset: number): void {
    let pos = 0
    const total = buf.length

    // 1. First 128 bytes special header segment
    while (pos < total && startOffset + pos < RC4_FIRST_SEGMENT_SIZE) {
      const fileOffset = startOffset + pos
      const seed = this.key[fileOffset % this.n]
      const idx = this.segmentSkip(fileOffset, seed) % this.n
      buf[pos] ^= this.key[idx]
      pos++
    }

    // 2. Subsequent 5120-byte independent RC4 segments
    const s = new Uint8Array(this.n)
    while (pos < total) {
      const fileOffset = startOffset + pos
      const segId = Math.floor(fileOffset / RC4_SEGMENT_SIZE)
      const segOffset = fileOffset % RC4_SEGMENT_SIZE
      const take = Math.min(total - pos, RC4_SEGMENT_SIZE - segOffset)

      s.set(this.baseSBox)
      const skipCount =
        (this.segmentSkip(segId, this.key[(segId & 0x1ff) % this.n]) & 0x1ff) + segOffset

      let si = 0
      let sj = 0
      for (let k = 0; k < skipCount; k++) {
        si = (si + 1) % this.n
        sj = (sj + s[si]) % this.n
        const tmp = s[si]
        s[si] = s[sj]
        s[sj] = tmp
      }

      for (let k = 0; k < take; k++) {
        si = (si + 1) % this.n
        sj = (sj + s[si]) % this.n
        const tmp = s[si]
        s[si] = s[sj]
        s[sj] = tmp
        buf[pos + k] ^= s[(s[si] + s[sj]) % this.n]
      }
      pos += take
    }
  }
}

export function createQmc2CipherFromKey(key: Uint8Array): Qmc2Cipher {
  return key.length > 300 ? new Qmc2Rc4Cipher(key) : new Qmc2MapCipher(key)
}

export function createQmc2CipherFromEkey(ekey: string): Qmc2Cipher {
  return createQmc2CipherFromKey(deriveQmc2KeyFromEkey(ekey))
}

/**
 * CeruMusic v3 `StreamTransformFactory` (`seekable: true`) supporting arbitrary HTTP Range byte offsets.
 */
export function createQmc2StreamTransformFactory(): StreamTransformFactory {
  const cipherCache = new Map<string, Qmc2Cipher>()

  return {
    seekable: true,
    create({ offset, info, signal }) {
      signal?.throwIfAborted()
      const ekey = typeof info?.ekey === 'string' ? info.ekey : ''
      if (!ekey) throw new Error('Missing QMC2 ekey in stream transform info')

      let cipher = cipherCache.get(ekey)
      if (!cipher) {
        cipher = createQmc2CipherFromEkey(ekey)
        cipherCache.set(ekey, cipher)
        if (cipherCache.size > 64) {
          const oldest = cipherCache.keys().next().value
          if (oldest) cipherCache.delete(oldest)
        }
      }

      let currentOffset = Math.max(0, Math.floor(offset || 0))
      return {
        transform(chunk: Uint8Array): Uint8Array {
          signal?.throwIfAborted()
          const out = new Uint8Array(chunk.length)
          out.set(chunk)
          cipher.decryptInPlace(out, currentOffset)
          currentOffset += out.length
          return out
        },
      }
    },
  }
}
