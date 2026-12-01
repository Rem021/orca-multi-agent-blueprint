// @ts-check
// Settings: changes apply as you make them (no Save buttons). The cleanup plan is written to
// ~/.orca/hygiene.env, which both the hourly hygiene job and manual cleanups read.

import { icon } from '../lib/icons.js'
import { routePreview } from '../lib/model.js'
import { clockToMinutes, minutesToClock, shortPath, t } from '../lib/format.js'
import { h } from '../lib/vdom.js'
import { Button, Group, PageHeader, Row, Section, Segmented, Spinner, Stepper, Toggle } from './ui.js'

/** @typedef {import('../app.js').Ctx} Ctx */
/** @typedef {import('../../src/protocol.ts').HygieneConfig} HygieneConfig */

const DAY_STEPS = [0.5, 1, 2, 3, 5, 7, 10, 14, 21, 30]
const LONG_DAY_STEPS = [1, 2, 3, 5, 7, 10, 14, 21, 30, 45, 60]
const HOUR_STEPS = [1, 2, 4, 6, 8, 12, 24, 36, 48, 72, 120, 168]
const IDLE_STEPS = [0.25, 0.5, 1, 2, 3, 4, 6, 8, 12, 24, 48]
const WAIT_STEPS = [1, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240]
const SPIKE_STEPS = [1, 2, 3, 5, 8, 10, 15, 20, 30, 50, 75, 100]

/** Mirrors `buildGovernorGcArgs` defaults so the preview line shows only what you changed. @param {HygieneConfig} d */
export function previewArgs(d) {
  const args = []
  if (Number(d.scratchTtlDays) !== 3) args.push(`--scratch-ttl-days ${d.scratchTtlDays}`)
  if (Number(d.testsTtlDays) !== 7) args.push(`--tests-ttl-days ${d.testsTtlDays}`)
  if (Number(d.derivedDataTtlHours) !== 12) args.push(`--derived-data-ttl-hours ${d.derivedDataTtlHours}`)
  if (Number(d.cacheTtlDays) !== 7) args.push(`--cache-ttl-days ${d.cacheTtlDays}`)
  if (Number(d.tmpTtlHours) !== 24) args.push(`--tmp-ttl-hours ${d.tmpTtlHours}`)
  if (Number(d.minIdleHours) !== 2) args.push(`--min-idle-hours ${d.minIdleHours}`)
  if (d.skipXcode) args.push('--skip-xcode')
  if (d.skipSimulators) args.push('--skip-simulators')
  return args.join(' ')
}

