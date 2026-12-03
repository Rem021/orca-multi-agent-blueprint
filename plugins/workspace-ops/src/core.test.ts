import { assert, describe, test } from 'orca/testing'
import {
  appendDiskSample,
  buildBotEscalationBrief,
  buildGovernorGcArgs,
  buildStatusBarState,
  buildStorageOffenders,
  compactTrashBatches,
  computeDiskTrend,
  computeNextGcAt,
  DAY_MS,
  DEFAULT_HYGIENE_CONFIG,
  doctorFingerprint,
  evaluateAlerts,
  extractBotReply,
  findStalledWorkers,
  foldSupersededReplies,
  formatBytes,
  formatDurationCompact,
  HOUR_MS,
  isAllowedArchiveWorktree,
  isAllowedKeepTarget,
  isAllowedManifestPath,
  isQuietTime,
  MIN_MS,
  normalizeQuietHours,
  parseDfOutput,
  parseGovernorGcArgs,
  parseHumanBytes,
  parseHygieneLog,
  replyMarker,
  sanitizeArchiveTopic,
  selectBotChat,
  upsertEnvKeys
} from './core.ts'
import type { BotInfo, BotReply, OpsSettings, TrashBatch } from './protocol.ts'

const BASE_SETTINGS: OpsSettings = {
  botName: 'Ram',
  botChatId: 'auto',
  botAlertMode: 'critical',
  desktopNotifications: true,
  diskWarnFreePercent: 15,
  waitingAlertMinutes: 15,
  gcSpikeGiB: 5,
  gcIntervalHours: 4,
  autoRefreshSeconds: 60,
  quietHours: { enabled: false, start: 1380, end: 480 }
}

describe('formatting & parsing helpers', () => {
  test('formatBytes and parseHumanBytes round-trip common units', () => {
    assert.equal(formatBytes(0), '0 B')
    assert.equal(formatBytes(1024), '1.00 KiB')
    assert.equal(formatBytes(11.5 * 1024 ** 2), '11.5 MiB')
    assert.equal(formatBytes(2.1 * 1024 ** 3), '2.10 GiB')
    assert.equal(parseHumanBytes('11.5 MiB'), Math.round(11.5 * 1024 ** 2))
    assert.equal(parseHumanBytes('2.1 GiB'), Math.round(2.1 * 1024 ** 3))
    assert.equal(parseHumanBytes('0 B'), 0)
    assert.equal(parseHumanBytes('invalid'), 0)
  })

  test('formatDurationCompact and computeNextGcAt', () => {
    assert.equal(formatDurationCompact(-5000, true), '已到期')
    assert.equal(formatDurationCompact(25 * MIN_MS, false), '25m')
    assert.equal(formatDurationCompact(3 * HOUR_MS + 18 * MIN_MS, true), '3h 18m')
    assert.equal(computeNextGcAt(1_700_000_000, 14_400, 4), (1_700_000_000 + 14_400) * 1000)
    assert.equal(computeNextGcAt(null, 14_400, 4), null)
  })

  test('parseDfOutput extracts macOS df -k fields', () => {
    const sample = [
      'Filesystem   1024-blocks      Used Available Capacity iused     ifree %iused  Mounted on',
      '/dev/disk3s5  1942700360 912000000 1009778688    48% 5600000 10000000    0%   /System/Volumes/Data'
    ].join('\n')
    const disk = parseDfOutput(sample, 'internal', '/Users/kafu/AI-Workspace')
    assert.ok(disk)
    assert.equal(disk.capacityPct, 48)
    assert.equal(disk.mount, '/System/Volumes/Data')
    assert.equal(disk.storageMode, 'internal')
    assert.ok(disk.freePct > 50 && disk.freePct < 53)
  })

  test('parseHygieneLog aggregates 24h, 7d, failure lines and daily trend buckets', () => {
    const now = Date.parse('2026-11-25T23:30:00')
    const log = [
      '2026-11-24 19:08:22 gc rc=0 state=ok: Cache GC: reclaimed 21 item(s) (784.0 MiB), 93 protected item(s) skipped',
      '2026-11-25 15:11:03 gc rc=0 state=ok: Cache GC: reclaimed 5 item(s) (2.1 GiB), unregistered 2 ghost app(s), 126 protected item(s) skipped',
      '2026-11-25 20:00:00 gc rc=1 state=fail: Cache GC aborted (error): permission denied',
      '2026-11-25 23:12:08 gc rc=0 state=ok: Cache GC: reclaimed 4 item(s) (11.5 MiB), 161 protected item(s) skipped'
    ].join('\n')
    const parsed = parseHygieneLog(log, now)
    assert.equal(parsed.runs.length, 4)
    assert.equal(parsed.runs[0].reclaimedItems, 4)
    assert.equal(parsed.runs[1].state, 'fail')
    assert.ok(parsed.runs[1].raw.includes('aborted'))
    assert.equal(parsed.runs[2].ghostApps, 2)
    assert.equal(parsed.totalReclaimed24hItems, 9)
    assert.ok(parsed.totalReclaimed24hBytes > 2.1 * 1024 ** 3)
    assert.ok(parsed.totalReclaimed7dBytes > parsed.totalReclaimed24hBytes)
    assert.equal(parsed.trendDays.length, 7)
    assert.equal(parsed.trendDays[6].date, '2026-11-25')
    assert.equal(parsed.trendDays[6].runs, 3)
  })
})

