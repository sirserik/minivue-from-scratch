// Regression tests of the December 2026 audit. The earlier suites checked that
// each layer works; these check code as people really write it: arrow functions in
// @click, two keydown handlers, a store used by several pages, kebab-case props...
// Every test here failed before the audit.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  ref,
  reactive,
  watch,
  effect,
  readonly,
  shallowRef,
  markRaw,
} from '../packages/reactivity/index.js'
import { compile, compileToString } from '../packages/compiler/index.js'
import { createComponentSystem } from '../packages/runtime-core/component.js'
import {
  h,
  Fragment,
  createRenderer,
  createAppAPI,
  nextTick,
  onMounted,
  KeepAlive,
  Teleport,
  defineAsyncComponent,
} from '../packages/runtime-core/index.js'
import { createPinia, defineStore } from '../packages/store/index.js'
import { createRouter, createMemoryHistory } from '../packages/router/index.js'
import { renderToString } from '../packages/server-renderer/index.js'
import * as shared from '../packages/shared.js'
import { testOptions, createRoot, serialize } from './helpers/testHost.mjs'

const r = createRenderer(testOptions)
r.__installComponents((internals) => createComponentSystem(internals))
const createApp = createAppAPI(r.render)

// The body returns true when everything is right, otherwise what it got instead —
// that value then shows up in the assertion message.
function check(name, body) {
  test(name, async () => {
    const { warn, error } = console
    console.warn = console.error = () => {}
    let result
    try {
      result = await body()
    } finally {
      console.warn = warn
      console.error = error
    }
    assert.deepEqual(result, true)
  })
}

const flush = () => new Promise((r) => setTimeout(r, 5))
const mount = (C, p) => {
  const root = createRoot()
  const app = createApp(C, p)
  app.mount(root)
  return { root, app, html: () => serialize(root) }
}
const find = (node, tag) => {
  if (node.tag === tag) return node
  for (const c of node.children || []) {
    const f = find(c, tag)
    if (f) return f
  }
}

check('effect keeps deps after push()', () => {
  const a = reactive([])
  let c = 0
  effect(() => {
    a.length
    c++
  })
  a.push(1)
  a.push(2)
  a.push(3)
  return c === 4 || c
})

check('readonly(ref) tracked', () => {
  const a = ref(1)
  const ro = readonly(a)
  let s
  effect(() => {
    s = ro.value
  })
  a.value = 2
  return s === 2 || s
})

check('ref(proxy) same value no trigger', () => {
  const p = reactive({})
  const a = ref(p)
  let c = 0
  effect(() => {
    a.value
    c++
  })
  a.value = p
  return c === 1 || c
})

check('reactive Set has(proxy)', () => {
  const s = reactive(new Set())
  const o = reactive({})
  s.add(o)
  return s.has(o) && s.delete(o)
})

check('mutually recursive effects terminate', () => {
  const a = ref(0),
    b = ref(0)
  effect(() => {
    b.value
    a.value++
  })
  effect(() => {
    a.value
    b.value++
  })
  return true
})

check('sync watch reentrancy oldValue', () => {
  const x = ref(0)
  const l = []
  watch(
    x,
    (v, o) => {
      l.push([v, o])
      if (v < 3) x.value++
    },
    { flush: 'sync' },
  )
  x.value = 1
  x.value = 1
  const s = JSON.stringify(l)
  return s === '[[1,0],[2,1],[3,2],[1,3],[2,1],[3,2]]' || s
})

check('throwing watcher does not kill others', async () => {
  const x = ref(0)
  let hit = 0
  watch(x, () => {
    throw new Error('w')
  })
  watch(x, () => hit++)
  x.value++
  await flush()
  return hit === 1 || hit
})

check('nextTick waits for DOM via watcher', async () => {
  const a = ref(0),
    b = ref(0)
  watch(a, (v) => (b.value = v))
  const m = mount({ setup: () => () => h('p', String(b.value)) })
  a.value = 7
  await nextTick()
  return m.html() === '<p>7</p>' || m.html()
})

