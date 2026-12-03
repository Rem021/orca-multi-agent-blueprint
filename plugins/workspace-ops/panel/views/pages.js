// @ts-check
// Detail pages pushed from Home: cleanup history & undo, space, agents, the Bot, and system.

import { icon } from '../lib/icons.js'
import { markdown } from '../lib/markdown.js'
import { busyWorkspaces, chatLabel, cleanChatTitle, isBusy, jobStateLabel, offenderMeta, routePreview } from '../lib/model.js'
import {
  baseName,
  categoryLabel,
  formatAgo,
  formatBytes,
  formatDayTime,
  formatIn,
  formatTokens,
  gcModeLabel,
  shortPath,
  t
} from '../lib/format.js'
import { cx, h } from '../lib/vdom.js'
import { cleanSubject, Composer, jobTone, WorkspaceRow } from './home.js'
import { Badge, Button, Collapse, ConfirmButton, Dot, Empty, Group, Meter, PageHeader, Row, Section, Segmented, Spinner } from './ui.js'

/** @typedef {import('../app.js').Ctx} Ctx */
/** @typedef {import('../../src/protocol.ts').OpsSnapshot} OpsSnapshot */

/** @param {Ctx} ctx */
function snapOf(ctx) {
  return /** @type {OpsSnapshot} */ (ctx.snap)
}

function back() {
  return t('总览', 'Overview')
}

/* ───────────────────────── Cleanup ───────────────────────── */

/** @param {Ctx} ctx */
export function CleanupPage(ctx) {
  const tab = ctx.ui.cleanupTab
  return h(
    'div',
    { class: 'page-body' },
    PageHeader({ title: t('清理', 'Cleanup'), onBack: ctx.a.pop, backLabel: back() }),
    h(
      'div',
      { class: 'page-tabs' },
      Segmented({
        options: [
          { value: 'trash', label: t('废纸篓', 'Trash') },
          { value: 'runs', label: t('定时记录', 'Runs') },
          { value: 'worktrees', label: t('工作树', 'Worktrees') }
        ],
        value: tab,
        onChange: (v) => ctx.a.setUi({ cleanupTab: v })
      })
    ),
    tab === 'runs' ? RunsTab(ctx) : tab === 'worktrees' ? WorktreesTab(ctx) : TrashTab(ctx)
  )
}

/** @param {Ctx} ctx */
function TrashTab(ctx) {
  const snap = snapOf(ctx)
  const batches = snap.cleanup.governor.recentBatches
  if (batches.length === 0) {
    return Empty({ key: 'empty', icon: 'trash', title: t('还没有清理批次', 'No cleanup batches yet'), hint: t('每次清理都会把文件移入废纸篓并留下收据，可以在这里撤销。', 'Each cleanup moves files to the Trash with a receipt you can undo here.') })
  }
  const undoable = batches.filter((b) => b.inTrash && !b.restoredAt && (b.restorableItems ?? b.totalItems) > 0)
  const undoBytes = undoable.reduce((s, b) => s + b.totalBytes, 0)
  return [
    Section({
      key: 'batches',
      title: undoable.length
        ? t(`${undoable.length} 批可撤销 · ${formatBytes(undoBytes)}`, `${undoable.length} undoable · ${formatBytes(undoBytes)}`)
        : t('最近的清理', 'Recent cleanups'),
      children: Group({ children: batches.map((b) => BatchRow(ctx, b)) })
    }),
    h('p', { key: 'hint', class: 'page-hint' }, t('文件都在废纸篓里，撤销会放回原处；清空废纸篓后只保留记录。', 'Files sit in the Trash; undo puts them back. After the Trash is emptied only the record remains.'))
  ]
}

