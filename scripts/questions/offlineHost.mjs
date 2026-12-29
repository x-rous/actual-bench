/** In the place of `src/lib/actual/runtime/nodeHost.ts`: the budget that is open already, without a server. */
let runtime = null;
export const openRuntime = (next) => { runtime = next; };
export const getNodeRuntime = async () => runtime;
export const syncNodeRuntime = async () => undefined;
export const nodeRuntimeIsOpen = () => true;
export const closeNodeRuntime = async () => undefined;
export const nodeHost = { getRuntime: getNodeRuntime, sync: syncNodeRuntime, exportBudget: async () => { throw new Error("The invented budget cannot be exported"); } };
