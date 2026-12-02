# TRPG Studio：跑团模组的 AI 创作编辑器

试题：「一个 AI 编辑器，创作者可以新建互动作品，借助 AI 助手修改作品，并试玩修改后的版本。」

这里的「互动作品」是一份 COC 风格的 TRPG 模组，采用 node-based 结构（节点、线索、揭示）。试玩时由 AI 担任 KP（守秘人）带玩家跑团。

## 启动

需要 Node ≥ 22.13（用到内置的 `node:sqlite`）和 pnpm。

```bash
pnpm install
pnpm dev          # API :8787 + 前端 :5173（5173 被占用时 Vite 会自动换端口，看终端输出）
```

打开 http://localhost:5173 。首次启动会自动导入内置种子模组「灯塔守望者」（quest-graph 的 `examples/lighthouse`）。

- **模型**：环境里有 `ANTHROPIC_API_KEY` 时，AI 助手和 AI KP 用 Claude（默认 `claude-opus-5-5`，可用 `TRPG_MODEL` 覆盖）；没有 key 时自动进入 **mock 模式**，右上角会显示「mock 模式」。`TRPG_MOCK=1` 可以强制使用 mock。
- **单端口运行**：`pnpm start` 先构建前端，再由 API 服务托管，地址是 :8787。
- **数据**：默认存在 `data/trpg.db`（SQLite，Node 内置的 `node:sqlite`），可用 `TRPG_DB` 修改路径。删掉这个文件就是重置。

```bash
pnpm test         # vitest：schema/ops 校验、运行时确定性与重放、KP/助手越权、API 全流程（45 个）
pnpm typecheck    # 5 个包/应用的 tsc
pnpm e2e          # Playwright：mock 模式下走完整演示流程，再做一次 375px 宽度检查（独立端口和数据库）
```

## 演示流程

1. 作品列表 → 选「从 lighthouse 种子开始」→ 新建（也可以直接打开已有的种子作品）。
2. 编辑器右侧「AI 助手」中输入：**加一个分支：调查员可以贿赂灯塔看守拿到钥匙**（也可以点「示例：贿赂看守」）。
3. 助手依次调用 `get_outline` → `read_node` → `propose_ops`。对话里会出现一张**提案卡**，内容包括：按实体列出的 diff（新增节点「灯塔看守老乔」、6 条线索、2 个世界实体）、校验结论（「没有引入结构问题或 R1–R8 提醒」），以及原始 ops JSON。此时作品仍然是 v1。
4. 点「接受，生成新版本」后，标题栏变成 v2，「版本」面板里多出一条作者为 AI 的版本，点开能看到 diff。
5. 顶部选择 v2，（可选）填写骰子种子，然后点「▶ 开始试玩」。开场会自动拿到「布朗提到灯塔看守」→ 点「→ 灯塔看守老乔」→ 输入「我把钱塞给他，贿赂他把钥匙给我」→ 拿到「灯塔钥匙」→ 输入「我请他喝一杯，跟他聊聊天」→ 拿到「夜里的船灯」→「→ 港口」→「→ 灯塔」（触发理智检定）→「★ 阻止仪式」。
6. 闭环：点「验证重放」，从种子和回合记录重算，结果应与存档一致。点「交给 AI 助手分析」并发送，助手会读取试玩证据（只读）。这次在港口错过了只能靠检定拿到的线索，所以助手会提出修改（给它补一个扮演获取方式），作为新的待审提案。

`e2e/demo.spec.ts` 用 Playwright 自动走完上面全部步骤。

## 目录

```
packages/schema    作品 schema（zod）+ ops + 校验 + diff；vendored quest-graph 解析器与 R1–R8 检查（src/qg/）；lighthouse 种子
packages/runtime   快照编译、种子骰子、step()、KP 白名单命令、玩家/KP 视图、试玩证据
packages/agents    通用工具循环；创作助手（工具 + 能力对象 + mock）；AI KP（工具 + mock）；Anthropic 适配
apps/web/server    Hono + SQLite：版本库、提案、对话、存档 API
apps/web/src       React 前端：作品列表 / 编辑器 / 试玩
e2e/               Playwright 演示脚本
```

---

## 接口与数据边界

### 一句话

**作品**是一份带 schema 的数据，每个版本都不可变。编辑器和 AI 助手都只能通过 **ops** 产生新版本，AI 助手还必须经过创作者接受。**运行时**只读某个版本编译出的**快照**，游戏进度单独存进**存档**。AI KP 只能读快照的投影和存档，只能用**白名单命令**改动存档。

