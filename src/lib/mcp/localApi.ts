import { NextRequest } from "next/server";
import * as accountClasses from "@/app/api/account-classes/route";
import * as accountFlags from "@/app/api/account-flags/route";
import * as assets from "@/app/api/assets-debt/assets/route";
import * as debts from "@/app/api/assets-debt/debts/route";
import * as debt from "@/app/api/assets-debt/debts/[id]/route";
import * as debtTracking from "@/app/api/assets-debt/debts/[id]/tracking/route";
import * as cashBufferSettings from "@/app/api/cash-buffer-settings/route";
import * as cashflowPlans from "@/app/api/cashflow-plans/route";
import * as creditCards from "@/app/api/credit-cards/route";

/**
 * Bench's own routes, answered inside this thread. The readers and calculators the pages use ask for Bench's data with
 * `fetch("/api/…")`, which means nothing without a browser. Here such a request goes straight to the route's own function, so a
 * lookup for an AI app reads exactly what the page reads. Only the routes listed can be reached, and only to read.
 */

type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Response | Promise<Response>;
const get = (route: { GET: unknown }) => route.GET as Handler;

const ROUTES: [pattern: string, handler: Handler][] = [
  ["/api/account-classes", get(accountClasses)], ["/api/account-flags", get(accountFlags)], ["/api/assets-debt/assets", get(assets)],
  ["/api/assets-debt/debts", get(debts)], ["/api/assets-debt/debts/:id", get(debt)], ["/api/assets-debt/debts/:id/tracking", get(debtTracking)],
  ["/api/cash-buffer-settings", get(cashBufferSettings)], ["/api/cashflow-plans", get(cashflowPlans)], ["/api/credit-cards", get(creditCards)],
];

function match(pattern: string, pathname: string): Record<string, string> | null {
  const want = pattern.split("/"), have = pathname.split("/");
  if (want.length !== have.length) return null;
  const params: Record<string, string> = {};
  for (const [i, part] of want.entries()) {
    if (part.startsWith(":")) params[part.slice(1)] = decodeURIComponent(have[i]);
    else if (part !== have[i]) return null;
  }
  return params;
}

export async function answerLocally(path: string, init?: RequestInit): Promise<Response> {
  const url = new URL(path, "http://bench.invalid");
  for (const [pattern, handler] of ROUTES) {
    const params = match(pattern, url.pathname);
    if (params && (init?.method ?? "GET") === "GET") return handler(new NextRequest(url), { params: Promise.resolve(params) });
  }
  throw new Error(`Bench's ${url.pathname} cannot be used here`);
}

const PATCHED = Symbol.for("actual-bench.localApi");

/** Lets this worker thread's `fetch` reach the routes above. Requests with a full address are not touched. */
export function installLocalApi(): void {
  const holder = globalThis as typeof globalThis & { [PATCHED]?: true };
  if (holder[PATCHED]) return;
  holder[PATCHED] = true;
  const outside = globalThis.fetch;
  globalThis.fetch = (input, init) => (typeof input === "string" && input.startsWith("/api/") ? answerLocally(input, init) : outside(input, init));
}
