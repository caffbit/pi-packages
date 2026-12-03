import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { buildArgs, invocation, parseOutput, THINKING_LEVELS, truncate, type Config, type Thinking } from "../src/agent.ts";
import { loadConfig, saveConfig } from "../src/config.ts";

export default function (pi: ExtensionAPI) {
  let config: Config = {};
  const running = new Set<AbortController>();
  pi.on("session_start", (_event, ctx) => {
    try { config = loadConfig(); }
    catch (error) { ctx.ui.notify(String(error), "error"); }
  });
  pi.on("session_shutdown", () => {
    for (const controller of running) controller.abort();
    running.clear();
  });

  pi.registerCommand("test-agent", {
    description: "測試 subagent：show | model [provider/id|inherit] | thinking [level|inherit] | reset | run <task>",
    getArgumentCompletions(prefix) {
      const choices = ["show", "model", "model inherit", "thinking", "thinking inherit", ...THINKING_LEVELS.map(l => `thinking ${l}`), "reset", "run"];
      return choices.filter(v => v.startsWith(prefix)).map(value => ({ value, label: value }));
    },
    async handler(args, ctx) {
      try { config = loadConfig(); }
      catch (error) { ctx.ui.notify(String(error), "error"); return; }
      const [action = "show", ...rest] = args.trim().split(/\s+/).filter(Boolean);
      let value = rest.join(" ");
      const show = () => ctx.ui.notify(`測試 subagent model: ${config.model ?? "inherit"} · thinking: ${config.thinking ?? "inherit"}`, "info");
      if (action === "show" && !value) return show();
      if (action === "run" && value) {
        pi.sendUserMessage(`Use test_subagent only to execute the tests below and return factual results. As the main agent, supply exact test commands and working directories where possible; keep test planning, writing, interpretation, debugging, and fixes in the main agent. Summarize the returned execution results:\n${value}`, { deliverAs: "followUp" });
        return;
      }
      if (action === "model") {
        if (!value && ctx.hasUI) {
          value = await ctx.ui.select("測試 subagent 模型", ["inherit", ...ctx.modelRegistry.getAvailable().map(m => `${m.provider}/${m.id}`)]) ?? "";
        }
        if (!value) return;
        if (value !== "inherit") {
          const model = ctx.modelRegistry.getAvailable().find(m => `${m.provider}/${m.id}` === value);
          if (!model) return ctx.ui.notify("請指定已配置認證的完整 provider/model ID。", "error");
        }
        config = { ...config, model: value === "inherit" ? undefined : value };
      } else if (action === "thinking") {
        if (!value && ctx.hasUI) value = await ctx.ui.select("測試 subagent thinking", ["inherit", ...THINKING_LEVELS]) ?? "";
        if (!value) return;
        if (value !== "inherit" && !THINKING_LEVELS.includes(value as Thinking)) return ctx.ui.notify(`有效 thinking：inherit, ${THINKING_LEVELS.join(", ")}`, "error");
        config = { ...config, thinking: value === "inherit" ? undefined : value as Thinking };
      } else if (action === "reset" && !value) {
        config = {};
      } else {
        return ctx.ui.notify("用法：/test-agent show | model [provider/id|inherit] | thinking [level|inherit] | reset | run <task>", "warning");
      }
      try { saveConfig(config); show(); }
      catch (error) { ctx.ui.notify(`設定儲存失敗：${String(error)}`, "error"); }
    },
  });

  pi.registerTool({
    name: "test_subagent",
    label: "Test subagent",
    description: "Execute existing tests in a separate pi process and return factual results to the main agent. Execution only: no test writing, planning, root-cause analysis, fixes, or edits. Supply exact test commands, working directories, and any explicitly requested repeat count; parent conversation is not inherited. Shares cwd and filesystem. Output limited to 1900 lines / 48 KiB; full report in details. Process timeout defaults to 600 seconds.",
    promptSnippet: "Execute existing tests and return results to the main agent",
    promptGuidelines: ["Use test_subagent only for repetitive test execution and result collection. The main agent must retain test planning, test writing, result interpretation, debugging, and all edits. Supply exact test commands and working directories where possible. Review the returned commands, exit codes, counts and failure output; do not equate successful delegation with passing tests."],
    executionMode: "sequential",
    parameters: {
      type: "object", properties: {
        task: { type: "string", minLength: 1, description: "Existing test commands, working directories, and execution constraints; no writing or fixing tasks" },
        timeout: { type: "integer", minimum: 1, maximum: 3600, description: "Timeout in seconds (default 600)" },
      }, required: ["task"], additionalProperties: false,
    },
    async execute(_id, params: { task: string; timeout?: number }, signal, onUpdate, ctx) {
      if (!params.task.trim()) throw new Error("Testing task cannot be empty");
      if (signal?.aborted) throw new Error("Testing task aborted");
      config = loadConfig();
      const model = config.model ?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined);
      if (!model) throw new Error("請先用 /test-agent model 設定模型。");
      const thinking = config.thinking ?? ctx.thinkingLevel ?? "off";
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal?.addEventListener("abort", abort, { once: true });
      running.add(controller);
      try {
        onUpdate?.({ content: [{ type: "text", text: `測試 subagent 執行中：${model} (${thinking})` }], details: {} });
        const cmd = invocation(buildArgs(model, thinking, params.task, ctx.isProjectTrusted()));
        const result = await pi.exec(cmd.command, cmd.args, {
          cwd: ctx.cwd, signal: controller.signal, timeout: (params.timeout ?? 600) * 1000, maxBuffer: 16 * 1024 * 1024,
        });
        const parsed = parseOutput(result.stdout);
        const failed = result.code !== 0 || result.killed || result.truncated || !!parsed.error || !parsed.completed;
        const report = [
          `Subagent ${failed ? "failed/incomplete" : "completed"} · ${model} · thinking requested: ${thinking} · exit: ${result.code}`,
          parsed.error, parsed.output || "(No final assistant report)",
          result.killed ? "Process terminated (abort, timeout, or output limit)." : "",
          result.truncated ? "Process output exceeded 16 MiB and was truncated." : "",
          result.stderr ? `stderr:\n${result.stderr}` : "",
        ].filter(Boolean).join("\n\n");
        return { content: [{ type: "text", text: truncate(report) }], isError: failed,
          details: { model, thinking, exitCode: result.code, report } };
      } finally {
        signal?.removeEventListener("abort", abort);
        running.delete(controller);
      }
    },
  });
}