```
                    ┌──────────── packages/schema（唯一标准）────────────┐
                    │ ScenarioDoc · Op · validateDoc · evaluateOps · diff │
                    └───────▲───────────────▲──────────────────▲─────────┘
                            │               │                  │
   编辑器（创作者）──── ops ──┤      AI 助手 ── propose_ops ──┤        compileSnapshot(doc@vN)
     POST /ops（直接提交）   │   （只读工具 + 提案，无写库句柄）│                  │
     accept / reject 提案 ───┘                                 │        只读快照 Snapshot(hash)
                                                               │                  │
                    versions（不可变，触发器禁止改删） ◀── commit（事务 + 乐观锁）    │
                                                                                  ▼
            试玩证据（只读）◀── saves + turns ◀── step(快照, 状态, {玩家输入, KP 命令, 叙述})
                                                        ▲
                                            AI KP：kpView（只读）+ 白名单命令
```

### 三方的接口清单

**1. 作品编辑器（创作者，HTTP）**

| 接口 | 作用 |
|---|---|
| `GET /api/works` · `POST /api/works {title, from: blank\|lighthouse}` | 列出作品 / 新建作品（生成 v1） |
| `GET /api/works/:id` | 最新版本的 doc 和诊断 |
| `GET /api/works/:id/versions` · `GET /api/works/:id/versions/:v` | 版本历史；某个版本的 doc、相对父版本的 diff、诊断 |
| `POST /api/works/:id/ops {baseVersion, ops, message}` | **手动编辑**：和 AI 同一套 ops 和校验，直接提交成新版本；版本过期返回 409，校验不过返回 422 |
| `GET /api/works/:id/proposals` | 提案列表（含 diff 和新增/消除的诊断） |
| `POST /api/proposals/:pid/accept` · `/reject` | 接受（按提案的 baseVersion 提交，过期则提案变成 `stale` 并返回 409）/ 拒绝 |
| `POST /api/works/:id/chat {message}` · `GET …/chat` | 与 AI 助手对话 |

**2. AI 创作助手（模型能看到的全部工具，`packages/agents/src/assistant.ts`）**

| 工具 | 读/写 | 说明 |
|---|---|---|
| `get_outline` | 读 | 目录：当前版本号、元信息、节点（id/标题/类型/标记/父节点/线索 id）、揭示、世界实体、诊断计数 |
| `read_node {id}` | 读 | 一个节点的完整内容、其中的线索，以及指向它的线索 |
| `read_entities {ids}` | 读 | 按 id 读取线索、揭示、世界实体 |
| `get_diagnostics` | 读 | 结构错误和 quest-graph R1–R8 提醒 |
| `read_playtest_evidence` | 读 | 最近 5 次试玩的摘要：去过/没去过的节点、错过的线索、失败的检定、卡住的回合、被拒绝的 KP 命令 |
| `propose_ops {baseVersion, ops, rationale}` | **只能提案** | 先做 schema 校验和语义校验，结果有三种：`rejected`（附阻断原因，可以修正后重提）、`stale`（版本过期，应重新读取再提）、`pending`（进入创作者的 diff 预览） |

助手拿到的是一个**能力对象**（`AssistantCapabilities`），只有上面 6 个方法，没有数据库句柄。模型输出的每个工具调用都会在 `dispatch()` 里先过 zod 校验：未知工具和非法参数会作为错误结果返回给模型，不会被执行。

**ops**（`packages/schema/src/ops.ts`，zod 可辨识联合）：`addNode / editNode / removeNode / addClue / editClue / removeClue / link / unlink / addRevelation / editRevelation / removeRevelation / addWorld / editWorld / removeWorld / editMeta`。`patch` 只覆盖写了的字段，不会用默认值把其他字段冲掉。

**提案评估**（`evaluateOps`）按顺序做四件事：
1. 逐条 zod 校验 op；
2. 应用 ops（目标不存在、id 冲突都会被拒绝）；
3. 对结果做完整校验：zod、结构检查（悬空引用、错误的目标类型、重复 id、父子环，这些是 error），以及原样复用 quest-graph 的 `runChecks`（R1 三线索、R2/R3 反向三线索、R5 可达性、R6 红鲱鱼……）；
4. 与基线版本比较，算出新增和消除的诊断。

阻断落版的情况：error，以及**这次修改新引入的不可达节点（R5）**，因为加了分支却走不到几乎总是 bug。其他新增的提醒（例如「新节点只有 1 条入边」）不阻断，但会显示在预览里，并返回给 AI 让它自行修正。

**3. 玩家运行时（HTTP + AI KP 工具）**

