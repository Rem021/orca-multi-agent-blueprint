// Pure view-model tests for the HTML panel (panel/lib/*.js): no DOM needed.
import { assert, describe, test } from 'orca/testing'
import { clockToMinutes, formatCountdown, formatIn, minutesToClock } from '../panel/lib/format.js'
import { parseBlocks } from '../panel/lib/markdown.js'
import { buildReport, cleanChatTitle, deriveInbox, deriveStatus, offenderMeta, plainText, routePreview } from '../panel/lib/model.js'
import type { OpsAlert, OpsSnapshot, StorageOffender } from './protocol.ts'

function alert(fingerprint: string, severity: OpsAlert['severity'], category: OpsAlert['category'] = 'backup'): OpsAlert {
  return { id: fingerprint, fingerprint, severity, category, title: fingerprint, detail: '', metric: null, workspaceId: null, path: null, suggestedAction: null, dismissed: false, escalatedAt: null }
}

function snapshot(patch: Partial<OpsSnapshot> = {}): OpsSnapshot {
  const now = Date.now()
  return {
    generatedAt: now,
    status: 'ready',
    error: null,
    settings: { botName: 'Ram', botChatId: 'auto', botAlertMode: 'critical', desktopNotifications: true, diskWarnFreePercent: 15, waitingAlertMinutes: 15, gcSpikeGiB: 5, gcIntervalHours: 4, autoRefreshSeconds: 60, quietHours: { enabled: false, start: 1380, end: 480 } },
    hygieneConfig: { gcIntervalHours: 4, scratchTtlDays: 3, testsTtlDays: 7, derivedDataTtlHours: 12, systemDerivedDataTtlHours: 168, cacheTtlDays: 7, tmpTtlHours: 24, simTtlDays: 3, minIdleHours: 2, skipXcode: false, skipSimulators: false, rawExtraArgs: '', configPath: '~/.orca/hygiene.env' },
    counts: { criticalAlerts: 0, warnAlerts: 0, workingAgents: 2, waitingAgents: 0, blockedAgents: 0, staleWaitingAgents: 0, reclaimableBytes: 0, trashBatches: 0 },
    disk: { mount: '/', totalBytes: 100, usedBytes: 40, availBytes: 60, capacityPct: 40, freePct: 60, storageMode: 'internal', workspaceRoot: '/w' },
    diskTrend: { points: [], ratePctPerDay: null, daysToWarn: null, sampleHours: 0 },
    cleanup: {
      governor: { lastRunAt: now - 3600_000, lastManualGcAt: null, nextRunAt: now + 3 * 3600_000, intervalSec: 14400, lastState: 'ok', lastMessage: null, dryRun: null, dryRunAt: null, historyRuns: [], trendDays: [], recentBatches: [], totalReclaimed24hBytes: 0, totalReclaimed7dBytes: 0, totalReclaimed24hItems: 0 },
      orca: { nextRunAt: null, lastRun: null, earlierRuns: [], preview: null, error: null }
    },
    storage: { scannedAt: now, topOffenders: [], legacyTotalBytes: 0, legacyCount: 0, strandedWorktreeCount: 0, strandedTotalBytes: 0, categoryBreakdown: [] },
    live: { bots: [], totalWorkspaceCount: 0, workspaces: [], memory: null, testDevices: { ephemeralSimulators: [], runningQemu: [], activeLeases: [] }, orchestration: { checkedAt: null, active: 0, reclaimable: 0, stalled: [], error: null } },
    health: { jobs: [], doctor: { checkedAt: null, ok: true, attention: [], advice: [], error: null }, audit: { checkedAt: null, healthy: true, globalRulesInSync: true, globalTokens: 0, skillsCount: 0, skillsTokens: 0, oversizedSkills: [], mcpClaude: 0, mcpCodex: 0, projectsAudited: 0, attention: [], advice: [], flaggedProjects: [], error: null } },
    alerts: [],
    mutedAlerts: [],
    replies: [],
    botDispatchHistory: [],
    archiveHistory: [],
    busyActions: [],
    lastActionNotice: null,
    ...patch
  }
}

