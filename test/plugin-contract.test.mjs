import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { gunzipSync, deflateSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { PluginCore } from '@shiqianjiang/ceru-plugin-core'
import { NodePluginSandbox } from '@shiqianjiang/ceru-plugin-core/node'
import { createDispatcher } from '@shiqianjiang/ceru-plugin-core/dispatch'
import { CONTRACT } from '@shiqianjiang/ceru-plugin-core/contract'
import { requestNetwork } from '@shiqianjiang/ceru-plugin-core/network'
import { readArtifact } from '@shiqianjiang/ceru-plugin-issuer'
import {
  assertContentPage,
  assertLyricsDocument,
  assertNativeView,
  assertResolveResult,
} from '@shiqianjiang/ceru-plugin-sdk'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ARTIFACT_PATH = join(__dirname, '..', 'dist', 'plugin.js')

// ============================================================================
// Independent Reference TC-TEA & QMCv2 Encryptor for Roundtrip Stream Testing
// ============================================================================

const TEA_DELTA = 0x9e3779b9

function makeSimpleKey106() {
  const out = new Uint8Array(8)
  for (let i = 0; i < 8; i++) {
    const val = Math.tan(106 + i * 0.1)
    out[i] = Math.trunc(Math.abs(val) * 100.0) & 0xff
  }
  return out
}

function teaEncryptBlock(block, key) {
  const viewB = new DataView(block.buffer, block.byteOffset, 8)
  const viewK = new DataView(key.buffer, key.byteOffset, 16)
  let v0 = viewB.getUint32(0, false)
  let v1 = viewB.getUint32(4, false)
  const k0 = viewK.getUint32(0, false)
  const k1 = viewK.getUint32(4, false)
  const k2 = viewK.getUint32(8, false)
  const k3 = viewK.getUint32(12, false)

  let sum = 0
  for (let i = 0; i < 16; i++) {
    sum = (sum + TEA_DELTA) >>> 0
    v0 = (v0 + ((((v1 << 4) + k0) >>> 0) ^ ((v1 + sum) >>> 0) ^ (((v1 >>> 5) + k1) >>> 0))) >>> 0
    v1 = (v1 + ((((v0 << 4) + k2) >>> 0) ^ ((v0 + sum) >>> 0) ^ (((v0 >>> 5) + k3) >>> 0))) >>> 0
  }

  const out = new Uint8Array(8)
  const outV = new DataView(out.buffer)
  outV.setUint32(0, v0, false)
  outV.setUint32(4, v1, false)
  return out
}

/**
 * Exact inverse of Tencent OI-Symmetry2 / TC-TEA (`PadLen|Padding|Salt(2)|Body|Zero(7)`):
 *   D_0 = P_0,  C_0 = E(D_0)
 *   D_i = P_i ^ C_{i-1},  C_i = E(D_i) ^ D_{i-1}
 */
function tcTeaEncrypt(plain, key16) {
  const rem = (1 + 2 + plain.length + 7) % 8
  const padLen = rem === 0 ? 0 : 8 - rem
  const total = 1 + padLen + 2 + plain.length + 7
  const buf = new Uint8Array(total)
  buf[0] = 0x50 | (padLen & 0x07)
  for (let i = 0; i < padLen + 2; i++) buf[1 + i] = (i * 37 + 19) & 0xff
  buf.set(plain, 1 + padLen + 2)
  // Trailing 7 bytes remain 0x00

  const out = new Uint8Array(total)
  let prevCipher = new Uint8Array(8)
  let prevD = new Uint8Array(8)

  for (let offset = 0; offset < total; offset += 8) {
    const p = buf.subarray(offset, offset + 8)
    const d = new Uint8Array(8)
    for (let j = 0; j < 8; j++) d[j] = p[j] ^ prevCipher[j]
    const enc = teaEncryptBlock(d, key16)
    const c = new Uint8Array(8)
    for (let j = 0; j < 8; j++) c[j] = enc[j] ^ prevD[j]
    out.set(c, offset)
    prevCipher = c
    prevD = d
  }
  return out
}

function buildEncV1Ekey(rawKeyBytes) {
  const simpleKey = makeSimpleKey106()
  const prefix8 = rawKeyBytes.subarray(0, 8)
  const teaKey = new Uint8Array(16)
  for (let i = 0; i < 8; i++) {
    teaKey[i * 2] = simpleKey[i]
    teaKey[i * 2 + 1] = prefix8[i]
  }
  const encryptedTail = tcTeaEncrypt(rawKeyBytes.subarray(8), teaKey)
  const combined = new Uint8Array(8 + encryptedTail.length)
  combined.set(prefix8, 0)
  combined.set(encryptedTail, 8)
  return Buffer.from(combined).toString('base64')
}

function encryptQmc2MapReference(plain, keyBytes) {
  const n = keyBytes.length
  const out = new Uint8Array(plain.length)
  for (let i = 0; i < plain.length; i++) {
    const idx = i > 0x7fff ? i % 0x7fff : i
    const j = (idx * idx + 71214) % n
    const rot = (j + 4) & 7
    const v = keyBytes[j]
    const mask = ((v << rot) & 0xff) | (v >>> rot)
    out[i] = plain[i] ^ mask
  }
  return out
}

function encryptQmc2Rc4Reference(plain, key512) {
  const n = key512.length
  let hash = 1 >>> 0
  for (let i = 0; i < n; i++) {
    const b = key512[i]
    if (b === 0) continue
    const next = Math.imul(hash, b) >>> 0
    if (next === 0 || next <= hash) break
    hash = next
  }
  const baseS = new Uint8Array(n)
  for (let i = 0; i < n; i++) baseS[i] = i & 0xff
  let j0 = 0
  for (let i = 0; i < n; i++) {
    j0 = (j0 + baseS[i] + key512[i]) % n
    const tmp = baseS[i]
    baseS[i] = baseS[j0]
    baseS[j0] = tmp
  }
  const segKey = (id, seed) => {
    if (seed === 0) return 0
    return Math.floor((hash / ((id + 1) * seed)) * 100.0)
  }

  const out = new Uint8Array(plain.length)
  const firstEnd = Math.min(128, plain.length)
  for (let i = 0; i < firstEnd; i++) {
    const seed = key512[i % n]
    out[i] = plain[i] ^ key512[segKey(i, seed) % n]
  }

  let pos = 128
  while (pos < plain.length) {
    const segId = Math.floor(pos / 5120)
    const segOffset = pos % 5120
    const segEnd = Math.min((segId + 1) * 5120, plain.length)
    const s = new Uint8Array(baseS)
    let si = 0
    let sj = 0
    const skipLen = (segKey(segId, key512[(segId & 0x1ff) % n]) & 0x1ff) + segOffset
    for (let k = 0; k < skipLen; k++) {
      si = (si + 1) % n
      sj = (sj + s[si]) % n
      const t = s[si]
      s[si] = s[sj]
      s[sj] = t
    }
    while (pos < segEnd) {
      si = (si + 1) % n
      sj = (sj + s[si]) % n
      const t = s[si]
      s[si] = s[sj]
      s[sj] = t
      const mask = s[(s[si] + s[sj]) % n]
      out[pos] = plain[pos] ^ mask
      pos++
    }
  }
  return out
}

// ============================================================================
// Full Host Sandbox Test Harness (PluginCore + NodePluginSandbox + Dispatcher)
// ============================================================================

async function createPluginHarness(code, customConfig = {}, options = {}) {
  const artifact = readArtifact(code)
  const manifest = artifact.header.manifest
  const storageMap = new Map(options.initialStorage || [])
  const vaultMap = new Map(options.initialVault || [])
  let activeAccountConnection = options.initialAccountConnection ?? null
  let queueItems = []
  let queueCurrentIndex = -1
  let queueRevision = 'rev-0'
  let currentPlayingTrack = null
  const favoritesMap = new Map()
  const viewStates = new Map()
  const toasts = []
  const openedPages = []
  const closedPages = []
  const reportedExpired = []
  const logs = []

  const services = Object.create(null)
  for (const method of Object.keys(CONTRACT)) {
    services[method] = async () => null
  }

  services['config.get'] = async () => ({
    syncLikeOnHeart: true,
    syncListeningHistory: true,
    allowTrialFallback: false,
    preferEncryptedLossless: true,
    enableQrcWordTiming: true,
    enableTranslation: true,
    enableRomanization: true,
    ...customConfig,
  })
  services['http.request'] = async (data, hooks) => {
    if (options.httpHandler) {
      const mocked = await options.httpHandler(data, hooks)
      if (mocked) return mocked
    }
    return requestNetwork(data, () => false, hooks.signal)
  }
  services['storage.get'] = async (data) => {
    const key = typeof data.key === 'string' ? data.key : data.key?.key
    return storageMap.has(key) ? structuredClone(storageMap.get(key)) : null
  }
  services['storage.set'] = async (data) => {
    const key = typeof data.key === 'string' ? data.key : data.key?.key
    storageMap.set(key, structuredClone(data.value))
    return null
  }
  services['storage.delete'] = async (data) => {
    const key = typeof data.key === 'string' ? data.key : data.key?.key
    storageMap.delete(key)
    return null
  }
  services['permissions.query'] = async () => ({ status: 'granted' })
  services['permissions.request'] = async () => ({ status: 'granted' })
  services['permissions.getGranted'] = async () =>
    (manifest.uses?.permissions ?? []).map((p) => p.key)
  services['accounts.current'] = async () => activeAccountConnection
  services['accounts.reportExpired'] = async (data) => {
    reportedExpired.push(structuredClone(data))
    if (activeAccountConnection && activeAccountConnection.connectionId === data?.connectionId) {
      activeAccountConnection = { ...activeAccountConnection, expired: true }
    }
    return true
  }
  services['credentials.get'] = async (data) => {
    const id =
      typeof data === 'string' ? data : (data?.connectionId ?? data?.credential?.id)
    return id && vaultMap.has(id) ? structuredClone(vaultMap.get(id)) : null
  }
  services['hooks.register'] = async () => null
  services['hooks.invalidate'] = async () => null
  services['events.register'] = async () => null
  services['entries.invalidate'] = async () => null
  services['ui.views.setState'] = async ({ args }) => {
    viewStates.set(args[0], structuredClone(args[1]))
    return null
  }
  let lastNavigationRequest = null
  services['ui.pages.open'] = async (data) => {
    openedPages.push(data?.args?.[0] ?? data?.pageId ?? data?.surfaceId)
    return null
  }
  services['ui.pages.close'] = async (data) => {
    closedPages.push(data?.args?.[0] ?? data?.pageId ?? data?.surfaceId)
    return null
  }
  services['ui.navigation.open'] = async (data) => {
    lastNavigationRequest = structuredClone(data)
    return null
  }
  services['services.ui.toast'] = async (data) => {
    const payload = data?.args?.[0] ?? data
    toasts.push(structuredClone(payload))
    return null
  }
  services['services.player.getState'] = async () => ({
    playing: !!currentPlayingTrack,
    positionMs: 12000,
    durationMs: 240000,
    volume: 1,
    muted: false,
    repeat: 'all',
    shuffle: false,
    track: currentPlayingTrack,
  })
  services['services.player.play'] = async ({ args }) => {
    const target = args[0]
    if (target) {
      const ref = target.ref ?? target
      const found = queueItems.find((t) => t.ref.id === ref.id && t.ref.providerId === ref.providerId)
      if (found) {
        currentPlayingTrack = found
        queueCurrentIndex = queueItems.indexOf(found)
      }
    }
    return null
  }
  services['services.queue.get'] = async () => ({
    items: structuredClone(queueItems),
    currentIndex: queueCurrentIndex,
    revision: queueRevision,
  })
  services['services.queue.replace'] = async ({ args }) => {
    queueItems = structuredClone(args[0])
    queueCurrentIndex = queueItems.length > 0 ? 0 : -1
    currentPlayingTrack = queueItems[0] ?? null
    queueRevision = 'rev-' + Date.now()
    return {
      items: structuredClone(queueItems),
      currentIndex: queueCurrentIndex,
      revision: queueRevision,
    }
  }
  services['services.queue.append'] = async ({ args }) => {
    queueItems.push(...structuredClone(args[0]))
    if (queueCurrentIndex === -1 && queueItems.length > 0) queueCurrentIndex = 0
    queueRevision = 'rev-' + Date.now()
    return {
      items: structuredClone(queueItems),
      currentIndex: queueCurrentIndex,
      revision: queueRevision,
    }
  }
  services['services.favorites.list'] = async () => ({
    items: [...favoritesMap.values()],
  })
  services['services.favorites.add'] = async ({ args }) => {
    for (const item of args[0]) {
      const ref = item.ref ?? item
      favoritesMap.set(`${ref.providerId}:${ref.id}`, item.ref ? item : {
        ref: { kind: 'track', providerId: ref.providerId, id: ref.id, scope: 'provider' },
        title: ref.id,
      })
    }
    return null
  }
  services['services.favorites.remove'] = async ({ args }) => {
    for (const item of args[0]) {
      const ref = item.ref ?? item
      favoritesMap.delete(`${ref.providerId}:${ref.id}`)
    }
    return null
  }
  services['library.playlists.list'] = async () => ({ items: [] })
  if (options.serviceOverrides) {
    Object.assign(services, options.serviceOverrides)
  }

  const rawDispatch = createDispatcher(services, {
    pluginId: manifest.id,
    manifest,
    authorize: async (permissionKey, permission) => {
      const declared = manifest.uses?.permissions?.find(
        (p) => (permissionKey ? p.key === permissionKey : true) && p.name === permission,
      )
      if (!declared) {
        throw new Error(`Undeclared permission ${permission} (key=${permissionKey ?? 'implicit'})`)
      }
    },
    log: {
      debug: (msg, meta) => logs.push({ level: 'debug', msg, meta }),
      info: (msg, meta) => logs.push({ level: 'info', msg, meta }),
      warn: (msg, meta) => logs.push({ level: 'warn', msg, meta }),
      error: (msg, meta) => logs.push({ level: 'error', msg, meta }),
    },
  })
  const dispatch = options.simulateElectronJsonIpc
    ? (method, payload, signal) =>
        rawDispatch(
          method,
          payload === undefined ? payload : JSON.parse(JSON.stringify(payload)),
          signal,
        )
    : rawDispatch

  let sandbox
  const core = await PluginCore.load(code, {
    host: {
      async activate(art, context) {
        sandbox = new NodePluginSandbox(dispatch, (type, data) => {
          if (type === 'log') {
            logs.push(data)
            return
          }
          if (type === 'notify') {
            toasts.push(structuredClone(data))
            return
          }
          if (type === 'open-view') {
            openedPages.push(data?.surfaceId)
            return
          }
          if (type === 'close-view') {
            closedPages.push(data?.surfaceId)
            return
          }
          if (type !== 'register') return
          if (data.kind === 'provider') {
            const impl = {}
            for (const path of data.methods ?? []) {
              if (!/^(tracks|playlists|charts|sharing)\.[a-zA-Z]+$/.test(path)) continue
              const [group, name] = path.split('.')
              impl[group] ??= {}
              impl[group][name] = async (...args) => {
                const operation = args.pop()
                return sandbox.invoke(
                  'provider',
                  data.id,
                  path,
                  args,
                  operation.signal,
                  operation.id,
                  activeAccountConnection?.id,
                )
              }
            }
            context.providers.register(data.id, impl)
          } else if (data.kind === 'action') {
            context.actions.register(data.id, (input, operation) =>
              sandbox.invoke('action', data.id, '', [input], operation.signal, operation.id),
            )
          } else if (data.kind === 'ai-tool') {
            context.aiTools.register(data.id, (input, operation) =>
              sandbox.invoke('ai-tool', data.id, '', [input], operation.signal, operation.id),
            )
          } else if (data.kind === 'playlist-importer') {
            context.playlistImporters.register(data.id, {
              getTracks: (input, operation) =>
                sandbox.invoke('playlist-importer', data.id, 'getTracks', [input], operation.signal, operation.id),
            })
          } else if (data.kind === 'lyric-converter') {
            context.lyricConverters.register(data.id, {
              parse: (input, operation) =>
                sandbox.invoke('lyric-converter', data.id, 'parse', [input], operation.signal),
              export: (input, operation) =>
                sandbox.invoke('lyric-converter', data.id, 'export', [input], operation.signal),
            })
          }
        })
        await sandbox.start(art)
        return () => sandbox.dispose()
      },
    },
  })

  return {
    artifact,
    core,
    sandbox,
    storageMap,
    vaultMap,
    viewStates,
    toasts,
    openedPages,
    closedPages,
    reportedExpired,
    logs,
    getLastNavigation: () => lastNavigationRequest,
    getQueue: () => queueItems,
    setAccountConnection: (conn) => {
      activeAccountConnection = conn
    },
    emitHostEvent: async (event, value) => {
      await sandbox.send('host-event', { event, value })
    },
    setQueue: (items) => {
      queueItems = structuredClone(items)
      queueCurrentIndex = items.length ? 0 : -1
      currentPlayingTrack = items[0] ?? null
    },
    dispose: async () => {
      await core.dispose()
      sandbox?.dispose()
    },
  }
}

// ============================================================================
// Tests
// ============================================================================

test('1. Artifact & Manifest: strict tx provider/account IDs, Vue views, AI tools & skill', async () => {
  const code = await readFile(ARTIFACT_PATH, 'utf8')
  const harness = await createPluginHarness(code)
  try {
    const snap = harness.core.snapshot()
    assert.equal(snap.manifest.id, 'ceru.qq-account')
    assert.equal(snap.manifest.version, '1.0.7')
    assert.equal(snap.manifest.manifestVersion, 3)

    // Strict user requirement: platform/provider ID must be `tx`, NEVER `qq` or `QQMusic`
    assert.deepEqual(snap.providers, ['tx'])
    assert.equal(snap.manifest.provides.providers[0].id, 'tx')
    assert.equal(snap.manifest.provides.accounts[0].id, 'tx')
    assert.deepEqual(snap.manifest.provides.accounts[0].providers, ['tx'])

    assert.deepEqual(snap.importers, ['tx-playlist'])
    assert.deepEqual(snap.lyricConverters, ['tx-qrc'])
    assert.deepEqual(snap.aiSkills, ['tx-assistant'])
    assert.deepEqual([...snap.aiTools].sort(), [
      'ai.artist',
      'ai.daily',
      'ai.listeningReport',
      'ai.radio',
      'ai.syncLikes',
    ])

    const resolvedTools = harness.core.listAiTools()
    assert.deepEqual(resolvedTools.map((t) => t.name).sort(), [
      'tx_artist_explore',
      'tx_daily_recommend',
      'tx_listening_report',
      'tx_personal_radio',
      'tx_sync_favorites',
    ])

    const skills = harness.core.readAiSkills()
    assert.equal(skills.length, 1)
    assert.equal(skills[0].id, 'tx-assistant')
    assert.match(skills[0].content, /tx_daily_recommend/)
    assert.match(skills[0].content, /tx_listening_report/)

    // Enable native `/home/recent` (`history`) while keeping `recommend`/`playlists` out of Home/Playlist layout dumps
    assert.deepEqual(snap.manifest.provides.accounts[0].capabilities, ['profile', 'history'])
    assert.equal(snap.manifest.ui.slots, undefined)

    // Verify source-conditional visibility (`selectedSource: 'tx'`) & login predicate
    const pagesById = new Map(snap.manifest.ui.pages.map((p) => [p.id, p]))
    assert.deepEqual({ ...pagesById.get('recommend')?.when }, { selectedSource: 'tx' })
    assert.deepEqual({ ...pagesById.get('hub')?.when }, { selectedSource: 'tx' })
    assert.deepEqual({ ...pagesById.get('library')?.when }, { predicate: 'library.visible' })

    // Verify all 4 Vue SFC views + logic entry are compiled into the artifact
    for (const modId of ['logic.main', 'view.login', 'view.recommend', 'view.hub', 'view.settings']) {
      assert.ok(
        typeof harness.artifact.modules[modId] === 'string' && harness.artifact.modules[modId].length > 50,
        `Module ${modId} must be compiled`,
      )
    }
  } finally {
    await harness.dispose()
  }
})

test('2. QMCv2 Stream Transform (tx-qmc2): TC-TEA ekey + Map (0x7FFF/0x8000 boundary) & 5120-byte RC4 arbitrary Range seek', async () => {
  const code = await readFile(ARTIFACT_PATH, 'utf8')
  const harness = await createPluginHarness(code)
  try {
    const factory = harness.sandbox.streamTransform('tx-qmc2')
    assert.ok(factory, 'tx-qmc2 streamTransform must be registered on activation')
    assert.equal(factory.seekable, true, 'tx-qmc2 must declare seekable: true for HTTP Range scrubbing')

    // --- 2A. QMC2 Map (256-byte raw key -> EncV1 ekey) across 0x7FFF / 0x8000 boundary ---
    const rawMapKey = new Uint8Array(256)
    for (let i = 0; i < 256; i++) rawMapKey[i] = ((i * 29 + 73) & 0x7e) + 0x01
    const mapEkey = buildEncV1Ekey(rawMapKey)

    const plainFlac = new Uint8Array(70000)
    plainFlac.set([0x66, 0x4c, 0x61, 0x43], 0) // "fLaC" magic header
    for (let i = 4; i < plainFlac.length; i++) plainFlac[i] = (i * 131 + (i >>> 8) * 17) & 0xff
    const cipherFlac = encryptQmc2MapReference(plainFlac, rawMapKey)

    // Full stream decryption at offset = 0 across uneven chunk boundaries
    const mapStream0 = await factory.create({ offset: 0, info: { ekey: mapEkey } })
    const outChunks0 = []
    for (let pos = 0, step = 4093; pos < cipherFlac.length; pos += step) {
      const slice = cipherFlac.subarray(pos, Math.min(pos + step, cipherFlac.length))
      outChunks0.push(await mapStream0.transform(slice))
    }
    outChunks0.push(await mapStream0.flush())
    await mapStream0.dispose()
    const recoveredMap0 = Buffer.concat(outChunks0.map((u) => Buffer.from(u)))
    assert.equal(recoveredMap0.subarray(0, 4).toString('ascii'), 'fLaC')
    assert.equal(
      Buffer.compare(recoveredMap0, Buffer.from(plainFlac)),
      0,
      'QMC2 Map full stream must match plaintext byte-for-byte',
    )

    // Range seek decryption straddling 0x7FFF (32767) -> 0x8000 (32768) and 2*0x7FFF (0xFFFE)!
    for (const [seekStart, seekLen] of [
      [32760, 2048],
      [65530, 1024],
    ]) {
      const mapStreamSeek = await factory.create({ offset: seekStart, info: { ekey: mapEkey } })
      const seekSlice = await mapStreamSeek.transform(
        cipherFlac.subarray(seekStart, seekStart + seekLen),
      )
      await mapStreamSeek.dispose()
      assert.equal(
        Buffer.compare(
          Buffer.from(seekSlice),
          Buffer.from(plainFlac.subarray(seekStart, seekStart + seekLen)),
        ),
        0,
        `QMC2 Map Range seek [${seekStart}..${seekStart + seekLen}] must match plaintext byte-for-byte`,
      )
    }

    // --- 2B. QMC2 Segmented RC4 (512-byte raw key > 300 -> EncV1 ekey) across 128, 5120, and 10240 boundaries ---
    const rawRc4Key = new Uint8Array(512)
    for (let i = 0; i < 512; i++) rawRc4Key[i] = ((i * 19 + 41) % 90) + 33
    const rc4Ekey = buildEncV1Ekey(rawRc4Key)

    const plainOgg = new Uint8Array(15000)
    plainOgg.set([0x4f, 0x67, 0x67, 0x53], 0) // "OggS" magic header
    for (let i = 4; i < plainOgg.length; i++) plainOgg[i] = (i * 97 + (i >>> 6) * 53) & 0xff
    const cipherOgg = encryptQmc2Rc4Reference(plainOgg, rawRc4Key)

    const rc4Stream0 = await factory.create({ offset: 0, info: { ekey: rc4Ekey } })
    const rc4Chunks0 = [
      await rc4Stream0.transform(cipherOgg.subarray(0, 100)),
      await rc4Stream0.transform(cipherOgg.subarray(100, 5200)),
      await rc4Stream0.transform(cipherOgg.subarray(5200)),
      await rc4Stream0.flush(),
    ]
    await rc4Stream0.dispose()
    const recoveredRc40 = Buffer.concat(rc4Chunks0.map((u) => Buffer.from(u)))
    assert.equal(recoveredRc40.subarray(0, 4).toString('ascii'), 'OggS')
    assert.equal(
      Buffer.compare(recoveredRc40, Buffer.from(plainOgg)),
      0,
      'QMC2 RC4 full stream must match plaintext byte-for-byte',
    )

    // Arbitrary Range seek across first-128, segment 0 -> 1 (5110..5300), and segment 1 -> 2 (10230..10450)
    for (const [start, end] of [
      [64, 300],
      [5110, 5300],
      [10230, 10450],
    ]) {
      const s = await factory.create({ offset: start, info: { ekey: rc4Ekey } })
      const dec = await s.transform(cipherOgg.subarray(start, end))
      await s.dispose()
      assert.equal(
        Buffer.compare(Buffer.from(dec), Buffer.from(plainOgg.subarray(start, end))),
        0,
        `QMC2 RC4 Range seek [${start}..${end}] must match plaintext byte-for-byte`,
      )
    }
  } finally {
    await harness.dispose()
  }
})

test('3. Live QQ Music (tx) Search, SmartBox 4-Category Tips, Hot Search, QRC Lyrics, Artwork & Comments', async () => {
  const code = await readFile(ARTIFACT_PATH, 'utf8')
  const harness = await createPluginHarness(code)
  try {
    // 3A. Song Search (`SearchRequest.query`)
    const searchPage = await harness.core.invokeProvider('tx', 'tracks.search', [
      { query: '周杰伦 晴天', limit: 10 },
    ])
    assertContentPage(searchPage)
    assert.ok(searchPage.items.length >= 3, 'tracks.search should return songs for 周杰伦 晴天')
    const firstTrack = searchPage.items[0]
    assert.equal(firstTrack.ref.kind, 'track')
    assert.equal(firstTrack.ref.providerId, 'tx')
    assert.equal(firstTrack.ref.scope, 'provider')
    assert.ok(
      Array.isArray(firstTrack.metadata?.qualities) && firstTrack.metadata.qualities.length >= 1,
      'Track metadata.qualities should advertise available QQ Music quality tiers',
    )
    assert.ok(
      firstTrack.metadata?.artworkUrl?.startsWith('https://'),
      'Track metadata.artworkUrl should use HTTPS high-res URL',
    )

    // 3B. Playlist Search
    const plSearch = await harness.core.invokeProvider('tx', 'playlists.search', [
      { query: '华语经典', limit: 8 },
    ])
    assertContentPage(plSearch)
    assert.ok(plSearch.items.length >= 1, 'playlists.search should return QQ Music playlists')
    assert.equal(plSearch.items[0].ref.providerId, 'tx')

    // 3C. Categorized SmartBox Search Tips (`action: 'search.tips'`) & Hot Search
    const tips = await harness.core.invokeAction('search.tips', { query: '周杰伦' })
    assert.ok(Array.isArray(tips.order) && tips.order.length >= 2)
    assert.ok(
      tips.songs.length > 0 && tips.artists.length > 0,
      'SmartBox search.tips should return categorized song and artist suggestions',
    )

    const hotKeywords = await harness.core.invokeProvider('tx', 'tracks.hotSearch', [])
    assert.ok(
      Array.isArray(hotKeywords) && hotKeywords.length >= 3,
      'hotSearch should return trending queries',
    )

    // 3D. QRC Word-by-Word Lyrics + Translation/Romanization + LyricConverter Export
    const qrcTrackRef = {
      pluginId: 'ceru.qq-account',
      kind: 'track',
      providerId: 'tx',
      id: '0039MnYb0qxYhV', // 周杰伦 - 晴天
      scope: 'provider',
    }
    const lyricsDoc = await harness.core.invokeProvider('tx', 'tracks.lyrics', [qrcTrackRef])
    assertLyricsDocument(lyricsDoc)
    assert.ok(lyricsDoc.lines.length > 15, `Expected >15 lyric lines, got ${lyricsDoc.lines.length}`)
    const wordLines = lyricsDoc.lines.filter((l) => Array.isArray(l.words) && l.words.length > 0)
    assert.equal(lyricsDoc.format, 'crlyric', 'QRC 3DES+Zlib decryption should yield word-level crlyric')
    assert.ok(wordLines.length > 10, 'Most lyric lines should carry word-by-word QRC timings')

    // Test `tx-qrc` LyricConverter export formats (`LyricExportResult.text`)
    for (const fmt of ['lrc', 'enhanced-lrc', 'yrc']) {
      const exported = await harness.core.convertLyrics('tx-qrc', 'export', {
        document: lyricsDoc,
        format: fmt,
      })
      assert.equal(typeof exported.text, 'string')
      assert.ok(exported.text.length > 100)
    }

    // 3E. Ultra-HD Cover Protocol (`tracks.artworkHires` -> T002M000 original master / 1500px + MusicItem.albumId fallback)
    const hiresMaster = await harness.core.invokeProvider('tx', 'tracks.artworkHires', [
      firstTrack.ref,
      { artworkUrl: firstTrack.metadata?.artworkUrl },
    ])
    assert.ok(
      typeof hiresMaster === 'string' &&
        hiresMaster.startsWith('https://y.gtimg.cn/music/photo_new/T002') &&
        hiresMaster !== firstTrack.metadata?.artworkUrl &&
        (/\/T002M000[A-Za-z0-9]+\.jpg/.test(hiresMaster) ||
          hiresMaster.includes('1500x1500') ||
          hiresMaster.includes('800x800')),
      `Expected verified Ultra-HD cover URL, got ${hiresMaster}`,
    )

    const hires1500 = await harness.core.invokeProvider('tx', 'tracks.artworkHires', [
      firstTrack.ref,
      { artworkUrl: firstTrack.metadata?.artworkUrl, targetSize: 1500 },
    ])
    assert.ok(
      typeof hires1500 === 'string' && hires1500.includes('1500x1500'),
      `targetSize=1500 should resolve 1500x1500 Ultra-HD cover, got ${hires1500}`,
    )

    // Simulate cache-hit / cross-plugin stripped ref (`artworkUrl: ''`, `song.albumId` from CeruMusic MusicItem)
    const hiresFromAlbumId = await harness.core.invokeProvider('tx', 'tracks.artworkHires', [
      { kind: 'track', providerId: 'tx', id: '0039MnYb0qxYhV' },
      { artworkUrl: '', song: { songmid: '0039MnYb0qxYhV', albumId: '000MkMni19ClKG' } },
    ])
    assert.ok(
      typeof hiresFromAlbumId === 'string' &&
        hiresFromAlbumId.includes('T002M000000MkMni19ClKG.jpg'),
      `Stripped ref with song.albumId should resolve original studio master cover, got ${hiresFromAlbumId}`,
    )

    const picFromAction = await harness.core.invokeAction('artwork.get', {
      song: { songmid: '0039MnYb0qxYhV', albumId: '000MkMni19ClKG' },
    })
    assert.ok(
      typeof picFromAction === 'string' &&
        picFromAction.includes('T002R500x500M000000MkMni19ClKG.jpg'),
    )

    const hotComments = await harness.core.invokeAction('comments.hot', {
      song: { songmid: '0039MnYb0qxYhV', id: '0039MnYb0qxYhV' },
      page: 1,
      limit: 10,
    })
    assert.ok(
      Array.isArray(hotComments.comments) && hotComments.comments.length > 0,
      'comments.hot should return real QQ Music comments',
    )
  } finally {
    await harness.dispose()
  }
})

test('4. Live QQ Music (tx) 6-Dimension Playlist Square (incl. 官方专区), Toplists, URL Importer & Playback Resolution', async () => {
  const code = await readFile(ARTIFACT_PATH, 'utf8')
  const harness = await createPluginHarness(code)
  try {
    // 4A. 6-Dimension Playlist Categories (`语种`, `流派`, `主题`, `心情`, `场景`, `官方专区`)
    const catPage = await harness.core.invokeProvider('tx', 'playlists.categories', [])
    assertContentPage(catPage)
    assert.ok(catPage.items.length >= 40, `Expected >=40 category tags, got ${catPage.items.length}`)
    const groups = new Set(catPage.items.map((c) => c.extensions?.group))
    for (const expectedGroup of ['语种', '流派', '主题', '心情', '场景', '官方专区']) {
      assert.ok(groups.has(expectedGroup), `Missing playlist category group: ${expectedGroup}`)
    }
    const rnb = catPage.items.find((c) => c.title.includes('R&B'))
    assert.ok(rnb && !rnb.title.includes('&#'), 'HTML entities like R&#38;B must be decoded cleanly')
    const hotCats = catPage.items.filter((c) => c.extensions?.hot === true)
    assert.ok(hotCats.length >= 6, 'Hot quick-filter categories must be tagged')

    // 4B. Playlist List (Default '全部' + Tag Category + 官方专区 Area) & Playlist Detail (`playlists.get`)
    const allPlaylists = await harness.core.invokeProvider('tx', 'playlists.list', [
      { kind: 'category', providerId: 'tx', id: '全部' },
    ])
    assertContentPage(allPlaylists)
    assert.ok(allPlaylists.items.length >= 5, 'Default playlists.list should return playlists')
    assert.equal(allPlaylists.items[0].ref.providerId, 'tx')

    const taggedCat = hotCats[0]
    const catPlaylists = await harness.core.invokeProvider('tx', 'playlists.list', [taggedCat.ref])
    assertContentPage(catPlaylists)
    assert.ok(catPlaylists.items.length >= 1, `Category ${taggedCat.title} should return playlists`)

    const areaCat = catPage.items.find((c) => c.extensions?.group === '官方专区')
    assert.ok(areaCat, '官方专区 category item should exist')
    const areaPlaylists = await harness.core.invokeProvider('tx', 'playlists.list', [areaCat.ref])
    assertContentPage(areaPlaylists)

    const targetPlaylist = allPlaylists.items[0]
    const plDetail = await harness.core.invokeProvider('tx', 'playlists.get', [targetPlaylist.ref])
    assertContentPage(plDetail)
    assert.ok(plDetail.items.length >= 1, 'playlists.get should return playlist tracks')
    assert.equal(plDetail.items[0].ref.providerId, 'tx')
    assert.equal(plDetail.items[0].ref.scope, 'provider')
    if (targetPlaylist.playlist?.artworkUrl) {
      assert.equal(
        plDetail.playlist?.artworkUrl,
        targetPlaylist.playlist.artworkUrl,
        'playlists.get must preserve pre-supplied card artworkUrl so Chromium hits memory cache without re-fetching',
      )
    }

    await harness.core.invokeAction('playlist.open', {
      ref: targetPlaylist.ref,
      title: targetPlaylist.title,
      cover: targetPlaylist.playlist?.artworkUrl,
      author: targetPlaylist.playlist?.author,
      trackCount: targetPlaylist.playlist?.trackCount,
    })
    const navReq = harness.getLastNavigation()
    assert.equal(navReq?.page, 'playlist')
    assert.equal(navReq?.title, targetPlaylist.title)
    assert.equal(navReq?.cover, targetPlaylist.playlist?.artworkUrl)
    assert.equal(navReq?.ref?.data?.cover, targetPlaylist.playlist?.artworkUrl)

    // 4C. Playlist URL Importer (`tx-playlist`)
    const imported = await harness.core.importPlaylist(
      'tx-playlist',
      `https://y.qq.com/n/ryqq/playlist/${targetPlaylist.ref.id}?ADTAG=ryqq.playlist`,
      undefined,
      15,
    )
    assertContentPage(imported)
    assert.ok(imported.items.length >= 1, 'tx-playlist importer must parse full ryqq URL')
    assert.equal(imported.items[0].ref.providerId, 'tx')

    // 4D. Charts / Leaderboards (`charts.list` & `charts.getTracks`)
    const chartsPage = await harness.core.invokeProvider('tx', 'charts.list', [])
    assertContentPage(chartsPage)
    assert.ok(chartsPage.items.length >= 10, 'charts.list should return QQ Music toplists')
    const firstChart = chartsPage.items[0]
    assert.equal(firstChart.ref.providerId, 'tx')

    const chartTracks = await harness.core.invokeProvider('tx', 'charts.getTracks', [firstChart.ref])
    assertContentPage(chartTracks)
    assert.ok(chartTracks.items.length >= 5, 'charts.getTracks should return ranked tracks')
    assert.equal(chartTracks.items[0].ref.providerId, 'tx')

    // 4E. Playback Resolution (`tracks.resolve`): verify contract on free playable track & VIP rejection policy
    let resolvedPlayable = null
    let resolvedVipBlocked = null
    const candidates = [...chartTracks.items.slice(0, 10), ...plDetail.items.slice(0, 8)]
    for (const track of candidates) {
      const res = await harness.core.invokeProvider('tx', 'tracks.resolve', [track.ref, '128k'])
      assertResolveResult(res)
      if (res.ok && !resolvedPlayable) {
        resolvedPlayable = res
      } else if (!res.ok && !resolvedVipBlocked) {
        resolvedVipBlocked = res
      }
      if (resolvedPlayable && resolvedVipBlocked) break
    }

    assert.ok(
      resolvedPlayable || resolvedVipBlocked,
      'tracks.resolve must return valid ResolveResult objects',
    )
    if (resolvedPlayable) {
      assert.match(resolvedPlayable.url, /^https?:\/\//)
      assert.equal(resolvedPlayable.requestHeaders?.Referer, 'https://y.qq.com/')
    }
    if (resolvedVipBlocked) {
      assert.equal(
        resolvedVipBlocked.error?.recovery?.mode,
        'default',
        'VIP/unentitled tracks must allow cross-source fallback recovery',
      )
    }
  } finally {
    await harness.dispose()
  }
})

test('5. Deep Host Integration: Component View States, Predicates, AI Tools, Artist/Album Context & Radio', async () => {
  const code = await readFile(ARTIFACT_PATH, 'utf8')
  const harness = await createPluginHarness(code)
  try {
    // 5A. Visibility Predicate (`library.visible`), Recommend View State (`recommend.state`) & Settings (`settings.state`)
    const libVisibleGuest = await harness.core.invokeAction('library.visible', {})
    assert.equal(libVisibleGuest, false, 'library.visible predicate must hide playlist section when logged out')

    const recState = await harness.core.invokeAction('recommend.state', {})
    assert.equal(recState.loaded, true)
    assert.ok(
      recState.radarTracks.length >= 1 && recState.playlists.length >= 1,
      'recommend.state must populate DiscoverRecommendView state with radar tracks and playlists',
    )
    assert.equal(harness.viewStates.get('recommend')?.loaded, true)

    const settingsState = await harness.core.invokeAction('settings.state', {})
    assert.equal(settingsState.settings.enableQrcWordTiming, true)
    assert.equal(harness.viewStates.get('settings')?.settings?.syncLikeOnHeart, true)

    const libView = await harness.core.invokeAction('render.library', {})
    assertNativeView(libView)
    assert.ok(
      Array.isArray(libView.actions) && libView.actions.length >= 2,
      'Library NativeView in guest mode should render guidance actions',
    )

    // 5B. Host Copilot AI Tools (`ai.daily` -> `tx_daily_recommend`, `ai.artist` -> `tx_artist_explore`)
    const aiRec = await harness.core.invokeAiTool('ai.daily', { section: 'radar', limit: 6 })
    assert.equal(aiRec.providerId, 'tx')
    assert.ok(Array.isArray(aiRec.radar) && aiRec.radar.length >= 1)

    const aiArtist = await harness.core.invokeAiTool('ai.artist', {
      keyword: '王菲',
      limit: 5,
    })
    assert.equal(aiArtist.found, true)
    assert.ok(aiArtist.artist?.mid, 'tx_artist_explore should resolve artist MID and top songs')
    assert.ok(Array.isArray(aiArtist.topTracks) && aiArtist.topTracks.length >= 1)

    // 5C. Auto-Detect Currently Playing Track Context + Artist & Album Explorer Hub Actions
    harness.setQueue([
      {
        ref: {
          pluginId: 'ceru.qq-account',
          kind: 'track',
          providerId: 'tx',
          id: aiArtist.topTracks[0].songMid,
          scope: 'provider',
        },
        title: aiArtist.topTracks[0].title,
        playable: true,
        capabilities: ['music.resolve@1', 'music.lyrics@1'],
        metadata: {
          artists: ['王菲'],
        },
      },
    ])
    const hubInitial = await harness.core.invokeAction('hub.state', { activeTab: 'explore' })
    assert.equal(
      hubInitial.currentPlaying?.artistName?.includes('王菲'),
      true,
      'hub.state must detect currently playing artist so Explore tab auto-loads instead of showing an empty search wall',
    )

    const artistRes = await harness.core.invokeAction('hub.exploreArtist', {
      singerMid: aiArtist.artist.mid,
    })
    assert.equal(artistRes.ok, true)
    const hubSnapAfterArtist = harness.viewStates.get('hub')
    assert.equal(hubSnapAfterArtist?.artistDetail?.artist?.mid, aiArtist.artist.mid)

    if (aiArtist.albums?.length > 0) {
      const albumRes = await harness.core.invokeAction('hub.exploreAlbum', {
        albumMid: aiArtist.albums[0].albumMid,
      })
      assert.equal(albumRes.ok, true)
      const hubSnapAfterAlbum = harness.viewStates.get('hub')
      assert.equal(hubSnapAfterAlbum?.albumDetail?.album?.mid, aiArtist.albums[0].albumMid)
    }

    // 5D. Continuation Radio (`radio.start` -> queue replace -> `radio.stop` queue restore)
    const previousTrack = {
      ref: {
        pluginId: 'ceru.qq-account',
        kind: 'track',
        providerId: 'tx',
        id: '0039MnYb0qxYhV',
        scope: 'provider',
      },
      title: '晴天',
      playable: true,
      capabilities: ['music.resolve@1', 'music.lyrics@1'],
      metadata: {
        artists: ['周杰伦'],
      },
    }
    harness.setQueue([previousTrack])

    const radioStarted = await harness.core.invokeAction('radio.start', { mode: 'guess' })
    assert.equal(radioStarted.active, true)
    assert.ok(
      harness.getQueue().length >= 5,
      'Radio start should populate host queue with recommended tx tracks',
    )
    assert.equal(harness.getQueue()[0].ref.providerId, 'tx')

    const radioStopped = await harness.core.invokeAction('radio.stop', { restoreQueue: true })
    assert.equal(radioStopped.snapshot.active, false)
    assert.equal(
      radioStopped.restored,
      true,
      'Stopping radio with restoreQueue=true must restore saved queue',
    )
    assert.equal(harness.getQueue().length, 1)
    assert.equal(harness.getQueue()[0].ref.id, '0039MnYb0qxYhV')

    // 5E. Explicit Seeded Similar Radio (right-click track in playlist without clobbering previous queue first)
    const seedTrack = aiArtist.topTracks[0]
    const seededRadio = await harness.core.invokeAction('radio.start', {
      mode: 'current',
      seedMid: seedTrack.songMid,
      seedSongId: seedTrack.songId,
      seedTitle: seedTrack.title,
    })
    assert.equal(seededRadio.active, true)
    assert.equal(seededRadio.mode, 'current')
    assert.equal(seededRadio.seedTitle, seedTrack.title)
    const seededQueue = harness.getQueue()
    assert.ok(seededQueue.length >= 5, 'Seeded similar radio should populate queue with seed + recommendations')
    assert.equal(seededQueue[0].ref.id, seedTrack.songMid, 'Seed track should play immediately at index 0')
    assert.equal(
      seededQueue.filter((item) => item.ref.id === seedTrack.songMid).length,
      1,
      'Seed track must not be duplicated in radio queue',
    )
    const seededStopped = await harness.core.invokeAction('radio.stop', { restoreQueue: true })
    assert.equal(seededStopped.restored, true)
    assert.equal(harness.getQueue().length, 1)
    assert.equal(harness.getQueue()[0].ref.id, '0039MnYb0qxYhV')

    // 5F. Guard against passing raw Vue reactive Proxy refs across IPC structuredClone
    for (const viewRel of ['../src/views/MusicHubDrawer.vue', '../src/views/DiscoverRecommendView.vue']) {
      const viewSrc = await readFile(join(__dirname, viewRel), 'utf8')
      assert.doesNotMatch(
        viewSrc,
        /\brefs:\s*list\.map\([^)]*=>\s*[a-zA-Z0-9_]+\.ref\s*\)/,
        `${viewRel} must strip reactive Proxies with toCompactTrackRef before IPC invoke`,
      )
      assert.doesNotMatch(
        viewSrc,
        /\b(?:selectedRef|ref):\s*(?:pl|track|\([^)]*\))\.ref\b/,
        `${viewRel} must not pass raw Proxy ref directly across IPC`,
      )
    }
    const rawProxyRef = new Proxy(
      {
        pluginId: 'ceru.qq-account',
        providerId: 'tx',
        kind: 'track',
        id: '0039MnYb0qxYhV',
        scope: 'provider',
        data: new Proxy({ title: '晴天', artistName: '周杰伦', qualitySizes: { flac: 100 } }, {}),
      },
      {},
    )
    assert.throws(() => structuredClone(rawProxyRef), /could not be cloned/i)
    const plainFromProxy = JSON.parse(JSON.stringify(rawProxyRef))
    assert.deepEqual(structuredClone(plainFromProxy), {
      pluginId: 'ceru.qq-account',
      providerId: 'tx',
      kind: 'track',
      id: '0039MnYb0qxYhV',
      scope: 'provider',
      data: { title: '晴天', artistName: '周杰伦', qualitySizes: { flac: 100 } },
    })
  } finally {
    await harness.dispose()
  }
})

