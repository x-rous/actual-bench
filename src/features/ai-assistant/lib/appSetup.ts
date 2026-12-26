/** How to give an AI app the address and token of Bench's MCP server. Only text for the user to copy; nothing here is kept. */
export type SetupApp = "claude-code" | "claude-desktop" | "vscode" | "cursor" | "other";

export const SETUP_APPS: { value: SetupApp; label: string }[] = [
  { value: "claude-code", label: "Claude Code" }, { value: "claude-desktop", label: "Claude Desktop" }, { value: "vscode", label: "VS Code" }, { value: "cursor", label: "Cursor" }, { value: "other", label: "Other" },
];

const json = (value: unknown) => JSON.stringify(value, null, 2);

export function appSetup(app: SetupApp, url: string, token: string): { about: string; text: string } {
  const headers = { Authorization: `Bearer ${token}` };
  switch (app) {
    case "claude-code": return { about: "Run this in a terminal.", text: `claude mcp add --transport http actual-bench ${url} --header "Authorization: Bearer ${token}"` };
    case "claude-desktop": return {
      about: "Open Settings, Developer, Edit Config, add this to the file, and restart Claude. It needs Node.js on that computer.",
      text: json({ mcpServers: { "actual-bench": { command: "npx", args: ["-y", "mcp-remote", url, ...(url.startsWith("http://") ? ["--allow-http"] : []), "--header", "Authorization:${BENCH_AUTH}"], env: { BENCH_AUTH: `Bearer ${token}` } } } }),
    };
    case "vscode": return { about: "Run \"MCP: Open User Configuration\" and add this.", text: json({ servers: { "actual-bench": { type: "http", url, headers } } }) };
    case "cursor": return { about: "Add this to ~/.cursor/mcp.json.", text: json({ mcpServers: { "actual-bench": { url, headers } } }) };
    case "other": return { about: "Any app that supports MCP over Streamable HTTP and lets you set a header.", text: `Address: ${url}\nHeader: Authorization: Bearer ${token}` };
  }
}
