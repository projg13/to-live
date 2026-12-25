import fs from 'node:fs/promises'
import path from 'node:path'

export type RawStoreMap = Record<string, unknown>

export const SYNC_DATA_STORE_KEYS = [
  'to-live-anchors',
  'to-live-blocks',
  'to-live-obligations',
  'to-live-planner',
  'to-live-recovery',
  'to-live-rot',
  'to-live-rules',
  'to-live-routines',
  'to-live-scheduler',
  'to-live-tasks',
  'to-live-menu',
] as const

const SYNC_DATA_KEY_SET = new Set<string>(SYNC_DATA_STORE_KEYS)

export interface LoadedStateEnvelope {
  mode: 'file' | 'github'
  sourceLabel: string
  /** Preserves outer format when saving back (AppSnapshot vs flat backup map). */
  format: 'backup-map' | 'app-snapshot' | 'parsed-map'
  snapshotMeta?: Record<string, unknown>
  version: number
  updatedAt: string
  stores: RawStoreMap
}

export interface ZustandPersisted<T> {
  state: T
  version: number
}

interface SnapshotEntry {
  slot: number
  filename: string
  timestamp: string
  label: string
}

interface BackupManifest {
  snapshots: SnapshotEntry[]
  nextSlot: number
}

const MAX_SNAPSHOTS = 5
const MANIFEST_FILE = 'backup_manifest.json'
const SAFE_GITHUB_IDENT = /^[A-Za-z0-9_.-]+$/
const ALLOWED_SNAPSHOT_FILE = /^(state(_[1-5])?\.json|backup_manifest\.json)$/

export interface StateBackendConfig {
  stateFile?: string
  githubOwner?: string
  githubRepo?: string
  githubToken?: string
  githubBranch?: string
}

let stateWriteQueue: Promise<unknown> = Promise.resolve()
const cachedMetaByBackend = new Map<string, { version: number; updatedAt: string }>()

function backendCacheKey(config: StateBackendConfig): string {
  if (config.stateFile) return `file:${path.resolve(config.stateFile)}`
  return `gh:${config.githubOwner ?? ''}/${config.githubRepo ?? ''}:${config.githubBranch ?? ''}`
}

function cacheStateMeta(
  config: StateBackendConfig,
  version: number,
  updatedAt: string
): { version: number; updatedAt: string } {
  const meta = { version, updatedAt }
  cachedMetaByBackend.set(backendCacheKey(config), meta)
  return meta
}

/** Returns cached `{ version, updatedAt }` when warm so lightweight polls avoid redundant GCS reads. */
export async function getStateSyncMeta(
  config: StateBackendConfig = resolveBackendConfig()
): Promise<{ version: number; updatedAt: string }> {
  const cached = cachedMetaByBackend.get(backendCacheKey(config))
  if (cached) return cached
  const envelope = await loadStateEnvelope(config)
  return cacheStateMeta(config, envelope.version, envelope.updatedAt)
}

/** Serializes state read-modify-write sequences within the process. */
export function withStateWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = stateWriteQueue.then(fn)
  stateWriteQueue = next.catch(() => undefined)
  return next
}

export function resolveBackendConfig(env: NodeJS.ProcessEnv = process.env): StateBackendConfig {
  return {
    stateFile: env.TO_LIVE_STATE_FILE?.trim() || undefined,
    githubOwner: env.TO_LIVE_GITHUB_OWNER?.trim() || undefined,
    githubRepo: env.TO_LIVE_GITHUB_REPO?.trim() || undefined,
    githubToken: env.TO_LIVE_GITHUB_TOKEN?.trim() || undefined,
    githubBranch: env.TO_LIVE_GITHUB_BRANCH?.trim() || undefined,
  }
}

export function readZustandSlice<T>(
  envelope: LoadedStateEnvelope,
  key: string,
  defaultState: T,
  defaultVersion: number
): ZustandPersisted<T> {
  const raw = envelope.stores[key]
  if (raw === undefined || raw === null) {
    return { state: structuredClone(defaultState), version: defaultVersion }
  }

  let parsed: unknown = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return { state: structuredClone(defaultState), version: defaultVersion }
    }
  }

  if (parsed && typeof parsed === 'object' && 'state' in parsed) {
    const obj = parsed as { state?: unknown; version?: unknown }
    const merged =
      obj.state && typeof obj.state === 'object' && !Array.isArray(obj.state)
        ? { ...structuredClone(defaultState), ...(obj.state as Partial<T>) }
        : structuredClone(defaultState)
    const version = typeof obj.version === 'number' ? obj.version : defaultVersion
    return { state: merged, version }
  }

  return { state: structuredClone(defaultState), version: defaultVersion }
}