/** @param {Ctx} ctx @param {import('../../src/protocol.ts').TrashBatch} b */
function BatchRow(ctx, b) {
  const snap = snapOf(ctx)
  const id = `b:${b.id}`
  const open = Boolean(ctx.ui.expanded[id])
  const loaded = ctx.ui.batchItems[b.id]
  const items = loaded && loaded.length ? loaded : b.items
  const largest = b.largestItem
  const status = b.restoredAt
    ? Badge({ tone: 'info', text: t('已还原', 'Restored') })
    : b.inTrash && (b.restorableItems ?? b.totalItems) === 0
      ? Badge({ text: t('仅记录', 'Receipt only') })
    : b.inTrash
      ? Badge({ tone: 'ok', text: t('可撤销', 'Undoable') })
      : Badge({ text: t('已清空', 'Emptied') })
  return Row({
    key: id,
    title: `${formatDayTime(b.createdAt, ctx.now)} · ${gcModeLabel(b.mode)}`,
    subtitle: largest
      ? t(`${b.totalItems} 项 · 最大 ${baseName(largest.originalPath)}`, `${b.totalItems} items · largest ${baseName(largest.originalPath)}`)
      : t(`${b.totalItems} 项`, `${b.totalItems} items`),
    trailing: [h('span', { key: 's', class: 'size num' }, formatBytes(b.totalBytes)), h('span', { key: 'b' }, status)],
    onClick: () => {
      ctx.a.toggle(id)
      if (!open && b.itemsTruncated && !loaded) ctx.a.loadBatchItems(b.id)
    },
    children: Collapse({
      open,
      children: h(
        'div',
        { class: 'row-detail' },
        b.categories.length
          ? h(
              'div',
              { class: 'chips' },
              b.categories.slice(0, 5).map((c) => h('span', { key: c.category, class: 'chip static' }, categoryLabel(c.category), h('span', { class: 'chip-n num' }, formatBytes(c.bytes))))
            )
          : null,
        h(
          'div',
          { class: 'sublist' },
          items.map((it) =>
            h(
              'div',
              { key: `${it.index}:${it.originalPath}`, class: 'subrow' },
              h('span', { class: 'subrow-title', title: it.originalPath }, baseName(it.originalPath)),
              it.project ? h('span', { class: 'subrow-meta' }, it.project) : null,
              h('span', { class: 'num subrow-size' }, formatBytes(it.sizeBytes))
            )
          ),
          b.itemsTruncated && !loaded && open ? h('div', { class: 'subrow muted' }, Spinner(), t(`正在读取清理明细…`, `Loading batch details…`)) : null,
          ctx.ui.batchNextOffset[b.id] != null
            ? Button({ kind: 'ghost', size: 'sm', label: t(`继续加载（${items.length}/${b.totalItems}）`, `Load more (${items.length}/${b.totalItems})`), onClick: () => ctx.a.loadBatchItems(b.id) })
            : loaded && loaded.length > 0 && b.totalItems > loaded.length ? h('div', { class: 'subrow muted' }, t(`仅显示最大的 ${loaded.length} 项`, `Largest ${loaded.length} shown`)) : null
        ),
        b.inTrash && !b.restoredAt && (b.restorableItems ?? b.totalItems) > 0
          ? h(
              'div',
              { class: 'inline-actions' },
              ConfirmButton({
                id: `restore:${b.id}`,
                armedId: ctx.ui.armed,
                label: t('撤销这批', 'Undo this batch'),
                confirmLabel: t(`确认放回 ${b.restorableItems ?? b.totalItems} 项`, `Restore ${b.restorableItems ?? b.totalItems} items`),
                icon: 'undo',
                size: 'sm',
                busy: isBusy(snap, 'restore'),
                onArm: ctx.a.arm,
                onConfirm: () => ctx.a.restore(b.manifestPath)
              }),
              Button({ kind: 'ghost', size: 'sm', icon: 'copy', label: t('复制收据路径', 'Copy receipt path'), onClick: () => ctx.a.copy(b.manifestPath) })
            )
          : null
      )
    })
  })
}

/** @param {Ctx} ctx */
function RunsTab(ctx) {
  const snap = snapOf(ctx)
  const gov = snap.cleanup.governor
  const days = gov.trendDays
  const runs = gov.historyRuns
  const max = Math.max(1, ...days.map((d) => d.reclaimedBytes))
  return [
    Section({
      key: 'week',
      title: t('最近 7 天', 'Last 7 days'),
      aside: h('span', { class: 'section-meta num' }, formatBytes(gov.totalReclaimed7dBytes)),
      children: Group({
        children: h(
          'div',
          { class: 'bars' },
          days.map((d) =>
            h(
              'div',
              { key: d.date, class: 'bar-col', title: `${d.date} · ${formatBytes(d.reclaimedBytes)} · ${d.reclaimedItems}` },
              h('div', { class: 'bar-val num' }, d.reclaimedBytes > 0 ? formatBytes(d.reclaimedBytes).replace(' ', '') : ''),
              h('div', { class: 'bar-track' }, h('div', { class: cx(['bar-fill', { peak: d.reclaimedBytes === max && max > 1 }]), style: { height: `${Math.max(d.reclaimedBytes > 0 ? 6 : 2, (d.reclaimedBytes / max) * 100)}%` } })),
              h('div', { class: 'bar-label num' }, d.date.slice(5))
            )
          )
        )
      })
    }),
    Section({
      key: 'runs',
      title: t('每一次定时清理', 'Scheduled runs'),
      children: runs.length
        ? Group({
            children: runs.slice(0, 30).map((r) =>
              Row({
                key: `r:${r.at}`,
                dense: true,
                leading: Dot({ tone: r.state === 'fail' ? 'danger' : r.state === 'warn' ? 'warn' : 'ok' }),
                title: formatDayTime(r.at, ctx.now),
                subtitle:
                  r.state === 'fail' && r.reclaimedItems === 0
                    ? r.raw
                    : t(`${r.reclaimedItems} 项 · 跳过 ${r.protectedSkips} 项受保护${r.ghostApps ? ` · ${r.ghostApps} 个幽灵图标` : ''}`, `${r.reclaimedItems} items · ${r.protectedSkips} protected${r.ghostApps ? ` · ${r.ghostApps} ghosts` : ''}`),
                trailing: h('span', { class: 'size num' }, formatBytes(r.reclaimedBytes))
              })
            )
          })
        : Empty({ title: t('日志里还没有记录', 'No runs logged yet') })
    })
  ]
}

