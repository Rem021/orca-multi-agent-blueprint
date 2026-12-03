// Trusted worker for Workspace Ops Radar.
// Orchestrates fast/storage/health/memory collectors, live Orca events, status bar updates,
// safe GC/restore/.keep actions, and automatic or manual alert handoffs to an Orca Bot (e.g. Ram).

import type { JsonValue } from 'orca/host'
import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import {
  createNodeCollector,
  type FastTelemetry,
  type GcPreviewTelemetry,
  type HealthTelemetry,
  type HeavyStorageTelemetry,
  type OpsCollector,
  type OrchestrationTelemetry,
  type ResolvedEnv
} from './collectors.ts'
import {
  appendDiskSample,
  buildBotEscalationBrief,
  buildStatusBarState,
  buildStorageOffenders,
  compactTrashBatches,
  computeDiskTrend,
  computeNextGcAt,
  conversationHasMarker,
  DEFAULT_HYGIENE_CONFIG,
  DEFAULT_QUIET_HOURS,
  evaluateAlerts,
  extractBotReply,
  findStalledWorkers,
  foldSupersededReplies,
  formatBytes,
  formatDurationCompact,
  HOUR_MS,
  isQuietTime,
  MIN_MS,
  normalizeHygieneConfig,
  normalizeQuietHours,
  pickFallbackBotChat,
  replyMarker,
  selectBotChat,
  type BotChatSelection,
  type DiskSample
} from './core.ts'
import type {
  ActionNotice,
  ArchiveRecord,
  BotAlertMode,
  BotDispatchRecord,
  BotReply,
  GcMode,
  HygieneConfig,
  LiveWorkspace,
  LiveWorkspaceState,
  MemoryDiagnostics,
  MutedAlert,
  OpsAlert,
  OpsSettings,
  OpsSnapshot,
  OrchestrationSummary,
  QuietHours,
  RefreshScope,
  TrashBatch
} from './protocol.ts'

const STATE_KEY = 'ops-radar-state-v1'
const DISK_HISTORY_KEY = 'ops-radar-disk-v1'
const ALERT_COOLDOWN_MS = 6 * HOUR_MS
const GC_PREVIEW_REFRESH_MS = 5 * MIN_MS
const HEAVY_STORAGE_REFRESH_MS = 30 * MIN_MS
const HEALTH_REFRESH_MS = 15 * MIN_MS
const MEMORY_CACHE_MS = 60_000
const EVENT_PUBLISH_DEBOUNCE_MS = 400
const DISPATCH_HISTORY_LIMIT = 20
const ARCHIVE_HISTORY_LIMIT = 15
const ARCHIVED_BATCH_LIMIT = 12
const PANEL_WORKSPACES_LIMIT = 40
const PANEL_OFFENDERS_LIMIT = 40
const REPLY_LIMIT = 12
const REPLY_EXPIRE_MS = 12 * HOUR_MS
const REPLY_POLL_MS = 45_000
const REPLY_TEXT_LIMIT = 6_000
const MUTED_LIMIT = 100
const MUTE_RESOLVED_MS = 45 * MIN_MS
const REPLY_READS_PER_PASS = 4
const HEARTBEAT_MS = 2 * MIN_MS

type PersistedState = {
  version: 1
  dismissed: Record<string, number>
  notified: Record<string, number>
  escalated: Record<string, number>
  failedChats: Record<string, number>
  botChatId: string
  botDispatchHistory: BotDispatchRecord[]
  archivedBatches: TrashBatch[]
  archiveHistory: ArchiveRecord[]
  /** Muted until the problem goes away: `missingSince` marks when the alert stopped firing. */
  muted: Record<string, { at: number; title: string; missingSince?: number | null }>
  replies: BotReply[]
  quietHours: QuietHours
}

type LiveAgentOverride = {
  state: LiveWorkspaceState
  stateStartedAt: number
  receivedAt: number
  terminalId: string | null
}

const DEFAULT_SETTINGS: OpsSettings = {
  botName: 'Ram',
  botChatId: 'auto',
  botAlertMode: 'critical',
  desktopNotifications: true,
  diskWarnFreePercent: 15,
  waitingAlertMinutes: 15,
  gcSpikeGiB: 5,
  gcIntervalHours: 4,
  autoRefreshSeconds: 60,
  quietHours: { ...DEFAULT_QUIET_HOURS }
}

