# TRPG Studio：AI 互动剧本的编辑器

创作者新建一个由 AI 主持的互动剧本（跑团模组、恋爱、悬疑、生存……），让 AI 助手改它，改完马上试玩。

> **试题《我的合租室友是主播》**
> - 首次启动自动导入作品和完整版本链。编辑器「历史版本」里每一版都能「▶ 玩这一版」：**v1** 初始版、**v3** 界面修改版（v2 加客厅，v3 把「放下夜宵」改成茶几热区）、**v4** 最终版（带条件的世界书）。之后到 v24 是补的剧情、手机、图层、立绘和封面。
> - **录屏**：[从零做一遍](docs/record/make/roommate-make.mp4)（7 分半）：一句设想起草 → Agent 加客厅 → 按钮改热区和「草稿已变」的恢复 → 结局 → 带条件的世界书命中和未命中，全程真实模型，说明见[创作与试玩记录](docs/创作与试玩记录.md#录屏从零做一遍)。
> - 文档：[架构说明](docs/架构说明.md) · [接口与数据边界](docs/接口与数据边界.md) · [创作与试玩记录](docs/创作与试玩记录.md)（截图、录屏、失败与恢复）
> - 在线体验：https://studio.trpgcloud.com （邮箱验证码登录，评审邮箱需先加进白名单）

![演示：剧本列表 → 编辑 → AI 助手修改 NPC → 接受 → 试玩当前修改 → 保存 → 开始](docs/demo.gif)

## 功能

- **首页**：剧本卡片上「编辑」进编辑器，「▶ 开始」用最新保存的版本开一局。首页开的局是玩家界面，没有创作者面板，「退出」回列表；进度存在存档里，卡片上能「▶ 继续」。
- **新建**：首页输入框写一句设想，或拖进设定集（PDF、Word、图片……），AI 读完起草一份能玩的剧本；也能从示例模组、空白剧本开始，或导入文件夹 / zip。
- **AI 助手**：交互参照 Claude Code，有多段对话、`/` 命令、`@` 引用实体，模式可切「逐条确认 / 自动 / 先出计划 / 问答」。它能读整份剧本、看图、搜网页，也能在 JS 沙箱里跑脚本。它写的东西都是**提案**，带字段级 diff；作者接受后进「编辑中」，点「保存」才成为新版本。
- **助手自己试玩**：`playtest` 工具和玩家走同一套试玩接口，改完页面、动作、世界书后自己验证一遍；`preview_page` 截图看页面。
- **试玩**：编辑器里「▶ 试玩」直接玩编辑中的内容（含未保存的修改）。旁边的创作者视角可以看本轮上下文全文、每条世界书命中或未命中的原因、触发器和变量，还能切回之前的回合。
- **页面**：作品可以带 AI 写的 HTML 页面（私信、场景、手机），跑在沙箱 iframe 里，通过 `data-action` / `data-goto` 引用动作和换页。编辑器左边是实时预览，在预览里点元素就能交给 Agent。
- **版本**：每次保存都是一个不可变版本。开局时把那一版复制进存档，作品之后怎么改都不影响旧存档。剧本在别处被改过时，保存会做三路合并。

## 设计原则

- **设定用文字，状态用结构。** 地点、角色、物品各有「玩家可见」和「仅主持人」两段文字，开口条件、秘密都直接写成句子。结构化字段只保留引擎要追踪的：出口、开局位置、任务步骤、世界书触发词和条件、变量。
- **平台是基座，规则在剧本里。** 引擎只管世界状态，包括位置、物品、时间、变量、关系表和触发器。检定、理智这些规则是剧本里的 `rules/` 规则包，包含规则说明、变量声明和 QuickJS 沙箱里的工具脚本。平台自带「克苏鲁的呼唤 7 版」和「纯叙事」两个规则包，也可以不带。规则包还决定叫法：默认是「角色 / 主持人」，CoC 是「调查员 / KP」。
- **状态只由引擎改。** 场景动作由引擎执行，不经过模型。AI 主持人只能调白名单命令，非法调用被拒绝，原因回给模型，状态不变。

## 启动

需要 Node ≥ 22.13（用到 `node:sqlite`）和 pnpm。

```bash
pnpm install
pnpm dev          # API :8787 + 前端 :5173
```

打开 http://localhost:5173 。首次启动会导入三个作品：试题作品（带版本链和图片）、生存小样《停电第七天》（只用作品文件写成，引擎没为它加代码）、示例 CoC 模组《渡口夜灯》。

**模型**：首页左下角「模型」（编辑器里在右上角）分别设置主持人、Agent、图像三个角色。
- 服务商支持 Anthropic、OpenAI、Google、Vercel AI Gateway，以及任何 OpenAI 兼容接口（OpenRouter、DeepSeek 等有预设）。保存后自动拉模型列表，「测试」检查 key 和地址。
- 也可以用环境变量 `ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`GOOGLE_GENERATIVE_AI_API_KEY`、`AI_GATEWAY_API_KEY`。有 Anthropic key 时默认用 `claude-opus-5-5`，`TRPG_MODEL` 可以覆盖。
- 试题作品录制时，主持人用 `deepseek-flash`，Agent 用 `deepseek-v4-pro` / `claude-sonnet-5-5`，图像用 `gemini-3.1-flash-image`。图像是可选的，没配时素材可以上传。
- 没连接模型时，相关按钮置灰并提示「未连接」，不会用假回复代替。

**数据**：存在 `data/studio.db`（`TRPG_DB` 可以改路径），删掉就是重置。界面里填的 key 明文存在这个文件里，接口只返回前后几位。

**测试**：

```bash
pnpm test        # vitest：schema、引擎、数据边界、Agent 循环、API 全流程
pnpm typecheck
pnpm e2e         # Playwright（第一次先 pnpm exec playwright install chromium）
```

测试不调用真实模型：它们注入 `packages/agents/testing` 里的脚本模型，但走的是真实的引擎命令和提案流程。产品入口 `apps/web/server/main.ts` 不注入任何模型。试题流程的测试主要在 `apps/web/server/pages.test.ts`、`triggers.test.ts`、`playtest.test.ts` 三个文件里。

## 作品文件夹

每个版本都能在编辑器「导入导出」里下载成 zip，也能把文件夹或 zip 导入成新版本或新剧本。

```
module.md                  type: module        元信息；## 前情 / ## 开场 / ## 仅 KP
world/places/<id>.md       type: place         出口在 frontmatter；## 玩家可见 / ## 仅 KP
world/characters/<id>.md   type: character     at = 开局地点
world/items/<id>.md        type: item          at = 地点 / 角色的 id，或 player
quests/<id>.md             type: quest         ## 玩家可见 / ## 步骤 / ## 仅 KP
lore/<id>.md               type: lore          世界书：触发词、使用条件、扫描范围
investigators/<id>.md      type: investigator  数值的键是规则包的角色变量
pages/<id>.html            <!--- type: page --->   页面 HTML，开头注释块是 YAML
actions/<id>.md            type: action        条件、效果
triggers/<id>.md           type: trigger       条件、到点时间、效果
assets/<id>.md + 图片       type: asset         素材元信息（hash、提示词）
rules/rules.md             type: rules         规则包名、叫法、给主持人的规则说明
rules/vars/<id>.md         type: var           变量声明
rules/{tools,hooks,lib}/<id>.js                 规则脚本：主持人工具 / 自动运行 / 共用函数
```

解析只看 frontmatter 的 `type` 和 `id`，目录名只是惯例；`reference/` 和 `_` 开头的文件原样保留。保存时只重写改到的文件。例子：[`packages/schema/seed/ferry-lantern/`](packages/schema/seed/ferry-lantern/)、[`roommate-history/v24/`](packages/schema/seed/roommate-history/v24/)。

## 结构

```
packages/schema    作品文档（zod）· Change · 校验 / diff / 三路合并 · 文件夹格式 · 内置作品与规则包
packages/runtime   游戏状态 · 世界命令 · 规则脚本沙箱 · 上下文组装 · 玩家视图
packages/agents    工具循环 · AI 主持人 · 创作助手 · 服务商适配；testing/ 是测试用的脚本模型
apps/web/server    Hono + SQLite：版本、工作区、提案、存档、试玩接口、页面预览、playtest
apps/web/src       React：首页、编辑器、历史版本、试玩
docs/              架构说明、接口与数据边界、创作与试玩记录
```

## 关键边界

详见 [docs/接口与数据边界.md](docs/接口与数据边界.md)。

- **改剧本只有一个入口：`Change`。** 手改和 AI 提案共用同一套校验、diff 和合并。已保存的版本不可变，由数据库触发器保证。
- **AI 助手只能提案。** 提案先校验，引用不存在的动作这类修改直接拒绝；提案之后草稿又被改过，接受时返回 409，可以基于当前草稿重新生成。
- **存档只读快照。** 开局后只改 `GameState`。每一轮发给模型的上下文原样存进 `turns.context`，可以回头查。
- **玩家只拿玩家视图。** `GET /api/play/:id` 不含仅主持人可见的文字和关系表。主持人视角单独走 `/api/play/:id/kp`，只在编辑器开的试玩里显示（本地单用户工具，没有鉴权）。
