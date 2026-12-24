# dx

`dx` creates a reactive component from a query function. It runs `onUpdate` when the query result changes, and it gives you `claim()` to switch the component on and off.

Source: `src/index.ts` (the `dx` function). Tests: `src/__tests__/dx.test.ts`, `src/__tests__/dx.types.test.ts`.

## Example

```ts
import { dx, trigger } from 'adax-core';

type CounterStore = { value: number };
const counterStore: CounterStore = { value: 0 };

const getValue = (_params: { label: string }) => counterStore.value;
const increment = (params: { by: number }) => { counterStore.value += params.by; };

const counter = dx({
  init: { dxId: 'counter-1', label: 'Clicks' },
  queryFn: getValue,
  onUpdate: (init, result, ctx) => {
    console.log(init.label, result.data, 'run', ctx.runIndex);
  },
  notify: (event, payload) => console.error(event, payload),
  onEmit: (event, payload) => console.log(event, payload),
});

const { on, off, isActive } = counter.claim();
on();                          // onUpdate runs once with data 0
trigger(increment, { by: 1 }); // onUpdate runs again with data 1
console.log(isActive());       // true
off();
```

## API

### `dx(config)`

Returns `{ claim }`. Throws if none of `onUpdate`, `onReady` or `onUnmount` is given.

### `claim()`

Can be called once per `dx` call. A second call throws `[dx] "<dxId>" already claimed.`

It returns:

- `on()`: asks for the component to be active. It is a no-op if it already is.
- `off()`: asks for the component to be inactive. It is a no-op if it already is.
- `isActive()`: `true` while the component is active.

`on()` and `off()` can be called in any order, including from inside a hook. A request made while a transition is running is applied when that transition ends.

## Config

| Key | Required | Meaning |
| --- | --- | --- |
| `init` | yes | Object with a `dxId` string. The other fields are the params passed to `queryFn`. |
| `queryFn` | yes | Read function from adax-core. Its result is `result.data`. |
| `onUpdate` | one of the three | `(init, result, ctx, emit) => void`. Runs on activation and on each change. |
| `onReady` | one of the three | `(init) => void`. Runs once per activation, after the first `onUpdate`. |
| `onUnmount` | one of the three | `(init) => void`. Runs on deactivation, before `beforeOff`. |
| `notify` | yes | `(event, payload) => void`. Receives the `ERROR_*` events below. |
| `onEmit` | yes | Event function. The same function is passed as `emit` to `onUpdate`. |
| `beforeOn` | no | `(init) => void`. Runs before the subscription is created. |
| `onBeforeOnFail` | no | `(init) => void`. Runs when activation fails. |
| `beforeOff` | no | `(init) => void`. Runs last during deactivation. |
| `queryOptions` | no | Options passed to adax-core `subscribe`. `cmpId` is always replaced by `dxId`. |
| `stores` | no | `{ kernel: KernelStore }`. Defaults to the default kernel. |

`init` is copied with a shallow spread each time the component is activated.

Hooks must be synchronous (see Errors and Notes).

### `onUpdate` arguments

- `init`: the copy of `config.init` for this activation.
- `result`: `data`, `prevData`, `version`, `writeFn`, `writeParamsObj`. `writeFn` and `writeParamsObj` are set when a write caused the update, and are `undefined` otherwise.
- `ctx`: see below.
- `emit`: the same function as `config.onEmit`.

By default (`trackResultChanges` is on) `result.data` and `result.prevData` are deep clones, so changing them does not change the store.

### `ctx` (RunContext)

- `ctx.runIndex`: number of `onUpdate` calls since activation. The first call is `0`. It starts again at `0` on each activation.
- `ctx.isFirstRun()`: `true` only for the first `onUpdate` of an activation.

## When `onUpdate` runs

