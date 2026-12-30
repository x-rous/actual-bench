import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ConnectionInstance } from "@/store/connection";
import { aiApi } from "../api";
import { ConnectedApps } from "./ConnectedApps";

/** The connected apps: how long each may be used, and what it called. */

jest.mock("../api", () => ({ MCP_CLIENTS_KEY: ["mcpClients"], aiApi: { apps: jest.fn(), appCalls: jest.fn(), connectApp: jest.fn(), disconnectApp: jest.fn() } }));
jest.mock("@/features/automations/components/EnrolConnection", () => ({ EnrolConnection: () => null, useEnrolledFingerprints: () => ({ data: { fingerprints: new Set(["f"]) } }) }));
jest.mock("@/lib/sync/connectionRef", () => ({ connectionFingerprint: () => "f" }));
jest.mock("@/hooks/useBudgetDateFormat", () => ({ useBudgetDateFormat: () => "yyyy-MM-dd" }));

const app = (id: string, expiresOn: string | null) => ({ id, label: `App ${id}`, connectionFingerprint: "f", access: "read", timeZone: "UTC", createdAt: "2026-01-01T00:00:00Z", lastUsedAt: null, expiresOn, address: null, budget: "Home" });
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ConnectedApps connection={{ label: "Home" } as ConnectionInstance} /></QueryClientProvider>);
beforeEach(() => { jest.mocked(aiApi.apps).mockResolvedValue({ clients: [app("one", null), app("two", "2020-01-31"), app("three", "2099-01-31")] } as never); });

it("says how long each app works, and which one is over", async () => {
  show();
  const [one, two, three] = await screen.findAllByRole("listitem");
  expect(one).not.toHaveTextContent(/until|ended/); expect(two).toHaveTextContent(/Its access ended with .*2020; connect it again/); expect(within(two).getByText("Expired")).toBeInTheDocument();
  expect(three).toHaveTextContent(/Works until the end of .*2099/); expect(within(three).queryByText("Expired")).toBeNull();
});

it("lists the calls of an app, and the failed ones alone", async () => {
  jest.mocked(aiApi.appCalls).mockResolvedValue({ calls: [{ id: 2, at: "2026-06-02T10:00:00Z", tool: "find", ok: false, sizeBytes: 100, tookMs: 40 }, { id: 1, at: "2026-06-01T10:00:00Z", tool: "get_loans", ok: true, sizeBytes: 2048, tookMs: 1500 }] });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Calls of App one" }));
  const table = await screen.findByRole("table");
  expect(aiApi.appCalls).toHaveBeenCalledWith("one"); expect(within(table).getByText("get_loans").closest("tr")).toHaveTextContent(/Worked2.0 KB1.5 s/);
  fireEvent.click(screen.getByText("Failed 1"));
  expect(within(table).queryByText("get_loans")).toBeNull(); expect(within(table).getByText("find")).toBeInTheDocument();
});

it("connects an app with a last day, or with none", async () => {
  jest.mocked(aiApi.connectApp).mockReturnValue(new Promise(() => {}));
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Connect an app" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trial" } });
  const last = screen.getByLabelText("Last day (optional)"); fireEvent.change(last, { target: { value: "2099-03-31" } }); fireEvent.blur(last);
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(aiApi.connectApp).toHaveBeenCalled());
  expect(jest.mocked(aiApi.connectApp).mock.calls[0][0]).toMatchObject({ label: "Trial", expiresOn: "2099-03-31" });
});

it("connects ChatGPT with an https address, and shows what it asks for", async () => {
  jest.mocked(aiApi.connectApp).mockReset().mockResolvedValue({ client: { ...app("gpt", null), access: "suggest", address: "https://bench.example.com" }, token: "abmcs_made-up" } as never);
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Connect an app" }));
  expect(screen.queryByLabelText("Address of this Bench")).toBeNull();
  fireEvent.click(screen.getByText("ChatGPT on the web")); fireEvent.change(screen.getByLabelText("Name"), { target: { value: "ChatGPT" } });
  const address = screen.getByLabelText("Address of this Bench"), button = screen.getByRole("button", { name: "Connect" });
  fireEvent.change(address, { target: { value: "http://192.168.1.5:3000" } }); expect(button).toBeDisabled();
  fireEvent.change(address, { target: { value: "https://bench.example.com" } }); fireEvent.click(button);
  expect(await screen.findByLabelText("Client secret")).toHaveTextContent("abmcs_made-up"); expect(screen.getByLabelText("Client ID")).toHaveTextContent("gpt"); expect(screen.getByLabelText("Server URL")).toHaveTextContent("https://bench.example.com/mcp");
  expect(jest.mocked(aiApi.connectApp).mock.calls[0][0]).toMatchObject({ address: "https://bench.example.com" });
});