test('6. Listening Duration Scrobbling (stat6.y.qq.com gzip XML), Listening Report & Native Account History', async () => {
  const code = await readFile(ARTIFACT_PATH, 'utf8')
  const capturedStatPayloads = []

  const syntheticSession = {
    connectionId: 'conn-test-1',
    uin: '1008611',
    encryptUin: 'oK6k7w**',
    musickey: 'Q_H_L_SYNTHETIC_KEY_123456',
    loginType: 2,
    musickeyCreateTime: Math.floor(Date.now() / 1000) - 60,
    keyExpiresIn: 259200,
    nickname: '澜音测试听众',
    avatarUrl: 'https://y.gtimg.cn/music/photo_new/T001R300x300M0000025NhlN2yWrP4.jpg',
    vipLevel: 'SVIP',
    cookieOverridden: true,
    updatedAt: Date.now(),
  }

  const syntheticSongRaw = {
    id: 97773,
    mid: '0039MnYb0qxYhV',
    name: '晴天',
    title: '晴天',
    interval: 269,
    singer: [{ id: 4558, mid: '0025NhlN2yWrP4', name: '周杰伦' }],
    album: { id: 8220, mid: '000MkMni19ClKG', name: '叶惠美' },
  }

  const harness = await createPluginHarness(
    code,
    { syncListeningHistory: true },
    {
      initialAccountConnection: { connectionId: 'conn-test-1', expired: false },
      initialStorage: [['tx.sessions.v1', { list: [syntheticSession] }]],
      httpHandler: async (req) => {
        if (req.url === 'https://stat6.y.qq.com/android/fcgi-bin/imusic_tj') {
          assert.equal(typeof req.body, 'string', 'http.request body across sandbox RPC must be a string')
          capturedStatPayloads.push({ headers: req.headers, xml: req.body })

          // Encode 5-zero-byte-prefixed zlib JSON receipt matching official stat6 gateway
          const compressed = deflateSync(Buffer.from(JSON.stringify({ code: 0, msg: 'ok' }), 'utf8'))
          const out = new Uint8Array(5 + compressed.length)
          out.set(compressed, 5)
          return {
            status: 200,
            headers: { 'content-type': 'application/octet-stream' },
            body: out.buffer,
          }
        }

        if (req.url.includes('u.y.qq.com/cgi-bin/music')) {
          const parsed = typeof req.body === 'string' ? JSON.parse(req.body) : req.body
          const mod = parsed?.req_0?.module
          const method = parsed?.req_0?.method

          if (mod === 'music.getSession.session' && method === 'GetSession') {
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: { code: 0, data: { session: { uid: 'uid-ceru-1', sid: 'sid-ceru-1' } } },
              },
            }
          }
          if (mod === 'music.soundPower.SoundPowerSvr' && method === 'QueryLevelDetailPage') {
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: {
                  code: 0,
                  data: {
                    todayLT: 5400,
                    medalNum: 18,
                    powerInfo: { level: 8, name: 'S8', value: 32500, nextValue: 40000 },
                  },
                },
              },
            }
          }
          if (mod === 'music.individuation.ListenReportSvr' && method === 'GetListenReportHome') {
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: {
                  code: 0,
                  data: {
                    userInfo: { nick: '澜音测试听众', personaName: '深夜浪漫派' },
                    consecutiveDays: 9,
                    totalDays: 128,
                    musicAge: { enable: true, age: 21.5 },
                    musicMood: { enable: true, mood: '温柔治愈' },
                    tasteDiversitys: { enable: true, score: 92 },
                    starCloud: { enable: true, mainNode: { name: '周杰伦', cover: '' } },
                    listenTime: {
                      enable: true,
                      listenTimeMin: 90,
                      durationchart: [
                        { date: '12/16', value: 45 },
                        { date: '12/17', value: 90 },
                      ],
                    },
                  },
                },
              },
            }
          }
          if (mod === 'music.individuation.ListenReportSvr' && method === 'GetOverview') {
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: {
                  code: 0,
                  data: {
                    bar: { '202611': 120, '202612': 168 },
                    listenTime: { activeHour: 22, listenCnt: 168, listenTimeSec: 5400 },
                    dayTracks: [syntheticSongRaw],
                    weekTracks: [syntheticSongRaw],
                  },
                },
              },
            }
          }
          if (mod === 'music.individuation.UserMusicProfileSvr' && method === 'GetUserMusicProfileList') {
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: {
                  code: 0,
                  data: {
                    rows: [
                      {
                        title: '听歌排行',
                        cards: [
                          {
                            cmd: 8,
                            title: '你的听歌周榜',
                            subTitle: '每周更新',
                            cover: 'https://y.gtimg.cn/music/photo_new/T002R500x500M000000MkMni19ClKG.jpg',
                            tj_report: 'week-track',
                            idList: [97773],
                          },
                        ],
                      },
                    ],
                  },
                },
              },
            }
          }
          if (mod === 'music.individuation.UserMusicProfileSvr' && method === 'GetUserMusicProfileDetail') {
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: {
                  code: 0,
                  data: {
                    title: '你的听歌周榜',
                    subTitle: '每周更新',
                    tracks: [syntheticSongRaw],
                  },
                },
              },
            }
          }
          if (mod === 'music.musichallSong.RecentPlayList' && method === 'GetRecentPlayList') {
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: {
                  code: 0,
                  data: {
                    songlist: [syntheticSongRaw],
                  },
                },
              },
            }
          }
          if (mod === 'music.pf_song_detail_svr' && method === 'get_song_detail_yqq') {
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: {
                  code: 0,
                  data: {
                    track_info: syntheticSongRaw,
                  },
                },
              },
            }
          }
        }
        return null
      },
    },
  )

  try {
    // 1. Emit `player.changed` + `track.finished` (68 seconds played) and verify gzip XML stat6 scrobble
    await harness.emitHostEvent('player.changed', {
      playing: true,
      positionMs: 1000,
      durationMs: 269000,
      track: {
        ref: {
          pluginId: 'ceru.qq-account',
          providerId: 'tx',
          kind: 'track',
          id: '0039MnYb0qxYhV',
          data: { songId: 97773, songType: 0, artistName: '周杰伦' },
        },
        title: '晴天',
        durationMs: 269000,
        metadata: { artists: ['周杰伦'] },
      },
    })

    await harness.emitHostEvent('track.finished', {
      track: { title: '晴天', artist: '周杰伦', source: 'tx' },
      playedMs: 68000,
      completed: true,
    })

    // Allow async scrobble task to complete
    for (let i = 0; i < 30 && capturedStatPayloads.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 40))
    }

    assert.equal(capturedStatPayloads.length, 1, 'Must post XML play report to stat6.y.qq.com')
    const { headers, xml } = capturedStatPayloads[0]
    assert.match(headers['Content-Type'], /application\/xml/)
    assert.match(xml, /<cid>228<\/cid>/)
    assert.match(xml, /<uid>uid-ceru-1<\/uid>/)
    assert.match(xml, /songid="97773"/)
    assert.match(xml, /time="68"/)
    assert.match(xml, /play_duration_mi="68000"/)
    assert.match(xml, /audiotime="269000"/)
    assert.match(xml, /co_singer="周杰伦"/)

    // 2. Verify `hub.refreshReport` & `hub.loadProfileCard`
    const refreshedHub = await harness.core.invokeAction('hub.refreshReport', {})
    assert.equal(refreshedHub.scrobbleStatus.sessionReportedCount, 1)
    assert.equal(refreshedHub.scrobbleStatus.sessionReportedSeconds, 68)
    assert.equal(refreshedHub.listeningReport.todayListenSeconds, 5400)
    assert.equal(refreshedHub.listeningReport.levelName, 'S8')
    assert.equal(refreshedHub.listeningReport.personaName, '深夜浪漫派')
    assert.equal(refreshedHub.listeningReport.durationChart.length, 2)
    assert.equal(refreshedHub.listeningReport.recentTracks[0].id, '0039MnYb0qxYhV')
    assert.equal(refreshedHub.listeningReport.profileCards.length, 1)

    const cardDetailRes = await harness.core.invokeAction('hub.loadProfileCard', {
      cardId: refreshedHub.listeningReport.profileCards[0].id,
    })
    assert.equal(cardDetailRes.ok, true)
    assert.equal(cardDetailRes.count, 1)

    // 3. Verify `ai.listeningReport` (`tx_listening_report`)
    const aiReport = await harness.core.invokeAiTool('ai.listeningReport', { limit: 5 })
    assert.equal(aiReport.providerId, 'tx')
    assert.equal(aiReport.todayListenMinutes, 90)
    assert.equal(aiReport.levelName, 'S8')
    assert.equal(aiReport.recentTracks[0].songMid, '0039MnYb0qxYhV')

    // 4. Verify Native `/home/recent` Account History (`accounts.tx.history.list`)
    const accountHistoryPage = await harness.sandbox.invoke(
      'account',
      'tx',
      'history.list',
      [{ account: { id: 'conn-test-1', credential: { id: 'cred-1' } }, request: { limit: 20 } }],
      new AbortController().signal,
      'op-account-history',
    )
    assertContentPage(accountHistoryPage)
    assert.ok(accountHistoryPage.items.length >= 1)
    assert.equal(accountHistoryPage.items[0].ref.id, '0039MnYb0qxYhV')
    assert.equal(
      accountHistoryPage.items[0].ref.scope,
      undefined,
      'AccountCollections strictly requires account-scoped track refs without scope="provider"',
    )
  } finally {
    await harness.dispose()
  }
})

