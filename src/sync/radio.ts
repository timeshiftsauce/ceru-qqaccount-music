import type {
  ContentEntity,
  OperationContext,
  PluginContext,
  ResourceRef,
} from '@shiqianjiang/ceru-plugin-sdk'
import { PERMISSION_KEYS, PROVIDER_ID } from '../constants.js'
import type { RadioSnapshot } from '../types.js'
import type { QqAuthManager } from '../api/auth.js'
import type { QqCatalogApi } from '../api/catalog.js'
import type { QqMusicClient } from '../api/client.js'
import { toMusicTrack } from '../api/normalizer.js'
import type { QqRecommendService } from '../api/recommend.js'

interface SavedQueueSnapshot {
  items: ContentEntity[]
  currentTrackRef?: ResourceRef
}

export class QqRadioController {
  private active = false
  private mode: 'guess' | 'current' = 'guess'
  private batchCount = 0
  private totalAppended = 0
  private seedTitle: string | undefined
  private seedSongIds: number[] = []
  private seenMids = new Set<string>()
  private radioTrackMids = new Set<string>()
  private savedQueue: SavedQueueSnapshot | null = null
  private replenishing = false
  private onStateChanged?: (snapshot: RadioSnapshot) => void

  constructor(
    private readonly ctx: PluginContext,
    private readonly client: QqMusicClient,
    private readonly auth: QqAuthManager,
    private readonly catalog: QqCatalogApi,
    private readonly recommend: QqRecommendService,
  ) {}

  setChangeListener(listener: (snapshot: RadioSnapshot) => void): void {
    this.onStateChanged = listener
  }

  snapshot(): RadioSnapshot {
    return {
      active: this.active,
      mode: this.mode,
      batchCount: this.batchCount,
      totalAppended: this.totalAppended,
      ...(this.seedTitle ? { seedTitle: this.seedTitle } : {}),
      canRestore: !!this.savedQueue,
    }
  }

  private emitChange(): void {
    this.onStateChanged?.(this.snapshot())
  }

  async start(
    mode: 'guess' | 'current',
    operation: OperationContext,
    seed?: { mid?: string; songId?: number; title?: string },
  ): Promise<RadioSnapshot> {
    await this.client.ensurePermission(PERMISSION_KEYS.PLAYER_CONTROL, operation, true)
    const canReadPlayer = await this.client
      .ensurePermission(PERMISSION_KEYS.PLAYER_READ, operation, true)
      .catch(() => false)

    // Snapshot previous queue before entering radio mode (only if not already in radio mode)
    const seeds: number[] = []
    let seedTitle: string | undefined
    let seedTrackInfo: ReturnType<QqCatalogApi['getCachedTrack']> | null = null

    const explicitMid = seed?.mid?.trim() || ''
    const explicitSongId =
      typeof seed?.songId === 'number' && Number.isSafeInteger(seed.songId) && seed.songId > 0
        ? seed.songId
        : undefined
    const explicitTitle = seed?.title?.trim() || undefined

    if (canReadPlayer) {
      try {
        const readCall = { permissionKey: PERMISSION_KEYS.PLAYER_READ, operation }
        const [playerState, queueState] = await Promise.all([
          this.ctx.player.getState(readCall).catch(() => null),
          this.ctx.queue.get(readCall).catch(() => null),
        ])
        if (!this.active && queueState && Array.isArray(queueState.items) && queueState.items.length > 0) {
          this.savedQueue = {
            items: queueState.items,
            currentTrackRef: playerState?.track?.ref,
          }
        }
        if (mode === 'current' && !explicitMid && !explicitSongId) {
          const curTrack = playerState?.track
          if (curTrack) {
            seedTitle = curTrack.title
            if (curTrack.ref.providerId === PROVIDER_ID) {
              const detail = await this.auth.withAuthRetry(operation, false, (authCtx) =>
                this.catalog.getSongDetail(curTrack.ref.id, authCtx, operation),
              ).catch(() => null)
              if (detail?.songId) seeds.push(detail.songId)
            }
          }
        }
      } catch {
        // Non-fatal
      }
    }

    if (mode === 'current' && (explicitMid || explicitSongId)) {
      seedTitle = explicitTitle
      if (explicitSongId) seeds.push(explicitSongId)
      if (explicitMid) {
        const cached = this.catalog.getCachedTrack(explicitMid)
        if (cached && (cached.songId > 0 || explicitSongId)) {
          seedTrackInfo = cached
        } else {
          seedTrackInfo = await this.auth
            .withAuthRetry(operation, false, (authCtx) =>
              this.catalog.getSongDetail(explicitMid, authCtx, operation),
            )
            .catch(() => cached || null)
        }
        if (seedTrackInfo?.songId && !seeds.includes(seedTrackInfo.songId)) {
          seeds.push(seedTrackInfo.songId)
        }
        if (!seedTitle && seedTrackInfo?.title) {
          seedTitle = seedTrackInfo.title
        }
      }
    }

    const effectiveMode = mode === 'current' && seeds.length > 0 ? 'current' : 'guess'
    this.seenMids.clear()
    this.radioTrackMids.clear()
    this.seedSongIds = seeds
    this.seedTitle = effectiveMode === 'current' ? seedTitle : undefined

    const batch = await this.auth.withAuthRetry(operation, false, (authCtx) =>
      this.recommend.fetchRadioBatch(effectiveMode, this.seedSongIds, 15, authCtx, operation),
    )

    if (!batch.length) {
      throw new Error('未能获取到私人漫游推荐歌曲，请稍后重试')
    }

    const orderedBatch = seedTrackInfo
      ? [seedTrackInfo, ...batch.filter((info) => info.songMid !== seedTrackInfo!.songMid)]
      : batch

    const entities = orderedBatch.map((info) => {
      this.seenMids.add(info.songMid)
      this.radioTrackMids.add(info.songMid)
      if (info.songId && this.seedSongIds.length < 5 && !this.seedSongIds.includes(info.songId)) {
        this.seedSongIds.push(info.songId)
      }
      return toMusicTrack(this.ctx.plugin.id, info)
    })

    const controlCall = { permissionKey: PERMISSION_KEYS.PLAYER_CONTROL, operation }
    await this.ctx.queue.replace(entities, controlCall)
    await this.ctx.player.play(entities[0].ref, controlCall)

    this.active = true
    this.mode = effectiveMode
    this.batchCount = 1
    this.totalAppended = entities.length
    this.emitChange()

    void this.ctx.ui
      .toast({
        level: 'success',
        message:
          effectiveMode === 'current' && this.seedTitle
            ? `已开启「${this.seedTitle}」相似漫游电台`
            : '已开启 QQ音乐私人漫游电台（播至队尾自动续歌）',
      })
      .catch(() => {})

    return this.snapshot()
  }

