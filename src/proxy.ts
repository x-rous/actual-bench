import { NextResponse, type NextRequest } from "next/server";
import { authMode } from "@/lib/auth/authMode";
import { isOpenPath, safeNextPath } from "@/lib/auth/openPaths";
import { readSessionToken, setSessionCookie } from "@/lib/connectionVault/cookies";
import { getSessionDuration, hasSession } from "@/lib/connectionVault/session";
import type { VaultUnlockDuration } from "@/lib/connectionVault/unlockDuration";
import { CSP_NONCE_HEADER, contentSecurityPolicy, createNonce } from "@/lib/security/contentSecurityPolicy";

/**
 * Hardening headers on every page: other sites' windows can't hold a reference
 * to Bench's (COOP), and other sites can't embed Bench's resources (CORP).
 * Direct mode no longer needs cross-origin isolation (API 26.12.0 uses no
 * SharedArrayBuffer), so `Cross-Origin-Embedder-Policy` is not sent: it only
 * enabled isolation and is the header most likely to break proxied resources.
 */
const ISOLATION_HARDENING_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
} as const;

/**
 * The page where the user lets an AI app sign in, and the sign-in page on the way to it. The app may open them in a window of its own
 * and wait for it to come back, which COOP would cut off for good. Framing stays refused, and the page holds no budget data.
 */
function isAppSignIn(url: URL): boolean {
  return url.pathname === "/oauth/authorize" || (url.pathname === "/login" && safeNextPath(url.searchParams.get("next")).startsWith("/oauth/authorize?"));
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * True when a browser sent this state-changing API request from another site.
 * Such a request can fire without the user knowing (a form or `fetch` on any
 * page they visit), and the routes parse their body whatever the Content-Type
 * says, so it is refused here, in one place, before any route runs.
 *
 * Browsers say where a request came from in `Sec-Fetch-Site`; older ones only
 * in `Origin`, compared with the scheme and host the request was addressed to
 * (as the reverse proxy forwarded them). A request carrying neither header is
 * not from a browser page (curl, a script) and passes.
 */
export function isCrossSiteWrite(request: NextRequest): boolean {
  if (SAFE_METHODS.has(request.method)) return false;

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite) return fetchSite !== "same-origin" && fetchSite !== "none";

  const origin = request.headers.get("origin");
  if (!origin) return false;

  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return true; // "null" (sandboxed frames, file: pages) or garbage
  }

  // An http:// page on the same host is another origin than the https:// app.
  const scheme = externalScheme(request);
  if (scheme && originUrl.protocol !== scheme) return true;

  const hosts = [request.headers.get("x-forwarded-host"), request.headers.get("host")]
    .flatMap((value) => (value ?? "").split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  return !hosts.includes(originUrl.host);
}

/**
 * The scheme the browser used, when Bench can know it: the proxy's
 * `X-Forwarded-Proto`, or a direct HTTPS connection. A proxy that terminates
 * TLS without that header looks like plain HTTP, so then the scheme is unknown
 * and only the host is compared, rather than refusing its users' writes.
 */
function externalScheme(request: NextRequest): string | null {
  const forwarded = (request.headers.get("x-forwarded-proto") ?? "").split(",")[0]?.trim();
  if (forwarded) return `${forwarded.toLowerCase()}:`;
  return request.nextUrl.protocol === "https:" ? "https:" : null;
}

export const CSP_HEADER = "Content-Security-Policy";

/**
 * A page response with its own nonce. Next reads the policy from the request
 * headers to put the nonce on its scripts, and the browser from the response.
 * Static files under `/_next/` don't need one.
 */
function withContentSecurityPolicy(request: NextRequest): NextResponse {
  const nonce = createNonce();
  const policy = contentSecurityPolicy({ nonce, dev: process.env.NODE_ENV === "development" });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(CSP_NONCE_HEADER, nonce);
  requestHeaders.set(CSP_HEADER, policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(CSP_HEADER, policy);
  return response;
}

type Gate =
  | { kind: "pass"; session?: { token: string; duration: VaultUnlockDuration } }
  | { kind: "respond"; response: NextResponse };

const PASS: Gate = { kind: "pass" };

/**
 * The sign-in gate (RD-096). Signed in means the saved-connections vault is
 * unlocked for this browser: one password, one session. Pages send a signed-out
 * visitor to the sign-in page and back; API calls answer 401, marked so the
 * app can tell it apart from a budget server's own 401 and do the same.
 */
function signInGate(request: NextRequest): Gate {
  if (authMode() === "none") return PASS;

  const { pathname, search } = request.nextUrl;
  // Assets and the sign-in routes never need the session looked up.
  if (pathname !== "/login" && isOpenPath(pathname)) return PASS;

  const token = readSessionToken(request);
  const duration = hasSession(token) ? getSessionDuration(token) : null;
  const signedIn = !!token && !!duration;

  if (pathname === "/login") {
    if (!signedIn) return PASS;
    const next = safeNextPath(request.nextUrl.searchParams.get("next"));
    return { kind: "respond", response: NextResponse.redirect(new URL(next, request.url)) };
  }
  if (signedIn) return { kind: "pass", session: { token, duration } };

  if (pathname.startsWith("/api/")) {
    return {
      kind: "respond",
      response: NextResponse.json(
        { error: "Sign in to continue.", code: "SIGNED_OUT" },
        { status: 401, headers: { "X-Bench-Auth": "signed-out" } }
      ),
    };
  }
  const login = new URL("/login", request.url);
  // `/` only redirects on to the connect page, so go straight there after.
  login.searchParams.set("next", pathname === "/" ? "/connect" : `${pathname}${search}`);
  return { kind: "respond", response: NextResponse.redirect(login) };
}

export function proxy(request: NextRequest) {
  const isApi = request.nextUrl.pathname.startsWith("/api/");
  if (isApi && isCrossSiteWrite(request)) {
    return NextResponse.json({ error: "Cross-site request refused." }, { status: 403 });
  }

  const gate = signInGate(request);
  if (gate.kind === "respond") return gate.response;

  // The MCP endpoint, and where its apps get their tokens, answer programs, not pages.
  if (isApi || request.nextUrl.pathname === "/mcp" || request.nextUrl.pathname === "/oauth/token") return NextResponse.next();

  const response = request.nextUrl.pathname.startsWith("/_next/")
    ? NextResponse.next()
    : withContentSecurityPolicy(request);

  for (const [key, value] of Object.entries(ISOLATION_HARDENING_HEADERS)) {
    response.headers.set(key, value);
  }
  if (isAppSignIn(request.nextUrl)) response.headers.delete("Cross-Origin-Opener-Policy");

  // Every request keeps the session alive on the server; each page load also
  // renews the cookie's own expiry, so someone working without a break is not
  // signed out when the time they chose at sign-in runs out.
  if (gate.session) {
    setSessionCookie(request, response, gate.session.token, gate.session.duration);
  }

  return response;
}

export const config = {
  matcher: ["/(.*)"],
};
