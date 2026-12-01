// @ts-check
// Building blocks shared by every view. One container level only (Section > Group > Row), so the
// panel reads like a native list instead of boxes nested in boxes.

import { icon } from '../lib/icons.js'
import { cx, h } from '../lib/vdom.js'

/**
 * @param {{ key?: string, title?: string, aside?: any, children?: any }} p
 */
export function Section(p) {
  return h(
    'section',
    { key: p.key, class: 'section' },
    p.title || p.aside ? h('div', { class: 'section-head' }, h('h2', null, p.title || ''), p.aside || null) : null,
    p.children
  )
}

/** @param {{ key?: string, class?: string, children?: any, flip?: boolean }} p */
export function Group(p) {
  return h('div', { key: p.key, class: cx(['group', p.class]), flip: p.flip }, p.children)
}

/**
 * A list row. Clickable rows get hover/press states; `trailing` sits on the right; `chevron`
 * marks rows that open another page.
 * @param {{
 *   key?: string, class?: string, leading?: any, title: any, subtitle?: any, trailing?: any,
 *   onClick?: (e: Event) => void, chevron?: boolean, tone?: string, enter?: boolean, leave?: boolean,
 *   titleAttr?: string, children?: any, dense?: boolean
 * }} p
 */
export function Row(p) {
  const clickable = Boolean(p.onClick)
  // Only the row head is pressable: clicks inside an expanded detail (reading, selecting text)
  // never collapse it, and a click that ends a text selection is ignored.
  const press = (/** @type {Event} */ e) => {
    const sel = typeof window !== 'undefined' && window.getSelection ? String(window.getSelection() || '') : ''
    if (sel) return
    p.onClick && p.onClick(e)
  }
  return h(
    'div',
    {
      key: p.key,
      class: cx(['row', p.class, p.tone && `tone-${p.tone}`, { clickable, dense: p.dense }]),
      title: p.titleAttr,
      enter: p.enter,
      leave: p.leave
    },
    h(
      'div',
      {
        class: 'row-main',
        role: clickable ? 'button' : undefined,
        tabindex: clickable ? '0' : undefined,
        onClick: clickable ? press : undefined,
        onKeydown: clickable
          ? (/** @type {KeyboardEvent} */ e) => {
              if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
                e.preventDefault()
                p.onClick && p.onClick(e)
              }
            }
          : undefined
      },
      p.leading ? h('div', { class: 'row-leading' }, p.leading) : null,
      h(
        'div',
        { class: 'row-text' },
        h('div', { class: 'row-title' }, p.title),
        p.subtitle ? h('div', { class: 'row-sub' }, p.subtitle) : null
      ),
      p.trailing ? h('div', { class: 'row-trailing' }, p.trailing) : null,
      p.chevron ? icon('chevronRight', { size: 14, class: 'row-chevron' }) : null
    ),
    p.children || null
  )
}

/**
 * Expands in place with a height transition; content stays mounted so it never re-renders on open.
 * @param {{ open: boolean, children?: any, key?: string }} p
 */
export function Collapse(p) {
  return h(
    'div',
    { key: p.key, class: cx(['collapse', { open: p.open }]), 'aria-hidden': p.open ? 'false' : 'true', inert: p.open ? false : true },
    h('div', { class: 'collapse-inner' }, p.children)
  )
}

/**
 * @param {{ kind?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'quiet', size?: 'sm' | 'md',
 *   icon?: string, label?: any, busy?: boolean, disabled?: boolean, title?: string,
 *   onClick?: (e: Event) => void, key?: string, class?: string, block?: boolean }} p
 */
export function Button(p) {
  return h(
    'button',
    {
      key: p.key,
      type: 'button',
      class: cx(['btn', `btn-${p.kind || 'secondary'}`, `btn-${p.size || 'md'}`, p.class, { busy: p.busy, block: p.block, 'icon-only': !p.label }]),
      disabled: Boolean(p.disabled || p.busy),
      title: p.title,
      'aria-label': p.title,
      onClick: (/** @type {Event} */ e) => {
        e.stopPropagation()
        p.onClick && p.onClick(e)
      }
    },
    p.busy ? Spinner() : p.icon ? icon(p.icon, { size: p.size === 'sm' ? 13 : 14 }) : null,
    p.label ? h('span', null, p.label) : null
  )
}