check('watch(readonly(reactive))', async () => {
  const s = reactive({ a: 1 })
  let c = 0
  watch(readonly(s), () => c++)
  s.a = 2
  await flush()
  return c === 1 || c
})

check('traverse skips markRaw', async () => {
  let touched = false
  const raw = markRaw({
    get x() {
      touched = true
      return 1
    },
  })
  const s = reactive({ raw })
  watch(s, () => {})
  return !touched
})

check('setup returns reactive()', async () => {
  const m = mount({
    setup() {
      return reactive({ n: 0 })
    },
    template: '<b @click="n++">{{ n }}</b>',
  })
  find(m.root, 'b').events.click({})
  await flush()
  return m.html() === '<b>1</b>' || m.html()
})

check('child setup read not tracked by parent', async () => {
  const x = ref(0)
  let c = 0
  const Ch = {
    setup() {
      x.value
      return () => h('i')
    },
  }
  mount({
    setup: () => () => {
      c++
      return h('div', [h(Ch)])
    },
  })
  x.value++
  await flush()
  return c === 1 || c
})

check('child onMounted emit updates parent', async () => {
  const Ch = {
    setup(_, { emit }) {
      onMounted(() => emit('ready'))
      return () => h('i')
    },
  }
  const m = mount({
    setup() {
      const n = ref(0)
      return () => h('div', [String(n.value), h(Ch, { onReady: () => n.value++ })])
    },
  })
  await flush()
  return m.html() === '<div>1<i></i></div>' || m.html()
})

check('directive mounted mutates state', async () => {
  const m = mount({
    directives: {
      m: {
        mounted(el, b) {
          b.value()
        },
      },
    },
    setup() {
      const n = ref(0)
      return {
        n,
        f: () => {
          n.value = 5
        },
      }
    },
    template: '<b v-m="f">{{ n }}</b>',
  })
  await flush()
  return m.html() === '<b>5</b>' || m.html()
})

check('anchor after nested component root swap', async () => {
  const sw = ref(true),
    list = ref(false)
  const Inner = { setup: () => () => (sw.value ? h('i') : h('b')) }
  const Outer = { setup: () => () => h(Inner) }
  const m = mount({
    setup: () => () =>
      h('div', [...(list.value ? [h('u', { key: 1 })] : []), h(Outer, { key: 2 })]),
  })
  sw.value = false
  await flush()
  list.value = true
  await flush()
  return m.html() === '<div><u></u><b></b></div>' || m.html()
})

check('root swap while deactivated stays hidden', async () => {
  const tab = shallowRef(null),
    sw = ref(true)
  const A = { setup: () => () => (sw.value ? h('i', 'A1') : h('b', 'A2')) }
  const B = { setup: () => () => h('u', 'B') }
  tab.value = A
  const m = mount({
    setup: () => () => h('div', [h(KeepAlive, null, { default: () => [h(tab.value)] })]),
  })
  tab.value = B
  await flush()
  sw.value = false
  await flush()
  const x = m.html()
  tab.value = A
  await flush()
  const y = m.html()
  return (x === '<div><u>B</u></div>' && y === '<div><b>A2</b></div>') || [x, y]
})

check('h(tag,props,vnode)', () => {
  const m = mount({ render: () => h('div', {}, h('i')) })
  return m.html() === '<div><i></i></div>' || m.html()
})

check('h(Fragment,null,"text")', () => {
  const m = mount({ render: () => h(Fragment, null, 'x') })
  return m.html() === 'x' || m.html()
})

check('Teleport string child', () => {
  const tg = createRoot()
  mount({ render: () => h(Teleport, { to: tg }, 'x') })
  return serialize(tg) === 'x' || serialize(tg)
})

check('number -> empty children', () => {
  const root = createRoot()
  r.render(h('p', null, 5), root)
  r.render(h('p', null, null), root)
  return serialize(root) === '<p></p>' || serialize(root)
})

