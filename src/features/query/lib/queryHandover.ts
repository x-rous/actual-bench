/**
 * A query for the workspace to open with, from another page. It stays in memory: in an address it would end up in the browser's history.
 */
let waiting: string | null = null;

export const handOverQuery = (query: Record<string, unknown>): void => { waiting = JSON.stringify({ ActualQLquery: query }, null, 2); };
export const waitingQuery = (): string | null => waiting;
export const queryOpened = (): void => { waiting = null; };
