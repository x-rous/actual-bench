import { actualSignIn, isActualApiKey } from "./serverAuth";

describe("Direct sign-in: server password or Actual API key", () => {
  it("recognises Actual's API keys by the prefix its server gives every key", () => {
    expect(isActualApiKey("actual_fake-example-key")).toBe(true);
    expect(isActualApiKey("  actual_fake  ")).toBe(true);
    expect(isActualApiKey("my actual_password")).toBe(false);
    expect(isActualApiKey("")).toBe(false);
    expect(isActualApiKey(undefined)).toBe(false);
  });

  it("sends a key as the session token and a password as the password", () => {
    expect(actualSignIn(" actual_fake ")).toEqual({ sessionToken: "actual_fake" });
    expect(actualSignIn("hunter2")).toEqual({ password: "hunter2" });
  });
});
