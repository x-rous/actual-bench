/**
 * Reads the small part of Markdown an answer needs into plain data, which the page draws as ordinary elements. No HTML is ever
 * made from an answer, and links and images become their text: text hidden in a budget must not be able to produce something to
 * click, or an address that is fetched just by showing the answer.
 */
export type Span = { text: string; bold?: boolean; italic?: boolean; code?: boolean };
export type Block =
  | { kind: "paragraph" | "heading"; spans: Span[] }
  | { kind: "code"; text: string }
  | { kind: "list"; ordered: boolean; items: { depth: number; spans: Span[] }[] }
  | { kind: "table"; header: Span[][]; rows: Span[][][]; right: boolean[] };

export function spansOf(text: string): Span[] {
  const plain = text.replace(/!?\[([^\]]*)\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, "$1").replace(/<(https?:[^>\s]+)>/g, "$1");
  const spans: Span[] = [];
  const pattern = /`([^`]+)`|\*\*(.+?)\*\*|__(.+?)__|(?<![\w*])\*([^*\s](?:[^*]*[^*\s])?)\*(?![\w*])|(?<!\w)_([^_\s](?:[^_]*[^_\s])?)_(?!\w)/g;
  let at = 0;
  for (const m of plain.matchAll(pattern)) {
    if (m.index > at) spans.push({ text: plain.slice(at, m.index) });
    if (m[1] !== undefined) spans.push({ text: m[1], code: true });
    else if (m[2] !== undefined || m[3] !== undefined) spans.push({ text: m[2] ?? m[3], bold: true });
    else spans.push({ text: m[4] ?? m[5], italic: true });
    at = m.index + m[0].length;
  }
  if (at < plain.length) spans.push({ text: plain.slice(at) });
  return spans;
}

const ITEM = /^(\s*)(?:[-*+•]|(\d+)[.)])\s+(.*)$/;
const cellsOf = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
const isDivider = (line: string | undefined) => !!line && line.includes("-") && line.includes("|") && /^[\s|:-]+$/.test(line);
const isNumber = (text: string) => /^[-−+]?[\d.,\s]+%?$/.test(text.replace(/\*/g, "").trim());

/** Rows pasted as "a | b | c" without the divider Markdown asks for, as small models do. */
const isBareRow = (line: string | undefined, cells: number) => !!line && !ITEM.test(line) && cellsOf(line).length === cells;

export function blocksOf(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => { if (paragraph.length) blocks.push({ kind: "paragraph", spans: spansOf(paragraph.join("\n")) }); paragraph = []; };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flush();
      const code: string[] = [];
      for (i += 1; i < lines.length && !/^\s*```/.test(lines[i]); i += 1) code.push(lines[i]);
      blocks.push({ kind: "code", text: code.join("\n") });
    } else if (line.includes("|") && (isDivider(lines[i + 1]) || (cellsOf(line).length > 2 && isBareRow(line, cellsOf(line).length) && isBareRow(lines[i + 1], cellsOf(line).length)))) {
      flush();
      const divided = isDivider(lines[i + 1]), first = cellsOf(line);
      // Without a divider, a first row with a number in it is a row already, not the names of the columns.
      const header = divided || !/\d/.test(line) ? first : first.map(() => "");
      const rows: string[][] = header === first ? [] : [first];
      for (i += divided ? 2 : 1; i < lines.length && (divided ? lines[i].includes("|") : isBareRow(lines[i], first.length)); i += 1) rows.push(cellsOf(lines[i]));
      i -= 1;
      blocks.push({
        kind: "table", header: header.map(spansOf), rows: rows.map((r) => header.map((_, c) => spansOf(r[c] ?? ""))),
        right: header.map((_, c) => rows.length > 0 && rows.every((r) => !r[c] || r[c] === "-" || isNumber(r[c])) && rows.some((r) => r[c] && isNumber(r[c]))),
      });
    } else if (ITEM.test(line)) {
      flush();
      const ordered = ITEM.exec(line)![2] !== undefined;
      const items: { depth: number; text: string }[] = [];
      for (; i < lines.length; i += 1) {
        const item = ITEM.exec(lines[i]);
        if (item) items.push({ depth: Math.min(3, Math.floor(item[1].length / 2)), text: item[3] });
        else if (/^\s+\S/.test(lines[i]) && items.length) items[items.length - 1].text += ` ${lines[i].trim()}`;
        else if (!lines[i].trim() && ITEM.test(lines[i + 1] ?? "")) continue;
        else break;
      }
      i -= 1;
      blocks.push({ kind: "list", ordered, items: items.map((t) => ({ depth: t.depth, spans: spansOf(t.text) })) });
    } else if (/^#{1,6}\s+/.test(line)) { flush(); blocks.push({ kind: "heading", spans: spansOf(line.replace(/^#+\s+/, "")) }); }
    else if (!line.trim() || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) flush();
    else paragraph.push(line.replace(/^>\s?/, ""));
  }
  flush();
  return blocks;
}
