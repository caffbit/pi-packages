# tmux-pi-hatch

一個 tmux plugin（附一個 pi extension），為每個專案目錄在 popup 裡開一個 pi
工作階段。開 hatch、把工作交給 pi、關掉 popup 回到編輯器；工作階段活在自己
的 nested tmux session 裡，關掉 popup 不會中斷它。想查看時，`fzf` picker 列出
每個執行中的工作階段、顯示各自狀態，並直接跳過去。工作階段結束或需要你接手
時，鈴聲會標亮你當初啟動它的視窗——不必打開 picker 也知道該去哪裡。

設計上刻意保持簡單：就是幾支 shell script 加一個 extension。

移植自 [craftzdog/tmux-claude-hatch](https://github.com/craftzdog/tmux-claude-hatch)，
把 Claude Code 專屬的部分換成 pi：狀態不再讀 Claude Code 的 session 檔，改由本
套件的 pi extension 自行回報。

## 適用對象

- 想待在編輯器（(Neo)vim、Emacs）主 tmux session 裡工作的人
- 還是自己讀、寫、審程式碼的人
- 想用一個小工具管理 agent session，而不是一整套 agent 平台的人

不適合：把重心放在 agent 聊天介面、需要跨多家 AI provider 管理 session、或
是跑一大群 agent 而完全不看程式碼的人。

## 功能

- **中央 picker**（`prefix` + `u`）列出每個執行中的 pi——同一個專案裡多個、
  以及散落在一般 pane 裡的都算。
- **即時狀態**：`working` / `waiting` / `idle`，由 pi extension 在事件發生時
  寫入狀態檔，一眼看出誰在等你。
- **即時預覽**：picker 內直接看每個 agent 的畫面。
- **智慧跳轉**：選取後把 client 切到當初啟動它的視窗，再以 popup 疊在上面
  resume 該工作階段。
- **啟動器**（`prefix` + `y`）為目前目錄開啟／接回一個 pi 工作階段。
- **快速 kill**（`ctrl-x`）結束 picker 裡選取的 agent。
- **複製位置**（`ctrl-y`）把 agent 的 `session:window.pane` 放進剪貼簿，直接
  給 `tmux send-keys -t` 之類的指令使用。
- **鈴聲轉發**：dedicated session 裡的鈴聲會標亮你當初啟動它的視窗，不開
  picker 也會注意到。

## 需求

- **tmux ≥ 3.2**（需要 `display-popup`）
- **[fzf](https://github.com/junegunn/fzf)** — picker UI
- **[jq](https://jqlang.org/)** — 解析狀態檔
- **pi**，且已安裝本套件的 extension（狀態與鈴聲由它提供）
- bash；macOS 或 Linux

## 安裝

### 1. pi extension

```bash
pi install /path/to/pi-packages/packages/tmux-pi-hatch
```

目前 session 執行 `/reload`，或重新啟動 pi。extension 只在 `$TMUX` 存在時
做事，在 tmux 外完全不會掛任何 handler。

### 2. tmux plugin（tpm）

在 `~/.tmux.conf`（或 `~/.config/tmux/tmux.conf`）加入：

```tmux
set -g @plugin 'your-name/tmux-pi-hatch'
```

按 `prefix` + <kbd>I</kbd> 安裝。

> **按鍵提醒**：預設綁 `prefix` + `y`（啟動）與 `prefix` + `u`（列表）。若你
> 已經把這兩個鍵用在別處，改[選項](#選項)，或確定 plugin 在你自己的綁定
> **之後**載入（把 `run '~/.tmux/plugins/tpm/tpm'` 放在那些綁定之後）。

### 手動安裝 tmux 端

```sh
git clone <repo> ~/clone/path
```

在 `~/.tmux.conf` 加入後重載（`prefix` + <kbd>r</kbd> 或
`tmux source ~/.tmux.conf`）：

```tmux
run-shell ~/clone/path/pi_hatch.tmux
```

## 使用

| 按鍵           | 動作                                                            |
| -------------- | --------------------------------------------------------------- |
| `prefix` + `y` | 為目前目錄啟動（或接回）pi 工作階段，開在 popup 裡              |
| `prefix` + `d` | 關掉 popup 回到原視窗；pi 工作階段繼續跑                        |
| `prefix` + `u` | 開啟 agent picker                                               |

picker 內：

| 按鍵                        | 動作                                                    |
| --------------------------- | ------------------------------------------------------- |
| `enter`                     | 跳到該 agent                                            |
| `ctrl-x`                    | kill 選取的 agent                                       |
| `ctrl-y`                    | 複製選取 agent 的位置（例如 `pi-88074b0e:0.0`）並關閉   |
| `↑` / `↓`、輸入文字過濾     | fzf 操作                                                |

需要你處理的 agent（`waiting`、`idle`）會排在最前面。設
`@pi_sort 'recent'` 改成純粹依最後活動時間排序。

每個執行中的 pi 都有自己的資料列——picker 以**行程**辨識，而不是 tmux
session。所以同一個專案裡的多個 agent 會分別列出，你手動在一般 pane 啟動的
pi 也一樣。

## 狀態是怎麼來的

pi 沒有像 Claude Code 那樣把狀態寫在 session 檔裡，所以由本套件的 extension
（`extensions/pi-hatch.ts`）負責回報：

| pi 事件                          | 狀態      |
| -------------------------------- | --------- |
| `session_start`                  | `idle`    |
| 使用者送出 prompt（`input`）     | `busy`    |
| `agent_start`                    | `busy`    |
| `ui_prompt_start`（等你回答）    | `waiting` |
| `ui_prompt_end`                  | `busy`    |
| `agent_settled`（這一輪結束）    | `idle`    |
| `session_shutdown`               | 刪除紀錄  |

每次變化都寫入
`${XDG_CACHE_HOME:-~/.cache}/tmux-pi-hatch/sessions/<pid>.json`，並順手更新
picker 快取。`scripts/agents.sh` 再以 pid → tty → pane 的 join 把紀錄對到
tmux pane；若該 pid 已經不存在、或已被其他程式回收，就丟掉那一列（避免
SIGKILL 留下的殘檔變成幽靈 agent）。

只有互動式（TUI）session 會回報。subagent、`-p`、RPC 模式雖然繼承 `$TMUX`
與 `$TMUX_PANE`，但不會寫狀態檔，否則每個子行程都會在母 pane 多出一列。

鈴聲寫在 `/dev/tty`，也就是 pane 自己的 pty，tmux 才會把它算成一次 bell。

## 選項

在 plugin 載入前設定（括號是預設值）：

```tmux
set -g @pi_launch_key      'y'       # prefix 鍵：為目前目錄啟動／開啟
set -g @pi_list_key        'u'       # prefix 鍵：開啟 picker
set -g @pi_command         'pi'      # 新 session 執行的指令
set -g @pi_args            ''        # 附加在指令後的參數
set -g @pi_session_prefix  'pi-'     # tmux session 名稱前綴
set -g @pi_popup_width     '90%'     # popup 寬
set -g @pi_popup_height    '90%'     # popup 高
set -g @pi_fzf_options     ''        # 額外傳給 fzf 的選項
set -g @pi_picker_cache    'on'      # 用快取畫 picker 的第一幀
set -g @pi_sort            'status'  # 排序：'status' 或 'recent'
set -g @pi_forward_bell    'on'      # 鈴聲時標亮來源視窗
```

例如啟動時附上額外參數：

```tmux
set -g @pi_args '--model openai-codex/gpt-5.1-codex'
```

環境變數：

| 變數                 | 用途                                            |
| -------------------- | ----------------------------------------------- |
| `PI_HATCH_STATE_DIR` | 狀態檔的基礎目錄（預設 XDG cache 下的 `tmux-pi-hatch`） |
| `PI_HATCH_PICKER`    | 指定 picker 路徑，讓 extension 知道去哪更新快取 |

## 自訂 fzf picker

`@pi_fzf_options` 會原樣傳給 `fzf`，可以加上自己的綁定。vim 風格範例：

```tmux
set -g @pi_fzf_options "\
  --prompt 'nav> ' \
  --bind 'j:down' \
  --bind 'k:up' \
  --bind 'q:abort' \
  --bind 'x:execute-silent(kill {3})+reload(sleep 0.3; \$PI_HATCH_PICKER --list)' \
  --bind 'i:unbind(j,k,q,i,a,x)+change-prompt(filter> )' \
  --bind 'a:unbind(j,k,q,i,a,x)+change-prompt(filter> )' \
  --bind 'esc:rebind(j,k,q,i,a,x)+change-prompt(nav> )'"
```

`$PI_HATCH_PICKER` 是 picker 匯出的路徑，專門給這種 `--bind` 用；在雙引號值
裡寫成 `\$PI_HATCH_PICKER`，tmux 才會存下字面的 `$`。

## 開發

```bash
cd packages/tmux-pi-hatch
node --test test/*.test.ts
```

## 致謝

- **[tmux-claude-hatch](https://github.com/craftzdog/tmux-claude-hatch)** —
  Takuya Matsuyama（MIT）。本套件是它的 pi 移植版：picker、popup 啟動器、鈴聲
  轉發與 jump 邏輯都源自這個專案，原專案的 `LICENSE` 也一併保留。
- **[fzf](https://github.com/junegunn/fzf)** — picker 介面。
- **[jq](https://jqlang.org/)** — 解析 agent 狀態檔。

## 授權

[MIT](LICENSE)，版權聲明依原專案：[tmux-claude-hatch](https://github.com/craftzdog/tmux-claude-hatch)
© Takuya Matsuyama。
