// @ts-check
// Home: one calm page that answers "is everything fine, and what needs me?" — status, the
// inbox, then cleanup, space, agents, the Bot and system health. Details open as pages.

import { icon } from '../lib/icons.js'
import { markdown, markdownBlockCount } from '../lib/markdown.js'
import {
  busyWorkspaces,
  deriveInbox,
  deriveStatus,
  gcProgress,
  isBusy,
  jobStateLabel,
  offenderMeta,
  pendingReplies,
  plainText,
  routePreview,
  workspaceStateLabel,
  workspaceTone
} from '../lib/model.js'
import {
  bytesParts,
  categoryLabel,
  formatAgo,
  formatBytes,
  formatClock,
  formatCountdown,
  formatIn,
  formatTokens,
  baseName,
  t
} from '../lib/format.js'
import { cx, h } from '../lib/vdom.js'
import { Badge, Button, CapacityBar, Collapse, Dot, Group, Menu, Meter, MiniBars, Row, Section, Sparkline, Spinner } from './ui.js'

/** @typedef {import('../app.js').Ctx} Ctx */
/** @typedef {import('../../src/protocol.ts').OpsAlert} OpsAlert */
/** @typedef {import('../../src/protocol.ts').BotReply} BotReply */

/** @param {Ctx} ctx */
export function HomePage(ctx) {
  const { snap } = ctx
  return h(
    'div',
    { class: 'page-body home' },
    StatusHeader(ctx),
    snap
      ? [InboxSection(ctx), CleanupSection(ctx), StorageSection(ctx), AgentsSection(ctx), BotSection(ctx), SystemSection(ctx), Footer(ctx)]
      : Skeleton(ctx)
  )
}

/** @param {Ctx} ctx */
function StatusHeader(ctx) {
  const s = deriveStatus(ctx.snap, ctx.now)
  const refreshing = isBusy(ctx.snap, 'refresh:', true)
  return h(
    'header',
    { class: cx(['status', `tone-${s.tone}`]) },
    h('div', { class: 'status-glyph' }, icon(s.icon, { size: 17 })),
    h('div', { class: 'status-text' }, h('div', { class: 'status-title' }, s.title), h('div', { class: 'status-sub num' }, s.sub)),
    h(
      'div',
      { class: 'status-actions' },
      Button({
        kind: 'quiet',
        icon: 'refresh',
        title: t('立即刷新', 'Refresh now'),
        class: refreshing ? 'spinning' : '',
        disabled: !ctx.snap,
        onClick: () => ctx.a.refresh('all')
      }),
      Button({ kind: 'quiet', icon: 'gear', title: t('设置', 'Settings'), onClick: () => ctx.a.push('settings') })
    )
  )
}

/** @param {Ctx} ctx */
function Skeleton(ctx) {
  return h(
    'div',
    { class: 'skeleton' },
    ctx.error ? h('div', { class: 'boot-error' }, ctx.error) : null,
    [0, 1, 2].map((i) => h('div', { key: i, class: 'skeleton-block', style: { animationDelay: `${i * 120}ms` } }))
  )
}

/* ───────────────────────── Inbox ───────────────────────── */

/** @param {Ctx} ctx */
function InboxSection(ctx) {
  const snap = /** @type {import('../../src/protocol.ts').OpsSnapshot} */ (ctx.snap)
  const items = deriveInbox(snap)
  if (items.length === 0) return null
  const route = routePreview(snap)
  const sending = isBusy(snap, 'bot-send')
  const hasAlerts = items.some((i) => i.kind === 'alert')
  const replyIds = items.flatMap((i) => (i.kind === 'reply' ? [i.reply.id] : []))
  const visible = ctx.ui.inboxAll ? items : items.slice(0, 4)
  const links = [
    replyIds.length > 1
      ? h(
          'button',
          { key: 'seen', type: 'button', class: 'link', title: t('Bot 的回复全部标为已读', 'Mark every Bot reply read'), onClick: () => ctx.a.markSeen(replyIds) },
          t('全部已读', 'Mark all read')
        )
      : null,
    hasAlerts
      ? h(
          'button',
          { key: 'bot', type: 'button', class: 'link', disabled: sending, onClick: () => ctx.a.escalate({}) },
          sending ? t('发送中…', 'Sending…') : t(`全部交给 ${route.botName}`, `Hand all to ${route.botName}`)
        )
      : null
  ].filter(Boolean)
  return Section({
    key: 'inbox',
    title: t('需要你', 'Needs you'),
    aside: links.length ? h('div', { class: 'section-links' }, links) : null,
    children: Group({
      class: 'inbox',
      flip: true,
      children: [
        ...visible.map((it) => (it.kind === 'reply' ? ReplyRow(ctx, it.id, it.reply) : AlertRow(ctx, it.id, it.alert, it.tone, it.workspace))),
        items.length > visible.length
          ? Row({
              key: 'more',
              class: 'more-row',
              title: t(`再显示 ${items.length - visible.length} 项`, `Show ${items.length - visible.length} more`),
              onClick: () => ctx.a.setUi({ inboxAll: true })
            })
          : null
      ]
    })
  })
}

