import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChangeRecord } from "@/lib/ai/changes/types";
import type { ConnectionInstance } from "@/store/connection";
import { carryOut, NotRecorded } from "../lib/changes";
import { ChangeDetails } from "./ChangeCard";

// It loads the chat library, which this test has no use for.
jest.mock("../lib/session", () => ({}));
jest.mock("../lib/changes", () => ({ ...jest.requireActual("../lib/changes"), carryOut: jest.fn() }));

const record = (id: string) => ({ id, state: "waiting", outcome: null, decidedAt: null, plan: { title: `Change ${id}`, warnings: [], items: [{ what: "Payee", now: "A", next: "B", steps: [] }] } }) as unknown as ChangeRecord;

it("leads away from no card while what came of one of them is not recorded", async () => {
  let fail!: (error: Error) => void, kept!: (record: ChangeRecord) => void;
  jest.mocked(carryOut).mockReturnValue(new Promise((_, reject) => { fail = reject; }));
  const connection = { budgetSyncId: "b" } as ConnectionInstance;
  render(<QueryClientProvider client={new QueryClient()}>{["1", "2"].map((id) => <ChangeDetails key={id} record={record(id)} connection={connection} link={<a href="#x">Open {id}</a>} />)}</QueryClientProvider>);
  expect(screen.getAllByRole("link")).toHaveLength(2);

  fireEvent.click(screen.getAllByRole("button", { name: /^Apply/ })[0]);
  await waitFor(() => expect(screen.queryAllByRole("link")).toHaveLength(0));
  fail(new NotRecorded(() => new Promise((resolve) => { kept = resolve; })));
  const again = await screen.findByRole("button", { name: "Record it again" });
  expect(screen.queryAllByRole("link")).toHaveLength(0);

  fireEvent.click(again);
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  kept(record("1"));
  await waitFor(() => expect(screen.getAllByRole("link")).toHaveLength(2));
});