check('root key change remounts', async () => {
  let c = 0
  const k = ref(1)
  const C = {
    setup() {
      c++
      return () => h('i')
    },
  }
  mount({ setup: () => () => h(C, { key: k.value }) })
  k.value = 2
  await flush()
  return c === 2 || c
})

check('same slot vnode rendered twice updates both', async () => {
  const x = ref('a')
  const C = { render: (c) => h('div', [...c.$slots.default(), ...c.$slots.default()]) }
  const m = mount({ setup: () => () => h(C, null, [h('i', x.value)]) })
  x.value = 'b'
  await flush()
  return m.html() === '<div><i>b</i><i>b</i></div>' || m.html()
})

check('functional component', () => {
  const F = (p) => h('b', p.msg)
  const m = mount({ render: () => h('div', [h(F, { msg: 'hi' })]) })
  return m.html() === '<div><b>hi</b></div>' || m.html()
})

check('Boolean prop casting', () => {
  let g
  const C = {
    props: { disabled: Boolean, x: Boolean },
    setup(p) {
      g = [p.disabled, p.x]
      return () => h('i')
    },
  }
  mount({ components: { C }, template: '<C disabled />' })
  return JSON.stringify(g) === '[true,false]' || g
})

check('kebab-case prop', () => {
  let g
  const C = {
    props: ['userName'],
    setup(p) {
      g = p.userName
      return () => h('i')
    },
  }
  mount({ components: { C }, template: '<C user-name="Al" />' })
  return g === 'Al' || String(g)
})

check('undefined -> default', () => {
  let g
  const C = {
    props: { s: { default: 3 } },
    setup(p) {
      g = p.s
      return () => h('i')
    },
  }
  mount({ render: () => h(C, { s: undefined }) })
  return g === 3 || String(g)
})

check('default factory stable across updates', async () => {
  let c = 0
  const x = ref(0)
  const C = {
    props: { l: { default: () => [] } },
    setup(p) {
      watch(
        () => p.l,
        () => c++,
      )
      return () => h('i')
    },
  }
  mount({
    setup: () => () => {
      x.value
      return h('div', [h(C)])
    },
  })
  x.value++
  await flush()
  x.value++
  await flush()
  return c === 0 || c
})

check('props shallow: raw object identity kept', () => {
  let g
  const o = { a: 1 }
  const C = {
    props: ['o'],
    setup(p) {
      g = p.o === o
      return () => h('i')
    },
  }
  mount({ render: () => h(C, { o }) })
  return g
})

check('readonly prop stays readonly after update', async () => {
  const x = ref(0)
  let P
  const a = [readonly({ v: 1 }), readonly({ v: 2 })]
  const C = {
    props: ['o'],
    setup(p) {
      P = p
      return () => h('i', String(p.o.v))
    },
  }
  mount({ setup: () => () => h('div', [h(C, { o: a[x.value] })]) })
  x.value = 1
  await flush()
  P.o.v = 9
  return P.o.v === 2 || P.o.v
})

check('emits option prevents double fire', () => {
  let c = 0
  const C = {
    emits: ['click'],
    setup(_, { emit }) {
      return () => h('b', { onClick: () => emit('click') })
    },
  }
  const m = mount({ render: () => h(C, { onClick: () => c++ }) })
  find(m.root, 'b').events.click({})
  return c === 1 || c
})

check('attrs fall through component root', () => {
  const A = { render: () => h('b') }
  const B = { render: () => h(A) }
  const m = mount({ render: () => h(B, { class: 'x' }) })
  return m.html() === '<b class="x"></b>' || m.html()
})

check('PascalCase component as kebab tag', () => {
  const m = mount({ components: { MyBtn: { render: () => h('b') } }, template: '<my-btn />' })
  return m.html() === '<b></b>' || m.html()
})

