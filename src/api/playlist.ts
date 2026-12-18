import type {
  ContentEntity,
  MusicChart,
  MusicPlaylist,
  MusicTrack,
  OperationContext,
  Page,
  PlaylistTrackPage,
  ResourceRef,
} from '@shiqianjiang/ceru-plugin-sdk'
import { FAVORITES_DIR_ID, PROVIDER_ID } from '../constants.js'
import { decodeHtmlEntities, ensureHttpsUrl } from '../crypto/hash.js'
import type { AuthCallContext, QqCatalogApi } from './catalog.js'
import { QqApiError, type QqMusicClient } from './client.js'
import type { HubSerializedTrack } from '../types.js'
import {
  normalizeQqPlaylist,
  normalizeQqSong,
  toCategoryEntity,
  toMusicTrack,
  toPlaylistEntity,
  toSerializedHubTrack,
} from './normalizer.js'

const PLAYLIST_FIRST_PAGE_TTL_MS = 90_000
const MAX_FIRST_PAGE_CACHE_ENTRIES = 64

export type CachedPlaylistTrackPage = PlaylistTrackPage & {
  items: MusicTrack[]
  hubTracks: HubSerializedTrack[]
}

const CURATED_HOT_CATEGORY_IDS = new Set([
  6, // 流行
  165, // 国语
  136, // 经典
  39, // ACG
  15, // 轻音乐
  167, // 英语
  166, // 粤语
  153, // 嘻哈
  116, // 治愈
  52, // 伤感
])

function asArray<T = any>(val: unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : []
}

function parsePageCursor(cursor: string | undefined): number {
  if (!cursor) return 1
  const n = Number.parseInt(cursor, 10)
  return Number.isSafeInteger(n) && n >= 1 ? n : 1
}

export class QqPlaylistAndChartApi {
  private cachedCategories: { items: ContentEntity[]; expiresAt: number } | null = null
  private cachedCharts: { items: MusicChart[]; periods: Map<string, string>; expiresAt: number } | null =
    null
  private firstPageCache = new Map<string, { result: CachedPlaylistTrackPage; expiresAt: number }>()
  private inflightFirstPage = new Map<string, Promise<CachedPlaylistTrackPage>>()
  private cacheEpochs = new Map<string, number>()

  constructor(
    private readonly client: QqMusicClient,
    private readonly catalog: QqCatalogApi,
    private readonly pluginId: string,
  ) {}

  invalidatePlaylistCache(idOrDir?: string): void {
    if (!idOrDir) {
      this.firstPageCache.clear()
      for (const k of this.cacheEpochs.keys()) {
        this.cacheEpochs.set(k, (this.cacheEpochs.get(k) || 0) + 1)
      }
      this.cacheEpochs.set('*', (this.cacheEpochs.get('*') || 0) + 1)
      return
    }
    const clean = idOrDir.trim()
    const suffix = `:${clean}`
    for (const key of this.firstPageCache.keys()) {
      if (key.endsWith(suffix)) {
        this.firstPageCache.delete(key)
      }
    }
    this.cacheEpochs.set(clean, (this.cacheEpochs.get(clean) || 0) + 1)
  }

  hasFirstPageCached(idOrDir: string, uin?: string): boolean {
    const clean = idOrDir.trim()
    const key = `${String(uin || '').replace(/^o+/i, '').trim() || 'guest'}:${clean}`
    const hit = this.firstPageCache.get(key)
    return Boolean(hit && hit.expiresAt > Date.now())
  }

