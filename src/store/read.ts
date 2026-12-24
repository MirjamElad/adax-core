import {
    QueryFn,
    QueryPlanInstance,
    QueryInstance,
    SkipCondition,
    Result
} from './type';
import { isInternal, deepClone } from './utils';
import { KernelStore, kernelStore } from './index';

/* istanbul ignore next */
export const getExecStack = (_: any = null, stores: { kernel: KernelStore } = { kernel: kernelStore }) => (stores?.kernel?.execStack || []);

const setResult = (  
  stores: { kernel: KernelStore },
  queryInstance: QueryInstance,
  queryFn: QueryFn,
  writeFn: (x: any) => void,
  writeParamsObj: unknown
) => {
  //TODO: revisit production/developement mode: trackResultChanges=false/true;
  // run the query first, so that a throwing query leaves the result untouched
  const clone = queryInstance.options?.clone ?? deepClone;
  const data = stores.kernel.trackResultChanges ? clone(queryFn(queryInstance.paramsObj)) : queryFn(queryInstance.paramsObj);
  queryInstance.result!.prevData = stores.kernel.trackResultChanges ? clone(queryInstance.result!.data) : queryInstance.result!.data;
  queryInstance.result!.data = data;
  queryInstance.result!.version = queryInstance.result!.version + 1;
  queryInstance.result!.writeFn = writeFn;
  queryInstance.result!.writeParamsObj = writeParamsObj;
}

// Version of each result last handed to its callback.
const deliveredVersions = new WeakMap<Result, number>();
// Results with a change that could not be handed over because of an off().
export const missedResults = new WeakSet<Result>();

const shouldNotify = (
  stores: { kernel: KernelStore },
  queryInstance: QueryInstance, 
  fromRule: boolean | undefined,
  queryFn: QueryFn
): boolean => {
  if (fromRule || stores.kernel.runAllQueries) return true;
  //NB: hasResultChanged is set within subscribe and defaults to deepEqual
  if (stores.kernel.trackResultChanges) {
    return !!queryInstance.options?.hasResultChanged!(queryInstance.result!.prevData, queryInstance.result!.data);
  }
  //TODO: improve warn message since we can know if no rules due to missing rules for writeFn versus for queryFn
  //TODO: re-investigate best action here in case code mignified, function names will be changed by the transpiler
  console.warn(` Query [${queryFn?.name}] not re-run because of the combination of:
      1- No rules found on querying ${queryFn?.name} upon triggering ${queryInstance.result.writeFn?.name}
      2- Cannot default to tracking changes since trackResultChanges: false
    `)
  return false;
}

// Runs every callback even if some throw, then rethrows the first error.
const runAll = (callBacks: (() => void)[]) => {
  let failure: { error: unknown } | undefined;
  callBacks.forEach((cb) => {
    try {
      cb();
    } catch (error) {
      failure = failure || { error };
    }
  });
  if (failure) throw failure.error;
};

type ViewTriggering = { decide: () => void; deliver: () => void };

