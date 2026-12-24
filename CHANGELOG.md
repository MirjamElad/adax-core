# Changelog

## Unreleased

### Added

- `clone` query option, for results that the default deep clone cannot copy.
- CI workflow that runs typecheck, lint, tests and build on pull requests and on pushes to main.
- `npm run typecheck` and `npm run lint` scripts, with ESLint and typescript-eslint.

### Changed (behaviour)

- `throttleMs` limits how often the callback runs. The wait is measured from the last run, not from the last call. A call made too soon after the last run is delayed.
- `trigger()` returns a promise when the write is async. The views refresh right away and again when the write settles, so a query named by a rule is notified twice. Do not return that promise from a React effect: React expects a cleanup function or nothing.
- When a callback triggers another write, a later callback can receive `prevData` equal to `data`, with the `writeFn` of the inner write.
- `on()` after `off()` delivers data that changed while the subscription was off. The query runs again, so `on()` can now throw. A `skipInitialQuerying` query that has never run is not run.
- A pending debounced or throttled callback is dropped on `off()`.
- A throwing query or callback no longer stops the other views from updating. The first error is still thrown.
- Exec history keeps the latest 1000 entries (`KernelStore.execStackLimit`).
- Exec history is recorded in the store that was triggered.
- `addRule` warns when it is called again for the same rule with a different skip function.
- `Result` takes an optional data type, such as `Result<number>`. It is `any` by default, as before.
- A query subscribed without params is re-run with `undefined`, as on the first run, not with `{}`.
- After an async write, errors from queries and callbacks in the second refresh are logged, not thrown.
- dx: a rejected promise from an async hook is handled, and `notify()` throwing no longer leaves dx unusable.
- The npm script for publishing is `release`. It was `publish`, which npm runs after publishing.

### Fixed

- Subscribed queries were missed after a mutator with rules ran, so the screen kept old data with no error. All subscribed queries that no rule names are now re-run.
- Notifications were lost when a callback triggered another write.
- A query that an earlier callback unsubscribed is no longer notified.
- Queries re-run with the params they were subscribed with, not `{}`.
- Sets are compared item by item, so different Sets are no longer equal.
- The library no longer crashes when sessionStorage is blocked or full.

### Removed

- `pnpm-lock.yaml`. `package-lock.json` is the lockfile in use.
