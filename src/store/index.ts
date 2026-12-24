import {
    WriteFn,
    QueryFn,
    QueryInstance,
    QueryPlanInstance,
    OnWriteRule,
  } from './type';
class KernelStore {
    private _trackResultChanges: boolean = true;
    get trackResultChanges(): boolean {
        return this._trackResultChanges;
    }
    set trackResultChanges(newValue: boolean) {
        if (newValue === true && this._trackResultChanges === false) {
            throw new Error('Cannot reset trackResultChanges back to true once it has been set to false');
        } else {
            this._trackResultChanges = newValue;
        }
    }
    isDefaultKernelStore: boolean = true;
    runAllQueries: boolean = false;
    // Number of past writes kept in execStack. 0 keeps none, Infinity keeps all.
    execStackLimit: number = 1000;
    activeDxIds: Set<string> = new Set();
    // What writeFn cause what queryFn to run
    rules: Map<WriteFn, OnWriteRule>;
    reverseRules: Map<QueryFn, Set<WriteFn>>;
    // the actual queries instances to be ran for every QueryFn from the rules!
    queries: Map<QueryFn, Map<string | number, QueryInstance>>;

    execStack: {
        name: string;
        writeFn: WriteFn;
        writeParamsObj: Parameters<WriteFn>[0];
        queryPlan: Map<QueryFn, QueryPlanInstance[]>;
    }[] = [];

    private static incrCpt: number = 0;
    private static sessionCpt: number = 0;
    private static instances: KernelStore[] = [];

    public constructor({rules, queries, reverseRules} = {rules: new Map(), queries: new Map(), reverseRules: new Map()}) {
        this.rules = rules;
        this.queries = queries;
        this.reverseRules = reverseRules;
        /* istanbul ignore next */
        this.isDefaultKernelStore = !KernelStore.instances?.length;
        KernelStore.instances.push(this);
    }

    static getAllInstances(): KernelStore[] {
        return KernelStore.instances;
    }

    public getSortedID = () => {
        /* istanbul ignore if */
        if(!KernelStore.incrCpt) {
            try {
                if (typeof sessionStorage !== 'undefined') {
                    KernelStore.sessionCpt = Number(sessionStorage.getItem('adax-sessionCpt')) || 0;
                    sessionStorage.setItem('adax-sessionCpt', `${KernelStore.sessionCpt+1}`);
                }
            } catch {
                // storage can be blocked or full (sandboxed frames, private browsing)
            }
        }
        return `${KernelStore.sessionCpt}-${new Date().getTime().toString(36)}-${KernelStore.incrCpt++}`;
    }
}

export const kernelStore = new KernelStore();

export { KernelStore };