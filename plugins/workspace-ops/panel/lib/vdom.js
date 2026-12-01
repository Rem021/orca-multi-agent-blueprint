// @ts-check
// A small keyed virtual DOM for the Ops Radar panel.
//
// Every state change re-renders the whole tree as plain objects; `render` then patches only what
// differs, so background refreshes never rebuild nodes (no flicker, focus and scroll stay put).
// Opt-in props add motion: `enter` (CSS enter animation for nodes added after first paint),
// `leave` (collapse-out before removal) and `flip` on a parent (children glide when reordered).

const SVG_NS = 'http://www.w3.org/2000/svg'
const BOOLEAN_PROPS = new Set(['disabled', 'checked', 'hidden', 'readOnly', 'selected', 'autofocus'])
const SKIP_PROPS = new Set(['key', 'children', 'html', 'enter', 'leave', 'flip', 'onMount', 'onUpdate', 'ref'])

/** @typedef {{ tag: string, key: string | number | null, props: Record<string, any>, children: VNode[], text?: string, el?: any }} VNode */

/** @type {Array<() => void>} */
let pendingHooks = []
let mounted = false

/**
 * @param {string} tag
 * @param {Record<string, any> | null} [props]
 * @param {...any} children
 * @returns {VNode}
 */
export function h(tag, props, ...children) {
  const p = props || {}
  /** @type {VNode[]} */
  const flat = []
  flatten(children, flat)
  return { tag, key: p.key ?? null, props: p, children: flat }
}

/** @param {any[]} list @param {VNode[]} out */
function flatten(list, out) {
  for (const c of list) {
    if (c === null || c === undefined || c === false || c === true || c === '') continue
    if (Array.isArray(c)) flatten(c, out)
    else if (typeof c === 'object') out.push(c)
    else out.push({ tag: '#text', key: null, props: {}, children: [], text: String(c) })
  }
}

/** @param {any} value @returns {string} */
export function cx(value) {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(cx).filter(Boolean).join(' ')
  return Object.keys(value).filter((k) => value[k]).join(' ')
}

/**
 * Patch `vnode` into `container` against the tree rendered there last time.
 * @param {VNode} vnode
 * @param {any} container
 */
export function render(vnode, container) {
  const old = container.__vnode
  if (!old) {
    container.textContent = ''
    container.appendChild(create(vnode, null))
  } else if (old.tag !== vnode.tag || old.key !== vnode.key) {
    const el = create(vnode, null)
    container.replaceChild(el, old.el)
  } else {
    patch(old, vnode, null)
  }
  container.__vnode = vnode
  mounted = true
  const hooks = pendingHooks
  pendingHooks = []
  for (const fn of hooks) {
    try {
      fn()
    } catch (err) {
      console.error(err)
    }
  }
}

/** @param {VNode} v @param {string | null} ns */
function create(v, ns) {
  if (v.tag === '#text') {
    v.el = document.createTextNode(v.text ?? '')
    return v.el
  }
  const isSvg = ns === SVG_NS || v.tag === 'svg'
  const el = isSvg ? document.createElementNS(SVG_NS, v.tag) : document.createElement(v.tag)
  v.el = el
  setProps(el, {}, v.props, isSvg)
  if (v.props.html != null) {
    el.innerHTML = v.props.html
  } else {
    const childNs = isSvg && v.tag !== 'foreignObject' ? SVG_NS : null
    for (const c of v.children) el.appendChild(create(c, childNs))
  }
  if (mounted && v.props.enter) {
    const cls = typeof v.props.enter === 'string' ? v.props.enter : 'v-enter'
    el.classList.add(cls)
    el.addEventListener('animationend', () => el.classList.remove(cls), { once: true })
    setTimeout(() => el.classList.remove(cls), 600)
  }
  if (v.props.onMount) {
    const fn = v.props.onMount
    pendingHooks.push(() => fn(el))
  }
  if (v.props.ref) v.props.ref(el)
  return el
}

