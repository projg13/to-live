import { useAnchorStore } from './store/anchorStore'
import { useBlockStore } from './store/blockStore'
import { useMenuStore } from './store/menuStore'
import { useObligationStore } from './store/obligationStore'
import { usePlannerStore } from './store/plannerStore'
import { useRecoveryStore } from './store/recoveryStore'
import { useRotStore } from './store/rotStore'
import { useRoutineStore } from './store/routineStore'
import { useSchedulerStore } from './store/schedulerStore'
import { useSettingsStore } from './store/settingsStore'
import { useTaskStore } from './store/taskStore'

export const CLOUD_SYNC_STORE_KEYS = [
  'to-live-anchors',
  'to-live-blocks',
  'to-live-obligations',
  'to-live-planner',
  'to-live-recovery',
  'to-live-rot',
  'to-live-routines',
  'to-live-scheduler',
  'to-live-tasks',
  'to-live-menu',
] as const

interface PersistableStore {
  getState: () => unknown
  subscribe: (listener: () => void) => () => void
  persist: {
    rehydrate: () => Promise<void> | void
    getOptions: () => { name?: string; version?: number }
  }
}

const SYNC_STORES: Array<{ key: (typeof CLOUD_SYNC_STORE_KEYS)[number]; store: PersistableStore }> = [
  { key: 'to-live-anchors', store: useAnchorStore },
  { key: 'to-live-blocks', store: useBlockStore },
  { key: 'to-live-obligations', store: useObligationStore },
  { key: 'to-live-planner', store: usePlannerStore },
  { key: 'to-live-recovery', store: useRecoveryStore },
  { key: 'to-live-rot', store: useRotStore },
  { key: 'to-live-routines', store: useRoutineStore },
  { key: 'to-live-scheduler', store: useSchedulerStore },
  { key: 'to-live-tasks', store: useTaskStore },
  { key: 'to-live-menu', store: useMenuStore },
]

export interface CloudSyncStatus {
  configured: boolean
  state: 'idle' | 'syncing' | 'synced' | 'conflict' | 'error'
  lastError: string | null
  serverVersion: number
  lastSyncedAt: string
  conflictServerVersion?: number
  conflictUpdatedAt?: string
  conflictStores?: Record<string, string>
}

interface RemoteStateResponse {
  version: number
  updatedAt: string
  stores: Record<string, string>
}

const PUSH_DEBOUNCE_MS = 1500
const VERSION_POLL_INTERVAL_MS = 8000

let currentStatus: CloudSyncStatus = {
  configured: false,
  state: 'idle',
  lastError: null,
  serverVersion: 0,
  lastSyncedAt: '',
}

const listeners = new Set<(status: CloudSyncStatus) => void>()
let isHydrating = false
let syncInFlight: Promise<CloudSyncStatus> | null = null
let pushTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null
let lastSyncedSignature: string | null = null

function emitStatus(next: Partial<CloudSyncStatus>): CloudSyncStatus {
  currentStatus = { ...currentStatus, ...next }
  for (const listener of listeners) {
    listener(currentStatus)
  }
  return currentStatus
}

export function getCloudSyncStatus(): CloudSyncStatus {
  const settings = useSettingsStore.getState()
  const baseUrl = normalizeCloudBaseUrl(settings.cloudSyncUrl)
  const configured = Boolean(baseUrl && settings.cloudSyncToken.trim())
  return {
    ...currentStatus,
    configured,
    serverVersion: settings.cloudLastVersion || currentStatus.serverVersion,
    lastSyncedAt: settings.cloudLastSyncAt || currentStatus.lastSyncedAt,
  }
}

export function subscribeCloudSyncStatus(listener: (status: CloudSyncStatus) => void): () => void {
  listeners.add(listener)
  listener(getCloudSyncStatus())
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Normalizes a Cloud Run service URL (accepts base URL, `/mcp`, or `/api/state`).
 * Allows `http://` only for loopback hosts and requires `https://` elsewhere.
 */
export function normalizeCloudBaseUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim().replace(/\/+$/, '')
  if (!trimmed) return null

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }

  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    return null
  }

  let pathname = parsed.pathname.replace(/\/+$/, '')
  if (pathname.endsWith('/mcp')) {
    pathname = pathname.slice(0, -4)
  } else if (pathname.endsWith('/api/state')) {
    pathname = pathname.slice(0, -10)
  }

  return `${parsed.origin}${pathname}`
}

