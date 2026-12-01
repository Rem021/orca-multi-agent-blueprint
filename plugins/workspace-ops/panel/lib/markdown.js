// @ts-check
// Renders a Bot's Markdown reply as vnodes: headings, lists, quotes, fenced code, bold, inline
// code and links. Text is never parsed as HTML, so a reply can not inject markup.

import { h } from './vdom.js'

/**
 * @param {string} text
 * @param {{ onLink?: (url: string) => void, maxBlocks?: number }} [opts]
 */
export function markdown(text, opts = {}) {
  const blocks = parseBlocks(String(text || ''))
  const limited = opts.maxBlocks ? blocks.slice(0, opts.maxBlocks) : blocks
  return h(
    'div',
    { class: 'md' },
    limited.map((b, i) => renderBlock(b, i, opts))
  )
}

/** Count blocks so a collapsed preview knows whether there is more to show. @param {string} text */
export function markdownBlockCount(text) {
  return parseBlocks(String(text || '')).length
}

/**
 * @typedef {{ type: 'p', text: string } | { type: 'h', level: number, text: string } |
 *   { type: 'ul' | 'ol', items: string[] } | { type: 'quote', text: string } |
 *   { type: 'code', text: string } | { type: 'hr' }} Block
 */

/** @param {string} src @returns {Block[]} */
export function parseBlocks(src) {
  const lines = src.replace(/\r\n/g, '\n').split('\n')
  /** @type {Block[]} */
  const out = []
  /** @type {string[]} */
  let para = []
  const flush = () => {
    if (para.length) out.push({ type: 'p', text: para.join(' ') })
    para = []
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const trimmed = line.trim()
    if (trimmed.startsWith('```')) {
      flush()
      /** @type {string[]} */
      const code = []
      i += 1
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        code.push(lines[i])
        i += 1
      }
      out.push({ type: 'code', text: code.join('\n') })
      continue
    }
    if (!trimmed) {
      flush()
      continue
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed)
    if (heading) {
      flush()
      out.push({ type: 'h', level: heading[1].length, text: heading[2] })
      continue
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flush()
      out.push({ type: 'hr' })
      continue
    }
    if (/^>\s?/.test(trimmed)) {
      flush()
      out.push({ type: 'quote', text: trimmed.replace(/^>\s?/, '') })
      continue
    }
    const bullet = /^[-*•]\s+(.*)$/.exec(trimmed)
    const ordered = /^\d+[.)、]\s+(.*)$/.exec(trimmed)
    if (bullet || ordered) {
      flush()
      const type = bullet ? 'ul' : 'ol'
      const item = (bullet ?? ordered)?.[1] ?? ''
      const last = out[out.length - 1]
      if (last && last.type === type) last.items.push(item)
      else out.push({ type, items: [item] })
      continue
    }
    // Indented continuation of a list item.
    const prev = out[out.length - 1]
    if (/^\s{2,}\S/.test(line) && prev && (prev.type === 'ul' || prev.type === 'ol') && !para.length) {
      prev.items[prev.items.length - 1] += ` ${trimmed}`
      continue
    }
    para.push(trimmed)
  }
  flush()
  return out
}

/** @param {Block} b @param {number} i @param {{ onLink?: (url: string) => void }} opts */
function renderBlock(b, i, opts) {
  switch (b.type) {
    case 'h':
      return h('div', { key: i, class: `md-h md-h${Math.min(3, b.level)}` }, inline(b.text, opts))
    case 'ul':
    case 'ol':
      return h(
        b.type,
        { key: i, class: 'md-list' },
        b.items.map((it, j) => h('li', { key: j }, inline(it, opts)))
      )
    case 'quote':
      return h('blockquote', { key: i, class: 'md-quote' }, inline(b.text, opts))
    case 'code':
      return h('pre', { key: i, class: 'md-code' }, b.text)
    case 'hr':
      return h('hr', { key: i, class: 'md-hr' })
    default:
      return h('p', { key: i }, inline(b.text, opts))
  }
}

/** @param {string} text @param {{ onLink?: (url: string) => void }} opts */
export function inline(text, opts = {}) {
  /** @type {any[]} */
  const parts = []
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\((https?:\/\/[^)\s]+)\)|https?:\/\/[^\s)）]+)/g
  let last = 0
  let m
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index))
    const tok = m[0]
    if (tok.startsWith('**')) {
      parts.push(h('strong', null, inline(tok.slice(2, -2), opts)))
    } else if (tok.startsWith('`')) {
      parts.push(h('code', null, tok.slice(1, -1)))
    } else if (tok.startsWith('[')) {
      const label = tok.slice(1, tok.indexOf(']'))
      parts.push(link(label, m[2], opts))
    } else {
      parts.push(link(tok.replace(/^https?:\/\//, '').replace(/\/$/, ''), tok, opts))
    }
    last = m.index + tok.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

/** @param {string} label @param {string} url @param {{ onLink?: (url: string) => void }} opts */
function link(label, url, opts) {
  return h(
    'a',
    {
      class: 'md-link',
      href: url,
      title: url,
      onClick: (/** @type {Event} */ e) => {
        e.preventDefault()
        e.stopPropagation()
        if (opts.onLink) opts.onLink(url)
      }
    },
    label
  )
}
