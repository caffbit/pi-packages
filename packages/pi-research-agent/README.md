# pi-research-agent

pi 唯讀 research subagent，負責查找、交叉驗證及整理程式庫與外部資料，將附來源的結果回覆給主 agent。

- **主 agent**：界定研究問題、判讀與綜合結果、做決策、規劃及修改程式。
- **Subagent**：檢查 repository、文件及可用外部來源，回報事實、來源、版本／日期、不確定性與存取限制。不修改檔案、不安裝依賴、不實作程式。

## 安裝

```bash
pi install /workspaces/personal/pi-packages/packages/pi-research-agent
```

目前 session 執行 `/reload`，或重新啟動 pi。

## 指令

```text
/research-agent                              顯示設定
/research-agent model                        互動選擇已配置認證的模型
/research-agent model provider/model-id      設定 subagent 模型（完整 ID）
/research-agent thinking                     互動選擇 thinking level
/research-agent thinking high                設定思考能力
/research-agent model inherit                跟隨主 agent 模型
/research-agent thinking inherit             跟隨主 agent thinking
/research-agent reset                        重設為全部 inherit
/research-agent run 查證套件 X 的升級風險      要求主 agent 委派研究並整理報告
```

Thinking 支援 `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`。pi 會依子模型能力限制實際 level；報告顯示要求的 level。不改變主 agent 的模型或 thinking。

## 全域設定

設定寫入 **`~/.pi/agents/extensions/pi-research-agent/config.json`**。所有專案、新 session 及重啟共用；每次執行指令或 tool 都會重新讀取。未設定欄位表示 inherit。

```json
{
  "model": "openai-codex/gpt-5.1-codex",
  "thinking": "high"
}
```

檔案透過暫存檔與 rename 原子寫入，權限為 `0600`；格式錯誤會回報錯誤。多個 session 同時設定時以最後寫入者為準。`reset` 寫入 `{}`。

## 委派行為與限制

- 提供 `research_subagent` tool：`{ "task": "查閱官方文件與目前程式碼，確認升級 X 的相容性；附 URL、版本與 file:line", "timeout": 900 }`。timeout 可設 1–3600 秒。
- Research subagent 可唯讀探索 repository，並在環境允許時透過既有命令查閱外部來源；應優先採用官方／第一手資料並交叉驗證重要主張。
- 報告需區分觀察事實與推論，提供 repository `file:line`、外部來源標題與 URL、版本／發布日期、矛盾、不確定性及存取限制。
- 每次啟動獨立 pi process/context，不繼承對話。主 agent 應提供明確問題、範圍、時效要求及期望輸出。
- 共享工作目錄及檔案，非 sandbox。子 process 停用 extensions、MCP、skills 及 prompt templates，避免遞迴委派與副作用。
- 子 process 只提供 `read,bash,grep,find,ls`，不提供 `edit` 或 `write`。指引禁止修改檔案、安裝依賴、變更設定、實作或 commit。**這不是作業系統層級唯讀限制**，bash 仍有目前使用者權限，只在可信專案使用。
- 子 process 使用 pi 自己的全域認證、環境變數與 models.json；僅由父 extension 註冊的 provider、臨時 API key 不會傳入。
- Esc、session shutdown、timeout 會中止執行。輸出超過 16 MiB 時中止；回傳報告限 1900 行 / 48 KiB，完整報告保留於 tool details。
- `completed` 只代表 subagent 正常回報，不保證研究完整或來源可存取；主 agent仍需檢查證據與限制。

## 測試

需要支援原生 TypeScript 的 Node.js（例如 Node.js 24）：

```bash
cd packages/pi-research-agent
npm test
```
