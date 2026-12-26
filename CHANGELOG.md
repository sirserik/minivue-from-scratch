# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Audit, December 2026
The engine was checked against code as people really write it. Most items below were
reproduced first and now have regression tests (`test/audit-2026-12.test.mjs`, and
`npm run e2e:dom` for what only a real browser can show).

- **Reactivity**: an effect woken by `array.push()` lost its subscriptions; two effects
  writing to each other overflowed the stack; one throwing watcher cancelled the others;
  `nextTick` did not wait for renders caused by watchers; endless update loops are now
  stopped after 100 runs; Map/Set lookups work with both proxies and raw objects.
- **Renderer**: a different `key` on the same type now remounts; siblings are inserted
  correctly after a nested component swaps its root; `<select>` shows its model on mount;
  SVG elements get the SVG namespace; event listeners go through a permanent invoker, so
  `.once` survives re-rendering; `!important` and boolean/`aria-*` attributes work.
- **Components**: functional components, `emits`, kebab-case props, Boolean casting,
  stable `default()` factories, shallow `props`, attrs falling through a component root,
  directives on components, slots rendered twice, `@event.once` on components,
  `onActivated` on the first appearance and for nested components.
- **Compiler**: arrow functions and several statements in `@event`, several handlers of one
  event, `.ctrl/.shift/.alt/.meta/.exact`, mouse buttons and any key names, dynamic
  `@[event]`, `v-model:name`, checkbox groups, an empty `.number` field, `v-for` over
  Map/Set, `:id` shorthand; `h` in the state no longer breaks rendering; `<slot>`,
  `<template>` and `v-slot` are a clear compile error instead of silently missing output.
- **SSR**: `Teleport` no longer breaks rendering, watchers are stopped after each request,
  hydration runs directive hooks and removes extra server nodes.
- **Router**: non-ASCII paths, `push('?page=2')`, new-tab clicks on `RouterLink`, real
  `href` in hash mode, `beforeEach` returns a function that removes the guard.
- **Store**: getters no longer freeze when the component that created the store unmounts;
  `$patch` merges nested objects.
- **Breaking**: generated render code calls `_h`/`_Fragment` instead of `h`/`Fragment`;
  `$patch({ nested: {...} })` merges instead of replacing.
- **Book**: both editions follow the new code; the JavaScript chapter gained template
  strings, regular expressions, `try/finally` and promises.

### Added
- Second example app: **MiniShop** (`examples/shop/`), a storefront on a fake
  REST API (DummyJSON) — async data, route-param product pages, a persisted
  cart with a Teleport drawer, category/price filtering, sorting (price, rating,
  name), and a mocked Playwright e2e (`npm run e2e:shop`).

### Fixed
- Moving a **keyed component** in a re-ordered list threw
  `insertBefore ... is not of type Node`: `updateComponent` now carries the DOM
  node (`n2.el = n1.el`) over synchronously, so a keyed list of components (e.g.
  a sorted product grid) reorders correctly. Regression test added.
- English edition of the companion book (`book/en/`), alongside the Russian
  original (`book/ru/`).
- `pre-commit` hook that keeps both book editions in sync with `packages/`
  (`scripts/check-book-sync.sh`, enabled via `scripts/install-hooks.sh`).
- GitHub Actions CI running the test suite on Node 18/20/22.
- Issue forms, pull-request template, Code of Conduct, and `CONTRIBUTING.md`.

### Changed
- Book restructured into per-language folders; `build-pdf.sh` now takes a
  language argument (`ru` / `en` / `all`) and emits `MiniVue-from-scratch-<lang>.pdf`.

## [0.1.0]

### Added
- All 12 layers of the framework, from reactivity to SSR, with 104 tests.
- The Kanban capstone app (`examples/kanban`) with unit and e2e tests.
- Browser playground demos for every layer.
- The companion book (13 chapters).