/**
 * @param {Ctx} ctx @param {string} id @param {OpsAlert} alert @param {string} tone
 * @param {import('../../src/protocol.ts').LiveWorkspace | null} ws
 */
function AlertRow(ctx, id, alert, tone, ws) {
  const open = Boolean(ctx.ui.expanded[id])
  const route = routePreview(/** @type {any} */ (ctx.snap))
  const isAgent = alert.category === 'agent' && Boolean(alert.workspaceId)
  const glyph = alert.severity === 'critical' ? 'alertCircle' : isAgent ? 'terminal' : alert.category === 'orchestration' ? 'flow' : 'alert'
  const title = isAgent && ws ? ws.name : alert.title
  const subtitle = isAgent && ws ? [workspaceStateLabel(ws, ctx.now), ws.agentType].filter(Boolean).join(' · ') : alert.detail
  const goTo = () => alert.workspaceId && ctx.a.focus(alert.workspaceId, ws?.terminalId ?? null)
  return Row({
    key: id,
    class: 'inbox-row',
    enter: true,
    leave: true,
    leading: h('span', { class: cx(['glyph', `tone-${tone}`]) }, icon(glyph, { size: 15 })),
    title,
    subtitle,
    trailing: [
      alert.workspaceId
        ? Button({ key: 'go', kind: 'secondary', size: 'sm', label: t('前往', 'Go'), title: t('跳到对应工作区', 'Jump to workspace'), onClick: goTo })
        : Button({ key: 'bot', kind: 'quiet', size: 'sm', icon: 'bot', title: t(`交给 ${route.botName} 分析`, `Ask ${route.botName}`), onClick: () => ctx.a.escalate({ alertIds: [alert.id] }) }),
      Button({ key: 'x', kind: 'quiet', size: 'sm', icon: 'x', title: t('忽略 24 小时', 'Dismiss for 24h'), onClick: () => ctx.a.dismiss(alert.fingerprint) })
    ],
    onClick: () => ctx.a.toggle(id),
    children: Collapse({
      open,
      children: h(
        'div',
        { class: 'row-detail' },
        isAgent && ws?.lastMessage ? h('blockquote', { class: 'quote' }, ws.lastMessage) : h('p', null, alert.detail),
        alert.suggestedAction ? h('p', { class: 'hint' }, alert.suggestedAction) : null,
        alert.escalatedAt
          ? h('p', { class: 'hint tone-info' }, t(`已交给 ${route.botName} · ${formatAgo(alert.escalatedAt, ctx.now)}`, `Sent to ${route.botName} · ${formatAgo(alert.escalatedAt, ctx.now)}`))
          : null,
        h(
          'div',
          { class: 'inline-actions' },
          alert.workspaceId
            ? Button({ kind: 'ghost', size: 'sm', icon: 'bot', label: t(`交给 ${route.botName}`, `Ask ${route.botName}`), onClick: () => ctx.a.escalate({ alertIds: [alert.id] }) })
            : null,
          Button({ kind: 'ghost', size: 'sm', icon: 'mute', label: t('不再提醒', 'Mute'), title: t('状态变化前不再提醒', 'Mute until it changes'), onClick: () => ctx.a.mute(alert.fingerprint, alert.title, true) })
        )
      )
    })
  })
}