function getSyncCredentials(): { apiUrl: string; token: string } | null {
  const settings = useSettingsStore.getState()
  const baseUrl = normalizeCloudBaseUrl(settings.cloudSyncUrl)
  const token = settings.cloudSyncToken.trim()
  if (!baseUrl || !token) return null
  return {
    apiUrl: `${baseUrl}/api/state`,
    token,
  }
}

function computeLocalSignature(): string {
  const snapshot: Record<string, unknown> = {}
  for (const { key, store } of SYNC_STORES) {
    const state = store.getState() as Record<string, unknown>
    if (key === 'to-live-scheduler') {
      // Omit derived `schedule` cache so merely rendering/resolving the view does not trigger a push.
      const { schedule: _derivedSchedule, ...rest } = state
      snapshot[key] = rest
    } else {
      snapshot[key] = state
    }
  }
  return JSON.stringify(snapshot)
}

function hasMeaningfulLocalData(): boolean {
  return (
    useTaskStore.getState().tasks.length > 0 ||
    useBlockStore.getState().blocks.length > 0 ||
    useRoutineStore.getState().routines.length > 0 ||
    useAnchorStore.getState().anchors.length > 0 ||
    useObligationStore.getState().obligations.length > 0 ||
    useRecoveryStore.getState().plans.length > 0 ||
    usePlannerStore.getState().dayPlans.length > 0 ||
    usePlannerStore.getState().calendarEvents.length > 0 ||
    useRotStore.getState().entries.length > 0 ||
    useSchedulerStore.getState().adhocTasks.length > 0 ||
    useSchedulerStore.getState().doneTasks.length > 0 ||
    useSchedulerStore.getState().confirmedAnchors.length > 0 ||
    useMenuStore.getState().recipes.length > 0 ||
    useMenuStore.getState().ingredients.length > 0
  )
}

function collectPublicStores(): Record<string, string> {
  const stores: Record<string, string> = {}
  for (const { key, store } of SYNC_STORES) {
    const raw = localStorage.getItem(key)
    if (raw !== null) {
      stores[key] = raw
    } else {
      const version = store.persist.getOptions().version ?? 0
      stores[key] = JSON.stringify({ state: store.getState(), version })
    }
  }
  return stores
}

async function applyRemoteStores(stores: Record<string, string>): Promise<void> {
  isHydrating = true
  try {
    for (const key of CLOUD_SYNC_STORE_KEYS) {
      const value = stores[key]
      if (typeof value === 'string') {
        localStorage.setItem(key, value)
      }
    }
    await Promise.all(SYNC_STORES.map(({ store }) => store.persist.rehydrate()))
    lastSyncedSignature = computeLocalSignature()
  } finally {
    isHydrating = false
  }
}

async function fetchRemoteState(apiUrl: string, token: string): Promise<RemoteStateResponse> {
  const res = await fetch(apiUrl, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`Cloud pull failed (${res.status}): ${text || res.statusText}`)
  }
  return (await res.json()) as RemoteStateResponse
}

async function putRemoteState(
  apiUrl: string,
  token: string,
  stores: Record<string, string>,
  options: { baseVersion?: number; force?: boolean }
): Promise<
  | { kind: 'ok'; version: number; updatedAt: string }
  | { kind: 'conflict'; serverState: RemoteStateResponse }
> {
  const res = await fetch(apiUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      baseVersion: options.baseVersion,
      force: options.force ?? false,
      stores,
    }),
  })

  if (res.status === 409) {
    const payload = (await res.json()) as { serverState: RemoteStateResponse }
    return { kind: 'conflict', serverState: payload.serverState }
  }

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`Cloud push failed (${res.status}): ${text || res.statusText}`)
  }

  const data = (await res.json()) as { version: number; updatedAt: string }
  return { kind: 'ok', version: data.version, updatedAt: data.updatedAt }
}

function runSerializedSync(task: () => Promise<CloudSyncStatus>): Promise<CloudSyncStatus> {
  const next = (syncInFlight ?? Promise.resolve(getCloudSyncStatus())).then(task, task)
  syncInFlight = next.finally(() => {
    if (syncInFlight === next) {
      syncInFlight = null
    }
  })
  return syncInFlight
}

