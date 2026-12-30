"use client";

import { useMutation } from "@tanstack/react-query";
import Image from "next/image";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fullPageLoad } from "@/lib/auth/fullPageLoad";
import type { McpAccess } from "@/lib/mcp/clients";
import { aiApi } from "../api";
import { ACCESS } from "../lib/access";

export type AppSignInProps = { problem: string } | { problem?: undefined; label: string; budget: string; access: McpAccess; query: string };

/** Where the user lets a connected app sign in. Nothing is given to the app before Allow is pressed. */
export function AppSignIn(props: AppSignInProps) {
  const answer = useMutation({ mutationFn: (allow: boolean) => aiApi.answerSignIn({ query: "query" in props ? props.query : "", allow }), onSuccess: ({ url }) => fullPageLoad(url) });
  // Leaving the page takes a moment; a second press would ask for a second code.
  const busy = answer.isPending || answer.isSuccess;
  return (
    <div className="flex w-full max-w-[27.6rem] flex-col">
      <div className="mb-7 flex justify-center"><Image src="/logo.png" alt="Actual Bench" width={160} height={40} priority /></div>
      <main className="space-y-5 rounded-xl border bg-card p-7 shadow-sm">
        {props.problem !== undefined ? (
          <><h1 className="text-base font-semibold tracking-tight">The app could not sign in</h1><p role="alert" className="text-sm text-muted-foreground">{props.problem}</p></>
        ) : (
          <>
            <div className="space-y-1"><h1 className="text-base font-semibold tracking-tight">Let ChatGPT use your budget?</h1><p className="text-xs text-muted-foreground">Allow this only if you started it yourself in ChatGPT just now.</p></div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">Connected as</dt><dd className="min-w-0 break-words">{props.label}</dd>
              <dt className="text-muted-foreground">Budget</dt><dd className="min-w-0 break-words">{props.budget}</dd>
              <dt className="text-muted-foreground">It may</dt><dd>{ACCESS.find((a) => a.value === props.access)?.label ?? "Read"}</dd>
            </dl>
            <p className="text-xs text-muted-foreground">{ACCESS.find((a) => a.value === props.access)?.about} What it reads goes to OpenAI. You can disconnect it at any time under AI Assistant, Settings, Connected apps.</p>
            {answer.error && <p role="alert" className="text-xs text-destructive">{answer.error.message}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="outline" disabled={busy} onClick={() => answer.mutate(false)}>Do not allow</Button>
              <Button disabled={busy} onClick={() => answer.mutate(true)}>{busy && <Loader2 className="animate-spin" />}Allow</Button>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
