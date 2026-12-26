# The Virtual DOM and the Renderer

In the last chapter, reactivity updated `document.title` — a single line. A real
interface is a tree of hundreds of elements, and rebuilding it whole on every
change is too expensive: the browser stutters, input fields lose focus, scroll
position jumps. We need a way to touch only what actually changed. That's the
renderer's job, and the **virtual DOM** is what makes it possible.

The code for this chapter lives in `packages/runtime-core/` (the
platform-independent core) and `packages/runtime-dom/` (the browser binding).
Tests are in `test/renderer.test.mjs`, and the demo is `playground/02-vdom.html`.

## The idea: describe first, compare second

Touching the page directly (`document.createElement`, `el.appendChild`) is slow
and verbose. So we take a smarter route. First we describe what the interface
should look like, using plain objects. Such a description object is called a
**VNode** (virtual node). Then we hand that description to the renderer, and it
figures out which real operations on the page are needed.

The payoff: when the data changes, we build a new description and place it next
to the old one. The renderer compares the two descriptions (this is called a
**diff**) and applies only the difference to the real page. No "tear it all down
and repaint."

## VNode: a node as an object

A single VNode looks like this:

```js
{
  type,     // 'div' (tag), or Text, Fragment, or a component
  props,    // { id, class, onClick, ... }
  children, // a string, an array of child VNodes, or null
  key,      // key for matching items in lists (more on this below)
  el,       // reference to the real node — the renderer sets it on mount
}
```

`Text` and `Fragment` are special marker types (`Symbol`) with no tag. `Text` is
just text. `Fragment` is a group of nodes without a shared wrapper (for when you
need to return several elements without wrapping them in an extra `<div>`). In the
renderer a fragment is bracketed by two invisible empty text nodes — a start anchor
(stored in `vnode.el`) and an end anchor (`vnode.anchor`) — so the diff always has
real nodes to point at: siblings insert before the start anchor, and the fragment's
own children live strictly between the two.

Writing these objects by hand is awkward, so there's a function `h` (from
"hyperscript"):

```js
h('div', { id: 'app' }, 'hello')
h('ul', [ h('li', 'one'), h('li', 'two') ])
```

`h` can tell whether you passed `props` or went straight to children, and either
way it assembles a correct VNode. `h` is exactly what our template compiler will
call in layer 4 — so `<div>{{ x }}</div>` ends up becoming a call to `h`.

## The renderer doesn't know about the browser

The key architectural decision is that the renderer isn't tied to the DOM. It
receives every operation on real nodes from the outside, through an `options`
object (we call it `nodeOps`): "create an element," "insert," "remove," "change
text." The diff algorithm itself is independent of them.

```js
export function createRenderer(options) {
  const {
    createElement: hostCreateElement,
    // ...
    insert: hostInsert,
    remove: hostRemove,
    patchProp: hostPatchProp,
    // ...
  } = options
  // ... all of the diff lives inside ...
  return { render, hydrate, createRenderer, patch, __installComponents }
}
```

Besides `render`, the returned object carries `hydrate` and a couple of service
hooks — they belong to later layers (7 and 3); ignore them for now.

Why this abstraction? Because the same renderer then works anywhere. For the
browser, the operations come from `runtime-dom` (files `nodeOps.js` and
`patchProp.js`). For tests, an invented in-memory tree
(`test/helpers/testHost.mjs`), where we exercise the diff without any browser. One
algorithm, two environments, and a third can be added without touching the diff. Real
Vue is built the same way. (The server in layer 7 won't need a diff at all: it walks the
VNode tree once and glues a string out of it.)

## patch: compare old and new

The central function is `patch(n1, n2, container, anchor)`. It compares the old
node `n1` and the new node `n2`:

- `n1 === null` — the node appeared for the first time, so we **mount** it;
- the nodes differ in `type` or in `key` — we remove the old one and mount the new
  one from scratch. You can't turn a `div` into a `span`, and a different key says
  "this is another record, don't hand it the previous one's fields and focus";
- otherwise we **update in place**: the most common and
  cheapest path.

`anchor` is the node to insert before. It's what lets us land in the right spot
among siblings; `null` means "at the end."

From there `patch` branches by the new node's type: text, fragment, element, or
component. For an element appearing for the first time, `mountElement` runs:

```js
function mountElement(vnode, container, anchor) {
  const { type, props, children } = vnode
  const el = (vnode.el = hostCreateElement(type, container)) // create and remember
  for (const key in props) {
    if (key === 'key') continue   // key is diff metadata, not a DOM attribute
    if (key === 'value') continue // value goes last, see below
    hostPatchProp(el, key, null, props[key])       // set attributes
  }
  hostInsert(el, container, anchor)                // insert into the parent FIRST
  if (typeof children === 'string' || typeof children === 'number') {
    hostSetElementText(el, String(children))       // text content
  } else if (Array.isArray(children)) {
    mountChildren(children, el, null)              // or children recursively
  }
  if ('value' in props) hostPatchProp(el, 'value', null, props.value)
  invokeDirectives(vnode, 'mounted')               // custom directives (layer 10)
}
```