const addQueryToPlan = (
  stores: { kernel: KernelStore },
  queryPlan: Map<QueryFn, Array<QueryPlanInstance>>,
  dataComputationCallBacks: (() => void)[] = [],
  viewsTriggeringCallBacks: ViewTriggering[] = [],
  writeParamsObj: unknown,
  queryFn: QueryFn,
  writeFn: (x: any) => void,
  fromRules: boolean | undefined = undefined,
  skip: SkipCondition | undefined = undefined,
  previous: QueryPlanInstance[] | undefined = undefined
) => {
  stores.kernel.queries?.get(queryFn)?.forEach((queryInstance) => {
    if (!queryInstance?.readTrigger) return;
    if (!queryPlan.has(queryFn)) {
      queryPlan.set(queryFn, new Array<QueryPlanInstance>());
    }
    const queryInstancesList = queryPlan.get(queryFn)!;
    // a second pass of the same write keeps the decision taken before the write
    const decided = previous?.find(({ result }) => result === queryInstance.result);
    const _skip = decided ? decided.skip : skip && skip(writeParamsObj, queryInstance.paramsObj ?? {});
    queryInstance!.result = queryInstance?.result || {
      version: 0,
      data: undefined,
      prevData: undefined,
      writeFn: undefined,
      writeParamsObj: undefined
    };
    
    if (!_skip && queryInstance?.readTrigger) {
      // set by the computation step, read by the notification steps
      let computedVersion: number | undefined;
      let notify = false;
      dataComputationCallBacks.push(() => {
        computedVersion = undefined;
        setResult(stores, queryInstance, queryFn, writeFn, writeParamsObj);
        computedVersion = queryInstance.result!.version;
      });
      viewsTriggeringCallBacks.push({
        // Decided for every query before any callback runs: a callback may trigger
        // again, and that nested run overwrites prevData.
        decide: () => {
          notify = computedVersion !== undefined && shouldNotify(stores, queryInstance, !!fromRules, queryFn);
        },
        deliver: () => {
          const result = queryInstance.result!;
          // unsubscribed by an earlier callback
          if (!notify) return;
          if (!stores.kernel.queries.get(queryFn)?.has(queryInstance.instanceKey)) {
            missedResults.add(result);
            return;
          }
          // a nested trigger already delivered this result or a newer one
          if ((deliveredVersions.get(result) ?? 0) >= computedVersion!) return;
          deliveredVersions.set(result, result.version);
          queryInstance.readTrigger!(result);
        }
      });
    }
    queryInstancesList.push({
      ...queryInstance,
      skip: !!_skip,
    });
  });
}

export const  getQueryPlan = <FnType extends (x: any) => void>({writeFn, writeParamsObj, previousPlan} : {
    writeFn: FnType,
    writeParamsObj: Parameters<FnType>[0],
    previousPlan?: Map<QueryFn, Array<QueryPlanInstance>>
  }, stores: { kernel: KernelStore } = { kernel: kernelStore }) => {
    const queryPlan: Map<QueryFn, Array<QueryPlanInstance>> = new Map();
    const dataComputationCallBacks: (() => void)[] = [];
    const viewsTriggeringCallBacks: ViewTriggering[] = [];
    if (!stores.kernel.runAllQueries && stores.kernel.rules.has(writeFn)) { // writeFn has rules
      const queryFnMap = stores.kernel.rules.get(writeFn)!.readersMap;
      if (!!queryFnMap?.size) {
        queryFnMap?.forEach ((skip, queryFn) => {
          addQueryToPlan(stores, queryPlan, dataComputationCallBacks, viewsTriggeringCallBacks, writeParamsObj, queryFn, writeFn, true, skip, previousPlan?.get(queryFn));
        });
      }
      // collect all queries NOT in any rule. No size shortcut here: reverseRules also
      // holds unsubscribed queries, so comparing sizes would miss subscribed ones.
      stores.kernel.queries.forEach((_, queryFn) => {
        if (!stores.kernel.reverseRules.has(queryFn)) {
          // run all queryFn that belong to NO rule
          addQueryToPlan(stores, queryPlan, dataComputationCallBacks, viewsTriggeringCallBacks, writeParamsObj, queryFn, writeFn);
        }
      });
    } else if (!isInternal(writeFn)) { // runAllQueries || writeFn has no rules (and not internal) => collect all queryFn
      stores.kernel.queries.forEach((_, queryFn) => {
        addQueryToPlan(stores, queryPlan, dataComputationCallBacks, viewsTriggeringCallBacks, writeParamsObj, queryFn, writeFn);
      });
    }
    const computeData = () => runAll(dataComputationCallBacks);
    const triggerViews = () => {
      let failure: { error: unknown } | undefined;
      try {
        runAll(viewsTriggeringCallBacks.map(({ decide }) => decide));
      } catch (error) {
        failure = { error };
      }
      try {
        runAll(viewsTriggeringCallBacks.map(({ deliver }) => deliver));
      } catch (error) {
        failure = failure || { error };
      }
      if (failure) throw failure.error;
    };
    return { queryPlan, computeData, triggerViews };
  };
  