test('7. Regression: ListenReportSvr 7012s Unit Conversion, JSON-IPC favorites.list Cursor & Missing Local Playlist trackCount Probe', async () => {
  const code = await readFile(ARTIFACT_PATH, 'utf8')
  const observedFavoritesCursors = []
  const observedGetTracksProbes = []

  const syntheticSession = {
    connectionId: 'conn-reg-1',
    uin: '1008699',
    encryptUin: 'oK6k7w**',
    musickey: 'Q_H_L_SYNTHETIC_KEY_7012',
    loginType: 2,
    musickeyCreateTime: Math.floor(Date.now() / 1000) - 60,
    keyExpiresIn: 259200,
    nickname: '测试SVIP用户',
    vipLevel: 'SVIP',
    cookieOverridden: true,
    updatedAt: Date.now(),
  }

  const syntheticSongRaw = {
    id: 97773,
    mid: '0039MnYb0qxYhV',
    name: '晴天',
    title: '晴天',
    interval: 269,
    singer: [{ id: 4558, mid: '0025NhlN2yWrP4', name: '周杰伦' }],
    album: { id: 8220, mid: '000MkMni19ClKG', name: '叶惠美' },
  }

  const harness = await createPluginHarness(
    code,
    {},
    {
      simulateElectronJsonIpc: true,
      initialAccountConnection: { connectionId: 'conn-reg-1', expired: false },
      initialStorage: [['tx.sessions.v1', { list: [syntheticSession] }]],
      serviceOverrides: {
        'services.capabilities.get': async (data) => {
          const id = data?.id ?? data?.args?.[0]
          if (id === 'favorites') {
            return { id: 'favorites', available: true, methods: ['list', 'add', 'remove', 'contains', 'isLiked'] }
          }
          return { id: String(id || ''), available: false }
        },
        'services.favorites.list': async ({ args }) => {
          observedFavoritesCursors.push(args[0])
          return { items: [], totalEstimate: 0 }
        },
        'library.playlists.list': async (payload) => {
          if (payload?.location === 'cloud') {
            return { items: [], totalEstimate: 0 }
          }
          // Intentionally omit `trackCount`, mirroring CeruMusic 2.8.0 `songListAPI.getAll()`
          return {
            items: [
              { ref: { id: 'local-pl-1', location: 'local' }, name: '2026热播金曲', writable: true },
              { ref: { id: 'local-pl-2', location: 'local' }, name: '澜音我的喜欢', writable: true },
            ],
            totalEstimate: 2,
          }
        },
        'library.playlists.getTracks': async (payload) => {
          observedGetTracksProbes.push({
            id: payload?.target?.id,
            cursor: payload?.cursor,
            limit: payload?.limit,
          })
          const counts = { 'local-pl-1': 99, 'local-pl-2': 7 }
          const total = counts[payload?.target?.id] ?? 0
          return {
            items:
              total > 0
                ? [
                    {
                      ref: { kind: 'track', scope: 'provider', providerId: 'tx', id: '0039MnYb0qxYhV' },
                      title: '晴天',
                      capabilities: ['music.resolve@1'],
                      metadata: { artists: ['周杰伦'] },
                    },
                  ]
                : [],
            totalEstimate: total,
            ...(total > 1 ? { nextCursor: '1' } : {}),
          }
        },
      },
      httpHandler: async (req) => {
        if (req.url.includes('u.y.qq.com/cgi-bin/music')) {
          const parsed = typeof req.body === 'string' ? JSON.parse(req.body) : req.body
          const mod = parsed?.req_0?.module
          const method = parsed?.req_0?.method
          if (mod === 'music.musicasset.PlaylistBaseRead' && method === 'GetPlaylistByUin') {
            return { status: 200, headers: {}, body: { code: 0, req_0: { code: 0, data: { v_playlist: [] } } } }
          }
          if (mod === 'music.musicasset.PlaylistFavRead' && method === 'GetPlaylistFavByUin') {
            return { status: 200, headers: {}, body: { code: 0, req_0: { code: 0, data: { v_playlist: [] } } } }
          }
          if (mod === 'music.srfDissInfo.DissInfo' && method === 'CgiGetDiss') {
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: {
                  code: 0,
                  data: {
                    dirinfo: { title: '我喜欢', songnum: 1 },
                    total_song_num: 1,
                    songlist: [syntheticSongRaw],
                  },
                },
              },
            }
          }
          if (mod === 'music.soundPower.SoundPowerSvr' && method === 'QueryLevelDetailPage') {
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: {
                  code: 0,
                  data: {
                    todayLT: 0,
                    medalNum: 15,
                    powerInfo: { level: 3, name: 'S3', value: 1710, nextValue: 2571 },
                  },
                },
              },
            }
          }
          if (mod === 'music.individuation.ListenReportSvr' && method === 'GetListenReportHome') {
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: {
                  code: 0,
                  data: {
                    reportDate: '20261213',
                    userInfo: { nick: '测试SVIP用户' },
                    consecutiveDays: 0,
                    totalDays: 1246,
                    musicAge: { enable: true, age: 20.9 },
                    tasteDiversitys: { enable: true, score: 85 },
                    listenTime: {
                      enable: true,
                      listenTimeMin: 7012,
                      durationchart: [
                        { date: '12/12', value: 0 },
                        { date: '12/13', value: 7012 },
                      ],
                    },
                  },
                },
              },
            }
          }
          if (mod === 'music.individuation.ListenReportSvr' && method === 'GetOverview') {
            return { status: 200, headers: {}, body: { code: 0, req_0: { code: 0, data: {} } } }
          }
          if (mod === 'music.individuation.UserMusicProfileSvr' && method === 'GetUserMusicProfileList') {
            return { status: 200, headers: {}, body: { code: 0, req_0: { code: 0, data: { rows: [] } } } }
          }
          if (mod === 'music.musichallSong.RecentPlayList' && method === 'GetRecentPlayList') {
            return { status: 200, headers: {}, body: { code: 0, req_0: { code: 0, data: { songlist: [] } } } }
          }
        }
        return null
      },
    },
  )

  try {
    // 1. Listening report 7012s unit conversion & separation of todayLT=0 from historical reportDate=20261213
    const hub = await harness.core.invokeAction('hub.refreshReport', {})
    const rep = hub.listeningReport
    assert.equal(rep.todayListenSeconds, 0, 'todayLT=0 must remain 0 seconds for today')
    assert.equal(rep.reportDate, '20261213')
    assert.equal(rep.reportListenSeconds, 7012)
    assert.equal(rep.reportListenMinutes, 117, '7012 seconds must convert to 117 minutes (never 7012 minutes)')
    assert.equal(rep.durationChart[1].label, '12/13')
    assert.equal(rep.durationChart[1].value, 117, 'Single day bar must be 117 minutes (<= 1440)')
    assert.equal(rep.durationChart[1].seconds, 7012)

    const aiRep = await harness.core.invokeAiTool('ai.listeningReport', { limit: 5 })
    assert.equal(aiRep.todayListenMinutes, 0, 'AI tool todayListenMinutes must be 0 when todayLT=0')
    assert.equal(aiRep.lastReportDate, '20261213')
    assert.equal(aiRep.lastReportListenMinutes, 117)

    // 2. Local playlist trackCount probe when host `library.playlists.list` omits `trackCount`
    assert.equal(hub.localPlaylists.length, 2)
    assert.deepEqual(
      hub.localPlaylists.map((p) => ({ id: p.id, trackCount: p.trackCount })),
      [
        { id: 'local-pl-1', trackCount: 99 },
        { id: 'local-pl-2', trackCount: 7 },
      ],
    )
    assert.ok(observedGetTracksProbes.some((p) => p.id === 'local-pl-1' && p.limit === 1))

    // 3. `library.syncFavorites` under JSON-IPC serialization (`[undefined]` -> `[null]`) must pass valid string cursor ''
    const syncRes = await harness.core.invokeAction('library.syncFavorites', { removeStale: false })
    assert.equal(observedFavoritesCursors[0], '', 'First favorites.list cursor must be empty string, never null')
    assert.equal(syncRes.addedToLocal, 1)
  } finally {
    await harness.dispose()
  }
})

