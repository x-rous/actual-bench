import { selectActiveInstance, useConnectionStore } from "@/store/connection";

/**
 * A query for the workspace to open with, from another page. It stays in memory: in an address it would end up in the browser's history.
 * It belongs to the budget it was made in, because the ids in it mean nothing in another one.
 */
let waiting: { text: string; budget: string | null } | null = null;
const budgetNow = () => selectActiveInstance(useConnectionStore.getState())?.budgetSyncId ?? null;
let opened: ((query: string) => void) | null = null;

export const handOverQuery = (query: Record<string, unknown>): void => {
  const text = JSON.stringify({ ActualQLquery: query }, null, 2);
  if (opened) opened(text); else waiting = { text, budget: budgetNow() };
};
/** The workspace that is open takes a query at once: going to the page it is on does not open it again. */
export const takeQueries = (open: (query: string) => void): (() => void) => { opened = open; return () => { if (opened === open) opened = null; }; };
export const waitingQuery = (): string | null => (waiting && waiting.budget === budgetNow() ? waiting.text : null);
export const queryOpened = (): void => { waiting = null; };
