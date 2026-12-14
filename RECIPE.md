# Vibe

A Herdr panel for Mistral Vibe: recover past sessions, send slash commands to the focused terminal, toggle tool permissions, enable/disable plugins, and manage MCP servers — without leaving the window.

![Vibe](preview.png)

## What you see

An overlay panel (opened from the command palette entry **"Vibe panel"**, which runs `mod.open {name: "vibe"}`) with a 34 px tab row — **Sessions, Context, Skills, Tools, Plugins, MCP** — and a scrollable body:

- **Sessions** — past Vibe sessions of the shown space, newest first: title, model and relative time ("5m ago"); a green dot marks a session already open in a Herdr tab. A **+ New Vibe session here** button starts `vibe` in the shown space's cwd.
- **Context** — a multi-line editor for `<shown space root>/AGENTS.md` — the project instructions Vibe loads at startup (the space's first live pane cwd, else its folder; the path is shown above the editor, with `· on <machine>` for a remote space). A **Save** button writes the file (created on first save); an "unsaved changes" / "saved" indicator sits at the right.
- **Skills** — all Vibe slash commands (`/model`, `/resume`, `/mcp`, …) grouped in collapsible categories (collapsed by default), each row showing the command and a one-line description.
- **Tools** — every builtin tool from `vibe config schema`, each with its current permission and a switch.
- **Plugins** — installed plugins with an on/off switch and description.
- **MCP** — servers from `[mcp_servers.*]` in `~/.vibe/config.toml` with a remove button, plus an add form (name + URL) and an Add button.

## How it behaves

- **Sessions**: reads `~/.vibe/logs/session/unified/` — `.session-index.json` merged with each session dir's fresher `listing-summary.json` (newer `updatedAt` wins). Local spaces read the files directly (`fs.readdir`, `readTextFile`); remote spaces are queried on their machine (`exec ls`, `readTextFile {on}`, `~` resolved there). The list is filtered to the shown space's live pane cwds (else its folder). Clicking a session resumes it in a new tab (`tab.new` with `argv: ["vibe", "--workdir", cwd, "--resume", id]`); clicking one with a green dot focuses its existing space/tab/pane instead. Reloads every 10 s and on `watchFolder(~/.vibe/logs/session/unified)`; also reloads 150 ms after the shown space changes.
- **Context**: the file is loaded when the shown space's root changes (a missing file shows an empty editor). Local spaces read with `readTextFile` and save with `writeTextFile(path, text, expected)` using the last read/written content as the guard (null = create the file); remote (ssh) spaces read with `readTextFile {on: machine}` and save by piping the UTF-8 content base64-encoded through `exec("sh", ["-c", 'printf %s "$1" | base64 -d > "$2"', "sh", b64, path], {on: machine})`, because `writeTextFile` is local-only. A failed save toasts and reloads what is actually on the machine.
- **Skills** (tab id `commands`, saved in `shared("vibe.tab")`): clicking a row sends the slash command to the **focused terminal** via `hc send <t> <cmd>` (toast if no terminal is focused).
- **Tools**: the switch writes `[tools.<name>] permission = "always" | "never"` into `~/.vibe/config.toml` (atomic `writeTextFile` with expected-content guard), then sends `/reload` to the focused terminal.
- **Plugins**: the switch edits the `enabled_plugins` / `disabled_plugins` string arrays in the same config file, then sends `/reload-plugins`. Plugins are discovered from the config lists plus `plugin.json` in `~/.vibe/logs/session/plugins/packages/` and `~/.vibe/remote-plugins/`.
- **MCP**: lists `[mcp_servers.*]` table names; remove runs `vibe mcp remove <name>`; the add form runs `vibe mcp add <name> --url <url>`.
- The chosen tab is kept in `shared("vibe.tab")`; collapsed command categories in `localStorage`.
- On start the mod adds `"vibe"` to `shared("workspace.panels")`, so a tab bar that reads it (e.g. a cloned `sheet-tabs` with a `panelButton("vibe", "Vibe", image("mods/vibe/vibe.svg").size(14))` line (an `image` element, so the colored logo is not tinted), like the author's `sheet-tabs-run`) shows a **Vibe** tab next to Files/Changes/Run; the panel block goes in the layout's `panel-body` stack with `props: {"bare": true}`. Open the panel once (palette) to register it on a fresh install.

## Adding Vibe to the + menu (Start an agent)

The tab bar's **+** button opens Herdr's `new-menu`, whose "Start an agent"
list comes from `knownAgents()`: the built-in program table plus
`programs.json` in the app home (`~/.config/herdr-app/programs.json`). A
shared mod can't ship `programs.json` — it lives in each person's app
home — so merge this entry into that file by hand:

```json
{
  "programs": {
    "vibe": {
      "name": "Vibe",
      "icon": "mods/vibe/vibe.svg",
      "tint": false,
      "run": ["vibe"]
    }
  }
}
```

With `vibe` on PATH the entry shows as installed in the + menu, with a
digit shortcut (1–9) like every other installed agent, and clicking it
runs `tab.new {argv: ["vibe"]}` in the shown space. `icon` is a path in the
app home, so it points at the mod's own `vibe.svg`. That svg is the full-color
Mistral logo, a picture rather than a one-color glyph, so `tint` is `false`:
Herdr then draws it with `image()` in its own colors instead of `svg()` in
the text color. The same entry also names and icons terminals that are
actually running `vibe` (agent list, pane headers, toasts), because the key
matches the process name. For the same reason, a cloned tab bar should draw
the button with `image("mods/vibe/vibe.svg")` (passing the element, not the
path, to a `panelButton` helper) so the logo keeps its colors.

## Built from

- One mod, `mods/vibe/`: `main.js` (the whole panel, ~620 lines), `mod.json` (`place: "none"`, title "Vibe", one `palette` entry "Vibe panel" → `mod.open`), `vibe.svg` (icon).
- Herdr API: `exec` (local `vibe config schema`, `vibe mcp add/remove`, remote `ls`/`sh`/`printf|base64` with `on`), `hc` (`send`), `run` (`tab.new`, `space.select`, `tab.select`, `pane.focus`), `readTextFile` (local and `on` a machine), `writeTextFile` (local only), `watchFolder`, `focused`/`spaces`/`panes`/`terminals` (live), `home`, `theme`, `notify`, `shared`/`setShared`, `checking`; `fs/promises` for local directory scans; gpui-kit `View`/`div` + gpui-base `h_flex`/`v_flex`/`InputState`/`Input`/`TextareaState`/`Textarea`. A small TOML-section parser/edit helper for `config.toml`, plus a UTF-8-safe base64 encoder (`b64utf8`) for remote writes.
- Requires the `vibe` CLI on PATH.

## Watch out

- The mod **writes outside its own folder**: it edits `~/.vibe/config.toml` (tools permissions, plugin lists) with an optimistic expected-content check, and writes `<space root>/AGENTS.md` on the shown space's machine (locally, or over ssh via `exec` for remote spaces). It **reads** `~/.vibe/logs/session/unified/`, the plugin package dirs, and the config. It **runs programs**: `vibe` (config schema, mcp add/remove, session resume in a new tab) and `hc send` into the focused terminal. It does not itself use the network.
- `writeTextFile` rejects on a stale snapshot — the panel keeps `cfgText` from its last read and surfaces failures as a toast.
- Remote spaces: session listing and config reads go through the machine's core; the local `fs` scans are only used for the local home.
- On hot reload, Herdr logs a warning that a render-time `cx.timer.after` task was stranded — harmless; the load loop is re-registered from `init`.
- Sessions are matched to open terminals by the vibe process (`report.app`/`program`/`argv`) and its cwd; the green dot reflects that mapping.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/vibe` passes.
- Copying `mods/vibe/` into `~/.config/herdr-app/mods/` makes the **"Vibe panel"** entry appear in the command palette; opening it shows the six tabs with no errors in `herdr-app status`.
- The Context tab shows `<space root>/AGENTS.md` of the shown space (local and remote alike), loads it on space switch, marks edits "unsaved changes", and Save writes the file (local: `writeTextFile`; remote: base64 over `exec {on}`); a missing file opens empty and is created on first save.
- The Sessions tab lists the shown space's past Vibe sessions; clicking one opens `vibe --workdir <cwd> --resume <id>` in a new tab; a session already open gets the green dot and focuses instead.
- Toggling a tool writes `permission` in `~/.vibe/config.toml` and sends `/reload`; the MCP add form runs `vibe mcp add`.
- With the `programs.json` snippet above merged and `vibe` on PATH, the + menu's "Start an agent" lists **Vibe** as installed, with a digit shortcut, and starts it in a new tab of the shown space.
