import { trigger, subscribe, addRule, dx, getExecStack, KernelStore, kernelStore } from '../index';
import { deepEqual, throttle } from '../store/utils';

const newStores = () => ({ kernel: new KernelStore() });
const wait = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));

describe('throttle limits the rate under a steady stream of calls', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it.each([[10], [20]])('runs about once every %i ms when called every 5 ms', (waitMs) => {
    const fn = jest.fn();
    const throttled = throttle(fn, waitMs);
    for (let i = 0; i < 40; i++) {
      throttled(i);
      jest.advanceTimersByTime(5);
    }
    jest.advanceTimersByTime(waitMs);
    expect(fn.mock.calls.length).toBeGreaterThanOrEqual(200 / waitMs);
    expect(fn.mock.calls.length).toBeLessThanOrEqual(200 / waitMs + 1);
    expect(fn).toHaveBeenLastCalledWith(39);
  });
});

describe('subscriptions', () => {
  it.each(['debounceMs', 'throttleMs'])('no %s callback runs after off()', async (option) => {
    const stores = newStores();
    let n = 0;
    const readTrigger = jest.fn();
    const { on, off } = subscribe(readTrigger, () => n, undefined, { [option]: 20 }, stores);
    on();
    trigger(() => { n++; }, undefined, stores);
    trigger(() => { n++; }, undefined, stores);
    const callsBeforeOff = readTrigger.mock.calls.length;
    off();
    await wait(40);
    expect(readTrigger).toHaveBeenCalledTimes(callsBeforeOff);
  });

  it('a query unsubscribed by an earlier callback is not notified', () => {
    const stores = newStores();
    let n = 0;
    const second = jest.fn();
    let offSecond = () => {};
    subscribe(() => offSecond(), () => n, undefined, {}, stores).on();
    const sub = subscribe(second, () => n + 1, undefined, {}, stores);
    offSecond = sub.off;
    sub.on();
    trigger(() => { n++; }, undefined, stores);
    expect(second).not.toHaveBeenCalled();
  });

  it.each([
    ['does not change it', false],
    ['changes it too', true],
  ])('a query is notified once when a nested trigger %s', (_, alsoChanges) => {
    const stores = newStores();
    let x = 0, y = 0;
    const nested = () => { y++; if (alsoChanges) x++; };
    let done = false;
    subscribe(() => { if (!done) { done = true; trigger(nested, undefined, stores); } }, () => x, undefined, {}, stores).on();
    const second = jest.fn();
    subscribe(second, () => x * 10, undefined, {}, stores).on();
    trigger(() => { x++; }, undefined, stores);
    expect(second).toHaveBeenCalledTimes(1);
    expect(second.mock.calls[0][0].data).toBe(x * 10);
  });

  it('a throwing query does not stop the others, and the error still surfaces', () => {
    const stores = newStores();
    let n = 0;
    const broken = jest.fn();
    const healthy = jest.fn();
    const write = () => { n++; };
    const brokenQuery = () => { if (n) throw new Error('boom'); return n; };
    addRule({ writeFn: write, queryFn: brokenQuery }, stores);
    subscribe(broken, brokenQuery, undefined, {}, stores).on();
    subscribe(healthy, () => n, undefined, {}, stores).on();
    expect(() => trigger(write, undefined, stores)).toThrow('boom');
    expect(healthy).toHaveBeenCalledTimes(1);
    expect(broken).not.toHaveBeenCalled();
  });

  it('a throwing callback does not stop the others, and the error still surfaces', () => {
    const stores = newStores();
    let n = 0;
    const healthy = jest.fn();
    subscribe(() => { throw new Error('boom'); }, () => n, undefined, {}, stores).on();
    subscribe(healthy, () => n, undefined, {}, stores).on();
    expect(() => trigger(() => { n++; }, undefined, stores)).toThrow('boom');
    expect(healthy).toHaveBeenCalledTimes(1);
  });

  it.each([[0], [false], [''], [undefined], [null]])('a re-run receives the same params as the first run: %p', (params) => {
    const stores = newStores();
    const query = jest.fn((_: any) => 1);
    subscribe(() => {}, query, params, {}, stores).on();
    trigger(() => {}, undefined, stores);
    expect(query.mock.calls).toEqual([[params], [params]]);
  });

  it('skip functions still receive an object when there are no params', () => {
    const stores = newStores();
    const skip = jest.fn(() => false);
    const write = () => {};
    const query = () => 1;
    addRule({ writeFn: write, queryFn: query, skip }, stores);
    subscribe(() => {}, query, undefined, {}, stores).on();
    trigger(write, undefined, stores);
    expect(skip).toHaveBeenCalledWith(undefined, {});
  });

  it('works when sessionStorage throws', () => {
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
      getItem() { throw new Error('SecurityError'); },
      setItem() { throw new Error('SecurityError'); },
    } });
    try {
      jest.isolateModules(() => {
        const fresh = require('../index');
        expect(() => fresh.subscribe(() => {}, () => 1)).not.toThrow();
      });
    } finally {
      delete (globalThis as any).sessionStorage;
    }
  });

  it('records exec history in the kernel store that was triggered', async () => {
    const stores = newStores();
    const write = function customStoreWrite() {};
    trigger(write, undefined, stores);
    await wait();
    expect(getExecStack(null, stores).map((e: any) => e.writeFn)).toEqual([write]);
    expect(kernelStore.execStack.map(e => e.writeFn)).not.toContain(write);
  });
});

describe('deepEqual with collections', () => {
  it('matches each Set item only once', () => {
    expect(deepEqual(new Set([{ a: 1 }, { a: 1 }]), new Set([{ a: 1 }, { a: 2 }]))).toBe(false);
  });
});

describe('dx robustness', () => {
  const base = { queryFn: () => 1, notify: () => {}, onEmit: () => {} };

  it.each(['onUpdate', 'onReady', 'onUnmount', 'beforeOn', 'beforeOff'])('an async %s does not leave a rejection unhandled', async (hook) => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    const component = dx({
      ...base, init: { dxId: 'async' }, stores: newStores(), onUpdate: () => {},
      [hook]: async () => { throw new Error('async'); },
    } as any).claim();
    try { component.on(); component.off(); } catch {}
    await wait(20);
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it.each(['onUpdate', 'onUnmount', 'beforeOff'])('can still be turned off after notify throws for %s', (hook) => {
    const stores = newStores();
    const component = dx({
      ...base, init: { dxId: 'stuck' }, stores, onUpdate: () => {},
      notify: () => { throw new Error('notify'); },
      [hook]: () => { throw new Error('hook'); },
    } as any).claim();
    try { component.on(); } catch {}
    try { component.off(); } catch {}
    expect(component.isActive()).toBe(false);
    expect(stores.kernel.activeDxIds.has('stuck')).toBe(false);
  });
});