check('async component gets props & slots', async () => {
  const C = defineAsyncComponent(() =>
    Promise.resolve({ props: ['m'], render: (c) => h('b', [c.m, ...c.$slots.default()]) }),
  )
  const m = mount({ render: () => h('div', [h(C, { m: 'M' }, [h('i')])]) })
  await flush()
  return m.html() === '<div><b>M<i></i></b></div>' || m.html()
})

check('state named h', () => {
  const m = mount({ setup: () => ({ h: 12 }), template: '<p>{{ h }}</p>' })
  return m.html() === '<p>12</p>' || m.html()
})

check('v-for alias h', () => {
  const m = mount({
    setup: () => ({ a: [1, 2] }),
    template: '<p><i v-for="h in a">{{ h }}</i></p>',
  })
  return m.html() === '<p><i>1</i><i>2</i></p>' || m.html()
})
const click = (tpl, st, ev = {}, name = 'click') => {
  const m = mount({ setup: () => st, template: tpl })
  const e = find(m.root, 'b').events[name]
  ;(Array.isArray(e) ? e : [e]).forEach((f) => f(ev))
  return m
}

check('@click arrow fn', () => {
  let c = 0
  click('<b @click="() => f()"/>', { f: () => c++ })
  return c === 1 || c
})

check('@click multi statement', () => {
  let c = 0
  click('<b @click="f(); f()"/>', { f: () => c++ })
  return c === 2 || c
})

check('@click.prevent without value', () => {
  let c = 0
  click('<b @click.prevent />', {}, { preventDefault: () => c++ })
  return c === 1 || c
})

check('two keydown handlers', () => {
  let s = ''
  const st = { a: () => (s += 'a'), b: () => (s += 'b') }
  click('<b @keydown.enter="a" @keydown.esc="b"/>', st, { key: 'Enter' }, 'keydown')
  return s === 'a' || s
})

check('v-model + @input', () => {
  let c = 0
  const x = ref('')
  const m = mount({
    setup: () => ({ x, f: () => c++ }),
    template: '<input v-model="x" @input="f"/>',
  })
  const e = find(m.root, 'input').events.input
  ;(Array.isArray(e) ? e : [e]).forEach((f) => f({ target: { value: 'q' } }))
  return (c === 1 && x.value === 'q') || [c, x.value]
})

check('v-on object merges with @click', () => {
  let s = ''
  click('<b @click="a" v-on="{click:b}"/>', { a: () => (s += 'a'), b: () => (s += 'b') })
  return s === 'ab' || s
})

check('@click.right', () => {
  let c = 0
  const m = mount({ setup: () => ({ f: () => c++ }), template: '<b @click.right="f"/>' })
  const ev = find(m.root, 'b').events
  ;(ev.contextmenu || ev.click)({ button: 2 })
  return c === 1 || c
})

check('@keydown.ctrl.s ignores plain s / a', () => {
  let c = 0
  click('<b @keydown.ctrl.s="f"/>', { f: () => c++ }, { key: 'a' }, 'keydown')
  return c === 0 || c
})

check('.self before .stop order', () => {
  let c = 0
  click(
    '<b @click.self.stop="f"/>',
    { f() {} },
    { target: 1, currentTarget: 2, stopPropagation: () => c++ },
  )
  return c === 0 || c
})

check('v-model.number empty field', () => {
  const x = ref(5)
  const m = mount({ setup: () => ({ x }), template: '<input v-model.number="x"/>' })
  find(m.root, 'input').events.input({ target: { value: '' } })
  return x.value === '' || x.value
})

check('v-model:title on component', () => {
  let g
  const C = {
    props: ['title'],
    setup(p, { emit }) {
      g = p.title
      return () => h('i')
    },
  }
  mount({ components: { C }, setup: () => ({ t: 'T' }), template: '<C v-model:title="t"/>' })
  return g === 'T' || String(g)
})

