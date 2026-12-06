import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { isConfig, type Config } from "./agent.ts";

export function configPath(): string {
  return join(homedir(), ".pi", "agents", "extensions", "pi-research-agent", "config.json");
}

export function loadConfig(path = configPath()): Config {
  let text: string;
  try { text = readFileSync(path, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const value: unknown = JSON.parse(text);
  if (!isConfig(value)) throw new Error(`無效的 research subagent 設定：${path}`);
  return { model: value.model, thinking: value.thinking };
}

export function saveConfig(config: Config, path = configPath()): void {
  if (!isConfig(config)) throw new Error("Invalid research agent config");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
  } finally { rmSync(temp, { force: true }); }
}
