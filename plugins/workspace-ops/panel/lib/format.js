// @ts-check
// Formatting and copy helpers shared by every view. Pure functions: safe to unit test in Node.

/** @returns {boolean} */
export function isZh() {
  const host = typeof window !== 'undefined' ? /** @type {any} */ (window).orca : null
  const loc = host && host.locale ? host.locale : 'zh-CN'
  return String(loc).toLowerCase().startsWith('zh')
}

/** @param {string} zh @param {string} en */
export function t(zh, en) {
  return isZh() ? zh : en
}

/** @param {number} bytes */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let v = bytes
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i += 1
  }
  const d = i === 0 ? 0 : v >= 100 ? 0 : v >= 10 ? 1 : 2
  return `${v.toFixed(d)} ${units[i]}`
}

/** Split "740 KB" into a number part and a unit part for big-number typography. @param {number} bytes */
export function bytesParts(bytes) {
  const s = formatBytes(bytes)
  const i = s.lastIndexOf(' ')
  return { value: s.slice(0, i), unit: s.slice(i + 1) }
}

/** Countdown until `target` ("3h 55m", "14m", "即将"). @param {number | null | undefined} target @param {number} now */
export function formatCountdown(target, now) {
  if (!target) return '—'
  const diff = target - now
  if (diff <= 30_000) return t('即将', 'Due')
  const mins = Math.ceil(diff / 60_000)
  if (mins < 60) return `${mins}m`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  if (h < 24) return m ? `${h}h ${m}m` : `${h}h`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`
}

/** "in 14m" style phrase that reads right when the moment has come ("马上" instead of "即将 后"). @param {number | null | undefined} target @param {number} now */
export function formatIn(target, now) {
  if (!target) return '—'
  if (target - now <= 30_000) return t('马上', 'any moment')
  return t(`${formatCountdown(target, now)} 后`, `in ${formatCountdown(target, now)}`)
}

/** @param {number | null | undefined} ms @param {number} now */
export function formatAgo(ms, now) {
  if (!ms) return '—'
  const diff = Math.max(0, now - ms)
  if (diff < 45_000) return t('刚刚', 'just now')
  const mins = Math.round(diff / 60_000)
  if (mins < 60) return t(`${mins} 分钟前`, `${mins}m ago`)
  const h = Math.floor(mins / 60)
  if (h < 24) return t(`${h} 小时前`, `${h}h ago`)
  const d = Math.floor(h / 24)
  return t(`${d} 天前`, `${d}d ago`)
}

/** Compact duration for elapsed time ("18m", "2h 5m"). @param {number} ms */
export function formatSpan(ms) {
  if (!Number.isFinite(ms) || ms < 60_000) return '<1m'
  const mins = Math.floor(ms / 60_000)
  if (mins < 60) return `${mins}m`
  const h = Math.floor(mins / 60)
  if (h < 24) return mins % 60 ? `${h}h ${mins % 60}m` : `${h}h`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}

/** @param {number | null | undefined} ms */
export function formatClock(ms) {
  if (!ms) return '—'
  const d = new Date(ms)
  const p = (/** @type {number} */ n) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}

/** "11-30 14:02", or "今天 14:02" / "昨天 14:02" when close. @param {number | null | undefined} ms @param {number} now */
export function formatDayTime(ms, now) {
  if (!ms) return '—'
  const d = new Date(ms)
  const today = new Date(now)
  const p = (/** @type {number} */ n) => String(n).padStart(2, '0')
  const sameDay = (/** @type {Date} */ a, /** @type {Date} */ b) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  const clock = `${p(d.getHours())}:${p(d.getMinutes())}`
  if (sameDay(d, today)) return t(`今天 ${clock}`, `Today ${clock}`)
  const y = new Date(now - 86_400_000)
  if (sameDay(d, y)) return t(`昨天 ${clock}`, `Yesterday ${clock}`)
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${clock}`
}

/** @param {string | null | undefined} p */
export function shortPath(p) {
  return p ? p.replace(/^\/Users\/[^/]+/, '~') : ''
}

/** @param {string | null | undefined} p */
export function baseName(p) {
  if (!p) return ''
  const parts = p.replace(/\/+$/, '').split('/')
  return parts[parts.length - 1] || p
}

/** @param {number} n */
export function formatTokens(n) {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n < 1000) return String(Math.round(n))
  return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
}

/** @param {number} minutes */
export function minutesToClock(minutes) {
  const m = Math.max(0, Math.min(1439, Math.round(minutes)))
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/** @param {string} value */
export function clockToMinutes(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return null
  return h * 60 + min
}

const CATEGORY_ZH = {
  legacy_work: '历史 work',
  stranded_worktree: '滞留 work',
  worktree: '工作树',
  shared_data: 'AI/Data',
  derived_data: 'DerivedData',
  gc_candidate: '可回收',
  work_scratch: '_scratch',
  work_tests: '_tests',
  xcode_test_runner: 'XCTest',
  xcode_derived_data: 'DerivedData',
  claude_session_env: 'Claude 会话',
  codex_tmp: 'Codex 临时',
  codex_log: 'Codex 日志',
  orca_chat_scratch: 'Orca 缓存',
  antigravity_scratch: 'AGY 缓存',
  antigravity_log: 'AGY 日志',
  core_simulator_tmp: '模拟器 /var/tmp',
  agent_updater_backup: 'CLI 更新残留',
  other: '其他'
}

const CATEGORY_EN = {
  legacy_work: 'Legacy work',
  stranded_worktree: 'Stranded work',
  worktree: 'Worktree',
  shared_data: 'AI/Data',
  derived_data: 'DerivedData',
  gc_candidate: 'Reclaimable',
  work_scratch: '_scratch',
  work_tests: '_tests',
  xcode_test_runner: 'XCTest',
  xcode_derived_data: 'DerivedData',
  claude_session_env: 'Claude session',
  codex_tmp: 'Codex tmp',
  codex_log: 'Codex logs',
  orca_chat_scratch: 'Orca cache',
  antigravity_scratch: 'AGY cache',
  antigravity_log: 'AGY logs',
  core_simulator_tmp: 'Simulator /var/tmp',
  agent_updater_backup: 'CLI updater backup',
  other: 'Other'
}

/** @param {string} cat */
export function categoryLabel(cat) {
  const table = /** @type {Record<string, string>} */ (isZh() ? CATEGORY_ZH : CATEGORY_EN)
  return table[cat] || cat
}

/** @param {string} mode */
export function gcModeLabel(mode) {
  if (mode === 'session-end') return t('收尾', 'Session end')
  if (mode === 'deep') return t('深度', 'Deep')
  if (mode === 'daily') return t('日常', 'Daily')
  return mode
}