/** @param {Ctx} ctx */
function WorktreesTab(ctx) {
  const snap = snapOf(ctx)
  const orcaC = snap.cleanup.orca
  const seen = new Set()
  const rows = [...(orcaC.preview?.rows ?? []), ...(orcaC.lastRun?.rows ?? [])].filter((r) => {
    if (!r.path || seen.has(r.path)) return false
    seen.add(r.path)
    return r.outcome !== 'kept' || r.reason === 'merged'
  })
  const archives = snap.archiveHistory
  const busyArchive = isBusy(snap, 'archive')
  const last = orcaC.lastRun
  return [
    Section({
      key: 'retire',
      title: t('可以退役的工作树', 'Ready to retire'),
      aside: orcaC.nextRunAt ? h('span', { class: 'section-meta num' }, t(`下次检查：${formatIn(orcaC.nextRunAt, ctx.now)}`, `Next check ${formatIn(orcaC.nextRunAt, ctx.now)}`)) : null,
      children: Group({
        children: [
          rows.length === 0
            ? Empty({ key: 'none', icon: 'checkCircle', title: t('没有待退役的工作树', 'Nothing to retire'), hint: t('已合并或符合 Orca 清理规则的工作树会出现在这里。', 'Merged worktrees and ones matching your Orca rules show up here.') })
            : rows.slice(0, 15).map((r) =>
                Row({
                  key: `wt:${r.path}`,
                  title: r.displayName || r.branch,
                  titleAttr: r.path,
                  subtitle: [r.reason === 'merged' ? t('已合并', 'merged') : r.outcome, r.repoName, r.sizeBytes ? formatBytes(r.sizeBytes) : null].filter(Boolean).join(' · '),
                  trailing: Button({
                    kind: 'secondary',
                    size: 'sm',
                    icon: 'archive',
                    label: t('归档', 'Archive'),
                    title: t('在 AI/Archive 生成 bundle 与快照，不删除原工作树', 'Bundle + snapshot into AI/Archive; keeps the worktree'),
                    busy: busyArchive,
                    onClick: () => ctx.a.archive(r.path, r.branch || r.displayName)
                  })
                })
              ),
          h(
            'div',
            { key: 'actions', class: 'group-actions' },
            Button({ kind: 'ghost', size: 'sm', icon: 'eye', label: t('按规则预览', 'Preview rules'), busy: isBusy(snap, 'orca-cleanup'), onClick: () => ctx.a.orcaCleanup(false) }),
            ConfirmButton({
              id: 'orca-cleanup',
              armedId: ctx.ui.armed,
              label: t('按 Orca 规则清理', 'Run Orca cleanup'),
              confirmLabel: t('确认清理', 'Confirm cleanup'),
              icon: 'trash',
              size: 'sm',
              busy: isBusy(snap, 'orca-cleanup'),
              onArm: ctx.a.arm,
              onConfirm: () => ctx.a.orcaCleanup(true)
            })
          )
        ]
      })
    }),
    last
      ? h(
          'p',
          { key: 'last', class: 'page-hint num' },
          t(
            `上次 ${formatDayTime(last.startedAt, ctx.now)}：移除 ${last.removed} · 归档 ${last.archived} · 保留 ${last.kept}${last.failed ? ` · 失败 ${last.failed}` : ''}${last.freedBytes ? ` · 释放 ${formatBytes(last.freedBytes)}` : ''}`,
            `Last ${formatDayTime(last.startedAt, ctx.now)}: removed ${last.removed} · archived ${last.archived} · kept ${last.kept}${last.failed ? ` · failed ${last.failed}` : ''}`
          )
        )
      : null,
    archives.length
      ? Section({
          key: 'archives',
          title: t('归档记录', 'Archives'),
          children: Group({
            children: archives.slice(0, 8).map((a) =>
              Row({
                key: `ar:${a.id}`,
                dense: true,
                leading: h('span', { class: cx(['glyph', a.ok ? 'tone-ok' : 'tone-danger']) }, icon(a.ok ? 'checkCircle' : 'alertCircle', { size: 14 })),
                title: a.topic,
                subtitle: a.ok ? shortPath(a.archiveDir) : a.error || '',
                trailing: [h('span', { key: 's', class: 'size num' }, formatBytes(a.totalBytes)), Button({ key: 'c', kind: 'quiet', size: 'sm', icon: 'copy', title: t('复制路径', 'Copy path'), onClick: () => ctx.a.copy(a.archiveDir) })]
              })
            )
          })
        })
      : null
  ]
}

/* ───────────────────────── Space ───────────────────────── */

const FILTERS = ['all', 'legacy_work', 'stranded_worktree', 'worktree', 'shared_data', 'derived_data', 'gc_candidate']