/** @param {VNode} old @param {VNode} v @param {string | null} ns */
function patch(old, v, ns) {
  if (old.tag !== v.tag) {
    const el = create(v, ns)
    old.el.parentNode && old.el.parentNode.replaceChild(el, old.el)
    return el
  }
  const el = (v.el = old.el)
  if (v.tag === '#text') {
    if (old.text !== v.text) el.nodeValue = v.text ?? ''
    return el
  }
  const isSvg = ns === SVG_NS || v.tag === 'svg'
  setProps(el, old.props, v.props, isSvg)
  if (v.props.html != null) {
    if (old.props.html !== v.props.html) el.innerHTML = v.props.html
  } else {
    const oldChildren = old.props.html != null ? [] : old.children
    if (old.props.html != null) el.innerHTML = ''
    patchChildren(el, oldChildren, v.children, isSvg && v.tag !== 'foreignObject' ? SVG_NS : null, Boolean(v.props.flip))
  }
  if (v.props.onUpdate) {
    const fn = v.props.onUpdate
    const prevProps = old.props
    pendingHooks.push(() => fn(el, prevProps))
  }
  if (v.props.ref) v.props.ref(el)
  return el
}

/**
 * @param {any} parent
 * @param {VNode[]} oldCh
 * @param {VNode[]} newCh
 * @param {string | null} ns
 * @param {boolean} flip
 */
function patchChildren(parent, oldCh, newCh, ns, flip) {
  /** @type {Map<any, DOMRect>} */
  const before = new Map()
  if (flip && typeof parent.getBoundingClientRect === 'function') {
    for (const c of oldCh) if (c.key != null && c.el && c.el.getBoundingClientRect) before.set(c.key, c.el.getBoundingClientRect())
  }

  /** @type {Map<any, VNode>} */
  const keyed = new Map()
  /** @type {VNode[]} */
  const unkeyed = []
  for (const c of oldCh) {
    if (c.key != null) keyed.set(c.key, c)
    else unkeyed.push(c)
  }
  const used = new Set()
  let u = 0
  for (const nc of newCh) {
    /** @type {VNode | null} */
    let match = null
    if (nc.key != null) {
      const oc = keyed.get(nc.key)
      // A duplicated key gets its own node instead of sharing (and later losing) the first one.
      if (oc && oc.tag === nc.tag && !used.has(oc)) match = oc
    } else {
      while (u < unkeyed.length) {
        const oc = unkeyed[u++]
        if (oc.tag === nc.tag) {
          match = oc
          break
        }
      }
    }
    if (match) {
      used.add(match)
      patch(match, nc, ns)
    } else {
      create(nc, ns)
    }
  }
  for (const oc of oldCh) if (!used.has(oc)) removeNode(parent, oc)

  // Put live nodes in order, walking backwards; nodes still animating out are skipped so a
  // focused input is never moved (moving a node blurs it).
  let anchor = null
  for (let i = newCh.length - 1; i >= 0; i -= 1) {
    const el = newCh[i].el
    if (el.parentNode !== parent || nextLive(el) !== anchor) parent.insertBefore(el, anchor)
    anchor = el
  }

  if (before.size > 0) {
    for (const nc of newCh) {
      if (nc.key == null || !before.has(nc.key) || !nc.el.animate) continue
      const was = before.get(nc.key)
      if (!was) continue
      const now = nc.el.getBoundingClientRect()
      const dy = was.top - now.top
      if (Math.abs(dy) > 1) {
        nc.el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }], {
          duration: 260,
          easing: 'cubic-bezier(.2,.8,.2,1)'
        })
      }
    }
  }
}

/** @param {any} el */
function nextLive(el) {
  let n = el.nextSibling
  while (n && n.__leaving) n = n.nextSibling
  return n
}

