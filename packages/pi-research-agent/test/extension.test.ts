import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import extension from "../extensions/pi-research-agent.ts";
import { loadConfig, saveConfig } from "../src/config.ts";

test("commands persist globally; tool reloads config, forwards controls and flags incomplete research", { skip: process.platform === "win32" }, async () => {
  const home = mkdtempSync(join(tmpdir(), "pi-research-agent-home-"));
  const previous = process.env.HOME;
  process.env.HOME = home;
  try {
    assert.equal(homedir(), home);
    const commands = new Map();
    const tools = new Map();
    const events = new Map();
    const notifications: string[] = [];
    let sent: any;
    let call: any;
    let result = { stdout: JSON.stringify({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Finding with source: https://example.com" }] } }), stderr: "", code: 0, killed: false, truncated: false };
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
      modelRegistry: { getAvailable: () => [{ provider: "research", id: "model" }] },
      ui: { notify: text => notifications.push(text) },
    };
    const command = commands.get("research-agent").handler;
    await command("model research/model", ctx);
    await command("thinking high", ctx);
    assert.deepEqual(loadConfig(), { model: "research/model", thinking: "high" });
    await command("model unknown/model", ctx);
    assert.equal(loadConfig().model, "research/model");
    await command("thinking bogus", ctx);
    assert.equal(loadConfig().thinking, "high");
    await command("run verify framework support", ctx);
    assert.match(sent.text, /verify framework support/);
    assert.match(sent.text, /file\/line references/);
    assert.equal(sent.options.deliverAs, "followUp");
    saveConfig({ model: "research/other", thinking: "max" });
    const tool = tools.get("research_subagent");
    let response = await tool.execute("id", { task: "research APIs", timeout: 42 }, undefined, undefined, ctx);
    assert.equal(response.isError, false);
    assert.equal(response.details.model, "research/other");
    assert.equal(call.args[call.args.indexOf("--thinking") + 1], "max");
    assert.equal(call.options.timeout, 42000);
    assert.equal(call.options.cwd, home);
    assert.ok(call.options.signal instanceof AbortSignal);
    result = { ...result, code: 1, stderr: "network unavailable" };
    response = await tool.execute("id", { task: "research APIs" }, undefined, undefined, ctx);
    assert.equal(response.isError, true);
    assert.match(response.content[0].text, /network unavailable/);
    result = { ...result, code: 0, stdout: "", stderr: "" };
    response = await tool.execute("id", { task: "research APIs" }, undefined, undefined, ctx);
    assert.equal(response.isError, true);
    await command("reset", ctx);
    assert.equal(loadConfig().model, undefined);
    response = await tool.execute("id", { task: "research APIs" }, undefined, undefined, ctx);
    assert.equal(response.details.model, "parent/main");
    assert.equal(response.details.thinking, "low");
    pi.exec = async (_command, _args, options) => {
      await events.get("session_shutdown")();
      assert.equal(options.signal.aborted, true);
      return { ...result, killed: true, code: 143 };
    };
    response = await tool.execute("id", { task: "research APIs" }, undefined, undefined, ctx);
    assert.equal(response.isError, true);
  } finally {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