Notice `vnode.el = ...`. We store the reference to the real node right on the
VNode. On the next update, the new VNode inherits this `el` — that's how we reuse
the existing element instead of creating a new one.

The element goes into the parent *before* its children are mounted: by the time
the `mounted` hooks of custom directives run (layer 10), the node is already
attached to the document — `el.focus()` on a detached node would be a silent no-op.

`value` has its own place in line, after all attributes and children. A `<select>` can
only take a value once its `<option>`s exist, and an `<input type="range">` clips the
value by `min` and `max`, which must be set before it. Set `value` along with the rest,
and the form opens on the first option instead of the saved one.

The second argument of `hostCreateElement` is there for SVG. The browser creates a
`<path>` differently from a `<div>`: images have their own namespace, and `nodeOps`
learns about it from the parent.

## Updating in place

When the types match, `patchElement` is called: it takes `el` from the old
VNode, compares attributes (`patchProps`) and children (`patchChildren`).

`patchProps` walks the new props (updating changed ones, adding new ones) and the
old props (removing ones that disappeared). The detail that's easy to forget is
removal: if a node had a `class` and the new description doesn't, the attribute
has to come off.

Event handlers are trickier. An arrow function `onClick: () => n.value++` is new on
every render, and swapping listeners each time is expensive. So `patchProp` attaches one
permanent go-between (an invoker), and an update only changes whom it calls:

```js
const invoker = (event) => invoker.value(event)
invoker.value = nextValue            // an update is just this line
el.addEventListener(name, invoker, options)
```

Speed isn't the only reason. With a "fire once" listener (`{ once: true }`) swapping
breaks the meaning: the fresh listener would fire again.

`patchChildren` handles the "was → became" cases. Children can be text, an array,
or empty. Most combinations are simple (became text — set the text; was text,
became an array — clear it and mount). One case is hard and deserves its own
discussion — an array turning into an array.

## Comparing lists by key

Picture a list of a thousand rows, and one gets added at the front. The naive
approach would compare pairwise: first with first, second with second — and
conclude that all thousand changed. A thousand needless edits instead of one
insertion.

The rescue is **keys**. We ask you to tag list items with a unique `key` (usually
an id from the data). Then the renderer matches nodes by key rather than by
position: "the node with key 42 was third, now it's first — don't recreate it,
just move it."

The `patchKeyedChildren` algorithm (the same one Vue 3 uses) works in several
passes:

1. **From the start**: while keys match, update nodes in place and move forward.
2. **From the end**: the same from the tail of the list. These two passes
   instantly dispatch the most common cases — items added or removed at the start
   or the end.
3. If only new nodes remain after that — mount them.
4. If only old nodes remain — unmount them.
5. If the middle is shuffled — build a "key → new index" map, update the matched
   nodes, remove the extras, and move the rest.

The fifth step hides one more optimization. Not every node needs moving — some
are already in the correct relative order. To find the largest such group, we
compute the **longest increasing subsequence** (LIS, the `getSequence` function).
Nodes in it we leave untouched, moving only the others. That keeps the number of
DOM rearrangements minimal.

You can verify this in the test "reversing a list keeps the nodes": we record the
real node objects before the rearrangement and confirm that after
`[a,b,c] → [c,b,a]` they're the same objects, just reordered. Not one is
recreated — which means focus, selection, and any other live state would have
survived.

## A gotcha: unmount must walk the whole subtree

Our first `unmount` took an element off the page with a single
`hostRemove(vnode.el)` — and the DOM did disappear. But everything *inside* went
down silently: components nested in that element (layer 3) never fired their
unmount hooks and their effects kept running, while a Teleport's children (layer
11) stayed in their remote container forever. The fixed `unmount` always recurses
through the children — passing `doRemove: false`, since the descendants' DOM leaves
together with the ancestor — so cleanup runs for the whole subtree, and only the
redundant per-node removals are skipped.

## How this ties into reactivity

The renderer on its own knows nothing about reactivity — it's simply told "draw
this." One `effect` connects the two layers. Look at the demo `02-vdom.html`:

```js
effect(() => {
  render(view(), app) // view() builds a VNode tree from reactive state
})
```

`view()` reads reactive data (`people.value`), so the `effect` subscribed to it.
Change `people` — the `effect` reruns, builds a new tree, and `render` diffs it
and applies a targeted edit. Reactivity decides "when to repaint," the renderer
decides "how to repaint with minimal work."

This is essentially Vue in miniature already. Only one thing is missing — being
able to declare such a "state + view + effect" block as a reusable unit. That
unit is called a **component**, and it's the subject of the next layer.

## Check yourself

```bash
npm test          # reactivity and renderer tests
npm run serve     # http://localhost:5173/playground/02-vdom.html
```

The twelve checks in `renderer.test.mjs` cover mounting, attribute updates, all
children transitions, and — most importantly — keyed diff in every mode:
insertion, removal, reversal, complex rearrangement. In the demo, hit "Shuffle"
with the inspector open — you'll see the `<li>` elements move rather than blink
back into existence.
