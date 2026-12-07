import { isActualApiKey, resolveActualSignIn } from "./serverAuth";

const answer = (status: number, body: unknown = null) =>
  jest.fn(async () => new Response(body === null ? null : JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("Direct sign-in: server password or Actual API key", () => {
  it("recognises Actual's API keys by the prefix its server gives every key", () => {
    expect(isActualApiKey("actual_fake-example-key")).toBe(true);
    expect(isActualApiKey("  actual_fake  ")).toBe(true);
    expect(isActualApiKey("my actual_password")).toBe(false);
    expect(isActualApiKey("")).toBe(false);
    expect(isActualApiKey(undefined)).toBe(false);
  });

  it("signs in with a password without asking the server anything", async () => {
    const fetchImpl = answer(200);
    await expect(resolveActualSignIn("http://actual:5006", "hunter2", fetchImpl)).resolves.toEqual({ password: "hunter2" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends a key the server accepts as the session token", async () => {
    const fetchImpl = answer(200, { status: "ok", data: [] });
    await expect(resolveActualSignIn("http://actual:5006/", " actual_fake ", fetchImpl)).resolves.toEqual({
      sessionToken: "actual_fake",
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://actual:5006/sync/list-user-files",
      expect.objectContaining({ headers: { "X-ACTUAL-TOKEN": "actual_fake" } })
    );
  });

  it("treats a secret the server refuses as a key as a password that starts with actual_", async () => {
    await expect(resolveActualSignIn("http://actual:5006", "actual_family", answer(401))).resolves.toEqual({
      password: "actual_family",
    });
    await expect(
      resolveActualSignIn("http://actual:5006", "actual_family", answer(200, { status: "error", reason: "unauthorized" }))
    ).resolves.toEqual({ password: "actual_family" });
  });

  it("keeps it a key when the server can't be asked, so the sign-in reports the real problem", async () => {
    const unreachable = jest.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(resolveActualSignIn("http://actual:5006", "actual_fake", unreachable)).resolves.toEqual({
      sessionToken: "actual_fake",
    });
  });
});
