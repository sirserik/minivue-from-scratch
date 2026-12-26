// ============================================================================
//  shared.js — small utilities shared by the runtime, compiler, and SSR
// ----------------------------------------------------------------------------
//  In templates, class and style are convenient to specify not only as a
//  string, but also as an object or an array:
//
//    :class="{ active: isActive, done: isDone }"   // toggle classes by condition
//    :class="['btn', isPrimary && 'btn-primary']"  // list
//    :style="{ color: 'red', fontSize: size + 'px' }"
//
//  So that both the browser and SSR understand any of these forms the same way,
//  we normalize them to a canonical form here.
// ============================================================================

/**
 * Normalize a class value (string, array, or object) to a string like 'a b c'.
 * @param {string|Array|object} value - Class binding value.
 * @returns {string} Space-separated class string.
 */
export function normalizeClass(value) {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) {
    // Array: normalize each item and join the non-empty ones.
    return value
      .map(normalizeClass)
      .filter(Boolean)
      .join(' ')
  }
  if (value && typeof value === 'object') {
    // Object { className: enabled? } — keep keys with a truthy value.
    return Object.keys(value)
      .filter((key) => value[key])
      .join(' ')
  }
  return ''
}

/**
 * Normalize a style value to an object { property: value }.
 * Arrays are merged; strings are parsed into an object.
 * @param {string|Array|object} value - Style binding value.
 * @returns {object} Style object.
 */
export function normalizeStyle(value) {
  if (Array.isArray(value)) {
    // Array of style objects — merge into one.
    const result = {}
    for (const item of value) Object.assign(result, normalizeStyle(item))
    return result
  }
  if (typeof value === 'string') {
    const result = {}
    // Split on ';' but not inside parentheses, and only on the FIRST ':' —
    // "background: url(data:image/png;base64,...)" is one single declaration.
    for (const decl of value.split(/;(?![^(]*\))/)) {
      const colon = decl.indexOf(':')
      if (colon < 1) continue
      const val = decl.slice(colon + 1).trim()
      if (val) result[decl.slice(0, colon).trim()] = val
    }
    return result
  }
  if (value && typeof value === 'object') return value
  return {}
}

/**
 * Serialize a style value to a string like 'color:red;font-size:14px'
 * (for the attribute and SSR); camelCase properties become kebab-case.
 * @param {string|Array|object} style - Style binding value.
 * @returns {string} Serialized style string.
 */
export function styleToString(style) {
  const obj = normalizeStyle(style)
  return Object.keys(obj)
    .filter((k) => obj[k] != null && obj[k] !== false) // { color: undefined } → nothing
    .map((k) => `${camelToKebab(k)}:${obj[k]}`)
    .join(';')
}

/**
 * Convert a camelCase string to kebab-case: fontSize → font-size. CSS variables
 * (--myColor) are case-sensitive names chosen by the user and stay untouched.
 * @param {string} str - camelCase string.
 * @returns {string} kebab-case string.
 */
export function camelToKebab(str) {
  if (str.startsWith('--')) return str
  return str.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
}

/**
 * The reverse: user-name → userName. In templates props, events and component
 * names are usually written in kebab-case, in JavaScript in camelCase.
 * @param {string} str - kebab-case string.
 * @returns {string} camelCase string.
 */
export function camelize(str) {
  return str.replace(/-(\w)/g, (_, c) => c.toUpperCase())
}

/**
 * Combine two event handlers into one that calls both, in order. Needed wherever
 * two sources give the same event: a component's own onClick plus the parent's,
 * v-model plus @input, v-on="obj" plus @click.
 * @param {...Function} handlers - Handlers; empty ones are skipped.
 * @returns {Function|undefined} A single handler.
 */
export function mergeHandlers(...handlers) {
  const list = handlers.filter((handler) => typeof handler === 'function')
  if (list.length < 2) return list[0]
  return (...args) => list.forEach((handler) => handler(...args))
}

// HTML tags with no content and no closing tag. The parser and the SSR renderer
// must agree on this list, so it lives here.
export const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
])

// Attributes where mere PRESENCE means "yes": <input disabled>. Even
// disabled="false" switches the input off.
const BOOLEAN_ATTRS = new Set([
  'allowfullscreen', 'async', 'autofocus', 'autoplay', 'checked', 'controls',
  'default', 'defer', 'disabled', 'formnovalidate', 'hidden', 'inert', 'ismap',
  'itemscope', 'loop', 'multiple', 'muted', 'nomodule', 'novalidate', 'open',
  'playsinline', 'readonly', 'required', 'reversed', 'selected',
])

/**
 * What should be written into an HTML attribute for this value? Used by both the
 * browser patchProp and SSR, so the two cannot disagree.
 *   boolean attribute: truthy or '' → present (''), anything else → absent;
 *   any other: null/undefined → absent, the rest → a string. That includes
 *   false: aria-expanded="false" and a missing aria-expanded differ in meaning.
 * @param {string} name - Attribute name.
 * @param {*} value - Value from the vnode's props.
 * @returns {string|null} Attribute text, or null when it must be removed.
 */
export function attrToString(name, value) {
  if (BOOLEAN_ATTRS.has(name.toLowerCase())) return value || value === '' ? '' : null
  return value == null ? null : String(value)
}