test('8. Real-Vault-Credential Scrobble Origin Isolation, ListeningMusicReport, Pause Checkpoint Delta Dedup & Cross-Restart Recent Persistence', async () => {
  const code = await readFile(ARTIFACT_PATH, 'utf8')
  const capturedStatPayloads = []
  const capturedActiveReports = []
  let serverTodayLT = 0

  // Real QR/OAuth session (`cookieOverridden: false`) bound to a vault credential handle (`cred-real-u-y-qq`)
  const realVaultSession = {
    connectionId: 'conn-real-1',
    credentialId: 'cred-real-u-y-qq',
    uin: '1008688',
    encryptUin: 'oK65oK457e-l',
    musickey: 'Q_H_L_63realVaultSessionKey',
    loginType: 2,
    musickeyCreateTime: Math.floor(Date.now() / 1000) - 60,
    keyExpiresIn: 259200,
    nickname: '澜音云同步测试用户',
    vipLevel: 'SVIP',
    cookieOverridden: false,
    updatedAt: Date.now(),
  }

  const syntheticSongRaw = {
    id: 97773,
    mid: '0039MnYb0qxYhV',
    name: '晴天',
    title: '晴天',
    interval: 269,
    singer: [{ id: 4558, mid: '0025NhlN2yWrP4', name: '周杰伦' }],
    album: { id: 8220, mid: '000MkMni19ClKG', name: '叶惠美' },
  }

  const makeMockHttpHandler = () => async (req) => {
    // Exact replica of CeruMusic Desktop `AccountController.authorizeRequest` (`controller.ts:135`):
    // Vault credential handles are strictly bound to `https://u.y.qq.com`!
    if (req.credential) {
      const origin = new URL(req.url).origin
      if (origin !== 'https://u.y.qq.com') {
        throw new Error('此账号凭据不可用于请求地址')
      }
    }

    if (req.url === 'https://stat6.y.qq.com/android/fcgi-bin/imusic_tj') {
      assert.equal(req.credential, undefined, 'stat6.y.qq.com must NEVER receive u.y.qq.com-bound credential')
      assert.match(String(req.headers?.Cookie || ''), /qm_keyst=Q_H_L_63realVaultSessionKey/)
      capturedStatPayloads.push({ headers: req.headers, xml: String(req.body || '') })

      const compressed = deflateSync(Buffer.from(JSON.stringify({ code: 0, msg: '' }), 'utf8'))
      const out = new Uint8Array(5 + compressed.length)
      out.set(compressed, 5)
      return {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
        body: out.buffer,
      }
    }

    if (req.url.includes('u.y.qq.com/cgi-bin/music')) {
      const parsed = typeof req.body === 'string' ? JSON.parse(req.body) : req.body
      const mod = parsed?.req_0?.module
      const method = parsed?.req_0?.method

      if (mod === 'music.richFlag.listening' && method === 'ListeningMusicReport') {
        assert.equal(req.credential?.id, 'cred-real-u-y-qq')
        assert.equal(typeof parsed.req_0.param.pauseFlag, 'boolean', 'pauseFlag must preserve boolean type')
        capturedActiveReports.push(parsed.req_0.param)
        return { status: 200, headers: {}, body: { code: 0, req_0: { code: 0, data: {} } } }
      }
      if (mod === 'music.getSession.session' && method === 'GetSession') {
        return {
          status: 200,
          headers: {},
          body: { code: 0, req_0: { code: 0, data: { session: { uid: 'uid-real-88', sid: 'sid-real-88' } } } },
        }
      }
      if (mod === 'music.pf_song_detail_svr' && method === 'get_song_detail_yqq') {
        return {
          status: 200,
          headers: {},
          body: { code: 0, req_0: { code: 0, data: { track_info: syntheticSongRaw } } },
        }
      }
      if (mod === 'music.soundPower.SoundPowerSvr' && method === 'QueryLevelDetailPage') {
        return {
          status: 200,
          headers: {},
          body: {
            code: 0,
            req_0: {
              code: 0,
              data: {
                todayLT: serverTodayLT,
                medalNum: 6,
                powerInfo: { level: 5, name: 'S5', value: 4200, nextValue: 6000 },
              },
            },
          },
        }
      }
      if (mod === 'music.individuation.ListenReportSvr' && method === 'GetListenReportHome') {
        return {
          status: 200,
          headers: {},
          body: {
            code: 0,
            req_0: {
              code: 0,
              data: {
                reportDate: '20261216',
                userInfo: { nick: '澜音云同步测试用户' },
                consecutiveDays: 3,
                totalDays: 300,
                listenTime: { enable: true, listenTimeMin: 1800, durationchart: [] },
              },
            },
          },
        }
      }
      if (mod === 'music.individuation.ListenReportSvr' && method === 'GetOverview') {
        return { status: 200, headers: {}, body: { code: 0, req_0: { code: 0, data: {} } } }
      }
      if (mod === 'music.individuation.UserMusicProfileSvr' && method === 'GetUserMusicProfileList') {
        return { status: 200, headers: {}, body: { code: 0, req_0: { code: 0, data: { rows: [] } } } }
      }
      if (mod === 'music.musichallSong.RecentPlayList' && method === 'GetRecentPlayList') {
        // Simulate cloud GetRecentPlayList lag (empty list) to prove local persisted recent tracks survive restart!
        return { status: 200, headers: {}, body: { code: 0, req_0: { code: 0, data: { songlist: [] } } } }
      }
      if (mod === 'music.musicasset.PlaylistBaseRead' || mod === 'music.musicasset.PlaylistFavRead') {
        return { status: 200, headers: {}, body: { code: 0, req_0: { code: 0, data: { v_playlist: [] } } } }
      }
      if (mod === 'music.srfDissInfo.DissInfo') {
        return { status: 200, headers: {}, body: { code: 0, req_0: { code: 0, data: { songnum: 0, songlist: [] } } } }
      }
    }
    return null
  }

  const serviceOverrides = {
    'credentials.get': async (data) => {
      if (data?.connectionId === 'conn-real-1') {
        return { kind: 'credential', id: 'cred-real-u-y-qq' }
      }
      return null
    },
  }

  const harness1 = await createPluginHarness(
    code,
    { syncListeningHistory: true },
    {
      simulateElectronJsonIpc: true,
      initialAccountConnection: { connectionId: 'conn-real-1', expired: false },
      initialStorage: [['tx.sessions.v1', { list: [realVaultSession] }]],
      serviceOverrides,
      httpHandler: makeMockHttpHandler(),
    },
  )

  const trackPayload = {
    ref: {
      pluginId: 'ceru.qq-account',
      providerId: 'tx',
      kind: 'track',
      id: '0039MnYb0qxYhV',
      data: { songId: 97773, songType: 0, artistName: '周杰伦' },
    },
    title: '晴天',
    durationMs: 269000,
    metadata: { artists: ['周杰伦'] },
  }

  let savedStorageEntries = []
  try {
    // 1. Start playback via host `player.changed` (`status: 'playing'`, as emitted by CeruMusic `PluginHostBridge.vue`)
    await harness1.emitHostEvent('player.changed', {
      status: 'playing',
      positionMs: 0,
      durationMs: 269000,
      track: trackPayload,
    })

    for (let i = 0; i < 30 && capturedActiveReports.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 30))
    }
    assert.equal(capturedActiveReports.length, 1, 'Must report active play start via ListeningMusicReport')
    assert.equal(capturedActiveReports[0].songmid, '0039MnYb0qxYhV')
    assert.equal(capturedActiveReports[0].pauseFlag, false)

    // 2. Simulate user seeking forward 0 -> 100s (must NOT count skipped 100s!), then listening 16 real seconds (100s -> 116s)
    await harness1.emitHostEvent('player.changed', {
      status: 'playing',
      positionMs: 100_000,
      durationMs: 269_000,
      track: trackPayload,
    })
    for (let sec = 1; sec <= 16; sec++) {
      await harness1.emitHostEvent('player.progress', {
        positionMs: 100_000 + sec * 1000,
        durationMs: 269_000,
      })
    }

    // 3. Pause playback -> must send `ListeningMusicReport(pauseFlag: true)` AND checkpoint-flush 16s to `stat6.y.qq.com`!
    await harness1.emitHostEvent('player.changed', {
      status: 'paused',
      positionMs: 116_000,
      durationMs: 269_000,
      track: trackPayload,
    })

    for (let i = 0; i < 30 && (capturedStatPayloads.length < 1 || capturedActiveReports.length < 2); i++) {
      await new Promise((r) => setTimeout(r, 40))
    }
    assert.equal(capturedActiveReports.length, 2, 'Must report pause state via ListeningMusicReport')
    assert.equal(capturedActiveReports[1].pauseFlag, true)
    assert.equal(capturedStatPayloads.length, 1, 'Pause after >=15s must checkpoint-flush to stat6.y.qq.com')
    assert.match(capturedStatPayloads[0].xml, /time="16"/)
    assert.match(capturedStatPayloads[0].xml, /play_duration_mi="16000"/)

    // 4. Even while Tencent `SoundPowerSvr.todayLT` is still 0 (cache lag), `hub.refreshReport` reflects 16s immediately
    const hubMid = await harness1.core.invokeAction('hub.refreshReport', {})
    assert.equal(hubMid.scrobbleStatus.lastError, undefined)
    assert.equal(hubMid.scrobbleStatus.sessionReportedCount, 1)
    assert.equal(hubMid.scrobbleStatus.sessionReportedSeconds, 16)
    assert.equal(hubMid.listeningReport.todayListenSeconds, 16)
    assert.equal(hubMid.listeningReport.recentTracks[0]?.id, '0039MnYb0qxYhV')

    // 5. Finish track with 46s total played -> must report ONLY the remaining 30s delta (`countTrack: false`)!
    await harness1.emitHostEvent('track.finished', {
      track: { title: '晴天', artist: '周杰伦', source: 'tx' },
      playedMs: 46_000,
      completed: true,
    })

    for (let i = 0; i < 30 && capturedStatPayloads.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 40))
    }
    assert.equal(capturedStatPayloads.length, 2, 'Track finish must flush remaining delta to stat6.y.qq.com')
    assert.match(capturedStatPayloads[1].xml, /time="30"/)
    assert.match(capturedStatPayloads[1].xml, /play_duration_mi="30000"/)

    const hubBeforeCatchup = await harness1.core.invokeAction('hub.refreshReport', {})
    assert.equal(hubBeforeCatchup.scrobbleStatus.sessionReportedCount, 1, 'Same song must count as 1 track')
    assert.equal(hubBeforeCatchup.scrobbleStatus.sessionReportedSeconds, 46)
    assert.equal(hubBeforeCatchup.listeningReport.todayListenSeconds, 46)

    // Once Tencent's `todayLT` cache catches up to 46s, `reconcileTodaySeconds` must absorb it without double-counting
    serverTodayLT = 46
    const hubAfterCatchup = await harness1.core.invokeAction('hub.refreshReport', {})
    assert.equal(hubAfterCatchup.listeningReport.todayListenSeconds, 46, 'Must not double-count once todayLT catches up')

    assert.ok(harness1.storageMap.has('tx.recentPlays.v1'), 'Recent plays must be persisted in ctx.storage')
    savedStorageEntries = [...harness1.storageMap.entries()]
  } finally {
    await harness1.dispose()
  }

  // 6. Boot a brand-new plugin harness (simulating CeruMusic desktop restart) with `GetRecentPlayList` returning `[]`
  const harness2 = await createPluginHarness(
    code,
    { syncListeningHistory: true },
    {
      simulateElectronJsonIpc: true,
      initialAccountConnection: { connectionId: 'conn-real-1', expired: false },
      initialStorage: savedStorageEntries,
      serviceOverrides,
      httpHandler: makeMockHttpHandler(),
    },
  )
  try {
    const hubAfterRestart = await harness2.core.invokeAction('hub.refreshReport', {})
    assert.equal(
      hubAfterRestart.listeningReport.recentTracks[0]?.id,
      '0039MnYb0qxYhV',
      'Persisted recent tracks in tx.recentPlays.v1 must survive CeruMusic restart',
    )

    const historyAfterRestart = await harness2.sandbox.invoke(
      'account',
      'tx',
      'history.list',
      [{ account: { id: 'conn-real-1', credential: { id: 'cred-real-u-y-qq' } }, request: { limit: 20 } }],
      new AbortController().signal,
      'op-restart-history',
    )
    assertContentPage(historyAfterRestart)
    assert.equal(historyAfterRestart.items[0]?.ref.id, '0039MnYb0qxYhV')
  } finally {
    await harness2.dispose()
  }
})

