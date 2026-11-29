/** @jest-environment jsdom */
import { assertCanOpenEncryptedBudget, assertDirectBrowserApiEnvironment, isPlainHttpPage } from "./environment";

/** Direct mode on plain http:// (Bench opened by IP address, no HTTPS). */
describe("Direct mode environment", () => {
  const setSecure = (value: boolean) => Object.defineProperty(window, "isSecureContext", { value, configurable: true });
  const setIsolated = (value: boolean) => Object.defineProperty(window, "crossOriginIsolated", { value, configurable: true });

  afterEach(() => {
    setSecure(true);
    setIsolated(false);
  });

  it("lets Direct mode start on a plain-HTTP page that isn't cross-origin isolated", () => {
    setSecure(false);
    setIsolated(false);
    expect(() => assertDirectBrowserApiEnvironment()).not.toThrow();
    expect(isPlainHttpPage()).toBe(true);
  });

  it("does not report HTTPS or localhost as plain HTTP", () => {
    setSecure(true);
    expect(isPlainHttpPage()).toBe(false);
  });

  it("explains that encrypted budgets need HTTPS when the browser withholds Web Crypto", () => {
    const original = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", { value: { getRandomValues: original.getRandomValues.bind(original) }, configurable: true });
    try {
      expect(() => assertCanOpenEncryptedBudget()).toThrow(/Encrypted budgets need Actual Bench to be opened over HTTPS/);
    } finally {
      Object.defineProperty(globalThis, "crypto", { value: original, configurable: true });
    }
  });

  it("allows encrypted budgets where Web Crypto is available", () => {
    if (!globalThis.crypto?.subtle) return;
    expect(() => assertCanOpenEncryptedBudget()).not.toThrow();
  });
});