check('v-for over Map/Set', () => {
  const m = mount({
    setup: () => ({ s: new Set([1, 2]) }),
    template: '<p><i v-for="x in s">{{ x }}</i></p>',
  })
  return m.html() === '<p><i>1</i><i>2</i></p>' || m.html()
})

check('<source> void tag', () => {
  compile('<video><source src="a"></video>')
  return true
})

check('newline between interpolations', () => {
  const m = mount({ setup: () => ({ a: 'x', b: 'y' }), template: '<p>{{ a }}\n {{ b }}</p>' })
  return m.html() === '<p>x y</p>' || m.html()
})

check('&constructor; entity', () => {
  const s = compileToString('<p>&constructor;</p>')
  return s.includes('"&constructor;"') || s
})

check('dynamic event @[ev]', () => {
  let c = 0
  const m = mount({ setup: () => ({ ev: 'click', f: () => c++ }), template: '<b @[ev]="f"/>' })
  const e = find(m.root, 'b').events.click
  if (!e) return 'no handler'
  e({})
  return c === 1
})

check('Intl in template', () => {
  const m = mount({ template: '<p>{{ new Intl.NumberFormat("en").format(1000) }}</p>' })
  return m.html() === '<p>1,000</p>' || m.html()
})
check('shared style url()', () => {
  const s = shared.styleToString('background:url(https://a.b/c;d)')
  return s === 'background:url(https://a.b/c;d)' || s
})
check('shared css var', () => {
  const s = shared.styleToString({ '--myVar': 1, color: undefined })
  return s === '--myVar:1' || s
})

check('aria false/true', () => {
  const s = renderToString(h('a', { 'aria-expanded': false, 'aria-hidden': true, disabled: false }))
  return s === '<a aria-expanded="false" aria-hidden="true"></a>' || s
})

check('Teleport no warn/crash', () => {
  let w = 0
  console.warn = () => w++
  const s = renderToString(h('p', [h(Teleport, { to: '#x' }, [h('i')])]))
  console.warn = () => {}
  return (s === '<p></p>' && w === 0) || [s, w]
})

check('store getter survives first component unmount', async () => {
  const p = createPinia()
  const use = defineStore('c', { state: () => ({ n: 1 }), getters: { d: (s) => s.n * 2 } })
  let st
  const C = {
    setup() {
      st = use()
      return () => h('i', String(st.d))
    },
  }
  const app = createApp(C)
  app.use(p)
  app.mount(createRoot())
  app.unmount()
  st.n = 5
  const a = st.d
  st.n = 6
  return (a === 10 && st.d === 12) || [a, st.d]
})

check('$patch deep merge', () => {
  const p = createPinia()
  const app = createApp({ render: () => null })
  app.use(p)
  const st = defineStore('z', { state: () => ({ u: { a: 1, b: 2 } }) })()
  st.$patch({ u: { a: 5 } })
  return st.u.b === 2 || JSON.stringify(st.u)
})
const mk = (routes, start = '/') => createRouter({ history: createMemoryHistory(start), routes })

check('matched component not proxied', () => {
  const C = {}
  const ro = mk([{ path: '/', component: C }])
  return ro.currentRoute.matched[0].component === C
})

check('cyrillic route after reload (encoded)', () => {
  const ro = mk([{ path: '/о-нас', component: {} }], encodeURI('/о-нас'))
  return ro.currentRoute.matched.length === 1
})

check('push("?q=1") keeps path', async () => {
  const ro = mk([{ path: '/a', component: {} }], '/a')
  await ro.push('?q=1')
  return ro.currentRoute.path === '/a' || ro.currentRoute.path
})

check('beforeEach returns remover', () => {
  const ro = mk([{ path: '/a', component: {} }])
  return typeof ro.beforeEach(() => {}) === 'function'
})

