# wix-studio-mcp

MCP server for the Wix Studio editor. It connects to a browser you are already signed in to and drives the editor's internal `documentServices` API: pages, sections, components, responsive layout, breakpoints, CSS and Velo code. 151 tools. The official Wix MCP is aggregated into the same process.

Full documentation, configuration and field notes: [github.com/dae2321/WIX-Studio-MCP](https://github.com/dae2321/WIX-Studio-MCP#readme)

## Install

```bash
npm install -g wix-studio-mcp
```

Or use it directly through `npx`.

## MCP client configuration

Default channel (dedicated Edge over CDP on `127.0.0.1:9222`):

```json
{
  "mcpServers": {
    "wix-studio": {
      "command": "npx",
      "args": ["-y", "wix-studio-mcp"]
    }
  }
}
```

WorkBuddy in-app browser:

```json
{
  "mcpServers": {
    "wix-studio": {
      "command": "npx",
      "args": ["-y", "wix-studio-mcp"],
      "env": { "WIX_AGENT": "workbuddy" }
    }
  }
}
```

For Doubao use `"WIX_AGENT": "doubao"`. For the Edge channel, launch Edge with remote debugging first (see `start-edge.ps1` in the repository).

## Verify

Call `wix_browser_status` and check `channel`, `mode` and `connected`.

## License

MIT
