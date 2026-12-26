// Checks that only make sense in a real browser: the fake hosts of the Node tests
// know nothing about <select>, SVG namespaces, listener options or CSS priorities.
//
// Run:  npm run e2e:dom      (needs Google Chrome; starts its own server)
import { spawn } from 'node:child_process'
import { chromium } from 'playwright'

const PORT = process.env.PORT || 5199
const server = spawn(process.execPath, ['scripts/serve.js'], { env: { ...process.env, PORT } })
await new Promise((resolve) => server.stdout.once('data', resolve))

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage()
const pageErrors = []
page.on('pageerror', (e) => pageErrors.push(e.message))

try {
  await page.goto(`http://localhost:${PORT}/test/browser/dom.html`)
  const results = await page.evaluate(async () => {
    const V = await import('/packages/minivue.js')
    const { createApp, ref, nextTick, h, hydrate } = V
    const root = document.querySelector('#app')
    const $ = (s) => root.querySelector(s)
    const out = []
    const check = (name, got, want) =>
      out.push({ name, ok: JSON.stringify(got) === JSON.stringify(want), got })
    let app
    const mount = (template, state = {}, extra = {}) => {
      if (app) app.unmount()
      app = createApp({ setup: () => state, template, ...extra })
      app.mount(root)
    }

    mount('<b>x</b>')
    check('mount() clears the placeholder', root.textContent, 'x')

    const lang = ref('kk')
    const list = ref(['ru', 'kk'])
    mount('<select v-model="lang"><option v-for="l in list" :value="l">{{ l }}</option></select>', { lang, list })
    check('select shows the model right after mounting', $('select').value, 'kk')
    list.value = ['en', 'ru', 'kk', 'de']
    await nextTick()
    check('select keeps the model after its options changed', $('select').value, 'kk')

    mount('<input type="range" min="0" max="500" :value="300">')
    check('range value is not clipped by a late max', $('input').value, '300')

    const n = ref(0)
    mount('<button @click.once="n++">{{ n }}</button>', { n })
    $('button').click()
    await nextTick()
    $('button').click()
    await nextTick()
    check('.once survives re-rendering', n.value, 1)

    mount('<svg class="ic" viewBox="0 0 10 10"><path :class="{ on: true }" d="M0 0L9 9"/></svg>')
    check('svg children are real SVG', $('path') instanceof SVGPathElement, true)
    check('class works on svg', $('path').getAttribute('class'), 'on')

    mount('<p style="color: red !important; background: url(data:image/png;base64,AA)">x</p>')
    check('!important', $('p').style.getPropertyPriority('color'), 'important')
    check('url() with ; and :', $('p').style.backgroundImage, 'url("data:image/png;base64,AA")')

    const open = ref(false)
    mount('<a :aria-expanded="open" :hidden="open">x</a>', { open })
    check('aria-expanded="false"', $('a').getAttribute('aria-expanded'), 'false')
    check('hidden is absent', $('a').hasAttribute('hidden'), false)
    open.value = true
    await nextTick()
    check('aria-expanded="true"', $('a').getAttribute('aria-expanded'), 'true')

    const picked = ref(['b'])
    mount(
      '<div><input v-for="x in all" type="checkbox" :value="x" v-model="picked"></div>',
      { all: ['a', 'b'], picked },
    )
    $('input').click()
    await nextTick()
    check('checkbox group', picked.value, ['b', 'a'])

    const age = ref(5)
    mount('<input type="number" v-model="age">', { age })
    $('input').value = ''
    $('input').dispatchEvent(new Event('input'))
    await nextTick()
    check('a number field can be cleared', [$('input').value, age.value], ['', ''])

    let log = ''
    mount('<input @keydown.enter="a" @keydown.esc="b">', { a: () => (log += 'a'), b: () => (log += 'b') })
    for (const key of ['Enter', 'Escape', 'x']) $('input').dispatchEvent(new KeyboardEvent('keydown', { key }))
    check('two handlers of one event', log, 'ab')

    const clicked = ref(0)
    mount('<b @click.right.prevent="clicked++">x</b>', { clicked })
    $('b').dispatchEvent(new MouseEvent('contextmenu', { button: 2 }))
    check('@click.right', clicked.value, 1)

    const target = document.querySelector('#hydrate')
    const p = target.querySelector('p')
    let focused = false
    const App = {
      setup: () => ({}),
      directives: { mark: { mounted: () => (focused = true) } },
      template: '<p v-mark>Hi</p><input value="client">',
    }
    hydrate(h(App), target)
    check('hydration adopts nodes', target.querySelector('p') === p, true)
    check('hydration removes extra server nodes', target.querySelector('i'), null)
    check('hydration runs directive hooks', focused, true)
    check('hydration sets the client value', target.querySelector('input').value, 'client')
    return out
  })

  for (const { name, ok, got } of results) {
    console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — got ' + JSON.stringify(got)}`)
    if (!ok) process.exitCode = 1
  }
  for (const message of pageErrors) {
    console.log('  ✗ page error: ' + message)
    process.exitCode = 1
  }
} finally {
  await browser.close()
  server.kill()
}
