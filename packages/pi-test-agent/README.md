# pi-test-agent

pi subagent 只負責執行既有測試這類重複性工作，將實際結果回覆給主 agent。

- **主 agent**：規劃測試、撰寫測試、提供執行命令、判讀結果、分析原因及修改程式。
- **Subagent**：依指示執行測試，回報 command、工作目錄、exit code、通過／失敗／略過數量、失敗輸出與阻礙。不撰寫測試、不修復、不深入分析，也不自行反覆重跑直到通過。

## 安裝

```bash
pi install /workspaces/personal/pi-packages/packages/pi-test-agent
```

目前 session 執行 `/reload`，或重新啟動 pi。

## 指令

```text
/test-agent                            顯示設定
/test-agent model                      互動選擇已配置認證的模型
/test-agent model provider/model-id    設定 subagent 模型（完整 ID）
/test-agent thinking                   互動選擇 thinking level
/test-agent thinking high              設定思考能力
/test-agent model inherit              跟隨主 agent 模型
/test-agent thinking inherit           跟隨主 agent thinking
/test-agent reset                      重設為全部 inherit
/test-agent run 執行目前修改的相關測試  要求主 agent 委派測試並整理報告
```

Thinking 支援 `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`。pi 會依子模型能力限制實際 level；報告顯示的是要求的 level。不改變主 agent 的模型或 thinking。

## 全域設定

設定寫入 **`~/.pi/agents/extensions/pi-test-agent/config.json`**（依需求使用 `agents` 複數，不是 pi 一般使用的 `agent`）。所有專案、新 session 及重啟共用；每次執行指令或 tool 都會重新讀取，其他 session 的更新亦會生效。未設定的欄位表示 inherit。

```json
{
  "model": "openai-codex/gpt-5.1-codex",
  "thinking": "high"
}
```

上例模型僅供格式參考，請選擇自己可用的模型。檔案透過暫存檔與 rename 原子寫入，權限為 `0600`；格式錯誤會回報錯誤，不默默覆蓋。多個 session 同時設定時以最後寫入者為準。`reset` 寫入 `{}`。

## 委派行為與限制

- 提供 `test_subagent` tool：`{ "task": "在 /path/to/project 執行 npm test，回報結果，不修改任何檔案", "timeout": 600 }`，timeout 可設 1–3600 秒。
- Tool 的 prompt guideline 僅要求主 agent 委派測試執行與結果收集；規劃、撰寫、分析與修復仍由主 agent 負責。這是模型指引，不是攔截所有 bash 的強制路由。
- 每次啟動獨立 pi process/context，不繼承對話。主 agent 應提供明確測試命令、工作目錄、限制與需要重跑的次數。未指定命令時，subagent 只能查找既有測試入口；有歧義則回報主 agent，不自行規劃。
- 共享工作目錄及檔案，非 sandbox。Tool 依序執行以減少衝突；主 agent 也不應同時修改相同檔案。
- 子 process 停用 extensions、MCP、skills 及 prompt templates，避免遞迴委派與其他 extension 副作用。使用內建工具，保留專案 context files，沿用父 session 的專案信任決定。
- 子 process 使用 pi 自己的全域認證、環境變數與 models.json；僅由父 extension 註冊的 provider、臨時 API key 不會傳入。此類模型需先配置為子 process 可用的 provider。
- 子 process 只提供 `read,bash,grep,find,ls`，不提供 `edit` 或 `write`。指引禁止修改程式、測試、設定或 snapshot，禁止修復失敗、安裝依賴、外部服務存取及破壞性操作；測試執行器正常產生的暫存檔、log、coverage 除外。**這不是作業系統層級唯讀限制**，bash 仍有目前使用者權限。只在可信專案使用。
- Esc、session shutdown、timeout 會中止執行。輸出超過 16 MiB 時中止並標示不完整；回傳報告限 1900 行 / 48 KiB，截斷前報告存於 tool details。
- `completed` 僅代表 subagent 正常回報，不代表測試通過。測試結論以報告中的實際 command、exit code 與證據為準。

## 測試

需要支援原生 TypeScript 的 Node.js（例如 Node.js 24）：

```bash
cd packages/pi-test-agent
npm test
```
