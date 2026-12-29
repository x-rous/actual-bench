import { memo } from "react";
import { cn } from "@/lib/utils";
import { blocksOf, type Span } from "../lib/answerBlocks";

/** What is written as code and has a name for people. */
type Names = Readonly<Record<string, string>>;
function Spans({ spans, names }: { spans: Span[]; names?: Names }) {
  return spans.map((s, i) => s.code && names && Object.hasOwn(names, s.text) ? <span key={i} title={s.text} className="rounded bg-accent px-1.5 py-0.5 text-[0.92em] font-medium text-accent-foreground">{names[s.text]}</span> : s.code ? <code key={i} className="rounded bg-muted/70 px-1 py-0.5 font-mono text-[0.92em]">{s.text}</code> : s.bold ? <strong key={i} className="font-semibold">{s.text}</strong> : s.italic ? <em key={i}>{s.text}</em> : <span key={i}>{s.text}</span>);
}

/** An answer drawn as plain elements: no HTML, links or images from the model (see `answerBlocks`). */
export const Answer = memo(function Answer({ text, large, names }: { text: string; names?: Names; /** On its own page, where there is room. */ large?: boolean }) {
  return (
    <div className={cn("space-y-2.5 leading-relaxed break-words tabular-nums [&>:is(p,ol,ul)]:max-w-[76ch]", large ? "text-sm" : "text-[13px]")}>
      {blocksOf(text).map((block, i) => {
        switch (block.kind) {
          case "paragraph": return <p key={i} className="whitespace-pre-line"><Spans spans={block.spans} names={names} /></p>;
          case "heading": return <p key={i} className="pt-1 font-semibold"><Spans spans={block.spans} names={names} /></p>;
          case "code": return <pre key={i} className="overflow-x-auto rounded-md bg-muted/50 p-2 font-mono text-xs">{block.text}</pre>;
          case "list": {
            const List = block.ordered ? "ol" : "ul";
            return <List key={i} className={cn("space-y-1 pl-5", block.ordered ? "list-decimal" : "list-disc")}>{block.items.map((item, n) => <li key={n} style={{ marginLeft: item.depth * 16 }}><Spans spans={item.spans} names={names} /></li>)}</List>;
          }
          case "table": return (
            <div key={i} className="overflow-x-auto rounded-md border border-border">
              <table className="w-full text-xs">
                <thead><tr className="border-b border-border bg-muted/40">{block.header.map((cell, c) => <th key={c} scope="col" className={cn("px-2 py-1.5 font-medium", block.right[c] ? "text-right" : "text-left")}><Spans spans={cell} /></th>)}</tr></thead>
                <tbody>{block.rows.map((row, r) => <tr key={r} className="border-b border-border/50 last:border-0">{row.map((cell, c) => <td key={c} className={cn("px-2 py-1", block.right[c] && "text-right whitespace-nowrap")}><Spans spans={cell} /></td>)}</tr>)}</tbody>
              </table>
            </div>
          );
        }
      })}
    </div>
  );
});