check('ctrl+click RouterLink is left to browser', async () => {
  const ro = mk([
    { path: '/', component: {} },
    { path: '/a', component: {} },
  ])
  const app = createApp({ template: '<RouterLink to="/a">x</RouterLink>' })
  app.use(ro)
  const root = createRoot()
  app.mount(root)
  let p = 0
  find(root, 'a').events.click({ ctrlKey: true, preventDefault: () => p++ })
  return p === 0 || p
})

check('a computed name of a compiler helper in setup() does not break rendering', () => {
  const m = mount({ setup: () => ({ _s: 1, x: 2 }), template: '<p>{{ x }}</p>' })
  return m.html() === '<p>2</p>' || m.html()
})
check('checkbox group: v-model on an array adds and removes values', () => {
  const x = ref(['a'])
  const m = mount({
    setup: () => ({ x }),
    template: '<input type="checkbox" value="b" v-model="x"/>',
  })
  const e = find(m.root, 'input').events.change
  e({ target: { checked: true } })
  const one = x.value.join()
  e({ target: { checked: false } })
  return (one === 'a,b' && x.value.join() === 'a') || [one, x.value]
})
check('a watcher that never settles is stopped instead of freezing the page', async () => {
  const x = ref(0)
  watch(x, () => x.value++)
  x.value++
  await flush()
  return x.value < 200 || x.value
})
check('a component that never settles is stopped instead of freezing the page', async () => {
  const x = ref(0)
  const { onUpdated } = await import('../packages/runtime-core/index.js')
  mount({
    setup() {
      onUpdated(() => x.value++)
      return () => h('i', String(x.value))
    },
  })
  x.value++
  await flush()
  return x.value < 200 || x.value
})
check('error in a component watcher reaches app.config.errorHandler', async () => {
  const x = ref(0)
  let got
  const app = createApp({
    setup() {
      watch(x, () => {
        throw new Error('w')
      })
      return () => h('i')
    },
  })
  app.config.errorHandler = (e) => (got = e.message)
  app.mount(createRoot())
  x.value++
  await flush()
  return got === 'w' || String(got)
})
check('@close.once on a component fires once', () => {
  let c = 0,
    em
  const C = {
    setup(_, { emit }) {
      em = emit
      return () => h('i')
    },
  }
  mount({ components: { C }, setup: () => ({ f: () => c++ }), template: '<C @close.once="f"/>' })
  em('close')
  em('close')
  return c === 1 || c
})
check('nested components get onActivated/onDeactivated too', async () => {
  const { onActivated, onDeactivated } = await import('../packages/runtime-core/index.js')
  const log = []
  const Deep = {
    setup() {
      onActivated(() => log.push('+'))
      onDeactivated(() => log.push('-'))
      return () => h('i')
    },
  }
  const A = { render: () => h('div', [h(Deep)]) },
    B = { render: () => h('b') }
  const tab = shallowRef(A)
  mount({ setup: () => () => h(KeepAlive, null, { default: () => [h(tab.value)] }) })
  tab.value = B
  await flush()
  tab.value = A
  await flush()
  return log.join('') === '+-+' || log.join('')
})
check('<slot> and <template> are a clear compile error', () => {
  for (const tpl of ['<div><slot/></div>', '<div><template v-if="a">x</template></div>']) {
    try {
      compile(tpl)
      return 'no error: ' + tpl
    } catch (e) {
      if (!/not supported/.test(e.message)) return e.message
    }
  }
  return true
})
check('SSR stops watchers created during rendering', async () => {
  const x = ref(0)
  let c = 0
  renderToString(
    h({
      setup() {
        watch(x, () => c++)
        return () => h('i')
      },
    }),
  )
  x.value++
  await flush()
  return c === 0 || c
})
check('hash links point at the hash', async () => {
  const { createWebHashHistory } = await import('../packages/router/index.js')
  const loc = { hash: '', href: 'http://x/' }
  globalThis.window = {
    location: loc,
    addEventListener() {},
    removeEventListener() {},
    history: {},
  }
  try {
    return createWebHashHistory().createHref('/a') === '#/a'
  } finally {
    delete globalThis.window
  }
})