export function Spinner() {
  return h('span', { class: 'spinner', 'aria-hidden': 'true' })
}

/** @param {{ tone?: string, pulse?: boolean, key?: string }} p */
export function Dot(p) {
  return h('span', { key: p.key, class: cx(['dot', `tone-${p.tone || 'muted'}`, { pulse: p.pulse }]) })
}

/** @param {{ tone?: string, text: any, key?: string, title?: string }} p */
export function Badge(p) {
  return h('span', { key: p.key, class: cx(['badge', `tone-${p.tone || 'muted'}`]), title: p.title }, p.text)
}

/**
 * Segmented control with a gliding thumb (position comes from CSS variables, so the thumb
 * animates between renders without any JavaScript timing).
 * @param {{ options: { value: string, label: any }[], value: string, onChange: (v: string) => void, key?: string, size?: 'sm' | 'md' }} p
 */
export function Segmented(p) {
  const idx = Math.max(0, p.options.findIndex((o) => o.value === p.value))
  return h(
    'div',
    {
      key: p.key,
      class: cx(['segmented', p.size === 'sm' && 'sm']),
      role: 'tablist',
      style: { '--seg-count': String(p.options.length), '--seg-index': String(idx) }
    },
    h('span', { class: 'segmented-thumb', 'aria-hidden': 'true' }),
    p.options.map((o) =>
      h(
        'button',
        {
          key: o.value,
          type: 'button',
          role: 'tab',
          class: cx(['segmented-btn', { active: o.value === p.value }]),
          'aria-selected': o.value === p.value ? 'true' : 'false',
          onClick: () => o.value !== p.value && p.onChange(o.value)
        },
        o.label
      )
    )
  )
}

/** @param {{ on: boolean, onChange: (v: boolean) => void, label?: string, key?: string, disabled?: boolean }} p */
export function Toggle(p) {
  return h(
    'button',
    {
      key: p.key,
      type: 'button',
      role: 'switch',
      class: cx(['toggle', { on: p.on }]),
      'aria-checked': p.on ? 'true' : 'false',
      'aria-label': p.label,
      disabled: Boolean(p.disabled),
      onClick: (/** @type {Event} */ e) => {
        e.stopPropagation()
        p.onChange(!p.on)
      }
    },
    h('span', { class: 'toggle-knob' })
  )
}

/**
 * − value + control. With `values` it walks a list of sensible presets (1h → 2h → 4h …) so a
 * long range never takes dozens of clicks; a custom value snaps to its nearest neighbour.
 * @param {{ value: number, values?: number[], step?: number, min?: number, max?: number, unit?: string,
 *   onChange: (v: number) => void, key?: string, format?: (v: number) => string }} p
 */
export function Stepper(p) {
  const value = Number(p.value)
  const list = p.values
  const min = list ? list[0] : p.min ?? 0
  const max = list ? list[list.length - 1] : p.max ?? 100
  const step = p.step ?? 1
  const next = (/** @type {1 | -1} */ dir) => {
    if (list) {
      const target = dir > 0 ? list.find((v) => v > value + 1e-9) : [...list].reverse().find((v) => v < value - 1e-9)
      return target ?? value
    }
    return Math.max(min, Math.min(max, Math.round((value + dir * step) / step) * step))
  }
  const shown = p.format ? p.format(value) : String(Number(value.toFixed(2)))
  return h(
    'div',
    { key: p.key, class: 'stepper' },
    h('button', { type: 'button', class: 'stepper-btn', disabled: value <= min, 'aria-label': '−', onClick: () => p.onChange(next(-1)) }, '−'),
    h('span', { class: 'stepper-value num' }, shown, p.unit ? h('span', { class: 'stepper-unit' }, p.unit) : null),
    h('button', { type: 'button', class: 'stepper-btn', disabled: value >= max, 'aria-label': '+', onClick: () => p.onChange(next(1)) }, '+')
  )
}

