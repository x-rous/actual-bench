/**
 * Structured error types used throughout the application.
 * Use discriminated unions so callers can narrow precisely.
 */

export type ValidationError = {
  kind: "validation";
  field: string;
  message: string;
};

export type DependencyError = {
  kind: "dependency";
  entityId: string;
  entityType: string;
  message: string;
};

export type ApiError = {
  kind: "api";
  status: number;
  message: string;
  /** Actual's own code, when actual-http-api (27.1.0+) gives one that is about the budget. */
  code?: string;
  raw?: unknown;
};

const BUDGET_CODES: ReadonlySet<unknown> = new Set(["missing-key", "decrypt-failure", "unsupported-key", "budget-not-found"]);
/**
 * The code to keep from an actual-http-api answer, ready to spread. Only those about the budget: its sign-in codes are about
 * that server's own password for Actual, and would read here as a refused API key.
 */
export function budgetCodeOf(answer: { code?: unknown }): { code?: string } {
  return BUDGET_CODES.has(answer.code) ? { code: answer.code as string } : {};
}

export type UnknownError = {
  kind: "unknown";
  message: string;
  raw?: unknown;
};

export type AppError = ValidationError | DependencyError | ApiError | UnknownError;

export function isApiError(e: AppError): e is ApiError {
  return e.kind === "api";
}

export function isValidationError(e: AppError): e is ValidationError {
  return e.kind === "validation";
}

export function isDependencyError(e: AppError): e is DependencyError {
  return e.kind === "dependency";
}

export function toUnknownError(raw: unknown): UnknownError {
  const message =
    raw instanceof Error ? raw.message : "An unexpected error occurred";
  return { kind: "unknown", message, raw };
}
