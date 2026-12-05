import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import clarify from "../extensions/clarify.js";

function setup(exec = async () => ({ code: 0, stdout: "id: task-123\n需求", stderr: "" })) {
  const calls = [], messages = [], errors = [];
  let handler;
  clarify({
    registerCommand(name, command) {
      assert.equal(name, "clarify");
      handler = command.handler;
    },
    exec: (...args) => { calls.push(args); return exec(...args); },
    sendUserMessage: (...args) => messages.push(args),
  });
  return { calls, messages, errors, run: args => handler(args, {
    cwd: "/project", ui: { notify: (text, level) => errors.push({ text, level }) },
  }) };
}

test("套件只註冊 JS extension，不提供可繞過檢查的 prompt", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.deepEqual(pkg.pi, { extensions: ["./extensions/clarify.js"] });
});

test("參數不自行驗證，交由 tk show 判斷；失敗不傳給 LLM", async () => {
  for (const args of ["", " ", "a b", "--help", "a;pwd", "$(pwd)", "a/b"]) {
    const app = setup(async () => ({ code: 1, stderr: "invalid ID", stdout: "" }));
    await app.run(args);
    assert.deepEqual(app.calls, [["tk", ["show", args.trim()], { cwd: "/project" }]]);
    assert.equal(app.messages.length, 0);
    assert.match(app.errors[0].text, /invalid ID/);
  }
});

test("CLI 錯誤、找不到、歧義及不完整輸出均停止，不傳給 LLM", async () => {
  for (const result of [
    new Error("spawn tk ENOENT"),
    { code: 1, stderr: "not found", stdout: "" },
    { code: 1, stderr: "ambiguous ID", stdout: "" },
    { code: 1, stderr: "", stdout: "Error: not found" },
    { code: 143, killed: true, stderr: "", stdout: "partial" },
    { code: 0, truncated: true, stderr: "", stdout: "partial" },
    { code: 0, stderr: "", stdout: "" },
  ]) {
    const app = setup(async () => {
      if (result instanceof Error) throw result;
      return result;
    });
    await app.run("task");
    assert.equal(app.calls.length, 1);
    assert.equal(app.messages.length, 0);
    assert.equal(app.errors[0].level, "error");
    assert.match(app.errors[0].text, /無法讀取工單/);
  }
});

test("等待 tk show 成功後才傳入工單與釐清流程", async () => {
  let resolve;
  const app = setup(() => new Promise(done => { resolve = done; }));
  const running = app.run(" task ");
  assert.equal(app.messages.length, 0);
  assert.deepEqual(app.calls, [["tk", ["show", "task"], { cwd: "/project" }]]);
  resolve({ code: 0, stdout: "id: task-123\n需求", stderr: "" });
  await running;
  assert.equal(app.errors.length, 0);
  assert.equal(app.messages.length, 1);
  assert.match(app.messages[0][0], /id: task-123\n需求/);
  assert.match(app.messages[0][0], /Perform Backlog Refinement and Work Item Decomposition/);
  assert.match(app.messages[0][0], /Ask only questions that available evidence cannot answer and that materially affect the outcome; wait for answers/);
  assert.match(app.messages[0][0], /Do not write anything until the user explicitly approves the summary and proposed writes/);
  assert.match(app.messages[0][0], /After approval:\n1\. Create the agreed children using `tk create/);
  assert.match(app.messages[0][0], /--parent <parent-id> --description "<scope and objective>" --acceptance "<acceptance criteria>"/);
  assert.match(app.messages[0][0], /Use the user-supplied work item as the parent; if its ID is abbreviated, use the resolved full ID from the already-read output/);
  assert.match(app.messages[0][0], /tk dep <child-id> <prerequisite-id>`: the child depends on the prerequisite\. Parentage does not imply dependency/);
  assert.match(app.messages[0][0], /tk add-note <parent-id> \[text\]/);
  assert.match(app.messages[0][0], /If no decomposition is needed, append only the approved summary/);
  assert.match(app.messages[0][0], /On success, stop silently without rereading work items/);
  assert.match(app.messages[0][0], /On failure, stop and report completed writes and created IDs/);
  assert.match(app.messages[0][0], /Before retrying, check existing children, dependencies, and notes; perform only missing writes to avoid duplicates/);
  assert.doesNotMatch(app.messages[0][0], /or create work items|do not create child work items/);
  assert.match(app.messages[0][0], /implementable and acceptable separately once its dependencies are met/);
  assert.deepEqual(app.messages[0][1], { deliverAs: "followUp" });
});
