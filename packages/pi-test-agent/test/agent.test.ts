import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import extension from "../extensions/pi-test-agent.ts";
import { buildArgs, isConfig, parseOutput, SYSTEM_PROMPT, truncate } from "../src/agent.ts";
import { configPath, loadConfig, saveConfig } from "../src/config.ts";

const message = (stopReason: string, text: string, errorMessage?: string) => JSON.stringify({ type: "message_end", message: {
  role: "assistant", stopReason, content: [{ type: "text", text }], errorMessage,
} });

test("global config path matches requested location", () => {
  assert.equal(configPath(), join(homedir(), ".pi/agents/extensions/pi-test-agent/config.json"));
});

test("config saves atomically, reloads, resets and rejects corrupt input", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-test-agent-test-"));
  const path = join(dir, "config.json");
  try {
    assert.deepEqual(loadConfig(path), {});
    saveConfig({ model: "provider/model/with/slashes", thinking: "high" }, path);
    assert.deepEqual(loadConfig(path), { model: "provider/model/with/slashes", thinking: "high" });
    if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(dir), ["config.json"]);
    saveConfig({}, path);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {});
    writeFileSync(path, '{"thinking":"invalid"}');
    assert.throws(() => loadConfig(path), /無效/);
    writeFileSync(path, "{");
    assert.throws(() => loadConfig(path), SyntaxError);
    assert.equal(isConfig({ model: 1 }), false);
    assert.equal(isConfig({ thinking: "max" }), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("child has explicit model/thinking, isolated context, no recursive extensions", () => {
  const args = buildArgs("provider/model", "high", "--malicious\n@file", false);
  assert.ok(args.includes("--no-extensions"));
  assert.ok(args.includes("--no-session"));
  assert.equal(args[args.indexOf("--tools") + 1], "read,bash,grep,find,ls");
  assert.ok(args.includes("--no-approve"));
  assert.equal(args[args.indexOf("--model") + 1], "provider/model");
  assert.equal(args[args.indexOf("--thinking") + 1], "high");
  assert.equal(args.at(-2), "--");
  assert.equal(args.at(-1), "Testing task:\n--malicious\n@file");
  assert.ok(buildArgs("p/m", "off", "task", true).includes("--approve"));
});

test("worker scope is execution and reporting only, leaving planning and changes to main agent", () => {
  assert.match(SYSTEM_PROMPT, /only job is repetitive test execution and factual result reporting/);
  assert.match(SYSTEM_PROMPT, /Do not write or modify tests, production code, configuration, assertions, or snapshots/);
  assert.match(SYSTEM_PROMPT, /Do not fix failures, perform root-cause analysis, install dependencies/);
  assert.match(SYSTEM_PROMPT, /never retry until green/);
  assert.match(SYSTEM_PROMPT, /Return results to the main agent/);
  assert.match(SYSTEM_PROMPT, /exit code, pass\/fail\/skip counts/);
});

test("JSON reports handle errors, malformed output and missing final report", () => {
  const parsed = parseOutput(["noise", message("toolUse", "intermediate"), message("stop", "final")].join("\n"));
  assert.deepEqual(parsed, { output: "final", completed: true, error: undefined });
  assert.equal(parseOutput(message("error", "", "auth failed")).error, "auth failed");
  assert.equal(parseOutput(message("aborted", "partial")).completed, false);
  assert.equal(parseOutput("{}").completed, false);
  assert.equal(parseOutput(message("toolUse", "unfinished")).completed, false);
});

test("reports bounded by lines and UTF-8 bytes", () => {
  assert.equal(truncate("small"), "small");
  assert.ok(truncate("line\n".repeat(3000)).split("\n").length < 2000);
  const output = truncate("測試".repeat(50000));
  assert.ok(Buffer.byteLength(output) < 50 * 1024);
  assert.match(output, /truncated/);
  assert.doesNotMatch(output, /\uFFFD/);
});

test("extension registers delegation command/tool and rejects empty or aborted tasks", async () => {
  const commands = new Map();
  const tools = new Map();
  const events = new Map();
  extension({
    registerCommand: (name, command) => commands.set(name, command),
    registerTool: tool => tools.set(tool.name, tool),
    on: (name, handler) => events.set(name, handler),
  } as any);
  const tool = tools.get("test_subagent");
  assert.equal(tool.executionMode, "sequential");
  assert.ok(tool.promptGuidelines[0].includes("test_subagent"));
  assert.ok(events.has("session_shutdown"));
  // Empty tasks fail before touching the user's global config or launching a process.
  await assert.rejects(tool.execute("id", { task: " " }, undefined, undefined, {}), /empty/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(tool.execute("id", { task: "test" }, controller.signal, undefined, {}), /aborted/);
  assert.ok(commands.get("test-agent").getArgumentCompletions("thinking h").some(i => i.value === "thinking high"));
});
