import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import { parseGcReport } from './collectors.ts'
import type {
  FastTelemetry,
  HealthTelemetry,
  OpsCollector,
  OrchestrationTelemetry,
  ResolvedEnv,
  StorageTelemetry
} from './collectors.ts'
import { DEFAULT_HYGIENE_CONFIG, normalizeHygieneConfig } from './core.ts'
import type { HygieneConfig, OpsSnapshot } from './protocol.ts'
import { createWorker, deactivate } from './worker.ts'

function makeEnv(): ResolvedEnv {
  return {
    homeDir: '/Users/test',
    workspaceRoot: '/Users/test/AI-Workspace',
    projectsRoot: '/Users/test/AI-Workspace/AI/Projects',
    storageMode: 'internal',
    codexStorageDir: '/Users/test/Library/Application Support/Codex Storage',
    gcIntervalSec: 14_400,
    hygieneConfig: { ...DEFAULT_HYGIENE_CONFIG, configPath: '/Users/test/.orca/hygiene.env' },
    orcaBin: '/Applications/Orca.app/Contents/Resources/bin/orca',
    governorBin: '/Users/test/.local/bin/agent-governor',
    doctorScript: '/Users/test/doctor.py',
    childEnv: {}
  }
}

function makeMockCollector(overrides: {
  jobState?: 'ok' | 'warn' | 'fail'
  sentCalls?: { botName: string; subject: string; mode: string; chatId?: string | null }[]
  gcCalls?: { mode: string; apply: boolean }[]
  keepCalls?: { path: string; keep: boolean }[]
  restoreCalls?: { manifestPath: string; apply: boolean }[]
  archiveCalls?: { path: string; topic?: string }[]
  savedHygiene?: HygieneConfig[]
  homeChatFailed?: boolean
  heavyCount?: { n: number }
  /** The Bot's answer: when set, `readConversation` replays the last handoff followed by it. */
  replyText?: string
  orchestration?: OrchestrationTelemetry
  heavyDelayMs?: number
  sentBodies?: string[]
} = {}): OpsCollector {
  const env = makeEnv()
  const nowSec = Math.floor(Date.now() / 1000) - 1800
  const sentCalls = overrides.sentCalls ?? []
  const gcCalls = overrides.gcCalls ?? []
  const keepCalls = overrides.keepCalls ?? []
  const restoreCalls = overrides.restoreCalls ?? []
  const archiveCalls = overrides.archiveCalls ?? []
  const savedHygiene = overrides.savedHygiene ?? []
  const heavyCount = overrides.heavyCount ?? { n: 0 }
  const sentBodies = overrides.sentBodies ?? []

  return {
    async collectFast(): Promise<FastTelemetry> {
      return {
        env,
        disk: {
          mount: '/',
          totalBytes: 1000 * 1024 ** 3,
          usedBytes: 500 * 1024 ** 3,
          availBytes: 500 * 1024 ** 3,
          capacityPct: 50,
          freePct: 50,
          storageMode: 'internal',
          workspaceRoot: env.workspaceRoot
        },
        gcStampSec: nowSec,
        gcLastState: 'ok',
        gcLastMessage: 'Cache GC: reclaimed 4 item(s) (11.5 MiB), 161 protected item(s) skipped',
        hygieneHistory: {
          runs: [],
          trendDays: [],
          totalReclaimed24hBytes: 11.5 * 1024 ** 2,
          totalReclaimed7dBytes: 2 * 1024 ** 3,
          totalReclaimed24hItems: 4
        },
        trashBatches: [
          {
            id: 'agent-governor-2026-11-25/gc-daily-1',
            manifestPath: '/Users/test/.Trash/agent-governor-2026-11-25/gc-daily-1/manifest.json',
            createdAt: Date.now() - 1800_000,
            mode: 'daily',
            inTrash: true,
            restoredAt: null,
            totalItems: 2,
            totalBytes: 10 * 1024 ** 2,
            largestItem: null,
            categories: [{ category: 'work_tests', count: 2, bytes: 10 * 1024 ** 2 }],
            items: []
          }
        ],
        jobs: [
          {
            name: 'backup-hot',
            state: overrides.jobState ?? 'ok',
            time: '2026-11-25 23:00:00',
            lastOk: '2026-11-25 23:00:00',
            message: overrides.jobState === 'fail' ? 'NAS offline' : 'ok',
            seconds: 40
          }
        ],
        bots: [
          {
            id: 'bot-ram',
            name: 'Ram',
            agent: 'claude',
            paused: false,
            specialty: 'Cross-project progress monitor',
            chatCount: 2,
            chats: [
              {
                id: 'chat-home',
                title: 'Home',
                displayTitle: '主聊天',
                agent: 'claude',
                home: true,
                closed: false,
                failed: Boolean(overrides.homeChatFailed),
                failedAt: overrides.homeChatFailed ? Date.now() - 5_000 : null,
                lastActivityAt: overrides.replyText && sentBodies.length ? Date.now() + 1_000 : Date.now() - 5_000,
                lastAsked: '',
                lastSaid: ''
              },
              {
                id: 'chat-agy',
                title: '',
                displayTitle: 'Antigravity Chat',
                agent: 'antigravity',
                home: false,
                closed: false,
                failed: false,
                failedAt: null,
                lastActivityAt: Date.now() - 10_000,
                lastAsked: '',
                lastSaid: ''
              }
            ]
          }
        ],
        worktreePs: [],
        orcaCleanupReport: { nextRunAt: Date.now() + 1800_000, lastRun: null, earlierRuns: [], error: null },
        activeLeases: [],
        runningQemu: []
      }
    },
    async collectGcAndPreview() {
      return {
        gcDryRun: {
          mode: 'daily',
          execution: 'dry-run',
          filesystemItems: 2,
          filesystemBytes: 50 * 1024 ** 2,
          totalCandidates: 2,
          reclaimableBytes: 50 * 1024 ** 2,
          reclaimableHuman: '50.0 MiB',
          protectedSkipsCount: 10,
          categories: [{ category: 'work_scratch', count: 2, bytes: 50 * 1024 ** 2 }],
          candidates: [
            {
              category: 'work_scratch',
              path: '/Users/test/AI-Workspace/AI/Projects/Mac/work/_scratch/old',
              sizeBytes: 50 * 1024 ** 2,
              sizeHuman: '50.0 MiB',
              ageHours: 80,
              reason: 'expired'
            }
          ],
          ephemeralSimulators: [],
          launchservicesGhostsCount: 0,
          manifestPath: null,
          errors: []
        },
        orcaCleanupPreview: null
      }
    },
    async collectHeavyStorage() {
      if (overrides.heavyDelayMs) await new Promise((r) => setTimeout(r, overrides.heavyDelayMs))
      heavyCount.n += 1
      return {
        triage: {
          total_legacy_items: 1,
          total_legacy_bytes: 5 * 1024 ** 3,
          projects: [
            {
              project: 'Phayen',
              largest_items: [
                {
                  name: 'legacy-dir',
                  path: '/Users/test/AI-Workspace/AI/Projects/Phayen/work/legacy-dir',
                  size_bytes: 5 * 1024 ** 3,
                  files: 100,
                  age_days: 10,
                  pinned: false
                }
              ]
            }
          ],
          worktree_stranded_work: []
        },
        extraDirs: []
      }
    },
    async collectStorage(): Promise<StorageTelemetry> {
      const [gp, hs] = await Promise.all([this.collectGcAndPreview(env), this.collectHeavyStorage(env)])
      return { ...gp, ...hs }
    },
    async collectHealth(): Promise<HealthTelemetry> {
      return {
        doctor: { checkedAt: Date.now(), ok: true, attention: [], advice: [], error: null },
        audit: {
          checkedAt: Date.now(),
          healthy: true,
          globalRulesInSync: true,
          globalTokens: 703,
          skillsCount: 12,
          skillsTokens: 1773,
          oversizedSkills: [],
          mcpClaude: 1,
          mcpCodex: 3,
          projectsAudited: 19,
          attention: [],
          advice: [],
          flaggedProjects: [],
          error: null
        }
      }
    },
    async collectMemory() {
      return {
        collectedAt: Date.now(),
        appMemoryBytes: 500 * 1024 ** 2,
        appCpuPct: 2.5,
        totalMemoryBytes: 1500 * 1024 ** 2,
        totalCpuPct: 12,
        worktrees: []
      }
    },
    async runGovernorGc(_env, mode, apply) {
      gcCalls.push({ mode, apply })
      return {
        mode,
        execution: apply ? 'applied' : 'dry-run',
        filesystemItems: 1,
        filesystemBytes: 10 * 1024 ** 2,
        totalCandidates: 1,
        reclaimableBytes: 10 * 1024 ** 2,
        reclaimableHuman: '10.0 MiB',
        protectedSkipsCount: 10,
        categories: [],
        candidates: [],
        ephemeralSimulators: [],
        launchservicesGhostsCount: 0,
        manifestPath: apply ? '/Users/test/.Trash/agent-governor-2026-11-25/gc-daily-2/manifest.json' : null,
        errors: []
      }
    },
    async restoreTrashBatch(_env, manifestPath, apply) {
      restoreCalls.push({ manifestPath, apply })
      return { ok: true, restored: 2, message: apply ? 'Restored 2 item(s)' : 'Preview: would restore 2 item(s)' }
    },
    async toggleKeepMarker(_env, targetPath, keep) {
      keepCalls.push({ path: targetPath, keep })
      return { ok: true, pinned: keep }
    },
    async archiveWorktree(_env, worktreePath, topic) {
      archiveCalls.push({ path: worktreePath, topic })
      return {
        ok: true,
        archiveDir: `/Users/test/AI-Workspace/AI/Archive/2026-11-26-${topic || 'wt'}`,
        topic: topic || 'wt',
        totalBytes: 4096,
        message: '已安全归档'
      }
    },
    async runOrcaCleanup(_env, apply) {
      return { ok: true, summary: apply ? 'Removed 0, kept 5, failed 0' : 'Preview evaluated 5 worktree(s)' }
    },
    async saveHygieneConfig(_env, next) {
      const normalized = normalizeHygieneConfig(next)
      savedHygiene.push(normalized)
      return normalized
    },
    async sendToBot(_env, params) {
      sentCalls.push({ botName: params.botName, subject: params.subject, mode: params.mode, chatId: params.chatId ?? null })
      sentBodies.push(params.body)
      return { ok: true, error: null }
    },
    readConversation: overrides.replyText
      ? async () => ({
          state: 'done',
          entries: [
            { kind: 'message', role: 'user', text: sentBodies[sentBodies.length - 1] ?? '' },
            { kind: 'message', role: 'assistant', text: '正在核对…' },
            { kind: 'tool', role: null, text: null },
            { kind: 'message', role: 'assistant', text: overrides.replyText ?? '' }
          ]
        })
      : undefined,
    collectOrchestration: overrides.orchestration ? async () => overrides.orchestration! : undefined
  }
}

