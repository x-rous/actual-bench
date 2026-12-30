/** What the AI Assistant used, added up by month and model. Counts only: never what was asked or answered. */

/** One request to a model, as its provider reported it. `cost` is null where the provider names none. */
export type ModelUse = { inputTokens: number; outputTokens: number; cachedTokens: number; cost: number | null; tookMs: number };

export type AiUsageRow = {
  /** YYYY-MM, by the calendar of whoever asked. */
  month: string;
  providerId: string; provider: string; model: string;
  questions: number; requests: number;
  inputTokens: number; outputTokens: number; /** Of the input, what the provider had kept and charged less for. */ cachedTokens: number;
  /** In US dollars, of the requests that came with a cost. */
  cost: number; costedRequests: number;
  tookMs: number;
};

export type UsageSum = Pick<AiUsageRow, "questions" | "requests" | "inputTokens" | "outputTokens" | "cachedTokens" | "cost" | "costedRequests" | "tookMs">;

export function sumUsage(rows: readonly UsageSum[]): UsageSum {
  const total = (key: keyof UsageSum) => rows.reduce((sum, r) => sum + r[key], 0);
  return { questions: total("questions"), requests: total("requests"), inputTokens: total("inputTokens"), outputTokens: total("outputTokens"), cachedTokens: total("cachedTokens"), cost: total("cost"), costedRequests: total("costedRequests"), tookMs: total("tookMs") };
}
