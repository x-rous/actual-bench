import type { ConnectionInstance } from "@/store/connection";
import { apiRequest } from "./client";
import { createSchedule } from "./schedules";
import { createTag } from "./tags";

jest.mock("./client", () => ({ apiRequest: jest.fn() }));

const connection = {} as ConnectionInstance;

it("keeps the id of a new schedule and tag when the server answers with the id alone", async () => {
  jest.mocked(apiRequest).mockResolvedValue({ data: "new-id" });
  await expect(createSchedule(connection, { name: "Rent", date: "2027-01-01", postsTransaction: false })).resolves.toMatchObject({ id: "new-id", name: "Rent" });
  await expect(createTag(connection, { name: "home", color: "#336699" })).resolves.toEqual({ id: "new-id", name: "home", color: "#336699" });
});
