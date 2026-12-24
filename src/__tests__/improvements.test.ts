import { trigger, subscribe, addRule, clearAllRules, getExecStack, KernelStore, Result } from '../index';

const newStores = () => ({ kernel: new KernelStore() });
const wait = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));
const deferred = () => {
  let resolve!: () => void, reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

describe('async write functions', () => {
  it('refreshes immediately and again when the write resolves', async () => {
    const stores = newStores();
    let n = 0;
    const gate = deferred();
    const seen: number[] = [];
    subscribe(r => seen.push(r.data), () => n, undefined, {}, stores).on();
    const done = trigger(async () => { n = 1; await gate.promise; n = 2; }, undefined, stores);
    expect(seen).toEqual([1]);
    gate.resolve();
    await done;
    expect(seen).toEqual([1, 2]);
  });

  it('refreshes and rejects when the write rejects', async () => {
    const stores = newStores();
    let n = 0;
    const gate = deferred();
    const seen: number[] = [];
    subscribe(r => seen.push(r.data), () => n, undefined, {}, stores).on();
    const done = trigger(async () => { n = 1; await gate.promise.catch(e => { n = 0; throw e; }); }, undefined, stores);
    gate.reject(new Error('failed'));
    await expect(done).rejects.toThrow('failed');
    expect(seen).toEqual([1, 0]);
  });

  it('includes queries subscribed while the write is pending', async () => {
    const stores = newStores();
    let n = 0;
    const gate = deferred();
    const done = trigger(async () => { await gate.promise; n = 1; }, undefined, stores);
    const readTrigger = jest.fn();
    subscribe(readTrigger, () => n, undefined, {}, stores).on();
    gate.resolve();
    await done;
    expect(readTrigger).toHaveBeenCalledTimes(1);
  });

  it('keeps the skip decisions taken before the write', async () => {
    const stores = newStores();
    let n = 0;
    const write = async () => { n++; };
    const query = () => n;
    const skip = jest.fn(() => n === 0);
    addRule({ writeFn: write, queryFn: query, skip }, stores);
    const readTrigger = jest.fn();
    subscribe(readTrigger, query, undefined, {}, stores).on();
    await trigger(write, undefined, stores);
    expect(skip).toHaveBeenCalledTimes(1);
    expect(readTrigger).not.toHaveBeenCalled();
  });

  it('returns nothing for a synchronous write', () => {
    expect(trigger(() => {}, undefined, newStores())).toBeUndefined();
  });
});

describe('on() after off()', () => {
  const setup = (options = {}) => {
    const stores = newStores();
    const store = { n: 0 };
    const query = jest.fn(() => store.n);
    const readTrigger = jest.fn();
    const sub = subscribe(readTrigger, query, undefined, options, stores);
    sub.on();
    sub.off();
    return { store, query, readTrigger, sub };
  };

  it('delivers data that changed in between', () => {
    const { store, readTrigger, sub } = setup();
    store.n = 1;
    sub.on();
    expect(readTrigger).toHaveBeenCalledTimes(1);
    expect(sub.result).toMatchObject({ data: 1, prevData: 0, version: 1 });
  });

  it('stays quiet when nothing changed', () => {
    const { readTrigger, sub } = setup();
    sub.on();
    expect(readTrigger).not.toHaveBeenCalled();
  });

  it('does not run a query that skipInitialQuerying has not run yet', () => {
    const { query, sub } = setup({ skipInitialQuerying: true });
    sub.on();
    expect(query).not.toHaveBeenCalled();
  });
});

describe('exec history limit', () => {
  const run = async (limit: number | undefined, count: number) => {
    const stores = newStores();
    if (limit !== undefined) stores.kernel.execStackLimit = limit;
    const writes = Array.from({ length: count }, () => () => {});
    writes.forEach(w => trigger(w, undefined, stores));
    await wait(20);
    return { writes, history: getExecStack(undefined, stores) };
  };

  it('keeps the latest 1000 entries by default', async () => {
    const { writes, history } = await run(undefined, 1005);
    expect(history).toHaveLength(1000);
    expect(history[999].writeFn).toBe(writes[1004]);
  });

  it.each([[2, 2], [0, 0]])('honours a limit of %i', async (limit, length) => {
    expect((await run(limit, 5)).history).toHaveLength(length);
  });
});

describe('custom clone option', () => {
  class Counter {
    #n = 0;
    increment() { this.#n++; }
    get value() { return this.#n; }
  }

  it('lets a query return a class instance with private fields', () => {
    const stores = newStores();
    const counter = new Counter();
    const seen: number[] = [];
    subscribe(r => seen.push(r.data.value), () => counter, undefined,
      { clone: <T>(data: T) => data, hasResultChanged: () => true }, stores).on();
    trigger(() => counter.increment(), undefined, stores);
    expect(seen).toEqual([1]);
  });
});

describe('a second addRule with a different skip', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => warn.mockRestore());

  const writeFn = () => {};
  const queryFn = () => 1;

  it('warns once that it is ignored', () => {
    const stores = newStores();
    addRule({ writeFn, queryFn, skip: () => true }, stores);
    addRule({ writeFn, queryFn }, stores);
    addRule({ writeFn, queryFn }, stores);
    expect(warn).toHaveBeenCalledTimes(1);
    clearAllRules(stores);
  });

  it('stays quiet for an identical rule', () => {
    const stores = newStores();
    const skip = () => true;
    addRule({ writeFn, queryFn, skip }, stores);
    addRule({ writeFn, queryFn, skip }, stores);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('result types', () => {
  it('can be given by the caller, and stay untyped otherwise', () => {
    subscribe((r: Result<number>) => r.data.toFixed(), () => 1, undefined, {}, newStores());
    const query = (): object | undefined => ({ count: 1 });
    const { result } = subscribe(r => r.data.count, query, undefined, {}, newStores());
    expect(result.data.count).toBe(1);
  });
});

describe('nothing is lost across off() and on()', () => {
  it.each(['debounceMs', 'throttleMs'])('delivers a %s call that off() dropped', async (option) => {
    const stores = newStores();
    let n = 0;
    const seen: number[] = [];
    const { on, off } = subscribe(r => seen.push(r.data), () => n, undefined, { [option]: 20 }, stores);
    on();
    trigger(() => { n++; }, undefined, stores);
    trigger(() => { n++; }, undefined, stores);
    off();
    on();
    await wait(60);
    expect(seen[seen.length - 1]).toBe(2);
  });

  it('delivers an update that was computed but not handed over', () => {
    const stores = newStores();
    let n = 0;
    const second = jest.fn();
    let offSecond = () => {};
    subscribe(() => offSecond(), () => n, undefined, {}, stores).on();
    const sub = subscribe(second, () => n + 1, undefined, {}, stores);
    offSecond = sub.off;
    sub.on();
    trigger(() => { n++; }, undefined, stores);
    sub.on();
    expect(second).toHaveBeenCalledTimes(1);
    expect(second.mock.calls[0][0].data).toBe(2);
  });
});

describe('a subscriber error during the second pass of an async write', () => {
  it('is logged and does not reject the returned promise', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const stores = newStores();
    let n = 0;
    subscribe(r => { if (r.data === 2) throw new Error('subscriber'); }, () => n, undefined, {}, stores).on();
    await expect(trigger(async () => { n = 1; await wait(1); n = 2; }, undefined, stores)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