test('9. v1.0.2 UX actions: foreground hub.poll, 90s SWR playlist prefetch/detail/host cache sharing, optimistic sub-page fetchers & track.likeQq invalidation', async () => {
  const code = await readFile(ARTIFACT_PATH, 'utf8')

  let serverFavCount = 1
  let serverPlaylistCount = 1
  let serverTodayLT = 15
  let diss7707261125Calls = 0
  let dir201Calls = 0
  let profileDetailCalls = 0
  let artistDetailBatchCalls = 0
  let albumDetailBatchCalls = 0
  let likeWriteCount = 0

  const sessionRecord = {
    connectionId: 'conn-ux-9',
    credentialId: 'cred-ux-9',
    uin: '1009988',
    encryptUin: 'oK65oK4599',
    musickey: 'Q_H_L_63uxTestSessionKey',
    loginType: 2,
    musickeyCreateTime: Math.floor(Date.now() / 1000) - 60,
    keyExpiresIn: 259200,
    nickname: 'UX测试用户',
    vipLevel: 'VIP',
    cookieOverridden: false,
    updatedAt: Date.now(),
  }

  const song1Raw = {
    id: 97773,
    mid: '0039MnYb0qxYhV',
    name: '晴天',
    title: '晴天',
    type: 0,
    interval: 269,
    singer: [{ id: 4558, mid: '0025NhlN2yWrP4', name: '周杰伦' }],
    album: { id: 8220, mid: '000MkMni19ClKG', name: '叶惠美' },
  }
  const song2Raw = {
    id: 97774,
    mid: '004Z8Ihr0JIu5s',
    name: '七里香',
    title: '七里香',
    type: 0,
    interval: 299,
    singer: [{ id: 4558, mid: '0025NhlN2yWrP4', name: '周杰伦' }],
    album: { id: 8221, mid: '003RMaRI1iFoYd', name: '七里香' },
  }

  const httpHandler = async (req) => {
    if (!req.url.includes('u.y.qq.com/cgi-bin/music')) return null
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body
    const reqKeys = Object.keys(body || {}).filter((k) => k.startsWith('req_'))
    if (!reqKeys.length) return null

    // Multi-RPC batch call (artist detail / album detail / write)
    if (reqKeys.length > 1 || body?.req_0?.module === 'music.musicasset.PlaylistDetailWrite') {
      const responseObj = { code: 0 }
      const firstMod = body?.req_0?.module
      if (firstMod === 'music.musichallSinger.SingerInfoInter') artistDetailBatchCalls += 1
      if (firstMod === 'music.musichallAlbum.AlbumInfoServer') albumDetailBatchCalls += 1

      for (const k of reqKeys) {
        const sub = body[k]
        if (sub.module === 'music.musichallSinger.SingerInfoInter' && sub.method === 'GetSingerDetail') {
          responseObj[k] = {
            code: 0,
            data: {
              singer_list: [
                {
                  basic_info: { singer_id: 4558, name: '周杰伦' },
                  ex_info: { desc: '华语创作歌手' },
                  pic: { pic: 'https://y.gtimg.cn/music/photo_new/T001R300x300M0000025NhlN2yWrP4.jpg' },
                },
              ],
            },
          }
        } else if (sub.module === 'musichall.song_list_server' && sub.method === 'GetSingerSongList') {
          responseObj[k] = {
            code: 0,
            data: { totalNum: 2, songList: [{ songInfo: song1Raw }, { songInfo: song2Raw }] },
          }
        } else if (sub.module === 'music.musichallAlbum.AlbumListServer' && sub.method === 'GetAlbumList') {
          responseObj[k] = {
            code: 0,
            data: {
              total: 1,
              albumList: [
                {
                  albumID: 8220,
                  albumMID: '000MkMni19ClKG',
                  albumName: '叶惠美',
                  singerName: '周杰伦',
                  singerMID: '0025NhlN2yWrP4',
                  publishDate: '2003-07-31',
                },
              ],
            },
          }
        } else if (sub.module === 'music.musichallAlbum.AlbumInfoServer' && sub.method === 'GetAlbumDetail') {
          responseObj[k] = {
            code: 0,
            data: {
              basicInfo: {
                albumID: 8220,
                albumMid: '000MkMni19ClKG',
                albumName: '叶惠美',
                publishDate: '2003-07-31',
                desc: '经典专辑叶惠美',
              },
              singer: { singerList: [{ mid: '0025NhlN2yWrP4', name: '周杰伦' }] },
            },
          }
        } else if (sub.module === 'music.musichallAlbum.AlbumSongList' && sub.method === 'GetAlbumSongList') {
          responseObj[k] = {
            code: 0,
            data: { totalNum: 1, songList: [{ songInfo: song1Raw }] },
          }
        } else if (sub.module === 'music.musicasset.PlaylistDetailWrite' && sub.method === 'AddSonglist') {
          likeWriteCount += 1
          assert.equal(sub.param?.dirId, 201)
          responseObj[k] = { code: 0, data: { retCode: 0 } }
        }
      }
      return { status: 200, headers: {}, body: responseObj }
    }

    const sub = body.req_0
    const mod = sub?.module
    const method = sub?.method

    if (mod === 'music.musicasset.PlaylistBaseRead' && method === 'GetPlaylistByUin') {
      return {
        status: 200,
        headers: {},
        body: {
          code: 0,
          req_0: {
            code: 0,
            data: {
              v_playlist: [
                { dirId: 201, tid: 201, dirName: '我喜欢', songNum: serverFavCount },
                { dirId: 2, tid: 7707261125, dirName: '测试云歌单', songNum: serverPlaylistCount },
              ],
            },
          },
        },
      }
    }
    if (mod === 'music.musicasset.PlaylistFavRead' && method === 'CgiGetPlaylistFavInfo') {
      return { status: 200, headers: {}, body: { code: 0, req_0: { code: 0, data: { v_playlist: [] } } } }
    }
    if (mod === 'music.srfDissInfo.DissInfo' && method === 'CgiGetDiss') {
      if (Number(sub?.param?.dirid) === 201 || Number(sub?.param?.disstid) === 201) {
        dir201Calls += 1
        return {
          status: 200,
          headers: {},
          body: {
            code: 0,
            req_0: {
              code: 0,
              data: {
                dirinfo: { title: '我喜欢', dirid: 201, songnum: serverFavCount },
                total_song_num: serverFavCount,
                hasmore: 0,
                songlist: [song1Raw],
              },
            },
          },
        }
      }
      diss7707261125Calls += 1
      return {
        status: 200,
        headers: {},
        body: {
          code: 0,
          req_0: {
            code: 0,
            data: {
              dirinfo: {
                title: '测试云歌单',
                songnum: 2,
                creator: { nick: 'UX测试用户' },
                desc: 'SWR cache test playlist',
              },
              total_song_num: 2,
              hasmore: 0,
              songlist: [song1Raw, song2Raw],
            },
          },
        },
      }
    }
    if (mod === 'music.soundPower.SoundPowerSvr' && method === 'QueryLevelDetailPage') {
      return {
        status: 200,
        headers: {},
        body: {
          code: 0,
          req_0: {
            code: 0,
            data: {
              todayLT: serverTodayLT,
              medalNum: 3,
              powerInfo: { level: 4, name: 'S4', value: 2200, nextValue: 3000 },
            },
          },
        },
      }
    }
    if (mod === 'music.individuation.ListenReportSvr' && method === 'GetListenReportHome') {
      return {
        status: 200,
        headers: {},
        body: {
          code: 0,
          req_0: {
            code: 0,
            data: { reportDate: '20261218', consecutiveDays: 5, totalDays: 100, listenTime: { durationchart: [] } },
          },
        },
      }
    }
    if (mod === 'music.individuation.ListenReportSvr' && method === 'GetOverview') {
      return { status: 200, headers: {}, body: { code: 0, req_0: { code: 0, data: {} } } }
    }
    if (mod === 'music.musichallSong.RecentPlayList' && method === 'GetRecentPlayList') {
      return { status: 200, headers: {}, body: { code: 0, req_0: { code: 0, data: { songlist: [song1Raw] } } } }
    }
    if (mod === 'music.individuation.UserMusicProfileSvr' && method === 'GetUserMusicProfileList') {
      return {
        status: 200,
        headers: {},
        body: {
          code: 0,
          req_0: {
            code: 0,
            data: {
              rows: [
                {
                  title: '时段听歌档案',
                  cards: [
                    {
                      cmd: 42,
                      title: '晨起你的最爱',
                      subTitle: '早间热播',
                      idList: [97773],
                      cover: 'https://example.com/morning.jpg',
                    },
                  ],
                },
              ],
            },
          },
        },
      }
    }
    if (mod === 'music.individuation.UserMusicProfileSvr' && method === 'GetUserMusicProfileDetail') {
      profileDetailCalls += 1
      return {
        status: 200,
        headers: {},
        body: {
          code: 0,
          req_0: {
            code: 0,
            data: { title: '晨起你的最爱', subTitle: '早间热播', tracks: [song1Raw] },
          },
        },
      }
    }
    return null
  }

  const harness = await createPluginHarness(
    code,
    {},
    {
      simulateElectronJsonIpc: true,
      initialAccountConnection: { connectionId: 'conn-ux-9', expired: false },
      initialStorage: [['tx.sessions.v1', { list: [sessionRecord] }]],
      serviceOverrides: {
        'credentials.get': async (data) =>
          data?.connectionId === 'conn-ux-9' ? { kind: 'credential', id: 'cred-ux-9' } : null,
      },
      httpHandler,
    },
  )

  try {
    // A. `hub.poll({ tab: 'library' })` picks up updated remote playlist track counts
    const initHub = await harness.core.invokeAction('hub.state', { activeTab: 'library' })
    assert.equal(initHub.qqPlaylists.find((p) => p.id === '7707261125')?.trackCount, 1)
    serverPlaylistCount = 2
    const polledLib = await harness.core.invokeAction('hub.poll', { tab: 'library' })
    assert.equal(polledLib.qqPlaylists.find((p) => p.id === '7707261125')?.trackCount, 2)
    assert.equal(harness.viewStates.get('hub')?.qqPlaylists?.find((p) => p.id === '7707261125')?.trackCount, 2)

    // B. `hub.poll({ tab: 'report' })` updates `listeningReport` while preserving `activeProfileDetail`
    await harness.core.invokeAction('hub.refreshReport', {})
    await harness.core.invokeAction('hub.loadProfileCard', { cardId: '0:0:42' })
    serverTodayLT = 75
    const polledReport = await harness.core.invokeAction('hub.poll', { tab: 'report' })
    assert.equal(polledReport.listeningReport.todayListenSeconds, 75)
    assert.equal(polledReport.listeningReport.activeProfileDetail?.cardId, '0:0:42')

    // C. 90s SWR playlist cache shared across `playlist.prefetch` -> `hub.fetchPlaylistTracks` -> `playlists.get` -> `playlist.play`
    const prefetchRes = await harness.core.invokeAction('playlist.prefetch', { id: '7707261125' })
    assert.equal(prefetchRes.ok, true)
    assert.equal(diss7707261125Calls, 1)

    const modalPl = await harness.core.invokeAction('hub.fetchPlaylistTracks', { id: '7707261125' })
    assert.equal(modalPl.tracks.length, 2)
    assert.equal(diss7707261125Calls, 1, 'hub.fetchPlaylistTracks must reuse prefetched SWR cache')

    const hostPl = await harness.core.invokeProvider('tx', 'playlists.get', [
      { pluginId: 'ceru.qq-account', providerId: 'tx', kind: 'playlist', id: '7707261125' },
    ])
    assertContentPage(hostPl)
    assert.equal(hostPl.items.length, 2)
    assert.equal('hubTracks' in hostPl, false, 'playlists.get must omit internal hubTracks field')
    assert.equal(diss7707261125Calls, 1, 'host playlists.get must reuse prefetched SWR cache')

    const playPlRes = await harness.core.invokeAction('playlist.play', { id: '7707261125' })
    assert.equal(playPlRes.ok, true)
    assert.equal(playPlRes.count, 2)
    assert.equal(diss7707261125Calls, 1, 'playlist.play must reuse cached playlist first page')
    assert.equal(harness.getQueue().length, 2)

    // D. `track.likeQq` mutates QQ "我喜欢" and invalidates `'dir:201'` SWR cache
    await harness.core.invokeAction('hub.fetchPlaylistTracks', { id: 'dir:201', dirId: 201, isFavoriteDir: true })
    assert.equal(dir201Calls, 1)
    const likeRes = await harness.core.invokeAction('track.likeQq', {
      songMid: '0039MnYb0qxYhV',
      liked: true,
      songId: 97773,
    })
    assert.equal(likeRes.ok, true)
    assert.equal(likeWriteCount, 1)
    await harness.core.invokeAction('hub.fetchPlaylistTracks', { id: 'dir:201', dirId: 201, isFavoriteDir: true })
    assert.equal(dir201Calls, 2, 'track.likeQq must invalidate dir:201 first-page SWR cache')

    // E. Fast non-blocking sub-page fetchers (`fetchArtistDetail`, `fetchAlbumDetail`, `fetchProfileCard`) + caches
    const art1 = await harness.core.invokeAction('hub.fetchArtistDetail', { singerMid: '0025NhlN2yWrP4', limit: 30 })
    const art2 = await harness.core.invokeAction('hub.fetchArtistDetail', { singerMid: '0025NhlN2yWrP4', limit: 30 })
    assert.equal(art1.artist.name, '周杰伦')
    assert.equal(art2.topTracks.length, 2)
    assert.equal(artistDetailBatchCalls, 1, 'getArtistDetail must use 300s cache on repeated open')

    const alb1 = await harness.core.invokeAction('hub.fetchAlbumDetail', { albumMid: '000MkMni19ClKG' })
    const alb2 = await harness.core.invokeAction('hub.fetchAlbumDetail', { albumMid: '000MkMni19ClKG' })
    assert.equal(alb1.album.title, '叶惠美')
    assert.equal(alb2.tracks.length, 1)
    assert.equal(albumDetailBatchCalls, 1, 'getAlbumDetail must use 300s cache on repeated open')

    const beforeProfileCalls = profileDetailCalls
    const card1 = await harness.core.invokeAction('hub.fetchProfileCard', { cardId: '0:0:42' })
    const card2 = await harness.core.invokeAction('hub.fetchProfileCard', { cardId: '0:0:42' })
    assert.equal(card1.title, '晨起你的最爱')
    assert.equal(card2.tracks.length, 1)
    assert.equal(profileDetailCalls - beforeProfileCalls, 1, 'hub.fetchProfileCard must use 60s per-UIN cache')

    // F. `hub.open` with `pendingExploreTarget` populates Hub view state for 0ms client push
    await harness.core.invokeAction('hub.open', {
      tab: 'explore',
      pendingExploreTarget: { kind: 'artist', mid: '0025NhlN2yWrP4', name: '周杰伦' },
    })
    const openedState = harness.viewStates.get('hub')
    assert.equal(openedState?.activeTab, 'explore')
    assert.equal(openedState?.pendingExploreTarget?.kind, 'artist')
    assert.equal(openedState?.pendingExploreTarget?.mid, '0025NhlN2yWrP4')
    assert.ok(typeof openedState?.pendingExploreTarget?.seq === 'number' && openedState.pendingExploreTarget.seq > 0)
  } finally {
    await harness.dispose()
  }
})