  async stop(restoreQueue = true, operation?: OperationContext): Promise<{
    snapshot: RadioSnapshot
    restored: boolean
  }> {
    const wasActive = this.active
    const backup = this.savedQueue
    this.active = false
    this.batchCount = 0
    this.totalAppended = 0
    this.seedTitle = undefined
    this.seedSongIds = []
    this.radioTrackMids.clear()
    this.savedQueue = null

    let restored = false
    if (wasActive && restoreQueue && backup && backup.items.length > 0 && operation) {
      try {
        const granted = await this.client.ensurePermission(
          PERMISSION_KEYS.PLAYER_CONTROL,
          operation,
          false,
        )
        if (granted) {
          const isRestorableRef = (ref?: ResourceRef): boolean => {
            if (!ref || ref.kind !== 'track') return false
            if ((ref as any).connectionId !== undefined) return ref.pluginId === this.ctx.plugin.id
            if (ref.scope === 'provider' || !ref.pluginId || ref.pluginId === this.ctx.plugin.id) return true
            return ['local.library', 'local.linglan-source'].includes(String(ref.pluginId))
          }
          const restorableItems = backup.items.filter((item) => isRestorableRef(item?.ref))
          if (restorableItems.length > 0) {
            const controlCall = { permissionKey: PERMISSION_KEYS.PLAYER_CONTROL, operation }
            await this.ctx.queue.replace(restorableItems, controlCall)
            if (backup.currentTrackRef && isRestorableRef(backup.currentTrackRef)) {
              await this.ctx.player.play(backup.currentTrackRef, controlCall)
            }
            restored = true
          }
        }
      } catch {
        restored = false
      }
    }

    this.emitChange()
    return {
      snapshot: this.snapshot(),
      restored,
    }
  }

  /**
   * Observes `player.changed` events to auto-append the next batch of 10 tracks when <= 2 radio tracks remain.
   */
  async onPlayerStateChanged(playerState: any, fallbackOp: OperationContext): Promise<void> {
    if (!this.active || this.replenishing) return
    const currentRef: ResourceRef | undefined = playerState?.track?.ref
    if (!currentRef) return

    // If the user manually switched to a track outside our radio batch, gracefully exit radio without overwriting their new queue
    if (currentRef.providerId !== PROVIDER_ID || !this.radioTrackMids.has(currentRef.id)) {
      return
    }

    const canRead = (await this.ctx.permissions.query({ key: PERMISSION_KEYS.PLAYER_READ })).status === 'granted'
    const canControl = (await this.ctx.permissions.query({ key: PERMISSION_KEYS.PLAYER_CONTROL })).status === 'granted'
    if (!canRead || !canControl) return

    try {
      const queue = await this.ctx.queue.get({
        permissionKey: PERMISSION_KEYS.PLAYER_READ,
        operation: fallbackOp,
      })
      const items = Array.isArray(queue?.items) ? queue.items : []
      const idx = items.findIndex(
        (item) => item.ref.providerId === PROVIDER_ID && item.ref.id === currentRef.id,
      )
      if (idx === -1 || items.length - 1 - idx > 2) return

      this.replenishing = true
      const batch = await this.auth.withAuthRetry(fallbackOp, false, (authCtx) =>
        this.recommend.fetchRadioBatch(this.mode, this.seedSongIds, 12, authCtx, fallbackOp),
      )

      const freshInfos = batch.filter((info) => !this.seenMids.has(info.songMid)).slice(0, 10)
      if (!freshInfos.length) return

      const entities = freshInfos.map((info) => {
        this.seenMids.add(info.songMid)
        if (this.seenMids.size > 500) {
          const oldest = this.seenMids.values().next().value
          if (oldest) this.seenMids.delete(oldest)
        }
        this.radioTrackMids.add(info.songMid)
        return toMusicTrack(this.ctx.plugin.id, info)
      })

      await this.ctx.queue.append(entities, {
        permissionKey: PERMISSION_KEYS.PLAYER_CONTROL,
        operation: fallbackOp,
      })
      this.batchCount += 1
      this.totalAppended += entities.length
      this.emitChange()
    } catch {
      // Ignore background auto-replenish transient failure
    } finally {
      this.replenishing = false
    }
  }
}
