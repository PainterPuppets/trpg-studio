# TRPG Studio：互动文字跑团的 AI 编辑器

创作者可以新建一个《克苏鲁的呼唤》风格的文字跑团模组，借助 AI 助手修改它，再立刻试玩修改后的版本，试玩时由 AI 担任 KP（守秘人）。内置一个原创的演示模组 **「渡口夜灯」**（1925 年浙东水乡，1–2 名调查员，约半小时）。

![演示：剧本列表 → 编辑 → AI 助手修改 NPC → 接受 → 试玩当前修改（引擎拒绝、检定、关系表）→ 保存 → 开始 → 用一句话新建剧本](docs/demo.gif)

- **首页是剧本列表**：每个剧本有「编辑」和「开始」。「开始」玩的是最后保存的版本。
- **新建剧本**：可以从示例模组、空白剧本开始，也可以写一句设想让 AI 起草。还能导入一个模组文件夹或 zip。
- **AI 助手修改**：助手先读剧本，再提出修改（提案卡带字段级、词级 diff）。作者逐条或整体接受后，修改进入「编辑中」，点顶栏「保存」才写进剧本，生成一个新版本。编辑中的内容存在服务端，刷新不丢。
- **试玩修改后的版本**：编辑器里的「▶ 试玩」直接玩编辑中的内容，包括还没保存的修改。存档绑定开局时的那份快照。
- **接口和数据边界**：见 **[docs/接口与数据边界.md](docs/接口与数据边界.md)**，包括关系图、数据归属表、HTTP 接口，以及守住每条边界的测试。

## 设计原则：设定用文字，状态用结构

- **设定（作者写的）以文字为主。** 地点、NPC、物品、任务各有两段文字：「玩家可见」和「仅 KP 与 AI 可见」。检定建议、开口条件、秘密都直接写成句子，不拆成字段。结构化字段只保留引擎必须追踪的几项：地点出口（可以先隐藏）、NPC 和物品的开局位置、任务步骤、世界书触发词，以及调查员数值。
- **状态（玩的过程中变化的）由引擎持有。** 位置、背包、HP/理智/金钱、时间、任务进度、已发现的出口，还有按「NPC × 调查员」逐条记一句话的**关系表**（例如「被林之远逼问过，厌恶他；再沟通需困难成功」）。AI KP 只能通过白名单命令修改这些状态，骰子由引擎来掷。

## 启动

需要 Node ≥ 22.13（用到内置的 `node:sqlite`）和 pnpm。

```bash
pnpm install
pnpm dev          # API :8787 + 前端 :5173
```

打开 http://localhost:5173 。首次启动会自动建好「渡口夜灯」剧本。不配模型也能编辑、保存、看开场；要让 AI 改剧本或主持试玩，需要先连接一个模型。没连接时，「发送」「行动」等按钮置灰，提示「未连接模型 · 去设置」。