/** @param {Ctx} ctx @param {string} id @param {BotReply} reply */
function ReplyRow(ctx, id, reply) {
  const open = Boolean(ctx.ui.expanded[id])
  return Row({
    key: id,
    class: 'inbox-row reply-row',
    enter: true,
    leave: true,
    leading: h('span', { class: 'glyph tone-info' }, icon('bot', { size: 15 })),
    title: t(`${reply.botName} 回复了你`, `${reply.botName} replied`),
    subtitle: open ? cleanSubject(reply.subject) : plainText(reply.text) || t('已处理完，没写文字结论', 'Done, no written answer'),
    trailing: [
      h('span', { key: 'ago', class: 'meta num' }, formatAgo(reply.repliedAt, ctx.now)),
      Button({ key: 'seen', kind: 'quiet', size: 'sm', icon: 'check', title: t('知道了', 'Got it'), onClick: () => ctx.a.markSeen([reply.id]) })
    ],
    onClick: () => ctx.a.toggle(id),
    children: Collapse({
      open,
      children: h(
        'div',
        { class: 'row-detail reply-body' },
        reply.text
          ? markdown(reply.text, { onLink: ctx.a.openUrl })
          : h('p', { class: 'hint' }, t('它已经处理完这条，但没有在聊天里写文字结论（可能直接用工具处理了），打开聊天看看。', 'It finished but left no written answer; open the chat to see.')),
        h(
          'div',
          { class: 'inline-actions' },
          Button({ kind: 'secondary', size: 'sm', icon: 'check', label: t('知道了', 'Got it'), onClick: () => ctx.a.markSeen([reply.id]) }),
          Button({
            kind: 'ghost',
            size: 'sm',
            icon: 'external',
            label: t('打开聊天', 'Open chat'),
            title: t('在聊天里看，这条随之标为已读', 'Read it in the chat; marks it read'),
            onClick: () => {
              ctx.a.openBot(reply.botName)
              ctx.a.markSeen([reply.id])
            }
          })
        )
      )
    })
  })
}

/** @param {string} subject */
export function cleanSubject(subject) {
  return subject.replace(/^\[Ops Radar\]\s*/, '')
}


/* ───────────────────────── Cleanup ───────────────────────── */

