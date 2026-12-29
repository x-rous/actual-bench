import { NextRequest } from "next/server";
import * as accountClasses from "@/app/api/account-classes/route";
import * as accountFlags from "@/app/api/account-flags/route";
import * as aiMemory from "@/app/api/ai/memory/route";
import * as aiSkills from "@/app/api/ai/skills/route";
import * as aiStatus from "@/app/api/ai/status/route";
import * as assets from "@/app/api/assets-debt/assets/route";
import * as debts from "@/app/api/assets-debt/debts/route";
import * as debt from "@/app/api/assets-debt/debts/[id]/route";
import * as debtSummary from "@/app/api/assets-debt/debts/[id]/summary/route";
import * as debtTracking from "@/app/api/assets-debt/debts/[id]/tracking/route";
import * as cashBufferSettings from "@/app/api/cash-buffer-settings/route";
import * as cashflowPlans from "@/app/api/cashflow-plans/route";
import * as creditCards from "@/app/api/credit-cards/route";
import * as payeeSuppressions from "@/app/api/payee-cleanup-suppressions/route";
import * as ruleDismissals from "@/app/api/rule-diagnostics-dismissals/route";
import * as savedQueries from "@/app/api/saved-queries/route";
import * as savedQuery from "@/app/api/saved-queries/[id]/route";

/**
 * Bench's own routes, answered inside this thread. The readers and calculators the pages use ask for Bench's data with
 * `fetch("/api/…")`, which means nothing without a browser. Here such a request goes straight to the route's own function, so a
 * lookup for an AI app reads exactly what the page reads. Only the routes listed can be reached, and only to read,
 * except while a change is carried out that the user or an app allowed to has said yes to.
 */

type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Response | Promise<Response>;

type Routes = Partial<Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", unknown>>;
/** Each with what may be done there besides reading, and that only while a change is carried out. */
const ROUTES: [pattern: string, route: Routes, writes: string, /** Asks with a body, and only reads and calculates. */ reads?: "POST"][] = [
  ["/api/account-classes", accountClasses, "PUT"], ["/api/account-flags", accountFlags, "PUT"], ["/api/assets-debt/assets", assets, "POST PUT PATCH DELETE"],
  ["/api/assets-debt/debts", debts, "POST"], ["/api/assets-debt/debts/:id", debt, "PATCH DELETE"], ["/api/assets-debt/debts/:id/tracking", debtTracking, ""], ["/api/assets-debt/debts/:id/summary", debtSummary, "", "POST"],
  ["/api/cash-buffer-settings", cashBufferSettings, "PUT"], ["/api/cashflow-plans", cashflowPlans, "PUT DELETE"], ["/api/credit-cards", creditCards, "POST"],
  ["/api/ai/status", aiStatus, ""], ["/api/payee-cleanup-suppressions", payeeSuppressions, ""], ["/api/rule-diagnostics-dismissals", ruleDismissals, ""],
  ["/api/ai/memory", aiMemory, "PATCH"], ["/api/ai/skills", aiSkills, "PATCH"], ["/api/saved-queries", savedQueries, "POST"], ["/api/saved-queries/:id", savedQuery, "DELETE"],
];

let writing = false;
/** Lets Bench's own data be written while `work` runs, and at no other time: a lookup can only ever read. */
export async function whileWriting<T>(work: () => Promise<T>): Promise<T> {
  writing = true;
  try { return await work(); } finally { writing = false; }
}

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
  const url = new URL(path, "http://bench.invalid"), method = init?.method ?? "GET";
  for (const [pattern, route, writes, reads] of ROUTES) {
    const params = match(pattern, url.pathname);
    if (params && (method === "GET" || method === reads || (writing && writes.split(" ").includes(method)))) return (route[method as "GET"] as Handler)(new NextRequest(url, { method, headers: init?.headers, body: init?.body as string | undefined }), { params: Promise.resolve(params) });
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