/** @param {Ctx} ctx */
export function StoragePage(ctx) {
  const snap = snapOf(ctx)
  const st = snap.storage
  const busy = isBusy(snap, 'refresh:storage')
  const q = ctx.ui.storageQuery.trim().toLowerCase()
  const filter = ctx.ui.storageFilter
  const all = st.topOffenders
  const counts = new Map()
  for (const o of all) counts.set(o.kind, (counts.get(o.kind) ?? 0) + 1)
  const list = all.filter((o) => (filter === 'all' || o.kind === filter) && (!q || `${o.name} ${o.project} ${o.path}`.toLowerCase().includes(q)))
  const max = Math.max(1, list[0]?.sizeBytes ?? 1)
  const breakdown = st.categoryBreakdown.filter((c) => c.bytes > 0)
  const total = breakdown.reduce((s, c) => s + c.bytes, 0)
  return h(
    'div',
    { class: 'page-body' },
    PageHeader({
      title: t('空间', 'Space'),
      onBack: ctx.a.pop,
      backLabel: back(),
      actions: Button({ kind: 'quiet', icon: 'refresh', class: busy ? 'spinning' : '', disabled: busy, title: t('重新扫描（约 20 秒）', 'Rescan (~20s)'), onClick: () => ctx.a.refresh('storage') })
    }),
    total > 0
      ? h(
          'div',
          { class: 'page-pad' },
          h(
            'div',
            { class: 'spectrum' },
            breakdown.slice(0, 6).map((c, i) => h('div', { key: c.category, class: `spectrum-seg s${i}`, style: { flexGrow: String(Math.max(0.02, c.bytes / total)) }, title: `${categoryLabel(c.category)} ${formatBytes(c.bytes)}` }))
          ),
          h(
            'div',
            { class: 'legend' },
            breakdown.slice(0, 6).map((c, i) => h('span', { key: c.category, class: 'legend-item' }, h('i', { class: `sw s${i}` }), categoryLabel(c.category), h('b', { class: 'num' }, formatBytes(c.bytes))))
          )
        )
      : null,
    h(
      'div',
      { class: 'page-pad search-wrap' },
      h(
        'label',
        { class: 'search' },
        icon('search', { size: 14 }),
        h('input', {
          type: 'search',
          value: ctx.ui.storageQuery,
          placeholder: t('搜索项目、目录或路径', 'Search projects, folders or paths'),
          onInput: (/** @type {any} */ e) => ctx.a.setUi({ storageQuery: e.target.value })
        }),
        ctx.ui.storageQuery ? Button({ kind: 'quiet', size: 'sm', icon: 'x', title: t('清空', 'Clear'), onClick: () => ctx.a.setUi({ storageQuery: '' }) }) : null
      ),
      h(
        'div',
        { class: 'chips scroll' },
        FILTERS.filter((f) => f === 'all' || counts.get(f)).map((f) =>
          h(
            'button',
            { key: f, type: 'button', class: cx(['chip', { active: filter === f }]), onClick: () => ctx.a.setUi({ storageFilter: f }) },
            f === 'all' ? t('全部', 'All') : categoryLabel(f),
            h('span', { class: 'chip-n num' }, String(f === 'all' ? all.length : counts.get(f)))
          )
        )
      )
    ),
    list.length === 0
      ? Empty({ key: 'empty', icon: 'search', title: st.scannedAt ? t('没有匹配的目录', 'No matches') : t('正在扫描…', 'Scanning…') })
      : Section({ key: 'list', children: Group({ children: list.map((o, i) => StorageRow(ctx, o, i, max)) }) }),
    st.scannedAt ? h('p', { class: 'page-hint' }, t(`上次深度扫描 ${formatAgo(st.scannedAt, ctx.now)}，每 30 分钟自动更新`, `Deep scan ${formatAgo(st.scannedAt, ctx.now)}; refreshes every 30 min`)) : null
  )
}

/**
 * @param {Ctx} ctx @param {import('../../src/protocol.ts').StorageOffender} o @param {number} i @param {number} max
 */
function StorageRow(ctx, o, i, max) {
  const snap = snapOf(ctx)
  const id = `s:${o.id}`
  const open = Boolean(ctx.ui.expanded[id])
  return Row({
    key: id,
    class: 'offender-row',
    leading: h('span', { class: 'rank num' }, String(i + 1)),
    title: o.name,
    titleAttr: o.path,
    subtitle: [...offenderMeta(o), o.ttlRemainingHours != null ? t(`${Math.max(0, Math.round(o.ttlRemainingHours))} 小时后到期`, `expires in ${Math.max(0, Math.round(o.ttlRemainingHours))}h`) : null]
      .filter(Boolean)
      .join(' · '),
    trailing: [
      o.pinned ? h('span', { key: 'pin', class: 'pin-ico', title: '.keep' }, icon('lock', { size: 12 })) : null,
      h('span', { key: 'size', class: 'size num' }, formatBytes(o.sizeBytes))
    ],
    onClick: () => ctx.a.toggle(id),
    children: [
      Meter({ key: 'm', value: o.sizeBytes / max, class: 'row-meter', tone: o.kind === 'gc_candidate' ? 'warn' : 'fg' }),
      Collapse({
        key: 'c',
        open,
        children: h(
          'div',
          { class: 'row-detail' },
          h('p', { class: 'path num' }, shortPath(o.path)),
          o.reason ? h('p', { class: 'hint' }, o.reason) : null,
          h(
            'div',
            { class: 'inline-actions' },
            Button({ kind: 'ghost', size: 'sm', icon: 'copy', label: t('复制路径', 'Copy path'), onClick: () => ctx.a.copy(o.path) }),
            o.workspaceId ? Button({ kind: 'ghost', size: 'sm', icon: 'external', label: t('打开工作区', 'Open'), onClick: () => ctx.a.focus(/** @type {string} */ (o.workspaceId), null) }) : null,
            o.canToggleKeep
              ? Button({
                  kind: 'ghost',
                  size: 'sm',
                  icon: o.pinned ? 'unlock' : 'lock',
                  label: o.pinned ? t('取消保护', 'Unprotect') : t('保护（.keep）', 'Protect (.keep)'),
                  busy: isBusy(snap, 'keep'),
                  onClick: () => ctx.a.toggleKeep(o.path, !o.pinned)
                })
              : null,
            o.canArchive ? Button({ kind: 'ghost', size: 'sm', icon: 'archive', label: t('归档', 'Archive'), busy: isBusy(snap, 'archive'), onClick: () => ctx.a.archive(o.path, o.name) }) : null
          )
        )
      })
    ]
  })
}

