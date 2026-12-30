import { fireEvent, render, screen, within } from "@testing-library/react";
import { useAssistantStore } from "../store";
import { ASSISTANT_GUIDE_SECTIONS } from "./AssistantGuide";
import { AssistantHeader } from "./AssistantHeader";

const push = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
jest.mock("../api", () => ({ usePendingChanges: () => 2 }));
beforeEach(() => { push.mockClear(); useAssistantStore.setState({ draft: "", session: null }); });

it("has the same tabs on every page, with the open one marked and what is pending beside Changes", () => {
  for (const [view, name] of [["chat", "Chat"], ["skills", "Skills"], ["changes", /^Changes/], ["settings", "Settings"]] as const) {
    const { unmount } = render(<AssistantHeader view={view} />), tabs = within(screen.getByRole("navigation", { name: "AI Assistant" }));
    expect(tabs.getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual(["/assistant", "/assistant/skills", "/assistant/changes", "/assistant/settings"]);
    expect(tabs.getAllByRole("link").filter((l) => l.getAttribute("aria-current"))).toEqual([tabs.getByRole("link", { name })]);
    expect(tabs.getByText("2")).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Guide" })).toBeInTheDocument(); unmount();
  }
});

it("opens the guide, and puts an example in the question box without sending it", () => {
  render(<AssistantHeader view="skills" />); fireEvent.click(screen.getByRole("button", { name: "Guide" }));
  for (const [, label] of ASSISTANT_GUIDE_SECTIONS) { fireEvent.click(within(screen.getByRole("navigation", { name: "Guide sections" })).getByRole("button", { name: label })); expect(screen.getByRole("heading", { level: 2, name: label })).toBeInTheDocument(); }
  fireEvent.change(screen.getByLabelText("Search lookups"), { target: { value: "check_payments" } });
  fireEvent.click(screen.getByRole("button", { name: "Which subscriptions went up in price?" }));
  expect(useAssistantStore.getState().draft).toBe("Which subscriptions went up in price?"); expect(push).toHaveBeenCalledWith("/assistant"); expect(screen.queryByRole("dialog")).toBeNull();
});
