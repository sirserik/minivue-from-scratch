# Forms and Bindings

The core of the framework is done, but the first real form runs into three
annoyances. An input field has to be both read and written by hand. Classes want
to be toggled by condition, not glued together as a string. And an event handler
constantly needs `preventDefault` and a check for which key was pressed. Vue
covers this with three conveniences: `v-model`, object bindings for
`class`/`style`, and event modifiers. All three are layers on top of what already
exists, and they cost little to add.

Chapter code: `packages/shared.js` (class/style normalization), changes in
`packages/compiler/compile.js` (`v-model`, modifiers) and
`packages/runtime-dom/patchProp.js`. Tests — `test/forms.test.mjs`, demo —
`playground/08-forms.html`.

## class and style bindings

In layer 2, `class` could only be a string. An object ("class → is it on?") or an
array is more convenient:

```html
<span :class="{ active: isActive, done: isDone }" />
<span :class="['btn', isPrimary && 'btn-primary']" />
<div :style="{ color: 'red', fontSize: size + 'px' }" />
```

So that both the browser and SSR read every form the same way, we reduce it to a
canonical shape in `shared.js`. `normalizeClass` turns an object/array into a
string, `normalizeStyle` into an object, and `styleToString` into a string with
kebab-case properties:

```js
normalizeClass({ active: true, off: false })  // 'active'
normalizeClass(['a', false, 'b'])              // 'a b'
styleToString({ color: 'red', fontSize: '14px' }) // 'color:red;font-size:14px'
```

These helpers are called in two places: in the browser `patchProp` (when setting
`class`/`style` on a real element) and in the server-side `renderAttrs`. One piece
of logic for both paths. `fontSize` becomes `font-size` automatically, so a style
object can use the familiar JS property names.

## v-model: two-way binding

An input field is a two-way street: state should show up in the field, and the
user's input should update state. By hand that's two things at once:

```html
<input :value="name" @input="name = $event.target.value" />
```

`v-model` is sugar over exactly this pair. The compiler expands
`<input v-model="name">` into a value binding plus a handler. Look at the
implementation in `applyVModel`: it picks the property and the event based on the
field type, because fields differ:

- text `input` and `textarea` → `:value` + `@input`;
- `checkbox` → `:checked` + `@change` (and we read `$event.target.checked`);
- `radio` → `:checked` + `@change`, where "checked" means "the model equals *this*
  input's own value" — writing `:value` here, like the text codegen does, would
  clobber the value that identifies the button;
- `select` → `:value` + `@change`.

```js
// The value from the event, honoring the .trim / .number modifiers.
// Both may be present at once: trim first, then convert (like Vue).
let valueExpr = `$event.target.${field}`
if (mods.includes('trim')) valueExpr = `${valueExpr}.trim()`
if (mods.includes('number') || type === 'number') valueExpr = `_n(${valueExpr})`

directives.binds.push({ arg: prop, exp })
listen(event, `${exp} = ${valueExpr}`) // put our handler FIRST in the list
```

From there it goes down the normal props-generation path — no special node. The
modifiers are visible right in the excerpt: `.trim` and `.number` transform the
value read from the event, and `.lazy` (just above this excerpt) swaps the event
for `change` — sync on blur/Enter instead of every keystroke. The "input updates
state" test checks both sides: that state shows up in the field, and that input
changes it.

The `_n` helper is `parseFloat` that returns the original text when there's no number in
it. A plain `Number` lets us down here: `Number('')` is `0`, so erasing the number in a
field put a zero there. With `type="number"` you don't need the modifier, such a field
holds a number anyway.

`listen` puts our handler first. A field often has its own `@input` as well, a validity
check for instance, and by the time it runs the model must already hold the new value.

A separate case is a group of checkboxes sharing one array model:

```html
<input type="checkbox" value="red" v-model="colors" />
<input type="checkbox" value="blue" v-model="colors" />
```

Each one is checked if its `value` is in the array, and a click adds or removes it. Whether
the model is an array or a plain `true/false`, the compiler can't know, it only becomes
clear at run time. So it inserts calls to two helpers, `_checked` and `_toggle`, and they
look at the model.

A subtlety on the runtime side: for `value` and `checked`, `patchProp` writes to
the element property (`el.value`, `el.checked`), not the attribute. The attribute
only sets the initial value; an already-rendered field can be updated only through
the property — without this, `v-model` would get "stuck".

## Event modifiers

Handlers almost always start with boilerplate: "don't reload the page", "don't
bubble up", "only react to Enter". Vue moves these into modifiers after the event
name:

```html
<form @submit.prevent="save" />        <!-- $event.preventDefault() -->
<div @click.stop="onClick" />           <!-- $event.stopPropagation() -->
<input @keyup.enter="submit" />         <!-- only when Enter is pressed -->
```

The compiler parses `@submit.prevent` into an event plus a list of modifiers
(`parseEvent`), and `genHandler` builds a wrapper with the needed guards:

```js
function genHandler(on) {
  const exp = on.exp.trim()
  // .once/.capture/.passive live in the prop name, not in the handler body
  const mods = (on.modifiers || []).filter((m) => !OPTION_MODS.includes(m))
  const isPath = PATH_RE.test(exp)
  const isFunction = isPath || FUNCTION_RE.test(exp)

  // … no modifiers — the short form from layer 4 …

  // With modifiers — an arrow function that starts with the checks.
  const guards = genGuards(on.event, mods)
  const call = isPath ? `${exp}($event)` : isFunction ? `(${exp})($event)` : exp
  return `$event => { ${guards} ${call} }`
}

function genGuards(event, mods) {
  const isKeyboard = /^key(?:up|down|press)$/.test(event)
  const keys = []
  let code = ''
  for (const m of mods) {
    if (m === 'stop') code += '$event.stopPropagation();'
    else if (m === 'prevent') code += '$event.preventDefault();'
    else if (m === 'self') code += 'if($event.target!==$event.currentTarget)return;'
    else if (SYSTEM_MODS.includes(m)) code += `if(!$event.${m}Key)return;` // ctrl, shift…
    // … .exact and the mouse buttons .left/.middle/.right …
    else keys.push(m) // the rest are key names
  }
  // The key check goes first: for other keys nothing at all should happen.
  return isKeyboard && keys.length
    ? `if(!_key($event,${JSON.stringify(keys)}))return;${code}`
    : code
}
```

The checks go in the order you wrote the modifiers, and the order matters.
`@click.self.stop` first looks whether the click is its own and stops only those.
`@click.stop.self` stops everybody's.

There may be nothing after the modifiers: `@submit.prevent` without a value is a handler
made of checks alone.

Key modifiers (`.enter`, `.esc`, `.up`, and others) are checked through the `_key`
helper, which maps a modifier name to an `event.key` value (`enter` → `'Enter'`). Names
that aren't in the table are compared with `event.key` itself, so `.s`, `.f1` and
`.page-down` work as well.
The tests check both the generated code and the behavior: `@click.prevent` really
does call `preventDefault`, and `@keyup.enter` fires only on Enter.

Three modifiers stand apart. `.once`, `.capture` and `.passive` are not checks
inside the handler — they are options of `addEventListener` itself. The compiler
encodes them as suffixes on the prop name (`@click.once` → `onClickOnce`, see
`genProps`), and on the DOM side `patchProp` peels the suffixes back off into
listener options. That is why `genHandler` filters them out (`OPTION_MODS`) before
building its guards.

The "no modifiers" path stays as it was — a short reference `(inc)` or
`$event => (count++)`. The wrapper appears only where there are modifiers.

### A gotcha: two handlers of one event

```html
<input @keydown.enter="save" @keydown.esc="cancel" />
```

In the markup these are two attributes, but in `props` they're one key, `onKeydown`. The
first version wrote it into the object twice, and of two equal keys JavaScript keeps the
last: Esc worked, Enter was silent. `v-model` next to your own `@input` had the same
trouble. Now `genProps` groups handlers by event name, and if there are several, hands them
to the `_mh` helper (`mergeHandlers`), which makes one function out of them.

## What we simplified

Real Vue supports more: `v-model` on a multiple `select`, a dynamic `:type` (it needs a
runtime directive — our compiler picks the field type only from a static `type`),
checkboxes with `true-value`/`false-value` and a `Set` as the model, a pause while an
East Asian character is being composed. We took the most common cases — text fields,
checkboxes, radio and select, object/array `class`/`style`, `.stop`/`.prevent`/`.self`,
keys and mouse buttons, the value modifiers
`.lazy`/`.trim`/`.number`, and the listener options `.once`/`.capture`/`.passive`.
That's enough to build a full-fledged form, and the principle behind the rest is
exactly the same. `v-model` on your own components arrives in the directives
chapter.

## Check yourself

```bash
npm test        # among others — 11 tests for forms and bindings
npm run serve   # http://localhost:5173/playground/08-forms.html
```

The demo has a form with a text field, a `select`, and a checkbox on `v-model`, a
badge whose class is toggled by a `:class` object, and submission via
`@submit.prevent` and `@keyup.enter`. The "live state" under the form always
matches the fields — that's two-way binding in action.