/* ───────────────────────── Agents ───────────────────────── */

/** @param {Ctx} ctx */
export function AgentsPage(ctx) {
  const snap = snapOf(ctx)
  const filter = ctx.ui.wsFilter
  const list = filter === 'busy' ? busyWorkspaces(snap) : snap.live.workspaces
  const mem = snap.live.memory
  const busyMem = isBusy(snap, 'refresh:memory')
  const orch = snap.live.orchestration
  const memMax = Math.max(1, mem?.worktrees[0]?.memoryBytes ?? 1)
  return h(
    'div',
    { class: 'page-body' },
    PageHeader({ title: t('Agent', 'Agents'), onBack: ctx.a.pop, backLabel: back() }),
    h(
      'div',
      { class: 'page-tabs' },
      Segmented({
        options: [
          { value: 'busy', label: t('进行中', 'Busy') },
          { value: 'all', label: t(`全部 ${snap.live.totalWorkspaceCount}`, `All ${snap.live.totalWorkspaceCount}`) }
        ],
        value: filter,
        onChange: (v) => ctx.a.setUi({ wsFilter: v })
      })
    ),
    Section({
      key: 'list',
      children: list.length
        ? Group({ flip: true, children: list.slice(0, 40).map((w) => WorkspaceRow(ctx, w)) })
        : Empty({ icon: 'checkCircle', title: t('现在没有进行中的 Agent', 'No agents busy right now') })
    }),
    Section({
      key: 'mem',
      title: t('资源占用', 'Resources'),
      aside: Button({ kind: 'quiet', size: 'sm', icon: 'cpu', label: mem ? t('重新采样', 'Resample') : t('采样', 'Sample'), busy: busyMem, onClick: () => ctx.a.refresh('memory') }),
      children: mem
        ? Group({
            children: [
              h('div', { key: 'sum', class: 'mem-sum num' }, t(`合计 ${formatBytes(mem.totalMemoryBytes)} · CPU ${mem.totalCpuPct.toFixed(0)}% · Orca ${formatBytes(mem.appMemoryBytes)}`, `Total ${formatBytes(mem.totalMemoryBytes)} · CPU ${mem.totalCpuPct.toFixed(0)}% · Orca ${formatBytes(mem.appMemoryBytes)}`)),
              mem.worktrees.slice(0, 8).map((w) =>
                Row({
                  key: `m:${w.worktreeId}`,
                  dense: true,
                  title: w.worktreeName || w.repoName,
                  subtitle: w.agents.map((a) => a.agent).filter(Boolean).join(' · ') || w.repoName,
                  trailing: h('span', { class: 'size num' }, `${formatBytes(w.memoryBytes)} · ${w.cpuPct.toFixed(0)}%`),
                  onClick: w.workspaceId ? () => ctx.a.focus(/** @type {string} */ (w.workspaceId), null) : undefined,
                  children: Meter({ value: w.memoryBytes / memMax, class: 'row-meter', tone: 'info' })
                })
              )
            ]
          })
        : h('p', { class: 'page-hint' }, t('按需采样每个工作区的内存与 CPU（与 Orca 资源面板同源）。', 'Sample memory and CPU per workspace on demand.'))
    }),
    Section({
      key: 'orch',
      title: t('编排 Worker', 'Orchestration workers'),
      aside: orch?.checkedAt ? h('span', { class: 'section-meta num' }, formatAgo(orch.checkedAt, ctx.now)) : null,
      children: Group({
        children: [
          h(
            'div',
            { key: 'stats', class: 'stats' },
            h('div', { class: 'stat tone-ok' }, h('span', { class: 'stat-n num' }, String(orch?.active ?? 0)), h('span', { class: 'stat-l' }, t('占用终端', 'active'))),
            h('div', { class: 'stat tone-muted' }, h('span', { class: 'stat-n num' }, String(orch?.reclaimable ?? 0)), h('span', { class: 'stat-l' }, t('待自动回收', 'reclaimable'))),
            h('div', { class: cx(['stat', 'tone-warn', { zero: !(orch?.stalled.length) }]) }, h('span', { class: 'stat-n num' }, String(orch?.stalled.length ?? 0)), h('span', { class: 'stat-l' }, t('退出未汇报', 'stalled')))
          ),
          (orch?.stalled ?? []).map((s) =>
            Row({
              key: `st:${s.dispatchId}`,
              leading: h('span', { class: 'glyph tone-warn' }, icon('flow', { size: 14 })),
              title: s.workspaceName || s.taskId,
              subtitle: `${s.taskId} · ${s.state}`,
              trailing: s.workspaceId ? Button({ kind: 'secondary', size: 'sm', label: t('前往', 'Go'), onClick: () => ctx.a.focus(/** @type {string} */ (s.workspaceId), null) }) : null
            })
          )
        ]
      })
    }),
    orch?.stalled.length
      ? h('p', { class: 'page-hint' }, t('这些 worker 的进程已经结束，但任务还没收到 worker_done。可以让协调者用 worker-start --retry-of 重派。', 'These workers exited without worker_done; ask the coordinator to retry them.'))
      : null
  )
}

