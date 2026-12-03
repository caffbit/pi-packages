import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import extension from "../extensions/pi-test-agent.ts";
import { loadConfig, saveConfig } from "../src/config.ts";

test("commands persist globally; tool reloads config, forwards execution controls and flags failures", { skip: process.platform === "win32" }, async () => {
  const home = mkdtempSync(join(tmpdir(), "pi-test-agent-home-"));
  const previous = process.env.HOME;
  process.env.HOME = home;
  try {
    assert.equal(homedir(), home); // Never touch real user settings.
    const commands = new Map();
    const tools = new Map();
    const events = new Map();
    const notifications: string[] = [];
    let sent: any;
    let call: any;
    let result = { stdout: JSON.stringify({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Tests failed: exit 1" }] } }), stderr: "", code: 0, killed: false, truncated: false };
    const pi = {
      on: (name, handler) => events.set(name, handler),
      registerCommand: (name, definition) => commands.set(name, definition),
      registerTool: definition => tools.set(definition.name, definition),
      sendUserMessage: (text, options) => { sent = { text, options }; },
      exec: async (command, args, options) => { call = { command, args, options }; return result; },
    };
    extension(pi as any);
    const ctx = {
      cwd: home, hasUI: true, model: { provider: "parent", id: "main" }, thinkingLevel: "low",
      isProjectTrusted: () => true,
      modelRegistry: { getAvailable: () => [{ provider: "test", id: "model" }] },
      ui: { notify: text => notifications.push(text) },
    };
    const command = commands.get("test-agent").handler;
    await command("model test/model", ctx);
    await command("thinking high", ctx);
    assert.deepEqual(loadConfig(), { model: "test/model", thinking: "high" });
    await command("model unknown/model", ctx);
    assert.equal(loadConfig().model, "test/model");
    await command("thinking bogus", ctx);
    assert.equal(loadConfig().thinking, "high");
    await command("run test src/", ctx);
    assert.match(sent.text, /test src\//);
    assert.equal(sent.options.deliverAs, "followUp");
    // Simulates an update from another pi session.
    saveConfig({ model: "test/other", thinking: "max" });
    const tool = tools.get("test_subagent");
    let response = await tool.execute("id", { task: "run tests", timeout: 42 }, undefined, undefined, ctx);
    assert.equal(response.isError, false); // Delegation succeeded, tests did not.
    assert.equal(response.details.model, "test/other");
    assert.equal(call.args[call.args.indexOf("--thinking") + 1], "max");
    assert.equal(call.options.timeout, 42000);
    assert.equal(call.options.cwd, home);
    assert.ok(call.options.signal instanceof AbortSignal);
    result = { ...result, code: 1, stderr: "authentication failed" };
    response = await tool.execute("id", { task: "run tests" }, undefined, undefined, ctx);
    assert.equal(response.isError, true);
    assert.match(response.content[0].text, /authentication failed/);
    result = { ...result, code: 0, stdout: "", stderr: "" };
    response = await tool.execute("id", { task: "run tests" }, undefined, undefined, ctx);
    assert.equal(response.isError, true);
    await command("reset", ctx);
    assert.equal(loadConfig().model, undefined);
    response = await tool.execute("id", { task: "run tests" }, undefined, undefined, ctx);
    assert.equal(response.details.model, "parent/main");
    assert.equal(response.details.thinking, "low");
    // Shutdown aborts outstanding subprocess work.
    pi.exec = async (_command, _args, options) => {
      await events.get("session_shutdown")();
      assert.equal(options.signal.aborted, true);
      return { ...result, killed: true, code: 143 };
    };
    response = await tool.execute("id", { task: "run tests" }, undefined, undefined, ctx);
    assert.equal(response.isError, true);
  } finally {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