function newId(now: number): string {
  return `${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

let stopCurrent: (() => void) | null = null

export function createWorker(collectorFactory: () => OpsCollector = createNodeCollector) {
  return function activate(orca: OrcaWorkerApi): void {
    stopCurrent?.()
    const collector = collectorFactory()

    let stopped = false
    let pollTimer: ReturnType<typeof setTimeout> | undefined
    let eventPublishTimer: ReturnType<typeof setTimeout> | undefined
    let serialQueue: Promise<unknown> = Promise.resolve()
    let lastBarSig = ''
    let lastPostedDigest = ''
    let lastPostedAt = 0

    let currentEnv: ResolvedEnv | null = null
    let fastData: FastTelemetry | null = null
    let gcPreviewData: GcPreviewTelemetry | null = null
    let heavyStorageData: HeavyStorageTelemetry | null = null
    let healthData: HealthTelemetry | null = null
    let memoryData: MemoryDiagnostics | null = null
    let orchestrationData: OrchestrationTelemetry | null = null

    let gcPreviewUpdatedAt: number | null = null
    let heavyStorageUpdatedAt: number | null = null
    let healthUpdatedAt: number | null = null
    let memoryUpdatedAt: number | null = null
    let orchestrationUpdatedAt: number | null = null
    let lastManualGcAt: number | null = null
    let diskSamples: DiskSample[] = []
    let diskSamplesLoaded = false
    const replyCheckedAt = new Map<string, number>()
    let replyTracking: Promise<void> | null = null
    let diskSamplesFailed = false
    let rawAlertFingerprints: Set<string> | null = null
    // `.keep` toggles made while a storage scan was already running; the scan's older view of the
    // marker files must not undo them.
    const keepOverrides = new Map<string, { pinned: boolean; at: number }>()
    // Slow scans (du/triage ~20s, doctor/audit ~1s) run outside the action queue so a button
    // press never waits behind them; each keeps a single in-flight promise.
    const backgroundRuns = new Map<string, Promise<OpsSnapshot>>()
    let alertQueue: Promise<void> = Promise.resolve()
    let hostWorkspaces: {
      id: string
      kind: 'worktree' | 'folder'
      name: string
      project?: string | null
      path: string
      branch: string | null
      status?: {
        state: 'working' | 'permission' | 'done' | 'active' | 'inactive'
        unread: boolean
        terminalCount: number
        lastActivityAt: number | null
      }
    }[] = []

    const liveOverrides = new Map<string, LiveAgentOverride>()
    const busySet = new Set<string>()
    let lastNotice: ActionNotice | null = null
    let lastError: string | null = null

    let persisted: PersistedState = {
      version: 1,
      dismissed: {},
      notified: {},
      escalated: {},
      failedChats: {},
      botChatId: 'auto',
      botDispatchHistory: [],
      archivedBatches: [],
      archiveHistory: [],
      muted: {},
      replies: [],
      quietHours: { ...DEFAULT_QUIET_HOURS }
    }
    let persistedLoaded = false

    let currentSettings: OpsSettings = { ...DEFAULT_SETTINGS }
    let latestSnapshot: OpsSnapshot = buildSnapshot()

    function serial<T>(task: () => Promise<T>): Promise<T> {
      const next = serialQueue.then(task).catch(async (error) => {
        // Action handlers clear their busy flags in finally, even when a collector rejects.
        // Publish that state before the request error reaches the panel.
        await publish(false)
        throw error
      })
      serialQueue = next.catch(() => undefined)
      return next
    }

    async function loadPersisted(): Promise<PersistedState> {
      if (persistedLoaded) return persisted
      try {
        const raw = (await orca.storage.get(STATE_KEY)) as unknown as Partial<PersistedState> | null
        if (raw && raw.version === 1) {
          persisted = {
            version: 1,
            dismissed: raw.dismissed ?? {},
            notified: raw.notified ?? {},
            escalated: raw.escalated ?? {},
            failedChats: raw.failedChats ?? {},
            botChatId: typeof raw.botChatId === 'string' && raw.botChatId.trim() ? raw.botChatId.trim() : 'auto',
            botDispatchHistory: Array.isArray(raw.botDispatchHistory)
              ? raw.botDispatchHistory.slice(0, DISPATCH_HISTORY_LIMIT)
              : [],
            archivedBatches: Array.isArray(raw.archivedBatches)
              ? raw.archivedBatches.slice(0, ARCHIVED_BATCH_LIMIT)
              : [],
            archiveHistory: Array.isArray(raw.archiveHistory)
              ? raw.archiveHistory.slice(0, ARCHIVE_HISTORY_LIMIT)
              : [],
            muted: raw.muted && typeof raw.muted === 'object' ? raw.muted : {},
            replies: Array.isArray(raw.replies) ? raw.replies.slice(0, REPLY_LIMIT) : [],
            quietHours: normalizeQuietHours(raw.quietHours)
          }
          // Older unread answers to alert handoffs piled up before folding existed.
          if (foldSupersededReplies(persisted.replies)) await savePersisted()
        }
      } catch {
        // Storage unavailable in restricted test/host contexts; keep in-memory state.
      }
      persistedLoaded = true
      return persisted
    }

    async function loadDiskSamples(): Promise<void> {
      if (diskSamplesLoaded) return
      try {
        const raw = (await orca.storage.get(DISK_HISTORY_KEY)) as unknown
        const saved = Array.isArray(raw)
          ? raw.filter(
              (s): s is DiskSample =>
                Boolean(s) && typeof s === 'object' && Number.isFinite((s as DiskSample).t) && Number.isFinite((s as DiskSample).freePct)
            )
          : []
        // Merge with anything sampled while the store was unreadable.
        diskSamples = [...saved, ...diskSamples.filter((x) => !saved.some((y) => y.t === x.t))].sort((a, b) => a.t - b.t)
        diskSamplesLoaded = true
        diskSamplesFailed = false
      } catch {
        // Keep sampling in memory but never overwrite the stored history with a partial one.
        diskSamplesFailed = true
      }
    }

    /** One disk sample per 15 minutes, persisted so the trend survives worker restarts. */
    async function recordDiskSample(): Promise<void> {
      const disk = fastData?.disk
      if (!disk) return
      await loadDiskSamples()
      const prevLast = diskSamples[diskSamples.length - 1]?.t ?? 0
      const prevLength = diskSamples.length
      diskSamples = appendDiskSample(diskSamples, {
        t: Date.now(),
        freePct: disk.freePct,
        availBytes: disk.availBytes,
        totalBytes: disk.totalBytes
      })
      const changed = diskSamples.length !== prevLength || (diskSamples[diskSamples.length - 1]?.t ?? 0) !== prevLast
      if (changed && diskSamplesLoaded && !diskSamplesFailed) {
        try {
          await orca.storage.set(DISK_HISTORY_KEY, diskSamples as unknown as JsonValue)
        } catch {
          // Non-fatal: the trend just restarts after a worker restart.
        }
      }
    }

    function mergeTrashBatches(liveBatches: TrashBatch[]): TrashBatch[] {
      const liveIds = new Set(liveBatches.map((b) => b.id))
      const merged: TrashBatch[] = [...liveBatches]
      for (const old of persisted.archivedBatches) {
        if (!liveIds.has(old.id)) {
          merged.push({ ...old, inTrash: false })
        }
      }
      merged.sort((a, b) => b.createdAt - a.createdAt)
      return merged.slice(0, ARCHIVED_BATCH_LIMIT)
    }

    async function archiveSeenBatches(liveBatches: TrashBatch[]): Promise<void> {
      if (liveBatches.length === 0) return
      const existing = new Map(persisted.archivedBatches.map((b) => [b.id, b]))
      let changed = false
      for (const b of liveBatches) {
        const old = existing.get(b.id)
        if (!old || old.restoredAt !== b.restoredAt || old.restorableItems !== b.restorableItems || old.totalItems !== b.totalItems) {
          existing.set(b.id, { ...b, items: b.items.slice(0, 15) })
          changed = true
        }
      }
      if (!changed) return
      persisted.archivedBatches = [...existing.values()]
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, ARCHIVED_BATCH_LIMIT)
      await savePersisted()
    }

    async function savePersisted(): Promise<void> {
      try {
        await orca.storage.set(STATE_KEY, persisted as unknown as JsonValue)
      } catch {
        // Ignore non-fatal persistence errors.
      }
    }

    async function readSettings(): Promise<OpsSettings> {
      try {
        const raw = await orca.settings.get()
        const mode = raw.botAlertMode
        const botAlertMode: BotAlertMode =
          mode === 'critical' || mode === 'manual' || mode === 'all' ? mode : DEFAULT_SETTINGS.botAlertMode
        const num = (v: unknown, def: number, min: number, max: number) => {
          const n = typeof v === 'number' ? v : Number(v)
          return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def
        }
        currentSettings = {
          botName: typeof raw.botName === 'string' && raw.botName.trim() ? raw.botName.trim() : DEFAULT_SETTINGS.botName,
          botChatId: persisted.botChatId || DEFAULT_SETTINGS.botChatId,
          botAlertMode,
          desktopNotifications: raw.desktopNotifications !== false,
          diskWarnFreePercent: Math.round(num(raw.diskWarnFreePercent, DEFAULT_SETTINGS.diskWarnFreePercent, 5, 50)),
          waitingAlertMinutes: Math.round(num(raw.waitingAlertMinutes, DEFAULT_SETTINGS.waitingAlertMinutes, 1, 240)),
          gcSpikeGiB: num(raw.gcSpikeGiB, DEFAULT_SETTINGS.gcSpikeGiB, 1, 100),
          gcIntervalHours: num(raw.gcIntervalHours, DEFAULT_SETTINGS.gcIntervalHours, 0.5, 48),
          autoRefreshSeconds: Math.round(num(raw.autoRefreshSeconds, DEFAULT_SETTINGS.autoRefreshSeconds, 15, 600)),
          quietHours: normalizeQuietHours(persisted.quietHours)
        }
      } catch {
        currentSettings = {
          ...DEFAULT_SETTINGS,
          botChatId: persisted.botChatId || DEFAULT_SETTINGS.botChatId,
          quietHours: normalizeQuietHours(persisted.quietHours)
        }
      }
      return currentSettings
    }

    function mapHostState(raw?: string | null): LiveWorkspaceState {
      switch (raw) {
        case 'working':
          return 'working'
        case 'permission':
        case 'waiting':
          return 'waiting'
        case 'blocked':
          return 'blocked'
        case 'done':
          return 'done'
        case 'active':
          return 'active'
        default:
          return 'inactive'
      }
    }

    function buildWorkspaceAliasMap(): {
      aliasToId: Map<string, string>
      pathToId: Map<string, string>
    } {
      const aliasToId = new Map<string, string>()
      const pathToId = new Map<string, string>()
      for (const ws of hostWorkspaces) {
        aliasToId.set(ws.id, ws.id)
        if (ws.path) pathToId.set(ws.path, ws.id)
      }
      for (const ps of fastData?.worktreePs ?? []) {
        const resolved =
          (ps.canonicalId && aliasToId.get(ps.canonicalId)) ||
          (ps.worktreeId && aliasToId.get(ps.worktreeId)) ||
          (ps.path && pathToId.get(ps.path)) ||
          ps.canonicalId ||
          ps.worktreeId
        if (!resolved) continue
        if (ps.canonicalId) aliasToId.set(ps.canonicalId, resolved)
        if (ps.worktreeId) aliasToId.set(ps.worktreeId, resolved)
        if (ps.path && !pathToId.has(ps.path)) pathToId.set(ps.path, resolved)
      }
      return { aliasToId, pathToId }
    }

    function mergeLiveWorkspaces(
      nowMs: number,
      aliasToId: Map<string, string>
    ): LiveWorkspace[] {
      const psByCanonical = new Map<string, NonNullable<FastTelemetry['worktreePs']>[number]>()
      const psByLegacy = new Map<string, NonNullable<FastTelemetry['worktreePs']>[number]>()
      const psByPath = new Map<string, NonNullable<FastTelemetry['worktreePs']>[number]>()
      for (const row of fastData?.worktreePs ?? []) {
        if (row.canonicalId) psByCanonical.set(row.canonicalId, row)
        if (row.worktreeId) psByLegacy.set(row.worktreeId, row)
        if (row.path) psByPath.set(row.path, row)
      }
      const memById = new Map<string, { memoryBytes: number; cpuPct: number }>()
      for (const m of memoryData?.worktrees ?? []) {
        const canon = aliasToId.get(m.worktreeId) ?? m.worktreeId
        memById.set(canon, { memoryBytes: m.memoryBytes, cpuPct: m.cpuPct })
        memById.set(m.worktreeId, { memoryBytes: m.memoryBytes, cpuPct: m.cpuPct })
      }

      const list: LiveWorkspace[] = []
      const seenIds = new Set<string>()
      const seenPaths = new Set<string>()

      for (const ws of hostWorkspaces) {
        const ps = psByCanonical.get(ws.id) ?? psByLegacy.get(ws.id) ?? psByPath.get(ws.path)
        seenIds.add(ws.id)
        if (ps?.canonicalId) seenIds.add(ps.canonicalId)
        if (ps?.worktreeId) seenIds.add(ps.worktreeId)
        if (ws.path) seenPaths.add(ws.path)

        const ov = liveOverrides.get(ws.id) ?? (ps?.worktreeId ? liveOverrides.get(ps.worktreeId) : undefined)
        const mem = memById.get(ws.id) ?? (ps?.worktreeId ? memById.get(ps.worktreeId) : undefined)

        let state = mapHostState(ws.status?.state ?? ps?.agentState ?? ps?.status)
        const hostActivityAt = ws.status?.lastActivityAt ?? ps?.lastActivityAt ?? null
        let stateStartedAt = ps?.stateStartedAt ?? hostActivityAt

        // Only apply in-memory event override if it is at least as recent as both ps and host activity.
        const newestBaseline = Math.max(ps?.stateStartedAt ?? 0, hostActivityAt ?? 0)
        if (ov && ov.receivedAt >= newestBaseline) {
          state = ov.state
          stateStartedAt = ov.stateStartedAt
        }

        const waitingMinutes =
          state === 'waiting' && stateStartedAt !== null
            ? Math.max(0, Math.floor((nowMs - stateStartedAt) / MIN_MS))
            : null

        list.push({
          id: ws.id,
          name: ws.name || ps?.displayName || ws.branch || ws.path,
          project: ws.project || ps?.repo || '',
          kind: ws.kind,
          path: ws.path,
          branch: ws.branch ?? (ps?.branch || null),
          state,
          stateStartedAt,
          lastActivityAt: hostActivityAt,
          unread: Boolean(ws.status?.unread || ps?.unread),
          terminalCount: ws.status?.terminalCount ?? 0,
          bot: ps?.bot ?? null,
          linkedPR: ps?.linkedPR ?? null,
          agentType: ps?.agentType ?? null,
          lastMessage: ps?.lastMessage ?? null,
          waitingMinutes,
          memoryBytes: mem?.memoryBytes ?? null,
          cpuPct: mem?.cpuPct ?? null,
          terminalId: ov?.terminalId ?? null
        })
      }

      // Include any worktreePs rows genuinely absent from hostWorkspaces (deduped by canonicalId, worktreeId & path).
      for (const ps of fastData?.worktreePs ?? []) {
        const id = ps.canonicalId || ps.worktreeId
        if (!id) continue
        if (seenIds.has(id) || (ps.worktreeId && seenIds.has(ps.worktreeId))) continue
        if (ps.path && seenPaths.has(ps.path)) continue
        seenIds.add(id)
        if (ps.worktreeId) seenIds.add(ps.worktreeId)
        if (ps.path) seenPaths.add(ps.path)

        const ov = liveOverrides.get(id) ?? liveOverrides.get(ps.worktreeId)
        const mem = memById.get(id) ?? memById.get(ps.worktreeId)
        const baseline = Math.max(ps.stateStartedAt ?? 0, ps.lastActivityAt ?? 0)
        const useOv = Boolean(ov && ov.receivedAt >= baseline)
        const state = useOv && ov ? ov.state : mapHostState(ps.agentState ?? ps.status)
        const stateStartedAt = useOv && ov ? ov.stateStartedAt : (ps.stateStartedAt ?? ps.lastActivityAt)
        list.push({
          id,
          name: ps.displayName || ps.branch || ps.path,
          project: ps.repo,
          kind: id.startsWith('folder:') ? 'folder' : 'worktree',
          path: ps.path,
          branch: ps.branch || null,
          state,
          stateStartedAt,
          lastActivityAt: ps.lastActivityAt,
          unread: ps.unread,
          terminalCount: 0,
          bot: ps.bot,
          linkedPR: ps.linkedPR,
          agentType: ps.agentType,
          lastMessage: ps.lastMessage,
          waitingMinutes:
            state === 'waiting' && stateStartedAt !== null
              ? Math.max(0, Math.floor((nowMs - stateStartedAt) / MIN_MS))
              : null,
          memoryBytes: mem?.memoryBytes ?? null,
          cpuPct: mem?.cpuPct ?? null,
          terminalId: ov?.terminalId ?? null
        })
      }

      const priority: Record<LiveWorkspaceState, number> = {
        waiting: 0,
        blocked: 1,
        working: 2,
        done: 3,
        active: 4,
        inactive: 5
      }
      list.sort((a, b) => {
        if (priority[a.state] !== priority[b.state]) return priority[a.state] - priority[b.state]
        return (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
      })
      return list
    }

    function buildSnapshot(): OpsSnapshot {
      const nowMs = Date.now()
      const { aliasToId, pathToId } = buildWorkspaceAliasMap()
      const allWorkspaces = mergeLiveWorkspaces(nowMs, aliasToId)
      const storage = buildStorageOffenders({
        triage: heavyStorageData?.triage ?? null,
        gcDryRun: gcPreviewData?.gcDryRun ?? null,
        orcaPreview: gcPreviewData?.orcaCleanupPreview ?? null,
        extraDirs: heavyStorageData?.extraDirs ?? [],
        workspacePathToId: pathToId,
        workspaceIdByAlias: aliasToId,
        workspaceRoot: currentEnv?.workspaceRoot ?? '',
        homeDir: currentEnv?.homeDir ?? ''
      })

      const intervalSec = currentEnv?.gcIntervalSec ?? Math.round(currentSettings.gcIntervalHours * 3600)
      const lastRunAt = fastData?.gcStampSec ? fastData.gcStampSec * 1000 : null
      const nextRunAt = computeNextGcAt(fastData?.gcStampSec ?? null, intervalSec, currentSettings.gcIntervalHours)

      const doctor = healthData?.doctor ?? {
        checkedAt: null,
        ok: null,
        attention: [],
        advice: [],
        error: null
      }
      const audit = healthData?.audit ?? {
        checkedAt: null,
        healthy: null,
        globalRulesInSync: null,
        globalTokens: 0,
        skillsCount: 0,
        skillsTokens: 0,
        oversizedSkills: [],
        mcpClaude: 0,
        mcpCodex: 0,
        projectsAudited: 0,
        attention: [],
        advice: [],
        flaggedProjects: [],
        error: null
      }

      // Drop dismissed fingerprints older than 24 hours.
      const dismissedSet = new Set<string>()
      for (const [fp, at] of Object.entries(persisted.dismissed)) {
        if (nowMs - at < 24 * HOUR_MS) dismissedSet.add(fp)
      }
      const mutedSet = new Set(Object.keys(persisted.muted))

      const ephemeralSimulators = gcPreviewData?.gcDryRun?.ephemeralSimulators ?? []
      const runningQemu = fastData?.runningQemu ?? []

      const wsById = new Map(hostWorkspaces.map((w) => [w.id, w]))
      const stalledWorkers = orchestrationData
        ? findStalledWorkers(orchestrationData.rows, (raw) => {
            const [, rawPath = ''] = raw.split('::')
            const id = aliasToId.get(raw) ?? (rawPath ? pathToId.get(rawPath) : undefined) ?? null
            const ws = id ? wsById.get(id) : undefined
            return { id, name: ws?.name ?? rawPath.split('/').pop() ?? raw, path: ws?.path ?? rawPath }
          })
        : []
      const orchestration: OrchestrationSummary = {
        checkedAt: orchestrationUpdatedAt,
        active: orchestrationData?.active ?? 0,
        reclaimable: orchestrationData?.reclaimable ?? 0,
        stalled: stalledWorkers,
        error: orchestrationData?.error ?? null
      }

      for (const o of storage.topOffenders) {
        const ov = keepOverrides.get(o.path)
        if (ov) o.pinned = ov.pinned
      }

      const recentBatches = mergeTrashBatches(fastData?.trashBatches ?? [])
      const rawAlerts = evaluateAlerts({
        disk: fastData?.disk ?? null,
        jobs: fastData?.jobs ?? [],
        doctor,
        audit,
        workspaces: allWorkspaces,
        ephemeralSimulators,
        runningQemu,
        recentRuns: fastData?.hygieneHistory.runs ?? [],
        recentBatches,
        legacyTotalBytes: storage.legacyTotalBytes,
        strandedTotalBytes: storage.strandedTotalBytes,
        settings: currentSettings,
        nowMs,
        dismissedFingerprints: dismissedSet,
        escalatedMap: persisted.escalated,
        stalledWorkers
      })
      rawAlertFingerprints = new Set(rawAlerts.map((a) => a.fingerprint))
      const alerts = rawAlerts.filter((a) => !mutedSet.has(a.fingerprint))
      const mutedAlerts: MutedAlert[] = Object.entries(persisted.muted)
        .map(([fingerprint, m]) => ({ fingerprint, title: m.title, at: m.at }))
        .sort((a, b) => b.at - a.at)

      const activeAlerts = alerts.filter((a) => !a.dismissed)
      const waitThreshold = currentSettings.waitingAlertMinutes

      // Attach resolved workspaceId onto memory rows so clicking always opens the right workspace.
      const resolvedMemory: MemoryDiagnostics | null = memoryData
        ? {
            ...memoryData,
            worktrees: memoryData.worktrees.slice(0, 20).map((m) => ({
              ...m,
              workspaceId: aliasToId.get(m.worktreeId) ?? null
            }))
          }
        : null

      // Keep Orca cleanup preview compact inside the panel payload (sizes are already in storage.topOffenders).
      const compactPreview = gcPreviewData?.orcaCleanupPreview
        ? {
            ...gcPreviewData.orcaCleanupPreview,
            rows: gcPreviewData.orcaCleanupPreview.rows
              .filter((r) => r.outcome !== 'kept' || r.reason === 'merged')
              .slice(0, 20)
          }
        : null

      // Panel pushes stay well under Orca's 256 KiB post limit: idle workspaces lose their last
      // message, long reasons are cut, and the list keeps every busy workspace plus recent idle ones.
      const busyStates = new Set<LiveWorkspaceState>(['waiting', 'blocked', 'working'])
      const panelWorkspaces = allWorkspaces.slice(0, PANEL_WORKSPACES_LIMIT).map((w) =>
        busyStates.has(w.state) ? w : { ...w, lastMessage: null }
      )
      const panelOffenders = storage.topOffenders
        .slice(0, PANEL_OFFENDERS_LIMIT)
        .map((o) => (o.reason.length > 140 ? { ...o, reason: `${o.reason.slice(0, 139)}…` } : o))

      return {
        generatedAt: nowMs,
        status: !fastData ? (lastError ? 'error' : 'loading') : lastError ? 'degraded' : 'ready',
        error: lastError,
        settings: currentSettings,
        hygieneConfig:
          currentEnv?.hygieneConfig ??
          normalizeHygieneConfig({ gcIntervalHours: currentSettings.gcIntervalHours }),
        counts: {
          criticalAlerts: activeAlerts.filter((a) => a.severity === 'critical').length,
          warnAlerts: activeAlerts.filter((a) => a.severity === 'warning').length,
          workingAgents: allWorkspaces.filter((w) => w.state === 'working').length,
          waitingAgents: allWorkspaces.filter((w) => w.state === 'waiting').length,
          blockedAgents: allWorkspaces.filter((w) => w.state === 'blocked').length,
          staleWaitingAgents: allWorkspaces.filter(
            (w) => w.state === 'waiting' && (w.waitingMinutes ?? 0) >= waitThreshold
          ).length,
          reclaimableBytes: gcPreviewData?.gcDryRun?.reclaimableBytes ?? 0,
          trashBatches: recentBatches.filter((b) => b.inTrash && !b.restoredAt && (b.restorableItems ?? b.totalItems) > 0).length
        },
        disk: fastData?.disk ?? null,
        diskTrend: computeDiskTrend(diskSamples, currentSettings.diskWarnFreePercent, nowMs),
        cleanup: {
          governor: {
            lastRunAt,
            lastManualGcAt,
            nextRunAt,
            intervalSec,
            lastState: fastData?.gcLastState ?? null,
            lastMessage: fastData?.gcLastMessage ?? null,
            dryRun: gcPreviewData?.gcDryRun ?? null,
            dryRunAt: gcPreviewUpdatedAt,
            historyRuns: fastData?.hygieneHistory.runs ?? [],
            trendDays: fastData?.hygieneHistory.trendDays ?? [],
            recentBatches: compactTrashBatches(recentBatches),
            totalReclaimed24hBytes: fastData?.hygieneHistory.totalReclaimed24hBytes ?? 0,
            totalReclaimed7dBytes: fastData?.hygieneHistory.totalReclaimed7dBytes ?? 0,
            totalReclaimed24hItems: fastData?.hygieneHistory.totalReclaimed24hItems ?? 0
          },
          orca: {
            nextRunAt: fastData?.orcaCleanupReport.nextRunAt ?? null,
            lastRun: fastData?.orcaCleanupReport.lastRun ?? null,
            earlierRuns: fastData?.orcaCleanupReport.earlierRuns ?? [],
            preview: compactPreview,
            error: fastData?.orcaCleanupReport.error ?? null
          }
        },
        storage: {
          scannedAt: heavyStorageUpdatedAt,
          ...storage,
          topOffenders: panelOffenders
        },
        live: {
          bots: (fastData?.bots ?? []).map((b) => ({
            ...b,
            workspaceId: allWorkspaces.find((w) => w.bot === b.name && w.kind === 'folder')?.id ?? allWorkspaces.find((w) => w.bot === b.name)?.id ?? null
          })),
          totalWorkspaceCount: allWorkspaces.length,
          workspaces: panelWorkspaces,
          memory: resolvedMemory,
          testDevices: {
            ephemeralSimulators,
            runningQemu,
            activeLeases: fastData?.activeLeases ?? []
          },
          orchestration
        },
        health: {
          jobs: fastData?.jobs ?? [],
          doctor,
          audit
        },
        alerts,
        mutedAlerts,
        replies: persisted.replies,
        botDispatchHistory: persisted.botDispatchHistory,
        archiveHistory: persisted.archiveHistory,
        busyActions: [...busySet],
        lastActionNotice: lastNotice
      }
    }

    /**
     * "Mute until it changes": once a muted alert has stopped firing for 45 minutes (longer than
     * the slowest data source refreshes), the mute is dropped so the next occurrence alerts again.
     */
    function sweepResolvedMutes(): boolean {
      if (!rawAlertFingerprints || !fastData || healthUpdatedAt === null) return false
      const now = Date.now()
      let changed = false
      for (const [fp, m] of Object.entries(persisted.muted)) {
        if (rawAlertFingerprints.has(fp)) {
          if (m.missingSince) {
            m.missingSince = null
            changed = true
          }
        } else if (!m.missingSince) {
          m.missingSince = now
          changed = true
        } else if (now - m.missingSince >= MUTE_RESOLVED_MS) {
          delete persisted.muted[fp]
          changed = true
        }
      }
      return changed
    }

    async function publish(checkAutoAlerts = false, forcePost = false): Promise<OpsSnapshot> {
      latestSnapshot = buildSnapshot()
      if (sweepResolvedMutes()) {
        await savePersisted()
        latestSnapshot = buildSnapshot()
      }
      if (checkAutoAlerts && !stopped) {
        await processAlerts(latestSnapshot)
        latestSnapshot = buildSnapshot()
      }
      const digest = JSON.stringify({ ...latestSnapshot, generatedAt: 0 })
      // Unchanged snapshots are skipped, but a heartbeat every 2 minutes keeps "updated …" honest.
      if (forcePost || digest !== lastPostedDigest || Date.now() - lastPostedAt > HEARTBEAT_MS) {
        lastPostedDigest = digest
        lastPostedAt = Date.now()
        orca.panels.post('ops.changed', latestSnapshot)
      }
      const bar = buildStatusBarState(latestSnapshot, Date.now())
      const sig = JSON.stringify(bar)
      if (sig !== lastBarSig && orca.host.has('statusBar.update')) {
        lastBarSig = sig
        await orca.host.call('statusBar.update', { id: 'ops-radar', ...bar }).catch(() => undefined)
      }
      return latestSnapshot
    }

    function waitBrief(ms: number): Promise<void> {
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms)
        ;(timer as unknown as { unref?: () => void })?.unref?.()
      })
    }

    /** Log a dispatch and, for a successful handoff, start waiting for the Bot's answer. */
    function recordDispatch(params: {
      id: string
      at: number
      botName: string
      mode: 'handoff' | 'status'
      auto: boolean
      subject: string
      alertCount: number
      route: BotChatSelection
      res: { ok: boolean; error: string | null; chatId?: string | null }
    }): void {
      const chatId = params.res.chatId || params.route.chatId || null
      const record: BotDispatchRecord = {
        id: params.id,
        at: params.at,
        botName: params.botName,
        chatId,
        chatTitle: params.route.chatTitle,
        fallbackFromHome: params.route.fellBackFromHome,
        mode: params.mode,
        auto: params.auto,
        subject: params.subject,
        alertCount: params.alertCount,
        ok: params.res.ok,
        error: params.res.error
      }
      persisted.botDispatchHistory = [record, ...persisted.botDispatchHistory].slice(0, DISPATCH_HISTORY_LIMIT)
      if (params.res.ok && params.mode === 'handoff') {
        const reply: BotReply = {
          id: params.id,
          sentAt: params.at,
          repliedAt: null,
          botName: params.botName,
          chatId,
          chatTitle: params.route.chatTitle,
          subject: params.subject,
          alertCount: params.alertCount,
          auto: params.auto,
          status: 'pending',
          text: '',
          seen: false
        }
        persisted.replies = [reply, ...persisted.replies].slice(0, REPLY_LIMIT)
      }
    }

    /**
     * Read the Bot's answers back into the panel. A chat only gets read when it shows activity
     * after the handoff, at most every 45s per reply, and a reply counts once the turn is done.
     */
    /** Runs reply tracking beside the action queue; one pass at a time. */
    function scheduleReplyTracking(): void {
      if (replyTracking || stopped) return
      if (!persisted.replies.some((r) => r.status === 'pending')) return
      replyTracking = trackReplies()
        .then(async (changed) => {
          if (changed && !stopped) await publish(false)
        })
        .catch((err) => orca.log(`reply tracking failed: ${err instanceof Error ? err.message : String(err)}`))
        .finally(() => {
          replyTracking = null
        })
    }

    async function trackReplies(): Promise<boolean> {
      if (!currentEnv || typeof collector.readConversation !== 'function') return false
      const env = currentEnv
      const read = collector.readConversation.bind(collector)
      const now = Date.now()
      let dirty = false
      let reads = 0
      const freshlyReady: BotReply[] = []
      for (const reply of persisted.replies) {
        if (reply.status !== 'pending') continue
        if (now - reply.sentAt > REPLY_EXPIRE_MS) {
          reply.status = 'expired'
          dirty = true
          continue
        }
        const bot = (fastData?.bots ?? []).find((b) => b.name === reply.botName)
        if (now - (replyCheckedAt.get(reply.id) ?? 0) < REPLY_POLL_MS) continue
        if (!reply.chatId && bot) {
          // A `--chat new` handoff: Orca titles the new chat from the message header, so find it
          // by reading the chats that appeared after the send and looking for our marker.
          replyCheckedAt.set(reply.id, now)
          const candidates = bot.chats
            .filter((c) => !c.home && !c.closed && (c.lastActivityAt ?? 0) >= reply.sentAt - 5_000)
            .slice(0, 3)
          for (const c of candidates) {
            if (reads >= REPLY_READS_PER_PASS) break
            reads += 1
            const conv = await read(env, c.id).catch(() => null)
            if (conv && conversationHasMarker(conv.entries, replyMarker(reply.id))) {
              reply.chatId = c.id
              reply.chatTitle = c.displayTitle || c.title
              dirty = true
              break
            }
          }
        }
        if (!reply.chatId) continue
        const chat = bot?.chats.find((c) => c.id === reply.chatId)
        if (chat && (chat.lastActivityAt ?? 0) < reply.sentAt) continue
        if (reads >= REPLY_READS_PER_PASS) break
        reads += 1
        replyCheckedAt.set(reply.id, now)

        const conv = await read(env, reply.chatId).catch(() => null)
        if (!conv) continue
        let state = conv.state
        if (!state) {
          for (const row of fastData?.worktreePs ?? []) {
            const st = row.sessionStates?.find((s) => s.orcaSessionId === reply.chatId)
            if (st?.activityStatus === 'done' || st?.outcome === 'success') state = 'done'
          }
        }
        const found = extractBotReply(conv.entries, replyMarker(reply.id), state)
        if (found.status === 'ready') {
          reply.status = 'ready'
          reply.text = found.text.length > REPLY_TEXT_LIMIT ? `${found.text.slice(0, REPLY_TEXT_LIMIT)}…` : found.text
          reply.repliedAt = now
          reply.seen = false
          freshlyReady.push(reply)
          dirty = true
        }
      }
      if (freshlyReady.length > 0) foldSupersededReplies(persisted.replies)
      const unseenReady = freshlyReady.filter((r) => !r.seen)
      if (unseenReady.length > 0 && !stopped) {
        const first = unseenReady[0]
        lastNotice = {
          tone: 'info',
          message: `${first.botName} 已回复「${first.subject.replace(/^\[Ops Radar\]\s*/, '')}」，在面板里查看`,
          at: now
        }
        if (
          currentSettings.desktopNotifications &&
          !isQuietTime(currentSettings.quietHours, new Date(now)) &&
          orca.host.has('notifications.show')
        ) {
          const preview =
            first.text.replace(/[#*`>_-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 140) || '已处理完，打开聊天查看'
          await orca.host
            .call('notifications.show', { title: `${first.botName} 回复了 Ops Radar`, body: preview })
            .catch(() => undefined)
        }
      }
      if (dirty) await savePersisted()
      return dirty
    }

    async function dispatchBotMessage(params: {
      botName: string
      subject: string
      body: string
      mode: 'handoff' | 'status'
      explicitChatId?: string
      newChat?: boolean
    }): Promise<{ res: { ok: boolean; error: string | null; chatId?: string | null }; route: BotChatSelection }> {
      if (!currentEnv) throw { code: 'unavailable' }
      const now = Date.now()
      const bot = (fastData?.bots ?? []).find((b) => b.name === params.botName) ?? null
      const preference = params.newChat ? 'new' : params.explicitChatId || currentSettings.botChatId || 'auto'

      let route = selectBotChat({
        bot,
        preference,
        failedCooldown: persisted.failedChats,
        nowMs: now
      })

      const sentAt = Date.now()
      let res = await collector.sendToBot(currentEnv, {
        botName: params.botName,
        subject: params.subject,
        body: params.body,
        mode: params.mode,
        chatId: route.chatArg
      })

      // Automatic fallback if primary/Home chat failed immediately or hit a 0s quota/rate limit right after send.
      if (preference === 'auto' && !route.fellBackFromHome) {
        let needsFallback = !res.ok
        if (
          res.ok &&
          params.mode !== 'status' &&
          route.chatId &&
          !stopped &&
          typeof collector.checkChatFailed === 'function'
        ) {
          await waitBrief(2_500)
          if (!stopped) {
            needsFallback = await collector.checkChatFailed(currentEnv, route.chatId, sentAt).catch(() => false)
          }
        }
        if (needsFallback && !stopped) {
          if (route.chatId) {
            persisted.failedChats[route.chatId] = Date.now()
            const targetChat = bot?.chats.find((c) => c.id === route.chatId)
            if (targetChat) {
              targetChat.failed = true
              targetChat.failedAt = Date.now()
            }
          }
          const fallback = pickFallbackBotChat({
            bot,
            excludeChatId: route.chatId,
            avoidAgent: route.chatAgent,
            failedCooldown: persisted.failedChats,
            nowMs: Date.now()
          })
          const retryRes = await collector.sendToBot(currentEnv, {
            botName: params.botName,
            subject: params.subject,
            body: params.body,
            mode: params.mode,
            chatId: fallback.chatArg
          })
          if (retryRes.ok) {
            route = fallback
            res = retryRes
          }
        }
      }

      return { res, route }
    }

    /** Alerts from the fast lane and the background lane are handled one batch at a time. */
    function processAlerts(snap: OpsSnapshot): Promise<void> {
      const run = alertQueue.then(() => processAlertsNow(snap))
      alertQueue = run.catch(() => undefined)
      return run
    }

    async function processAlertsNow(snap: OpsSnapshot): Promise<void> {
      const now = Date.now()
      const active = snap.alerts.filter((a) => !a.dismissed)
      let stateDirty = false
      // Quiet hours hold notifications and auto-handoffs back without marking them sent, so
      // whatever is still wrong when the window ends goes out then.
      if (isQuietTime(currentSettings.quietHours, new Date(now))) return

      // 1. Desktop notifications (grouped, deduplicated per 6h)
      if (currentSettings.desktopNotifications && orca.host.has('notifications.show')) {
        const freshForNotify = active.filter(
          (a) =>
            (a.severity === 'critical' || a.severity === 'warning') &&
            now - (persisted.notified[a.fingerprint] ?? 0) >= ALERT_COOLDOWN_MS
        )
        if (freshForNotify.length > 0) {
          const top = freshForNotify[0]
          const title =
            freshForNotify.length === 1
              ? `Ops Radar · ${top.title}`
              : `Ops Radar · ${freshForNotify.length} 项告警需要关注`
          const body =
            freshForNotify.length === 1
              ? top.detail
              : freshForNotify.slice(0, 3).map((a) => `• ${a.title}`).join('\n')
          await orca.host.call('notifications.show', { title, body }).catch(() => undefined)
          for (const a of freshForNotify) persisted.notified[a.fingerprint] = now
          stateDirty = true
        }
      }

      // 2. Automatic Bot handoff (respects botAlertMode + 6h dedup cooldown)
      if (currentEnv && currentSettings.botAlertMode !== 'manual' && currentSettings.botName) {
        const eligible: OpsAlert[] = active.filter((a) => {
          const matchesMode =
            currentSettings.botAlertMode === 'all'
              ? a.severity === 'critical' || a.severity === 'warning'
              : a.severity === 'critical'
          if (!matchesMode) return false
          return now - (persisted.escalated[a.fingerprint] ?? 0) >= ALERT_COOLDOWN_MS
        })
        if (eligible.length > 0) {
          const dispatchId = newId(now)
          const brief = buildBotEscalationBrief({ alerts: eligible, snapshot: snap, dispatchId })
          const { res, route } = await dispatchBotMessage({
            botName: currentSettings.botName,
            subject: brief.subject,
            body: brief.body,
            mode: 'handoff'
          })
          recordDispatch({
            id: dispatchId,
            at: now,
            botName: currentSettings.botName,
            mode: 'handoff',
            auto: true,
            subject: brief.subject,
            alertCount: eligible.length,
            route,
            res
          })
          if (res.ok) {
            for (const a of eligible) persisted.escalated[a.fingerprint] = now
            lastNotice = {
              tone: 'info',
              message: route.fellBackFromHome
                ? `主聊天异常/额度受限，已自动切至 ${currentSettings.botName} · ${route.chatTitle} 分析（${eligible.length} 项告警）`
                : `已自动将 ${eligible.length} 项告警交给 ${currentSettings.botName} · ${route.chatTitle} 分析反馈`,
              at: now
            }
          } else {
            orca.log(`auto bot escalation failed: ${res.error ?? 'unknown'}`)
          }
          stateDirty = true
        }
      }

      if (stateDirty) await savePersisted()
    }

    async function fetchHostWorkspaces(): Promise<void> {
      if (!orca.host.has('workspace.list')) return
      try {
        const res = await orca.host.call('workspace.list', { includeStatus: true })
        hostWorkspaces = res.workspaces
      } catch {
        try {
          const res = await orca.host.call('workspace.list')
          hostWorkspaces = res.workspaces
        } catch {
          // Keep previous list on transient host failure.
        }
      }
    }

    /** Fast, gc and memory scopes; runs inside the action queue (each takes a second or two). */
    async function refreshScope(scope: RefreshScope, checkAlerts = false, silentBusy = false): Promise<OpsSnapshot> {
      if (scope === 'storage' || scope === 'health') return runBackground(scope, checkAlerts, silentBusy)
      await loadPersisted()
      await readSettings()
      const tag = `refresh:${scope}`
      if (!silentBusy) {
        busySet.add(tag)
        await publish(false, true)
      }

      try {
        if (scope === 'fast' || scope === 'all' || !currentEnv) {
          const [fast] = await Promise.all([
            collector.collectFast(currentSettings.gcIntervalHours),
            fetchHostWorkspaces()
          ])
          fastData = fast
          currentEnv = fast.env
          lastError = null
          await archiveSeenBatches(fast.trashBatches)
          await recordDiskSample()
          scheduleReplyTracking()
        }

        if (currentEnv) {
          const env = currentEnv
          const tasks: Promise<void>[] = []
          if (scope === 'gc' || scope === 'all') {
            tasks.push(
              collector.collectGcAndPreview(env).then((gp) => {
                gcPreviewData = gp
                gcPreviewUpdatedAt = Date.now()
              })
            )
            if (typeof collector.collectOrchestration === 'function') {
              tasks.push(
                collector
                  .collectOrchestration(env)
                  .then((orch) => {
                    orchestrationData = orch
                    orchestrationUpdatedAt = Date.now()
                  })
                  .catch(() => undefined)
              )
            }
          }
          if (scope === 'memory' || scope === 'all') {
            tasks.push(
              collector.collectMemory(env).then((mem) => {
                if (mem) {
                  memoryData = mem
                  memoryUpdatedAt = Date.now()
                }
              })
            )
          }
          if (tasks.length > 0) await Promise.all(tasks)
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'refresh_failed'
        orca.log(`refresh(${scope}) failed: ${lastError}`)
      } finally {
        busySet.delete(tag)
      }
      if (scope === 'all' && !stopped) {
        void runBackground('health', checkAlerts, silentBusy)
        if (heavyStorageUpdatedAt === null || Date.now() - heavyStorageUpdatedAt >= HEAVY_STORAGE_REFRESH_MS) {
          void runBackground('storage', checkAlerts, silentBusy)
        }
      }
      return publish(checkAlerts)
    }

    /** Slow scans: one in flight per scope, never holding up the action queue. */
    function runBackground(scope: 'storage' | 'health', checkAlerts: boolean, silentBusy: boolean): Promise<OpsSnapshot> {
      const existing = backgroundRuns.get(scope)
      if (existing) return existing
      const run = (async () => {
        const tag = `refresh:${scope}`
        await loadPersisted()
        if (!currentEnv) {
          // Started before the first fast refresh finished: resolve the environment directly
          // rather than queueing behind the action lane.
          const fast = await collector.collectFast(currentSettings.gcIntervalHours).catch(() => null)
          if (fast && !currentEnv) {
            fastData = fast
            currentEnv = fast.env
          }
        }
        if (!currentEnv) return publish(false)
        const env = currentEnv
        if (!silentBusy) {
          busySet.add(tag)
          await publish(false, true)
        }
        try {
          if (scope === 'storage') {
            const startedAt = Date.now()
            heavyStorageData = await collector.collectHeavyStorage(env)
            heavyStorageUpdatedAt = Date.now()
            for (const [p, ov] of keepOverrides) if (ov.at < startedAt) keepOverrides.delete(p)
          } else {
            healthData = await collector.collectHealth(env)
            healthUpdatedAt = Date.now()
          }
        } catch (err) {
          orca.log(`refresh(${scope}) failed: ${err instanceof Error ? err.message : String(err)}`)
        } finally {
          busySet.delete(tag)
        }
        return publish(checkAlerts)
      })()
      backgroundRuns.set(scope, run)
      void run.finally(() => backgroundRuns.delete(scope)).catch(() => undefined)
      return run
    }

    function scheduleNextPoll(): void {
      if (stopped) return
      clearTimeout(pollTimer)
      const delayMs = currentSettings.autoRefreshSeconds * 1000
      pollTimer = setTimeout(() => {
        void serial(async () => {
          const needGc = gcPreviewUpdatedAt === null || Date.now() - gcPreviewUpdatedAt >= GC_PREVIEW_REFRESH_MS
          await refreshScope('fast', true, true)
          if (needGc) await refreshScope('gc', true, true)
        }).finally(() => {
          if (stopped) return
          const now = Date.now()
          if (heavyStorageUpdatedAt === null || now - heavyStorageUpdatedAt >= HEAVY_STORAGE_REFRESH_MS) {
            void runBackground('storage', true, true)
          }
          if (healthUpdatedAt === null || now - healthUpdatedAt >= HEALTH_REFRESH_MS) {
            void runBackground('health', true, true)
          }
          scheduleNextPoll()
        })
      }, delayMs)
      ;(pollTimer as unknown as { unref?: () => void })?.unref?.()
    }

    async function handleRunGc(mode: GcMode, apply: boolean): Promise<OpsSnapshot> {
      if (!currentEnv) await refreshScope('fast', false)
      if (!currentEnv) throw { code: 'unavailable' }
      const tag = `gc:${mode}:${apply ? 'apply' : 'dry'}`
      busySet.add(tag)
      try {
        await publish(false)
        const report = await collector.runGovernorGc(currentEnv, mode, apply)
        const applied = report.execution === 'applied'
        const preview = report.execution === 'dry-run'
        if (applied || (preview && mode === 'daily')) {
          gcPreviewData = {
            orcaCleanupPreview: gcPreviewData?.orcaCleanupPreview ?? null,
            gcDryRun: preview ? report : null
          }
          gcPreviewUpdatedAt = preview ? Date.now() : null
        }
        const operations = [
          `${report.filesystemItems} 项文件或目录移入废纸篓（${formatBytes(report.filesystemBytes)}）`,
          report.ephemeralSimulators.length ? `删除 ${report.ephemeralSimulators.length} 个模拟器` : '',
          report.launchservicesGhostsCount ? `注销 ${report.launchservicesGhostsCount} 项应用记录` : ''
        ].filter(Boolean)
        const summary = applied ? operations.join('，')
          : preview ? `预览：${report.totalCandidates} 项可清理（${report.reclaimableHuman}），${report.protectedSkipsCount} 项受保护`
          : `本次清理未执行（${report.execution}）`
        lastNotice = {
          tone: report.errors.length || (!applied && !preview) ? 'warning' : 'success',
          message: report.errors.length ? `${summary}；${report.errors.length} 项错误：${report.errors[0]}` : summary,
          at: Date.now(),
          undo: applied && report.manifestPath && report.filesystemItems > 0
            ? { kind: 'restore', manifestPath: report.manifestPath } : null
        }
        if (applied) {
          lastManualGcAt = Date.now()
          fastData = await collector.collectFast(currentSettings.gcIntervalHours)
          await archiveSeenBatches(fastData.trashBatches)
        }
      } finally {
        busySet.delete(tag)
      }
      return publish(apply)
    }

    async function handleRestoreBatch(manifestPath: string, apply: boolean): Promise<OpsSnapshot> {
      if (!currentEnv) await refreshScope('fast', false)
      if (!currentEnv) throw { code: 'unavailable' }
      busySet.add('restore')
      try {
        await publish(false)
        const res = await collector.restoreTrashBatch(currentEnv, manifestPath, apply)
        lastNotice = {
          tone: res.ok ? 'success' : 'danger',
          message: res.message,
          at: Date.now()
        }
        if (apply && (res.ok || res.restored > 0)) {
          fastData = await collector.collectFast(currentSettings.gcIntervalHours)
          await archiveSeenBatches(fastData.trashBatches)
        }
      } finally {
        busySet.delete('restore')
      }
      return publish(false)
    }

    async function handleToggleKeep(targetPath: string, keep: boolean): Promise<OpsSnapshot> {
      if (!currentEnv) await refreshScope('fast', false)
      if (!currentEnv) throw { code: 'unavailable' }
      busySet.add('keep')
      try {
        await publish(false)
        const res = await collector.toggleKeepMarker(currentEnv, targetPath, keep)
        keepOverrides.set(targetPath, { pinned: res.pinned, at: Date.now() })
        // Optimistically update heavyStorageData pinned state without forcing an 18s rescan.
        if (heavyStorageData) {
          for (const d of heavyStorageData.extraDirs) {
            if (d.path === targetPath) d.pinned = res.pinned
          }
          for (const proj of heavyStorageData.triage?.projects ?? []) {
            for (const item of proj.largest_items ?? []) {
              if (item.path === targetPath) item.pinned = res.pinned
            }
          }
        }
        lastNotice = {
          tone: 'success',
          message: res.pinned ? `已写入 .keep 保护：${targetPath}` : `已移除 .keep 保护：${targetPath}`,
          at: Date.now()
        }
      } finally {
        busySet.delete('keep')
      }
      return publish(false)
    }

    async function handleArchiveWorktree(worktreePath: string, topic?: string): Promise<OpsSnapshot> {
      await loadPersisted()
      if (!currentEnv) await refreshScope('fast', false)
      if (!currentEnv) throw { code: 'unavailable' }
      busySet.add('archive')
      try {
        await publish(false)
        const res = await collector.archiveWorktree(currentEnv, worktreePath, topic)
        const now = Date.now()
        const rec: ArchiveRecord = {
          id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          at: now,
          sourcePath: worktreePath,
          archiveDir: res.archiveDir,
          topic: res.topic,
          totalBytes: res.totalBytes,
          ok: res.ok,
          error: res.ok ? null : res.message
        }
        persisted.archiveHistory = [rec, ...persisted.archiveHistory].slice(0, ARCHIVE_HISTORY_LIMIT)
        await savePersisted()
        lastNotice = {
          tone: res.ok ? 'success' : 'danger',
          message: res.message,
          at: now
        }
      } finally {
        busySet.delete('archive')
      }
      return publish(false)
    }

    async function handleRunOrcaCleanup(apply: boolean): Promise<OpsSnapshot> {
      if (!currentEnv) await refreshScope('fast', false)
      if (!currentEnv) throw { code: 'unavailable' }
      busySet.add('orca-cleanup')
      try {
        await publish(false)
        const res = await collector.runOrcaCleanup(currentEnv, apply)
        lastNotice = {
          tone: res.ok ? 'success' : 'danger',
          message: `Orca 工作树清理${apply ? '' : '预览'}：${res.summary}`,
          at: Date.now()
        }
        fastData = await collector.collectFast(currentSettings.gcIntervalHours)
        gcPreviewData = await collector.collectGcAndPreview(currentEnv)
        gcPreviewUpdatedAt = Date.now()
      } finally {
        busySet.delete('orca-cleanup')
      }
      return publish(false)
    }

    async function handleEscalateBot(input: {
      botName?: string
      chatId?: string
      alertIds?: string[]
      customNote?: string
      mode?: 'handoff' | 'status'
      newChat?: boolean
    }): Promise<OpsSnapshot> {
      await loadPersisted()
      if (!currentEnv) await refreshScope('fast', false)
      if (!currentEnv) throw { code: 'unavailable' }

      const botName = (input.botName || currentSettings.botName || 'Ram').trim()
      const mode = input.mode ?? 'handoff'
      const snap = buildSnapshot()
      const selectedAlerts =
        Array.isArray(input.alertIds) && input.alertIds.length > 0
          ? snap.alerts.filter((a) => input.alertIds!.includes(a.id))
          : snap.alerts.filter((a) => !a.dismissed)

      const dispatchId = newId(Date.now())
      const brief = buildBotEscalationBrief({
        alerts: selectedAlerts,
        snapshot: snap,
        customNote: input.customNote,
        dispatchId
      })

      busySet.add('bot-send')
      try {
        await publish(false, true)
        const { res, route } = await dispatchBotMessage({
          botName,
          subject: brief.subject,
          body: brief.body,
          mode,
          explicitChatId: input.chatId,
          newChat: Boolean(input.newChat)
        })
        const now = Date.now()
        recordDispatch({
          id: dispatchId,
          at: now,
          botName,
          mode,
          auto: false,
          subject: brief.subject,
          alertCount: selectedAlerts.length,
          route,
          res
        })
        if (res.ok) {
          for (const a of selectedAlerts) persisted.escalated[a.fingerprint] = now
          lastNotice = {
            tone: 'success',
            message: route.fellBackFromHome
              ? `主聊天异常/额度受限，已自动切至 ${botName} · ${route.chatTitle}（${selectedAlerts.length} 项告警）`
              : mode === 'handoff'
                ? `已交给 ${botName} · ${route.chatTitle} 分析（${selectedAlerts.length} 项告警）`
                : `已向 ${botName} · ${route.chatTitle} 同步状态摘要`,
            at: now
          }
        } else {
          lastNotice = {
            tone: 'danger',
            message: `发送给 ${botName} 失败：${res.error ?? 'unknown'}`,
            at: now
          }
        }
        await savePersisted()
      } finally {
        busySet.delete('bot-send')
      }
      return publish(false, true)
    }

    function requireBoolean(value: unknown): boolean {
      if (typeof value !== 'boolean') throw Object.assign(new Error('Expected a boolean'), { code: 'invalid_params' })
      return value
    }

    // ─── Panel Request Handlers ───
    orca.panels.handle('ops.snapshot', async () => {
      if (!fastData) {
        return serial(() => refreshScope('fast', false))
      }
      return latestSnapshot
    })

    orca.panels.handle('ops.refresh', (input) => {
      const scope: RefreshScope = input?.scope ?? 'all'
      if (scope === 'storage' || scope === 'health') return runBackground(scope, true, false)
      return serial(async () => {
        if (scope === 'memory' && memoryUpdatedAt && Date.now() - memoryUpdatedAt < MEMORY_CACHE_MS && memoryData) {
          return latestSnapshot
        }
        return refreshScope(scope, scope === 'all' || scope === 'fast')
      })
    })

    orca.panels.handle('ops.runGc', (input) =>
      serial(() => handleRunGc(input.mode, requireBoolean(input.apply)))
    )

    orca.panels.handle('ops.restoreBatch', (input) =>
      serial(() => handleRestoreBatch(input.manifestPath, requireBoolean(input.apply)))
    )

    orca.panels.handle('ops.toggleKeep', (input) =>
      serial(() => handleToggleKeep(input.path, requireBoolean(input.keep)))
    )

    orca.panels.handle('ops.archiveWorktree', (input) =>
      serial(() => handleArchiveWorktree(input.path, input.topic))
    )

    orca.panels.handle('ops.openWorkspace', async ({ workspaceId }) => {
      if (!workspaceId || !orca.host.has('workspace.open')) return { opened: false }
      try {
        await orca.host.call('workspace.open', { workspaceId })
        return { opened: true }
      } catch {
        return { opened: false }
      }
    })

    // Jump straight to the pane that needs the user; fall back to showing the workspace.
    orca.panels.handle('ops.focusWorkspace', async ({ workspaceId, terminalId }) => {
      const termId = terminalId || liveOverrides.get(workspaceId)?.terminalId || null
      if (termId && orca.host.has('terminal.focus')) {
        try {
          const res = await orca.host.call('terminal.focus', { terminalId: termId })
          if (res.focused) return { focused: true, via: 'terminal' as const }
        } catch {
          // The pane may be gone (agent restarted); showing the workspace still helps.
        }
      }
      if (workspaceId && orca.host.has('workspace.open')) {
        try {
          await orca.host.call('workspace.open', { workspaceId })
          return { focused: true, via: 'workspace' as const }
        } catch {
          return { focused: false, via: 'none' as const }
        }
      }
      return { focused: false, via: 'none' as const }
    })

    orca.panels.handle('ops.batchItems', async ({ id, offset = 0 }) => {
      const live = (fastData?.trashBatches ?? []).find((b) => b.id === id)
      const saved = persisted.archivedBatches.find((b) => b.id === id)
      const rows = (live ?? saved)?.items ?? []
      if (!Number.isSafeInteger(offset) || offset < 0) throw Object.assign(new Error('Invalid offset'), { code: 'invalid_params' })
      const items = rows.slice(offset, offset + 25)
      const end = offset + items.length
      return { items, nextOffset: end < rows.length ? end : null }
    })

    orca.panels.handle('ops.markRepliesSeen', (input) =>
      serial(async () => {
        await loadPersisted()
        const ids = Array.isArray(input?.ids) ? new Set(input.ids) : null
        let changed = false
        for (const r of persisted.replies) {
          if (r.status === 'ready' && !r.seen && (!ids || ids.has(r.id))) {
            r.seen = true
            changed = true
          }
        }
        if (changed) await savePersisted()
        return publish(false)
      })
    )

    orca.panels.handle('ops.muteAlert', (input) =>
      serial(async () => {
        await loadPersisted()
        const fp = String(input?.fingerprint ?? '')
        if (fp) {
          if (input.muted) {
            persisted.muted[fp] = { at: Date.now(), title: String(input.title ?? fp).slice(0, 120) }
            const keys = Object.entries(persisted.muted).sort((a, b) => b[1].at - a[1].at)
            if (keys.length > MUTED_LIMIT) persisted.muted = Object.fromEntries(keys.slice(0, MUTED_LIMIT))
          } else {
            delete persisted.muted[fp]
          }
          await savePersisted()
          lastNotice = {
            tone: 'info',
            message: input.muted ? '已静音这项提醒，状态变化后会重新出现' : '已恢复这项提醒',
            at: Date.now()
          }
        }
        return publish(false, true)
      })
    )

    orca.panels.handle('ops.runOrcaCleanup', (input) =>
      serial(() => handleRunOrcaCleanup(requireBoolean(input.apply)))
    )

    orca.panels.handle('ops.escalateBot', (input) => serial(() => handleEscalateBot(input ?? {})))

    orca.panels.handle('ops.updateSetting', (input) =>
      serial(async () => {
        await loadPersisted()
        if (input.key === 'botChatId') {
          persisted.botChatId = String(input.value || 'auto').trim() || 'auto'
          await savePersisted()
        } else {
          await orca.settings.set(input.key, input.value)
        }
        await readSettings()
        if (input.key === 'autoRefreshSeconds') scheduleNextPoll()
        return publish(false, true)
      })
    )

    orca.panels.handle('ops.updateSettings', (input) =>
      serial(async () => {
        await loadPersisted()
        const entries = Object.entries(input ?? {}) as [keyof OpsSettings, string | number | boolean][]
        const allowedHost: Set<keyof OpsSettings> = new Set([
          'botName',
          'botAlertMode',
          'desktopNotifications',
          'diskWarnFreePercent',
          'waitingAlertMinutes',
          'gcSpikeGiB',
          'gcIntervalHours',
          'autoRefreshSeconds'
        ])
        let persistedChanged = false
        for (const [k, v] of entries) {
          if (v === undefined) continue
          if (k === 'botChatId') {
            persisted.botChatId = String(v || 'auto').trim() || 'auto'
            persistedChanged = true
            continue
          }
          if (k === 'quietHours') {
            persisted.quietHours = normalizeQuietHours(v)
            persistedChanged = true
            continue
          }
          if (!allowedHost.has(k)) continue
          await orca.settings.set(k, v)
        }
        if (persistedChanged) await savePersisted()
        await readSettings()
        scheduleNextPoll()
        return publish(false, true)
      })
    )

    orca.panels.handle('ops.saveHygieneConfig', (input) =>
      serial(async () => {
        if (!currentEnv) await refreshScope('fast', false, true)
        if (!currentEnv) throw { code: 'unavailable' }
        busySet.add('settings')
        try {
          await publish(false, true)
          const base: HygieneConfig = input?.reset
            ? { ...DEFAULT_HYGIENE_CONFIG, configPath: currentEnv.hygieneConfig.configPath }
            : { ...currentEnv.hygieneConfig, ...(input ?? {}) }
          const saved = await collector.saveHygieneConfig(currentEnv, base)
          currentEnv = {
            ...currentEnv,
            gcIntervalSec: Math.round(saved.gcIntervalHours * 3600),
            hygieneConfig: saved
          }
          await orca.settings.set('gcIntervalHours', saved.gcIntervalHours).catch(() => undefined)
          await readSettings()
          gcPreviewData = await collector.collectGcAndPreview(currentEnv)
          gcPreviewUpdatedAt = Date.now()
        } finally {
          busySet.delete('settings')
        }
        return publish(false, true)
      })
    )

    orca.panels.handle('ops.dismissAlert', (input) =>
      serial(async () => {
        await loadPersisted()
        persisted.dismissed[input.fingerprint] = Date.now()
        await savePersisted()
        return publish(false)
      })
    )

    // ─── Palette Commands ───
    orca.commands.register('ops.summary', async () => {
      const snap = fastData ? latestSnapshot : await serial(() => refreshScope('fast', false))
      const cd = snap.cleanup.governor.nextRunAt
        ? formatDurationCompact(snap.cleanup.governor.nextRunAt - Date.now(), true)
        : '未知'
      const disk = snap.disk ? `磁盘余 ${formatBytes(snap.disk.availBytes)} (${snap.disk.freePct.toFixed(1)}%)` : '磁盘未知'
      return `Ops Radar · 下次 GC: ${cd} · 近24h回收 ${formatBytes(snap.cleanup.governor.totalReclaimed24hBytes)} · ${disk} · 紧急 ${snap.counts.criticalAlerts} / 提醒 ${snap.counts.warnAlerts}`
    })

    orca.commands.register('ops.refresh', async () => {
      const snap = await serial(() => refreshScope('all', true))
      return `Ops Radar 已刷新：${snap.alerts.filter((a) => !a.dismissed).length} 条活跃告警，${snap.storage.topOffenders.length} 条空间大户记录。`
    })

    orca.commands.register('ops.gcPreview', async () => {
      const snap = await serial(() => handleRunGc('daily', false))
      return snap.lastActionNotice?.message ?? 'GC 预览完成'
    })

    orca.commands.register('ops.gcDaily', async () => {
      const snap = await serial(() => handleRunGc('daily', true))
      return snap.lastActionNotice?.message ?? 'Daily GC 完成'
    })

    orca.commands.register('ops.escalateBot', async () => {
      const snap = await serial(() => handleEscalateBot({ mode: 'handoff' }))
      return snap.lastActionNotice?.message ?? '已发送给 Bot'
    })

    function scheduleEventPublish(): void {
      if (stopped || eventPublishTimer !== undefined) return
      eventPublishTimer = setTimeout(() => {
        eventPublishTimer = undefined
        if (!stopped) void publish(false)
      }, EVENT_PUBLISH_DEBOUNCE_MS)
      ;(eventPublishTimer as unknown as { unref?: () => void })?.unref?.()
    }

    // ─── Live Orca Event Subscriptions ───
    const subscriptions: Disposable[] = [
      orca.events.on('agent.status.changed', (ev) => {
        const wsId = ev.workspaceListId ?? ev.workspaceId
        if (!wsId) return
        const mapped = mapHostState(ev.mainAgent?.state ?? ev.state)
        const startedAt = ev.mainAgent?.stateStartedAt ?? ev.receivedAt ?? Date.now()
        const prev = liveOverrides.get(wsId)
        liveOverrides.set(wsId, {
          state: mapped,
          stateStartedAt: startedAt,
          receivedAt: Date.now(),
          terminalId: ev.terminalId ?? prev?.terminalId ?? null
        })
        latestSnapshot = buildSnapshot()
        scheduleEventPublish()
      }),
      orca.events.on('workspace.created', () => {
        void serial(() => refreshScope('fast', false))
      }),
      orca.events.on('workspace.removed', (ev) => {
        const wsId = ev.workspaceListId ?? ev.workspaceId
        if (wsId) liveOverrides.delete(wsId)
        void serial(() => refreshScope('fast', false))
      }),
      orca.settings.onDidChange(() => {
        void serial(async () => {
          await readSettings()
          await publish(false)
          scheduleNextPoll()
        })
      })
    ]

    stopCurrent = () => {
      stopped = true
      clearTimeout(pollTimer)
      clearTimeout(eventPublishTimer)
      eventPublishTimer = undefined
      for (const s of subscriptions) s.dispose()
    }

    // Boot: fast telemetry (~300ms) -> gc preview, then health and the heavy du/triage scan in the
    // background lane so the first button press is answered right away.
    void serial(() => refreshScope('fast', true, true))
      .then(() => (!stopped ? serial(() => refreshScope('gc', true, true)) : undefined))
      .then(() => {
        if (stopped) return
        void runBackground('health', true, true)
        void runBackground('storage', true, true)
      })
      .finally(() => scheduleNextPoll())
  }
}

export default createWorker()

export function deactivate(): void {
  stopCurrent?.()
  stopCurrent = null
}
