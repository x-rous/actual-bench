import { useSyncExternalStore } from "react";

/**
 * Stands in for `next/navigation` in component tests:
 * `jest.mock("next/navigation", () => jest.requireActual("../components/testing/navigationMock").navigation)`.
 * The address is jsdom's own. As in the app, `history.pushState` and `replaceState` update `useSearchParams`.
 */
const visited: string[] = [];
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const search = () => window.location.search.replace(/^\?/, "");
const real = window.history.replaceState.bind(window.history);

function navigate(href: string, mode: "push" | "replace") {
  if (mode === "push") visited.push(search());
  real(null, "", href.startsWith("?") || href.startsWith("/") ? href : `/${href}`);
  for (const listener of listeners) listener();
}
window.history.pushState = (_state, _title, href) => navigate(String(href), "push");
window.history.replaceState = (_state, _title, href) => navigate(String(href), "replace");

const router = {
  push: (href: string) => navigate(href, "push"),
  replace: (href: string) => navigate(href, "replace"),
  back: () => navigate(`/credit-cards?${visited.pop() ?? ""}`, "replace"),
  forward: () => undefined,
  refresh: () => undefined,
  prefetch: () => undefined,
};

export const navigation = {
  useRouter: () => router,
  usePathname: () => "/credit-cards",
  useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, search, search)),
};

export function resetNavigation(query = "") {
  navigate(`/credit-cards?${query.replace(/^\?/, "")}`, "replace");
  visited.length = 0;
}

export const currentSearch = () => new URLSearchParams(search());
export const navigationRouter = router;
