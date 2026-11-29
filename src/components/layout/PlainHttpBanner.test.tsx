import { fireEvent, render, screen } from "@testing-library/react";
import { PlainHttpBanner } from "./PlainHttpBanner";

let mode = "browser-api";
jest.mock("@/store/connection", () => ({ selectActiveInstance: (s: unknown) => s, useConnectionStore: () => ({ id: "c", mode, budgetSyncId: "b1" }) }));

describe("plain-HTTP notice", () => {
  const setSecure = (value: boolean) => Object.defineProperty(window, "isSecureContext", { value, configurable: true });

  beforeEach(() => {
    mode = "browser-api";
    sessionStorage.clear();
  });
  afterEach(() => setSecure(true));

  it("explains the trade-offs and links to built-in HTTPS on a plain-HTTP page in Direct mode", () => {
    setSecure(false);
    render(<PlainHttpBanner />);
    expect(screen.getByRole("status")).toHaveTextContent("open over plain HTTP");
    expect(screen.getByRole("link", { name: "Turn on built-in HTTPS" })).toHaveAttribute("href", expect.stringContaining("#built-in-https"));
  });

  it("stays dismissed for the rest of the session", () => {
    setSecure(false);
    const { unmount } = render(<PlainHttpBanner />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).toBeNull();
    unmount();
    render(<PlainHttpBanner />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("is not shown over HTTPS or localhost", () => {
    setSecure(true);
    render(<PlainHttpBanner />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("is not shown for HTTP API connections, whose browser never talks to Actual", () => {
    setSecure(false);
    mode = "http-api";
    render(<PlainHttpBanner />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