| 接口 | 作用 |
|---|---|
| `POST /api/works/:id/saves {version?, seed?}` | 把指定版本编译成快照，开新存档，返回玩家视图 |
| `GET /api/saves/:sid` | 玩家视图和事件流 |
| `POST /api/saves/:sid/turn {text}` | 一个回合：AI KP 读 `kpView`、发命令、叙述，再由 `step()` 权威结算 |
| `GET /api/saves/:sid/replay` | 从种子和回合记录重放，检查结果与存档一致 |
| `GET /api/works/:id/saves` · `GET /api/works/:id/evidence` | 试玩记录 / 交给助手的证据 |

| AI KP 白名单命令 | 运行时规则 |
|---|---|
| `move_to_node {node}` | 节点必须存在于快照里，并且调查员**知道怎么去**：拿到过指向它的线索、相邻、`next`、父子、去过、开场、`known`，或者是主动节点（由 KP 按触发条件引入） |
| `roll_check {skill, clue?, difficulty?}` | 技能必须在调查员卡上。带 clue 时，这条线索必须在当前场景、还没获得、能用这个技能获取；难度以作品为准（KP 不能私自降难度）；同一条线索同一技能失败后不能重复检定 |
| `grant_clue {clue}` | 线索必须在当前场景、还没获得，并且**不是只能靠检定**获得（「贿赂」「交谈」这类扮演方式可以由 KP 发放） |
| `san_loss {success, failure, reason}` | 必须是骰子表达式，单次上限 20；理智归零时游戏结束 |
| `end_game {ending}` | 只能在终局（或带 `## 结局` 的）节点，并且必须是作品里写好的结局之一 |

不合法的命令不会抛错，而是变成 `rejected` 事件：状态不变，KP 会看到拒绝原因并在叙述里自然处理。这些事件也会进入试玩证据。

`kpView` 是 KP 的全部可读材料：当前场景（含 gm_text、变化、结局）、此处的线索及获取方式、可以去的节点、主动节点的触发条件、已获线索、失败的检定、调查员。KP **读不到**整份作品，也读不到其他场景未公开的线索。

浏览器只拿到两样东西：`playerView`（当前场景的公开文本、已获线索、可以去的地方、检定提示（只有技能名）、调查员卡），以及经过 `playerEvents` 投影的事件流（被拒绝的 KP 命令只显示「被规则拒绝」，因为原因里可能出现未获得的线索或没去过的节点；检定事件不带对应的线索 id）。两者都**不含** gm_text、真相和未获得的线索，测试 `api.test.ts` 会检查这一点。

### 谁能读写哪些数据

| 数据 | 编辑器（创作者） | AI 助手 | 运行时 `step()` | AI KP | 玩家（浏览器） |
|---|---|---|---|---|---|
| 作品版本 `versions`（doc） | 读全部；通过 ops 写**新**版本 | 通过工具读 head；**只能提案** | —（只读快照） | — | — |
| 提案 `proposals` | 读；接受/拒绝 | 创建（经校验后才写入） | — | — | — |
| 快照 Snapshot（某版本编译、冻结） | — | — | 读 | 读其投影 `kpView` | 读其投影 `playerView` |
| 存档 `saves.state` | 读（试玩列表） | — | **唯一写入者**（新状态） | 读（`kpView`）；只能用白名单命令影响 | 读其投影 |
| 回合记录 `turns`（输入 + 事件） | 读 | 读摘要（试玩证据） | 追加 | 产出输入（命令 + 叙述） | 读投影后的事件流 |
| 骰子 RNG 状态 | — | — | 读写（保存在存档里） | — | — |

### 版本与存档的关系

- 作品版本按 `(work_id, version)` 存储，**不可变**：SQLite 触发器禁止对 `versions` 做 UPDATE 和 DELETE。每次修改都在一个事务里检查 `head == baseVersion`、校验、写入 `head+1`（乐观锁）。手动编辑和接受提案用的是同一个 `commit`。
- 存档绑定 `(work_id, version)` 和快照 hash。`step()` 遇到 hash 不符会直接拒绝（`RuntimeMismatch`），所以作品之后再怎么改，旧存档都能继续在它的旧版本上玩，也能被重放。
- 存档 = 种子 + 回合输入序列 + 当前状态。`turns` 保存每一回合 `step()` 的完整输入（玩家文本、KP 命令、叙述），`replay` 从种子重算即可复现，状态逐字节一致。
- 试玩证据按存档计算，并标注所属版本。助手据此提出的修改又会生成新版本，形成「改 → 玩 → 看证据 → 再改」的闭环。

### `step` 的签名，以及为什么 KP 命令算在输入里

`step(snapshot, state, { player, commands, narration }) → { state, events }` 是纯函数：不读时钟，不用 `Math.random`，RNG 状态在 `state.rng` 里，快照是深冻结的。