describe('storage ranker & security path allowlists', () => {
  test('buildStorageOffenders merges triage, GC candidates, worktrees and extra dirs sorted by size', () => {
    const res = buildStorageOffenders({
      triage: {
        total_legacy_items: 2,
        total_legacy_bytes: 20 * 1024 ** 3,
        projects: [
          {
            project: 'Phayen',
            largest_items: [
              {
                name: 'old-baseline',
                path: '/Users/kafu/AI-Workspace/AI/Projects/Phayen/work/old-baseline',
                size_bytes: 12 * 1024 ** 3,
                files: 500,
                age_days: 15,
                pinned: true
              }
            ]
          }
        ],
        worktree_stranded_work: [
          {
            worktree: 'Orca/Worktrees/Wayline/wt1',
            work_path: '/Users/kafu/AI-Workspace/AI/Orca/Worktrees/Wayline/wt1/work',
            size_bytes: 14 * 1024 ** 3,
            files: 1200,
            age_days: 1
          }
        ]
      },
      gcDryRun: {
        mode: 'daily',
        execution: 'dry-run',
        filesystemItems: 1,
        filesystemBytes: 500 * 1024 ** 2,
        totalCandidates: 1,
        reclaimableBytes: 500 * 1024 ** 2,
        reclaimableHuman: '500 MiB',
        protectedSkipsCount: 10,
        categories: [{ category: 'work_scratch', count: 1, bytes: 500 * 1024 ** 2 }],
        candidates: [
          {
            category: 'work_scratch',
            path: '/Users/kafu/AI-Workspace/AI/Projects/Mac/work/_scratch/test1',
            sizeBytes: 500 * 1024 ** 2,
            sizeHuman: '500 MiB',
            ageHours: 80,
            reason: 'expired'
          }
        ],
        ephemeralSimulators: [],
        launchservicesGhostsCount: 0,
        manifestPath: null,
        errors: []
      },
      orcaPreview: null,
      extraDirs: [
        {
          kind: 'derived_data',
          name: 'Wayline-abc',
          path: '/Users/kafu/Library/Developer/Xcode/DerivedData/Wayline-abc',
          sizeBytes: 3 * 1024 ** 3,
          pinned: false
        }
      ],
      workspacePathToId: new Map([['/Users/kafu/AI-Workspace/AI/Orca/Worktrees/Wayline/wt1', 'ws-wt1']]),
      workspaceRoot: '/Users/kafu/AI-Workspace'
    })

    assert.equal(res.topOffenders.length, 4)
    assert.equal(res.topOffenders[0].kind, 'stranded_worktree')
    assert.equal(res.topOffenders[0].workspaceId, 'ws-wt1')
    assert.equal(res.topOffenders[1].kind, 'legacy_work')
    assert.equal(res.topOffenders[1].pinned, true)
    assert.equal(res.topOffenders[2].kind, 'derived_data')
    assert.equal(res.topOffenders[3].kind, 'gc_candidate')
    assert.equal(res.strandedWorktreeCount, 1)
  })

  test('isAllowedKeepTarget and isAllowedManifestPath reject escapes and Git roots', () => {
    assert.equal(
      isAllowedKeepTarget('/Users/kafu/AI-Workspace/AI/Projects/Mac/work/_scratch/x', '/Users/kafu/AI-Workspace', '/Users/kafu'),
      true
    )
    assert.equal(
      isAllowedKeepTarget('/Users/kafu/AI-Workspace/AI/Data/BuildCache', '/Users/kafu/AI-Workspace', '/Users/kafu'),
      true
    )
    assert.equal(
      isAllowedKeepTarget('/Users/kafu/Library/Developer/Xcode/DerivedData/App-123', '/Users/kafu/AI-Workspace', '/Users/kafu'),
      true
    )
    // Must refuse Git repo roots, .git internals, bare work/, and outside paths
    assert.equal(
      isAllowedKeepTarget('/Users/kafu/AI-Workspace/AI/Projects/Mac', '/Users/kafu/AI-Workspace', '/Users/kafu'),
      false
    )
    assert.equal(
      isAllowedKeepTarget('/Users/kafu/AI-Workspace/AI/Projects/Mac/work', '/Users/kafu/AI-Workspace', '/Users/kafu'),
      false
    )
    assert.equal(
      isAllowedKeepTarget('/Users/kafu/AI-Workspace/AI/Projects/Mac/work/.git', '/Users/kafu/AI-Workspace', '/Users/kafu'),
      false
    )
    assert.equal(isAllowedKeepTarget('/Users/kafu/.ssh', '/Users/kafu/AI-Workspace', '/Users/kafu'), false)
    assert.equal(
      isAllowedKeepTarget('/Users/kafu/AI-Workspace/AI/../.ssh', '/Users/kafu/AI-Workspace', '/Users/kafu'),
      false
    )

    assert.equal(
      isAllowedManifestPath('/Users/kafu/.Trash/agent-governor-2026-11-25/gc-daily-1/manifest.json', '/Users/kafu'),
      true
    )
    assert.equal(isAllowedManifestPath('/Users/kafu/.Trash/other/manifest.json', '/Users/kafu'), false)
    assert.equal(
      isAllowedManifestPath('/Users/kafu/.Trash/agent-governor-2026-11-25/../secret/manifest.json', '/Users/kafu'),
      false
    )

    // Worktree archiving allowlist & topic sanitizer
    assert.equal(
      isAllowedArchiveWorktree('/Users/kafu/AI-Workspace/AI/Codex/Worktrees/WanFuse/rust-platform', '/Users/kafu/AI-Workspace'),
      true
    )
    assert.equal(
      isAllowedArchiveWorktree('/Users/kafu/AI-Workspace/AI/Orca/Worktrees/Phayen/NEGA/copepod', '/Users/kafu/AI-Workspace'),
      true
    )
    assert.equal(
      isAllowedArchiveWorktree('/Users/kafu/AI-Workspace/AI/Projects/WanFuse', '/Users/kafu/AI-Workspace'),
      false
    )
    assert.equal(
      isAllowedArchiveWorktree('/Users/kafu/AI-Workspace/AI/Codex/Worktrees', '/Users/kafu/AI-Workspace'),
      false
    )
    assert.equal(sanitizeArchiveTopic('codex/wanfuse-rust-platform'), 'wanfuse-rust-platform')
    assert.equal(sanitizeArchiveTopic('Phayen｜Perf promotion'), 'Phayen-Perf-promotion')
    assert.equal(sanitizeArchiveTopic('...///'), 'worktree')
  })
})

