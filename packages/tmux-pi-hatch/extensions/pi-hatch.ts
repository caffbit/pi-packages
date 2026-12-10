import { spawn } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/**
 * Companion for the tmux-pi-hatch tmux plugin.
 *
 * pi does not keep a status file the way Claude Code does, so this extension
 * publishes one: a JSON record per pi process under
 * `$XDG_CACHE_HOME/tmux-pi-hatch/sessions/<pid>.json`, rewritten on every state
 * change. `scripts/agents.sh` joins those records with tmux panes to paint the
 * picker, and `scripts/bell.sh` forwards the bell this extension rings.
 *
 * Everything here is best effort: a failed write or bell must never disturb the
 * session, so every side effect is swallowed.
 */

export type Status = "idle" | "busy" | "waiting";

export interface AgentRecord {
  pid: number;
  status: Status;
  sessionId: string;
  cwd: string;
  updatedAt: number;
}

export interface Deps {
  env: NodeJS.ProcessEnv;
  /** Write the record for this process. */
  publish(record: AgentRecord): void;
  /** Forget this process. */
  unpublish(): void;
  /** Ring the terminal bell of this process's pane. */
  bell(): void;
  /** Refresh the picker cache, detached. */
  refresh(): void;
}

const STATE_DIR_NAME = "tmux-pi-hatch";

/**
 * `$PI_HATCH_STATE_DIR` overrides the base directory; otherwise the XDG cache
 * directory. `scripts/helpers.sh` resolves the same path, so keep the two in
 * step.
 */
export function stateDir(env: NodeJS.ProcessEnv): string {
  const cache = env.XDG_CACHE_HOME || join(env.HOME || homedir(), ".cache");
  return join(env.PI_HATCH_STATE_DIR || join(cache, STATE_DIR_NAME), "sessions");
}

export function stateFile(env: NodeJS.ProcessEnv, pid: number = process.pid): string {
  return join(stateDir(env), `${pid}.json`);
}

/** The picker script this extension refreshes the cache through, if installed. */
export function pickerScript(env: NodeJS.ProcessEnv): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const home = env.HOME || homedir();
  const candidates = [
    env.PI_HATCH_PICKER,
    resolve(here, "../scripts/picker.sh"),
    join(home, ".tmux/plugins/tmux-pi-hatch/scripts/picker.sh"),
    join(env.XDG_CONFIG_HOME || join(home, ".config"), "tmux/plugins/tmux-pi-hatch/scripts/picker.sh"),
  ];
  return candidates.find((candidate) => candidate && existsSync(candidate));
}

export function createDeps(env: NodeJS.ProcessEnv = process.env): Deps {
  const file = stateFile(env);
  return {
    env,
    publish(record) {
      try {
        mkdirSync(dirname(file), { recursive: true });
        // Write then rename: agents.sh reads whole files and must never see a
        // half-written record.
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, `${JSON.stringify(record)}\n`);
        renameSync(tmp, file);
      } catch {
        // A missing cache directory is not worth failing a turn over.
      }
    },
    unpublish() {
      try {
        rmSync(file, { force: true });
      } catch {}
    },
    bell() {
      // The process's controlling terminal is the pane's own pty inside tmux —
      // exactly where a BEL has to land for tmux to raise an alert.
      try {
        writeFileSync("/dev/tty", "\u0007");
        return;
      } catch {}
      // No controlling terminal. Resolve the pane's tty through tmux instead.
      const pane = env.TMUX_PANE;
      if (!pane) return;
      try {
        spawn("sh", ["-c", 'tty=$(tmux display-message -p -t "$1" "#{pane_tty}"); [ -n "$tty" ] && printf \'\\a\' >"$tty"', "sh", pane], {
          detached: true,
          stdio: "ignore",
        }).unref();
      } catch {}
    },
    refresh() {
      const picker = pickerScript(env);
      if (!picker) return;
      try {
        // Detached: the turn never waits on agents.sh, and concurrent refreshes
        // from several pis are safe because --list renames over the cache.
        spawn(picker, ["--list"], { detached: true, stdio: "ignore" }).unref();
      } catch {}
    },
  };
}

export interface Hatch {
  start(ctx: ExtensionContext): void;
  prompt(): void;
  runStart(): void;
  promptStart(): void;
  promptEnd(): void;
  settled(): void;
  shutdown(): void;
  status(): Status;
}

/**
 * The status machine. `idle` means pi is at the prompt (your turn), `busy` that
 * it is working, and `waiting` that a blocking UI prompt is open.
 */
export function createHatch(deps: Deps): Hatch {
  let status: Status = "idle";
  let openPrompts = 0;
  let sessionId = "";
  let cwd = "";
  // Only interactive sessions belong in the picker: a subagent or an RPC client
  // inherits $TMUX and $TMUX_PANE from its parent, so without this every one of
  // them would get a row in the pane that spawned it.
  let interactive = false;

  const publish = (next: Status) => {
    status = next;
    deps.publish({ pid: process.pid, status, sessionId, cwd, updatedAt: Date.now() });
    deps.refresh();
  };

  return {
    start(ctx) {
      interactive = ctx.mode === "tui";
      sessionId = ctx.sessionManager.getSessionId();
      cwd = ctx.cwd;
      openPrompts = 0;
      status = "idle";
      if (interactive) publish("idle");
    },
    prompt() {
      if (interactive) publish("busy");
    },
    runStart() {
      if (interactive && status !== "waiting") publish("busy");
    },
    promptStart() {
      if (!interactive) return;
      openPrompts += 1;
      publish("waiting");
      deps.bell();
    },
    promptEnd() {
      if (!interactive) return;
      openPrompts = Math.max(0, openPrompts - 1);
      if (openPrompts === 0) publish("busy");
    },
    settled() {
      if (!interactive) return;
      // A prompt that outlived its run still owns the status.
      if (openPrompts > 0) return;
      publish("idle");
      deps.bell();
    },
    shutdown() {
      if (!interactive) return;
      deps.unpublish();
      deps.refresh();
    },
    status() {
      return status;
    },
  };
}

export default function (pi: ExtensionAPI, deps: Deps = createDeps()): void {
  // Outside tmux nothing reads these records and no pane owns the bell, so stay
  // out of the way entirely.
  if (!deps.env.TMUX) return;

  const hatch = createHatch(deps);

  pi.on("session_start", async (_event, ctx) => hatch.start(ctx));
  pi.on("input", async () => hatch.prompt());
  pi.on("agent_start", async () => hatch.runStart());
  pi.on("ui_prompt_start", async () => hatch.promptStart());
  pi.on("ui_prompt_end", async () => hatch.promptEnd());
  pi.on("agent_settled", async () => hatch.settled());
  pi.on("session_shutdown", async () => hatch.shutdown());
}