function recordSuccess(version: number, updatedAt: string): CloudSyncStatus {
  const syncedAt = updatedAt || new Date().toISOString()
  useSettingsStore.getState().setCloudSyncMeta(version, syncedAt)
  lastSyncedSignature = computeLocalSignature()
  return emitStatus({
    configured: true,
    state: 'synced',
    lastError: null,
    serverVersion: version,
    lastSyncedAt: syncedAt,
    conflictServerVersion: undefined,
    conflictUpdatedAt: undefined,
    conflictStores: undefined,
  })
}

function recordConflict(serverState: RemoteStateResponse): CloudSyncStatus {
  return emitStatus({
    configured: true,
    state: 'conflict',
    lastError: `Server has newer changes (v${serverState.version}) alongside unsynced local edits.`,
    conflictServerVersion: serverState.version,
    conflictUpdatedAt: serverState.updatedAt,
    conflictStores: serverState.stores,
  })
}

/** Pulls remote state and replaces local data stores (never touches `to-live-settings`). */
export function pullFromCloud(): Promise<CloudSyncStatus> {
  return runSerializedSync(async () => {
    const creds = getSyncCredentials()
    if (!creds) {
      return emitStatus({
        configured: false,
        state: 'idle',
        lastError: 'Cloud Sync URL and valid Sync Token are required.',
      })
    }

    emitStatus({ configured: true, state: 'syncing', lastError: null })
    try {
      const remote = await fetchRemoteState(creds.apiUrl, creds.token)
      await applyRemoteStores(remote.stores)
      return recordSuccess(remote.version, remote.updatedAt)
    } catch (err) {
      return emitStatus({
        configured: true,
        state: 'error',
        lastError: err instanceof Error ? err.message : String(err),
      })
    }
  })
}

/** Pushes local data stores to the server with optimistic concurrency (unless `force=true`). */
export function pushToCloud(force = false): Promise<CloudSyncStatus> {
  return runSerializedSync(async () => {
    const creds = getSyncCredentials()
    if (!creds) {
      return emitStatus({
        configured: false,
        state: 'idle',
        lastError: 'Cloud Sync URL and valid Sync Token are required.',
      })
    }

    emitStatus({ configured: true, state: 'syncing', lastError: null })
    try {
      const settings = useSettingsStore.getState()
      const stores = collectPublicStores()
      const result = await putRemoteState(creds.apiUrl, creds.token, stores, {
        baseVersion: force ? undefined : settings.cloudLastVersion,
        force,
      })

      if (result.kind === 'conflict') {
        return recordConflict(result.serverState)
      }

      return recordSuccess(result.version, result.updatedAt)
    } catch (err) {
      return emitStatus({
        configured: true,
        state: 'error',
        lastError: err instanceof Error ? err.message : String(err),
      })
    }
  })
}

/** Reconciles local and server state without silently discarding diverging edits. */
export function syncWithCloud(): Promise<CloudSyncStatus> {
  return runSerializedSync(async () => {
    const creds = getSyncCredentials()
    if (!creds) {
      return emitStatus({
        configured: false,
        state: 'idle',
        lastError: null,
      })
    }

    emitStatus({ configured: true, state: 'syncing', lastError: null })
    try {
      const settings = useSettingsStore.getState()
      const remote = await fetchRemoteState(creds.apiUrl, creds.token)
      const localVersion = settings.cloudLastVersion
      const currentSignature = computeLocalSignature()
      const hasLocalEditsSinceLastSync =
        lastSyncedSignature !== null && currentSignature !== lastSyncedSignature

      // Fresh server: seed it from local browser state if local has user data.
      if (remote.version === 0) {
        if (hasMeaningfulLocalData()) {
          const pushed = await putRemoteState(creds.apiUrl, creds.token, collectPublicStores(), {
            baseVersion: 0,
            force: false,
          })
          if (pushed.kind === 'conflict') {
            return recordConflict(pushed.serverState)
          }
          return recordSuccess(pushed.version, pushed.updatedAt)
        }
        return recordSuccess(0, remote.updatedAt)
      }

      // First link on a browser that already has data: ask before overwriting.
      if (localVersion === 0) {
        if (hasMeaningfulLocalData()) {
          return recordConflict(remote)
        }
        await applyRemoteStores(remote.stores)
        return recordSuccess(remote.version, remote.updatedAt)
      }

      if (remote.version === localVersion) {
        if (hasLocalEditsSinceLastSync) {
          const pushed = await putRemoteState(creds.apiUrl, creds.token, collectPublicStores(), {
            baseVersion: localVersion,
            force: false,
          })
          if (pushed.kind === 'conflict') {
            return recordConflict(pushed.serverState)
          }
          return recordSuccess(pushed.version, pushed.updatedAt)
        }
        return recordSuccess(remote.version, remote.updatedAt)
      }

      // Server has moved ahead (e.g., Gemini/MCP updated schedule).
      if (remote.version > localVersion) {
        if (hasLocalEditsSinceLastSync) {
          return recordConflict(remote)
        }
        await applyRemoteStores(remote.stores)
        return recordSuccess(remote.version, remote.updatedAt)
      }

      // Local version is somehow ahead of server (e.g., server state was recreated).
      return recordConflict(remote)
    } catch (err) {
      return emitStatus({
        configured: true,
        state: 'error',
        lastError: err instanceof Error ? err.message : String(err),
      })
    }
  })
}