describe('alert engine, Bot brief & status bar', () => {
  test('evaluateAlerts prioritizes critical over warning and detects all dimensions', () => {
    const now = 1_800_000_000_000
    const alerts = evaluateAlerts({
      disk: {
        mount: '/',
        totalBytes: 1000 * 1024 ** 3,
        usedBytes: 940 * 1024 ** 3,
        availBytes: 60 * 1024 ** 3,
        capacityPct: 94,
        freePct: 6,
        storageMode: 'internal',
        workspaceRoot: '/Users/kafu/AI-Workspace'
      },
      jobs: [
        { name: 'backup-hot', state: 'fail', time: 'now', lastOk: '', message: 'NAS down', seconds: null },
        { name: 'backup-media', state: 'warn', time: 'now', lastOk: 'ok', message: '1 xattr warn', seconds: 60 }
      ],
      doctor: { checkedAt: now, ok: false, attention: ['hook drift detected'], advice: [], error: null },
      audit: {
        checkedAt: now,
        healthy: false,
        globalRulesInSync: true,
        globalTokens: 700,
        skillsCount: 12,
        skillsTokens: 1700,
        oversizedSkills: [],
        mcpClaude: 1,
        mcpCodex: 3,
        projectsAudited: 19,
        attention: ['[WanFuse] missing_zones'],
        advice: [],
        flaggedProjects: [],
        error: null
      },
      workspaces: [
        {
          id: 'ws-1',
          name: 'Wayline｜测试',
          project: 'Wayline',
          kind: 'worktree',
          path: '/tmp/wt',
          branch: 'codex/x',
          state: 'waiting',
          stateStartedAt: now - 30 * MIN_MS,
          lastActivityAt: now - 30 * MIN_MS,
          unread: true,
          terminalCount: 1,
          bot: null,
          linkedPR: null,
          agentType: 'claude',
          lastMessage: null,
          waitingMinutes: 30,
          terminalId: null,
          memoryBytes: null,
          cpuPct: null
        }
      ],
      ephemeralSimulators: [{ name: 'agent-tmp-job-1-abc', udid: 'UUID-1', state: 'Shutdown' }],
      runningQemu: [],
      recentRuns: [
        {
          at: now - HOUR_MS,
          state: 'ok',
          reclaimedItems: 10,
          reclaimedBytes: 6 * 1024 ** 3,
          protectedSkips: 5,
          ghostApps: 0,
          raw: ''
        }
      ],
      recentBatches: [],
      legacyTotalBytes: 40 * 1024 ** 3,
      strandedTotalBytes: 10 * 1024 ** 3,
      settings: BASE_SETTINGS,
      nowMs: now,
      dismissedFingerprints: new Set(),
      escalatedMap: {}
    })

    const crits = alerts.filter((a) => a.severity === 'critical')
    const warns = alerts.filter((a) => a.severity === 'warning')
    assert.equal(crits.length, 3) // disk critical, backup-hot fail, doctor attention
    assert.ok(warns.length >= 5) // backup-media warn, waiting ws, sim leftover, gc spike, audit attention
    assert.equal(alerts[0].severity, 'critical')

    const brief = buildBotEscalationBrief({
      alerts,
      snapshot: {
        disk: {
          mount: '/',
          totalBytes: 1000 * 1024 ** 3,
          usedBytes: 940 * 1024 ** 3,
          availBytes: 60 * 1024 ** 3,
          capacityPct: 94,
          freePct: 6,
          storageMode: 'internal',
          workspaceRoot: '/Users/kafu/AI-Workspace'
        },
        cleanup: {
          governor: {
            lastRunAt: now - HOUR_MS,
            lastManualGcAt: null,
            nextRunAt: now + 3 * HOUR_MS,
            intervalSec: 14400,
            lastState: 'ok',
            lastMessage: 'ok',
            dryRun: null,
            dryRunAt: null,
            historyRuns: [],
            trendDays: [],
            recentBatches: [],
            totalReclaimed24hBytes: 6 * 1024 ** 3,
            totalReclaimed7dBytes: 8 * 1024 ** 3,
            totalReclaimed24hItems: 10
          },
          orca: { nextRunAt: null, lastRun: null, earlierRuns: [], preview: null, error: null }
        },
        storage: {
          scannedAt: now,
          topOffenders: [],
          legacyTotalBytes: 40 * 1024 ** 3,
          legacyCount: 5,
          strandedWorktreeCount: 2,
          strandedTotalBytes: 10 * 1024 ** 3,
          categoryBreakdown: []
        },
        health: {
          jobs: [{ name: 'backup-hot', state: 'fail', time: 'now', lastOk: '', message: 'NAS down', seconds: null }],
          doctor: { checkedAt: now, ok: false, attention: [], advice: [], error: null },
          audit: {
            checkedAt: now,
            healthy: true,
            globalRulesInSync: true,
            globalTokens: 700,
            skillsCount: 12,
            skillsTokens: 1700,
            oversizedSkills: [],
            mcpClaude: 1,
            mcpCodex: 3,
            projectsAudited: 19,
            attention: [],
            advice: [],
            flaggedProjects: [],
            error: null
          }
        },
        live: { bots: [], totalWorkspaceCount: 0, workspaces: [], memory: null, testDevices: { ephemeralSimulators: [], runningQemu: [], activeLeases: [] }, orchestration: { checkedAt: null, active: 0, reclaimable: 0, stalled: [], error: null } }
      },
      customNote: '顺便看下是不是 Phayen 构建占的'
    })

    assert.ok(brief.subject.includes('主人提问'))
    assert.ok(brief.body.includes('Phayen'))
    assert.ok(brief.body.includes('backup-hot'))

    const bar = buildStatusBarState(
      {
        generatedAt: now,
        status: 'ready',
        error: null,
        settings: BASE_SETTINGS,
        hygieneConfig: DEFAULT_HYGIENE_CONFIG,
        counts: {
          criticalAlerts: crits.length,
          warnAlerts: warns.length,
          workingAgents: 0,
          waitingAgents: 1,
          blockedAgents: 0,
          staleWaitingAgents: 1,
          reclaimableBytes: 0,
          trashBatches: 0
        },
        disk: null,
        diskTrend: { points: [], ratePctPerDay: null, daysToWarn: null, sampleHours: 0 },
        cleanup: {
          governor: {
            lastRunAt: now - HOUR_MS,
            lastManualGcAt: null,
            nextRunAt: now + 3 * HOUR_MS,
            intervalSec: 14400,
            lastState: 'ok',
            lastMessage: null,
            dryRun: null,
            dryRunAt: null,
            historyRuns: [],
            trendDays: [],
            recentBatches: [],
            totalReclaimed24hBytes: 0,
            totalReclaimed7dBytes: 0,
            totalReclaimed24hItems: 0
          },
          orca: { nextRunAt: null, lastRun: null, earlierRuns: [], preview: null, error: null }
        },
        storage: {
          scannedAt: null,
          topOffenders: [],
          legacyTotalBytes: 0,
          legacyCount: 0,
          strandedWorktreeCount: 0,
          strandedTotalBytes: 0,
          categoryBreakdown: []
        },
        live: { bots: [], totalWorkspaceCount: 0, workspaces: [], memory: null, testDevices: { ephemeralSimulators: [], runningQemu: [], activeLeases: [] }, orchestration: { checkedAt: null, active: 0, reclaimable: 0, stalled: [], error: null } },
        health: {
          jobs: [],
          doctor: { checkedAt: null, ok: null, attention: [], advice: [], error: null },
          audit: {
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
        },
        alerts,
        mutedAlerts: [],
        replies: [],
        botDispatchHistory: [],
        archiveHistory: [],
        busyActions: [],
        lastActionNotice: null
      },
      now
    )
    assert.equal(bar.tone, 'danger')
    assert.ok(bar.text.includes('3 crit'))
    assert.ok(DAY_MS > 0)
  })

  test('parseGovernorGcArgs, buildGovernorGcArgs and upsertEnvKeys round-trip safely', () => {
    const parsed = parseGovernorGcArgs(
      '--scratch-ttl-days 2 --tests-ttl-days=5 --derived-data-ttl-hours 6 --min-idle-hours 1 --skip-xcode',
      2,
      '/Users/test/.orca/hygiene.env'
    )
    assert.equal(parsed.gcIntervalHours, 2)
    assert.equal(parsed.scratchTtlDays, 2)
    assert.equal(parsed.testsTtlDays, 5)
    assert.equal(parsed.derivedDataTtlHours, 6)
    assert.equal(parsed.minIdleHours, 1)
    assert.equal(parsed.skipXcode, true)
    assert.equal(parsed.skipSimulators, false)

    const dailyArgs = buildGovernorGcArgs(parsed, 'daily')
    assert.ok(dailyArgs.includes('--scratch-ttl-days'))
    assert.ok(dailyArgs.includes('--min-idle-hours'))
    assert.ok(dailyArgs.includes('--skip-xcode'))

    // session-end preserves TTL overrides but omits --min-idle-hours so immediate sweep works
    const endArgs = buildGovernorGcArgs(parsed, 'session-end')
    assert.ok(endArgs.includes('--scratch-ttl-days'))
    assert.equal(endArgs.includes('--min-idle-hours'), false)

    // deep mode keeps deep presets and only forwards explicit skip toggles
    const deepArgs = buildGovernorGcArgs(parsed, 'deep')
    assert.deepEqual(deepArgs, ['--skip-xcode'])

    // Default config emits empty CLI args
    assert.deepEqual(buildGovernorGcArgs(DEFAULT_HYGIENE_CONFIG, 'daily'), [])

    // upsertEnvKeys preserves unrelated comments/keys, updates existing, and deletes null keys
    const envBefore = '# comment\nexport STORAGE_MODE="internal"\nexport AGENT_HYGIENE_GC_INTERVAL_SEC="14400"\n'
    const envAfter = upsertEnvKeys(envBefore, {
      AGENT_HYGIENE_GC_INTERVAL_SEC: '7200',
      AGENT_GOVERNOR_GC_ARGS: '--scratch-ttl-days 2'
    })
    assert.ok(envAfter.includes('# comment'))
    assert.ok(envAfter.includes('export STORAGE_MODE="internal"'))
    assert.ok(envAfter.includes('export AGENT_HYGIENE_GC_INTERVAL_SEC="7200"'))
    assert.ok(envAfter.includes('export AGENT_GOVERNOR_GC_ARGS="--scratch-ttl-days 2"'))

    const envCleared = upsertEnvKeys(envAfter, { AGENT_GOVERNOR_GC_ARGS: null })
    assert.equal(envCleared.includes('AGENT_GOVERNOR_GC_ARGS'), false)
  })

  test('selectBotChat routes away from failed/rate-limited Home Chat and prefers another provider', () => {
    const now = 1_800_000_000_000
    const bot: BotInfo = {
      id: 'bot-ram',
      name: 'Ram',
      agent: 'claude',
      paused: false,
      specialty: '',
      chatCount: 3,
      chats: [
        {
          id: 'chat-home',
          title: 'Home',
          displayTitle: '主聊天',
          agent: 'claude',
          home: true,
          closed: false,
          failed: true,
          failedAt: now - 10_000,
          lastActivityAt: now - 10_000,
          lastAsked: '',
          lastSaid: ''
        },
        {
          id: 'chat-claude-alt',
          title: 'Claude Alt',
          displayTitle: 'Claude Alt',
          agent: 'claude',
          home: false,
          closed: false,
          failed: false,
          failedAt: null,
          lastActivityAt: now - 5_000,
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
          lastActivityAt: now - 30_000,
          lastAsked: '',
          lastSaid: ''
        }
      ]
    }

    // Auto mode detects failed claude Home Chat -> skips other claude chat and picks antigravity chat!
    const autoRoute = selectBotChat({ bot, preference: 'auto', nowMs: now })
    assert.equal(autoRoute.chatArg, 'chat-agy')
    assert.equal(autoRoute.chatTitle, 'Antigravity Chat')
    assert.equal(autoRoute.fellBackFromHome, true)

    // Explicit chat selection honors exact chat ID
    const explicit = selectBotChat({ bot, preference: 'chat-claude-alt', nowMs: now })
    assert.equal(explicit.chatArg, 'chat-claude-alt')
    assert.equal(explicit.fellBackFromHome, false)

    // Explicit new chat
    const newRoute = selectBotChat({ bot, preference: 'new', nowMs: now })
    assert.equal(newRoute.chatArg, 'new')

    // Healthy Home Chat uses Home normally in auto mode
    bot.chats[0].failed = false
    const healthy = selectBotChat({ bot, preference: 'auto', nowMs: now })
    assert.equal(healthy.chatArg, null)
    assert.equal(healthy.fellBackFromHome, false)
  })
})

describe('bot replies, quiet hours, disk trend and orchestration', () => {
  test('extractBotReply returns the final answer after our marker once the turn is done', () => {
    const marker = replyMarker('k3f9-ab12')
    const entries = [
      { kind: 'message', role: 'user', text: 'earlier question' },
      { kind: 'message', role: 'assistant', text: 'earlier answer' },
      { kind: 'message', role: 'user', text: `──── From: PLUGIN:WORKSPACE-OPS-RADAR ────\nSubject: x\n…（${marker}）` },
      { kind: 'message', role: 'assistant', text: '正在核对…' },
      { kind: 'tool', role: null, text: null },
      { kind: 'message', role: 'assistant', text: '结论：没有要处理的事\n\nNO_REPLY' }
    ]
    assert.deepEqual(extractBotReply(entries, marker, 'done'), { status: 'ready', text: '结论：没有要处理的事' })
    assert.equal(extractBotReply(entries, marker, 'working').status, 'pending')
    assert.equal(extractBotReply(entries, marker, null).status, 'pending')
    assert.equal(extractBotReply(entries.slice(0, 2), marker, 'done').status, 'missing')
    // Handoffs sent before markers existed fall back to the newest plugin message.
    const legacy = entries.map((e, i) => (i === 2 ? { ...e, text: '──── From: PLUGIN:WORKSPACE-OPS-RADAR ────\nSubject: old' } : e))
    assert.equal(extractBotReply(legacy, marker, 'done').text, '结论：没有要处理的事')
  })

  test('extractBotReply stops at the next question a person asks, not at injected mail', () => {
    const marker = replyMarker('a1')
    const handoff = { kind: 'message', role: 'user', text: `──── From: PLUGIN:WORKSPACE-OPS-RADAR ────\n（${marker}）` }
    const answerA = { kind: 'message', role: 'assistant', text: 'A 的结论' }
    const human = { kind: 'message', role: 'user', text: '顺便帮我看下 WanFuse 的 PR' }
    const answerB = { kind: 'message', role: 'assistant', text: 'B 的结论' }
    // Still working on B: A's answer is final because the person moved on.
    assert.deepEqual(extractBotReply([handoff, answerA, human, answerB], marker, 'working'), { status: 'ready', text: 'A 的结论' })
    // Injected mail or a resume prompt does not end the answer.
    const resume = { kind: 'message', role: 'user', text: 'Continue where you left off.' }
    const mail = { kind: 'message', role: 'user', text: '──── From: ORCA:ITEMS (orca:items) (status) ────' }
    assert.deepEqual(extractBotReply([handoff, resume, answerA, mail, answerB], marker, 'done'), { status: 'ready', text: 'B 的结论' })
    // A person typing before any answer does not end it either.
    assert.deepEqual(extractBotReply([handoff, human, answerB], marker, 'done'), { status: 'ready', text: 'B 的结论' })
    // Answered only through tools (NO_REPLY): ready, with no text.
    const toolOnly = [handoff, { kind: 'tool', role: null, text: null }, { kind: 'message', role: 'assistant', text: 'NO_REPLY' }]
    assert.deepEqual(extractBotReply(toolOnly, marker, 'done'), { status: 'ready', text: '' })
    assert.equal(extractBotReply([handoff], marker, 'done').status, 'pending')
  })

  test('isQuietTime handles same-day and overnight windows', () => {
    const at = (h: number, m = 0) => new Date(2026, 10, 30, h, m)
    const night = normalizeQuietHours({ enabled: true, start: 23 * 60, end: 8 * 60 })
    assert.equal(isQuietTime(night, at(23, 30)), true)
    assert.equal(isQuietTime(night, at(3)), true)
    assert.equal(isQuietTime(night, at(8)), false)
    assert.equal(isQuietTime(night, at(12)), false)
    const lunch = normalizeQuietHours({ enabled: true, start: 12 * 60, end: 13 * 60 })
    assert.equal(isQuietTime(lunch, at(12, 30)), true)
    assert.equal(isQuietTime(lunch, at(13, 1)), false)
    assert.equal(isQuietTime({ ...night, enabled: false }, at(3)), false)
    assert.deepEqual(normalizeQuietHours({ enabled: 'yes', start: 99999, end: -5 }), { enabled: false, start: 1439, end: 0 })
  })

  test('disk samples keep one per 15 minutes and the trend predicts the warning line', () => {
    const now = Date.UTC(2026, 10, 30, 12)
    let samples: { t: number; freePct: number; availBytes: number; totalBytes: number }[] = []
    // 3 days of a disk losing 1 point per day, sampled every 10 minutes.
    for (let t = now - 3 * DAY_MS; t <= now; t += 10 * MIN_MS) {
      const freePct = 40 - (t - (now - 3 * DAY_MS)) / DAY_MS
      samples = appendDiskSample(samples, { t, freePct, availBytes: 0, totalBytes: 1 })
    }
    const gaps = samples.slice(1).map((s, i) => s.t - samples[i].t)
    assert.ok(gaps.every((g) => g >= 15 * MIN_MS), 'samples are at least 15 minutes apart')
    const trend = computeDiskTrend(samples, 15, now)
    assert.ok(trend.ratePctPerDay !== null && Math.abs(trend.ratePctPerDay + 1) < 0.05)
    assert.ok(trend.daysToWarn !== null && Math.abs(trend.daysToWarn - 22) < 0.6)
    assert.ok(trend.points.length > 10 && trend.points.length <= 84)
    // Not enough history yet: no rate, no prediction.
    const young = computeDiskTrend(samples.slice(-3), 15, now)
    assert.equal(young.ratePctPerDay, null)
    // A filling-up-free disk (growing free space) predicts nothing.
    const growing = samples.map((s) => ({ ...s, freePct: 80 - s.freePct }))
    assert.equal(computeDiskTrend(growing, 15, now).daysToWarn, null)
  })

  test('findStalledWorkers flags exited workers whose task is still open', () => {
    const rows = [
      { dispatchId: 'a', taskId: 'ta', state: 'ready', outcome: 'in_progress', liveness: 'exited', terminalState: 'active', workspace: 'r::/w/a' },
      { dispatchId: 'b', taskId: 'tb', state: 'succeeded', outcome: null, liveness: 'exited', terminalState: 'released', workspace: 'r::/w/b' },
      { dispatchId: 'c', taskId: 'tc', state: 'ready', outcome: null, liveness: 'running', terminalState: 'active', workspace: 'r::/w/c' }
    ]
    const stalled = findStalledWorkers(rows, (raw) => ({ id: raw === 'r::/w/a' ? 'ws-a' : null, name: raw.split('/').pop() ?? raw, path: raw.split('::')[1] ?? '' }))
    assert.equal(stalled.length, 1)
    assert.deepEqual(stalled[0], { dispatchId: 'a', taskId: 'ta', state: 'ready/in_progress', workspaceId: 'ws-a', workspaceName: 'a', path: '/w/a' })
  })

  test('evaluateAlerts drops muted fingerprints and raises stalled-worker alerts', () => {
    const base = {
      disk: null,
      jobs: [{ name: 'backup-media', state: 'warn' as const, time: '', lastOk: '', message: 'xattr', seconds: null }],
      doctor: { checkedAt: null, ok: true, attention: [], advice: [], error: null },
      audit: { checkedAt: null, healthy: true, globalRulesInSync: true, globalTokens: 0, skillsCount: 0, skillsTokens: 0, oversizedSkills: [], mcpClaude: 0, mcpCodex: 0, projectsAudited: 0, attention: [], advice: [], flaggedProjects: [], error: null },
      workspaces: [],
      ephemeralSimulators: [],
      runningQemu: [],
      recentRuns: [],
      recentBatches: [],
      legacyTotalBytes: 0,
      strandedTotalBytes: 0,
      settings: BASE_SETTINGS,
      nowMs: Date.now(),
      dismissedFingerprints: new Set<string>(),
      escalatedMap: {}
    }
    assert.ok(evaluateAlerts(base).some((a) => a.fingerprint === 'job:backup-media:warn'))
    const dup = evaluateAlerts({ ...base, doctor: { ...base.doctor, ok: false, attention: ['x'.repeat(90) + 'a', 'x'.repeat(90) + 'b'] } })
    assert.equal(dup.filter((a) => a.category === 'doctor').length, 1, 'alerts sharing a fingerprint are merged')
    const muted = evaluateAlerts({ ...base, mutedFingerprints: new Set(['job:backup-media:warn']) })
    assert.ok(!muted.some((a) => a.fingerprint === 'job:backup-media:warn'))
    const stalled = evaluateAlerts({
      ...base,
      stalledWorkers: [{ dispatchId: 'ctx_1', taskId: 't', state: 'ready', workspaceId: 'ws', workspaceName: 'seabiscuit', path: '/w/s' }]
    })
    const alert = stalled.find((a) => a.fingerprint === 'worker-stalled:ctx_1')
    assert.equal(alert?.category, 'orchestration')
    assert.equal(alert?.workspaceId, 'ws')
  })

  test('evaluateAlerts deduplicates doctor backup-job state alerts already covered by jobs', () => {
    const base = {
      disk: null,
      jobs: [
        { name: 'backup-projects', state: 'fail' as const, time: 'now', lastOk: '', message: 'restic rc=1: ENOSPC', seconds: null },
        { name: 'backup-hot', state: 'stale' as const, time: 'now', lastOk: '', message: 'no success in 30h', seconds: null },
        { name: 'backup-media', state: 'ok' as const, time: 'now', lastOk: 'now', message: 'ok', seconds: 10 }
      ],
      doctor: {
        checkedAt: Date.now(),
        ok: false,
        attention: [
          'Backup job backup-projects is fail: restic rc=1: ENOSPC',
          'Backup job backup-hot is stale',
          'Backup job backup-media is installed but not loaded in launchd (run ./deploy.sh --setup-backups).',
          'Backup job backup-media has not succeeded for 72 h (last run ok: ok)',
          'Backup job icloud-package is absent',
          'NAS mount /Volumes/Data is critically low on free space (0.0 GiB free, 100.0% used); Restic backups will fail until space is freed.'
        ],
        advice: [],
        error: null
      },
      audit: { checkedAt: null, healthy: true, globalRulesInSync: true, globalTokens: 0, skillsCount: 0, skillsTokens: 0, oversizedSkills: [], mcpClaude: 0, mcpCodex: 0, projectsAudited: 0, attention: [], advice: [], flaggedProjects: [], error: null },
      workspaces: [],
      ephemeralSimulators: [],
      runningQemu: [],
      recentRuns: [],
      recentBatches: [],
      legacyTotalBytes: 0,
      strandedTotalBytes: 0,
      settings: BASE_SETTINGS,
      nowMs: Date.now(),
      dismissedFingerprints: new Set<string>(),
      escalatedMap: {}
    }

    const alerts = evaluateAlerts(base)
    const crits = alerts.filter((a) => a.severity === 'critical')
    const doctorDetails = crits.filter((a) => a.category === 'doctor').map((a) => a.detail)

    // Jobs keep their own critical alerts; exact duplicate doctor entries are suppressed.
    assert.ok(crits.some((a) => a.fingerprint === 'job:backup-projects:fail'))
    assert.ok(crits.some((a) => a.fingerprint === 'job:backup-hot:stale'))
    assert.ok(!doctorDetails.some((d) => d.startsWith('Backup job backup-projects is fail')))
    assert.ok(!doctorDetails.some((d) => d.startsWith('Backup job backup-hot is stale')))

    // Non-duplicate doctor alerts (unloaded, overdue, missing-from-jobs, NAS full) remain visible.
    assert.equal(doctorDetails.length, 4)
    assert.ok(doctorDetails.some((d) => d.includes('not loaded in launchd')))
    assert.ok(doctorDetails.some((d) => d.includes('has not succeeded for 72 h')))
    assert.ok(doctorDetails.some((d) => d === 'Backup job icloud-package is absent'))
    assert.ok(doctorDetails.some((d) => d.startsWith('NAS mount /Volumes/Data')))

    // Muting the job alert also keeps the duplicate doctor copy suppressed.
    const muted = evaluateAlerts({ ...base, mutedFingerprints: new Set(['job:backup-projects:fail']) })
    assert.ok(!muted.some((a) => a.fingerprint === 'job:backup-projects:fail'))
    assert.ok(!muted.some((a) => a.category === 'doctor' && a.detail.startsWith('Backup job backup-projects is fail')))
  })

  test('doctorFingerprint ignores live numbers and restic object ids', () => {
    const nas = (gib: string) => `NAS mount /Volumes/Data is critically low on free space (${gib} GiB free, 100.0% used)`
    assert.equal(doctorFingerprint(nas('6.1')), doctorFingerprint(nas('0.0')))
    const lock = (id: string) => `Backup job backup-hot is fail: restic rc=1: Save(<lock/${id}>) failed: sync`
    assert.equal(doctorFingerprint(lock('ec2b68bc08')), doctorFingerprint(lock('2f420e336b')))
    assert.notEqual(doctorFingerprint(lock('ec2b68bc08')), doctorFingerprint(lock('ec2b68bc08').replace('backup-hot', 'backup-media')))
    assert.notEqual(doctorFingerprint(nas('1')), doctorFingerprint(nas('1').replace('/Volumes/Data', '/Volumes/Media')))
    assert.ok(doctorFingerprint('x'.repeat(200)).length <= 'doctor:'.length + 80)
  })

  test('foldSupersededReplies keeps only the latest alert answer per Bot and every question', () => {
    const reply = (id: string, sentAt: number, over: Partial<BotReply> = {}): BotReply => ({
      id, sentAt, repliedAt: sentAt + 1, botName: 'Ram', chatId: 'c', chatTitle: null,
      subject: '[Ops Radar] 健康体检发现必须处理项', alertCount: 1, auto: true, status: 'ready', text: 't', seen: false, ...over
    })
    const replies = [
      reply('new', 50, { status: 'pending' }),
      reply('latest', 40, { auto: false }),
      reply('ask', 30, { subject: '[Ops Radar] 主人提问：哪些空间能清理？', auto: false }),
      reply('old', 20),
      reply('read', 15, { seen: true }),
      reply('other-bot', 10, { botName: 'Muse' }),
      reply('expired', 5, { status: 'expired' })
    ]
    assert.equal(foldSupersededReplies(replies), true)
    const unread = replies.filter((r) => r.status === 'ready' && !r.seen).map((r) => r.id)
    assert.deepEqual(unread, ['latest', 'ask', 'other-bot'], 'pending answers fold nothing until ready; questions and other bots stay')
    assert.equal(foldSupersededReplies(replies), false, 'idempotent')
  })

  test('compactTrashBatches keeps only the largest items in panel pushes', () => {
    const items = Array.from({ length: 20 }, (_, i) => ({
      index: i, category: 'work_tests', reason: '', originalPath: `/p/${i}`, stagedPath: '', sizeBytes: i * 10, stagedAt: null, project: null
    }))
    const batch = { id: 'b', manifestPath: '/m', createdAt: 0, mode: 'daily', inTrash: true, restoredAt: null, totalItems: 20, totalBytes: 1, largestItem: null, categories: [], items } as TrashBatch
    const [compact] = compactTrashBatches([batch])
    assert.equal(compact.items.length, 6)
    assert.equal(compact.items[0].sizeBytes, 190)
    assert.equal(compact.itemsTruncated, true)
    assert.ok(compact.items.every((it) => it.stagedPath === ''), 'staging paths stay out of panel pushes')
    assert.equal(compactTrashBatches([{ ...batch, items: items.slice(0, 3) }])[0].itemsTruncated, undefined)
  })
})