/** @param {Ctx} ctx */
function CleanupSection(ctx) {
  const snap = /** @type {import('../../src/protocol.ts').OpsSnapshot} */ (ctx.snap)
  const now = ctx.now
  const gov = snap.cleanup.governor
  const orcaC = snap.cleanup.orca
  const dry = gov.dryRun
  const busyGc = isBusy(snap, 'gc:', true)
  const busyApply = (snap.busyActions || []).some((b) => b.startsWith('gc:') && b.endsWith(':apply'))
  const interval = Math.round((gov.intervalSec / 3600) * 10) / 10
  const lastRun = gov.historyRuns[0] ?? null
  const menuOpen = ctx.ui.menu === 'gc'
  const undoable = snap.counts.trashBatches
  const retireCount = (orcaC.preview?.rows ?? []).filter((r) => r.outcome !== 'kept' || r.reason === 'merged').length
  const trend = gov.trendDays.map((d) => d.reclaimedBytes)
  const nextOpen = Boolean(ctx.ui.expanded.next)
  const candidates = (dry?.candidates ?? []).filter((c) => c.sizeBytes > 0).slice(0, 6)

  const previewProblem = dry && (dry.execution !== 'dry-run' || dry.errors.length > 0)
  const previewDetails = dry ? [
    t(`${dry.filesystemItems} 项移入废纸篓 · ${formatBytes(dry.filesystemBytes)}`, `${dry.filesystemItems} to Trash · ${formatBytes(dry.filesystemBytes)}`),
    dry.ephemeralSimulators.length ? t(`删除 ${dry.ephemeralSimulators.length} 个模拟器`, `delete ${dry.ephemeralSimulators.length} simulators`) : null,
    dry.launchservicesGhostsCount ? t(`注销 ${dry.launchservicesGhostsCount} 项应用记录`, `unregister ${dry.launchservicesGhostsCount} apps`) : null
  ].filter(Boolean).join(' · ') : null

  const caption = [
    t(`每 ${interval} 小时`, `Every ${interval}h`),
    gov.lastRunAt ? t(`上次 ${formatClock(gov.lastRunAt)}`, `last ${formatClock(gov.lastRunAt)}`) : null,
    lastRun && lastRun.reclaimedBytes > 0 && Math.abs(lastRun.at - (gov.lastRunAt ?? 0)) < 3 * 3600_000
      ? t(`回收 ${formatBytes(lastRun.reclaimedBytes)}`, `freed ${formatBytes(lastRun.reclaimedBytes)}`)
      : null
  ]
    .filter(Boolean)
    .join(' · ')

  return Section({
    key: 'cleanup',
    title: t('清理', 'Cleanup'),
    children: Group({
      children: [
        h(
          'div',
          { key: 'hero', class: 'hero' },
          h(
            'div',
            { class: 'hero-top' },
            h(
              'div',
              { class: 'hero-left' },
              h('div', { class: 'eyebrow' }, t('下次自动清理', 'Next auto cleanup')),
              h('div', { class: 'hero-value num' }, formatCountdown(gov.nextRunAt, now))
            ),
            h(
              'div',
              { class: 'hero-actions' },
              Button({
                kind: 'primary',
                icon: 'sparkle',
                label: busyApply ? t('清理中', 'Cleaning') : t('立即清理', 'Clean now'),
                busy: busyApply,
                disabled: busyGc && !busyApply,
                title: t('按清理计划处理到期文件、模拟器和应用注册记录', 'Apply the daily cleanup plan to expired files, simulators and app registrations'),
                onClick: () => ctx.a.runGc('daily', true)
              }),
              h(
                'div',
                { class: 'menu-anchor' },
                Button({
                  kind: 'secondary',
                  icon: 'more',
                  title: t('更多清理方式', 'More cleanup options'),
                  onClick: () => ctx.a.setUi({ menu: menuOpen ? null : 'gc' })
                }),
                Menu({
                  open: menuOpen,
                  onClose: () => ctx.a.setUi({ menu: null }),
                  items: [
                    { key: 'preview', icon: 'eye', label: t('预览下一轮', 'Preview next run'), hint: t('只看不删', 'Nothing is moved'), onClick: () => ctx.a.runGc('daily', false) },
                    { key: 'end', icon: 'broom', label: t('收尾清理', 'Session-end cleanup'), hint: t('额外清掉本次测试产物', 'Also clears test leftovers'), onClick: () => ctx.a.runGc('session-end', true) },
                    { key: 'deep', icon: 'layers', label: t('深度清理', 'Deep cleanup'), hint: t('更紧的缓存期限', 'Tighter cache TTLs'), onClick: () => ctx.a.runGc('deep', true) },
                    'divider',
                    { key: 'plan', icon: 'clock', label: t('调整清理计划…', 'Cleanup schedule…'), onClick: () => ctx.a.push('settings') }
                  ]
                })
              )
            )
          ),
          Meter({ value: gcProgress(gov, now), class: 'hero-meter', tone: 'fg' }),
          h('div', { class: 'caption num' }, caption)
        ),
        Row({
          key: 'next',
          leading: icon('broom', { size: 15 }),
          title: previewProblem ? t('清理预览未完成', 'Cleanup preview incomplete') : dry
            ? dry.totalCandidates > 0
              ? t(`下一轮将清理 ${dry.totalCandidates} 项`, `Next run clears ${dry.totalCandidates} items`)
              : t('下一轮没有到期的项目', 'Nothing due next run')
            : t('正在预览下一轮…', 'Previewing next run…'),
          subtitle: previewProblem && dry ? dry.errors[0] || dry.execution : dry
            ? dry.totalCandidates > 0
              ? previewDetails
              : t(`${dry.protectedSkipsCount} 项受保护已跳过`, `${dry.protectedSkipsCount} protected items skipped`)
            : null,
          trailing: candidates.length ? icon('chevronDown', { size: 14, class: cx(['chev', { open: nextOpen }]) }) : null,
          onClick: candidates.length ? () => ctx.a.toggle('next') : undefined,
          children: candidates.length
            ? Collapse({
                open: nextOpen,
                children: h(
                  'div',
                  { class: 'sublist' },
                  candidates.map((c) =>
                    h(
                      'div',
                      { key: c.path, class: 'subrow' },
                      Badge({ text: categoryLabel(c.category) }),
                      h('span', { class: 'subrow-title', title: c.path }, baseName(c.path)),
                      h('span', { class: 'num subrow-size' }, formatBytes(c.sizeBytes))
                    )
                  )
                )
              })
            : null
        }),
        Row({
          key: 'orca',
          leading: icon('folder', { size: 15 }),
          title: t('工作树清理', 'Worktree cleanup'),
          subtitle: orcaC.nextRunAt
            ? t(`Orca 每小时检查 · ${formatIn(orcaC.nextRunAt, now)}`, `Orca hourly · ${formatIn(orcaC.nextRunAt, now)}`)
            : t('Orca 每小时检查', 'Orca checks hourly'),
          trailing: retireCount > 0 ? Badge({ tone: 'info', text: t(`${retireCount} 个可退役`, `${retireCount} to retire`) }) : null,
          chevron: true,
          onClick: () => ctx.a.push('cleanup', { tab: 'worktrees' })
        }),
        Row({
          key: 'history',
          leading: icon('undo', { size: 15 }),
          title: t('清理记录', 'History & undo'),
          subtitle: t(
            `24 小时 ${formatBytes(gov.totalReclaimed24hBytes)} · 7 天 ${formatBytes(gov.totalReclaimed7dBytes)}`,
            `24h ${formatBytes(gov.totalReclaimed24hBytes)} · 7d ${formatBytes(gov.totalReclaimed7dBytes)}`
          ),
          trailing: [
            trend.length ? MiniBars({ key: 'bars', values: trend }) : null,
            undoable ? Badge({ key: 'undo', text: t(`${undoable} 批可撤销`, `${undoable} undoable`) }) : null
          ],
          chevron: true,
          onClick: () => ctx.a.push('cleanup', { tab: 'trash' })
        })
      ]
    })
  })
}