export function writeZustandSlice<T>(
  envelope: LoadedStateEnvelope,
  key: string,
  slice: ZustandPersisted<T>
): void {
  const payload = { state: slice.state, version: slice.version }
  if (envelope.format === 'backup-map') {
    envelope.stores[key] = JSON.stringify(payload)
  } else {
    envelope.stores[key] = payload
  }
}

/**
 * Returns only synced data stores (never `to-live-settings`, which holds client secrets/PATs).
 * Values are serialized as JSON strings matching localStorage format.
 */
export function extractPublicStores(envelope: LoadedStateEnvelope): Record<string, string> {
  const result: Record<string, string> = {}
  for (const key of SYNC_DATA_STORE_KEYS) {
    const val = envelope.stores[key]
    if (val === undefined || val === null) continue
    result[key] = typeof val === 'string' ? val : JSON.stringify(val)
  }
  return result
}

/**
 * Replaces synced data stores from a client sync payload while strictly filtering to allow-listed keys
 * and preserving `to-live-settings` untouched if present in the envelope.
 */
export function applyPublicStores(
  envelope: LoadedStateEnvelope,
  incoming: Record<string, unknown>
): void {
  for (const key of SYNC_DATA_STORE_KEYS) {
    delete envelope.stores[key]
  }
  for (const [key, val] of Object.entries(incoming)) {
    if (!SYNC_DATA_KEY_SET.has(key) || val === undefined || val === null) continue
    if (envelope.format === 'backup-map') {
      if (typeof val === 'string') {
        JSON.parse(val)
        envelope.stores[key] = val
      } else {
        envelope.stores[key] = JSON.stringify(val)
      }
    } else {
      envelope.stores[key] = typeof val === 'string' ? JSON.parse(val) : val
    }
  }
}

function extractSyncMeta(rawObj: Record<string, unknown>): { version: number; updatedAt: string } {
  const rawMeta = rawObj._syncMeta
  if (rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta)) {
    const m = rawMeta as { version?: unknown; updatedAt?: unknown }
    if (typeof m.version === 'number' && typeof m.updatedAt === 'string') {
      return { version: m.version, updatedAt: m.updatedAt }
    }
  }
  const hasData = SYNC_DATA_STORE_KEYS.some((k) => k in rawObj)
  return {
    version: hasData ? 1 : 0,
    updatedAt: new Date(0).toISOString(),
  }
}

function parseEnvelopePayload(
  rawJson: string,
  mode: 'file' | 'github',
  sourceLabel: string
): LoadedStateEnvelope {
  const parsed: unknown = JSON.parse(rawJson)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('State JSON must be an object')
  }
  const obj = parsed as Record<string, unknown>

  if (
    '_meta' in obj &&
    'stores' in obj &&
    obj.stores &&
    typeof obj.stores === 'object' &&
    !Array.isArray(obj.stores)
  ) {
    const snapshotMeta =
      obj._meta && typeof obj._meta === 'object'
        ? (obj._meta as Record<string, unknown>)
        : undefined
    const syncMeta = extractSyncMeta(obj)
    return {
      mode,
      sourceLabel,
      format: 'app-snapshot',
      snapshotMeta,
      version: syncMeta.version || 1,
      updatedAt:
        typeof snapshotMeta?.exportedAt === 'string' ? snapshotMeta.exportedAt : syncMeta.updatedAt,
      stores: { ...(obj.stores as Record<string, unknown>) },
    }
  }

  const syncMeta = extractSyncMeta(obj)
  const storesCopy: RawStoreMap = {}
  for (const [k, v] of Object.entries(obj)) {
    if (k === '_syncMeta') continue
    storesCopy[k] = v
  }
  const values = Object.values(storesCopy)
  const isBackupMap = values.length === 0 || values.some((v) => typeof v === 'string')
  return {
    mode,
    sourceLabel,
    format: isBackupMap ? 'backup-map' : 'parsed-map',
    version: syncMeta.version,
    updatedAt: syncMeta.updatedAt,
    stores: storesCopy,
  }
}

