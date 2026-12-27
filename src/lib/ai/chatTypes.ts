/** Shared by the page and the chat route. */

/** The most model steps one question can take. The last one has to answer. */
export const MAX_STEPS = 12;

/** What one saved conversation can take, with its lookups and attached files. */
export const CONVERSATION_MAX_BYTES = 4_000_000;

/** What comes first when somebody asks what they spent. The other figure is always given too. */
export const SPENDING_LEADS = ["spent", "money-out"] as const;
export type SpendingLead = (typeof SPENDING_LEADS)[number];

/** Kept with each answer: which model wrote it and what the provider reported using. `cost` is in the provider's own unit (US dollars on OpenRouter). */
export type AssistantMetadata = { model: string; inputTokens: number; outputTokens: number; /** Of the input, the part the provider had kept from an earlier step, which costs much less. */ cachedTokens?: number; cost: number | null; /** The model reached its limit on length before it was done. */ cutShort?: boolean; /** The answer was written again: what these first steps say does not count any more. */ rewritten?: number };
