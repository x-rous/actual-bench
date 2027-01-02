import type { ConnectionInstance } from "@/store/connection";
import { hasActual271 } from "./version";

it("asks the HTTP API server for its version, and knows that Direct runs Bench's own", () => {
  const http = (apiVersion?: string) => hasActual271({ mode: "http-api", apiVersion } as ConnectionInstance);
  expect(["27.1.0", "v27.2.1", "28.1.0", "26.12.1", undefined].map(http)).toEqual([true, true, true, false, false]);
  expect([hasActual271({ mode: "browser-api" } as ConnectionInstance), hasActual271(null)]).toEqual([true, false]);
});
