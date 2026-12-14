# herdr-mod-vibe

A Herdr panel for Mistral Vibe: recover past sessions, send slash commands,
toggle tools, and manage MCP servers — without leaving the window.

## What you see

A side panel (open it from the tab-bar button **Vibe**, or the palette entry
"Vibe panel") with six tabs:

- **Sessions** — past Vibe sessions of the shown space (local spaces read
  `~/.vibe/logs/session/unified/`; remote spaces are queried on their machine
  via `hc`). Click a session to resume it in a new tab
  (`vibe --workdir <cwd> --resume <id>`). A session already open in a Herdr
  tab gets a green dot; clicking it focuses that tab instead.
- **Context** — edit `<space root>/context.md` of the shown space (local or remote/ssh) in a multi-line editor; Save writes the file, created on first save if missing.
- **Commands** — all Vibe slash commands (`/model`, `/config`, `/resume`, …)
  grouped in collapsible categories (collapsed by default), sent to the
  focused terminal with `hc send`.
- **Tools** — every builtin tool from `vibe config schema` with a switch to
  set `permission = "always" | "never"` in `~/.vibe/config.toml`, then
  `/reload` in the focused Vibe terminal.
- **Plugins** — installed plugins (from `~/.vibe/logs/session/plugins/packages/`
  and `~/.vibe/remote-plugins/`, plus `enabled_plugins`/`disabled_plugins`)
  with an on/off switch that edits those config arrays, then sends
  `/reload-plugins` to the focused Vibe terminal.
- **MCP** — MCP servers from `[mcp_servers.*]` in `~/.vibe/config.toml`,
  with remove buttons and an add form (`vibe mcp add <name> --url <url>`).

## Install

Copy this folder to `~/.config/herdr-app/mods/vibe/`. Herdr hot-reloads it;
add a `vibe` block to a layout's panel stack (like `files`/`changes`) or open
it from the palette with "Vibe panel".

## Files

- `main.js` — the panel
- `mod.json` — placement (`none`; dock via layout or palette) + palette entry
- `vibe.svg` — tab-bar button icon

Requires the `vibe` CLI on PATH (for `--resume`, `config schema`, `mcp`).
