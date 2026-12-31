/** What a tag looks like when no colour was chosen for it, on the Tags page and in notes. */
export const DEFAULT_TAG_COLOR = "#E4D4FF";

/** Black or white text on a colour given as #rrggbb or #rgb, chosen as Actual chooses it, so that a tag looks the same in both. */
function textOn(color: string): string {
  const hex = color.length === 4 ? color.replace(/[^#]/g, "$&$&") : color;
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 >= 125 ? "#000000" : "#ffffff";
}
export function tagStyle(color: string | undefined): { backgroundColor: string; color: string } {
  const backgroundColor = color ?? DEFAULT_TAG_COLOR;
  return { backgroundColor, color: textOn(backgroundColor) };
}
