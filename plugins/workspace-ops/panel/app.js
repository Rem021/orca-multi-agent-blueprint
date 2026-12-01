// @ts-check
// Workspace Ops Radar panel entry: state, navigation, actions and rendering.
//
// The worker pushes a full snapshot (`ops.changed`) whenever something changes; the panel keeps
// a little UI state of its own (open rows, drafts, the page stack) and re-renders through a keyed
// virtual DOM, so updates patch text in place instead of rebuilding the page.

import { t } from './lib/format.js'
import { icon } from './lib/icons.js'
import { buildReport } from './lib/model.js'
import { cx, h, render } from './lib/vdom.js'
import { HomePage } from './views/home.js'
import { AgentsPage, BotPage, CleanupPage, HealthPage, StoragePage } from './views/pages.js'
import { SettingsPage } from './views/settings.js'

/** @typedef {import('../src/protocol.ts').OpsSnapshot} OpsSnapshot */
/** @typedef {import('../src/protocol.ts').HygieneConfig} HygieneConfig */
/** @typedef {import('../src/protocol.ts').OpsSettings} OpsSettings */
/** @typedef {import('../src/protocol.ts').TrashItem} TrashItem */
/** @typedef {'cleanup' | 'storage' | 'agents' | 'bot' | 'health' | 'settings'} PageId */

/**
 * @typedef {{
 *   expanded: Record<string, boolean>, menu: string | null, armed: string | null, inboxAll: boolean,
 *   composer: string, composing: boolean, cleanupTab: string, storageFilter: string, storageQuery: string,
 *   wsFilter: string, batchItems: Record<string, TrashItem[]>, hygieneDraft: Partial<HygieneConfig> | null,
 *   radarDraft: Partial<OpsSettings> | null, saveState: 'idle' | 'pending' | 'saving' | 'saved' | 'error'
 * }} UiState
 */

/**
 * @typedef {{
 *   push: (id: PageId, params?: { tab?: string }) => void, pop: () => void, refresh: (scope: string) => void,
 *   runGc: (mode: 'daily' | 'session-end' | 'deep', apply: boolean) => void, restore: (manifestPath: string) => void,
 *   toggleKeep: (path: string, keep: boolean) => void, archive: (path: string, topic: string) => void,
 *   orcaCleanup: (apply: boolean) => void, focus: (workspaceId: string, terminalId: string | null) => void,
 *   escalate: (opts: { alertIds?: string[], customNote?: string }) => void, dismiss: (fingerprint: string) => void,
 *   mute: (fingerprint: string, title: string, muted: boolean) => void, markSeen: (ids: string[]) => void,
 *   setSetting: (key: string, value: string | number | boolean) => void, saveSettings: (patch: Partial<OpsSettings>) => void,
 *   editHygiene: (patch: Partial<HygieneConfig>) => void, editRadar: (patch: Partial<OpsSettings>) => void,
 *   resetHygiene: () => void, loadBatchItems: (id: string) => void, toggle: (key: string) => void,
 *   setUi: (patch: Partial<UiState>) => void, setComposing: (v: boolean) => void,
 *   arm: (id: string | null) => void, copy: (text: string) => void, openUrl: (url: string) => void,
 *   openBot: (botName: string) => void, exportReport: () => void
 * }} Actions
 */

/** @typedef {{ snap: OpsSnapshot | null, now: number, ui: UiState, a: Actions, error: string | null }} Ctx */

const root = /** @type {any} */ (document.getElementById('app'))
const orca = /** @type {any} */ (window).orca

/** @type {{ snap: OpsSnapshot | null, error: string | null, now: number, stack: { id: PageId, seq: number }[], ui: UiState,
 *   localBusy: Set<string>, hidden: Set<string>, seenReplies: Set<string>, toast: null | { id: number, tone: string, message: string, undo?: { kind: 'restore', manifestPath: string } | null },
 *   seenNoticeAt: number }} */
const state = {
  snap: null,
  error: null,
  now: Date.now(),
  stack: [],
  ui: {
    expanded: {},
    menu: null,
    armed: null,
    inboxAll: false,
    composer: '',
    composing: false,
    cleanupTab: 'trash',
    storageFilter: 'all',
    storageQuery: '',
    wsFilter: 'busy',
    batchItems: {},
    hygieneDraft: null,
    radarDraft: null,
    saveState: 'idle'
  },
  localBusy: new Set(),
  hidden: new Set(),
  seenReplies: new Set(),
  toast: null,
  seenNoticeAt: Date.now()
}