/** @param {{ value: number, tone?: string, key?: string, class?: string }} p */
export function Meter(p) {
  const pct = Math.max(0, Math.min(1, p.value || 0)) * 100
  return h(
    'div',
    { key: p.key, class: cx(['meter', p.class, `tone-${p.tone || 'fg'}`]) },
    h('div', { class: 'meter-fill', style: { width: `${pct.toFixed(2)}%` } })
  )
}

/**
 * macOS-style capacity bar: used, reclaimable (hatched) and free.
 * @param {{ total: number, used: number, reclaimable: number, tone?: string }} p
 */
export function CapacityBar(p) {
  const total = Math.max(1, p.total)
  const reclaim = Math.min(p.reclaimable, p.used)
  const usedPct = ((p.used - reclaim) / total) * 100
  const reclaimPct = (reclaim / total) * 100
  return h(
    'div',
    { class: cx(['capacity', `tone-${p.tone || 'fg'}`]) },
    h('div', { class: 'capacity-used', style: { width: `${usedPct.toFixed(2)}%` } }),
    reclaimPct > 0.05 ? h('div', { class: 'capacity-reclaim', style: { width: `${Math.max(0.8, reclaimPct).toFixed(2)}%` } }) : null
  )
}

/**
 * Free-space sparkline. The scale zooms to the data (at least a 2-point span) so a slow drift is
 * visible; the warning line only shows when it is near the data.
 * @param {{ points: { t: number, freePct: number }[], warnPct?: number, width?: number, height?: number }} p
 */
