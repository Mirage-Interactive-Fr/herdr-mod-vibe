// Vibe helper panel: past sessions to resume, slash commands for the focused
// terminal, and MCP servers from ~/.vibe/config.toml.

import * as fs from "fs/promises";
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { exec, hc, run, theme, focused, spaces, panes, terminals, home, readTextFile, writeTextFile, watchFolder, notify, checking, shared, setShared } from "herdr";

const HOME = () => home();
const CONFIG = () => HOME() + "/.vibe/config.toml";

const TABS = [
  ["sessions", "Sessions"],
  ["context", "Context"],
  ["commands", "Skills"],
  ["tools", "Tools"],
  ["plugins", "Plugins"],
  ["mcp", "MCP"],
];

// Add/remove a name in a top-level TOML string array (enabled_plugins & co).
function editPluginList(toml, key, name, add) {
  const re = new RegExp("^" + key + "\\s*=\\s*\\[[^\\]]*\\]", "m");
  const m = toml.match(re);
  if (!m) {
    if (!add) return toml;
    return toml.replace(/\s*$/, "") + `\n${key} = ["${name}"]\n`;
  }
  let items = (m[0].match(/"([^"]*)"/g) ?? []).map((s) => s.slice(1, -1)).filter((i) => i !== name);
  if (add) items.push(name);
  return toml.slice(0, m.index) + `${key} = [${items.map((i) => `"${i}"`).join(", ")}]` + toml.slice(m.index + m[0].length);
}

function pluginLists(toml) {
  const get = (key) => {
    const m = toml.match(new RegExp("^" + key + "\\s*=\\s*\\[([^\\]]*)\\]", "m"));
    return m ? (m[1].match(/"([^"]*)"/g) ?? []).map((s) => s.slice(1, -1)) : [];
  };
  return { enabled: get("enabled_plugins"), disabled: get("disabled_plugins") };
}

