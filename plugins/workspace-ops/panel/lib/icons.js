// @ts-check
// Hand-drawn 24px stroke icons (no emoji, no external assets). Rendered with `html`, so the
// static markup is set once and never diffed.

import { h } from './vdom.js'

/** @type {Record<string, string>} */
const PATHS = {
  check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="M8 12.3l2.7 2.7L16.2 9.4"/>',
  alert: '<path d="M12 3.5L2.8 19.5h18.4z"/><path d="M12 10v4.2"/><path d="M12 17.2v.1"/>',
  alertCircle: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.2"/><path d="M12 16.2v.1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5.2l3.4 2"/>',
  refresh: '<path d="M20 11.5A8 8 0 1 0 17.6 17"/><path d="M20 5v6.5h-6.5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/>',
  chevronRight: '<path d="M9.5 6l6 6-6 6"/>',
  chevronLeft: '<path d="M14.5 6l-6 6 6 6"/>',
  chevronDown: '<path d="M6 9.5l6 6 6-6"/>',
  more: '<circle cx="5.5" cy="12" r="1.1"/><circle cx="12" cy="12" r="1.1"/><circle cx="18.5" cy="12" r="1.1"/>',
  sparkle: '<path d="M12 3.5l1.9 5.3 5.3 1.9-5.3 1.9L12 17.9l-1.9-5.3-5.3-1.9 5.3-1.9z"/><path d="M18.5 15.5l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8z"/>',
  trash: '<path d="M4 6.5h16"/><path d="M9 6.5V4.2h6v2.3"/><path d="M6.2 6.5l.9 13.3h9.8l.9-13.3"/>',
  undo: '<path d="M9 7.5L4.5 12 9 16.5"/><path d="M4.5 12H15a4.5 4.5 0 0 1 0 9h-2"/>',
  archive: '<rect x="3.5" y="4" width="17" height="4.5" rx="1"/><path d="M5 8.5v10.3h14V8.5"/><path d="M10 12.5h4"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7"/>',
  unlock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.8a4 4 0 0 1 7.6-1.7"/>',
  copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2"/><path d="M15.5 8.5V5.5a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>',
  terminal: '<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M7 9.5l3 2.5-3 2.5"/><path d="M12.5 15h4.5"/>',
  bot: '<rect x="4" y="7.5" width="16" height="12" rx="4"/><path d="M12 4v3.5"/><path d="M9.2 12.6v1.6M14.8 12.6v1.6"/><path d="M2 12.5v2.5M22 12.5v2.5"/>',
  send: '<path d="M4.5 12L19.5 4.8l-4.4 14.7-3.2-6.2z"/><path d="M11.9 13.3l7.6-8.5"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.3"/><path d="M15.6 15.6l4.6 4.6"/>',
  x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  drive: '<path d="M3.5 13.5l2.6-7.2A2 2 0 0 1 8 5h8a2 2 0 0 1 1.9 1.3l2.6 7.2"/><rect x="3.5" y="13.5" width="17" height="6" rx="1.6"/><path d="M7.5 16.5h.1M10.5 16.5h.1"/>',
  pulse: '<path d="M3 12.5h4l2.4-6 4.2 12 2.4-6H21"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx=".6"/><path d="M9.5 3v3M14.5 3v3M9.5 18v3M14.5 18v3M3 9.5h3M3 14.5h3M18 9.5h3M18 14.5h3"/>',
  layers: '<path d="M12 4l8.5 4.5L12 13 3.5 8.5z"/><path d="M3.5 12.5L12 17l8.5-4.5"/><path d="M3.5 16.3L12 20.8l8.5-4.5"/>',
  shield: '<path d="M12 3.2l7 2.6v5.5c0 4.5-3 7.9-7 9.5-4-1.6-7-5-7-9.5V5.8z"/><path d="M9 12l2.2 2.2L15.5 10"/>',
  device: '<rect x="7" y="3" width="10" height="18" rx="2.2"/><path d="M11 17.6h2"/>',
  flow: '<circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="12" r="2.2"/><path d="M6 8.2v7.6"/><path d="M8.2 6.6c4.5.4 7.6 1.9 7.8 3.4M8.2 17.4c4.5-.4 7.6-1.9 7.8-3.4"/>',
  download: '<path d="M12 4v11"/><path d="M7.5 10.8L12 15.3l4.5-4.5"/><path d="M4.5 19.5h15"/>',
  moon: '<path d="M19.5 14.6A7.8 7.8 0 0 1 9.4 4.5a7.8 7.8 0 1 0 10.1 10.1z"/>',
  bell: '<path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 2h-14z"/><path d="M10 20.3a2.2 2.2 0 0 0 4 0"/>',
  eye: '<path d="M2.8 12s3.4-6.5 9.2-6.5 9.2 6.5 9.2 6.5-3.4 6.5-9.2 6.5S2.8 12 2.8 12z"/><circle cx="12" cy="12" r="2.6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><path d="M12 7.8v.1"/>',
  folder: '<path d="M3.5 7.2A1.7 1.7 0 0 1 5.2 5.5h4.3l2 2.2h7.3a1.7 1.7 0 0 1 1.7 1.7v8.9a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7z"/>',
  pin: '<path d="M9 3.5h6l-1 5.2 3.5 3.3v1.5h-11V12l3.5-3.3z"/><path d="M12 13.5v7"/>',
  broom: '<path d="M14.5 3.5l-4 8"/><path d="M6.8 11.3l7.4 3.7"/><path d="M6.8 11.3c-2 2.3-3 5.2-3.3 8.7 3.5-.5 6.4-1.9 8.6-4.1l2.1-.9"/><path d="M9 19.6l1.3-2.6M6.2 20l.8-1.8"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/>',
  mute: '<path d="M6.5 16.5V11a5.5 5.5 0 0 1 9.3-4"/><path d="M17.5 11v5.5l1.5 2H8"/><path d="M4 4l16 16"/>'
}

/**
 * @param {string} name
 * @param {{ size?: number, class?: string, title?: string }} [opts]
 */
export function icon(name, opts = {}) {
  const size = opts.size ?? 16
  return h('svg', {
    class: ['ico', opts.class],
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.75',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    html: PATHS[name] || ''
  })
}