- On activation, once, with the current data. Use `skipInitialQuerying: true` in `queryOptions` to pass `undefined` as `result.data` on that first call.
- After a write, if the query result changed. "Changed" means `queryOptions.hasResultChanged(prevData, data)` returns `true`. The default is a deep equal.
- After a write that matches a rule added with `addRule`, even when the data did not change. Rules also decide which queries a write re-runs.
- Triggers that arrive during the first `onUpdate` are merged into one extra `onUpdate` call after it. Triggers made during `onReady` are delivered as they happen.
- `result.version` increases by one each time the query is re-run, whether or not `onUpdate` is called.

`queryOptions` can set `debounceMs` (run after the triggers stop for that long) or `throttleMs` (run at most once per that window; a call that comes too soon is delayed until the window ends). Setting both is an error (see `ERROR_subscribe`).

## Lifecycle order

### Activation (`on()`)

1. If the `dxId` is already active in the same kernel, `ERROR_dxId_collision` is sent to `notify`. The component stays inactive.
2. `init` is copied.
3. `beforeOn(init)` runs. If it throws, `ERROR_beforeOn` is sent, then `onBeforeOnFail(init)` runs. The component stays inactive and the error is thrown from `on()`.
4. The subscription is created and started. If that throws, `ERROR_subscribe` is sent and `onBeforeOnFail(init)` runs. The component stays inactive. This error is not thrown.
5. `onUpdate(init, result, ctx, emit)` runs with the current data (`runIndex` 0).
6. Triggers received during step 5 cause one more `onUpdate`.
7. `onReady(init)` runs.

### Deactivation (`off()`)

1. The subscription is stopped. A pending debounced or throttled call is dropped.
2. `onUnmount(init)` runs. Errors are sent to `notify` as `ERROR_run_sync`, and deactivation continues.
3. `beforeOff(init)` runs. Errors are sent as `ERROR_beforeOff`, and deactivation continues. If `notify` throws here, the error is thrown from `off()`.
4. The `dxId` is released, so the component can be activated again.

## Errors

Every error is sent to `notify(event, { error, componentId })`, where `componentId` is the `dxId`. Errors are not thrown from `on()` or `off()` unless noted.

| Event | When |
| --- | --- |
| `ERROR_dxId_collision` | `on()` while another component with the same `dxId` is active in the same kernel. Not thrown. |
| `ERROR_beforeOn` | `beforeOn` throws or returns a Promise. Activation is aborted and the error is thrown from `on()`. |
| `ERROR_onBeforeOnFail` | `onBeforeOnFail` throws. |
| `ERROR_subscribe` | The subscription cannot be created, for example when `debounceMs` and `throttleMs` are both set. Not thrown. |
| `ERROR_beforeOff` | `beforeOff` throws or returns a Promise. Deactivation continues. |
| `ERROR_run_sync` | `onUpdate`, `onReady` or `onUnmount` throws or returns a Promise. For `onUpdate` and `onReady` the component stays active. For `onUnmount` deactivation continues. |

If `notify` itself throws while handling an error from `onUpdate`, `onReady`, `onUnmount` or `beforeOff`, the error is thrown from the call that caused it, and the component stays usable.

## Notes

- `onBeforeOnFail` runs after `ERROR_beforeOn` (when `beforeOn` throws or returns a Promise) and after `ERROR_subscribe`.
- Hooks must be synchronous. A Promise returned from a hook is reported as an error, and the Promise's own rejection is ignored.
- `dxId` must be unique among active components in the same kernel. It can be reused after `off()`.

## Types

- `DxInit`: `{ readonly dxId: string; [key: string]: unknown }`.
- `DxConfig<TQueryFn, TInit, TNotifications>`: the config type.
- `RunContext`: the `ctx` type.
- `QueryResult<TQueryFn>`: the `result` type. `data` and `prevData` are typed from `queryFn`.
- `DxEvent` / `DxErrorEvent`: the `ERROR_*` names listed above.
- `NotificationMap`, `EmitFn<T>`, `DxDomainEvent<T>`: types for the `onEmit` events. The event names and payloads are defined by the app.