function serializeEnvelopePayload(envelope: LoadedStateEnvelope): string {
  const syncMeta = { version: envelope.version, updatedAt: envelope.updatedAt }

  if (envelope.format === 'app-snapshot') {
    return JSON.stringify(
      {
        _meta: {
          ...(envelope.snapshotMeta ?? {}),
          exportedAt: envelope.updatedAt,
          version: (envelope.snapshotMeta?.version as number | undefined) ?? 1,
          type: (envelope.snapshotMeta?.type as string | undefined) ?? 'full-state',
        },
        _syncMeta: syncMeta,
        stores: envelope.stores,
      },
      null,
      2
    )
  }
  if (envelope.format === 'backup-map') {
    const out: Record<string, unknown> = {
      _syncMeta: syncMeta,
    }
    for (const [k, v] of Object.entries(envelope.stores)) {
      if (typeof v === 'string') {
        out[k] = v
      } else if (v !== undefined) {
        out[k] = JSON.stringify(v)
      }
    }
    return JSON.stringify(out)
  }
  return JSON.stringify({ _syncMeta: syncMeta, ...envelope.stores }, null, 2)
}

function assertGitHubConfig(config: StateBackendConfig): {
  owner: string
  repo: string
  token: string
  branch?: string
} {
  const { githubOwner, githubRepo, githubToken, githubBranch } = config
  if (!githubOwner || !githubRepo || !githubToken) {
    throw new Error(
      'Missing state backend configuration. Set TO_LIVE_STATE_FILE or all of TO_LIVE_GITHUB_OWNER, TO_LIVE_GITHUB_REPO, TO_LIVE_GITHUB_TOKEN.'
    )
  }
  if (!SAFE_GITHUB_IDENT.test(githubOwner) || !SAFE_GITHUB_IDENT.test(githubRepo)) {
    throw new Error('Invalid TO_LIVE_GITHUB_OWNER or TO_LIVE_GITHUB_REPO format')
  }
  return { owner: githubOwner, repo: githubRepo, token: githubToken, branch: githubBranch }
}

function assertSafeRepoFile(filename: string): string {
  if (!ALLOWED_SNAPSHOT_FILE.test(filename)) {
    throw new Error(`Disallowed snapshot filename: ${filename}`)
  }
  return filename
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'to-live-mcp/1.0',
  }
}

