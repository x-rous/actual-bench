import { useEffect } from "react";
import { create } from "zustand";
import { SPENDING_LEADS, type SpendingLead } from "@/lib/ai/chatTypes";
import type { StatementFile } from "@/lib/ai/statement";
import type { AssistantSession } from "./lib/session";

export const ASSISTANT_HREF = "/assistant", SETTINGS_HREF = "/assistant/settings", CHANGES_HREF = "/assistant/changes", SKILLS_HREF = "/assistant/skills";
/** Each conversation has an address of its own; the page without one is a new conversation. */
export const conversationHref = (session: AssistantSession | null) => (session?.chat.messages.length ? `${ASSISTANT_HREF}?c=${encodeURIComponent(session.savedId())}` : ASSISTANT_HREF);
export const isAssistantPage = (pathname: string) => pathname === ASSISTANT_HREF || pathname.startsWith(`${ASSISTANT_HREF}/`);

type AssistantState = {
  isOpen: boolean;
  /** The provider and model the next question goes to; empty until one is chosen or the default is known. */
  providerId: string;
  model: string;
  /** The conversation that is open, and the connection it belongs to. The page and the panel show the same one. */
  session: AssistantSession | null;
  connectionId: string | null;
  /** A question not asked yet, so it survives going from the panel to the page. */
  draft: string;
  /** A statement attached to the question that is not asked yet. */
  file: StatementFile | null;
  /** The last page of Bench that was open, other than the assistant's own, and the one loan, card or asset open on it. What a new conversation offers goes by these. */
  path: string | null;
  record: { path: string; name: string } | null;
  /** Of the panel beside the page, in pixels. Kept in this browser. */
  width: number;
  setWidth: (width: number) => void;
  setOpen: (isOpen: boolean) => void;
  choose: (providerId: string, model: string) => void;
  /** A skill to run at once in the next new conversation of the page, as it would be typed. */
  toRun: string;
  setToRun: (typed: string) => void;
  setDraft: (draft: string) => void;
  setFile: (file: StatementFile | null) => void;
  /** Shows a conversation, ending an answer still being worked on in the one before it. */
  show: (connectionId: string, session: AssistantSession) => void;
  /** Ends the conversation when its budget is left. */
  leave: (connectionId: string) => void;
};

export const PANEL_MIN = 340, PANEL_MAX = 640, PANEL_NORMAL = 420;
const WIDTH = "actual-bench:ai-panel-width";
const fitting = (width: number) => Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, width)));
function savedWidth(): number {
  try { const width = Number(localStorage.getItem(WIDTH)); return width ? fitting(width) : PANEL_NORMAL; } catch { return PANEL_NORMAL; }
}

export const useAssistantStore = create<AssistantState>((set, get) => ({
  isOpen: false, providerId: "", model: "", session: null, connectionId: null, draft: "", toRun: "", file: null, path: null, record: null, width: PANEL_NORMAL,
  // The saved width is read when the panel opens, not while the page is first drawn, when there is no storage to read.
  setOpen: (isOpen) => set(isOpen ? { isOpen, width: savedWidth() } : { isOpen }),
  setWidth: (width) => {
    set({ width: fitting(width) });
    try { localStorage.setItem(WIDTH, String(fitting(width))); } catch { /* Storage is off: it lasts until the page is left. */ }
  },
  choose: (providerId, model) => set({ providerId, model }),
  setToRun: (toRun) => set({ toRun }),
  setDraft: (draft) => set({ draft }),
  setFile: (file) => set({ file }),
  show: (connectionId, session) => {
    const before = get().session;
    if (before !== session) before?.stop();
    set({ connectionId, session });
  },
  leave: (connectionId) => {
    // Also when no conversation was opened: what was open belongs to the budget that is left.
    set({ record: null });
    if (get().connectionId !== connectionId) return;
    get().session?.stop();
    set({ session: null, connectionId: null, draft: "", toRun: "", file: null });
  },
}));

/** What is open on the last page, if that page said so. */
export const recordOf = ({ path, record }: Pick<AssistantState, "path" | "record">): string | undefined => (record && record.path === path ? record.name : undefined);

/** For a page that shows one loan, card or asset: its name, or nothing while none is open. Kept when the page is left, for the assistant's own page. */
export function useAssistantRecord(name: string | null | undefined): void {
  useEffect(() => { useAssistantStore.setState({ record: name ? { path: window.location.pathname, name } : null }); }, [name]);
}

const LEAD = "actual-bench:ai-spending-lead";
/** Which figure an answer starts with when somebody asks what they spent. Kept in this browser. */
export function spendingLead(): SpendingLead {
  try { const saved = localStorage.getItem(LEAD); return SPENDING_LEADS.find((l) => l === saved) ?? "spent"; } catch { return "spent"; }
}
export function setSpendingLead(lead: SpendingLead): void {
  try { localStorage.setItem(LEAD, lead); } catch { /* Storage is off: the usual order is used. */ }
}

const CHANGES = "actual-bench:ai-changes";
/** Set when the browser could not keep the choice: it then holds until the page is loaded again. */
let chosenHere: boolean | null = null;
/** Whether the assistant may prepare changes. It never applies one. Kept in this browser. */
export function mayPrepareChanges(): boolean {
  if (chosenHere !== null) return chosenHere;
  try { return localStorage.getItem(CHANGES) !== "off"; } catch { return true; }
}
export function setMayPrepareChanges(on: boolean): void {
  try { localStorage.setItem(CHANGES, on ? "on" : "off"); chosenHere = null; } catch { chosenHere = on; }
}

/** Change the number when more kinds of data can be sent: everyone is then asked again. */
const AGREED = "actual-bench:ai-agreed-3";
/** A provider is agreed to at its address: the same name pointing somewhere else is asked about again. */
const agreementOf = (provider: { id: string; baseUrl: string }) => `${provider.id} ${provider.baseUrl}`;

export function hasAgreed(provider: { id: string; baseUrl: string }): boolean {
  try { return (JSON.parse(localStorage.getItem(AGREED) ?? "[]") as unknown[]).includes(agreementOf(provider)); } catch { return false; }
}
export function agree(provider: { id: string; baseUrl: string }): void {
  try {
    const known = JSON.parse(localStorage.getItem(AGREED) ?? "[]") as string[];
    localStorage.setItem(AGREED, JSON.stringify([...new Set([...known, agreementOf(provider)])].slice(-50)));
  } catch { /* Storage is off: it is asked again next time. */ }
}
