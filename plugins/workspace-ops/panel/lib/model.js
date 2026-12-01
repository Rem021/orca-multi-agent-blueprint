// @ts-check
// View model: everything the views derive from a snapshot, kept pure so it can be unit tested.

import { categoryLabel, formatAgo, formatBytes, formatCountdown, formatDayTime, formatSpan, shortPath, t } from './format.js'

/** @typedef {import('../../src/protocol.ts').OpsSnapshot} OpsSnapshot */
/** @typedef {import('../../src/protocol.ts').OpsAlert} OpsAlert */
/** @typedef {import('../../src/protocol.ts').BotReply} BotReply */
/** @typedef {import('../../src/protocol.ts').LiveWorkspace} LiveWorkspace */
/** @typedef {import('../../src/protocol.ts').BotInfo} BotInfo */
/** @typedef {import('../../src/protocol.ts').BotChatSummary} BotChatSummary */

/** @param {OpsSnapshot | null} snap @param {string} key @param {boolean} [prefix] */
export function isBusy(snap, key, prefix = false) {
  const list = snap?.busyActions ?? []
  return prefix ? list.some((b) => String(b).startsWith(key)) : list.includes(key)
}

/** @param {OpsSnapshot} snap */
export function activeAlerts(snap) {
  return (snap.alerts ?? []).filter((a) => !a.dismissed && a.severity !== 'info')
}

/** @param {OpsSnapshot} snap */
export function unreadReplies(snap) {
  return (snap.replies ?? []).filter((r) => r.status === 'ready' && !r.seen)
}

/** @param {OpsSnapshot} snap */
export function pendingReplies(snap) {
  return (snap.replies ?? []).filter((r) => r.status === 'pending')
}

/**
 * The one-line answer to "is everything fine?" shown at the top of the panel.
 * @param {OpsSnapshot | null} snap
 * @param {number} now
 * @returns {{ tone: 'ok' | 'attn' | 'danger' | 'muted', icon: string, title: string, sub: string }}
 */
export function deriveStatus(snap, now) {
  if (!snap) return { tone: 'muted', icon: 'clock', title: t('正在连接…', 'Connecting…'), sub: '' }
  const next = snap.cleanup?.governor?.nextRunAt
  const ago = formatAgo(snap.generatedAt, now)
  const updated = isBusy(snap, 'refresh:', true)
    ? t('正在刷新…', 'Refreshing…')
    : t(ago === '刚刚' ? '刚刚更新' : `${ago}更新`, `updated ${ago}`)
  const due = next ? next - now <= 30_000 : false
  const sub = next
    ? due
      ? t(`即将自动清理 · ${updated}`, `Cleanup due · ${updated}`)
      : t(`下次清理 ${formatCountdown(next, now)} · ${updated}`, `Next cleanup ${formatCountdown(next, now)} · ${updated}`)
    : updated
  if (snap.status === 'error' || (snap.status === 'loading' && snap.error)) {
    return { tone: 'danger', icon: 'alertCircle', title: t('无法读取运维数据', 'Telemetry unavailable'), sub: snap.error || sub }
  }
  if (snap.status === 'loading') {
    return { tone: 'muted', icon: 'clock', title: t('正在采集…', 'Collecting…'), sub }
  }
  const alerts = activeAlerts(snap)
  const crit = alerts.filter((a) => a.severity === 'critical').length
  const todo = alerts.length - crit + unreadReplies(snap).length
  if (crit > 0) {
    return { tone: 'danger', icon: 'alertCircle', title: t(`${crit} 项紧急问题`, `${crit} critical issue${crit > 1 ? 's' : ''}`), sub }
  }
  if (snap.status === 'degraded') {
    return { tone: 'attn', icon: 'alert', title: t('部分数据更新失败', 'Some telemetry is stale'), sub: snap.error || sub }
  }
  if (todo > 0) {
    return { tone: 'attn', icon: 'bell', title: t(`${todo} 件事待处理`, `${todo} thing${todo > 1 ? 's' : ''} need you`), sub }
  }
  const working = snap.counts?.workingAgents ?? 0
  return {
    tone: 'ok',
    icon: 'checkCircle',
    title: working > 0 ? t(`一切正常 · ${working} 个 Agent 在跑`, `All good · ${working} agents running`) : t('一切正常', 'All good'),
    sub
  }
}

/**
 * @typedef {{ id: string, kind: 'alert', tone: 'danger' | 'warn' | 'attn', alert: OpsAlert, workspace: LiveWorkspace | null } |
 *   { id: string, kind: 'reply', tone: 'info', reply: BotReply }} InboxItem
 */

/**
 * Everything that needs the user, most urgent first: critical alerts, new Bot replies, then
 * agents waiting on the user and other warnings.
 * @param {OpsSnapshot} snap
 * @returns {InboxItem[]}
 */