const CAPABILITIES = [
  'workspace:read',
  'workspace:write',
  'agent:read',
  'notifications:show',
  'storage:own',
  'settings:own'
] as const

describe('Workspace Ops Radar worker', () => {
  test('boots, populates snapshot, handles live agent status event and actions', async () => {
    const gcCalls: { mode: string; apply: boolean }[] = []
    const keepCalls: { path: string; keep: boolean }[] = []
    const restoreCalls: { manifestPath: string; apply: boolean }[] = []
    const sentCalls: { botName: string; subject: string; mode: string }[] = []

    const host = mockHost({
      capabilities: CAPABILITIES,
      settings: { botName: 'Ram', botAlertMode: 'manual', desktopNotifications: true },
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-1',
              kind: 'worktree',
              name: 'Mac｜Ops Radar',
              project: 'Mac',
              path: '/Users/test/AI-Workspace/AI/Codex/Worktrees/Mac/ops',
              branch: 'codex/ops',
              hostId: 'local',
              status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: Date.now() }
            }
          ],
          truncated: false
        },
        'workspace.open': { opened: true },
        'statusBar.update': { ok: true },
        'notifications.show': { delivered: true }
      }
    })

    const worker = await mountWorker(
      { default: createWorker(() => makeMockCollector({ gcCalls, keepCalls, restoreCalls, sentCalls })), deactivate },
      {
        host,
        events: ['workspace.created', 'workspace.removed', 'agent.status.changed'],
        commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot']
      }
    )

    try {
      const snap = (await worker.request('ops.refresh', { scope: 'all' })) as OpsSnapshot
      assert.equal(snap.status, 'ready')
      assert.equal(snap.live.bots[0].name, 'Ram')
      assert.equal(snap.live.workspaces[0].state, 'working')
      assert.equal(snap.storage.topOffenders.length, 2)

      // Real-time agent event transitions workspace to waiting immediately
      await worker.emit('agent.status.changed', {
        workspaceId: 'ws-1',
        workspaceListId: 'ws-1',
        paneKey: 'pane-1',
        state: 'waiting',
        receivedAt: Date.now() - 20 * 60_000
      })
      const afterEvent = (await worker.request('ops.snapshot')) as OpsSnapshot
      assert.equal(afterEvent.live.workspaces[0].state, 'waiting')
      assert.equal(afterEvent.counts.staleWaitingAgents, 1)

      // Run GC preview & apply
      const afterGc = (await worker.request('ops.runGc', { mode: 'daily', apply: false })) as OpsSnapshot
      assert.equal(gcCalls.length, 1)
      assert.equal(gcCalls[0].apply, false)
      assert.ok(afterGc.lastActionNotice?.message.includes('预览'))

      // Toggle .keep marker
      await worker.request('ops.toggleKeep', {
        path: '/Users/test/AI-Workspace/AI/Projects/Phayen/work/legacy-dir',
        keep: true
      })
      assert.equal(keepCalls.length, 1)
      assert.equal(keepCalls[0].keep, true)

      // Restore Trash batch preview
      await worker.request('ops.restoreBatch', {
        manifestPath: '/Users/test/.Trash/agent-governor-2026-11-25/gc-daily-1/manifest.json',
        apply: false
      })
      assert.equal(restoreCalls.length, 1)

      // Open workspace
      const opened = (await worker.request('ops.openWorkspace', { workspaceId: 'ws-1' })) as { opened: boolean }
      assert.equal(opened.opened, true)

      // Manual escalate to Ram
      const afterBot = (await worker.request('ops.escalateBot', {
        mode: 'handoff',
        customNote: '请帮我核对等待中的工作区'
      })) as OpsSnapshot
      assert.equal(sentCalls.length, 1)
      assert.equal(sentCalls[0].botName, 'Ram')
      assert.equal(afterBot.botDispatchHistory.length, 1)

      // Palette command summary
      const summary = await worker.command('ops.summary')
      assert.equal(typeof summary, 'string')
      assert.ok(String(summary).includes('Ops Radar'))
    } finally {
      await worker.deactivate()
    }
  })

  test('cleanup receipts separate staged files, simulator deletions and app unregistrations', async () => {
    // Older governors lack the new aggregate fields. Count before the 40-row panel cap.
    const files = Array.from({ length: 41 }, () => ({ size_bytes: 8 }))
    const parsed = parseGcReport({ execution: 'applied', candidates: files, total_candidates: 43,
      ephemeral_simulators: [{ name: 'sim' }], launchservices_ghosts: ['ghost'] })
    assert.equal(parsed.filesystemItems, 41)
    assert.equal(parsed.filesystemBytes, 328)
    assert.equal(parsed.candidates.length, 40)

    const collector = makeMockCollector()
    collector.runGovernorGc = async () => ({ ...parsed, filesystemItems: 0, filesystemBytes: 0, manifestPath: 'external-only' })
    const worker = await mountWorker({ default: createWorker(() => collector), deactivate }, {
      host: mockHost({ capabilities: CAPABILITIES, settings: { botAlertMode: 'manual' },
        results: { 'workspace.list': { workspaces: [], truncated: false }, 'statusBar.update': { ok: true } } }),
      events: ['workspace.created', 'workspace.removed', 'agent.status.changed'],
      commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot']
    })
    try {
      const applied = await worker.request('ops.runGc', { mode: 'daily', apply: true })
      assert.equal(applied.lastActionNotice?.undo, null)
      assert.match(applied.lastActionNotice?.message ?? '', /删除 1 个模拟器/)
      assert.match(applied.lastActionNotice?.message ?? '', /注销 1 项应用记录/)
      assert.equal(applied.cleanup.governor.dryRun, null)
      collector.runGovernorGc = async () => ({ ...parsed, execution: 'skipped-locked' })
      const skipped = await worker.request('ops.runGc', { mode: 'daily', apply: true })
      assert.equal(skipped.lastActionNotice?.tone, 'warning')
      assert.equal(skipped.cleanup.governor.lastManualGcAt, applied.cleanup.governor.lastManualGcAt)
      collector.runGovernorGc = async () => { throw new Error('governor unavailable') }
      await assert.rejects(worker.request('ops.runGc', { mode: 'deep', apply: true }))
      const afterFailure = await worker.request('ops.snapshot')
      assert.ok(!afterFailure.busyActions.includes('gc:deep:apply'))
      // The panel bridge carries JSON, including requests from older or malformed callers.
      await assert.rejects(worker.request('ops.runGc', { mode: 'daily', apply: 'false' as unknown as boolean }), /boolean/)
    } finally {
      await worker.deactivate()
    }
  })

  test('auto-escalates critical alert to Ram once and deduplicates within cooldown', async () => {
    const sentCalls: { botName: string; subject: string; mode: string }[] = []
    const host = mockHost({
      capabilities: CAPABILITIES,
      settings: { botName: 'Ram', botAlertMode: 'critical', desktopNotifications: true },
      results: {
        'workspace.list': { workspaces: [], truncated: false },
        'statusBar.update': { ok: true },
        'notifications.show': { delivered: true }
      }
    })

    const worker = await mountWorker(
      { default: createWorker(() => makeMockCollector({ jobState: 'fail', sentCalls })), deactivate },
      {
        host,
        events: ['workspace.created', 'workspace.removed', 'agent.status.changed'],
        commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot']
      }
    )

    try {
      const snap = (await worker.request('ops.snapshot')) as OpsSnapshot
      assert.equal(snap.counts.criticalAlerts, 1)
      assert.equal(sentCalls.length, 1)
      assert.equal(sentCalls[0].botName, 'Ram')

      // Trigger another fast refresh — cooldown must prevent duplicate spam to Ram
      await worker.request('ops.refresh', { scope: 'fast' })
      assert.equal(sentCalls.length, 1)
    } finally {
      await worker.deactivate()
    }
  })

  test('retains archived Trash batch metadata after Trash is emptied', async () => {
    let trashPresent = true
    const base = makeMockCollector()
    const collector: OpsCollector = {
      ...base,
      async collectFast(hours) {
        const res = await base.collectFast(hours)
        return trashPresent ? res : { ...res, trashBatches: [] }
      }
    }
    const host = mockHost({
      capabilities: CAPABILITIES,
      settings: { botName: 'Ram', botAlertMode: 'manual', desktopNotifications: false },
      results: {
        'workspace.list': { workspaces: [], truncated: false },
        'statusBar.update': { ok: true }
      }
    })
    const worker = await mountWorker(
      { default: createWorker(() => collector), deactivate },
      {
        host,
        events: ['workspace.created', 'workspace.removed', 'agent.status.changed'],
        commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot']
      }
    )
    try {
      const first = (await worker.request('ops.refresh', { scope: 'fast' })) as OpsSnapshot
      assert.equal(first.cleanup.governor.recentBatches.length, 1)
      assert.equal(first.cleanup.governor.recentBatches[0].inTrash, true)

      trashPresent = false
      const second = (await worker.request('ops.refresh', { scope: 'fast' })) as OpsSnapshot
      assert.equal(second.cleanup.governor.recentBatches.length, 1)
      assert.equal(second.cleanup.governor.recentBatches[0].inTrash, false)
      assert.equal(second.counts.trashBatches, 0)
    } finally {
      await worker.deactivate()
    }
  })

  test('deduplicates canonical identity vs legacy repoId::path worktrees and attaches memory stats', async () => {
    const base = makeMockCollector()
    const wtPath = '/Users/test/AI-Workspace/AI/Orca/Worktrees/WanFuse/seabiscuit'
    const canonicalId = 'identity:wt2:local:b9303dd3-3bad-4091-a392-1c62d225cbfa'
    const legacyId = `repo-1::${wtPath}`

    const collector: OpsCollector = {
      ...base,
      async collectFast(hours) {
        const res = await base.collectFast(hours)
        return {
          ...res,
          worktreePs: [
            {
              canonicalId,
              worktreeId: legacyId,
              repo: 'WanFuse',
              path: wtPath,
              branch: 'codex/mvp',
              displayName: 'WanFuse｜MVP',
              bot: null,
              linkedPR: '#2',
              unread: false,
              lastActivityAt: Date.now() - 60_000,
              status: 'active',
              agentState: 'working',
              agentType: 'claude',
              stateStartedAt: Date.now() - 60_000,
              lastMessage: 'building'
            }
          ]
        }
      },
      async collectMemory() {
        return {
          collectedAt: Date.now(),
          appMemoryBytes: 500 * 1024 ** 2,
          appCpuPct: 1.5,
          totalMemoryBytes: 1200 * 1024 ** 2,
          totalCpuPct: 10,
          worktrees: [
            {
              worktreeId: legacyId,
              workspaceId: null,
              worktreeName: 'WanFuse｜MVP',
              repoName: 'WanFuse',
              cpuPct: 8.5,
              memoryBytes: 700 * 1024 ** 2,
              agents: []
            }
          ]
        }
      }
    }

    const host = mockHost({
      capabilities: CAPABILITIES,
      settings: { botName: 'Ram', botAlertMode: 'manual', desktopNotifications: false },
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: canonicalId,
              kind: 'worktree',
              name: 'WanFuse｜MVP',
              project: 'WanFuse',
              path: wtPath,
              branch: 'codex/mvp',
              hostId: 'local',
              status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: Date.now() - 30_000 }
            }
          ],
          truncated: false
        },
        'statusBar.update': { ok: true }
      }
    })

    const worker = await mountWorker(
      { default: createWorker(() => collector), deactivate },
      {
        host,
        events: ['workspace.created', 'workspace.removed', 'agent.status.changed'],
        commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot']
      }
    )

    try {
      const snap = (await worker.request('ops.refresh', { scope: 'all' })) as OpsSnapshot
      // Must NOT duplicate the worktree under both canonicalId and legacyId
      assert.equal(snap.live.totalWorkspaceCount, 1)
      assert.equal(snap.live.workspaces.length, 1)
      assert.equal(snap.live.workspaces[0].id, canonicalId)
      assert.equal(snap.live.workspaces[0].linkedPR, '#2')
      assert.equal(snap.live.workspaces[0].memoryBytes, 700 * 1024 ** 2)
      assert.equal(snap.live.memory?.worktrees[0].workspaceId, canonicalId)
    } finally {
      await worker.deactivate()
    }
  })

  test('caches heavy storage for 30m on normal refresh and archives task worktrees safely', async () => {
    const heavyCount = { n: 0 }
    const archiveCalls: { path: string; topic?: string }[] = []
    const host = mockHost({
      capabilities: CAPABILITIES,
      settings: { botName: 'Ram', botAlertMode: 'manual', desktopNotifications: false },
      results: {
        'workspace.list': { workspaces: [], truncated: false },
        'statusBar.update': { ok: true }
      }
    })
    const worker = await mountWorker(
      { default: createWorker(() => makeMockCollector({ heavyCount, archiveCalls })), deactivate },
      {
        host,
        events: ['workspace.created', 'workspace.removed', 'agent.status.changed'],
        commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot']
      }
    )
    try {
      // Explicit storage scan runs heavy once
      await worker.request('ops.refresh', { scope: 'storage' })
      const afterFirst = heavyCount.n
      // Subsequent scope='all' within 30m must NOT re-run heavy storage
      await worker.request('ops.refresh', { scope: 'all' })
      assert.equal(heavyCount.n, afterFirst)
      // Explicit scope='storage' forces a fresh heavy rescan
      await worker.request('ops.refresh', { scope: 'storage' })
      assert.equal(heavyCount.n, afterFirst + 1)

      // Archive worktree records history
      const afterArchive = (await worker.request('ops.archiveWorktree', {
        path: '/Users/test/AI-Workspace/AI/Codex/Worktrees/Mac/ops',
        topic: 'ops-radar'
      })) as OpsSnapshot
      assert.equal(archiveCalls.length, 1)
      assert.equal(afterArchive.archiveHistory.length, 1)
      assert.equal(afterArchive.archiveHistory[0].ok, true)
    } finally {
      await worker.deactivate()
    }
  })

  test('saves hygiene schedule/TTL config and batch plugin settings live', async () => {
    const savedHygiene: HygieneConfig[] = []
    const host = mockHost({
      capabilities: CAPABILITIES,
      settings: { botName: 'Ram', botAlertMode: 'critical', desktopNotifications: true, autoRefreshSeconds: 60 },
      results: {
        'workspace.list': { workspaces: [], truncated: false },
        'statusBar.update': { ok: true }
      }
    })
    const worker = await mountWorker(
      { default: createWorker(() => makeMockCollector({ savedHygiene })), deactivate },
      {
        host,
        events: ['workspace.created', 'workspace.removed', 'agent.status.changed'],
        commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot']
      }
    )
    try {
      const updated = (await worker.request('ops.saveHygieneConfig', {
        gcIntervalHours: 2,
        scratchTtlDays: 2,
        testsTtlDays: 5,
        derivedDataTtlHours: 6,
        skipXcode: true
      })) as OpsSnapshot
      assert.equal(savedHygiene.length, 1)
      assert.equal(updated.hygieneConfig.gcIntervalHours, 2)
      assert.equal(updated.hygieneConfig.scratchTtlDays, 2)
      assert.equal(updated.hygieneConfig.skipXcode, true)
      assert.equal(updated.cleanup.governor.intervalSec, 7200)

      const reset = (await worker.request('ops.saveHygieneConfig', { reset: true })) as OpsSnapshot
      assert.equal(reset.hygieneConfig.gcIntervalHours, 4)
      assert.equal(reset.hygieneConfig.scratchTtlDays, 3)
      assert.equal(reset.hygieneConfig.skipXcode, false)

      const settingsOut = (await worker.request('ops.updateSettings', {
        diskWarnFreePercent: 20,
        waitingAlertMinutes: 10,
        autoRefreshSeconds: 120,
        desktopNotifications: false
      })) as OpsSnapshot
      assert.equal(settingsOut.settings.diskWarnFreePercent, 20)
      assert.equal(settingsOut.settings.waitingAlertMinutes, 10)
      assert.equal(settingsOut.settings.autoRefreshSeconds, 120)
      assert.equal(settingsOut.settings.desktopNotifications, false)
    } finally {
      await worker.deactivate()
    }
  })

  test('automatically falls back to Antigravity Chat when Home Chat is failed and allows pinning any chat', async () => {
    const sentCalls: { botName: string; subject: string; mode: string; chatId?: string | null }[] = []
    const host = mockHost({
      capabilities: CAPABILITIES,
      settings: { botName: 'Ram', botAlertMode: 'manual', desktopNotifications: false },
      results: {
        'workspace.list': { workspaces: [], truncated: false },
        'statusBar.update': { ok: true }
      }
    })
    const worker = await mountWorker(
      { default: createWorker(() => makeMockCollector({ homeChatFailed: true, sentCalls })), deactivate },
      {
        host,
        events: ['workspace.created', 'workspace.removed', 'agent.status.changed'],
        commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot']
      }
    )
    try {
      await worker.request('ops.refresh', { scope: 'fast' })
      // Auto mode must bypass failed Claude Home Chat and dispatch straight to Antigravity Chat
      const afterAuto = (await worker.request('ops.escalateBot', { mode: 'handoff' })) as OpsSnapshot
      assert.equal(sentCalls.length, 1)
      assert.equal(sentCalls[0].chatId, 'chat-agy')
      assert.equal(afterAuto.botDispatchHistory[0].chatTitle, 'Antigravity Chat')
      assert.equal(afterAuto.botDispatchHistory[0].fallbackFromHome, true)

      // User can also explicitly pin a chat or '+ new' via ops.updateSetting('botChatId', ...)
      const pinnedNew = (await worker.request('ops.updateSetting', { key: 'botChatId', value: 'new' })) as OpsSnapshot
      assert.equal(pinnedNew.settings.botChatId, 'new')
      await worker.request('ops.escalateBot', { mode: 'handoff' })
      assert.equal(sentCalls[1].chatId, 'new')
    } finally {
      await worker.deactivate()
    }
  })

  test('folds the backlog of older alert answers on load and keeps questions', async () => {
    const reply = (id: string, sentAt: number, subject = '[Ops Radar] 健康体检发现必须处理项') => ({
      id, sentAt, repliedAt: sentAt + 60_000, botName: 'Ram', chatId: 'chat-home', chatTitle: 'Home',
      subject, alertCount: 1, auto: true, status: 'ready', text: '结论：NAS 又满了', seen: false
    })
    const host = mockHost({
      capabilities: CAPABILITIES,
      settings: { botName: 'Ram', botAlertMode: 'manual', desktopNotifications: false },
      storage: {
        'ops-radar-state-v1': {
          version: 1,
          replies: [reply('r3', 3_000), reply('q2', 2_000, '[Ops Radar] 主人提问：哪些空间能清理？'), reply('r1', 1_000), reply('r0', 500)]
        }
      },
      results: { 'workspace.list': { workspaces: [], truncated: false }, 'statusBar.update': { ok: true } }
    })
    const worker = await mountWorker(
      { default: createWorker(() => makeMockCollector({})), deactivate },
      { host, events: ['workspace.created', 'workspace.removed', 'agent.status.changed'], commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot'] }
    )
    try {
      const snap = (await worker.request('ops.refresh', { scope: 'fast' })) as OpsSnapshot
      assert.deepEqual(snap.replies.filter((r) => !r.seen).map((r) => r.id), ['r3', 'q2'])
      const saved = host.data().storage['ops-radar-state-v1'] as { replies: { id: string; seen: boolean }[] }
      assert.deepEqual(saved.replies.filter((r) => !r.seen).map((r) => r.id), ['r3', 'q2'], 'the fold is persisted')
    } finally {
      await worker.deactivate()
    }
  })

  test('reads the Bot answer back into the panel after a handoff', async () => {
    const sentBodies: string[] = []
    const host = mockHost({
      capabilities: CAPABILITIES,
      settings: { botName: 'Ram', botAlertMode: 'manual', desktopNotifications: false },
      results: { 'workspace.list': { workspaces: [], truncated: false }, 'statusBar.update': { ok: true } }
    })
    const worker = await mountWorker(
      { default: createWorker(() => makeMockCollector({ sentBodies, replyText: '**结论**：没有要立刻处理的事。\n\nNO_REPLY' })), deactivate },
      { host, events: ['workspace.created', 'workspace.removed', 'agent.status.changed'], commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot'] }
    )
    try {
      await worker.request('ops.refresh', { scope: 'fast' })
      const sent = (await worker.request('ops.escalateBot', { mode: 'handoff', customNote: '哪些空间能清理？' })) as OpsSnapshot
      assert.equal(sent.replies.length, 1)
      assert.equal(sent.replies[0].status, 'pending')
      assert.equal(sent.replies[0].chatId, 'chat-home')
      assert.ok(sent.replies[0].subject.includes('主人提问'))
      assert.ok(sentBodies[0].includes(`ops-radar#${sent.replies[0].id}`), 'handoff body carries the reply marker')
      assert.ok(sentBodies[0].includes('不要用 orchestration reply'), 'bot is told how replies come back')

      const after = (await worker.request('ops.refresh', { scope: 'fast' })) as OpsSnapshot
      assert.equal(after.replies[0].status, 'ready')
      assert.equal(after.replies[0].text, '**结论**：没有要立刻处理的事。')
      assert.equal(after.replies[0].seen, false)
      assert.ok(after.lastActionNotice?.message.includes('已回复'))

      const seen = (await worker.request('ops.markRepliesSeen', {})) as OpsSnapshot
      assert.equal(seen.replies[0].seen, true)
    } finally {
      await worker.deactivate()
    }
  })

  test('focuses the exact terminal an agent reported from, falling back to the workspace', async () => {
    const host = mockHost({
      capabilities: CAPABILITIES,
      settings: { botName: 'Ram', botAlertMode: 'manual', desktopNotifications: false },
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'ws-1', kind: 'worktree', name: 'Mac｜Ops', project: 'Mac', path: '/tmp/ws-1', branch: 'b', hostId: 'local', status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: Date.now() } }
          ],
          truncated: false
        },
        'terminal.focus': { focused: true },
        'workspace.open': { opened: true },
        'statusBar.update': { ok: true }
      }
    })
    const worker = await mountWorker(
      { default: createWorker(() => makeMockCollector()), deactivate },
      { host, events: ['workspace.created', 'workspace.removed', 'agent.status.changed'], commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot'] }
    )
    try {
      await worker.request('ops.refresh', { scope: 'fast' })
      await worker.emit('agent.status.changed', { workspaceId: 'ws-1', workspaceListId: 'ws-1', paneKey: 'p', terminalId: 'term-9', state: 'waiting', receivedAt: Date.now() })
      const snap = (await worker.request('ops.snapshot')) as OpsSnapshot
      assert.equal(snap.live.workspaces[0].terminalId, 'term-9')
      const viaTerminal = (await worker.request('ops.focusWorkspace', { workspaceId: 'ws-1' })) as { focused: boolean; via: string }
      assert.deepEqual(viaTerminal, { focused: true, via: 'terminal' })
      assert.deepEqual(host.callsOf('terminal.focus').at(-1), { terminalId: 'term-9' })
      const viaWorkspace = (await worker.request('ops.focusWorkspace', { workspaceId: 'ws-unknown' })) as { via: string }
      assert.equal(viaWorkspace.via, 'workspace')
    } finally {
      await worker.deactivate()
    }
  })

  test('mutes an alert until it is unmuted and serves batch items on demand', async () => {
    const host = mockHost({
      capabilities: CAPABILITIES,
      settings: { botName: 'Ram', botAlertMode: 'manual', desktopNotifications: false },
      results: { 'workspace.list': { workspaces: [], truncated: false }, 'statusBar.update': { ok: true } }
    })
    const collector = makeMockCollector({ jobState: 'warn' })
    const originalFast = collector.collectFast.bind(collector)
    collector.collectFast = async (fallback) => {
      const fast = await originalFast(fallback)
      const batch = fast.trashBatches[0]
      batch.items = Array.from({ length: 53 }, (_, index) => ({
        index, originalPath: `/data/item-${index}`, stagedPath: `/trash/item-${index}`,
        category: 'work_tests', reason: 'expired', sizeBytes: 1, stagedAt: null, project: null
      }))
      batch.totalItems = batch.items.length
      return fast
    }
    const worker = await mountWorker(
      { default: createWorker(() => collector), deactivate },
      { host, events: ['workspace.created', 'workspace.removed', 'agent.status.changed'], commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot'] }
    )
    try {
      const before = (await worker.request('ops.refresh', { scope: 'fast' })) as OpsSnapshot
      const fp = 'job:backup-hot:warn'
      assert.ok(before.alerts.some((a) => a.fingerprint === fp))
      const muted = (await worker.request('ops.muteAlert', { fingerprint: fp, muted: true, title: 'backup-hot 告警' })) as OpsSnapshot
      assert.ok(!muted.alerts.some((a) => a.fingerprint === fp))
      assert.equal(muted.mutedAlerts[0].fingerprint, fp)
      assert.equal(muted.counts.warnAlerts, 0)
      const unmuted = (await worker.request('ops.muteAlert', { fingerprint: fp, muted: false })) as OpsSnapshot
      assert.ok(unmuted.alerts.some((a) => a.fingerprint === fp))

      const batch = before.cleanup.governor.recentBatches[0]
      const first = await worker.request('ops.batchItems', { id: batch.id })
      assert.equal(batch.items.length, 6)
      assert.equal(first.items.length, 25)
      assert.equal(first.nextOffset, 25)
      const last = await worker.request('ops.batchItems', { id: batch.id, offset: 50 })
      assert.deepEqual(last.items.map((item) => item.index), [50, 51, 52])
      assert.equal(last.nextOffset, null)
    } finally {
      await worker.deactivate()
    }
  })

  test('quiet hours hold automatic handoffs back until the window ends', async () => {
    const sentCalls: { botName: string; subject: string; mode: string }[] = []
    const now = new Date()
    const minute = now.getHours() * 60 + now.getMinutes()
    const host = mockHost({
      capabilities: CAPABILITIES,
      settings: { botName: 'Ram', botAlertMode: 'critical', desktopNotifications: true },
      storage: {
        'ops-radar-state-v1': {
          version: 1,
          quietHours: { enabled: true, start: (minute + 1380) % 1440, end: (minute + 60) % 1440 }
        }
      },
      results: { 'workspace.list': { workspaces: [], truncated: false }, 'statusBar.update': { ok: true }, 'notifications.show': { delivered: true } }
    })
    const worker = await mountWorker(
      { default: createWorker(() => makeMockCollector({ jobState: 'fail', sentCalls })), deactivate },
      { host, events: ['workspace.created', 'workspace.removed', 'agent.status.changed'], commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot'] }
    )
    try {
      const quiet = (await worker.request('ops.refresh', { scope: 'fast' })) as OpsSnapshot
      assert.equal(quiet.settings.quietHours.enabled, true)
      assert.equal(sentCalls.length, 0)
      assert.equal(host.callsOf('notifications.show').length, 0)

      await worker.request('ops.updateSettings', { quietHours: { enabled: false, start: 0, end: 0 } })
      await worker.request('ops.refresh', { scope: 'fast' })
      assert.equal(sentCalls.length, 1)
      assert.ok(host.callsOf('notifications.show').length >= 1)
    } finally {
      await worker.deactivate()
    }
  })

  test('flags orchestration workers that exited without reporting', async () => {
    const host = mockHost({
      capabilities: CAPABILITIES,
      settings: { botName: 'Ram', botAlertMode: 'manual', desktopNotifications: false },
      results: {
        'workspace.list': {
          workspaces: [{ id: 'ws-sea', kind: 'worktree', name: 'WanFuse｜seabiscuit', project: 'WanFuse', path: '/w/seabiscuit', branch: 'b', hostId: 'local' }],
          truncated: false
        },
        'statusBar.update': { ok: true }
      }
    })
    const orchestration: OrchestrationTelemetry = {
      active: 3,
      reclaimable: 2,
      error: null,
      rows: [
        { dispatchId: 'ctx_a', taskId: 'task_a', state: 'ready', outcome: 'in_progress', liveness: 'exited', terminalState: 'active', workspace: 'repo::/w/seabiscuit' },
        { dispatchId: 'ctx_b', taskId: 'task_b', state: 'succeeded', outcome: null, liveness: 'exited', terminalState: 'released', workspace: 'repo::/w/other' }
      ]
    }
    const worker = await mountWorker(
      { default: createWorker(() => makeMockCollector({ orchestration })), deactivate },
      { host, events: ['workspace.created', 'workspace.removed', 'agent.status.changed'], commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot'] }
    )
    try {
      const snap = (await worker.request('ops.refresh', { scope: 'all' })) as OpsSnapshot
      assert.equal(snap.live.orchestration.active, 3)
      assert.equal(snap.live.orchestration.stalled.length, 1)
      assert.equal(snap.live.orchestration.stalled[0].workspaceId, 'ws-sea')
      const alert = snap.alerts.find((a) => a.fingerprint === 'worker-stalled:ctx_a')
      assert.ok(alert)
      assert.equal(alert?.workspaceId, 'ws-sea')
    } finally {
      await worker.deactivate()
    }
  })

  test('a slow storage scan never blocks a button press', async () => {
    const gcCalls: { mode: string; apply: boolean }[] = []
    const host = mockHost({
      capabilities: CAPABILITIES,
      settings: { botName: 'Ram', botAlertMode: 'manual', desktopNotifications: false },
      results: { 'workspace.list': { workspaces: [], truncated: false }, 'statusBar.update': { ok: true } }
    })
    const worker = await mountWorker(
      { default: createWorker(() => makeMockCollector({ gcCalls, heavyDelayMs: 400 })), deactivate },
      { host, events: ['workspace.created', 'workspace.removed', 'agent.status.changed'], commands: ['ops.summary', 'ops.refresh', 'ops.gcPreview', 'ops.gcDaily', 'ops.escalateBot'] }
    )
    try {
      await worker.request('ops.refresh', { scope: 'fast' })
      let storageDone = false
      const storage = worker.request('ops.refresh', { scope: 'storage' }).then(() => {
        storageDone = true
      })
      const started = Date.now()
      const gc = (await worker.request('ops.runGc', { mode: 'daily', apply: false })) as OpsSnapshot
      assert.equal(gcCalls.length, 1)
      assert.equal(storageDone, false, 'the gc preview returned while the storage scan was still running')
      assert.ok(Date.now() - started < 350)
      assert.ok(gc.busyActions.includes('refresh:storage'))
      await storage
      const settled = (await worker.request('ops.snapshot')) as OpsSnapshot
      assert.ok(!settled.busyActions.includes('refresh:storage'))
      assert.ok(settled.storage.scannedAt)
    } finally {
      await worker.deactivate()
    }
  })
})