/* ───────────────────────── Bot ───────────────────────── */

/** @param {Ctx} ctx */
export function BotPage(ctx) {
  const snap = snapOf(ctx)
  const route = routePreview(snap)
  const bots = snap.live.bots
  const pref = snap.settings.botChatId || 'auto'
  const mode = snap.settings.botAlertMode
  const replies = snap.replies
  const unread = replies.filter((r) => r.status === 'ready' && !r.seen)
  const history = snap.botDispatchHistory
  /** @param {string} value @param {any} label @param {boolean} active @param {boolean} [failed] @param {string} [title] */
  const chip = (value, label, active, failed = false, title = '') =>
    h('button', { key: value, type: 'button', class: cx(['chip', { active }]), title, onClick: () => ctx.a.setSetting('botChatId', value) }, failed ? Dot({ tone: 'danger' }) : null, label)
  return h(
    'div',
    { class: 'page-body bot-page' },
    PageHeader({ title: route.botName, onBack: ctx.a.pop, backLabel: back() }),
    bots.length > 1
      ? h(
          'div',
          { class: 'page-pad' },
          h(
            'div',
            { class: 'chips' },
            bots.map((b) => h('button', { key: b.name, type: 'button', class: cx(['chip', { active: b.name === route.botName }]), onClick: () => ctx.a.saveSettings({ botName: b.name, botChatId: 'auto' }) }, b.name))
          )
        )
      : null,
    Section({
      key: 'route',
      title: t('消息发到哪个聊天', 'Deliver to'),
      children: Group({
        children: [
          h(
            'div',
            { key: 'chips', class: 'chips pad' },
            chip('auto', t('自动', 'Auto'), pref === 'auto'),
            route.chats.map((c) => chip(c.id, chatLabel(c), pref === c.id || (pref === 'home' && c.home), c.failed, `${cleanChatTitle(c.displayTitle || c.title, c.home, c.agent)}${c.agent ? ` · ${c.agent}` : ''}${c.failed ? t(' · 额度用完或出错', ' · failed') : ''}`)),
            chip('new', t('+ 新聊天', '+ New chat'), pref === 'new')
          ),
          h(
            'p',
            { key: 'cap', class: cx(['group-caption', { 'tone-warn': route.fellBack }]) },
            route.fellBack
              ? t(`主聊天额度用完或出错，现在会发到「${route.target}」`, `Home chat failed; now delivering to "${route.target}"`)
              : t('选「自动」时，主聊天额度用完或出错会自动改发其它聊天，优先换一个模型。', 'Auto falls back to another chat (preferring another model) when Home fails.')
          )
        ]
      })
    }),
    Section({
      key: 'mode',
      title: t('自动交给它', 'Automatic handoff'),
      children: Group({
        children: [
          h(
            'div',
            { key: 'seg', class: 'pad' },
            Segmented({
              options: [
                { value: 'critical', label: t('仅紧急', 'Critical') },
                { value: 'all', label: t('紧急+提醒', 'All alerts') },
                { value: 'manual', label: t('仅手动', 'Manual') }
              ],
              value: mode,
              onChange: (v) => ctx.a.setSetting('botAlertMode', v)
            })
          ),
          h(
            'p',
            { key: 'cap', class: 'group-caption' },
            t('同一问题 6 小时内只发一次；它的分析会自动显示在面板里。', 'Each issue is sent at most once per 6 hours; replies show up in the panel.'),
            snap.settings.quietHours?.enabled ? t(` 免打扰时段内不自动发送。`, ' Paused during quiet hours.') : ''
          )
        ]
      })
    }),
    Section({
      key: 'replies',
      title: t('它的分析', 'Replies'),
      aside: unread.length
        ? h('button', { type: 'button', class: 'link', onClick: () => ctx.a.markSeen(unread.map((r) => r.id)) }, t('全部已读', 'Mark all read'))
        : null,
      children: replies.length
        ? Group({ flip: true, children: replies.map((r) => ReplyItem(ctx, r)) })
        : Empty({ icon: 'bot', title: t('还没有分析回复', 'No replies yet'), hint: t('把告警交给它，或在下面直接提问。', 'Hand it an alert or ask below.') })
    }),
    history.length
      ? Section({
          key: 'history',
          title: t('发送记录', 'Sent'),
          children: Group({
            children: [
              ...history.slice(0, ctx.ui.expanded['history-all'] ? 20 : 6).map((d) =>
              Row({
                key: `d:${d.id}`,
                dense: true,
                leading: h('span', { class: cx(['glyph', d.ok ? 'tone-ok' : 'tone-danger']) }, icon(d.ok ? 'check' : 'alertCircle', { size: 13 })),
                title: cleanSubject(d.subject),
                subtitle: [d.chatTitle ? cleanChatTitle(d.chatTitle, false) : null, d.fallbackFromHome ? t('自动改发', 'fallback') : null, d.auto ? t('自动', 'auto') : t('手动', 'manual'), formatAgo(d.at, ctx.now), d.ok ? null : d.error].filter(Boolean).join(' · ')
              })
              ),
              history.length > 6 && !ctx.ui.expanded['history-all']
                ? Row({ key: 'more', class: 'more-row', dense: true, title: t(`显示全部 ${history.length} 条`, `Show all ${history.length}`), onClick: () => ctx.a.toggle('history-all') })
                : null
            ]
          })
        })
      : null,
    h('div', { class: 'composer-dock' }, Composer(ctx, route.botName, route.target))
  )
}