test('10. v1.0.6 Regression: Proactive & Reactive Token Renewal, Irrecoverable Expiry Auto-Relogin Modal, Legacy Host boundPlatformId, Permission Toast & Native Toast UI', async () => {
  const code = await readFile(ARTIFACT_PATH, 'utf8')

  // 10A. Verify source views have ZERO inline toast bars (`am-toast-bar` / `miniToast` / `localError`)
  // and include ShadowRoot `contain: inline-size` + `IntersectionObserver` infinite scroll!
  const [hubVue, discoverVue, loginVue, baseCss] = await Promise.all([
    readFile(join(__dirname, '../src/views/MusicHubDrawer.vue'), 'utf8'),
    readFile(join(__dirname, '../src/views/DiscoverRecommendView.vue'), 'utf8'),
    readFile(join(__dirname, '../src/views/LoginModal.vue'), 'utf8'),
    readFile(join(__dirname, '../src/styles/apple-shadcn.css'), 'utf8'),
  ])
  assert.doesNotMatch(hubVue, /am-toast-bar/, 'MusicHubDrawer must not use inline am-toast-bar')
  assert.doesNotMatch(discoverVue, /miniToast/, 'DiscoverRecommendView must not use inline miniToast')
  assert.doesNotMatch(loginVue, /localError/, 'LoginModal must not use inline localError')
  assert.match(hubVue, /IntersectionObserver/, 'MusicHubDrawer must auto-load playlist tracks on scroll')
  assert.match(baseCss, /contain:\s*inline-size/, 'ShadowRoot :host and .am-viewport must contain inline-size')
  assert.match(code, /IntersectionObserver/)
  assert.match(code, /checkAutoLoadMore/)

  // 10B. Proactive 12h Token Renewal + Reactive Renewal on previously-swallowed `GetPlaylistByUin` `code=1000`
  // + Irrecoverable `refresh_key` expiry -> auto-open `login` modal + warning toast + in-place standalone relogin recovery!
  let loginRefreshCalls = 0
  let forceRefreshFail = false
  let playlistCallsWithKey = []

  const staleSession = {
    connectionId: 'conn-106-main',
    credentialId: 'cred-106-main',
    boundPlatformId: '20268888#conn-106',
    uin: '20268888',
    encryptUin: 'oK6kTestEuin',
    musickey: 'Q_H_L_OLD_STALE_KEY',
    refreshKey: 'RK_VALID_123',
    refreshToken: 'RT_VALID_456',
    openid: 'OPENID_789',
    loginType: 2,
    // 13 hours old (> 12h proactive refresh threshold!)
    musickeyCreateTime: Math.floor(Date.now() / 1000) - 13 * 3600,
    keyExpiresIn: 259200,
    nickname: '澜音续期测试号',
    vipLevel: 'SVIP',
    cookieOverridden: false,
    updatedAt: Date.now() - 13 * 3600 * 1000,
  }

  const harness = await createPluginHarness(
    code,
    {},
    {
      initialAccountConnection: { connectionId: 'conn-106-main', expired: false },
      initialVault: [['conn-106-main', { kind: 'credential', id: 'cred-106-main' }]],
      initialStorage: [['tx.sessions.v1', { list: [staleSession] }]],
      httpHandler: async (req) => {
        if (req.url === 'https://ssl.ptlogin2.qq.com/ptqrshow') {
          return {
            status: 200,
            headers: { 'set-cookie': 'qrsig=MOCK_QRSIG_106; Path=/;' },
            body: new Uint8Array(64).fill(1).buffer,
          }
        }
        if (req.url.includes('u.y.qq.com/cgi-bin/music')) {
          const parsed = typeof req.body === 'string' ? JSON.parse(req.body) : req.body
          const mod = parsed?.req_0?.module
          const method = parsed?.req_0?.method
          const cookieHdr = String(req.headers?.Cookie || '')

          if (mod === 'music.login.LoginServer' && method === 'Login') {
            loginRefreshCalls++
            assert.equal(req.credential, undefined, 'Token renewal must NOT attach stale Vault credential')
            assert.equal(typeof parsed?.comm?.ct, 'number', 'Android comm.ct must be numeric')
            assert.equal(typeof parsed?.comm?.tmeLoginType, 'number', 'comm.tmeLoginType must be numeric')
            if (forceRefreshFail) {
              return {
                status: 200,
                headers: {},
                body: { code: 0, req_0: { code: 20277, data: {} } },
              }
            }
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: {
                  code: 0,
                  data: {
                    str_musicid: '20268888',
                    musickey: `Q_H_L_REFRESHED_KEY_${loginRefreshCalls}`,
                    refresh_key: `RK_ROTATED_${loginRefreshCalls}`,
                    keyExpiresIn: 259200,
                    needRefreshKeyIn: 43200,
                    musickeyCreateTime: Math.floor(Date.now() / 1000),
                  },
                },
              },
            }
          }

          if (mod === 'music.musicasset.PlaylistBaseRead' && method === 'GetPlaylistByUin') {
            playlistCallsWithKey.push(cookieHdr)
            if (cookieHdr.includes('Q_H_L_FORCE_REACTIVE_EXPIRE')) {
              return {
                status: 200,
                headers: {},
                body: { code: 0, req_0: { code: 1000, data: {} } },
              }
            }
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: {
                  code: 0,
                  data: {
                    v_playlist: [
                      { dirId: 201, tid: 9001, dirName: '我喜欢', songNum: 18 },
                      { dirId: 12, tid: 9002, dirName: '深夜歌单', songNum: 9 },
                    ],
                  },
                },
              },
            }
          }

          if (mod === 'music.musicasset.PlaylistFavRead' && method === 'CgiGetPlaylistFavInfo') {
            return {
              status: 200,
              headers: {},
              body: { code: 0, req_0: { code: 0, data: { v_list: [] } } },
            }
          }

          if (mod === 'VipLogin.VipLoginInter' && method === 'vip_login_base') {
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: {
                  code: 0,
                  data: {
                    identity: { login: 1, vip: 1, HugeVip: 1, uin: 20268888 },
                    userinfo: { uin: 20268888, vip: 1 },
                  },
                },
              },
            }
          }

          if (mod === 'music.UserInfo.userInfoServer' && method === 'GetUserBaseInfo') {
            return {
              status: 200,
              headers: {},
              body: {
                code: 0,
                req_0: {
                  code: 0,
                  data: {
                    map_userinfo: {
                      20268888: { nick: '原地重登恢复号', encrypt_uin: 'oK6kRecovered' },
                    },
                  },
                },
              },
            }
          }

          // Fallback empty 0 response for auxiliary recommend calls
          return {
            status: 200,
            headers: {},
            body: { code: 0, req_0: { code: 0, data: {} } },
          }
        }
        return null
      },
    },
  )

  try {
    // 1. Trigger `hub.state` -> 13h-old token must proactively renew via `LoginServer.Login` BEFORE calling `GetPlaylistByUin`!
    const hubAfterProactive = await harness.core.invokeAction('hub.state', { activeTab: 'library', force: true })
    assert.equal(loginRefreshCalls, 1, '13h-old token must proactively refresh before API call')
    assert.equal(hubAfterProactive.signedIn, true)
    assert.equal(hubAfterProactive.qqPlaylists.length, 2)
    assert.match(playlistCallsWithKey[0], /qm_keyst=Q_H_L_REFRESHED_KEY_1/)

    // Verify structured logs were emitted and never leak `musickey` or `refreshKey`
    const serializedLogs = JSON.stringify(harness.logs)
    assert.match(serializedLogs, /QQ音乐令牌自动续期成功/)
    assert.doesNotMatch(serializedLogs, /Q_H_L_REFRESHED_KEY_1/)
    assert.doesNotMatch(serializedLogs, /RK_ROTATED_1/)
  } finally {
    await harness.dispose()
  }

  // Dedicated harness for Reactive Renewal -> Irrecoverable Expiry Auto-Relogin Modal -> In-place Cookie Recovery
  let reactiveRefreshCount = 0
  let rejectRefresh = false
  const freshButRevokedSession = {
    ...staleSession,
    musickey: 'Q_H_L_REVOKED_ON_SERVER',
    musickeyCreateTime: Math.floor(Date.now() / 1000) - 60, // fresh timestamp so only reactive path triggers
  }

  const reactiveHttpHandler = async (req) => {
    if (req.url === 'https://ssl.ptlogin2.qq.com/ptqrshow') {
      return {
        status: 200,
        headers: { 'set-cookie': 'qrsig=MOCK_QRSIG_RELOGIN; Path=/;' },
        body: new Uint8Array(64).fill(2).buffer,
      }
    }
    if (req.url.includes('u.y.qq.com/cgi-bin/music')) {
      const parsed = typeof req.body === 'string' ? JSON.parse(req.body) : req.body
      const cookieHdr = String(req.headers?.Cookie || '')
      const out = { code: 0 }

      for (const [reqKey, item] of Object.entries(parsed || {})) {
        if (!reqKey.startsWith('req_') || !item || typeof item !== 'object') continue
        const mod = item.module
        const method = item.method

        if (mod === 'music.login.LoginServer' && method === 'Login') {
          reactiveRefreshCount++
          if (rejectRefresh) {
            out[reqKey] = { code: 20277, data: {} }
          } else {
            out[reqKey] = {
              code: 0,
              data: {
                str_musicid: '20268888',
                musickey: 'Q_H_L_REACTIVE_RECOVERED',
                refresh_key: 'RK_REACTIVE_2',
                keyExpiresIn: 259200,
                musickeyCreateTime: Math.floor(Date.now() / 1000),
              },
            }
          }
          continue
        }

        if (mod === 'music.musicasset.PlaylistBaseRead' && method === 'GetPlaylistByUin') {
          if (
            req.credential?.id === 'cred-106-revoked' ||
            cookieHdr.includes('Q_H_L_REVOKED_ON_SERVER') ||
            cookieHdr.includes('Q_H_L_BOTH_EXPIRED')
          ) {
            out[reqKey] = { code: 1000, data: {} }
          } else {
            out[reqKey] = {
              code: 0,
              data: { v_playlist: [{ dirId: 201, tid: 9001, dirName: '我喜欢', songNum: 36 }] },
            }
          }
          continue
        }

        if (mod === 'VipLogin.VipLoginInter' && method === 'vip_login_base') {
          if (cookieHdr.includes('Q_H_L_EXPIRED_PASTED_COOKIE')) {
            out[reqKey] = {
              code: 0,
              data: { identity: { login: 0, uin: 0 }, userinfo: { uin: 0 } },
            }
          } else {
            out[reqKey] = {
              code: 0,
              data: {
                identity: { login: 1, vip: 1, HugeVip: 1, uin: 20268888 },
                userinfo: { uin: 20268888, vip: 1 },
              },
            }
          }
          continue
        }

        if (
          (mod === 'userInfo.BaseUserInfoServer' && method === 'get_user_baseinfo_v2') ||
          (mod === 'music.UserInfo.userInfoServer' && method === 'GetUserBaseInfo')
        ) {
          out[reqKey] = {
            code: 0,
            data: { map_userinfo: { 20268888: { nick: '原地重登恢复号' } } },
          }
          continue
        }

        out[reqKey] = { code: 0, data: {} }
      }

      return { status: 200, headers: {}, body: out }
    }
    return null
  }

  const reactiveHarness = await createPluginHarness(
    code,
    {},
    {
      initialAccountConnection: { connectionId: 'conn-106-main', expired: false },
      initialVault: [['conn-106-main', { kind: 'credential', id: 'cred-106-revoked' }]],
      initialStorage: [['tx.sessions.v1', { list: [freshButRevokedSession] }]],
      httpHandler: reactiveHttpHandler,
    },
  )

  try {
    // 2A. `library.refresh` encounters `code=1000` on `GetPlaylistByUin` -> reactively renews via `refresh_key` and succeeds!
    const refreshedLib = await reactiveHarness.core.invokeAction('library.refresh', {})
    assert.equal(reactiveRefreshCount, 1, 'Reactive AUTH_EXPIRED must invoke refreshSession')
    assert.equal(refreshedLib.count, 1)

    // 2B. Now simulate BOTH `musickey` AND `refresh_key` expired (`code=1000` + `LoginServer code=20277`)!
    rejectRefresh = true
    const deadSession = {
      ...freshButRevokedSession,
      musickey: 'Q_H_L_BOTH_EXPIRED',
      cookieOverridden: true,
    }
    const expiryHarness = await createPluginHarness(
      code,
      {},
      {
        initialAccountConnection: { connectionId: 'conn-106-main', expired: false },
        initialVault: [['conn-106-main', { kind: 'credential', id: 'cred-106-main' }]],
        initialStorage: [['tx.sessions.v1', { list: [deadSession] }]],
        httpHandler: reactiveHttpHandler,
      },
    )

    try {
      const hubAfterExpiry = await expiryHarness.core.invokeAction('hub.state', {
        activeTab: 'library',
        force: true,
      })
      // Must NOT silently remain `signedIn: true`!
      assert.equal(hubAfterExpiry.signedIn, false, 'Expired session must exit ghost signed-in state')
      assert.equal(hubAfterExpiry.authExpired, true, 'Hub state must flag authExpired=true')
      assert.equal(
        expiryHarness.viewStates.get('recommend')?.authExpired,
        true,
        'Recommend view state must also flag authExpired=true',
      )
      assert.ok(
        expiryHarness.toasts.some((t) => t.level === 'warning' && /登录已过期/.test(t.message)),
        'Must pop native warning toast when token + refresh_key both expire',
      )
      assert.ok(
        expiryHarness.openedPages.includes('login'),
        'Must automatically pop LoginModal (openView("login")) when refresh_key also expires',
      )

      // Pasting an already-expired Cookie (`vip_login_base` returns `uin: 0`) must be rejected immediately!
      await assert.rejects(
        () =>
          expiryHarness.core.invokeAction('login.submitCookie', {
            cookie: 'uin=o20268888; qm_keyst=Q_H_L_EXPIRED_PASTED_COOKIE',
          }),
        /已失效|未登录/,
      )

      // Submitting a valid Cookie inside the auto-opened standalone `LoginModal` must recover the session in-place and close `login`!
      const reloginRes = await expiryHarness.core.invokeAction('login.submitCookie', {
        cookie: 'uin=o20268888; qm_keyst=Q_H_L_FRESH_COOKIE_999; psrf_qqrefresh_token=RT_NEW_999',
      })
      assert.equal(reloginRes.ok, true)
      assert.ok(
        expiryHarness.closedPages.includes('login'),
        'Completing standalone relogin must auto-close LoginModal',
      )
      const recoveredHub = await expiryHarness.core.invokeAction('hub.state', {
        activeTab: 'library',
        force: true,
      })
      assert.equal(recoveredHub.signedIn, true, 'Standalone relogin must restore signedIn=true in-place')
      assert.equal(recoveredHub.authExpired, false)
      assert.equal(recoveredHub.account?.nickname, '原地重登恢复号')
      assert.equal(recoveredHub.qqPlaylists[0]?.trackCount, 36)
    } finally {
      await expiryHarness.dispose()
    }
  } finally {
    await reactiveHarness.dispose()
  }

  // 10C. Denied `tx.credential` permission must emit clear Chinese permission guidance toast and NEVER bypass via session Cookie!
  const deniedHarness = await createPluginHarness(
    code,
    {},
    {
      initialAccountConnection: { connectionId: 'conn-denied-1', expired: false },
      initialStorage: [
        [
          'tx.sessions.v1',
          {
            list: [
              {
                ...staleSession,
                connectionId: 'conn-denied-1',
                musickeyCreateTime: Math.floor(Date.now() / 1000) - 30,
                cookieOverridden: true,
              },
            ],
          },
        ],
      ],
      serviceOverrides: {
        'permissions.query': async (data) => {
          const key = data?.key?.key ?? data?.key
          if (key === 'tx.credential') return { status: 'denied' }
          return { status: 'granted' }
        },
        'permissions.request': async (data) => {
          const key = data?.key?.key ?? data?.key
          if (key === 'tx.credential') return { status: 'denied' }
          return { status: 'granted' }
        },
      },
      httpHandler: reactiveHttpHandler,
    },
  )

  try {
    await assert.rejects(
      () => deniedHarness.core.invokeAction('library.refresh', {}),
      /未开启「账号(?:登录)?凭据」权限/,
    )
    assert.ok(
      deniedHarness.toasts.some(
        (t) => t.level === 'warning' && /设置 → 插件管理 → QQ音乐 → 权限管理/.test(t.message),
      ),
      'Denied tx.credential must emit actionable Chinese permission toast',
    )

    // Cold-startup `validate()` with ungranted/denied permissions must NOT destroy saved login (`{ valid: true }`)
    const startupValidate = await deniedHarness.sandbox.invoke(
      'account',
      'tx',
      'validate',
      [{ id: 'conn-denied-1', credential: { kind: 'credential', id: 'cred-1' } }],
      new AbortController().signal,
      'op-startup-validate',
    )
    assert.deepEqual(startupValidate, { valid: true })
  } finally {
    await deniedHarness.dispose()
  }

  // 10D. Un-updated legacy CeruMusic 2.8.0 host re-login collision workaround (`boundPlatformId` scoping)
  const legacyHarness = await createPluginHarness(
    code,
    {},
    {
      // Simulate dead old connection `conn-dead-old` whose Vault credential is gone (`null`), while user adds new `conn-fresh-new` for same UIN `20268888`
      initialStorage: [
        [
          'tx.sessions.v1',
          {
            list: [
              {
                ...staleSession,
                connectionId: 'conn-dead-old',
                boundPlatformId: '20268888',
                musickeyCreateTime: Math.floor(Date.now() / 1000) - 30,
              },
            ],
          },
        ],
      ],
      initialVault: [['conn-fresh-new', { kind: 'credential', id: 'cred-fresh-new' }]],
      httpHandler: reactiveHttpHandler,
    },
  )

  try {
    const profile1 = await legacyHarness.sandbox.invoke(
      'account',
      'tx',
      'profile',
      [{ id: 'conn-fresh-new', credential: { kind: 'credential', id: 'cred-fresh-new' } }],
      new AbortController().signal,
      'op-bind-fresh',
    )
    assert.match(
      profile1.id,
      /^20268888#conn-fre$/,
      'Fresh connectionId must scope profile.id as <uin>#<connPrefix> so legacy host never throws platformId collision',
    )
    // Renewing the SAME `conn-fresh-new` (`renew:<id>`) must preserve the exact same `profile.id`!
    const profileRenew = await legacyHarness.sandbox.invoke(
      'account',
      'tx',
      'profile',
      [{ id: 'conn-fresh-new', credential: { kind: 'credential', id: 'cred-fresh-new' } }],
      new AbortController().signal,
      'op-bind-renew',
    )
    assert.equal(profileRenew.id, profile1.id, 'renew:<id> must preserve boundPlatformId verbatim')
  } finally {
    await legacyHarness.dispose()
  }
})