let seq = 0
let toastSeq = 0
let frame = 0
/** @type {ReturnType<typeof setTimeout> | undefined} */
let toastTimer
/** @type {ReturnType<typeof setTimeout> | undefined} */
let armTimer
/** @type {ReturnType<typeof setTimeout> | undefined} */
let hygieneTimer
/** @type {ReturnType<typeof setTimeout> | undefined} */
let radarTimer
/** @type {ReturnType<typeof setTimeout> | undefined} */
let savedTimer
let hygieneVer = 0
let radarVer = 0
/** @type {Partial<OpsSettings>} */
let radarPending = {}

function scheduleRender() {
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    state.now = Date.now()
    try {
      render(view(), root)
      renderFailures = 0
    } catch (err) {
      // Never leave a blank panel: show what broke and a way back, then retry on the next update.
      console.error(err)
      renderFailures += 1
      root.__vnode = null
      render(Crash(err), root)
    }
  })
}

let renderFailures = 0

/** @param {unknown} err */
function Crash(err) {
  const msg = err instanceof Error ? err.message : String(err)
  return h(
    'div',
    { class: 'app' },
    h(
      'div',
      { class: 'crash' },
      icon('alertCircle', { size: 20 }),
      h('div', { class: 'crash-title' }, t('这一页没能显示出来', 'This page failed to render')),
      h('div', { class: 'crash-msg num' }, msg),
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-secondary btn-md',
          onClick: () => {
            state.stack = []
            state.ui.menu = null
            root.__vnode = null
            scheduleRender()
          }
        },
        t('回到总览', 'Back to overview')
      )
    )
  )
}

/* ───────────────────────── Requests ───────────────────────── */

/**
 * @param {string} name
 * @param {any} [input]
 * @param {{ timeoutMs?: number, busy?: string }} [opts]
 */
async function req(name, input, opts = {}) {
  if (opts.busy) {
    state.localBusy.add(opts.busy)
    scheduleRender()
  }
  try {
    const out = await orca.plugin.request(name, input, { timeoutMs: opts.timeoutMs ?? 95_000 })
    if (out && typeof out === 'object' && 'generatedAt' in out) applySnapshot(/** @type {OpsSnapshot} */ (out))
    state.error = null
    return out
  } catch (err) {
    const e = /** @type {any} */ (err)
    const msg = e?.message || e?.code || 'request_failed'
    showToast('danger', t(`操作失败：${msg}`, `Failed: ${msg}`))
    return null
  } finally {
    if (opts.busy) {
      state.localBusy.delete(opts.busy)
      scheduleRender()
    }
  }
}

/** @param {OpsSnapshot} next */
function applySnapshot(next) {
  state.snap = next
  const n = next.lastActionNotice
  if (n && n.at > state.seenNoticeAt) {
    state.seenNoticeAt = n.at
    showToast(n.tone, n.message, n.undo ?? null)
  }
  // Optimistic hides only last until the worker confirms them.
  for (const fp of [...state.hidden]) {
    const a = next.alerts.find((x) => x.fingerprint === fp)
    if (!a || a.dismissed) state.hidden.delete(fp)
  }
  for (const id of [...state.seenReplies]) {
    const r = next.replies.find((x) => x.id === id)
    if (!r || r.seen) state.seenReplies.delete(id)
  }
  scheduleRender()
}

/** The snapshot as views see it: local optimistic changes applied on top. */
function viewSnap() {
  const s = state.snap
  if (!s) return null
  if (state.hidden.size === 0 && state.seenReplies.size === 0 && state.localBusy.size === 0) return s
  return {
    ...s,
    alerts: state.hidden.size ? s.alerts.map((a) => (state.hidden.has(a.fingerprint) ? { ...a, dismissed: true } : a)) : s.alerts,
    replies: state.seenReplies.size ? s.replies.map((r) => (state.seenReplies.has(r.id) ? { ...r, seen: true } : r)) : s.replies,
    busyActions: state.localBusy.size ? [...new Set([...s.busyActions, ...state.localBusy])] : s.busyActions
  }
}

/* ───────────────────────── Toast ───────────────────────── */

