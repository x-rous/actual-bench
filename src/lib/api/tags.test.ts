import type { ConnectionInstance } from "@/store/connection";
import { apiRequest } from "./client";
import { createTag, updateTag } from "./tags";

jest.mock("./client", () => ({ apiRequest: jest.fn() }));
const request = apiRequest as unknown as jest.Mock;
const connection = {} as ConnectionInstance;
const sent = () => request.mock.calls.at(-1)![2].body;

beforeEach(() => request.mockReset().mockResolvedValue({ data: { id: "t1", tag: "trip" } }));

it("a change of color or description alone never sends a name", async () => {
  await updateTag(connection, "t1", { color: "#ff0000" });
  expect(JSON.stringify(sent())).not.toContain('"tag":""');
  expect(JSON.stringify(sent())).toContain("#ff0000");
  await updateTag(connection, "t1", { name: "travel" });
  expect(JSON.stringify(sent())).toContain('"tag":"travel"');
});

it("a new tag is sent with its name", async () => {
  await createTag(connection, { name: "trip" });
  expect(JSON.stringify(sent())).toContain('"tag":"trip"');
});
