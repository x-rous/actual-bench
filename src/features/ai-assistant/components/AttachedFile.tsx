"use client";

import { useRef } from "react";
import { FileText, Paperclip, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { plural } from "@/lib/ai/changes/directory";
import { formatDay } from "@/lib/financial-insights/period";
import { readStatement, spanOf, STATEMENT_MAX_BYTES, StatementError, type StatementFile } from "@/lib/ai/statement";

/** Reads a statement in the browser. Many banks still write files that are not UTF-8. */
export async function takeFile(file: File): Promise<StatementFile | null> {
  try {
    if (/\.pdf$/i.test(file.name)) throw new StatementError("A PDF has to be checked row by row. Open it in Bank Reconciliation instead.");
    if (file.size > STATEMENT_MAX_BYTES) throw new StatementError("This file is larger than 2 MB. Use a shorter period.");
    const bytes = await file.arrayBuffer(), text = new TextDecoder().decode(bytes);
    return readStatement(file.name, text.includes("\uFFFD") ? new TextDecoder("windows-1252").decode(bytes) : text);
  } catch (error) {
    toast.error(error instanceof StatementError ? error.message : "This file could not be read.");
    return null;
  }
}

export function AttachButton({ disabled, onFile }: { disabled: boolean; onFile: (file: StatementFile) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button type="button" variant="ghost" size="icon" className="shrink-0 rounded-full text-muted-foreground" aria-label="Attach a bank statement" title="Attach a bank statement: CSV, OFX, QFX or QIF" disabled={disabled} onClick={() => input.current?.click()}><Paperclip className="h-4 w-4" aria-hidden /></Button>
      <input ref={input} type="file" hidden aria-hidden tabIndex={-1} accept=".csv,.tsv,.txt,.ofx,.qfx,.qif,.pdf" onChange={async (e) => { const picked = e.target.files?.[0]; e.target.value = ""; const file = picked && (await takeFile(picked)); if (file) onFile(file); }} />
    </>
  );
}

/** The file beside a question, before and after it is sent. */
export function FileChip({ file, onRemove }: { file: StatementFile; onRemove?: () => void }) {
  const { from, to } = spanOf(file.entries);
  return (
    <div className="flex w-fit max-w-full min-w-0 items-center gap-2 rounded-lg border bg-background px-2.5 py-1.5 text-xs">
      <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="flex min-w-0 flex-wrap gap-x-2">
        <span className="max-w-full truncate font-medium" title={file.name}>{file.name}</span>
        <span className="text-muted-foreground tabular-nums">{plural(file.entries.length, "entry", "entries")}<span className="max-sm:hidden">, {formatDay(from)} to {formatDay(to)}</span></span>
      </span>
      {onRemove && <Button type="button" variant="ghost" size="icon-xs" className="-mr-1 shrink-0" aria-label={`Remove ${file.name}`} title="Remove" onClick={onRemove}><X aria-hidden /></Button>}
    </div>
  );
}
