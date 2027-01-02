import { parseApiError } from "./utils";

describe("parseApiError", () => {
  it("shows the vault's own answer as it is, not as a server that could not be reached", () => {
    const error = Object.assign(new Error("Incorrect passphrase."), { fromVault: true });
    expect(parseApiError(error)).toBe("Incorrect passphrase.");
  });

  it("still explains a server that could not be reached", () => {
    expect(parseApiError(new Error("fetch failed"))).toBe("Cannot reach the server. Check the URL and that it is running.");
  });

  it("still reads a 401 from a server as a wrong API key", () => {
    expect(parseApiError(Object.assign(new Error("nope"), { status: 401 }))).toBe("Invalid API Key.");
  });

  it("names a problem with the budget's encryption key, without blaming the server's address", () => {
    const wrong = Object.assign(new Error("Unable to decrypt file with this password. Please try again."), { code: "decrypt-failure" });
    expect(parseApiError(wrong)).toBe("The budget's encryption password is wrong.");
    expect(parseApiError(new Error("refused", { cause: { code: "unsupported-key" } }))).toMatch(/newer encryption key.*Update Actual Bench/);
    // From the HTTP API server.
    expect(parseApiError({ kind: "api", status: 400, message: "check the header", code: "decrypt-failure" })).toBe("The budget's encryption password is wrong.");
  });
});