function githubContentsUrl(owner: string, repo: string, file: string, branch?: string): string {
  const safeFile = assertSafeRepoFile(file)
  const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${safeFile}`
  return branch ? `${base}?ref=${encodeURIComponent(branch)}` : base
}

async function githubGetFile(
  owner: string,
  repo: string,
  token: string,
  file: string,
  branch?: string
): Promise<{ content: string; sha: string } | null> {
  const res = await fetch(githubContentsUrl(owner, repo, file, branch), {
    headers: githubHeaders(token),
  })
  if (res.status === 404) return null
  if (!res.ok) {
    throw new Error(`GitHub GET ${file} failed: HTTP ${res.status}`)
  }
  const json = (await res.json()) as { content?: string; sha?: string }
  if (typeof json.content !== 'string' || typeof json.sha !== 'string') {
    throw new Error(`GitHub GET ${file} returned unexpected payload`)
  }
  const clean = json.content.replace(/\r?\n|\r/g, '')
  const decoded = Buffer.from(clean, 'base64').toString('utf8')
  return { content: decoded, sha: json.sha }
}

async function githubPutFile(
  owner: string,
  repo: string,
  token: string,
  file: string,
  content: string,
  message: string,
  branch?: string
): Promise<void> {
  const existing = await githubGetFile(owner, repo, token, file, branch)
  const body: Record<string, unknown> = {
    message,
    content: Buffer.from(content, 'utf8').toString('base64'),
  }
  if (existing?.sha) body.sha = existing.sha
  if (branch) body.branch = branch

  const res = await fetch(githubContentsUrl(owner, repo, file), {
    method: 'PUT',
    headers: githubHeaders(token),
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    throw new Error(`GitHub PUT ${file} failed: HTTP ${res.status}`)
  }
}

async function getGitHubManifest(
  owner: string,
  repo: string,
  token: string,
  branch?: string
): Promise<BackupManifest> {
  const file = await githubGetFile(owner, repo, token, MANIFEST_FILE, branch)
  if (!file) return { snapshots: [], nextSlot: 1 }
  try {
    const parsed = JSON.parse(file.content) as Partial<BackupManifest>
    const snapshots = Array.isArray(parsed.snapshots) ? parsed.snapshots : []
    const nextSlot =
      typeof parsed.nextSlot === 'number' && parsed.nextSlot >= 1 && parsed.nextSlot <= MAX_SNAPSHOTS
        ? parsed.nextSlot
        : 1
    return { snapshots, nextSlot }
  } catch {
    return { snapshots: [], nextSlot: 1 }
  }
}

export async function loadStateEnvelope(
  config: StateBackendConfig = resolveBackendConfig()
): Promise<LoadedStateEnvelope> {
  if (config.stateFile) {
    const resolvedPath = path.resolve(config.stateFile)
    try {
      const raw = await fs.readFile(resolvedPath, 'utf8')
      const env = parseEnvelopePayload(raw, 'file', resolvedPath)
      cacheStateMeta(config, env.version, env.updatedAt)
      return env
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException
      if (nodeErr.code === 'ENOENT') {
        const empty: LoadedStateEnvelope = {
          mode: 'file',
          sourceLabel: resolvedPath,
          format: 'backup-map',
          version: 0,
          updatedAt: new Date(0).toISOString(),
          stores: {},
        }
        cacheStateMeta(config, empty.version, empty.updatedAt)
        return empty
      }
      throw err
    }
  }

  const { owner, repo, token, branch } = assertGitHubConfig(config)
  const manifest = await getGitHubManifest(owner, repo, token, branch)
  const newest = [...manifest.snapshots].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  )[0]

  if (newest?.filename) {
    const snap = await githubGetFile(owner, repo, token, newest.filename, branch)
    if (snap) {
      const env = parseEnvelopePayload(snap.content, 'github', `${owner}/${repo}:${newest.filename}`)
      cacheStateMeta(config, env.version, env.updatedAt)
      return env
    }
  }

  const legacy = await githubGetFile(owner, repo, token, 'state.json', branch)
  if (legacy) {
    const env = parseEnvelopePayload(legacy.content, 'github', `${owner}/${repo}:state.json`)
    cacheStateMeta(config, env.version, env.updatedAt)
    return env
  }

  const empty: LoadedStateEnvelope = {
    mode: 'github',
    sourceLabel: `${owner}/${repo}:new`,
    format: 'backup-map',
    version: 0,
    updatedAt: new Date(0).toISOString(),
    stores: {},
  }
  cacheStateMeta(config, empty.version, empty.updatedAt)
  return empty
}

export async function saveStateEnvelope(
  envelope: LoadedStateEnvelope,
  commitMessage: string,
  config: StateBackendConfig = resolveBackendConfig()
): Promise<{ savedTo: string; version: number; updatedAt: string }> {
  envelope.version = (envelope.version || 0) + 1
  envelope.updatedAt = new Date().toISOString()
  const serialized = serializeEnvelopePayload(envelope)

  if (config.stateFile) {
    const resolvedPath = path.resolve(config.stateFile)
    await fs.mkdir(path.dirname(resolvedPath), { recursive: true })
    const tmpPath = `${resolvedPath}.tmp-${process.pid}-${Date.now()}`
    await fs.writeFile(tmpPath, serialized, 'utf8')
    await fs.rename(tmpPath, resolvedPath)
    cacheStateMeta(config, envelope.version, envelope.updatedAt)
    return { savedTo: resolvedPath, version: envelope.version, updatedAt: envelope.updatedAt }
  }

  const { owner, repo, token, branch } = assertGitHubConfig(config)
  const manifest = await getGitHubManifest(owner, repo, token, branch)
  const slot = manifest.nextSlot
  const filename = assertSafeRepoFile(`state_${slot}.json`)
  const timestamp = envelope.updatedAt
  const label = new Date(timestamp).toUTCString()

  await githubPutFile(
    owner,
    repo,
    token,
    filename,
    serialized,
    `mcp: ${commitMessage} (slot ${slot})`,
    branch
  )

  const entry: SnapshotEntry = { slot, filename, timestamp, label }
  const nextSnapshots = [...manifest.snapshots]
  const existingIdx = nextSnapshots.findIndex((s) => s.slot === slot)
  if (existingIdx >= 0) {
    nextSnapshots[existingIdx] = entry
  } else {
    nextSnapshots.push(entry)
  }

  const nextManifest: BackupManifest = {
    snapshots: nextSnapshots,
    nextSlot: (slot % MAX_SNAPSHOTS) + 1,
  }

  await githubPutFile(
    owner,
    repo,
    token,
    MANIFEST_FILE,
    JSON.stringify(nextManifest, null, 2),
    `mcp: update backup manifest (${commitMessage})`,
    branch
  )

  cacheStateMeta(config, envelope.version, envelope.updatedAt)
  return {
    savedTo: `${owner}/${repo}:${filename}`,
    version: envelope.version,
    updatedAt: envelope.updatedAt,
  }
}
