// ============================================================================
//  patchProp.js — how to apply a single prop to a real element
// ----------------------------------------------------------------------------
//  The renderer calls patchProp(el, key, prevValue, nextValue) for each prop.
//  "Props" come in very different flavors: plain attributes (id, class), event
//  handlers (onClick), styles (style), boolean values. Here we decide how
//  exactly to apply each of them to the DOM.
// ============================================================================

import { normalizeClass, normalizeStyle, camelToKebab, attrToString } from '../shared.js'

/**
 * Apply a single prop to a real DOM element, dispatching by prop kind
 * (class, style, event handler, or plain attribute).
 * @param {Element} el - Target DOM element.
 * @param {string} key - Prop name (e.g. 'class', 'style', 'onClick', 'id').
 * @param {*} prevValue - Previous value, used to remove the old event/style.
 * @param {*} nextValue - New value to apply.
 */
export function patchProp(el, key, prevValue, nextValue) {
  if (key === 'class') {
    // class may arrive as a string, array, or object — coerce to a string.
    // (SVG elements have a read-only className, for them only the attribute works.)
    const text = normalizeClass(nextValue)
    if (el.namespaceURI === 'http://www.w3.org/2000/svg') el.setAttribute('class', text)
    else el.className = text
  } else if (key === 'style') {
    patchStyle(el, prevValue, nextValue)
  } else if (isEventKey(key)) {
    // onClick, onInput, etc. — these are event handlers.
    patchEvent(el, key, nextValue)
  } else {
    patchAttr(el, key, nextValue)
  }
}

// Event-handler key: starts with 'on' followed by an uppercase letter (onClick).
function isEventKey(key) {
  return /^on[A-Z]/.test(key)
}

// onClick → { name: 'click', options: {} }. Strip 'on' and lowercase the rest.
// The compiler encodes the .once/.capture/.passive event modifiers as SUFFIXES
// on the prop name (@click.once → onClickOnce), because they are not guards
// inside the handler — they are options of addEventListener itself. Here we
// peel them back off. (Coordinated with genProps in packages/compiler.)
function parseEventKey(key) {
  let name = key.slice(2)
  const options = {}
  let found = true
  while (found) {
    found = false
    for (const opt of ['Once', 'Capture', 'Passive']) {
      if (name.endsWith(opt)) {
        options[opt.toLowerCase()] = true
        name = name.slice(0, -opt.length)
        found = true
      }
    }
  }
  return { name: name.toLowerCase(), options }
}

// An inline handler (@click="n++") is a NEW function on every render. Swapping
// listeners each time is slow, and with .once it is simply wrong: a fresh
// listener would fire again after the first click. So the browser gets one
// permanent function, the invoker, and an update only changes what it calls.
function patchEvent(el, key, nextValue) {
  const invokers = el._invokers || (el._invokers = {})
  const existing = invokers[key]
  if (nextValue && existing) {
    existing.value = nextValue
    return
  }
  const { name, options } = parseEventKey(key)
  if (nextValue) {
    const invoker = (event) => invoker.value(event)
    invoker.value = nextValue
    invokers[key] = invoker
    el.addEventListener(name, invoker, options)
  } else if (existing) {
    // `capture` must be passed on removal too — the browser treats the same
    // handler with and without capture as two different listeners.
    el.removeEventListener(name, existing, options)
    delete invokers[key]
  }
}

function patchStyle(el, prev, next) {
  const nextObj = normalizeStyle(next)
  const prevObj = normalizeStyle(prev)
  // Set/update the new style properties (kebab-case via setProperty).
  for (const name in nextObj) {
    // setProperty silently ignores "red !important": the priority is a separate
    // argument there.
    const raw = nextObj[name]
    const value = raw == null || raw === false ? '' : String(raw) // '' clears it
    const important = /\s*!important\s*$/.test(value)
    el.style.setProperty(
      camelToKebab(name),
      value.replace(/\s*!important\s*$/, ''),
      important ? 'important' : '',
    )
  }
  // Remove the ones that existed before but are now gone.
  for (const name in prevObj) {
    if (nextObj[name] == null) el.style.removeProperty(camelToKebab(name))
  }
}

function patchAttr(el, key, nextValue) {
  // For value/checked on input fields we write to the PROPERTY directly,
  // otherwise the browser won't update an already-rendered field (the attribute
  // only sets the initial value).
  if ((key === 'value' || key === 'checked') && key in el) {
    el[key] = key === 'checked' ? !!nextValue : nextValue == null ? '' : nextValue
    return
  }
  const text = attrToString(key, nextValue)
  if (text === null) el.removeAttribute(key)
  else el.setAttribute(key, text)
}
