import { trigger, subscribe, addRule, KernelStore } from '../index';
import { throttle } from '../store/utils';

const newStores = () => ({ kernel: new KernelStore() });

describe('async write and a subscription replaced under the same cmpId', () => {
  it('asks skip again for the new subscription', async () => {
    const stores = newStores();
    const data: Record<number, string> = { 1: 'old1', 2: 'old2' };
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const write = async ({ id }: { id: number }) => { await gate; data[id] = 'new' + id; };
    const query = ({ id }: { id: number }) => data[id];
    addRule({ writeFn: write, queryFn: query, skip: (w, r) => w.id !== r.id }, stores);
    const first = subscribe(() => {}, query, { id: 1 }, { cmpId: 'row' }, stores);
    first.on();
    const done = trigger(write, { id: 2 }, stores);
    first.off();
    const readTrigger = jest.fn();
    subscribe(readTrigger, query, { id: 2 }, { cmpId: 'row' }, stores).on();
    release();
    await done;
    expect(readTrigger).toHaveBeenCalledTimes(1);
  });
});

describe('throttle when the clock moves backwards', () => {
  afterEach(() => jest.useRealTimers());

  it('does not stall', () => {
    jest.useFakeTimers({ now: 1_000_000 });
    const fn = jest.fn();
    const throttled = throttle(fn, 20);
    throttled(1);
    jest.setSystemTime(940_000);
    throttled(2);
    jest.advanceTimersByTime(20);
    expect(fn).toHaveBeenLastCalledWith(2);
  });
});

describe('trigger', () => {
  it('is typed void for a write typed any, as before', () => {
    const write: any = () => {};
    const returned: void = trigger(write, 1, newStores());
    expect(returned).toBeUndefined();
  });

  it('throws the first error when a query and a callback both fail', () => {
    const stores = newStores();
    let n = 0;
    subscribe(() => {}, () => { if (n) throw new Error('query'); return n; }, undefined, {}, stores).on();
    subscribe(() => { throw new Error('callback'); }, () => n, undefined, {}, stores).on();
    expect(() => trigger(() => { n++; }, undefined, stores)).toThrow('query');
  });
});
