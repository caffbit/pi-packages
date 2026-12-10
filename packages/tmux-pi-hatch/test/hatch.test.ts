import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import hatchExtension, { createDeps, createHatch, stateDir, stateFile, type AgentRecord, type Deps } from "../extensions/pi-hatch.ts";

const pkg = fileURLToPath(new URL("../", import.meta.url));
const read = (path: string) => readFileSync(join(pkg, path), "utf8");

function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), "tmux-pi-hatch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeDeps(env: NodeJS.ProcessEnv) {
  const state = { records: [] as AgentRecord[], bells: 0, refreshes: 0, unpublished: 0 };
  const deps: Deps = {
    env,
    publish(record) {
      state.records.push(record);
    },
    unpublish() {
      state.unpublished += 1;
    },
    bell() {
      state.bells += 1;
    },
    refresh() {
      state.refreshes += 1;
    },
  };
  return { deps, state };
}

const ctx = {
  cwd: "/project",
  mode: "tui",
  sessionManager: { getSessionId: () => "session-1" },
} as never;

const subagentCtx = { ...(ctx as object), mode: "print" } as never;

test("套件以 pi extension 形式發佈，tmux 端由 tpm 載入", () => {
  const manifest = JSON.parse(read("package.json"));
  assert.equal(manifest.name, "tmux-pi-hatch");
  assert.ok(manifest.keywords.includes("pi-package"));
  assert.deepEqual(manifest.pi, { extensions: ["./extensions/pi-hatch.ts"] });

  const entry = join(pkg, "pi_hatch.tmux");
  assert.ok(existsSync(entry), "tpm 需要根目錄的 *.tmux");
  for (const file of ["pi_hatch.tmux", "scripts/agents.sh", "scripts/bell.sh", "scripts/launch.sh", "scripts/list.sh", "scripts/picker.sh"]) {
    const path = join(pkg, file);
    assert.ok(existsSync(path), `${file} 必須存在`);
    assert.ok(statSync(path).mode & 0o100, `${file} 必須可執行`);
  }
  assert.doesNotMatch(read("pi_hatch.tmux"), /claude/i);
});

test("狀態檔目錄與 scripts/helpers.sh 解析出同一個路徑", (t) => {
  const home = tempDir(t);
  assert.equal(stateDir({ HOME: home }), join(home, ".cache/tmux-pi-hatch/sessions"));
  assert.equal(stateDir({ HOME: home, XDG_CACHE_HOME: "/cache" }), "/cache/tmux-pi-hatch/sessions");
  assert.equal(stateDir({ HOME: home, XDG_CACHE_HOME: "/cache", PI_HATCH_STATE_DIR: "/state" }), "/state/sessions");
  assert.equal(stateFile({ HOME: home }, 42), join(home, ".cache/tmux-pi-hatch/sessions/42.json"));

  const shell = execFileSync("bash", ["-c", '. "$1/scripts/helpers.sh"; pi_hatch_state_dir', "sh", pkg], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home },
  }).trim();
  assert.equal(shell, join(home, ".cache/tmux-pi-hatch/sessions"));
});

test("狀態依 pi 事件改變，鈴聲只在你該接手時響", () => {
  const { deps, state } = fakeDeps({ TMUX: "/tmp/tmux" });
  const hatch = createHatch(deps);

  hatch.start(ctx);
  assert.equal(hatch.status(), "idle");
  assert.equal(state.bells, 0, "啟動不響鈴");

  hatch.prompt();
  assert.equal(hatch.status(), "busy");
  hatch.runStart();
  assert.equal(hatch.status(), "busy");

  hatch.promptStart();
  assert.equal(hatch.status(), "waiting");
  assert.equal(state.bells, 1, "等待使用者輸入時響鈴");

  hatch.promptEnd();
  assert.equal(hatch.status(), "busy");

  hatch.settled();
  assert.equal(hatch.status(), "idle");
  assert.equal(state.bells, 2, "回覆結束時響鈴");

  hatch.shutdown();
  assert.equal(state.unpublished, 1);
  assert.equal(state.refreshes, state.records.length + 1, "每次狀態變化都更新 picker 快取");

  const record = state.records[0];
  assert.deepEqual(Object.keys(record).sort(), ["cwd", "pid", "sessionId", "status", "updatedAt"]);
  assert.equal(record.pid, process.pid);
  assert.equal(record.sessionId, "session-1");
  assert.equal(record.cwd, "/project");
});

