import { z } from "zod";

/**
 * The AI providers Bench can connect to. Safe to import anywhere: no secrets, no I/O. A preset only fills in an address and
 * says how to talk to it; "custom" is any server with an OpenAI-compatible API.
 */

export const AI_PROVIDER_KINDS = ["openrouter", "anthropic", "openai", "ollama", "lmstudio", "custom"] as const;
export type AiProviderKind = (typeof AI_PROVIDER_KINDS)[number];

/** OpenRouter only: which upstream providers may receive the request. */
export const AI_PRIVACY_LEVELS = ["zero-retention", "no-collection", "any"] as const;
export type AiPrivacyLevel = (typeof AI_PRIVACY_LEVELS)[number];

export type AiProviderPreset = {
  kind: AiProviderKind;
  label: string;
  baseUrl: string;
  /** The address is part of the preset, so it is not asked for. */
  fixedUrl: boolean;
  key: "required" | "optional";
  /** Runs on the user's own machine or network when left at its usual address. */
  local: boolean;
  hint?: string;
};

export const AI_PROVIDER_PRESETS: Record<AiProviderKind, AiProviderPreset> = {
  openrouter: { kind: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", fixedUrl: true, key: "required", local: false, hint: "One key for models from many companies, paid from your OpenRouter balance." },
  anthropic: { kind: "anthropic", label: "Anthropic", baseUrl: "https://api.anthropic.com/v1", fixedUrl: true, key: "required", local: false, hint: "Needs an API key from the Claude Console. A Claude subscription does not include one." },
  openai: { kind: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", fixedUrl: true, key: "required", local: false, hint: "Needs an API key from the OpenAI platform. A ChatGPT subscription does not include one." },
  ollama: { kind: "ollama", label: "Ollama", baseUrl: "http://localhost:11434/v1", fixedUrl: false, key: "optional", local: true, hint: "Set OLLAMA_CONTEXT_LENGTH to 32000 or more. Ollama's default can be 4,000, which cuts questions off without saying so. If Bench runs in Docker, use your computer's address instead of localhost." },
  lmstudio: { kind: "lmstudio", label: "LM Studio", baseUrl: "http://localhost:1234/v1", fixedUrl: false, key: "optional", local: true, hint: "If Bench runs in Docker, use your computer's address instead of localhost." },
  custom: { kind: "custom", label: "Other (OpenAI-compatible)", baseUrl: "", fixedUrl: false, key: "optional", local: false, hint: "Any server with an OpenAI-compatible API, such as LiteLLM or vLLM. The address usually ends in /v1." },
};

export type AiProvider = {
  id: string;
  kind: AiProviderKind;
  label: string;
  baseUrl: string;
  /** Its main model. The default provider's is the default model. Empty until one is chosen. */
  model: string;
  /** Models listed first wherever one is picked. */
  favourites: string[];
  privacy: AiPrivacyLevel;
  isDefault: boolean;
  /** Switched off, nothing is sent to it; its key and settings stay. */
  enabled: boolean;
  /** Whether a key is stored. The key itself never leaves the server. */
  hasKey: boolean;
  createdAt: string;
  updatedAt: string;
};

const httpUrl = z.string().trim().max(500).refine((value) => {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
  } catch {
    return false;
  }
}, "Enter a full http:// or https:// address, without a user name or password in it");

export const aiProviderInput = z.object({
  kind: z.enum(AI_PROVIDER_KINDS),
  label: z.string().trim().min(1, "Enter a name").max(100),
  baseUrl: httpUrl.optional(),
  apiKey: z.string().trim().max(1000).optional(),
  model: z.string().trim().max(200).default(""),
  privacy: z.enum(AI_PRIVACY_LEVELS).default("no-collection"),
});
export type AiProviderInput = z.input<typeof aiProviderInput>;

/** `apiKey`: a string replaces the key, `null` removes it, left out keeps it. */
export const aiProviderPatch = z.object({
  label: z.string().trim().min(1, "Enter a name").max(100),
  baseUrl: httpUrl,
  apiKey: z.string().trim().min(1).max(1000).nullable(),
  model: z.string().trim().max(200),
  privacy: z.enum(AI_PRIVACY_LEVELS),
  isDefault: z.literal(true),
  enabled: z.boolean(),
  favourites: z.array(z.string().trim().min(1).max(200)).max(20, "Up to 20 favourites for each provider"),
}).partial();
export type AiProviderPatch = z.infer<typeof aiProviderPatch>;

export type AiModel = { id: string; name: string; contextLength: number | null };
