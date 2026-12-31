import type { LedgerEntry } from "@/lib/transactions/ledger";
import type { Account, Category, CategoryGroup, Payee } from "@/types/entities";
import type { Budget } from "../hooks/useLedger";

/** Made-up names and entries for the tests of this page. */
const accounts: Account[] = [{ id: "bank", name: "Bank", offBudget: false, closed: false }, { id: "card", name: "Card", offBudget: false, closed: false }, { id: "loan", name: "Loan", offBudget: true, closed: false }];
const groups: CategoryGroup[] = [{ id: "daily", name: "Daily", isIncome: false, hidden: false, categoryIds: ["food", "fun"] }], categories: Category[] = [{ id: "food", name: "Food", groupId: "daily", isIncome: false, hidden: false }, { id: "fun", name: "Fun", groupId: "daily", isIncome: false, hidden: false }];
const payees: Payee[] = [{ id: "shop", name: "Shop" }, { id: "to-card", name: "Card", transferAccountId: "card" }];
const by = <T extends { id: string }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]));
export const testBudget: Budget = { accounts, groups, categories, payees, rules: [], schedules: [], tags: [{ id: "trip", name: "Trip", color: "#ffcc00" }], groupNames: new Map([["daily", "Daily"]]), tagColors: new Map([["Trip", "#ffcc00"]]), names: { accounts: by(accounts), categories: by(categories), payees: by(payees) }, classes: new Map([["bank", "bank"], ["card", "credit-card"], ["loan", "loan"]]) };
export const testEntry = (id: string, more: Partial<LedgerEntry> = {}): LedgerEntry => ({ id, accountId: "bank", accountName: "Bank", date: "2026-11-03", amountMinor: -10_000, payeeId: "shop", payeeName: "Shop", categoryId: "food", categoryName: "Food", notes: null, transferId: null, cleared: false, reconciled: false, scheduleId: null, importedPayee: null, imported: false, isParent: false, parentId: null, matched: true, lines: [], ...more });
export const testSplit = (id: string, more: Partial<LedgerEntry> = {}) => testEntry(id, { isParent: true, categoryId: null, categoryName: null, matched: false, lines: [testEntry(`${id}-a`, { parentId: id, amountMinor: -7_000 }), testEntry(`${id}-b`, { parentId: id, amountMinor: -3_000, categoryId: "fun", categoryName: "Fun" })], ...more });