export function Sparkline(p) {
  const w = p.width ?? 300
  const hgt = p.height ?? 28
  const pts = p.points
  if (pts.length < 2) return h('div', { class: 'spark-empty' })
  const t0 = pts[0].t
  const t1 = pts[pts.length - 1].t
  const vals = pts.map((x) => x.freePct)
  let lo = Math.min(...vals)
  let hi = Math.max(...vals)
  if (hi - lo < 2) {
    const mid = (hi + lo) / 2
    lo = mid - 1
    hi = mid + 1
  }
  const showWarn = p.warnPct !== undefined && p.warnPct >= lo - (hi - lo) * 0.6
  if (showWarn && p.warnPct !== undefined) lo = Math.min(lo, p.warnPct - 0.5)
  const x = (/** @type {number} */ tt) => ((tt - t0) / Math.max(1, t1 - t0)) * (w - 4) + 2
  const y = (/** @type {number} */ v) => hgt - 3 - ((v - lo) / Math.max(0.5, hi - lo)) * (hgt - 6)
  const line = pts.map((pt, i) => `${i ? 'L' : 'M'}${x(pt.t).toFixed(1)},${y(pt.freePct).toFixed(1)}`).join(' ')
  const area = `${line} L${x(t1).toFixed(1)},${hgt} L${x(t0).toFixed(1)},${hgt} Z`
  const last = pts[pts.length - 1]
  return h(
    'svg',
    { class: 'spark', viewBox: `0 0 ${w} ${hgt}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    h('defs', null, h('linearGradient', { id: 'spark-fill', x1: '0', y1: '0', x2: '0', y2: '1' }, h('stop', { offset: '0%', class: 'spark-stop-a' }), h('stop', { offset: '100%', class: 'spark-stop-b' }))),
    h('path', { class: 'spark-area', d: area, fill: 'url(#spark-fill)' }),
    showWarn && p.warnPct !== undefined
      ? h('line', { class: 'spark-warn', x1: 0, x2: w, y1: y(p.warnPct).toFixed(1), y2: y(p.warnPct).toFixed(1) })
      : null,
    h('path', { class: 'spark-line', d: line }),
    h('circle', { class: 'spark-dot', cx: x(last.t).toFixed(1), cy: y(last.freePct).toFixed(1), r: 2 })
  )
}

/**
 * Tiny bar chart (7-day reclaimed bytes).
 * @param {{ values: number[], labels?: string[], width?: number, height?: number, showLabels?: boolean, key?: string }} p
 */
export function MiniBars(p) {
  const w = p.width ?? 56
  const hgt = p.height ?? 18
  const n = Math.max(1, p.values.length)
  const gap = n > 10 ? 1 : 2
  const bw = (w - gap * (n - 1)) / n
  const max = Math.max(1, ...p.values)
  return h(
    'svg',
    { key: p.key, class: cx(['minibars', { labeled: p.showLabels }]), viewBox: `0 0 ${w} ${hgt}`, width: w, height: hgt, 'aria-hidden': 'true' },
    p.values.map((v, i) => {
      const bh = v > 0 ? Math.max(2, (v / max) * (hgt - 1)) : 1
      return h('rect', {
        key: i,
        x: (i * (bw + gap)).toFixed(2),
        y: (hgt - bh).toFixed(2),
        width: bw.toFixed(2),
        height: bh.toFixed(2),
        rx: Math.min(1.5, bw / 2),
        class: cx(['minibar', { peak: v > 0 && v === max, empty: v <= 0 }])
      })
    })
  )
}

/** @param {{ icon?: string, title: string, hint?: string, key?: string }} p */
export function Empty(p) {
  return h(
    'div',
    { key: p.key, class: 'empty' },
    p.icon ? icon(p.icon, { size: 18 }) : null,
    h('div', { class: 'empty-title' }, p.title),
    p.hint ? h('div', { class: 'empty-hint' }, p.hint) : null
  )
}

/**
 * @param {{ title: any, onBack: () => void, actions?: any, backLabel?: string }} p
 */
export function PageHeader(p) {
  return h(
    'header',
    { class: 'page-head' },
    h(
      'button',
      { type: 'button', class: 'back-btn', onClick: p.onBack, 'aria-label': p.backLabel || 'Back' },
      icon('chevronLeft', { size: 16 }),
      h('span', null, p.backLabel || '')
    ),
    h('h1', { class: 'page-title' }, p.title),
    h('div', { class: 'page-actions' }, p.actions || null)
  )
}

/**
 * Popover menu anchored under its trigger; `open` is owned by the caller.
 * @param {{ open: boolean, onClose: () => void, items: ({ key: string, icon?: string, label: string, hint?: string, danger?: boolean, onClick: () => void } | 'divider')[], align?: 'left' | 'right' }} p
 */
export function Menu(p) {
  if (!p.open) return null
  return h(
    'div',
    { key: 'menu', class: 'menu-layer' },
    h('div', {
      class: 'menu-scrim',
      onClick: (/** @type {Event} */ e) => {
        e.stopPropagation()
        p.onClose()
      }
    }),
    h(
      'div',
      { class: cx(['menu', `align-${p.align || 'right'}`]), role: 'menu', enter: 'menu-enter' },
      p.items.map((it, i) =>
        it === 'divider'
          ? h('div', { key: `d${i}`, class: 'menu-divider' })
          : h(
              'button',
              {
                key: it.key,
                type: 'button',
                role: 'menuitem',
                class: cx(['menu-item', { danger: it.danger }]),
                onClick: (/** @type {Event} */ e) => {
                  e.stopPropagation()
                  p.onClose()
                  it.onClick()
                }
              },
              it.icon ? icon(it.icon, { size: 14 }) : h('span', { class: 'menu-icon-gap' }),
              h('span', { class: 'menu-text' }, h('span', { class: 'menu-label' }, it.label), it.hint ? h('span', { class: 'menu-hint' }, it.hint) : null)
            )
      )
    )
  )
}

/**
 * Inline two-step confirm: the first press arms the button (it turns red and says what will
 * happen), the second press runs it. The caller disarms after a few seconds.
 * @param {{ id: string, armedId: string | null, label: any, confirmLabel: any, kind?: 'danger' | 'primary' | 'secondary',
 *   icon?: string, busy?: boolean, disabled?: boolean, size?: 'sm' | 'md', onArm: (id: string | null) => void, onConfirm: () => void, key?: string }} p
 */
export function ConfirmButton(p) {
  const armed = p.armedId === p.id
  return Button({
    key: p.key,
    kind: armed ? 'danger' : p.kind || 'secondary',
    size: p.size,
    icon: armed ? 'alert' : p.icon,
    label: armed ? p.confirmLabel : p.label,
    busy: p.busy,
    disabled: p.disabled,
    class: armed ? 'armed' : undefined,
    onClick: () => {
      if (armed) {
        p.onArm(null)
        p.onConfirm()
      } else {
        p.onArm(p.id)
      }
    }
  })
}