/** @param {any} parent @param {VNode} v */
function removeNode(parent, v) {
  const el = v.el
  if (!el || el.parentNode !== parent) return
  if (v.props && typeof v.props.leave === 'string' && el.nodeType === 1) {
    // Named leave animation (e.g. a page sliding out): play the CSS class, then remove.
    el.__leaving = true
    el.style.pointerEvents = 'none'
    el.classList.add(v.props.leave)
    const done = () => el.parentNode && el.parentNode.removeChild(el)
    el.addEventListener('animationend', done, { once: true })
    setTimeout(done, 450)
    return
  }
  if (v.props && v.props.leave && el.nodeType === 1 && typeof el.animate === 'function') {
    el.__leaving = true
    const height = el.offsetHeight
    el.style.overflow = 'hidden'
    el.style.pointerEvents = 'none'
    const anim = el.animate(
      [
        { height: `${height}px`, opacity: 1 },
        { height: '0px', opacity: 0, paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px' }
      ],
      { duration: 200, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' }
    )
    const done = () => el.parentNode && el.parentNode.removeChild(el)
    anim.onfinish = done
    setTimeout(done, 400)
    return
  }
  parent.removeChild(el)
}

/**
 * @param {any} el
 * @param {Record<string, any>} oldP
 * @param {Record<string, any>} newP
 * @param {boolean} isSvg
 */
function setProps(el, oldP, newP, isSvg) {
  for (const k in oldP) {
    if (SKIP_PROPS.has(k) || k in newP) continue
    removeProp(el, k, oldP[k], isSvg)
  }
  for (const k in newP) {
    if (SKIP_PROPS.has(k)) continue
    const val = newP[k]
    if (k === 'value') {
      // Never fight the user: a focused field keeps what they are typing, unless the app itself
      // changed the value (e.g. clearing the composer after sending).
      const next = String(val ?? '')
      const focused = el === document.activeElement
      if (el.value !== next && (!focused || String(oldP.value ?? '') !== next)) el.value = next
      continue
    }
    if (oldP[k] === val && k !== 'checked') continue
    if (k === 'class' || k === 'className') {
      const next = cx(val)
      if (isSvg) el.setAttribute('class', next)
      else el.className = next
    } else if (k === 'style') {
      setStyle(el, oldP.style, val)
    } else if (k.startsWith('on') && (typeof val === 'function' || typeof oldP[k] === 'function' || val == null)) {
      setHandler(el, k.slice(2).toLowerCase(), typeof val === 'function' ? val : undefined)
    } else if (BOOLEAN_PROPS.has(k) && !isSvg) {
      el[k] = Boolean(val)
    } else if (val === false || val === null || val === undefined) {
      el.removeAttribute(k)
    } else {
      el.setAttribute(k, val === true ? '' : String(val))
    }
  }
}

/** @param {any} el @param {string} k @param {any} val @param {boolean} isSvg */
function removeProp(el, k, val, isSvg) {
  if (k === 'class' || k === 'className') {
    if (isSvg) el.removeAttribute('class')
    else el.className = ''
  } else if (k === 'style') {
    setStyle(el, val, null)
  } else if (k.startsWith('on') && typeof val === 'function') {
    setHandler(el, k.slice(2).toLowerCase(), undefined)
  } else if (BOOLEAN_PROPS.has(k) && !isSvg) {
    el[k] = false
  } else {
    el.removeAttribute(k)
  }
}

/**
 * One real listener per event type; swapping or clearing the handler only updates the store, so
 * a handler that comes back never ends up registered twice.
 * @param {any} el @param {string} type @param {((e: Event) => void) | undefined} fn
 */
function setHandler(el, type, fn) {
  /** @type {Record<string, ((e: Event) => void) | undefined>} */
  const store = (el.__handlers = el.__handlers || {})
  /** @type {Set<string>} */
  const registered = (el.__registered = el.__registered || new Set())
  store[type] = fn
  if (fn && !registered.has(type)) {
    registered.add(type)
    el.addEventListener(type, (/** @type {Event} */ e) => store[type]?.(e))
  }
}

/** @param {any} el @param {any} prev @param {any} next */
function setStyle(el, prev, next) {
  if (typeof next === 'string') {
    el.setAttribute('style', next)
    return
  }
  /** @type {Record<string, any>} */
  const p = prev && typeof prev === 'object' ? prev : {}
  /** @type {Record<string, any>} */
  const n = next && typeof next === 'object' ? next : {}
  for (const k in p) if (!(k in n)) el.style.removeProperty(k.startsWith('--') ? k : toKebab(k))
  for (const k in n) {
    if (p[k] === n[k]) continue
    const name = k.startsWith('--') ? k : toKebab(k)
    if (n[k] === null || n[k] === undefined) el.style.removeProperty(name)
    else el.style.setProperty(name, String(n[k]))
  }
}

/** @param {string} s */
function toKebab(s) {
  return s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
}