/* ───────────────────────── Space ───────────────────────── */

/** @param {Ctx} ctx */
function StorageSection(ctx) {
  const snap = /** @type {import('../../src/protocol.ts').OpsSnapshot} */ (ctx.snap)
  const disk = snap.disk
  const trend = snap.diskTrend
  const warnPct = snap.settings.diskWarnFreePercent
  const reclaim = snap.cleanup.governor.dryRun?.reclaimableBytes ?? 0
  const top = snap.storage.topOffenders.slice(0, 3)
  const max = Math.max(1, top[0]?.sizeBytes ?? 1)
  const tone = !disk ? 'fg' : disk.freePct <= warnPct / 2 ? 'danger' : disk.freePct <= warnPct ? 'warn' : 'fg'
  const scanning = !snap.storage.scannedAt
  const stranded = (snap.storage.legacyTotalBytes || 0) + (snap.storage.strandedTotalBytes || 0)

  /** @type {{ text: string, tone: string }} */
  let forecast
  const rate = trend?.ratePctPerDay ?? null
  if (!trend || rate === null) {
    forecast = { text: t(`正在积累趋势数据（${trend?.sampleHours ?? 0}/6 小时）`, `Collecting trend data (${trend?.sampleHours ?? 0}/6h)`), tone: 'muted' }
  } else if (trend.daysToWarn !== null) {
    forecast = {
      text: t(`近 3 天每天少 ${Math.abs(rate)}%，约 ${trend.daysToWarn} 天后低于 ${warnPct}%`, `Losing ${Math.abs(rate)}%/day, below ${warnPct}% in ~${trend.daysToWarn}d`),
      tone: trend.daysToWarn < 14 ? 'warn' : 'muted'
    }
  } else if (rate <= -0.05) {
    forecast = { text: t(`近 3 天每天少 ${Math.abs(rate)}%`, `Losing ${Math.abs(rate)}%/day`), tone: 'muted' }
  } else if (rate >= 0.05) {
    forecast = { text: t(`近 3 天每天多出 ${rate}%`, `Gaining ${rate}%/day`), tone: 'ok' }
  } else {
    forecast = { text: t('近 3 天基本稳定', 'Stable over 3 days'), tone: 'muted' }
  }

  const avail = disk ? bytesParts(disk.availBytes) : null
  return Section({
    key: 'space',
    title: t('空间', 'Space'),
    children: Group({
      children: [
        h(
          'div',
          { key: 'cap', class: cx(['capacity-block', `tone-${tone}`]) },
          h(
            'div',
            { class: 'capacity-head' },
            h(
              'div',
              { class: 'cap-value num' },
              avail ? [avail.value, h('span', { class: 'cap-unit' }, `${avail.unit} ${t('可用', 'free')}`)] : '—'
            ),
            disk ? h('div', { class: 'cap-total num' }, t(`已用 ${Math.round(100 - disk.freePct)}% · 共 ${formatBytes(disk.totalBytes)}`, `${Math.round(100 - disk.freePct)}% used · ${formatBytes(disk.totalBytes)}`)) : null
          ),
          disk ? CapacityBar({ total: disk.totalBytes, used: disk.usedBytes, reclaimable: reclaim, tone }) : null,
          trend && trend.points.length >= 2 ? Sparkline({ points: trend.points, warnPct }) : null,
          h('div', { class: cx(['caption', `tone-${forecast.tone}`]) }, forecast.text)
        ),
        scanning && top.length === 0
          ? Row({ key: 'scan', leading: Spinner(), title: t('正在扫描空间大户…', 'Scanning large folders…'), subtitle: t('首次约需 20 秒', 'First scan takes ~20s') })
          : top.map((o) => OffenderRow(ctx, o, max)),
        Row({
          key: 'all',
          class: 'more-row',
          title: t('查看全部', 'See all'),
          subtitle: stranded > 0 ? t(`滞留 work/ 共 ${formatBytes(stranded)}`, `Stranded work/ ${formatBytes(stranded)}`) : null,
          trailing: h('span', { class: 'meta num' }, String(snap.storage.topOffenders.length)),
          chevron: true,
          onClick: () => ctx.a.push('storage')
        })
      ]
    })
  })
}