function scheduleAutoPush(): void {
  if (isHydrating) return
  if (!getSyncCredentials()) return

  const sig = computeLocalSignature()
  if (lastSyncedSignature !== null && sig === lastSyncedSignature) {
    return
  }

  if (pushTimer !== null) {
    clearTimeout(pushTimer)
  }
  pushTimer = setTimeout(() => {
    pushTimer = null
    if (!getSyncCredentials()) return
    const latestSig = computeLocalSignature()
    if (lastSyncedSignature !== null && latestSig === lastSyncedSignature) return
    void pushToCloud(false)
  }, PUSH_DEBOUNCE_MS)
}

async function checkVersionAndPullIfNeeded(): Promise<void> {
  if (syncInFlight || document.visibilityState !== 'visible' || !navigator.onLine) return
  const creds = getSyncCredentials()
  if (!creds) return

  try {
    const res = await fetch(`${creds.apiUrl}/version`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${creds.token}` },
    })
    if (res.status === 404) {
      await syncWithCloud()
      return
    }
    if (!res.ok) return
    const meta = (await res.json()) as { version?: number }
    const localVersion = useSettingsStore.getState().cloudLastVersion
    if (typeof meta.version === 'number' && meta.version !== localVersion) {
      await syncWithCloud()
    }
  } catch {
    // Transient network error during background version check; next poll or online event retries.
  }
}

function stopVersionPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

function refreshVersionPolling(): void {
  stopVersionPolling()
  if (document.visibilityState !== 'visible' || !getSyncCredentials()) return
  pollTimer = setInterval(() => {
    void checkVersionAndPullIfNeeded()
  }, VERSION_POLL_INTERVAL_MS)
}

/** Initializes background cloud auto-sync subscriptions and lifecycle listeners. */
export function initCloudSync(): () => void {
  lastSyncedSignature = computeLocalSignature()
  emitStatus(getCloudSyncStatus())

  const unsubscribers = SYNC_STORES.map(({ store }) =>
    store.subscribe(() => {
      scheduleAutoPush()
    })
  )

  let prevUrl = useSettingsStore.getState().cloudSyncUrl
  let prevToken = useSettingsStore.getState().cloudSyncToken
  const unsubSettings = useSettingsStore.subscribe((state) => {
    if (state.cloudSyncUrl !== prevUrl || state.cloudSyncToken !== prevToken) {
      prevUrl = state.cloudSyncUrl
      prevToken = state.cloudSyncToken
      emitStatus(getCloudSyncStatus())
      refreshVersionPolling()
      if (getSyncCredentials()) {
        void syncWithCloud()
      }
    }
  })

  const onVisibilityChange = () => {
    refreshVersionPolling()
    if (document.visibilityState === 'visible' && getSyncCredentials()) {
      void syncWithCloud()
    }
  }

  const onOnline = () => {
    refreshVersionPolling()
    if (getSyncCredentials()) {
      void syncWithCloud()
    }
  }

  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('online', onOnline)

  refreshVersionPolling()
  if (getSyncCredentials()) {
    void syncWithCloud()
  }

  return () => {
    if (pushTimer !== null) {
      clearTimeout(pushTimer)
      pushTimer = null
    }
    stopVersionPolling()
    for (const unsub of unsubscribers) {
      unsub()
    }
    unsubSettings()
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('online', onOnline)
  }
}
