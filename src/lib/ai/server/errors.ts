import { APICallError, RetryError } from "ai";
import { OutboundBlockedError } from "@/lib/security/outboundGuard";
import type { AiProvider } from "../providers";

/**
 * What went wrong with a model request, in fixed words. A provider's own message is never passed on: some repeat part of the key,
 * and any of them could repeat the question or the budget data in it.
 */
export type AiFailure = { code: string; message: string };

const byStatus = (status: number, provider: AiProvider): AiFailure => {
  const name = provider.label;
  switch (status) {
    case 400:
    case 422: return { code: "REJECTED", message: `${name} did not accept the request. The conversation may be too long for this model, or the model may not support tools. Start a new conversation or choose another model.` };
    case 401: return { code: "KEY", message: `${name} did not accept the API key. Check it in the AI Assistant's settings.` };
    case 402: return { code: "CREDIT", message: `${name} says there is not enough credit for this request.` };
    case 403: return { code: "FORBIDDEN", message: `${name} refused the request. The key may have a spending limit, or may not allow this model.` };
    case 404: return { code: "MODEL", message: provider.kind === "openrouter" ? "No company on OpenRouter offers this model with your privacy setting. Choose another model, or change the privacy setting." : `${name} does not have this model, or its address is not right.` };
    case 408:
    case 504: return { code: "TIMEOUT", message: `${name} took too long to answer. Try again.` };
    case 413: return { code: "TOO_LONG", message: "The conversation is too long for this model. Start a new one." };
    case 429: return { code: "BUSY", message: `${name} is limiting requests right now, or the account is out of credit. Wait a little and try again.` };
    default:
      if (status >= 500) return { code: "DOWN", message: provider.kind === "openrouter" ? "The model is not available right now. Try again, or choose another model." : `${name} has a problem right now. Try again in a little while.` };
      return { code: "UNKNOWN", message: `${name} answered with an error (${status}).` };
  }
};

/** Some models write a lookup so badly that the company running them ends the answer. That is not an outage. */
const BAD_CALL = /malformed[ _]?(?:function|tool)[ _]?call/i;
const wroteBadCall = (error: unknown): boolean => { try { return BAD_CALL.test(APICallError.isInstance(error) ? error.responseBody ?? "" : JSON.stringify(error) ?? ""); } catch { return false; } };

export function statusOf(error: unknown): number | null {
  if (APICallError.isInstance(error)) return error.statusCode ?? null;
  // An error inside a stream that began well arrives as plain data, with the status in `code`.
  const code = (error as { code?: unknown } | null)?.code ?? (error as { error?: { code?: unknown } } | null)?.error?.code;
  const status = typeof code === "string" ? Number(code) : code;
  return typeof status === "number" && status >= 400 && status < 600 ? status : null;
}

/** For the log: the status and the kind of failure. Only a plain code word gets through, never a sentence of the provider's. */
export function detailOf(error: unknown): string {
  if (RetryError.isInstance(error)) return detailOf(error.lastError);
  // The library wraps an error from inside an answer, and keeps what came in `data`.
  const { metadata, native_finish_reason } = ((error as { data?: unknown } | null)?.data ?? error ?? {}) as { metadata?: { error_type?: unknown; provider_code?: unknown } | null; native_finish_reason?: unknown };
  const words = [metadata?.error_type, metadata?.provider_code, native_finish_reason].filter((x) => typeof x === "string" && /^[A-Za-z_]{3,40}$/.test(x));
  return [statusOf(error), ...words].filter((x) => x !== null).map((x) => ` ${x}`).join("");
}

export function describeAiError(error: unknown, provider: AiProvider): AiFailure {
  if (RetryError.isInstance(error)) return describeAiError(error.lastError, provider);
  if (wroteBadCall(error)) return { code: "BAD_CALL", message: "The model wrote a lookup that could not be read. Ask again, or choose another model." };
  const status = statusOf(error);
  if (status !== null) return byStatus(status, provider);
  const chain: unknown[] = [];
  for (let e: unknown = error; e && chain.length < 5; e = (e as { cause?: unknown }).cause) chain.push(e);
  if (chain.some((e) => e instanceof OutboundBlockedError)) return { code: "BLOCKED", message: "Bench does not connect to that address." };
  if (chain.some((e) => (e as { name?: string }).name === "TimeoutError" || (e as { name?: string }).name === "AbortError")) return byStatus(408, provider);
  if (APICallError.isInstance(error) || chain.some((e) => e instanceof TypeError || typeof (e as { code?: unknown }).code === "string")) {
    return { code: "UNREACHABLE", message: `Bench could not reach ${provider.label}. Check that it is running and that its address works from the computer Bench runs on.` };
  }
  return { code: "UNKNOWN", message: `The answer from ${provider.label} could not be read. Try again, or choose another model.` };
}