/** @param {Ctx} ctx @param {import('../../src/protocol.ts').StorageOffender} o @param {number} max */
export function OffenderRow(ctx, o, max) {
  const subtitle = offenderMeta(o).filter(Boolean).join(' · ')
  return Row({
    key: `o:${o.id}`,
    class: 'offender-row',
    title: o.name,
    titleAttr: o.path,
    subtitle,
    trailing: [
      o.pinned ? h('span', { key: 'pin', class: 'pin-ico', title: t('已用 .keep 保护', 'Protected by .keep') }, icon('lock', { size: 12 })) : null,
      h('span', { key: 'size', class: 'size num' }, formatBytes(o.sizeBytes))
    ],
    onClick: o.workspaceId ? () => ctx.a.focus(/** @type {string} */ (o.workspaceId), null) : () => ctx.a.push('storage'),
    children: Meter({ value: o.sizeBytes / max, class: 'row-meter', tone: o.kind === 'gc_candidate' ? 'warn' : 'fg' })
  })
}

/* ───────────────────────── Agents ───────────────────────── */

/** @param {Ctx} ctx */
function AgentsSection(ctx) {
  const snap = /** @type {import('../../src/protocol.ts').OpsSnapshot} */ (ctx.snap)
  const c = snap.counts
  const busy = busyWorkspaces(snap)
  const stalled = snap.live.orchestration?.stalled ?? []
  const idle = Math.max(0, snap.live.totalWorkspaceCount - c.workingAgents - c.waitingAgents - c.blockedAgents)
  /** @param {string} tone @param {number} n @param {string} label */
  const stat = (tone, n, label) =>
    h('div', { key: label, class: cx(['stat', `tone-${tone}`, { zero: n === 0 }]) }, h('span', { class: 'stat-n num' }, String(n)), h('span', { class: 'stat-l' }, label))
  return Section({
    key: 'agents',
    title: t('Agent', 'Agents'),
    children: Group({
      flip: true,
      children: [
        h(
          'div',
          { key: 'stats', class: 'stats' },
          stat('ok', c.workingAgents, t('运行中', 'running')),
          stat('attn', c.waitingAgents, t('等你', 'waiting')),
          stat('danger', c.blockedAgents, t('阻塞', 'blocked')),
          stat('muted', idle, t('空闲', 'idle'))
        ),
        busy.slice(0, 4).map((w) => WorkspaceRow(ctx, w)),
        stalled.length
          ? Row({
              key: 'stalled',
              tone: 'warn',
              leading: h('span', { class: 'glyph tone-warn' }, icon('flow', { size: 15 })),
              title: t(`${stalled.length} 个编排 Worker 退出了但没汇报`, `${stalled.length} orchestration worker(s) exited silently`),
              subtitle: stalled.map((s) => s.workspaceName).slice(0, 3).join('、'),
              chevron: true,
              onClick: () => ctx.a.push('agents')
            })
          : null,
        Row({
          key: 'all',
          class: 'more-row',
          title: t('全部工作区', 'All workspaces'),
          trailing: h('span', { class: 'meta num' }, String(snap.live.totalWorkspaceCount)),
          chevron: true,
          onClick: () => ctx.a.push('agents')
        })
      ]
    })
  })
}

/** @param {Ctx} ctx @param {import('../../src/protocol.ts').LiveWorkspace} w */
export function WorkspaceRow(ctx, w) {
  const tone = workspaceTone(w.state)
  const sub = [w.agentType, w.lastMessage ? plainText(w.lastMessage, 120) : w.project].filter(Boolean).join(' · ')
  return Row({
    key: `w:${w.id}`,
    class: 'ws-row',
    leading: Dot({ tone, pulse: w.state === 'working' || w.state === 'waiting' }),
    title: w.name,
    subtitle: sub,
    trailing: h('span', { class: cx(['meta num', `tone-${tone}`]) }, workspaceStateLabel(w, ctx.now)),
    onClick: () => ctx.a.focus(w.id, w.terminalId),
    titleAttr: w.path
  })
}

/* ───────────────────────── Bot ───────────────────────── */