test('11. v1.0.7 Regression: Anti-False-Drop Auth Survival (Post-Renewal Sub-RPC 1000, Proactive Liveness Fallback, Cookie-Only Sub-RPC Survival, WeChat Liveness & Mobile Responsive CSS)', async () => {
  const code = await readFile(ARTIFACT_PATH, 'utf8')

  // 11A. Verify mobile responsive contract across styles and components
  const [baseCss, hubVue, tabsVue, ctxMenuVue] = await Promise.all([
    readFile(join(__dirname, '../src/styles/apple-shadcn.css'), 'utf8'),
    readFile(join(__dirname, '../src/views/MusicHubDrawer.vue'), 'utf8'),
    readFile(join(__dirname, '../src/components/ui/UiTabs.vue'), 'utf8'),
    readFile(join(__dirname, '../src/components/ui/UiContextMenu.vue'), 'utf8'),
  ])
  assert.match(baseCss, /margin-left:\s*0;\s*margin-right:\s*0/, 'Mobile must reset -2rem home-bleed margin')
  assert.match(hubVue, /isMobileLayout/, 'MusicHubDrawer must track container width via ResizeObserver')
  assert.match(hubVue, /am-hub-top-row/, 'MusicHubDrawer must use compact 2-row mobile sticky header')
  assert.match(tabsVue, /\.ui-tabs\.block/, 'UiTabs must support equal-flex block mode on mobile')
  assert.match(ctxMenuVue, /safe-area-inset-bottom/, 'UiContextMenu must render safe-area bottom action sheet on mobile')

  // 11B. Scenario 1: `refreshSession` SUCCEEDS, but a restricted downstream sub-RPC still returns `code=1000`
  // (`withAuthRetry` try-catch scoping bug fix) + Listening Report partial `1000` degradation
  let loginRenewCalls = 0
  const qrSession = {
    connectionId: 'conn-107-qr',
    credentialId: 'cred-107-qr',
    boundPlatformId: '30309999#conn-107',
    uin: '30309999',
    musickey: 'W_X_VALID_WECHAT_KEY_1',
    refreshKey: 'RK_WX_107',
    refreshToken: 'RT_WX_107',
    openid: 'WX_OPENID_107',
    loginType: 1,
    musickeyCreateTime: Math.floor(Date.now() / 1000) - 120,
    keyExpiresIn: 259200,
    nickname: '微信音乐迷',
    vipLevel: 'SVIP',
    cookieOverridden: false,
    updatedAt: Date.now(),
  }

  let alwaysFailProfileDetail1000 = true
  let failProactiveRefreshWith20272 = false

  const survivalHarness = await createPluginHarness(
    code,
    {},
    {
      initialAccountConnection: { connectionId: 'conn-107-qr', expired: false },
      initialVault: [['conn-107-qr', { kind: 'credential', id: 'cred-107-qr' }]],
      initialStorage: [['tx.sessions.v1', { list: [qrSession] }]],
      httpHandler: async (req) => {
        if (!req.url.includes('u.y.qq.com/cgi-bin/music')) return null
        const parsed = typeof req.body === 'string' ? JSON.parse(req.body) : req.body
        const cookieHdr = String(req.headers?.Cookie || '')
        if (loginRenewCalls > 0) {
          // Once `refreshSession` has rotated `musickey`, stale Vault credential must NEVER shadow the rotated key!
          assert.equal(req.credential, undefined, 'Rotated session must send live Cookie instead of frozen Vault credential')
          assert.match(cookieHdr, /qm_keyst=W_X_RENEWED_KEY_/)
        }

        const out = { code: 0 }
        for (const [reqKey, item] of Object.entries(parsed || {})) {
          if (!reqKey.startsWith('req_') || !item || typeof item !== 'object') continue
          const { module: mod, method } = item

          if (mod === 'music.login.LoginServer' && method === 'Login') {
            loginRenewCalls++
            if (failProactiveRefreshWith20272) {
              out[reqKey] = { code: 20272, data: {} }
            } else {
              out[reqKey] = {
                code: 0,
                data: {
                  str_musicid: '30309999',
                  musickey: `W_X_RENEWED_KEY_${loginRenewCalls}`,
                  refresh_key: `RK_WX_ROTATED_${loginRenewCalls}`,
                  loginType: 1,
                  keyExpiresIn: 259200,
                  musickeyCreateTime: Math.floor(Date.now() / 1000),
                },
              }
            }
            continue
          }

          if (mod === 'music.UserInfo.userInfoServer' && method === 'GetLoginUserInfo') {
            out[reqKey] = {
              code: 0,
              data: { info: { nick: '微信音乐迷', logo: '' } },
            }
            continue
          }

          // Simulate WeChat `vip_login_base` returning `identity.login = 1` with omitted `userinfo.uin`
          if (mod === 'VipLogin.VipLoginInter' && method === 'vip_login_base') {
            out[reqKey] = {
              code: 0,
              data: { identity: { login: 1, vip: 1, HugeVip: 1 }, userinfo: { vip: 1 } },
            }
            continue
          }

          // Simulate `UserMusicProfileSvr` returning `code: 1000` even for valid renewed sessions!
          if (mod === 'music.individuation.UserMusicProfileSvr') {
            if (alwaysFailProfileDetail1000) {
              out[reqKey] = { code: 1000, data: {} }
              continue
            }
          }

          if (mod === 'music.soundPower.SoundPowerSvr' && method === 'QueryLevelDetailPage') {
            out[reqKey] = {
              code: 0,
              data: { todayLT: 1860, powerInfo: { name: 'S6', value: 820 } },
            }
            continue
          }

          if (mod === 'music.musichallSong.RecentPlayList' && method === 'GetRecentPlayList') {
            out[reqKey] = { code: 0, data: { songlist: [] } }
            continue
          }

          if (mod === 'music.musicasset.PlaylistBaseRead' && method === 'GetPlaylistByUin') {
            out[reqKey] = {
              code: 0,
              data: { v_playlist: [{ dirId: 201, tid: 9101, dirName: '我喜欢', songNum: 22 }] },
            }
            continue
          }

          // Simulate `CgiGetPlaylistFavInfo` returning `1000` due to missing `encryptUin` while `GetPlaylistByUin` succeeded
          if (mod === 'music.musicasset.PlaylistFavRead' && method === 'CgiGetPlaylistFavInfo') {
            out[reqKey] = { code: 1000, data: {} }
            continue
          }

          out[reqKey] = { code: 0, data: {} }
        }
        return { status: 200, headers: {}, body: out }
      },
    },
  )

  try {
    // 1. `validate` on WeChat session where `vip_login_base` omits `userinfo.uin` must pass and NOT expire!
    const validRes = await survivalHarness.sandbox.invoke(
      'account',
      'tx',
      'validate',
      [{ id: 'conn-107-qr', credential: { kind: 'credential', id: 'cred-107-qr' } }],
      new AbortController().signal,
      'op-validate-wx',
    )
    assert.deepEqual(validRes, { valid: true })

    // 2. `hub.state` on `library` tab with `CgiGetPlaylistFavInfo` returning `1000` + `report` tab with `UserMusicProfileSvr` returning `1000`
    // must degrade gracefully WITHOUT triggering reactive logout!
    const hubReport = await survivalHarness.core.invokeAction('hub.state', {
      activeTab: 'report',
      force: true,
    })
    assert.equal(hubReport.signedIn, true, 'Partial sub-service 1000 must not drop valid login')
    assert.equal(hubReport.authExpired, false)
    assert.equal(hubReport.listeningReport?.todayListenSeconds, 1860)
    assert.equal(hubReport.qqPlaylists[0]?.trackCount, 22)

    // 3. Direct call to `hub.fetchProfileCard` hits `UserMusicProfileSvr.GetUserMusicProfileDetail` (`code=1000`),
    // triggers `refreshSession` (succeeds!), retries `GetUserMusicProfileDetail` (still `code=1000`).
    // Must reject the card call WITHOUT marking the freshly renewed session expired!
    await assert.rejects(() =>
      survivalHarness.core.invokeAction('hub.fetchProfileCard', {
        cardId: '0:0:99',
        card: { id: '0:0:99', cmd: 99, tjReport: '', title: '受限榜单', subtitle: '' },
      }),
    )
    assert.equal(loginRenewCalls, 1, 'Must attempt reactive refresh once')
    const hubAfterSubFail = await survivalHarness.core.invokeAction('hub.state', {
      activeTab: 'library',
      force: true,
    })
    assert.equal(
      hubAfterSubFail.signedIn,
      true,
      'Freshly renewed session must SURVIVE even when retried sub-RPC still returns code=1000',
    )
    assert.equal(hubAfterSubFail.authExpired, false)
    assert.equal(survivalHarness.openedPages.includes('login'), false)
  } finally {
    await survivalHarness.dispose()
  }

  // 11C. Scenario 2: Proactive 8h renewal fails (`20272`), AND pure Cookie session (`no refreshKey`) hits sub-RPC `1000`,
  // while `GetLoginUserInfo` confirms `musickey` itself is still alive -> BOTH must preserve `signedIn: true`!
  failProactiveRefreshWith20272 = true
  const cookieWithIncompleteRefreshSession = {
    ...qrSession,
    connectionId: 'conn-107-cookie',
    musickey: 'W_X_COOKIE_STILL_ALIVE_72H',
    refreshKey: '', // Pure Cookie session without refresh_key
    musickeyCreateTime: Math.floor(Date.now() / 1000) - 10 * 3600,
  }

  const cookieSurvivalHarness = await createPluginHarness(
    code,
    {},
    {
      initialAccountConnection: { connectionId: 'conn-107-cookie', expired: false },
      initialVault: [['conn-107-cookie', { kind: 'credential', id: 'cred-107-cookie' }]],
      initialStorage: [['tx.sessions.v1', { list: [cookieWithIncompleteRefreshSession] }]],
      httpHandler: async (req) => {
        if (!req.url.includes('u.y.qq.com/cgi-bin/music')) return null
        const parsed = typeof req.body === 'string' ? JSON.parse(req.body) : req.body
        const out = { code: 0 }
        for (const [reqKey, item] of Object.entries(parsed || {})) {
          if (!reqKey.startsWith('req_') || !item || typeof item !== 'object') continue
          if (item.module === 'music.individuation.UserMusicProfileSvr') {
            out[reqKey] = { code: 1000, data: {} }
          } else if (item.module === 'music.UserInfo.userInfoServer' && item.method === 'GetLoginUserInfo') {
            out[reqKey] = { code: 0, data: { info: { nick: '纯Cookie存活用户' } } }
          } else if (item.module === 'music.musicasset.PlaylistBaseRead') {
            out[reqKey] = {
              code: 0,
              data: { v_playlist: [{ dirId: 201, tid: 9201, dirName: '我喜欢', songNum: 64 }] },
            }
          } else {
            out[reqKey] = { code: 0, data: {} }
          }
        }
        return { status: 200, headers: {}, body: out }
      },
    },
  )

  try {
    await assert.rejects(() =>
      cookieSurvivalHarness.core.invokeAction('hub.fetchProfileCard', {
        cardId: '0:0:88',
        card: { id: '0:0:88', cmd: 88, tjReport: '', title: '受限档案', subtitle: '' },
      }),
    )
    const cookieHub = await cookieSurvivalHarness.core.invokeAction('hub.state', {
      activeTab: 'library',
      force: true,
    })
    assert.equal(cookieHub.signedIn, true, 'Live pure-Cookie session must survive non-core sub-RPC 1000')
    assert.equal(cookieHub.authExpired, false)
    assert.equal(cookieHub.qqPlaylists[0]?.trackCount, 64)
    assert.equal(cookieSurvivalHarness.openedPages.includes('login'), false)
  } finally {
    await cookieSurvivalHarness.dispose()
  }
})