题目里的签名是 `step(快照, 状态, 玩家输入)`。这里把「这一回合 KP 发出的命令」也作为输入的一部分，因为 LLM 本身不确定：如果 `step` 内部调用 LLM，就做不到可复现。所以拆成两层：

1. **KP 层**（不确定）：LLM 读 `kpView`，逐条发命令。每条命令由 `applyCommand`（与 `step` 是同一段代码）当场结算，结果返回给 LLM，比如先看骰子再叙述。
2. **结算层**（确定）：服务端把这一回合收集到的 `{player, commands, narration}` 交给 `step` 权威重算，存档里存的就是这个输入。

于是「LLM 说了什么」只是记录下来的输入，而「它造成了什么」完全由确定性的规则决定，可以测试，也可以重放。测试会检查：同种子同输入得到逐字节相同的结果；KP 回合预览出的事件与 `step` 的权威结果一致；从存档重放得到同样的状态。

### 为什么这样划分

- **单一 schema**：编辑器表单、AI 的 `propose_ops` 工具定义（直接由 zod 导出成 JSON Schema）、运行时快照都来自 `packages/schema`。任何一方都不能私自扩展数据格式，格式变化时三方一起在编译期报错。
- **AI 只提案，不落版**：LLM 的输出当作不可信输入，先过机器校验（schema、引用完整性、可达性等节点网规则），再由人审 diff。错误的提案最多是一张被拒绝的卡片，不会污染版本库。乐观锁保证 AI 永远是基于它读过的那个版本改的。
- **数据最少暴露**：助手按需读取（先目录后节点），KP 只看当前场景，玩家只看公开投影。这样既节省上下文，也让「KP 剧透」「KP 编造地点或线索」在结构上做不到，而不是靠提示词约束。
- **运行时与作品解耦**：快照是只读的编译产物。运行时不知道版本库的存在，编辑器的改动也影响不到进行中的试玩。
- **复用 quest-graph**：数据模型沿用 quest-graph IR（节点类型、start/finale/proactive 等标记、线索的指向/支持/否定、获取方式和显露分级）。`toIR(doc)` 把作品转回 IR，直接运行 qg 原本的 `runChecks`，并且有一项测试保证 lighthouse 往返后诊断与原生解析一致。

---

## 关键取舍

- **作品格式是 JSON doc，不是 Markdown 文件夹。** Markdown 仍然可以导入（种子就是这样导入的），但编辑和 ops 都作用在结构化 doc 上，因为 diff、校验、AI 提案都需要稳定的结构。目前没有做 Markdown 导出。
- **阻断规则是「error + 新增的不可达节点」**，R1–R3 等新增提醒只提示不阻断，这和 quest-graph「规则是提醒，不是错误」的立场一致。
- **mock 放在模型层，而不是 agent 层。** mock 助手和 mock KP 是脚本化的「模型」，它们的工具调用走与真实模型完全相同的分发、校验和运行时，所以 mock 演示验证的就是真实边界。mock 能力有限：助手只认识「贿赂看守」和「根据试玩记录」两类请求，KP 只做关键词匹配。
- **线索门槛**：获取方式全部是技能检定的线索，只能通过 `roll_check` 成功获得；只要有一种扮演方式（贿赂、交谈、搜身……），KP 就可以直接发放。检定按 CoC 7 版判定（普通/困难/极难、大成功/大失败）。不支持孤注一掷（pushed roll），所以失败后只能换方法。
- **助手对话跨轮只保留纯文本**，工具调用不进入下一轮的上下文。每轮都会重新读取目录，避免基于过期内容做判断。
- **前端用原生 CSS 和列表视图**，没有引入节点图库。

## 已知限制 / 未做

- **真实模型路径没有用真 key 跑过**：本机没有 `ANTHROPIC_API_KEY`。Anthropic 适配（`packages/agents/src/anthropic.ts`，Messages API + 手写工具循环 + 服务端 refusal fallback）通过了类型检查，工具的 JSON Schema 导出也有测试，但端到端只验证了 mock 模式。没有接 OpenAI。
- 世界层（地点、人物、物品）和时间线在 UI 里只读，只能通过 AI ops 修改；揭示也没有单独的编辑表单。
- 没有节点图可视化，没有 Markdown 导出，没有多人协作和登录。
- 没有登录和用户体系：边界是按接口和能力对象划分的，不是按用户。
- mock 助手的「贿赂看守」提案是为 lighthouse 种子写的固定 ops；在空白作品里它会说明这一点，不会提交。
- 运行时只建模了单个调查员的 HP、SAN 和技能，没有战斗、物品栏，也没有按时间推进的主动节点（触发条件由 KP 自行判断）。
- 提案过期后需要「让 AI 重提」，没有做自动 rebase。
