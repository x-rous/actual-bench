import { useAssistantStore } from "./store";

it("forgets what was open when the budget is left, also when no conversation was opened", () => {
  useAssistantStore.setState({ connectionId: null, record: { path: "/credit-cards", name: "Sample card" } });
  useAssistantStore.getState().leave("a");
  expect(useAssistantStore.getState().record).toBeNull();
});