/** @param {string} tone @param {string} message @param {{ kind: 'restore', manifestPath: string } | null} [undo] */
function showToast(tone, message, undo = null) {
  clearTimeout(toastTimer)
  state.toast = { id: ++toastSeq, tone, message, undo }
  toastTimer = setTimeout(hideToast, undo ? 8000 : 4200)
  scheduleRender()
}

function hideToast() {
  clearTimeout(toastTimer)
  state.toast = null
  scheduleRender()
}

/* ───────────────────────── Actions ───────────────────────── */

function snapOrThrow() {
  if (!state.snap) throw new Error('no snapshot yet')
  return state.snap
}

/** @type {Actions} */
const actions = {
  push(id, params) {
    if (id === 'cleanup' && params?.tab) state.ui.cleanupTab = params.tab
    if (id === 'settings') {
      state.ui.hygieneDraft = null
      state.ui.radarDraft = null
      state.ui.saveState = 'idle'
    }
    state.ui.menu = null
    state.stack = [...state.stack, { id, seq: ++seq }]
    scheduleRender()
  },
  pop() {
    state.ui.menu = null
    state.ui.armed = null
    state.stack = state.stack.slice(0, -1)
    scheduleRender()
  },
  refresh(scope) {
    void req('ops.refresh', { scope }, { busy: `refresh:${scope}`, timeoutMs: scope === 'storage' ? 120_000 : 95_000 })
  },
  runGc(mode, apply) {
    void req('ops.runGc', { mode, apply }, { busy: `gc:${mode}:${apply ? 'apply' : 'dry'}`, timeoutMs: 150_000 })
  },
  restore(manifestPath) {
    void req('ops.restoreBatch', { manifestPath, apply: true }, { busy: 'restore', timeoutMs: 120_000 })
  },
  toggleKeep(path, keep) {
    void req('ops.toggleKeep', { path, keep }, { busy: 'keep' })
  },
  archive(path, topic) {
    void req('ops.archiveWorktree', { path, topic }, { busy: 'archive', timeoutMs: 180_000 })
  },
  orcaCleanup(apply) {
    void req('ops.runOrcaCleanup', { apply }, { busy: 'orca-cleanup', timeoutMs: 120_000 })
  },
  focus(workspaceId, terminalId) {
    void req('ops.focusWorkspace', { workspaceId, terminalId }).then((res) => {
      if (res && !res.focused) showToast('warning', t('没找到这个工作区，可能已经关闭', 'Workspace not found; it may be closed'))
    })
  },
  escalate(opts) {
    void req('ops.escalateBot', { mode: 'handoff', ...opts }, { busy: 'bot-send', timeoutMs: 60_000 })
  },
  dismiss(fingerprint) {
    state.hidden.add(fingerprint)
    scheduleRender()
    void req('ops.dismissAlert', { fingerprint }).then((res) => {
      if (!res) rollback(() => state.hidden.delete(fingerprint))
    })
  },
  mute(fingerprint, title, muted) {
    if (muted) state.hidden.add(fingerprint)
    scheduleRender()
    void req('ops.muteAlert', { fingerprint, muted, title }).then((res) => {
      if (!res && muted) rollback(() => state.hidden.delete(fingerprint))
    })
  },
  markSeen(ids) {
    for (const id of ids) state.seenReplies.add(id)
    for (const id of ids) delete state.ui.expanded[`r:${id}`]
    scheduleRender()
    void req('ops.markRepliesSeen', { ids }).then((res) => {
      if (!res) rollback(() => ids.forEach((id) => state.seenReplies.delete(id)))
    })
  },
  setSetting(key, value) {
    void req('ops.updateSetting', { key, value })
  },
  saveSettings(patch) {
    void req('ops.updateSettings', patch)
  },
  editHygiene(patch) {
    state.ui.hygieneDraft = { ...(state.ui.hygieneDraft || {}), ...patch }
    state.ui.saveState = 'pending'
    scheduleRender()
    clearTimeout(hygieneTimer)
    const ver = ++hygieneVer
    hygieneTimer = setTimeout(async () => {
      state.ui.saveState = 'saving'
      scheduleRender()
      const full = { ...snapOrThrow().hygieneConfig, ...(state.ui.hygieneDraft || {}) }
      const res = await req('ops.saveHygieneConfig', full, { busy: 'settings', timeoutMs: 60_000 })
      if (ver === hygieneVer) {
        state.ui.hygieneDraft = null
        markSaved(Boolean(res))
      }
    }, 750)
  },
  editRadar(patch) {
    state.ui.radarDraft = { ...(state.ui.radarDraft || {}), ...patch }
    radarPending = { ...radarPending, ...patch }
    state.ui.saveState = 'pending'
    scheduleRender()
    clearTimeout(radarTimer)
    const ver = ++radarVer
    radarTimer = setTimeout(async () => {
      const send = radarPending
      radarPending = {}
      state.ui.saveState = 'saving'
      scheduleRender()
      const res = await req('ops.updateSettings', send)
      if (ver === radarVer) {
        state.ui.radarDraft = null
        markSaved(Boolean(res))
      }
    }, 450)
  },
  resetHygiene() {
    clearTimeout(hygieneTimer)
    hygieneVer += 1
    state.ui.hygieneDraft = null
    state.ui.saveState = 'saving'
    scheduleRender()
    void req('ops.saveHygieneConfig', { reset: true }, { busy: 'settings' }).then((res) => {
      markSaved(Boolean(res))
      if (res) showToast('success', t('已恢复默认清理计划（4 小时 · scratch 3 天 · tests 7 天）', 'Cleanup plan reset to defaults'))
    })
  },
  loadBatchItems(id) {
    if (loadingBatches.has(id)) return
    loadingBatches.add(id)
    void orca.plugin
      .request('ops.batchItems', { id }, { timeoutMs: 20_000 })
      .then((/** @type {{ items: TrashItem[] }} */ out) => {
        loadingBatches.delete(id)
        state.ui.batchItems = { ...state.ui.batchItems, [id]: out?.items ?? [] }
        scheduleRender()
      })
      .catch(() => {
        // Keep the preview items; the row can try again next time it opens.
        const { [id]: _drop, ...rest } = state.ui.batchItems
        state.ui.batchItems = rest
        loadingBatches.delete(id)
        showToast('warning', t('没能读取这批的完整清单', 'Could not load the full list'))
        scheduleRender()
      })
  },
  toggle(key) {
    state.ui.expanded = { ...state.ui.expanded, [key]: !state.ui.expanded[key] }
    scheduleRender()
  },
  setUi(patch) {
    Object.assign(state.ui, patch)
    scheduleRender()
  },
  setComposing(v) {
    state.ui.composing = v
  },
  arm(id) {
    clearTimeout(armTimer)
    state.ui.armed = id
    if (id) {
      armTimer = setTimeout(() => {
        state.ui.armed = null
        scheduleRender()
      }, 4000)
    }
    scheduleRender()
  },
  copy(text) {
    void copyText(text).then((ok) => showToast(ok ? 'success' : 'warning', ok ? t('已复制', 'Copied') : t('复制失败', 'Copy failed')))
  },
  openUrl(url) {
    if (!/^https?:\/\//.test(url)) return
    const call = orca?.shell?.openExternal
      ? orca.shell.openExternal(url)
      : orca?.host?.call('shell.openExternal', { url })
    Promise.resolve(call).catch(() => showToast('warning', t('无法打开链接', 'Could not open link')))
  },
  openBot(botName) {
    const snap = state.snap
    const bot = snap?.live.bots.find((b) => b.name === botName)
    const wsId = bot?.workspaceId || snap?.live.workspaces.find((w) => w.bot === botName)?.id
    if (wsId) actions.focus(wsId, null)
    else showToast('info', t(`在左侧 Bots 里打开 ${botName}`, `Open ${botName} from Bots in the sidebar`))
  },
  exportReport() {
    const snap = state.snap
    if (!snap) return
    const md = buildReport(snap, Date.now())
    const d = new Date()
    const name = `ops-radar-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.md`
    if (orca?.files?.saveAs) {
      Promise.resolve(orca.files.saveAs({ suggestedName: name, mimeType: 'text/markdown', data: md }))
        .then((/** @type {any} */ r) => r?.status === 'saved' && showToast('success', t('报告已保存', 'Report saved')))
        .catch(() => actions.copy(md))
    } else {
      actions.copy(md)
    }
  }
}

/** Undo an optimistic change after its request failed. @param {() => void} fn */
function rollback(fn) {
  fn()
  scheduleRender()
}

/** @type {Set<string>} */
const loadingBatches = new Set()

/** @param {boolean} ok */
function markSaved(ok) {
  clearTimeout(savedTimer)
  state.ui.saveState = ok ? 'saved' : 'error'
  savedTimer = setTimeout(() => {
    if (state.ui.saveState === 'saved') state.ui.saveState = 'idle'
    scheduleRender()
  }, 1800)
  scheduleRender()
}

/** @param {string} text */
async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Frames may block the async clipboard; fall back below.
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

/* ───────────────────────── View ───────────────────────── */

/** @param {PageId} id @param {Ctx} ctx */
function renderPage(id, ctx) {
  switch (id) {
    case 'cleanup':
      return CleanupPage(ctx)
    case 'storage':
      return StoragePage(ctx)
    case 'agents':
      return AgentsPage(ctx)
    case 'bot':
      return BotPage(ctx)
    case 'health':
      return HealthPage(ctx)
    case 'settings':
      return SettingsPage(ctx)
    default:
      return null
  }
}

function view() {
  /** @type {Ctx} */
  const ctx = { snap: viewSnap(), now: state.now, ui: state.ui, a: actions, error: state.error }
  const pages = ctx.snap ? state.stack : []
  const depth = pages.length
  return h(
    'div',
    { class: 'app' },
    h(
      'div',
      { class: 'stack' },
      h('div', { key: 'home', class: cx(['layer', { covered: depth > 0 }]), inert: depth > 0 ? true : false }, HomePage(ctx)),
      pages.map((p, i) =>
        h(
          'div',
          {
            key: `page:${p.id}:${p.seq}`,
            class: cx(['layer', 'page-layer', { covered: i < depth - 1 }]),
            inert: i < depth - 1 ? true : false,
            enter: 'page-enter',
            leave: 'page-leave'
          },
          renderPage(p.id, ctx)
        )
      )
    ),
    Toast()
  )
}

function Toast() {
  const tst = state.toast
  if (!tst) return null
  const glyph = tst.tone === 'success' ? 'check' : tst.tone === 'danger' ? 'alertCircle' : tst.tone === 'warning' ? 'alert' : 'info'
  return h(
    'div',
    {
      key: `toast:${tst.id}`,
      class: cx(['toast', `tone-${tst.tone}`]),
      role: 'status',
      enter: 'toast-enter',
      leave: 'toast-leave',
      onMouseenter: () => clearTimeout(toastTimer),
      onMouseleave: () => {
        clearTimeout(toastTimer)
        toastTimer = setTimeout(hideToast, 2500)
      }
    },
    h('span', { class: 'toast-icon' }, icon(glyph, { size: 14 })),
    h('span', { class: 'toast-text' }, tst.message),
    tst.undo
      ? h(
          'button',
          {
            type: 'button',
            class: 'toast-action',
            onClick: () => {
              const undo = tst.undo
              hideToast()
              if (undo) actions.restore(undo.manifestPath)
            }
          },
          t('撤销', 'Undo')
        )
      : null,
    h('button', { type: 'button', class: 'toast-close', 'aria-label': t('关闭', 'Close'), onClick: hideToast }, icon('x', { size: 12 }))
  )
}

/* ───────────────────────── Boot ───────────────────────── */

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  if (state.ui.menu) actions.setUi({ menu: null })
  else if (state.ui.armed) actions.arm(null)
  else if (state.stack.length) actions.pop()
})

if (orca) {
  orca.plugin.on('ops.changed', (/** @type {OpsSnapshot} */ next) => applySnapshot(next))
  orca.on('theme', () => scheduleRender())
  setInterval(() => {
    if (!document.hidden) scheduleRender()
  }, 15_000)
  const boot = (/** @type {number} */ attempt) =>
    orca.plugin
      .request('ops.snapshot', undefined, { timeoutMs: 60_000 })
      .then((/** @type {OpsSnapshot} */ snap) => applySnapshot(snap))
      .catch((/** @type {any} */ err) => {
        state.error = t(`正在等待 worker 启动…（${err?.code || err?.message || 'unavailable'}）`, `Waiting for the worker… (${err?.code || err?.message || 'unavailable'})`)
        scheduleRender()
        setTimeout(() => boot(attempt + 1), Math.min(10_000, 1000 * 2 ** attempt))
      })
  void boot(0)
}
scheduleRender()
