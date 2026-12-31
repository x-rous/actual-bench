import { DEFAULT_TAG_COLOR, tagStyle } from "./tagColor";

it("gives a tag its own colour, and one without the default of the Tags page", () => {
  expect(tagStyle("#2563eb")).toEqual({ backgroundColor: "#2563eb", color: "#ffffff" });
  expect(tagStyle(undefined)).toEqual({ backgroundColor: DEFAULT_TAG_COLOR, color: "#000000" });
});
it("chooses the text as Actual does", () => {
  expect(tagStyle("#16a34a").color).toBe("#ffffff");
  expect(tagStyle("#facc15").color).toBe("#000000");
});