// Set [tools.<name>] permission in a TOML text, preserving everything else.
function setToolPermission(toml, name, perm) {
  const secRe = new RegExp("^\\[tools\\." + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\]\\s*$", "m");
  const m = toml.match(secRe);
  if (m) {
    const start = m.index + m[0].length;
    const rest = toml.slice(start);
    const next = rest.search(/^\[/m);
    const end = next === -1 ? toml.length : start + next;
    let sec = toml.slice(start, end);
    if (/^permission\s*=/m.test(sec)) sec = sec.replace(/^permission\s*=.*$/m, `permission = "${perm}"`);
    else sec = `\npermission = "${perm}"` + sec;
    return toml.slice(0, start) + sec + toml.slice(end);
  }
  return toml.replace(/\s*$/, "") + `\n\n[tools.${name}]\npermission = "${perm}"\n`;
}

function toolPerms(toml) {
  const perms = {};
  let cur = null;
  for (const line of toml.split("\n")) {
    const sec = line.match(/^\[tools\.([^\]\s]+)\s*\]/);
    if (sec) { cur = sec[1].replace(/"/g, ""); continue; }
    if (/^\[/.test(line)) cur = null;
    const p = line.match(/^permission\s*=\s*"([^"]+)"/);
    if (p && cur) perms[cur] = p[1];
  }
  return perms;
}

// Slash commands of the Vibe CLI (vibe 3.x, per vibe-cli:cli), grouped by category.
// Sent to the focused terminal.
const CATEGORIES = ["Configure", "Conversation", "Sessions", "Agents & tools", "Info", "Exit"];
const COMMANDS = [
  ["/config", "Settings browser (config.toml, tools, layers)", "Configure"],
  ["/model", "Select active model", "Configure"],
  ["/thinking", "Thinking level (alias /effort)", "Configure"],
  ["/theme", "UI theme", "Configure"],
  ["/reload", "Reload config, skills, agent profiles from disk", "Configure"],
  ["/reload-plugins", "Re-pin plugins, report changes", "Configure"],
  ["/hooks", "Browse, add, edit hooks", "Configure"],
  ["/trusted-folders", "Folders in trusted_folders.toml", "Configure"],
  ["/log-level", "Show or set the log level", "Configure"],
  ["/debug", "Toggle debug console", "Configure"],
  ["/proxy-setup", "Proxy and SSL certificate settings", "Configure"],
  ["/voice", "Voice settings", "Configure"],
  ["/clear", "New conversation (alias /new)", "Conversation"],
  ["/compact", "Summarize context to free space", "Conversation"],
  ["/rewind", "Rewind to a previous message", "Conversation"],
  ["/branch", "Fork into a resumable session (alias /fork)", "Conversation"],
  ["/retry", "Re-run an interrupted or failed turn", "Conversation"],
  ["/goal", "Goal detail panel", "Conversation"],
  ["/copy", "Copy the last agent message", "Conversation"],
  ["/paste-image", "Paste an image from the clipboard", "Conversation"],
  ["/sessions", "Sessions page", "Sessions"],
  ["/resume", "Pick a session to resume (alias /continue)", "Sessions"],
  ["/skills", "Browse and manage skills", "Agents & tools"],
  ["/plugins", "Plugins this session runs", "Agents & tools"],
  ["/agent", "List agents; /agent <name> switches", "Agents & tools"],
  ["/mcp", "MCP servers and connectors (alias /connectors)", "Agents & tools"],
  ["/pr", "This session's pull/merge requests", "Agents & tools"],
  ["/help", "Show help", "Info"],
  ["/status", "Agent statistics", "Info"],
  ["/context", "What fills the context window", "Info"],
  ["/whoami", "Signed-in user, workspace, plan", "Info"],
  ["/log", "Path to the interaction log", "Info"],
  ["/storage", "Storage usage (experimental)", "Info"],
  ["/exit", "Exit Vibe", "Exit"],
];

// UTF-8-safe base64, for sending file content to a remote machine through exec.
function b64utf8(s) {
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xC0 | (c >> 6), 0x80 | (c & 63));
    else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) {
      const c2 = s.charCodeAt(++i);
      c = 0x10000 + ((c & 0x3FF) << 10) + (c2 & 0x3FF);
      bytes.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    } else bytes.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  const tbl = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i], b1 = i + 1 < bytes.length ? bytes[i + 1] : 0, b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += tbl[b0 >> 2] + tbl[((b0 & 3) << 4) | (b1 >> 4)]
      + (i + 1 < bytes.length ? tbl[((b1 & 15) << 2) | (b2 >> 6)] : "=")
      + (i + 2 < bytes.length ? tbl[b2 & 63] : "=");
  }
  return out;
}

function relTime(ms) {
  const d = Date.now() - ms;
  const m = Math.floor(d / 60000);
  if (m < 1) return "now";
  if (m < 60) return m + "m ago";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "h ago";
  return Math.floor(h / 24) + "d ago";
}

const base = (name) => name.split("/").filter(Boolean).pop() ?? name;

export default class VibePanel extends View {
  init(_props, cx) {
    this.tab = shared("vibe.tab") ?? "sessions";
    if (!TABS.some(([id]) => id === this.tab)) this.tab = "sessions";
    this.sessions = [];
    this.mcp = [];
    this.tools = [];
    this.perms = {};
    this.plugins = [];
    this.mcpName = InputState.new({ value: "", placeholder: "name" });
    this.mcpUrl = InputState.new({ value: "", placeholder: "https://…" });
    this.ctx = TextareaState.new({ placeholder: "AGENTS.md — project instructions Vibe loads at startup…", value: "" });
    this.ctxPath = null;      // AGENTS.md currently shown
    this.ctxMachine = null;   // machine of the shown space (null = local)
    this.ctxExpected = null;  // last read/written content, null = file absent (writeTextFile's "create")
    this.ctxDirty = false;
    this.ctxSaving = false;
    this.ctx.on("change", (_e, cx2) => { this.ctxDirty = this.ctx.value() !== (this.ctxExpected ?? ""); cx2.notify(); });
    this.busy = false;
    // Collapsed by default until the user expands a category.
    const stored = localStorage.getItem("vibe.cmdFolded");
    try { this.foldedCmds = new Set(JSON.parse(stored ?? JSON.stringify(CATEGORIES))); } catch { this.foldedCmds = new Set(CATEGORIES); }
    if (!(this.foldedCmds instanceof Set)) this.foldedCmds = new Set();
    this.load(cx);
    if (!checking()) {
      // The tab bar lists panels from shared("workspace.panels"); add ours like Files/Changes.
      const panels = shared("workspace.panels") ?? ["files", "changes"];
      if (Array.isArray(panels) && !panels.includes("vibe")) setShared("workspace.panels", [...panels, "vibe"]);
      cx.timer.every(10000, (cx) => this.load(cx));
      cx.spawn(async (cx) => {
        for (;;) {
          await watchFolder(HOME() + "/.vibe/logs/session/unified");
          this.load(cx);
        }
      });
    }
  }

