"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, Copy, Loader2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { SampleOutcome } from "../lib/modelTest";
import type { AiProvider } from "@/lib/ai/providers";
import { readModelKey } from "../lib/choice";
import { ModelSelect } from "./ModelSelect";

type Summary = { key: string; model: string; right: number; of: number; /** Not answered, because the provider failed: tokens, price and time are then not those of a full test. */ missed: number; tokens: number; cost: number | null; seconds: number };
const dollars = (cost: number | null) => (cost === null ? "" : `, $${cost.toFixed(4)}`);

const costOf = (outcomes: SampleOutcome[]) => (outcomes.some((o) => o.cost !== null) ? outcomes.reduce((a, o) => a + (o.cost ?? 0), 0) : null);

/** The full test of a model: sample questions on a made-up budget, one line for each, and what the models tested before came to. */
export function ModelTest({ providers, standard }: { providers: AiProvider[]; /** The default model, tested unless another is picked. */ standard: string }) {
  const [picked, setPicked] = useState("");
  const [past, setPast] = useState<Summary[]>([]);
  const modelKey = picked || standard;
  const [state, setState] = useState<{ outcomes: SampleOutcome[]; of: number; running: boolean; error: string | null } | null>(null);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  const [copied, setCopied] = useState(false);
  async function copy() {
    const { outcomesText } = await import("../lib/modelTest");
    try { await navigator.clipboard.writeText(outcomesText(readModelKey(modelKey)?.model ?? "", state?.outcomes ?? [])); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { toast.error("The results could not be copied."); }
  }

  /** With `rest`, only what has no answer yet is asked, so nothing is paid for twice. */
  async function start(rest = false) {
    const control = new AbortController(), picked = readModelKey(modelKey), provider = providers.find((p) => p.id === picked?.providerId);
    if (!picked || !provider) return;
    const using = { ...picked, baseUrl: provider.baseUrl };
    running.current = control;
    const kept = rest ? (state?.outcomes ?? []).filter((o) => !o.unanswered) : [];
    setState({ outcomes: kept, of: 0, running: true, error: null });
    let error: string | null = null;
    let done = kept;
    try {
      const { SAMPLES, testModel } = await import("../lib/modelTest");
      setState((s) => s && { ...s, of: SAMPLES.length });
      await testModel(using, control.signal, (outcome) => {
        const all = [...done, outcome];
        done = SAMPLES.flatMap((x) => all.find((o) => o.about === x.about) ?? []);
        setState((s) => s && { ...s, outcomes: done });
      }, undefined, SAMPLES.filter((x) => !kept.some((o) => o.about === x.about)));
      if (done.length === SAMPLES.length) {
        const summary = { key: modelKey, model: using.model, right: done.filter((o) => !o.problem).length, of: done.filter((o) => !o.unanswered).length, missed: done.filter((o) => o.unanswered).length, tokens: done.reduce((a, o) => a + o.tokens, 0), cost: costOf(done), seconds: done.reduce((a, o) => a + o.seconds, 0) };
        setPast((all) => [...all.filter((x) => x.key !== modelKey), summary]);
      }
    } catch (e) {
      error = `The test stopped: three questions in a row got no answer. ${(e as Error).message}`;
    }
    if (running.current === control) setState((s) => s && { ...s, running: false, error });
  }

  const outcomes = state?.outcomes ?? [], right = outcomes.filter((o) => !o.problem).length, answered = outcomes.filter((o) => !o.unanswered).length;
  const tokens = outcomes.reduce((a, o) => a + o.tokens, 0), cost = costOf(outcomes);
  return (
    <div className="space-y-2">
      <div className="space-y-1.5"><h3 className="text-xs font-medium">Compare models</h3>
        <p className="text-xs text-muted-foreground">Asks 17 questions about a made-up budget and checks the answers. Nothing of yours is sent. It uses about 200,000 tokens.</p></div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <div className="flex w-80 max-w-full"><ModelSelect ariaLabel="Model to test" providers={providers} value={modelKey} disabled={state?.running} onChange={(key) => { setPicked(key); setState(null); }} /></div>
        {state?.running
          ? <Button variant="outline" size="sm" onClick={() => running.current?.abort()}><Loader2 className="animate-spin" />Stop the test</Button>
          : <Button variant="outline" size="sm" disabled={!modelKey} onClick={() => void start()}>Test with sample questions</Button>}
        {state && !state.running && answered > 0 && state.of > answered && <Button variant="outline" size="sm" title="Only the questions without an answer are asked. The others stay as they are." onClick={() => void start(true)}>Ask the other {state.of - answered}</Button>}
        <span className="text-muted-foreground" role="status">{state && `${right} of ${answered} right${!state.running && state.of > answered ? `, ${state.of - answered} not answered` : ""}${state.running ? ", still asking…" : `, ${tokens.toLocaleString("en-US")} tokens${dollars(cost)}`}`}</span>
      </div>
      {state?.error && <p role="alert" className="text-xs text-destructive">{state.error}</p>}
      {outcomes.length > 0 && (
        <ul className="divide-y divide-border rounded-md border border-border text-xs">
          {outcomes.map((o) => (
            <li key={o.about} className="flex items-start gap-2 px-3 py-1.5">
              {o.unanswered ? <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-label="Not answered" /> : o.problem ? <XCircle className="mt-px h-3.5 w-3.5 shrink-0 text-destructive" aria-label="Wrong" /> : <CheckCircle2 className="mt-px h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="Right" />}
              <span className="min-w-0 flex-1">{o.about}{o.problem && <span className="block text-muted-foreground">{o.problem}</span>}{o.problem && o.said && <span className="mt-0.5 block break-words whitespace-pre-line text-muted-foreground">It said: “{o.said}”</span>}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">{o.seconds} s</span>
            </li>
          ))}
        </ul>
      )}
      {!state?.running && outcomes.length > 0 && <Button variant="outline" size="sm" title="Every question with what the model looked up and answered. Only the made-up budget is in it." onClick={() => void copy()}>{copied ? <Check /> : <Copy />}{copied ? "Copied" : "Copy the results"}</Button>}
      {past.length > 1 && (
        <table className="w-full text-xs">
          <caption className="pb-1 text-left text-muted-foreground">Tested since you opened this page</caption>
          <thead><tr className="border-b border-border text-left"><th scope="col" className="py-1 font-medium">Model</th><th scope="col" className="text-right font-medium">Right</th><th scope="col" className="text-right font-medium">Tokens</th><th scope="col" className="text-right font-medium">Price</th><th scope="col" className="text-right font-medium">Time</th></tr></thead>
          <tbody>{past.map((p) => <tr key={p.key} className="border-b border-border/50 tabular-nums"><th scope="row" className="py-1 text-left font-normal break-all">{p.model}</th><td className="text-right whitespace-nowrap">{p.right} of {p.of}{p.missed > 0 && <span className="text-muted-foreground">, {p.missed} not answered</span>}</td><td className="text-right">{p.tokens.toLocaleString("en-US")}</td><td className="text-right">{p.cost === null ? "-" : `$${p.cost.toFixed(4)}`}</td><td className="text-right">{p.seconds} s</td></tr>)}</tbody>
        </table>
      )}
    </div>
  );
}