  /**
   * Resolves a user-supplied QQ Music playlist ID, URL, share text, or short link (`c6.y.qq.com` / `c.y.qq.com`)
   * into either `'dir:201'` (liked songs directory) or a canonical numeric `disstid` string.
   */
  async resolvePlaylistIdentifier(rawInput: string, operation: OperationContext): Promise<string> {
    const trimmed = String(rawInput || '').trim()
    if (!trimmed) {
      throw new QqApiError('INVALID_INPUT', '请输入 QQ音乐歌单链接或歌单 ID')
    }
    if (trimmed === 'dir:201') return 'dir:201'
    if (/^\d{4,20}$/.test(trimmed)) return trimmed

    const directId = this.extractIdFromTextOrUrl(trimmed)
    if (directId) return directId

    // Extract embedded HTTP(S) share link from copied QQ / WeChat share copywriting
    const urlMatch = /https?:\/\/[^\s"'<>，。！？）】]+/i.exec(trimmed)
    if (urlMatch) {
      const shareUrl = urlMatch[0]
      try {
        const resp = await this.client.rawRequest({
          url: shareUrl,
          operation,
          timeoutMs: 8000,
        })
        const finalUrl = String((resp as any).url || '')
        const fromFinal = this.extractIdFromTextOrUrl(finalUrl)
        if (fromFinal) return fromFinal

        const bodyStr = typeof resp.body === 'string' ? resp.body : ''
        const fromHtml =
          /[?&](?:id|disstid|tid)=(\d{4,20})/i.exec(bodyStr)?.[1] ||
          /\/playlist\/(\d{4,20})/i.exec(bodyStr)?.[1] ||
          /"disstid"\s*:\s*"?(\d{4,20})"?/i.exec(bodyStr)?.[1]
        if (fromHtml) return fromHtml
      } catch {
        operation.signal.throwIfAborted()
      }
    }

    throw new QqApiError('INVALID_INPUT', '未能从输入内容中识别出有效的 QQ音乐歌单 ID')
  }

  private extractIdFromTextOrUrl(text: string): string | null {
    const m =
      /\/playlist\/(\d{4,20})/i.exec(text) ||
      /[?&#](?:id|disstid|dissid|tid)=(\d{4,20})/i.exec(text) ||
      /playlist_(\d{4,20})\.html/i.exec(text)
    return m?.[1] || null
  }

  /**
   * Multi-dimensional 6-group playlist category directory (`语种`, `流派`, `主题`, `心情`, `场景`, `官方专区`)
   * with 10 curated `hot: true` pills for CeruMusic `find.vue`.
   */
  async getCategories(operation: OperationContext): Promise<Page<ContentEntity>> {
    if (this.cachedCategories && this.cachedCategories.expiresAt > Date.now()) {
      return {
        items: this.cachedCategories.items,
        totalEstimate: this.cachedCategories.items.length,
      }
    }

    const [tagConf, areaResp] = await Promise.all([
      this.client
        .getJson<any>('https://c.y.qq.com/splcloud/fcgi-bin/fcg_get_diss_tag_conf.fcg', {
          query: {
            format: 'json',
            inCharset: 'utf8',
            outCharset: 'utf-8',
            g_tk: 5381,
            platform: 'yqq.json',
            needNewCode: 0,
          },
          operation,
        })
        .catch(() => null),
      this.client
        .rpc<any>(
          {
            module: 'music.area.CategoryArea',
            method: 'getCategoryAreaInCategoryPlaylist',
            param: {},
          },
          {
            platform: 'webAnon',
            operation,
          },
        )
        .catch(() => null),
    ])

    const items: ContentEntity[] = []
    const seenIds = new Set<string>()

    const groups = asArray(tagConf?.data?.categories)
    for (const group of groups) {
      const groupName = decodeHtmlEntities(String(group?.categoryGroupName || '').trim())
      if (!groupName || groupName === '热门') continue

      for (const sub of asArray(group?.items)) {
        const catIdNum = Number(sub?.categoryId)
        const catName = decodeHtmlEntities(String(sub?.categoryName || '').trim())
        if (!Number.isFinite(catIdNum) || !catName || catIdNum === 10000000) continue
        const idStr = String(catIdNum)
        if (seenIds.has(idStr)) continue
        seenIds.add(idStr)
        items.push(
          toCategoryEntity(
            this.pluginId,
            idStr,
            catName,
            groupName,
            CURATED_HOT_CATEGORY_IDS.has(catIdNum),
          ),
        )
      }
    }

    // Append official QQ Music specialty Area zones (`area:<encArea>`) under group `官方专区`
    const extractShelfCards = (shelf: any): any[] => {
      const cards: any[] = [...asArray(shelf?.v_card)]
      for (const niche of asArray(shelf?.v_niche)) {
        cards.push(...asArray(niche?.v_card))
      }
      return cards
    }

    const areaCards = [
      ...extractShelfCards(areaResp?.shelf),
      ...asArray(areaResp?.v_shelf).flatMap((s) => extractShelfCards(s)),
    ]
    for (const card of areaCards) {
      const title = decodeHtmlEntities(String(card?.title || '').trim())
      const scheme = String(card?.scheme || card?.jumpurl || card?.id || '')
      const encArea =
        /[?&]encArea=([^&#]+)/.exec(scheme)?.[1] ||
        (typeof card?.subid === 'string' && card.subid ? card.subid : '')
      if (!title || !encArea) continue
      const areaId = `area:${decodeURIComponent(encArea)}`
      if (seenIds.has(areaId)) continue
      seenIds.add(areaId)
      items.push(toCategoryEntity(this.pluginId, areaId, title, '官方专区', false))
    }

    if (items.length === 0) {
      items.push(toCategoryEntity(this.pluginId, '6', '流行', '流派', true))
      items.push(toCategoryEntity(this.pluginId, '165', '国语', '语种', true))
      items.push(toCategoryEntity(this.pluginId, '136', '经典', '主题', true))
    }

    this.cachedCategories = {
      items,
      expiresAt: Date.now() + 30 * 60 * 1000,
    }

    return {
      items,
      totalEstimate: items.length,
    }
  }

  async listByCategory(
    categoryRef: ResourceRef | undefined,
    cursor: string | undefined,
    operation: OperationContext,
  ): Promise<Page<MusicPlaylist>> {
    const rawCatId = decodeURIComponent(String(categoryRef?.id || '').trim())
    const page = parsePageCursor(cursor)
    const meta = (categoryRef?.data || {}) as Record<string, unknown>
    const limit = Math.max(1, Math.min(60, Number(meta.limit) || 30))
    const sortRaw = String(meta.sortId || 'hot').toLowerCase()
    const sortId = sortRaw === 'new' || sortRaw === '2' ? 2 : 5

    // Official Area page (`area:<encArea>`)
    if (rawCatId.startsWith('area:')) {
      const encArea = rawCatId.slice(5)
      const areaData = await this.client.rpc<any>(
        {
          module: 'music.area.AreaHome',
          method: 'getAreaHomePage',
          param: { encArea, cmd: 0 },
        },
        {
          platform: 'webAnon',
          operation,
        },
      )
      const items: MusicPlaylist[] = []
      const seen = new Set<string>()
      for (const shelf of asArray(areaData?.v_shelf)) {
        const cards = [
          ...asArray(shelf?.v_card),
          ...asArray(shelf?.v_niche).flatMap((n) => asArray(n?.v_card)),
        ]
        for (const card of cards) {
          const cardType = Number(card?.type ?? 0)
          if (cardType !== 500 && cardType !== 700 && !card?.tid && !card?.id) continue
          const tid = String(card?.id || card?.tid || '').trim()
          if (!/^\d+$/.test(tid) || seen.has(tid)) continue
          seen.add(tid)
          const summary = normalizeQqPlaylist({
            tid,
            title: card?.title,
            imgurl: card?.cover || card?.picurl,
            creator: { nick: card?.subtitle || '' },
            play_cnt: card?.cnt,
          })
          if (summary) items.push(toPlaylistEntity(this.pluginId, summary))
        }
      }
      return {
        items,
        totalEstimate: items.length,
      }
    }

    const isDefaultAll = !rawCatId || rawCatId === '全部' || rawCatId === 'hot' || rawCatId === '10000000'
    const numericCategoryId = isDefaultAll ? 10000000 : Number(rawCatId)

    if (Number.isSafeInteger(numericCategoryId) && numericCategoryId > 0) {
      const sin = (page - 1) * limit
      const ein = sin + limit - 1

      try {
        const resp = await this.client.getJson<any>(
          'https://c.y.qq.com/splcloud/fcgi-bin/fcg_get_diss_by_tag.fcg',
          {
            query: {
              picmid: 1,
              rnd: Math.random().toFixed(6),
              g_tk: 5381,
              loginUin: 0,
              hostUin: 0,
              format: 'json',
              inCharset: 'utf8',
              outCharset: 'utf-8',
              notice: 0,
              platform: 'yqq.json',
              needNewCode: 0,
              categoryId: numericCategoryId,
              sortId,
              sin,
              ein,
            },
            operation,
          },
        )
        const list = asArray(resp?.data?.list)
        const total = Math.max(0, Number(resp?.data?.sum ?? 0))
        const seen = new Set<string>()
        const items: MusicPlaylist[] = []

        for (const raw of list) {
          const summary = normalizeQqPlaylist(raw)
          if (!summary || seen.has(summary.id)) continue
          seen.add(summary.id)
          items.push(toPlaylistEntity(this.pluginId, summary))
        }

        if (items.length > 0 || !isDefaultAll) {
          const hasMore = items.length > 0 && (total > 0 ? sin + list.length < total : list.length >= limit)
          return {
            items,
            totalEstimate: total || sin + items.length,
            ...(hasMore ? { nextCursor: String(page + 1) } : {}),
          }
        }
      } catch (error) {
        operation.signal.throwIfAborted()
        if (!isDefaultAll) throw error
      }
    }

    // Public PlaylistSquare fallback for default hot recommendations
    const from = (page - 1) * limit
    const squareData = await this.client.rpc<any>(
      {
        module: 'music.playlist.PlaylistSquare',
        method: 'GetRecommendFeed',
        param: {
          From: from,
          Size: limit,
        },
      },
      {
        platform: 'webAnon',
        operation,
      },
    )

    const rawList = asArray(squareData?.List)
    const items: MusicPlaylist[] = []
    const seen = new Set<string>()
    for (const row of rawList) {
      const summary = normalizeQqPlaylist(row)
      if (!summary || seen.has(summary.id)) continue
      seen.add(summary.id)
      items.push(toPlaylistEntity(this.pluginId, summary))
    }
    const total = Number(squareData?.Total ?? 0) || (rawList.length >= limit ? from + limit + limit : from + items.length)
    return {
      items,
      totalEstimate: total,
      ...(items.length > 0 && from + rawList.length < total ? { nextCursor: String(page + 1) } : {}),
    }
  }

  private applyPlaylistOverlay(
    cached: CachedPlaylistTrackPage,
    refData: Record<string, any>,
  ): CachedPlaylistTrackPage {
    const preCover = ensureHttpsUrl(String(refData.artworkUrl || refData.cover || '').trim())
    const preTitle = decodeHtmlEntities(String(refData.name || refData.title || '').trim())
    const preAuthor = decodeHtmlEntities(String(refData.author || '').trim())
    const preDesc = decodeHtmlEntities(String(refData.description || '').trim())
    const preCount = Math.max(0, Number(refData.trackCount || 0) || 0)
    const playlist = cached.playlist ? { ...cached.playlist } : {}
    if (preCover && !playlist.artworkUrl) {
      playlist.artworkUrl = preCover
    }
    if (preAuthor && !playlist.author) {
      playlist.author = preAuthor
    }
    if (preDesc && !playlist.description) {
      playlist.description = preDesc
    }
    if (preCount > 0 && !playlist.trackCount) {
      playlist.trackCount = preCount
    }
    return {
      ...cached,
      name: cached.name || preTitle,
      playlist,
    }
  }

  /**
   * Fetches paginated playlist tracks (`CgiGetDiss`, 100 tracks/page) supporting:
   * - Public / collected / AI playlists by integer `disstid`
   * - Full QQ Music share URLs (for right-click "同步平台歌单" on URL-imported playlists)
   * - Account's `"我喜欢"` directory (`dir:201` or `data.isFavoriteDir === true`)
   */
  async getPlaylistTracks(
    resourceOrValue: ResourceRef | string,
    cursor: string | undefined,
    pageSize: number,
    auth: AuthCallContext,
    operation: OperationContext,
    options?: { accountScopedTracks?: boolean; connectionId?: string },
  ): Promise<CachedPlaylistTrackPage> {
    const rawValue =
      typeof resourceOrValue === 'string' ? resourceOrValue : String(resourceOrValue.id || '')
    const refData =
      typeof resourceOrValue === 'object' && resourceOrValue.data
        ? (resourceOrValue.data as Record<string, any>)
        : {}

    const resolvedId = await this.resolvePlaylistIdentifier(rawValue, operation)
    const isFavDir = resolvedId === 'dir:201' || refData.isFavoriteDir === true
    if (isFavDir && !auth.session?.musickey) {
      throw new QqApiError('AUTH_REQUIRED', '查看「我喜欢」歌单请先登录 QQ音乐账号')
    }

    const page = parsePageCursor(cursor)
    const limit = Math.max(1, Math.min(100, pageSize || 100))
    const songBegin = (page - 1) * limit

    const disstidNum = isFavDir ? 0 : Number(resolvedId)
    if (!isFavDir && (!Number.isSafeInteger(disstidNum) || disstidNum <= 0)) {
      throw new QqApiError('INVALID_INPUT', '无效的 QQ音乐歌单 ID')
    }

    const targetToken = isFavDir ? 'dir:201' : String(disstidNum)
    const cleanUin = String(auth.session?.uin || '').replace(/^o+/i, '').trim() || 'guest'
    const cacheKey = `${cleanUin}:${targetToken}`
    const cacheable = page === 1 && limit === 100 && !options?.accountScopedTracks

    if (cacheable) {
      const cached = this.firstPageCache.get(cacheKey)
      if (cached && cached.expiresAt > Date.now()) {
        // LRU bump
        this.firstPageCache.delete(cacheKey)
        this.firstPageCache.set(cacheKey, cached)
        return this.applyPlaylistOverlay(cached.result, refData)
      }
      if (cached) {
        this.firstPageCache.delete(cacheKey)
      }

      const existingInflight = this.inflightFirstPage.get(cacheKey)
      if (existingInflight) {
        const res = await existingInflight
        operation.signal.throwIfAborted()
        return this.applyPlaylistOverlay(res, refData)
      }
    }

    const epochAtStart =
      (this.cacheEpochs.get(targetToken) || 0) + (this.cacheEpochs.get('*') || 0)

    const fetchPromise = (async (): Promise<CachedPlaylistTrackPage> => {
      const param: Record<string, unknown> = {
        disstid: disstidNum, // MUST be JSON integer to avoid code 10004!
        dirid: isFavDir ? FAVORITES_DIR_ID : Number(refData.dirId || 0),
        tag: 1,
        song_begin: songBegin,
        song_num: limit,
        userinfo: 1,
        orderlist: 1,
        onlysonglist: page > 1 ? 1 : 0,
        ...(isFavDir && auth.session?.encryptUin ? { enc_host_uin: auth.session.encryptUin } : {}),
      }

      let data: any
      try {
        data = await this.client.rpc<any>(
          {
            module: 'music.srfDissInfo.DissInfo',
            method: 'CgiGetDiss',
            param,
          },
          {
            // Attach Web credentials when signed in (required for AI playlists disstype=3 & private playlists),
            // and Android guest profile when signed out!
            platform: auth.session?.musickey ? 'web' : 'android',
            session: auth.session,
            credential: auth.credential,
            operation,
          },
        )
      } catch (error) {
        operation.signal.throwIfAborted()
        // Guest fallback to Android profile if Web rejected public playlist
        if (auth.session && !isFavDir) {
          data = await this.client.rpc<any>(
            {
              module: 'music.srfDissInfo.DissInfo',
              method: 'CgiGetDiss',
              param,
            },
            {
              platform: 'android',
              operation,
            },
          )
        } else {
          throw error
        }
      }

      const dirinfo = data?.dirinfo || {}
      const rawSongs = asArray(data?.songlist)
      const declaredTotal = Math.max(
        0,
        Number(data?.total_song_num ?? dirinfo?.songnum ?? refData.trackCount ?? 0),
      )
      const hasMoreFlag = data?.hasmore !== undefined ? Number(data.hasmore) > 0 : undefined

      const seen = new Set<string>()
      const items: MusicTrack[] = []
      const hubTracks: HubSerializedTrack[] = []
      for (const raw of rawSongs) {
        const info = normalizeQqSong(raw)
        if (!info || seen.has(info.songMid)) continue
        seen.add(info.songMid)
        this.catalog.cacheTrack(info)
        items.push(
          toMusicTrack(this.pluginId, info, {
            accountScoped: options?.accountScopedTracks,
            connectionId: options?.connectionId,
          }),
        )
        hubTracks.push(toSerializedHubTrack(this.pluginId, info))
      }

      // Stop paging immediately if upstream returned empty `rawSongs`, `hasmore <= 0`, or reached `declaredTotal`
      const hasNextPage =
        rawSongs.length > 0 &&
        (hasMoreFlag !== undefined
          ? hasMoreFlag
          : declaredTotal > 0
            ? songBegin + rawSongs.length < declaredTotal
            : rawSongs.length >= limit)

      const title =
        decodeHtmlEntities(
          String(dirinfo?.title || refData.name || refData.title || (isFavDir ? '我喜欢' : '')).trim(),
        ) || `QQ音乐歌单 ${resolvedId}`
      // Prefer pre-supplied `refData.artworkUrl`/`cover` first so the host playlist view reuses the
      // exact HTTPS image URL already decoded in Chromium's memory cache instead of re-downloading!
      const artworkUrl = ensureHttpsUrl(
        refData.artworkUrl ||
          refData.cover ||
          dirinfo?.picurl ||
          dirinfo?.picurl2 ||
          items[0]?.metadata.artworkUrl ||
          '',
      )
      const author = decodeHtmlEntities(
        String(dirinfo?.creator?.nick || dirinfo?.creator?.name || refData.author || '').trim(),
      )
      const description = decodeHtmlEntities(
        String(dirinfo?.desc || refData.description || '').trim(),
      )

      const pageResult: CachedPlaylistTrackPage = {
        name: title,
        items,
        hubTracks,
        playlist: {
          trackCount: declaredTotal || songBegin + items.length,
          ...(artworkUrl ? { artworkUrl } : {}),
          ...(author ? { author } : {}),
          ...(description ? { description } : {}),
        },
        ...(declaredTotal > 0 ? { totalEstimate: declaredTotal } : {}),
        ...(hasNextPage ? { nextCursor: String(page + 1) } : {}),
      }

      const epochAfter =
        (this.cacheEpochs.get(targetToken) || 0) + (this.cacheEpochs.get('*') || 0)
      if (cacheable && epochAfter === epochAtStart) {
        if (this.firstPageCache.size >= MAX_FIRST_PAGE_CACHE_ENTRIES) {
          const oldest = this.firstPageCache.keys().next().value
          if (oldest) this.firstPageCache.delete(oldest)
        }
        this.firstPageCache.set(cacheKey, {
          result: pageResult,
          expiresAt: Date.now() + PLAYLIST_FIRST_PAGE_TTL_MS,
        })
      }

      return pageResult
    })()

    if (cacheable) {
      this.inflightFirstPage.set(cacheKey, fetchPromise)
      try {
        return await fetchPromise
      } finally {
        if (this.inflightFirstPage.get(cacheKey) === fetchPromise) {
          this.inflightFirstPage.delete(cacheKey)
        }
      }
    }

    return fetchPromise
  }

  // ==================== Leaderboards / Charts ====================

  async listCharts(operation: OperationContext): Promise<Page<MusicChart>> {
    if (this.cachedCharts && this.cachedCharts.expiresAt > Date.now()) {
      return {
        items: this.cachedCharts.items,
        totalEstimate: this.cachedCharts.items.length,
      }
    }

    const data = await this.client.rpc<any>(
      {
        module: 'music.musicToplist.Toplist',
        method: 'GetAll',
        param: {},
      },
      {
        platform: 'webAnon',
        operation,
      },
    )

    const items: MusicChart[] = []
    const periods = new Map<string, string>()
    const seen = new Set<string>()

    for (const group of asArray(data?.group)) {
      const groupName = decodeHtmlEntities(String(group?.groupName || '').trim())
      for (const chart of asArray(group?.toplist)) {
        const topId = Number(chart?.topId)
        if (!Number.isSafeInteger(topId) || topId <= 0) continue
        // Skip MV-only non-song boards (topId === 201 is MV chart)
        if (topId === 201) continue
        const idStr = String(topId)
        if (seen.has(idStr)) continue
        seen.add(idStr)

        const title = decodeHtmlEntities(String(chart?.title || '').trim())
        if (!title) continue
        const period = String(chart?.period || '').trim()
        if (period) periods.set(idStr, period)

        const updateTips = decodeHtmlEntities(
          String(chart?.updateTips || chart?.period || '每日更新').trim(),
        )
        const artworkUrl = ensureHttpsUrl(
          chart?.frontPicUrl || chart?.headPicUrl || chart?.musichallPicUrl || '',
        )
        const subtitle = [groupName, updateTips].filter(Boolean).join(' · ')

        items.push({
          ref: {
            pluginId: this.pluginId,
            providerId: PROVIDER_ID,
            kind: 'chart',
            id: idStr,
            ...(period ? { data: { period } } : {}),
          },
          title,
          ...(subtitle ? { subtitle } : {}),
          capabilities: ['music.charts.getTracks@1'],
          chart: {
            ...(updateTips ? { updateFrequency: updateTips } : {}),
            ...(artworkUrl ? { artworkUrl } : {}),
          },
        })
      }
    }

    this.cachedCharts = {
      items,
      periods,
      expiresAt: Date.now() + 30 * 60 * 1000,
    }

    return {
      items,
      totalEstimate: items.length,
    }
  }

  async getChartTracks(
    resource: ResourceRef,
    cursor: string | undefined,
    auth: AuthCallContext,
    operation: OperationContext,
  ): Promise<Page<MusicTrack>> {
    const topId = Number(resource.id)
    if (!Number.isSafeInteger(topId) || topId <= 0) {
      throw new QqApiError('INVALID_INPUT', '无效的排行榜 ID')
    }

    const page = parsePageCursor(cursor)
    const limit = 100
    const offset = (page - 1) * limit
    const period =
      String((resource.data as any)?.period || this.cachedCharts?.periods.get(String(topId)) || '')

    const data = await this.client.rpc<any>(
      {
        module: 'musicToplist.ToplistInfoServer',
        method: 'GetDetail',
        param: {
          topId,
          offset,
          num: limit,
          ...(period ? { period } : {}),
        },
      },
      {
        platform: 'webAnon',
        operation,
      },
    )

    const rawSongs = asArray(data?.songInfoList ?? data?.data?.songInfoList)
    const total = Math.max(
      0,
      Number(data?.data?.totalNum ?? data?.totalNum ?? rawSongs.length),
    )

    const seen = new Set<string>()
    const items: MusicTrack[] = []
    for (const raw of rawSongs) {
      const info = normalizeQqSong(raw)
      if (!info || seen.has(info.songMid)) continue
      seen.add(info.songMid)
      this.catalog.cacheTrack(info)
      items.push(toMusicTrack(this.pluginId, info))
    }

    // If first page fell short of `songInfoList` while `data.song` contains stub IDs, hydrate them
    if (items.length === 0 && Array.isArray(data?.data?.song)) {
      const ids = asArray(data.data.song)
        .map((s: any) => Number(s?.songId))
        .filter((n) => n > 0)
        .slice(offset, offset + limit)
      const hydrated = await this.catalog.hydrateTracksByIds(ids, auth, operation)
      for (const info of hydrated) {
        items.push(toMusicTrack(this.pluginId, info))
      }
    }

    const effectiveTotal = Math.max(total, offset + items.length)
    const hasMore = items.length > 0 && offset + items.length < effectiveTotal && rawSongs.length >= limit

    return {
      items,
      totalEstimate: effectiveTotal,
      ...(hasMore ? { nextCursor: String(page + 1) } : {}),
    }
  }
}