  async load(cx) {
    // Sessions of the shown space's machine: local reads files, remote goes through
    // exec/readTextFile with `on`. The index lags behind live sessions; each session
    // dir's listing-summary.json is fresher, so merge both and let the newer win.
    const f = focused();
    const sp = spaces().find((s) => s.id === f?.space);
    const machine = sp?.machine ?? null;
    this.loadedMachine = machine;
    if (!checking()) {
      // Context tab: (re)load <root>/AGENTS.md when the shown space's root changes.
      const cwds0 = sp ? panes().filter((p) => p.cwd && sp.tabs.some((tb) => tb.id === p.tab)).map((p) => p.cwd) : [];
      const root0 = cwds0[0] ?? sp?.folder ?? null;
      const cpath = root0 ? root0 + "/AGENTS.md" : null;
      if (cpath !== this.ctxPath) {
        this.ctxPath = cpath;
        this.ctxMachine = machine;
        this.ctxExpected = null;
        this.ctx.set_value("");
        this.ctxDirty = false;
        if (cpath) {
          try {
            const text = await (machine ? readTextFile(cpath, { on: machine }) : readTextFile(cpath));
            this.ctxExpected = text; // null when the file does not exist yet
            this.ctx.set_value(text ?? "");
            this.ctxDirty = false;
            cx.notify();
          } catch (e) {
            notify({ title: "Could not read " + cpath, body: String(e?.message ?? e), level: "error" });
          }
        }
      }
    }
    let homeDir = HOME();
    try {
      if (machine) homeDir = (await exec("sh", ["-c", "printf %s ~"], { on: machine })).stdout.trim() || homeDir;
    } catch { /* unreachable machine: fall back to local below */ }
    const dir = homeDir + "/.vibe/logs/session/unified";
    const read = (p) => (machine ? readTextFile(p, { on: machine }) : readTextFile(p));
    const byId = new Map();
    try {
      const raw = await read(dir + "/.session-index.json");
      for (const e of (raw ? JSON.parse(raw) : null)?.entries ?? [])
        if (e?.session?.id) byId.set(e.session.id, e);
    } catch { /* index unreadable: dir scan still covers it */ }
    let names = [];
    try {
      if (machine) {
        const r = await exec("ls", [dir], { on: machine });
        names = r.code === 0 ? r.stdout.split("\n") : [];
      } else {
        names = await fs.readdir(dir);
      }
    } catch { /* dir unreadable: keep the index */ }
    for (const name of names) {
      if (!/^[0-9a-f]{8}-[0-9a-f-]{27,}$/.test(name)) continue;
      try {
        const s = await read(dir + "/" + name + "/listing-summary.json");
        const e = s ? JSON.parse(s)?.entry : null;
        if (!e?.session?.id) continue;
        const old = byId.get(e.session.id);
        if (!old || (e.session.updatedAt ?? 0) >= (old.session?.updatedAt ?? 0)) byId.set(e.session.id, e);
      } catch { /* one unreadable session dir: skip it */ }
    }
    const list = [...byId.values()].map((e) => ({
      id: e.session?.id ?? e.session_id,
      title: e.session?.title ?? null,
      cwd: e.metadata?.cwd ?? null,
      model: e.metadata?.active_model ?? null,
      updated: e.session?.updatedAt ?? 0,
      status: e.session?.status?.type ?? null,
    })).filter((s) => s.id);
    list.sort((a, b) => b.updated - a.updated);
    this.sessions = list;
    try {
      const cfg = (await readTextFile(CONFIG())) ?? "";
      const names = [];
      for (const m of cfg.matchAll(/^\[\s*mcp_servers\.([^\]\s]+)\s*\]/gm)) names.push(m[1].replace(/"/g, ""));
      this.mcp = names;
      this.perms = toolPerms(cfg);
      this.cfgText = cfg;
      const lists = pluginLists(cfg);
      const found = new Map(); // name → description
      for (const n of [...lists.enabled, ...lists.disabled]) found.set(n, null);
      // Installed packages and account-synced remote plugins both carry plugin.json.
      const roots = [
        HOME() + "/.vibe/logs/session/plugins/packages",
        HOME() + "/.vibe/remote-plugins",
      ];
      for (const root of roots) {
        try {
          const groups = (await fs.readdir(root)).filter((d) => d !== ".");
          const dirs = [];
          for (const g of groups) {
            const full = root + "/" + g;
            try {
              const st = await fs.stat(full);
              if (st.isDirectory()) {
                // packages root has a hash level, remote-plugins doesn't
                try { dirs.push(...(await fs.readdir(full)).map((d) => full + "/" + d)); }
                catch { dirs.push(full); }
              }
            } catch { /* skip */ }
          }
          for (const dir of dirs) {
            try {
              const pj = JSON.parse(await readTextFile(dir + "/plugin.json") ?? "null");
              if (pj?.name && !found.has(pj.name)) found.set(pj.name, pj.description ?? null);
            } catch { /* not a plugin dir */ }
          }
        } catch { /* root missing: skip */ }
      }
      this.plugins = [...found.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, desc]) => ({
        name, desc, on: lists.enabled.includes(name) && !lists.disabled.includes(name),
      }));
    } catch { /* config unreadable: show what we have */ }
    try {
      const r = await exec("vibe", ["config", "schema"]);
      if (r.code === 0) {
        const schema = JSON.parse(r.stdout);
        const props = schema?.properties?.tools?.properties ?? {};
        this.tools = Object.entries(props).map(([name, def]) => ({
          name, def: def?.properties?.permission?.default ?? "ask",
        }));
      }
    } catch { /* schema unavailable: tools list stays empty */ }
    cx.notify();
  }

  async togglePlugin(name, on, cx) {
    const old = this.cfgText ?? (await readTextFile(CONFIG())) ?? "";
    let next = editPluginList(old, "enabled_plugins", name, on);
    next = editPluginList(next, "disabled_plugins", name, !on);
    try {
      await writeTextFile(CONFIG(), next, old);
      this.cfgText = next;
      this.plugins = this.plugins.map((p) => (p.name === name ? { ...p, on } : p));
      const t = focused()?.terminal;
      if (t) hc(["send", t, "/reload-plugins"]);
      notify({ title: "Plugin " + (on ? "enabled" : "disabled"), body: name, level: "info" });
    } catch (e) {
      notify({ title: "Could not update config.toml", body: String(e?.message ?? e), level: "error" });
    }
    cx.notify();
  }

  async toggleTool(name, on, cx) {
    const perm = on ? "always" : "never";
    const old = this.cfgText ?? (await readTextFile(CONFIG())) ?? "";
    const next = setToolPermission(old, name, perm);
    try {
      await writeTextFile(CONFIG(), next, old);
      this.cfgText = next;
      this.perms[name] = perm;
      // Apply to the running session.
      const t = focused()?.terminal;
      if (t) hc(["send", t, "/reload"]);
      notify({ title: "Tool " + (on ? "enabled" : "disabled"), body: name, level: "info" });
    } catch (e) {
      notify({ title: "Could not update config.toml", body: String(e?.message ?? e), level: "error" });
    }
    cx.notify();
  }

  // machine|cwd → {space, tab, terminal} for vibe processes currently open in Herdr.
  // A resumed session keeps its folder, so the newest session with an open vibe
  // terminal's cwd is the one that terminal is showing. Live.
  openTerminals() {
    const list = [];
    for (const t of terminals()) {
      if (t.state !== "live") continue;
      const isVibe = t.report?.app === "vibe" || t.program?.name === "vibe" || t.program?.key === "vibe" ||
        (Array.isArray(t.argv) && t.argv.some((a) => a === "vibe" || a.endsWith("/vibe")));
      if (!isVibe) continue;
      const machine = typeof t.address === "string" && t.address.includes("/") ? t.address.split("/")[0] : null;
      // Resolve space/tab from live panes, not labels: ids can be recreated.
      const pane = panes().find((p) => p.terminal === t.address);
      const space = spaces().find((sp) => sp.tabs.some((tb) => tb.id === pane?.tab))?.id ?? null;
      // The terminal's reported title is the session's title — the precise link.
      list.push({ machine: machine ?? "", space, tab: pane?.tab ?? null, terminal: t.address, cwd: t.cwd ?? pane?.cwd ?? "", title: t.report?.msg ?? null });
    }
    return list;
  }

  resume(s) {
    run("tab.new", {
      space: focused()?.space ?? undefined,
      name: s.title ?? "vibe",
      argv: ["vibe", "--workdir", s.cwd ?? HOME(), "--resume", s.id],
    });
  }

  newSession() {
    run("tab.new", { name: "vibe", argv: ["vibe"], folder: focused()?.cwd ?? undefined });
  }

  send(cmd) {
    const t = focused()?.terminal;
    if (!t) { notify({ title: "No terminal focused", body: "Click a Vibe terminal first.", level: "info" }); return; }
    hc(["send", t, cmd]);
  }

  async addMcp(cx) {
    const name = this.mcpName.value().trim();
    const url = this.mcpUrl.value().trim();
    if (!name || !url) { notify({ title: "Name and URL needed", level: "warn" }); return; }
    this.busy = true; cx.notify();
    try {
      const r = await exec("vibe", ["mcp", "add", name, "--url", url]);
      if (r.code !== 0) throw new Error(r.stderr || r.stdout || "vibe mcp add failed");
      this.mcpName.set_value(""); this.mcpUrl.set_value("");
      notify({ title: "MCP server added", body: name, level: "info" });
    } catch (e) {
      notify({ title: "Could not add MCP server", body: String(e?.message ?? e), level: "error" });
    }
    this.busy = false;
    this.load(cx);
  }

  async removeMcp(name, cx) {
    try {
      const r = await exec("vibe", ["mcp", "remove", name]);
      if (r.code !== 0) throw new Error(r.stderr || r.stdout || "vibe mcp remove failed");
    } catch (e) {
      notify({ title: "Could not remove " + name, body: String(e?.message ?? e), level: "error" });
    }
    this.load(cx);
  }

  header(t) {
    return h_flex().id("vibe-tabs").h(34).px(8).gap(4).items_center().border_b_1().border_color(t.border)
      .children(TABS.map(([id, label]) =>
        div().id("vtab-" + id).px(10).h(24).items_center().rounded(6).cursor_pointer()
          .text_size(12).font_medium()
          .bg(this.tab === id ? t.selected : "#00000000")
          .text_color(this.tab === id ? t.foreground : t.muted)
          .hover((s) => s.bg(this.tab === id ? t.selected : t.hover))
          .on_click((_e, cx) => { this.tab = id; setShared("vibe.tab", id); cx.notify(); })
          .child(label)));
  }

  row(t, id, title, sub, action, extra) {
    return h_flex().id(id).w_full().px(10).py(7).gap(8).items_center().cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(action)
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(12.5).text_color(t.foreground).truncate().child(title))
        .child(div().text_size(11).text_color(t.dim).truncate().child(sub)))
      .when(Boolean(extra), (el) => el.child(extra));
  }

  render(cx) {
    const t = theme();
    // Reload promptly when the shown space (hence its machine) changes.
    const spId = focused()?.space ?? null;
    if (spId !== this.lastSpace) {
      this.lastSpace = spId;
      cx.timer.after(150, (cx2) => this.load(cx2));
    }
    return v_flex().id("vibe").size_full().bg(t.surface).text_color(t.foreground)
      .child(this.header(t))
      .child(v_flex().flex_1().min_h(0).overflow_y_scroll().child(this.body(t, cx)));
  }

  body(t, cx) {
    if (this.tab === "commands") return this.commandsBody(t, cx);
    if (this.tab === "tools") return this.toolsBody(t, cx);
    if (this.tab === "plugins") return this.pluginsBody(t, cx);
    if (this.tab === "mcp") return this.mcpBody(t, cx);
    if (this.tab === "context") return this.contextBody(t, cx);
    return this.sessionsBody(t);
  }

  toolsBody(t, cx) {
    return v_flex().p(8).gap(2)
      .child(div().px(2).pb(6).text_size(11).text_color(t.dim)
        .child("Writes [tools.<name>] permission in ~/.vibe/config.toml, then sends /reload to the focused Vibe terminal."))
      .children(this.tools.map(({ name, def }) => {
        const perm = this.perms[name] ?? def;
        const on = perm === "always";
        return h_flex().id("tool-" + name).w_full().px(10).py(6).gap(8).items_center().cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click(() => this.toggleTool(name, !on, cx))
          .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).truncate().child(name))
          .child(div().text_size(11).text_color(t.dim).child(perm))
          .child(div().id("tool-sw-" + name).w(30).h(17).rounded_full().p(2).flex_none()
            .bg(on ? "#4ade80" : t.input)
            .child(div().size(13).rounded_full().bg(t.background).when(on, (el) => el.self_end())));
      }));
  }

  sessionsBody(t) {
    // Only sessions inside the shown space: its panes' live folders (the space's real
    // working context), else its folder. spaces()/panes()/focused() are live, so the
    // list follows space switches on the next render.
    const sp = spaces().find((s) => s.id === focused()?.space);
    let roots = null, label = null;
    if (sp) {
      label = sp.name ?? base(sp.folder);
      // Pane cwds are on the space's machine, so they match that machine's session
      // cwds — local or remote alike.
      const cwds = panes().filter((p) => p.cwd && sp.tabs.some((tb) => tb.id === p.tab)).map((p) => p.cwd);
      roots = cwds.length ? [...new Set(cwds)] : (sp.folder ? [sp.folder] : []);
    }
    const list = roots
      ? this.sessions.filter((s) => s.cwd && roots.some((r) => s.cwd === r || s.cwd.startsWith(r + "/")))
      : this.sessions;
    // Sessions whose folder has a live vibe terminal; only the newest one per folder
    // is the open one (older ones are that folder's history).
    const machine = sp?.machine ?? "";
    const openTerms = this.openTerminals().filter((v) => v.machine === machine);
    // A session is open when a live vibe terminal reports its title; fall back to
    // folder matching (newest session per terminal) when titles don't line up.
    const openBySession = new Map();
    const seen = new Set();
    for (const s of list) {
      const byTitle = s.title ? openTerms.find((v) => v.title === s.title && !seen.has(v.terminal)) : null;
      if (byTitle) { openBySession.set(s.id, byTitle); seen.add(byTitle.terminal); continue; }
      if (!s.cwd) continue;
      for (const ot of openTerms) {
        if (seen.has(ot.terminal)) continue;
        if (s.cwd === ot.cwd || s.cwd.startsWith(ot.cwd + "/")) {
          openBySession.set(s.id, ot); seen.add(ot.terminal);
          break;
        }
      }
    }
    return v_flex().p(8).gap(2)
      .child(h_flex().id("vibe-new").mb(6).h(30).px(10).items_center().justify_center().rounded(7).cursor_pointer()
        .border_1().border_color(t.input).bg(t.raised).text_size(12).font_medium().text_color(t.foreground)
        .hover((s) => s.opacity(0.88))
        .on_click(() => this.newSession())
        .child("＋ New Vibe session here"))
      .when(Boolean(sp), (el) => el.child(div().px(2).pb(4).text_size(11).text_color(t.dim)
        .child("Sessions in " + label + (list.length ? "" : " — none yet"))))
      .children(list.map((s) => {
        const o = openBySession.get(s.id) ?? null;
        return this.row(t, "sess-" + s.id,
          s.title ?? base(s.cwd ?? "session"),
          [s.model, relTime(s.updated), s.cwd ? base(s.cwd) : null].filter(Boolean).join(" · "),
          () => {
            if (o) {
              // Resolve space/tab fresh from the terminal: ids may have changed since render.
              const pane = panes().find((p) => p.terminal === o.terminal);
              const space = spaces().find((sp2) => sp2.tabs.some((tb) => tb.id === pane?.tab))?.id;
              if (space && pane?.tab) {
                run("space.select", { id: space });
                run("tab.select", { id: pane.tab });
                run("pane.focus", { terminal: o.terminal });
                return;
              }
            }
            this.resume(s);
          },
          o ? div().size(8).flex_none().rounded_full().bg("#4ade80").tooltip("Open — click to focus its tab") : null);
      }));
  }

  commandsBody(t) {
    return v_flex().p(8).gap(2)
      .child(div().px(2).pb(6).text_size(11).text_color(t.dim)
        .child("Sent to the focused terminal (hc send …)."))
      .children(CATEGORIES.map((cat) => {
        const folded = this.foldedCmds.has(cat);
        return v_flex().w_full().gap(2)
          .child(h_flex().id("cmdcat-" + cat).w_full().px(2).pt(8).pb(3).gap(6).items_center().cursor_pointer()
            .on_click((_e, cx) => {
              if (this.foldedCmds.has(cat)) this.foldedCmds.delete(cat); else this.foldedCmds.add(cat);
              localStorage.setItem("vibe.cmdFolded", JSON.stringify([...this.foldedCmds]));
              cx.notify();
            })
            .child(div().text_size(10).text_color(t.dim).w(10).child(folded ? "▸" : "▾"))
            .child(div().text_size(11).font_semibold().text_color(t.muted).child(cat)))
          .when(!folded, (el) => el.children(COMMANDS.filter((c) => c[2] === cat).map(([cmd, about]) =>
            this.row(t, "cmd-" + cmd.slice(1), cmd, about, () => this.send(cmd)))));
      }));
  }

  pluginsBody(t, cx) {
    return v_flex().p(8).gap(2)
      .child(div().px(2).pb(6).text_size(11).text_color(t.dim)
        .child("Edits enabled_plugins/disabled_plugins in ~/.vibe/config.toml, then sends /reload-plugins to the focused Vibe terminal."))
      .when(!this.plugins.length, (el) => el.child(div().px(2).py(6).text_size(11.5).text_color(t.dim)
        .child("No plugins found (config lists or installed packages).")))
      .children(this.plugins.map((p) =>
        this.row(t, "plugin-" + p.name, p.name, p.desc ?? (p.on ? "enabled" : "disabled"),
          () => this.togglePlugin(p.name, !p.on, cx),
          div().w(30).h(17).rounded_full().p(2).flex_none().bg(p.on ? "#4ade80" : t.input)
            .child(div().size(13).rounded_full().bg(t.background).when(p.on, (el) => el.self_end())))));
  }

  contextBody(t, cx) {
    const sp = spaces().find((s) => s.id === focused()?.space);
    const cwds = sp ? panes().filter((p) => p.cwd && sp.tabs.some((tb) => tb.id === p.tab)).map((p) => p.cwd) : [];
    const root = cwds[0] ?? sp?.folder ?? null;
    if (!sp || !root) {
      return v_flex().p(8).child(div().text_size(12).text_color(t.dim).child("No space is shown."));
    }
    const path = root + "/AGENTS.md";
    return v_flex().size_full().p(8).gap(8)
      .child(h_flex().px(2).items_center().gap(8)
        .child(div().flex_1().min_w(0).text_size(11).text_color(t.dim).truncate()
          .child(path + (sp.machine ? "  ·  on " + sp.machine : "")))
        .child(div().text_size(11).text_color(this.ctxDirty ? t.accent : t.dim)
          .child(this.ctxDirty ? "unsaved changes" : "saved")))
      .child(v_flex().flex_1().min_h(0).rounded(7).border_1().border_color(t.input).bg(t.background).p(8)
        .child(Textarea.new(this.ctx).size_full().text_size(12.5).text_color(t.foreground)))
      .child(h_flex().justify_end()
        .child(div().id("ctx-save").h(30).px(12).items_center().rounded(7).cursor_pointer().flex_none()
          .border_1().border_color(t.solid).bg(this.ctxDirty ? t.solid : t.raised)
          .text_size(12).font_medium().text_color(this.ctxDirty ? t.solid_foreground : t.muted)
          .hover((s) => s.opacity(0.88))
          .on_click((_e, cx2) => this.saveContext(cx2))
          .child(this.ctxSaving ? "Saving…" : this.ctxDirty ? "Save" : "Saved")));
  }

  async saveContext(cx) {
    const path = this.ctxPath;
    if (!path || this.ctxSaving) return;
    const value = this.ctx.value();
    this.ctxSaving = true;
    cx.notify();
    try {
      if (this.ctxMachine) {
        // writeTextFile is local-only: send the content base64-encoded over exec.
        const r = await exec("sh", ["-c", 'printf %s "$1" | base64 -d > "$2"', "sh", b64utf8(value), path],
          { on: this.ctxMachine, timeout: 30000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout || "write exited with code " + r.code);
      } else {
        await writeTextFile(path, value, this.ctxExpected);
      }
      this.ctxExpected = value;
      this.ctxDirty = false;
      notify({ title: "AGENTS.md saved", body: path, level: "info" });
    } catch (e) {
      notify({ title: "Could not save " + path, body: String(e?.message ?? e), level: "error" });
      // Show what is actually on the machine.
      try {
        const cur = await (this.ctxMachine ? readTextFile(path, { on: this.ctxMachine }) : readTextFile(path));
        this.ctxExpected = cur;
        this.ctx.set_value(cur ?? "");
        this.ctxDirty = false;
      } catch { /* keep the editor as-is */ }
    }
    this.ctxSaving = false;
    cx.notify();
  }

  mcpBody(t, cx) {
    const field = (state) => Input.new(state).h(30).px(9).rounded(7).border_1()
      .border_color(t.input).bg(t.background).text_size(12).text_color(t.foreground);
    return v_flex().p(8).gap(2)
      .children(this.mcp.length ? this.mcp.map((name) =>
        this.row(t, "mcp-" + name, name, "mcp_servers." + name,
          (_e, cx) => this.removeMcp(name, cx),
          div().text_size(11).text_color(t.dim).cursor_pointer().child("remove"))) : [])
      .when(!this.mcp.length, (el) => el.child(div().px(2).py(6).text_size(11.5).text_color(t.dim)
        .child("No MCP servers in ~/.vibe/config.toml yet.")))
      .child(v_flex().pt(10).gap(6)
        .child(div().text_size(11.5).text_color(t.dim).child("Add a remote MCP server"))
        .child(field(this.mcpName))
        .child(field(this.mcpUrl))
        .child(h_flex().id("mcp-add").h(30).px(10).items_center().justify_center().rounded(7).cursor_pointer()
          .border_1().border_color(t.solid).bg(t.solid).text_size(12).font_medium().text_color(t.solid_foreground)
          .hover((s) => s.opacity(0.88))
          .on_click(() => this.addMcp(cx))
          .child(this.busy ? "Adding…" : "Add")));
  }
}
