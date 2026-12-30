import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fullPageLoad } from "@/lib/auth/fullPageLoad";
import { aiApi } from "../api";
import { AppSignIn, type AppSignInProps } from "./AppSignIn";

jest.mock("../api", () => ({ aiApi: { answerSignIn: jest.fn() } }));
jest.mock("@/lib/auth/fullPageLoad", () => ({ fullPageLoad: jest.fn() }));
beforeEach(() => { jest.mocked(aiApi.answerSignIn).mockReset().mockResolvedValue({ url: "https://chatgpt.com/back" }); jest.mocked(fullPageLoad).mockReset(); });

const show = (props: AppSignInProps) => render(<QueryClientProvider client={new QueryClient()}><AppSignIn {...props} /></QueryClientProvider>);
const asked = { label: "My ChatGPT", budget: "Home", access: "suggest", query: "client_id=a" } as const;

it("says which app, budget and level, and goes back once with the answer", async () => {
  show(asked);
  expect(screen.getByText("My ChatGPT")).toBeInTheDocument(); expect(screen.getByText("Home")).toBeInTheDocument(); expect(screen.getByText("Read and suggest")).toBeInTheDocument(); expect(aiApi.answerSignIn).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(fullPageLoad).toHaveBeenCalledWith("https://chatgpt.com/back"));
  fireEvent.click(screen.getByRole("button", { name: "Allow" }));
  expect(jest.mocked(aiApi.answerSignIn).mock.calls.map((c) => c[0])).toEqual([{ query: "client_id=a", allow: true }]);
});

it("passes on a no, and offers nothing to allow when something is wrong", async () => {
  const { unmount } = show(asked);
  fireEvent.click(screen.getByRole("button", { name: "Do not allow" }));
  await waitFor(() => expect(fullPageLoad).toHaveBeenCalled()); expect(jest.mocked(aiApi.answerSignIn).mock.calls[0][0].allow).toBe(false);
  unmount(); show({ problem: "Bench does not know this app." });
  expect(screen.getByRole("alert")).toHaveTextContent("does not know"); expect(screen.queryByRole("button")).toBeNull();
});