export function deriveInbox(snap) {
  const wsById = new Map((snap.live?.workspaces ?? []).map((w) => [w.id, w]))
  /** @type {InboxItem[]} */
  const crit = []
  /** @type {InboxItem[]} */
  const warn = []
  for (const a of activeAlerts(snap)) {
    const workspace = a.workspaceId ? wsById.get(a.workspaceId) ?? null : null
    if (a.severity === 'critical') crit.push({ id: `a:${a.fingerprint}`, kind: 'alert', tone: 'danger', alert: a, workspace })
    else warn.push({ id: `a:${a.fingerprint}`, kind: 'alert', tone: a.category === 'agent' ? 'attn' : 'warn', alert: a, workspace })
  }
  warn.sort((x, y) => {
    const xa = x.kind === 'alert' && x.alert.category === 'agent' ? 0 : 1
    const ya = y.kind === 'alert' && y.alert.category === 'agent' ? 0 : 1
    return xa - ya
  })
  /** @type {InboxItem[]} */
  const replies = unreadReplies(snap).map((r) => ({ id: `r:${r.id}`, kind: 'reply', tone: 'info', reply: r }))
  return [...crit, ...replies, ...warn]
}

/** Where the next message to the Bot will land, including automatic fallback. @param {OpsSnapshot} snap */
export function routePreview(snap) {
  const bots = snap.live?.bots ?? []
  const botName = snap.settings?.botName || bots[0]?.name || 'Ram'
  const bot = bots.find((b) => b.name === botName) ?? bots[0] ?? null
  const chats = (bot?.chats ?? []).filter((c) => !c.closed)
  const pref = snap.settings?.botChatId || 'auto'
  const home = chats.find((c) => c.home) ?? null
  const base = { bot, botName, chats, pref, homeFailed: Boolean(home?.failed) }
  if (pref === 'new') return { ...base, target: t('新聊天', 'New chat'), fellBack: false }
  if (pref === 'home') return { ...base, target: home?.displayTitle || t('主聊天', 'Home'), fellBack: false }
  if (pref !== 'auto') {
    const exact = chats.find((c) => c.id === pref)
    if (exact) return { ...base, target: cleanChatTitle(exact.displayTitle || exact.title, exact.home, exact.agent), fellBack: false }
  }
  if (home && !home.failed) return { ...base, pref: 'auto', target: home.displayTitle || t('主聊天', 'Home'), fellBack: false }
  if (home && home.failed) {
    const avoid = (home.agent || bot?.agent || '').toLowerCase()
    const alts = chats
      .filter((c) => !c.home && !c.failed)
      .sort((a, b) => {
        const ad = avoid && a.agent && a.agent.toLowerCase() !== avoid ? 1 : 0
        const bd = avoid && b.agent && b.agent.toLowerCase() !== avoid ? 1 : 0
        if (ad !== bd) return bd - ad
        return (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
      })
    return {
      ...base,
      pref: 'auto',
      target: alts[0] ? cleanChatTitle(alts[0].displayTitle || alts[0].title, false, alts[0].agent) : t('新聊天', 'New chat'),
      fellBack: true
    }
  }
  return { ...base, pref: 'auto', target: t('主聊天', 'Home'), fellBack: false }
}

/** One-line plain text from Markdown (agent last messages, reply previews). @param {string} text @param {number} [max] */
export function plainText(text, max = 160) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#>*`_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

/** Subtitle for a storage row without repeating the name or the category. @param {import('../../src/protocol.ts').StorageOffender} o */
export function offenderMeta(o) {
  const cat = categoryLabel(o.kind)
  const project = o.project && o.project !== cat && !o.name.toLowerCase().startsWith(o.project.toLowerCase()) ? o.project : null
  return [cat, project, o.ageDays != null ? t(`${o.ageDays} 天`, `${o.ageDays}d`) : null]
}

/**
 * A readable chat name. Orca titles a new chat from its first message, so chats this plugin
 * opened can be called "──── From: PLUGIN:…"; those become the message subject instead.
 * @param {string | null | undefined} raw @param {boolean} home @param {string | null} [agent]
 */
export function cleanChatTitle(raw, home, agent = null) {
  if (home) return t('主聊天', 'Home')
  let s = String(raw || '').replace(/^[\s─━—-]+/, '').trim()
  if (/^from:/i.test(s)) {
    const subject = /subject:\s*(.+)$/im.exec(s)
    s = subject ? subject[1].replace(/^\[Ops Radar\]\s*/, '').trim() : 'Ops Radar'
  }
  if (!s || s === 'Home') return agent ? `${agent.charAt(0).toUpperCase()}${agent.slice(1)} Chat` : t('聊天', 'Chat')
  return s
}

/** @param {BotChatSummary} chat */
export function chatLabel(chat) {
  const raw = cleanChatTitle(chat.displayTitle || chat.title, chat.home, chat.agent)
  return raw.length > 16 ? `${raw.slice(0, 15)}…` : raw
}

/** @param {string} state */
export function jobStateLabel(state) {
  const zh = { ok: '正常', warn: '警告', fail: '失败', stale: '过期', absent: '未运行', running: '运行中', skipped: '跳过', unknown: '未知' }
  const en = { ok: 'ok', warn: 'warning', fail: 'failed', stale: 'stale', absent: 'not running', running: 'running', skipped: 'skipped', unknown: 'unknown' }
  return /** @type {Record<string, string>} */ (t('zh', 'en') === 'zh' ? zh : en)[state] || state
}

/** Fraction of the current cleanup interval already elapsed. @param {OpsSnapshot['cleanup']['governor']} gov @param {number} now */
export function gcProgress(gov, now) {
  if (!gov.lastRunAt || !gov.nextRunAt || gov.nextRunAt <= gov.lastRunAt) return 0
  return Math.max(0, Math.min(1, (now - gov.lastRunAt) / (gov.nextRunAt - gov.lastRunAt)))
}

/** @param {OpsSnapshot} snap */
export function busyWorkspaces(snap) {
  const rank = { waiting: 0, blocked: 1, working: 2, done: 3, active: 4, inactive: 5 }
  return (snap.live?.workspaces ?? [])
    .filter((w) => w.state === 'waiting' || w.state === 'blocked' || w.state === 'working')
    .sort((a, b) => rank[a.state] - rank[b.state] || (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
}

/** @param {LiveWorkspace} w @param {number} now */
export function workspaceStateLabel(w, now) {
  const since = w.stateStartedAt ? formatSpan(now - w.stateStartedAt) : ''
  switch (w.state) {
    case 'waiting':
      return t(`等你 ${since}`, `Waiting ${since}`)
    case 'blocked':
      return t('阻塞', 'Blocked')
    case 'working':
      return since ? t(`运行 ${since}`, `Running ${since}`) : t('运行中', 'Running')
    case 'done':
      return t('完成', 'Done')
    case 'active':
      return t('打开', 'Open')
    default:
      return t('空闲', 'Idle')
  }
}

/** @param {LiveWorkspace['state']} state */
export function workspaceTone(state) {
  if (state === 'waiting') return 'attn'
  if (state === 'blocked') return 'danger'
  if (state === 'working') return 'ok'
  if (state === 'done' || state === 'active') return 'info'
  return 'muted'
}

/** A Markdown status report for sharing (exported through Orca's save dialog). @param {OpsSnapshot} snap @param {number} now */
export function buildReport(snap, now) {
  const gov = snap.cleanup.governor
  const lines = [`# Ops Radar 运维报告`, ``, `生成时间：${new Date(now).toLocaleString()}`, ``]
  lines.push(`## 磁盘`)
  if (snap.disk) {
    lines.push(
      `- 可用 ${formatBytes(snap.disk.availBytes)} / ${formatBytes(snap.disk.totalBytes)}（${snap.disk.freePct.toFixed(1)}%）`
    )
  }
  const trend = snap.diskTrend
  if (trend && trend.ratePctPerDay !== null) {
    lines.push(
      `- 近 ${trend.sampleHours} 小时趋势 ${trend.ratePctPerDay > 0 ? '+' : ''}${trend.ratePctPerDay}%/天${trend.daysToWarn !== null ? `，约 ${trend.daysToWarn} 天后低于预警线` : ''}`
    )
  }
  lines.push(``, `## 清理`)
  lines.push(`- 下次自动清理：${gov.nextRunAt ? formatDayTime(gov.nextRunAt, now) : '未知'}（每 ${Math.round((gov.intervalSec / 3600) * 10) / 10} 小时）`)
  lines.push(`- 近 24 小时回收 ${formatBytes(gov.totalReclaimed24hBytes)}（${gov.totalReclaimed24hItems} 项），近 7 天 ${formatBytes(gov.totalReclaimed7dBytes)}`)
  if (gov.dryRun) lines.push(`- 下一轮预计清理 ${gov.dryRun.totalCandidates} 项，${formatBytes(gov.dryRun.reclaimableBytes)}`)
  const top = snap.storage.topOffenders.slice(0, 8)
  if (top.length) {
    lines.push(``, `## 空间大户`)
    for (const o of top) lines.push(`- ${o.name}（${categoryLabel(o.kind)}${o.project ? ` · ${o.project}` : ''}）${formatBytes(o.sizeBytes)} — \`${shortPath(o.path)}\``)
  }
  const alerts = activeAlerts(snap)
  lines.push(``, `## 告警（${alerts.length}）`)
  if (!alerts.length) lines.push(`- 无`)
  for (const a of alerts) lines.push(`- ${a.severity === 'critical' ? '紧急' : '提醒'}：${a.title} — ${a.detail}`)
  const busy = busyWorkspaces(snap)
  lines.push(``, `## Agent（运行 ${snap.counts.workingAgents} · 等待 ${snap.counts.waitingAgents} · 阻塞 ${snap.counts.blockedAgents}）`)
  for (const w of busy.slice(0, 10)) lines.push(`- ${w.name}：${workspaceStateLabel(w, now)}${w.agentType ? `（${w.agentType}）` : ''}`)
  lines.push(``, `## 后台任务`)
  for (const j of snap.health.jobs) lines.push(`- ${j.name}：${j.state}${j.message ? ` — ${j.message}` : ''}`)
  const reply = (snap.replies ?? []).find((r) => r.status === 'ready')
  if (reply) lines.push(``, `## ${reply.botName} 最近的分析（${formatDayTime(reply.repliedAt, now)}）`, ``, reply.text)
  return `${lines.join('\n')}\n`
}