/** @param {Ctx} ctx @param {import('../../src/protocol.ts').BotReply} r */
function ReplyItem(ctx, r) {
  const id = `rp:${r.id}`
  const open = Boolean(ctx.ui.expanded[id])
  const status =
    r.status === 'pending'
      ? h('span', { class: 'meta' }, Spinner())
      : r.status === 'expired'
        ? Badge({ text: t('未回复', 'No reply') })
        : !r.seen
          ? Badge({ tone: 'info', text: t('新', 'New') })
          : h('span', { class: 'meta num' }, formatAgo(r.repliedAt, ctx.now))
  return Row({
    key: id,
    title: cleanSubject(r.subject),
    subtitle: [r.chatTitle ? cleanChatTitle(r.chatTitle, false) : null, r.auto ? t('自动派单', 'auto') : t('手动', 'manual'), formatDayTime(r.sentAt, ctx.now)].filter(Boolean).join(' · '),
    trailing: status,
    onClick: r.status === 'ready'
      ? () => {
          ctx.a.toggle(id)
          if (!r.seen) ctx.a.markSeen([r.id])
        }
      : undefined,
    children:
      r.status === 'ready'
        ? Collapse({ open, children: h('div', { class: 'row-detail reply-body' }, r.text ? markdown(r.text, { onLink: ctx.a.openUrl }) : h('p', { class: 'hint' }, NO_TEXT_REPLY())) })
        : null
  })
}

export const NO_TEXT_REPLY = () =>
  t('它已经处理完这条，但没有在聊天里写文字结论（可能直接用工具处理了），打开聊天看看。', 'It finished but left no written answer (it may have acted through tools); open the chat to see.')

/* ───────────────────────── System ───────────────────────── */