describe('panel view model', () => {
  test('status headline escalates from all good to needs-you to critical', () => {
    const now = Date.now()
    assert.equal(deriveStatus(snapshot(), now).tone, 'ok')
    assert.ok(deriveStatus(snapshot(), now).title.includes('2'))
    const reply = { id: 'r', sentAt: now, repliedAt: now, botName: 'Ram', chatId: 'c', chatTitle: '主聊天', subject: 's', alertCount: 1, auto: false, status: 'ready' as const, text: 'x', seen: false }
    assert.equal(deriveStatus(snapshot({ replies: [reply] }), now).tone, 'attn')
    assert.equal(deriveStatus(snapshot({ alerts: [alert('a', 'warning'), alert('b', 'critical')] }), now).tone, 'danger')
    assert.equal(deriveStatus(snapshot({ alerts: [{ ...alert('b', 'critical'), dismissed: true }] }), now).tone, 'ok')
    assert.equal(deriveStatus(null, now).tone, 'muted')
    const stale = deriveStatus(snapshot({ status: 'degraded', error: 'collector timeout' }), now)
    assert.equal(stale.tone, 'attn')
    assert.equal(stale.sub, 'collector timeout')
  })

  test('inbox puts critical alerts first, then new replies, then agents waiting on you', () => {
    const now = Date.now()
    const reply = { id: 'r1', sentAt: now, repliedAt: now, botName: 'Ram', chatId: null, chatTitle: null, subject: 's', alertCount: 0, auto: false, status: 'ready' as const, text: 't', seen: false }
    const items = deriveInbox(snapshot({ alerts: [alert('w', 'warning'), alert('wait', 'warning', 'agent'), alert('c', 'critical'), alert('i', 'info')], replies: [reply] }))
    assert.deepEqual(items.map((i) => i.id), ['a:c', 'r:r1', 'a:wait', 'a:w'])
  })

  test('routing preview falls back away from a failed Home chat', () => {
    const chats = [
      { id: 'home', title: 'Home', displayTitle: '主聊天', agent: 'claude', home: true, closed: false, failed: true, failedAt: 1, lastActivityAt: 5, lastAsked: '', lastSaid: '' },
      { id: 'agy', title: '', displayTitle: 'Antigravity Chat', agent: 'antigravity', home: false, closed: false, failed: false, failedAt: null, lastActivityAt: 4, lastAsked: '', lastSaid: '' }
    ]
    const snap = snapshot({ live: { ...snapshot().live, bots: [{ id: 'b', name: 'Ram', agent: 'claude', paused: false, specialty: '', chatCount: 2, chats }] } })
    const route = routePreview(snap)
    assert.equal(route.fellBack, true)
    assert.equal(route.target, 'Antigravity Chat')
  })

  test('text helpers clean Markdown, chat titles and duplicate storage labels', () => {
    assert.equal(plainText('**结论**：看 [PR](https://x) 和 `a.sh`'), '结论：看 PR 和 a.sh')
    assert.equal(cleanChatTitle('──── From: PLUGIN:WORKSPACE-OPS-RADAR (plugin:workspace-ops-radar) (handoff) ────', false), 'Ops Radar')
    assert.equal(cleanChatTitle('From: PLUGIN:X\nSubject: [Ops Radar] 磁盘告急', false), '磁盘告急')
    assert.equal(cleanChatTitle('', false, 'antigravity'), 'Antigravity Chat')
    const offender = { id: 'o', kind: 'shared_data', name: 'Phayen-lab', project: 'AI/Data', path: '/AI/Data/Phayen-lab', sizeBytes: 1, files: null, ageDays: null, ttlRemainingHours: null, pinned: false, canToggleKeep: true, canArchive: false, workspaceId: null, reason: '' } as StorageOffender
    assert.deepEqual(offenderMeta(offender).filter(Boolean), ['AI/Data'])
  })

  test('markdown blocks, countdowns and clock helpers', () => {
    const blocks = parseBlocks('# 标题\n\n第一段\n继续\n\n- a\n- b\n\n1. one\n\n```\ncode\n```')
    assert.deepEqual(blocks.map((b) => b.type), ['h', 'p', 'ul', 'ol', 'code'])
    const now = 1_000_000
    assert.equal(formatCountdown(now + 14 * 60_000, now), '14m')
    assert.equal(formatCountdown(now + (3 * 60 + 55) * 60_000, now), '3h 55m')
    assert.ok(formatIn(now + 10_000, now).length > 0)
    assert.ok(!formatIn(now + 10_000, now).includes('后') || !formatIn(now + 10_000, now).includes('即将'))
    assert.equal(minutesToClock(23 * 60 + 5), '23:05')
    assert.equal(clockToMinutes('08:30'), 510)
    assert.equal(clockToMinutes('25:00'), null)
  })

  test('the exported report covers disk, cleanup, alerts and agents', () => {
    const md = buildReport(snapshot({ alerts: [alert('job:x', 'critical')] }), Date.now())
    for (const heading of ['## 磁盘', '## 清理', '## 告警（1）', '## Agent', '## 后台任务']) assert.ok(md.includes(heading), heading)
  })
})