/** @param {Ctx} ctx */
function BotSection(ctx) {
  const snap = /** @type {import('../../src/protocol.ts').OpsSnapshot} */ (ctx.snap)
  const route = routePreview(snap)
  const bot = route.bot
  const pending = pendingReplies(snap)[0] ?? null
  const newest = (snap.replies ?? []).find((r) => r.status === 'ready') ?? null
  // An unread reply already sits in "Needs you"; here we only keep the last one you have seen.
  const latest = newest && newest.seen ? newest : null
  const lastSaid = newest ? null : (route.chats.find((c) => c.lastSaid) ?? null)
  const mode = snap.settings.botAlertMode
  const modeText = mode === 'manual' ? t('仅手动', 'manual only') : mode === 'all' ? t('告警自动交给它', 'auto: all alerts') : t('紧急问题自动交给它', 'auto: critical only')
  const replyOpen = Boolean(ctx.ui.expanded.botReply)
  return Section({
    key: 'bot',
    title: route.botName,
    children: Group({
      children: [
        Row({
          key: 'head',
          leading: h('span', { class: 'avatar' }, route.botName.slice(0, 1).toUpperCase()),
          title: h('span', null, route.botName, bot ? h('span', { class: 'title-meta' }, bot.agent) : null),
          subtitle: modeText,
          trailing: h('span', { class: cx(['route', { warn: route.fellBack }]), title: route.fellBack ? t('主聊天额度用完或出错，已自动改发其它聊天', 'Home chat failed; auto-routed') : '' }, '→ ', route.target),
          chevron: true,
          onClick: () => ctx.a.push('bot')
        }),
        pending
          ? Row({
              key: `p:${pending.id}`,
              enter: true,
              leave: true,
              leading: Spinner(),
              title: t(`${pending.botName} 正在分析…`, `${pending.botName} is on it…`),
              subtitle: cleanSubject(pending.subject),
              trailing: h('span', { class: 'meta num' }, formatAgo(pending.sentAt, ctx.now))
            })
          : null,
        latest
          ? h(
              'div',
              {
                key: `r:${latest.id}`,
                class: cx(['bot-reply', { open: replyOpen }]),
                // Collapsed: the whole quote expands it. Open: only "收起" collapses, so reading
                // and selecting text never closes it.
                onClick: () => !replyOpen && !String(window.getSelection?.() || '') && ctx.a.toggle('botReply')
              },
              h('div', { class: 'bot-reply-meta' }, t(`${formatAgo(latest.repliedAt, ctx.now)}的分析`, `Analysis · ${formatAgo(latest.repliedAt, ctx.now)}`), h('span', { class: 'sep' }, '·'), cleanSubject(latest.subject)),
              h('div', { class: 'bot-reply-body' }, markdown(latest.text, { onLink: ctx.a.openUrl, maxBlocks: replyOpen ? undefined : 3 })),
              markdownBlockCount(latest.text) > 3
                ? h(
                    'button',
                    {
                      type: 'button',
                      class: 'link bot-reply-more',
                      onClick: (/** @type {Event} */ e) => {
                        e.stopPropagation()
                        ctx.a.toggle('botReply')
                      }
                    },
                    replyOpen ? t('收起', 'Less') : t('展开全文', 'Read all')
                  )
                : null
            )
          : lastSaid
            ? h('div', { key: 'said', class: 'bot-reply quiet' }, h('div', { class: 'bot-reply-body clamp' }, plainText(lastSaid.lastSaid, 240)))
            : null,
        Composer(ctx, route.botName, route.target)
      ]
    })
  })
}

/** @param {Ctx} ctx @param {string} botName @param {string} target */
export function Composer(ctx, botName, target) {
  const sending = isBusy(ctx.snap, 'bot-send')
  const value = ctx.ui.composer
  const send = () => {
    const note = value.trim()
    if (!note || sending) return
    ctx.a.escalate({ customNote: note })
    ctx.a.setUi({ composer: '' })
  }
  return h(
    'div',
    { key: 'composer', class: 'composer' },
    h('input', {
      type: 'text',
      class: 'composer-input',
      value,
      placeholder: t(`问 ${botName}：比如哪些空间可以放心清理？`, `Ask ${botName} anything about your workspaces`),
      'aria-label': t(`发给 ${botName} · ${target}`, `Message ${botName} · ${target}`),
      onInput: (/** @type {any} */ e) => ctx.a.setUi({ composer: e.target.value }),
      onCompositionstart: () => ctx.a.setComposing(true),
      onCompositionend: (/** @type {any} */ e) => {
        ctx.a.setComposing(false)
        ctx.a.setUi({ composer: e.target.value })
      },
      onKeydown: (/** @type {KeyboardEvent} */ e) => {
        if (e.key === 'Enter' && !e.isComposing && !ctx.ui.composing) {
          e.preventDefault()
          send()
        }
      }
    }),
    Button({ kind: 'primary', size: 'sm', icon: 'send', title: t(`发送给 ${botName} · ${target}`, `Send to ${botName} · ${target}`), busy: sending, disabled: !value.trim(), onClick: send })
  )
}

