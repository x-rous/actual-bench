/** @jest-environment jsdom */
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { getTransport } from "@/lib/actual";
import { useConnectionStore } from "@/store/connection";
import { useStagedStore } from "@/store/staged";
import { useKnownAccountGroups } from "./useAccountGroups";

jest.mock("@/lib/actual", () => ({ ...jest.requireActual("@/lib/actual"), getTransport: jest.fn() }));

const read = async (getAccountGroups?: () => Promise<unknown>) => {
  (getTransport as jest.Mock).mockReturnValue({ getAccountGroups });
  useStagedStore.getState().loadAccountGroups([]);
  useConnectionStore.setState({ instances: [{ id: "c", mode: "browser-api", label: "Test", baseUrl: "", budgetSyncId: "b", serverPassword: "" }], activeInstanceId: "c" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }), wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(() => useKnownAccountGroups(), { wrapper }), first = hook.result.current;
  await waitFor(() => expect(client.getQueryState(["accountGroups", "c"])?.status).not.toBe("pending"));
  return { first, hook };
};

it("knows the account groups only once the server has given them, also when there are none", async () => {
  const { first, hook } = await read(async () => [{ id: "g", name: "Daily" }]);
  expect(first).toBeUndefined();
  await waitFor(() => expect(Object.keys(hook.result.current ?? {})).toEqual(["g"]));
  const none = await read(async () => []);
  await waitFor(() => expect(none.hook.result.current).toEqual({}));
});

it("does not know them after a failed read or on a server without them", async () => {
  expect((await read(async () => { throw new Error("offline"); })).hook.result.current).toBeUndefined();
  expect((await read(undefined)).hook.result.current).toBeUndefined();
});
