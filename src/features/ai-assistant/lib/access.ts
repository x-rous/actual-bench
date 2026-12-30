import type { McpAccess } from "@/lib/mcp/clients";

/** What a connected app may do, in the words shown when it is connected and when it signs in. */
export const ACCESS: { value: McpAccess; label: string; about: string; short: string }[] = [
  { value: "read", label: "Read", short: "Reads", about: "It can look things up, and nothing else." },
  { value: "suggest", label: "Read and suggest", short: "Reads and suggests changes to", about: "It can also prepare changes. They wait here in Bench, under Changes, until you apply or decline them." },
  { value: "change", label: "Read and change", short: "Reads and changes", about: "It can also apply the changes it prepared, and undo them. What cannot be undone still waits for you. Whether you are asked before each one is up to that app." },
];
