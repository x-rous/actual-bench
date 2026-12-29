/**
 * A query for the workspace to open with, from another page. It stays in memory: in an address it would end up in the browser's history.
 */
let waiting: string | null = null;
let opened: ((query: string) => void) | null = null;

export const handOverQuery = (query: Record<string, unknown>): void => {
  const text = JSON.stringify({ ActualQLquery: query }, null, 2);
  if (opened) opened(text); else waiting = text;
};
/** The workspace that is open takes a query at once: going to the page it is on does not open it again. */
export const takeQueries = (open: (query: string) => void): (() => void) => { opened = open; return () => { if (opened === open) opened = null; }; };
export const waitingQuery = (): string | null => waiting;
export const queryOpened = (): void => { waiting = null; };
