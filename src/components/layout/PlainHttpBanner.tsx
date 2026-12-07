"use client";

import { useState, useSyncExternalStore } from "react";
import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isPlainHttpPage } from "@/lib/actual/browser/environment";
import { selectActiveInstance, useConnectionStore } from "@/store/connection";

const BUILT_IN_HTTPS_DOCS = "https://x-rous.github.io/actual-bench/administration/configuration/#built-in-https";
/** Not secret: only remembers, for this tab's session, that the notice was dismissed. */
const DISMISSED_KEY = "actual-bench:plain-http-notice-dismissed";

const noSubscription = () => () => {};

function wasDismissed(): boolean {
  try { return sessionStorage.getItem(DISMISSED_KEY) === "1"; } catch { return false; }
}

/**
 * Direct mode works on a plain-HTTP page (Bench opened by IP address, no
 * HTTPS), with Actual's engine keeping the budget in IndexedDB rather than OPFS. This notice says what that costs
 * and how to fix it, without blocking anything.
 */
export function PlainHttpBanner() {
  const connection = useConnectionStore(selectActiveInstance);
  const isDirect = connection?.mode === "browser-api";
  // Browser-only facts: the server render can't know how the browser
  // connected, so it renders nothing and the client fills in after hydration.
  const plainHttp = useSyncExternalStore(noSubscription, isPlainHttpPage, () => false);
  const dismissedEarlier = useSyncExternalStore(noSubscription, wasDismissed, () => true);
  const [dismissedNow, setDismissedNow] = useState(false);

  if (!isDirect || !plainHttp || dismissedEarlier || dismissedNow) return null;

  const dismiss = () => {
    setDismissedNow(true);
    try { sessionStorage.setItem(DISMISSED_KEY, "1"); } catch { /* storage unavailable */ }
  };

  return (
    <div role="status" className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300">
      <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>
        Actual Bench is open over plain HTTP, so your Actual server password or API key crosses your network unencrypted, encrypted budgets can&apos;t open, and very large budgets may not fit in this browser&apos;s storage.{" "}
        <a href={BUILT_IN_HTTPS_DOCS} target="_blank" rel="noopener noreferrer" className="font-medium underline underline-offset-2">
          Turn on built-in HTTPS
        </a>
      </span>
      <Button variant="ghost" size="xs" className="ml-auto" onClick={dismiss}>Dismiss</Button>
    </div>
  );
}
