/** @jest-environment jsdom */
import { parseApiError } from "@/components/connect/utils";
import { needsFreshCopy, translateEngineError } from "./engineErrors";

describe("Actual engine errors in Bench's words", () => {
  const setSecure = (value: boolean) => Object.defineProperty(window, "isSecureContext", { value, configurable: true });
  afterEach(() => setSecure(true));

  it("reads the reason from the error code or, failing that, the message", () => {
    expect(needsFreshCopy(Object.assign(new Error("anything"), { code: "storage-lost" }))).toBe(true);
    expect(needsFreshCopy(new Error('The local copy of budget "x" is out of sync with the server. Delete the "x" folder'))).toBe(true);
    expect(needsFreshCopy(new Error("Opening budget did not finish within 45 seconds"))).toBe(false);
  });

  it("names a second tab instead of the budget's local folder id", () => {
    const error = translateEngineError(new Error('Budget "My-Budget-1a2b" is already open in another tab or window of this browser.'));
    expect(error.message).toMatch(/already open in another Actual Bench or Actual tab/);
    expect(error.message).not.toMatch(/1a2b/);
  });

  it("points a download that fails over plain HTTP to HTTPS, and only there", () => {
    const failed = Object.assign(new Error("Something went wrong trying to download that file, sorry!"), { code: "internal" });
    setSecure(false);
    expect(translateEngineError(failed).message).toMatch(/Open Actual Bench over HTTPS/);
    setSecure(true);
    expect(translateEngineError(failed)).toBe(failed);
  });

  it("reads the message from the plain objects the engine's worker rejects with", () => {
    const inUse = { type: "ServerError", message: "Cannot destructure property 'id' of 'wk(...)' as it is null.", name: "ServerError" };
    expect(translateEngineError(inUse).message).toMatch(/most likely open in another Actual Bench or Actual tab/);
    expect(translateEngineError({ type: "ServerError", message: "Something else" }).message).toBe("Something else");
  });

  it("keeps the original error as the cause", () => {
    const original = new Error("The API is already running. Call shutdown() before calling init() again.");
    expect(translateEngineError(original).cause).toBe(original);
  });

  it("is shown by the connect form as it is, not as a server that couldn't be reached", () => {
    const shown = parseApiError(translateEngineError(new Error('Budget "x" is already open in another tab or window of this browser.')));
    expect(shown).toMatch(/^This budget is already open in another Actual Bench or Actual tab/);
  });
});