/** @param {Ctx} ctx */
export function HealthPage(ctx) {
  const snap = snapOf(ctx)
  const { jobs, doctor, audit } = snap.health
  const busy = isBusy(snap, 'refresh:health')
  const devices = snap.live.testDevices
  const totalTok = (audit.globalTokens || 0) + (audit.skillsTokens || 0)
  return h(
    'div',
    { class: 'page-body' },
    PageHeader({
      title: t('系统', 'System'),
      onBack: ctx.a.pop,
      backLabel: back(),
      actions: Button({ kind: 'quiet', icon: 'refresh', class: busy ? 'spinning' : '', disabled: busy, title: t('重新体检', 'Re-run checks'), onClick: () => ctx.a.refresh('health') })
    }),
    Section({
      key: 'jobs',
      title: t('后台任务', 'Background jobs'),
      children: jobs.length
        ? Group({
            children: jobs.map((j) => {
              const id = `j:${j.name}`
              const tone = jobTone(j.state)
              return Row({
                key: id,
                leading: Dot({ tone }),
                title: j.name,
                subtitle: j.message || (j.lastOk ? t(`上次成功 ${j.lastOk}`, `Last ok ${j.lastOk}`) : ''),
                trailing: h('span', { class: cx(['meta', `tone-${tone}`]) }, jobStateLabel(j.state)),
                onClick: () => ctx.a.toggle(id),
                children: Collapse({
                  open: Boolean(ctx.ui.expanded[id]),
                  children: h('div', { class: 'row-detail' }, h('p', { class: 'num' }, t(`时间 ${j.time || '—'} · 上次成功 ${j.lastOk || '—'}${j.seconds != null ? ` · 耗时 ${j.seconds}s` : ''}`, `At ${j.time || '—'} · last ok ${j.lastOk || '—'}`)), j.message ? h('p', null, j.message) : null)
                })
              })
            })
          })
        : Empty({ title: t('没有找到蓝图后台任务状态', 'No job status files found') })
    }),
    Section({
      key: 'doctor',
      title: t('体检', 'Doctor'),
      aside: doctor.checkedAt ? h('span', { class: 'section-meta num' }, formatAgo(doctor.checkedAt, ctx.now)) : null,
      children: Group({
        children: [
          Row({
            key: 'state',
            leading: h('span', { class: cx(['glyph', doctor.ok === false ? 'tone-danger' : 'tone-ok']) }, icon(doctor.ok === false ? 'alertCircle' : 'checkCircle', { size: 15 })),
            title: doctor.ok === null ? t('体检中…', 'Checking…') : doctor.ok ? t('全部通过', 'All checks passed') : t(`${doctor.attention.length} 项需要处理`, `${doctor.attention.length} need attention`),
            subtitle: doctor.error || null
          }),
          doctor.attention.map((x, i) => Row({ key: `at${i}`, dense: true, tone: 'danger', title: x, trailing: Button({ kind: 'quiet', size: 'sm', icon: 'copy', title: t('复制', 'Copy'), onClick: () => ctx.a.copy(x) }) })),
          doctor.advice.slice(0, 6).map((x, i) => Row({ key: `ad${i}`, dense: true, class: 'muted-row', title: x }))
        ]
      })
    }),
    Section({
      key: 'tokens',
      title: t('启动上下文', 'Startup context'),
      aside: h('span', { class: 'section-meta num' }, `~${formatTokens(totalTok)} tokens`),
      children: Group({
        children: [
          h(
            'div',
            { key: 'bars', class: 'token-bars' },
            TokenBar(t('全局规则', 'Global rules'), audit.globalTokens, totalTok),
            TokenBar(`Skills · ${audit.skillsCount}`, audit.skillsTokens, totalTok),
            h('div', { class: 'token-meta num' }, `MCP · Claude ${audit.mcpClaude} · Codex ${audit.mcpCodex}${audit.globalRulesInSync === false ? t(' · 规则未同步', ' · rules out of sync') : ''}`)
          ),
          audit.oversizedSkills.length ? Row({ key: 'big', dense: true, tone: 'warn', title: t('偏大的 Skill', 'Oversized skills'), subtitle: audit.oversizedSkills.join('、') }) : null,
          audit.flaggedProjects.slice(0, 8).map((p) =>
            Row({ key: `p:${p.name}`, dense: true, title: p.name, subtitle: [...p.issues, ...p.smells].join(' · '), trailing: h('span', { class: 'meta num' }, t(`${p.agentsLines} 行`, `${p.agentsLines} lines`)) })
          ),
          audit.attention.map((x, i) => Row({ key: `aa${i}`, dense: true, tone: 'warn', title: x }))
        ]
      })
    }),
    Section({
      key: 'devices',
      title: t('临时设备', 'Test devices'),
      children: Group({
        children: [
          Row({ key: 'lease', dense: true, leading: icon('device', { size: 14 }), title: t('模拟器租约', 'Simulator leases'), trailing: h('span', { class: 'meta num' }, String(devices.activeLeases.length)) }),
          Row({ key: 'sims', dense: true, leading: icon('device', { size: 14 }), title: t('残留临时模拟器', 'Leftover simulators'), subtitle: devices.ephemeralSimulators.map((s) => s.name).join('、') || null, trailing: h('span', { class: cx(['meta num', { 'tone-warn': devices.ephemeralSimulators.length > 0 }]) }, String(devices.ephemeralSimulators.length)) }),
          Row({ key: 'qemu', dense: true, leading: icon('cpu', { size: 14 }), title: 'QEMU', subtitle: devices.runningQemu.map((q) => `PID ${q.pid}`).join('、') || null, trailing: h('span', { class: 'meta num' }, String(devices.runningQemu.length)) })
        ]
      })
    }),
    snap.mutedAlerts.length
      ? Section({
          key: 'muted',
          title: t('已静音的提醒', 'Muted alerts'),
          children: Group({
            children: snap.mutedAlerts.map((m) =>
              Row({
                key: `mu:${m.fingerprint}`,
                dense: true,
                leading: icon('mute', { size: 14 }),
                title: m.title,
                subtitle: formatAgo(m.at, ctx.now),
                trailing: Button({ kind: 'secondary', size: 'sm', label: t('恢复', 'Unmute'), onClick: () => ctx.a.mute(m.fingerprint, m.title, false) })
              })
            )
          })
        })
      : null
  )
}

/** @param {string} label @param {number} value @param {number} total */
function TokenBar(label, value, total) {
  return h(
    'div',
    { key: label, class: 'token-bar' },
    h('div', { class: 'token-bar-head' }, h('span', null, label), h('span', { class: 'num' }, formatTokens(value))),
    Meter({ value: total ? value / total : 0, tone: 'info' })
  )
}