test("狀態檔以寫入後改名的方式落地，結束時刪除", (t) => {
  const dir = tempDir(t);
  const env = { PI_HATCH_STATE_DIR: dir, HOME: dir };
  const deps = createDeps(env);
  const record = { pid: process.pid, status: "waiting" as const, sessionId: "s1", cwd: "/project", updatedAt: Date.now() };

  deps.publish(record);
  const file = join(dir, "sessions", `${process.pid}.json`);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), record);

  deps.unpublish();
  assert.equal(existsSync(file), false);
});

test("巢狀 UI 提示不會提早結束等待，run 結束也不覆蓋 waiting", () => {
  const { deps } = fakeDeps({ TMUX: "/tmp/tmux" });
  const hatch = createHatch(deps);
  hatch.start(ctx);

  hatch.promptStart();
  hatch.promptStart();
  hatch.promptEnd();
  assert.equal(hatch.status(), "waiting");
  hatch.promptEnd();
  assert.equal(hatch.status(), "busy");

  hatch.promptStart();
  hatch.settled();
  assert.equal(hatch.status(), "waiting", "提示仍開著時不得回報 idle");
});

test("非互動 session（subagent、-p、RPC）不寫狀態也不響鈴", () => {
  const { deps, state } = fakeDeps({ TMUX: "/tmp/tmux" });
  const hatch = createHatch(deps);
  hatch.start(subagentCtx);
  hatch.prompt();
  hatch.runStart();
  hatch.settled();
  hatch.shutdown();
  assert.deepEqual(state, { records: [], bells: 0, refreshes: 0, unpublished: 0 });
});

test("不在 tmux 內完全不掛任何 handler", () => {
  const names = (env: NodeJS.ProcessEnv) => {
    const handlers: string[] = [];
    hatchExtension({ on: (name: string) => handlers.push(name) } as never, fakeDeps(env).deps);
    return handlers;
  };
  assert.deepEqual(names({}), []);
  assert.deepEqual(names({ TMUX: "/tmp/tmux" }), [
    "session_start",
    "input",
    "agent_start",
    "ui_prompt_start",
    "ui_prompt_end",
    "agent_settled",
    "session_shutdown",
  ]);
});

test("agents.sh 把狀態檔組成 picker 資料列，並丟掉被回收的 pid", (t) => {
  const dir = tempDir(t);
  const state = join(dir, "sessions");
  const bin = join(dir, "bin");
  mkdirSync(state, { recursive: true });
  mkdirSync(bin, { recursive: true });

  writeFileSync(
    join(state, "4242.json"),
    JSON.stringify({ pid: 4242, status: "idle", sessionId: "s1", cwd: "/home/u/proj", updatedAt: Date.now() - 60_000 }),
  );
  // 被 SIGKILL 的 pi 留下的殘檔：pid 之後被別的程式回收了。
  writeFileSync(
    join(state, "4243.json"),
    JSON.stringify({ pid: 4243, status: "waiting", sessionId: "s2", cwd: "/home/u/old", updatedAt: Date.now() }),
  );

  writeFileSync(join(bin, "ps"), "#!/usr/bin/env bash\nprintf '  4242 pts/9 /usr/local/bin/pi\\n  4243 pts/9 /usr/bin/python3\\n'\n");
  writeFileSync(
    join(bin, "tmux"),
    `#!/usr/bin/env bash
case "$1" in
  show-option) [ "$3" = "@pi_command" ] && echo pi; exit 0 ;;
  list-panes) printf 'T\\t/dev/pts/9\\t%%1\\tpi-1234\\tpi-1234:0.0\\n'; exit 0 ;;
esac
exit 0
`,
  );
  for (const tool of ["ps", "tmux"]) chmodSync(join(bin, tool), 0o755);

  const out = execFileSync("bash", [join(pkg, "scripts/agents.sh")], {
    encoding: "utf8",
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: "/home/u", PI_HATCH_STATE_DIR: dir },
  });

  const rows = out.trim().split("\n").filter(Boolean);
  assert.equal(rows.length, 1, "被回收的 pid 不得留下幽靈列");
  const fields = rows[0].split("\t");
  assert.equal(fields.length, 8);
  assert.deepEqual(fields.slice(0, 3), ["1", "%1", "4242"], "rank, pane, pid");
  assert.equal(fields[3], "dedicated");
  assert.match(fields[4], /idle/);
  assert.equal(fields[5].trim(), "1m");
  assert.equal(fields[6], "pi-1234:0.0");
  assert.equal(fields[7], "~/proj");
});

test("agents.sh 沒有狀態檔時安靜結束", (t) => {
  const dir = tempDir(t);
  const out = execFileSync("bash", [join(pkg, "scripts/agents.sh")], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, PI_HATCH_STATE_DIR: dir },
  });
  assert.equal(out, "");
});