/* ───────────────────────── System ───────────────────────── */

/** @param {string} state */
export function jobTone(state) {
  if (state === 'fail' || state === 'stale' || state === 'absent') return 'danger'
  if (state === 'warn') return 'warn'
  if (state === 'running') return 'info'
  if (state === 'ok') return 'ok'
  return 'muted'
}

/** @param {Ctx} ctx */
function SystemSection(ctx) {
  const snap = /** @type {import('../../src/protocol.ts').OpsSnapshot} */ (ctx.snap)
  const { jobs, doctor, audit } = snap.health
  const bad = jobs.filter((j) => jobTone(j.state) === 'danger' || jobTone(j.state) === 'warn')
  const devices = snap.live.testDevices
  const deviceCount = devices.activeLeases.length + devices.ephemeralSimulators.length + devices.runningQemu.length
  const tokens = (audit.globalTokens || 0) + (audit.skillsTokens || 0)
  return Section({
    key: 'system',
    title: t('系统', 'System'),
    children: Group({
      children: [
        Row({
          key: 'jobs',
          leading: icon('shield', { size: 15 }),
          title: t('后台任务', 'Background jobs'),
          subtitle: jobs.length === 0 ? t('未发现蓝图后台任务', 'No blueprint jobs found') : bad.length ? bad.map((j) => `${j.name} ${jobStateLabel(j.state)}`).join('，') : t(`${jobs.length} 项都正常`, `All ${jobs.length} healthy`),
          trailing: h('span', { class: 'dots' }, jobs.map((j) => Dot({ key: j.name, tone: jobTone(j.state) }))),
          chevron: true,
          onClick: () => ctx.a.push('health')
        }),
        Row({
          key: 'doctor',
          leading: icon(doctor.ok === false ? 'alertCircle' : 'checkCircle', { size: 15 }),
          title: t('体检', 'Doctor'),
          subtitle:
            doctor.ok === null
              ? t('体检中…', 'Checking…')
              : doctor.ok
                ? t('doctor.py 全部通过', 'All doctor.py checks passed')
                : doctor.attention[0] || t('有需要处理的项', 'Needs attention'),
          trailing: doctor.ok === false ? Badge({ tone: 'danger', text: String(doctor.attention.length) }) : null,
          chevron: true,
          onClick: () => ctx.a.push('health')
        }),
        Row({
          key: 'tokens',
          leading: icon('layers', { size: 15 }),
          title: t('启动上下文', 'Startup context'),
          subtitle: t(`规则 ${formatTokens(audit.globalTokens)} · Skills ${formatTokens(audit.skillsTokens)} · MCP ${audit.mcpClaude}/${audit.mcpCodex}`, `Rules ${formatTokens(audit.globalTokens)} · Skills ${formatTokens(audit.skillsTokens)} · MCP ${audit.mcpClaude}/${audit.mcpCodex}`),
          trailing: h('span', { class: 'meta num' }, `~${formatTokens(tokens)}`),
          chevron: true,
          onClick: () => ctx.a.push('health')
        }),
        deviceCount > 0
          ? Row({
              key: 'devices',
              leading: icon('device', { size: 15 }),
              title: t('临时设备', 'Test devices'),
              subtitle: t(
                `${devices.activeLeases.length} 个租约 · ${devices.ephemeralSimulators.length} 个残留模拟器 · ${devices.runningQemu.length} 个 QEMU`,
                `${devices.activeLeases.length} leases · ${devices.ephemeralSimulators.length} leftover sims · ${devices.runningQemu.length} QEMU`
              ),
              chevron: true,
              onClick: () => ctx.a.push('health')
            })
          : null
      ]
    })
  })
}

/** @param {Ctx} ctx */
function Footer(ctx) {
  return h(
    'footer',
    { key: 'foot', class: 'foot' },
    h('button', { type: 'button', class: 'link', onClick: () => ctx.a.exportReport() }, icon('download', { size: 12 }), t('导出报告', 'Export report')),
    h('span', { class: 'sep' }, '·'),
    h('span', null, 'Ops Radar')
  )
}
