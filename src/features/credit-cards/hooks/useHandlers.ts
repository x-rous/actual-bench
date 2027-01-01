"use client";
import { useLayoutEffect, useState } from "react";

type Handlers = Record<string, (...args: never[]) => unknown>;

/**
 * The same functions for the life of the component, each calling its latest version. Table rows are memoised
 * (`DataTable`), so the handlers in their cells must not change with every render. For events only, never in render.
 */
export function useHandlers<T extends Handlers>(handlers: T): T {
  const [{ stable, update }] = useState(() => {
    let latest = handlers;
    return {
      stable: Object.fromEntries(Object.keys(handlers).map((key) => [key, (...args: never[]) => latest[key](...args)])) as T,
      update: (next: T) => { latest = next; },
    };
  });
  useLayoutEffect(() => update(handlers));
  return stable;
}
