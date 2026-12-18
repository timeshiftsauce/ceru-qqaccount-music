import type { ResourceRef } from '@shiqianjiang/ceru-plugin-sdk'

/**
 * Strips Vue reactive Proxy wrappers at any nesting depth so IPC payloads
 * always pass Electron's Structured Clone Algorithm (`ipcRenderer.invoke`).
 */
export function toPlainJson<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value
  }
  return JSON.parse(JSON.stringify(value)) as T
}

/**
 * Builds a minimal, plain-object track ResourceRef for queue playback actions.
 * Eliminates Vue Proxies and keeps large playlist payloads well below the
 * host's 128 KB `surfaceAction` IPC limit.
 */
export function toCompactTrackRef(
  rawRef: ResourceRef | Record<string, any> | undefined,
  fallbackTitle?: string,
  fallbackArtist?: string,
): Record<string, any> {
  const src = rawRef && typeof rawRef === 'object' ? rawRef : {}
  const srcData = (src as any).data && typeof (src as any).data === 'object' ? (src as any).data : {}
  const title = String(fallbackTitle ?? srcData.title ?? '').trim()
  const artistName = String(fallbackArtist ?? srcData.artistName ?? '').trim()
  const data: Record<string, string> = {}
  if (title) data.title = title
  if (artistName) data.artistName = artistName

  const plain: Record<string, any> = {
    pluginId: String((src as any).pluginId || ''),
    providerId: String((src as any).providerId || ''),
    kind: String((src as any).kind || 'track'),
    id: String((src as any).id || ''),
  }
  if ((src as any).scope !== undefined) {
    plain.scope = String((src as any).scope)
  }
  if ((src as any).connectionId !== undefined) {
    plain.connectionId = String((src as any).connectionId)
  }
  if (Object.keys(data).length > 0) {
    plain.data = data
  }
  return plain
}
