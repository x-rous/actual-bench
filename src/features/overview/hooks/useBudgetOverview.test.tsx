import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { WATCH_KEY } from "@/features/period-close/hooks/useWatch";
import { useBudgetOverview } from "./useBudgetOverview";

it("looks again whether a closed month changed when the page is refreshed", async () => {
  const client = new QueryClient(), again = jest.spyOn(client, "invalidateQueries"), wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useBudgetOverview(), { wrapper });
  await act(async () => { await result.current.refresh().catch(() => undefined); });
  expect(again).toHaveBeenCalledWith({ queryKey: WATCH_KEY });
});
