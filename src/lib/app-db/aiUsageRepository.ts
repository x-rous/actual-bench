import type { AiUsageRow, ModelUse } from "@/lib/ai/usage";
import type { SqliteDatabase } from "./types";

const whole = (n: number) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

/** Adds one request to the month and model it belongs to. */
export function addAiUsage(db: SqliteDatabase, { month, provider, model, question, use }: { month: string; provider: { id: string; label: string }; model: string; /** It is the first of a question, not a further step. */ question: boolean; use: ModelUse }): void {
  const cost = use.cost !== null && Number.isFinite(use.cost) && use.cost >= 0 ? use.cost : null;
  db.prepare(`INSERT INTO ai_usage (month, provider_id, provider, model, questions, requests, input_tokens, output_tokens, cached_tokens, cost, costed_requests, took_ms)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(month, provider_id, model) DO UPDATE SET provider = excluded.provider, questions = questions + excluded.questions, requests = requests + 1,
      input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens, cached_tokens = cached_tokens + excluded.cached_tokens,
      cost = cost + excluded.cost, costed_requests = costed_requests + excluded.costed_requests, took_ms = took_ms + excluded.took_ms`)
    .run(month, provider.id, provider.label, model, question ? 1 : 0, whole(use.inputTokens), whole(use.outputTokens), whole(use.cachedTokens), cost ?? 0, cost === null ? 0 : 1, whole(use.tookMs));
}

/** Every month and model, the newest month first and in it the one that used the most. */
export function listAiUsage(db: SqliteDatabase): AiUsageRow[] {
  return db.prepare(`SELECT month, provider_id AS providerId, provider, model, questions, requests, input_tokens AS inputTokens, output_tokens AS outputTokens, cached_tokens AS cachedTokens, cost, costed_requests AS costedRequests, took_ms AS tookMs
    FROM ai_usage ORDER BY month DESC, input_tokens + output_tokens DESC, model`).all<AiUsageRow>();
}