**模型**：通过 [Vercel AI SDK](https://ai-sdk.dev) 接入，KP 和 Agent 可以分别选模型。点右上角的「KP · … / Agent · …」打开设置。

- 服务商类型：Anthropic、OpenAI、Google、Vercel AI Gateway，以及任何 OpenAI 兼容接口（预设了 OpenRouter、DeepSeek、硅基流动、Kimi、百炼、本地 Ollama）。
- 保存后会自动拉取模型列表（拉不到可以手填）。「测试」会发一个极短的请求，检查 key、地址和模型。
- 也可以用环境变量：`ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`GOOGLE_GENERATIVE_AI_API_KEY`、`AI_GATEWAY_API_KEY`，它们会作为只读服务商出现。有 Anthropic key 时默认用 `claude-opus-5-5`（`TRPG_MODEL` 可覆盖）。
- 在设置里填的 key **明文**存在本地 `data/studio.db`（已在 .gitignore 里），接口只返回前后几位。

**数据**：默认存在 `data/studio.db`，可以用 `TRPG_DB` 改路径。删掉这个文件就是重置。

**测试**：

```bash
pnpm test                               # vitest：schema/合并、引擎/关系表/数据边界、Agent 循环、API 全流程（含未连接）
pnpm typecheck
pnpm exec playwright install chromium   # 第一次跑 e2e 前
pnpm e2e                                # Playwright：脚本假模型、独立端口和数据库
./scripts/record/record.sh              # 重新录制 docs/demo.gif（需要 ffmpeg）
```

测试和 e2e 不调用真实模型：它们注入 `packages/agents/testing` 里的脚本 KP 和脚本助手，只认演示模组路径上的关键词，但每一步都走真实的引擎命令和提案流程。e2e 的服务端入口是 `apps/web/test-server/e2e.ts`；产品入口 `apps/web/server/main.ts` 不注入任何模型。

## 演示路径

先在右上角的模型设置里连接一个模型。下面的路径也是 `e2e/demo.spec.ts` 用脚本模型自动走的那条。

1. **AI 助手修改**：首页「渡口夜灯」点「编辑」，再点 NPC「葛老四」，可以看到两段文字和开局地点。在右侧 Agent 输入「让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影」。
   - Agent 先读这个 NPC，再给出提案卡。
   - 点「全部接受」：顶栏变成「1 处修改未保存」，剧本本身还没变。
2. **试玩当前修改**：点「▶ 试玩（含未保存）」，选调查员，可以填一个骰子种子。
   - 输入「我想把那只铜铃拿过来」：引擎拒绝 `give_item`，因为铜铃在葛老四身上，不在你身边。KP 视角里能看到这次拒绝。
   - 依次点出口「出门 · 青石老街」→「渡口」，再输入「和船工聊聊」：引擎掷说服，AI 把这次见面写进关系表。
   - 离开后再回到渡口：葛老四会认出你，KP 视角的「在场的人」上显示「认识」。
3. **保存**：回到编辑器，点「保存」，生成 v2；Agent 对话还在。回首页点「▶ 开始」，玩的就是 v2。「历史版本」里能看每版改了什么，或还原旧版本。剧本在别处被改过的话，保存时不同字段自动合并，同一字段冲突让你逐条选。
4. **另一条路径**：输入「今晚守着渡口」，引擎做幸运检定，成功的那晚人影会从河里上来。接着「喊出「阿水」」→「问他老韩去了哪里」→「答应熄掉渡口的灯」，到达结局。在老韩的屋子里「搜查屋子，顺便检查后窗」，会揭示一个隐藏出口。
5. **新建剧本**：首页「＋ 新建剧本」→「用一句话让 AI 起草」，填一句设想。系统会建一个空白剧本，把设想交给 Agent；它的提案同样要你接受、试玩，再保存。

## 模组文件夹

每个版本都存成一个文件夹，可以在编辑器顶栏「导入导出」里下载 zip，或者导入文件夹/zip（作为新版本或新剧本）。

```
module.md                  type: module        ## 前情 / ## 开场 / ## 仅 KP
world/places/<id>.md       type: place         exits（可 hidden: true）；## 玩家可见 / ## 仅 KP
world/characters/<id>.md   type: character     at = 开局地点
world/items/<id>.md        type: item          at = 地点/NPC 的 id，或 player
quests/<id>.md             type: quest         ## 玩家可见 / ## 步骤 / ## 仅 KP
lore/<id>.md               type: lore          keys / always / visibility
investigators/<id>.md      type: investigator  数值在 frontmatter
.studio/layout.json        编辑器地图坐标
reference/、_开头的文件     原样保留，不解析
```

解析只看 frontmatter 的 `type` 和 `id`，目录名只是惯例。出现其他二级标题会报错，并给出文件和行号；正文里自己的小标题用 `###`。保存时只重写改到的实体文件，手改过格式的文件原样保留。

演示模组就是这样一个文件夹：[`packages/schema/seed/ferry-lantern/`](packages/schema/seed/ferry-lantern/)。

## 结构

```
packages/schema    作品文档（zod）· Change（实体 + 字段级修改）· 校验/级联删除/diff/三路合并 · 文件夹格式 · 默认车卡 · 演示模组与空白作品
packages/runtime   运行时状态 · CoC 检定（成功等级、奖励/惩罚骰、对抗、理智）· KP 白名单命令 · 上下文组装 · 玩家视图
packages/agents    工具循环 · AI KP · 创作助手 · 推荐行动 · AI SDK 适配与服务商；testing/ 是测试用的脚本模型
apps/web/server    Hono + SQLite：版本（不可变）、编辑中的工作区、提案、保存（三路合并）、试玩存档
apps/web/test-server  e2e 用的服务端入口（注入脚本模型）
apps/web/src       React：剧本列表与新建、编辑器（地图/表单/Agent/保存）、历史版本、试玩（桌面与手机）
docs/              接口与数据边界、演示 GIF
```

## 关键边界（摘要，详见 [docs/接口与数据边界.md](docs/接口与数据边界.md)）

- **写剧本只有一个入口**：`Change`。手改和 AI 提案共用同一套校验、diff 和合并。已保存的版本不可变（数据库触发器保证），保存时做三路合并。
- **AI 助手只能提案**：能读编辑中的内容（工具：`list_entities`、`read_entity`、`search`），写只有 `propose_changes`。提案先校验，再进待审列表；作者接受后才进编辑中，点「保存」后才成为新版本。
- **没有假模型**：没选模型时接口返回 503 `no-model`，界面置灰提示「未连接」。
- **运行时只读剧本快照**：开局时把某个已保存的版本、或编辑中的内容复制进存档，之后只改 `GameState`。AI KP 只能调白名单命令（`roll_check`、`move_player`、`give_item`、`relation`……），非法调用被拒绝，原因回给模型，状态不变。
- **玩家只拿玩家视图**：`GET /api/play/:id` 不含 KP 文字、关系表、备忘，也不含被拒绝的命令或幕后的物品移动。KP 视角单独走 `/api/play/:id/kp`，只在创作者试玩时显示（本地单用户工具，没有鉴权）。
- **多人**：状态里的 `players[]` 和关系表都按调查员分开记。命令都带 `player` 参数：多名调查员时必须指明是谁，只有一名时可以省略。