/** @param {Ctx} ctx */
export function SettingsPage(ctx) {
  const snap = /** @type {import('../../src/protocol.ts').OpsSnapshot} */ (ctx.snap)
  const hd = { ...snap.hygieneConfig, ...(ctx.ui.hygieneDraft || {}) }
  const rd = { ...snap.settings, ...(ctx.ui.radarDraft || {}) }
  const qh = rd.quietHours ?? { enabled: false, start: 23 * 60, end: 8 * 60 }
  const route = routePreview(snap)
  const args = previewArgs(hd)
  const editH = (/** @type {Partial<HygieneConfig>} */ patch) => ctx.a.editHygiene(patch)
  const editR = (/** @type {Partial<import('../../src/protocol.ts').OpsSettings>} */ patch) => ctx.a.editRadar(patch)
  const unitDay = t('天', 'd')
  const unitHour = t('小时', 'h')
  return h(
    'div',
    { class: 'page-body settings' },
    PageHeader({ title: t('设置', 'Settings'), onBack: ctx.a.pop, backLabel: t('总览', 'Overview'), actions: SaveState(ctx) }),
    Section({
      key: 'plan',
      title: t('清理计划', 'Cleanup plan'),
      children: Group({
        children: [
          Field({
            key: 'interval',
            label: t('自动清理间隔', 'Run every'),
            hint: t('后台每小时醒一次，到点才清理', 'Checked hourly; runs when due'),
            control: Segmented({
              size: 'sm',
              options: [1, 2, 4, 8, 12, 24].map((v) => ({ value: String(v), label: `${v}h` })),
              value: String(hd.gcIntervalHours),
              onChange: (v) => editH({ gcIntervalHours: Number(v) })
            }),
            stacked: true
          }),
          Field({ key: 'scratch', label: t('work/_scratch 临时目录', 'work/_scratch'), hint: t('多久没动就清理', 'Idle for'), control: Stepper({ value: hd.scratchTtlDays, values: DAY_STEPS, unit: unitDay, onChange: (v) => editH({ scratchTtlDays: v }) }) }),
          Field({ key: 'tests', label: t('work/_tests 测试目录', 'work/_tests'), control: Stepper({ value: hd.testsTtlDays, values: LONG_DAY_STEPS, unit: unitDay, onChange: (v) => editH({ testsTtlDays: v }) }) }),
          Field({ key: 'dd', label: 'Xcode DerivedData', control: Stepper({ value: hd.derivedDataTtlHours, values: HOUR_STEPS, unit: unitHour, onChange: (v) => editH({ derivedDataTtlHours: v }) }) }),
          Field({ key: 'cache', label: t('Agent 缓存与日志', 'Agent caches & logs'), control: Stepper({ value: hd.cacheTtlDays, values: LONG_DAY_STEPS, unit: unitDay, onChange: (v) => editH({ cacheTtlDays: v }) }) }),
          Field({ key: 'tmp', label: t('Codex 临时文件', 'Codex temp files'), control: Stepper({ value: hd.tmpTtlHours, values: HOUR_STEPS, unit: unitHour, onChange: (v) => editH({ tmpTtlHours: v }) }) }),
          Field({ key: 'idle', label: t('最短空闲保护', 'Minimum idle time'), hint: t('刚动过的目录一律不清', 'Recently touched folders are always kept'), control: Stepper({ value: hd.minIdleHours, values: IDLE_STEPS, unit: unitHour, onChange: (v) => editH({ minIdleHours: v }) }) }),
          Field({ key: 'xcode', label: t('清理过期的 DerivedData', 'Clean stale DerivedData'), control: Toggle({ on: !hd.skipXcode, label: 'DerivedData', onChange: (v) => editH({ skipXcode: !v }) }) }),
          Field({ key: 'sims', label: t('清理残留的临时模拟器', 'Clean leftover simulators'), hint: t('只动 agent-test-device 临时机', 'Only agent-test-device throwaways'), control: Toggle({ on: !hd.skipSimulators, label: 'Simulators', onChange: (v) => editH({ skipSimulators: !v }) }) }),
          h(
            'div',
            { key: 'cfg', class: 'config-line' },
            h('code', { class: 'mono' }, `${shortPath(hd.configPath)} · ${Math.round(Number(hd.gcIntervalHours) * 3600)}s${args ? ` · ${args}` : ''}`),
            Button({ kind: 'ghost', size: 'sm', icon: 'undo', label: t('恢复默认', 'Reset'), onClick: () => ctx.a.resetHygiene() })
          )
        ]
      })
    }),
    Section({
      key: 'alerts',
      title: t('提醒与通知', 'Alerts & notifications'),
      children: Group({
        children: [
          Field({ key: 'disk', label: t('磁盘预警线', 'Low disk warning'), hint: t('低于一半算紧急', 'Half of it is critical'), control: Stepper({ value: rd.diskWarnFreePercent, step: 1, min: 5, max: 50, unit: '%', onChange: (v) => editR({ diskWarnFreePercent: v }) }) }),
          Field({ key: 'wait', label: t('Agent 等你多久提醒', 'Remind when an agent waits'), control: Stepper({ value: rd.waitingAlertMinutes, values: WAIT_STEPS, unit: t('分钟', 'min'), onChange: (v) => editR({ waitingAlertMinutes: v }) }) }),
          Field({ key: 'spike', label: t('单次清理过大提醒', 'Large cleanup warning'), control: Stepper({ value: rd.gcSpikeGiB, values: SPIKE_STEPS, unit: 'GiB', onChange: (v) => editR({ gcSpikeGiB: v }) }) }),
          Field({ key: 'notify', label: t('桌面通知', 'Desktop notifications'), hint: t('新告警和 Bot 回复', 'New alerts and Bot replies'), control: Toggle({ on: rd.desktopNotifications, label: 'notifications', onChange: (v) => editR({ desktopNotifications: v }) }) }),
          Field({
            key: 'quiet',
            label: t('免打扰时段', 'Quiet hours'),
            hint: t('不弹通知、不自动派单，结束后补发', 'No notifications or auto-handoffs; sent afterwards'),
            control: Toggle({ on: qh.enabled, label: 'quiet hours', onChange: (v) => editR({ quietHours: { ...qh, enabled: v } }) })
          }),
          qh.enabled
            ? h(
                'div',
                { key: 'quiet-time', class: 'time-range', enter: true },
                icon('moon', { size: 14 }),
                h('input', {
                  type: 'time',
                  value: minutesToClock(qh.start),
                  'aria-label': t('开始', 'Start'),
                  onChange: (/** @type {any} */ e) => {
                    const m = clockToMinutes(e.target.value)
                    if (m !== null) editR({ quietHours: { ...qh, start: m } })
                  }
                }),
                h('span', { class: 'muted' }, t('到', 'to')),
                h('input', {
                  type: 'time',
                  value: minutesToClock(qh.end),
                  'aria-label': t('结束', 'End'),
                  onChange: (/** @type {any} */ e) => {
                    const m = clockToMinutes(e.target.value)
                    if (m !== null) editR({ quietHours: { ...qh, end: m } })
                  }
                })
              )
            : null
        ]
      })
    }),
    Section({
      key: 'refresh',
      title: t('刷新', 'Refresh'),
      children: Group({
        children: Field({
          key: 'poll',
          label: t('后台刷新频率', 'Background refresh'),
          hint: t('空间深度扫描固定 30 分钟一次', 'Deep space scan stays every 30 min'),
          stacked: true,
          control: Segmented({
            size: 'sm',
            options: [
              { value: '30', label: '30s' },
              { value: '60', label: '1m' },
              { value: '120', label: '2m' },
              { value: '300', label: '5m' }
            ],
            value: String(rd.autoRefreshSeconds),
            onChange: (v) => editR({ autoRefreshSeconds: Number(v) })
          })
        })
      })
    }),
    Section({
      key: 'more',
      title: t('其它', 'More'),
      children: Group({
        children: [
          Row({ key: 'bot', leading: icon('bot', { size: 15 }), title: t(`${route.botName} 的派单方式`, `${route.botName} delivery`), subtitle: t(`发到 ${route.target}`, `To ${route.target}`), chevron: true, onClick: () => ctx.a.push('bot') }),
          Row({ key: 'export', leading: icon('download', { size: 15 }), title: t('导出运维报告', 'Export report'), subtitle: t('Markdown：磁盘、清理、告警和 Bot 的分析', 'Markdown: disk, cleanup, alerts and Bot analysis'), onClick: () => ctx.a.exportReport() })
        ]
      })
    })
  )
}

/**
 * @param {{ key: string, label: any, hint?: any, control: any, stacked?: boolean }} p
 */
function Field(p) {
  return h(
    'div',
    { key: p.key, class: p.stacked ? 'field stacked' : 'field' },
    h('div', { class: 'field-text' }, h('div', { class: 'field-label' }, p.label), p.hint ? h('div', { class: 'field-hint' }, p.hint) : null),
    h('div', { class: 'field-control' }, p.control)
  )
}

/** @param {Ctx} ctx */
function SaveState(ctx) {
  const s = ctx.ui.saveState
  if (s === 'saving' || s === 'pending') return h('span', { class: 'save-state' }, Spinner(), t('保存中', 'Saving'))
  if (s === 'saved') return h('span', { class: 'save-state ok', enter: true }, icon('check', { size: 13 }), t('已保存', 'Saved'))
  if (s === 'error') return h('span', { class: 'save-state err' }, icon('alertCircle', { size: 13 }), t('保存失败', 'Failed'))
  return null
}
