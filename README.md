# agent-skill-router

[![npm version](https://img.shields.io/npm/v/agent-skill-router.svg)](https://www.npmjs.com/package/agent-skill-router) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) [![node](https://img.shields.io/badge/node-%3E%3D18-339933.svg)](package.json) [![skills](https://img.shields.io/badge/agent--skills-standard-6f42c1.svg)](SKILL.md)

> **让 Agent 自己知道，这轮任务该先用哪个 Skill。**
> 零模型调用、确定性触发的「任务 → Skill 路由器」：一条不到 50 字的提示，把应用市场里装好的 skill 真正用起来。
>
> 作者：[Esa-M-JZ](https://github.com/Esa-M-JZ) · npm：[agent-skill-router](https://www.npmjs.com/package/agent-skill-router)
>
> 本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

你在 DSH Market、skills.sh 或 `npx skills add` 里装了一堆 skill，可 Agent 干活时还是经常**直接凭模型本事硬做**——不是 skill 不行，是每轮上下文里每个 skill 只占一行 description，几十个挤在一起，模型想不起来该用哪个。

这个仓库解决的就是「**装好了，但不会用**」这一步：**在用户发出任务之后、Agent 动手之前**，按一张可编辑的正则规则表判断这轮该加载哪些 skill，命中就往会话里塞一行提示：

```
【技能路由】这轮任务建议先加载 skill：hallmark → taste-skill。动手前先用你的 skill 加载工具加载 hallmark，其余按需加载（先 hallmark 定方向，再 taste-skill 拉审美）。
```

- **零模型调用**：规则表是本地正则，命中才输出（约 40 token），不命中零成本。
- **零依赖**：纯 Node.js（≥18）标准库，没有第三方包。
- **规则可改**：`~/.skill-router/rules.json`，保存后下一次立即生效，**不用重启任何东西**。
- **自动只推荐你装了的**：CLI 会扫描本机各 Agent 的 skills 目录，规则里指向不存在的 skill 会被自动过滤——别人的规则表可以直接抄。
- **一份规则，三种用法**：通用 `SKILL.md`（任何支持 Agent Skills 的 Agent）、CLI / 库、DSH 原生插件。

## English quick start

**Agent Skill Router** is an MIT-licensed, deterministic task-to-skill recommender. It matches a message against editable local rules and suggests the relevant installed skills. The routing step itself makes no model calls; it does not guarantee that an agent will follow the recommendation, or remove the cost of the agent's own model requests.

- Source and versioned assets: [v0.2.1 release](https://github.com/Esa-M-JZ/agent-skill-router/releases/tag/v0.2.1).
- Official npm package: [agent-skill-router](https://www.npmjs.com/package/agent-skill-router) (Node.js 18+).
- DSH community listing: [Open Plugin Market](https://dshopen.org/plugins/agent-skill-router/).

### See a real rule match

From a checkout of this repository, run these commands without installing dependencies or modifying your rules:

```sh
node bin/skill-router.mjs route "Build a landing page" --rules rules.json --all --json
node bin/skill-router.mjs route "What is 17 + 25?" --rules rules.json --all --json
```

Verified with the v0.2.1 bundled rules on 2026-12-31. Selected fields from the first actual result:

```json
{"matched": true, "reason": "hit", "ruleId": "web-new", "skills": ["hallmark", "taste-skill"], "missing": [], "installedChecked": false}
```

The second command returned `matched: false`, `reason: "no-rule"`, and an empty `skills` array. This is expected: the router is silent on unmatched tasks in text mode. These two tests use `--all` to illustrate **rule matching**, not to assert that the suggested skills are installed.

For normal use, omit `--all` to enable the installed-skill filter. Check `missing` and `reason: "none-installed"` if the desired skills are absent. A rule match is a recommendation, not a skill installation or permission to run arbitrary software. Rules are evaluated in order; they can miss a task or match a task too broadly, so inspect the JSON result and adjust the rules before relying on them.

### Choose the integration that fits your client

- **Portable Skill:** use the repository's `SKILL.md` and local Node.js CLI. In a client that supports Agent Skills, install it in that client's skill directory, then instruct the agent to run routing before new tasks. The client must actually load the skill.
- **CLI:** `npx agent-skill-router@0.2.1 route "Build a landing page" --json`. A package download may be needed when it is not already available. For the local/offline example above, use the checkout instead.
- **DSH plugin:** use the DSH Desktop bundled CLI and enable the bundle as documented below. This is the native automatic-injection integration; DSH 0.4.0-rc.1 was verified by the maintainer. Scan support for other client directories is not a guarantee that every client automatically invokes the router.

Use the `--rules` flag or `rulesSource` in JSON to confirm which rule file was used. No match, a missing skill, and a client integration problem are different issues; the diagnostic fields help tell them apart.

## 它解决什么问题（实测）

2026-12 在作者本机 DeepSeek Harness 上做的统计：**55 个 skill、25 个会话、跨 2 个月**——

| 指标 | 数值 |
| --- | --- |
| skill 实际被调用次数 | **24 次**（涉及 10 个 skill） |
| 一次都没被用过的 skill | **45 个（82%）** |
| 同期其他工具调用 | 7000+ 次 |

模型不是不会用，是**想不起来**。而 skill 的价值恰恰是省 token：加载一份写好的流程，比让模型临场重新摸索便宜得多。

装上路由后，同一台机器实测：新会话发「帮我做一个个人作品集网站，要高级一点」→ 会话日志里**提示排在用户消息之前** → 模型第一句「我先加载这次的设计方向技能」→ 依次加载 `hallmark`、`taste-skill`（见下方截图与「实测验证」）。

![在 DSH 中的实际效果：提示自动注入后，模型主动加载了对应 skill](docs/dsh-in-action.png)

## 工作原理

```
用户消息
   │
   ▼
route(text)  ── 短确认 / 命令 / 已加载过的 skill 跳过 ──▶ 不打扰
   │ 命中规则表（按顺序，先命中先用）
   ▼
过滤为本机已安装的 skill（CLI）──▶ 一行「【技能路由】…」提示（~40 token）
   │
   ▼
Agent 先加载 skills[0]，其余按需 ──▶ 再开始干活
```

## 三种用法

| 方式 | 适合谁 | 怎么触发 | 要不要改配置 |
| --- | --- | --- | --- |
| **① 通用 Skill**（根目录 `SKILL.md`） | Claude Code、Codex、Cursor、WorkBuddy、OpenClaw、DSH 等任何支持 [Agent Skills](https://agentskills.io) 的 Agent | Agent 看到本 skill 的 description → 加载 → 自己跑 CLI → 加载推荐 skill | 装好 + `init` 一次 |
| **② CLI / 库** | 任何能跑 Node 的 Agent、脚本、CI | 直接 `agent-skill-router route "<任务>"` | 不需要 |
| **③ DSH 原生插件**（`index.js`） | DeepSeek Harness | 插件监听会话事件，**自动注入**，模型不用先想起路由 | `bundles` 加一行 + 重启 |

三种方式共用同一套核心（`router.js` + `rules.json` 格式），规则表只写一份。

---

### 方式一：作为通用 Skill 安装（任何 Agent）

```bash
# 1. 装进你的 Agent（skills CLI，装到该 Agent 的 skills 目录）
npx skills add Esa-M-JZ/agent-skill-router

# 或手动：把仓库克隆到任意一个 skills 目录，例如
#   ~/.agents/skills/agent-skill-router   （很多 Agent 共用）
#   ~/.claude/skills/   ~/.workbuddy/skills/   ~/.dsh/skills/   ~/.codex/skills/
git clone https://github.com/Esa-M-JZ/agent-skill-router.git ~/.agents/skills/agent-skill-router

# 2. 生成一份自己的规则表（复制示例 → ~/.skill-router/rules.json）
node ~/.agents/skills/agent-skill-router/bin/skill-router.mjs init

# 3. 看看本机装了哪些 skill，按需改 rules.json 里的 skills 名字
node ~/.agents/skills/agent-skill-router/bin/skill-router.mjs scan
```

之后就是自动的：Agent 接到任务 → 按 `SKILL.md` 的说明先跑 `route` → `matched: true` 就先用 skill 加载工具加载 `skills[0]` 再动手；`matched: false` 就照常做，不硬找。用过的 skill 在回复末尾写一行 `已加载 skill：xxx`（可选，方便你核对）。

> **想更稳一点？** 在项目的 `AGENTS.md` / `CLAUDE.md` 里加一行：
> `每次接到新任务，先运行 agent-skill-router 的 route 命令，命中就按提示先加载对应 skill。`

**规则表不想自己写？** 把 `skill-router scan` 的输出丢给你的 Agent，说「照这些 skill 帮我写一份 `~/.skill-router/rules.json`」，它知道格式就能写。

### 方式二：CLI / 库（不装 skill 也能用）

已发布到 npm：[agent-skill-router](https://www.npmjs.com/package/agent-skill-router)，可以免克隆直接用 `npx`：

```bash
# 文本模式：命中输出一行提示，未命中静默
npx agent-skill-router route "帮我把这篇文案变成口播视频"

# JSON 模式：便于 Agent / 脚本解析
npx agent-skill-router route "帮我做一个落地页，要高级一点" --json
```

或者克隆后跑 `node bin/skill-router.mjs route "..."`（等价）：

```json
{
  "text": "帮我做一个落地页，要高级一点",
  "rulesFile": "C:\\Users\\you\\.skill-router\\rules.json",
  "rulesSource": "user",
  "matched": true,
  "reason": "hit",
  "ruleId": "web-new",
  "skills": ["hallmark", "taste-skill"],
  "missing": [],
  "installedChecked": true,
  "hint": "【技能路由】这轮任务建议先加载 skill：hallmark → taste-skill。……"
}
```

| 命令 | 作用 |
| --- | --- |
| `route "<任务文本>"` | 判断这轮该加载哪些 skill。文本省略或写 `-` 时从 stdin 读 |
| `list` | 列出当前规则表（id / skills / hint） |
| `scan` | 扫描本机已安装的 skill（名字、说明、所在目录） |
| `init` | 生成 `~/.skill-router/rules.json`（`--local` 放项目、`--out <文件>` 指定位置、`--force` 覆盖） |

常用选项：`--json`、`--all`（不按已安装过滤）、`--rules <文件>`、`--skills-dir <目录>`（可重复）、`--home <目录>`。

**`reason` 字段**告诉你为什么没命中：`no-rule`（没规则匹配）、`skipped`（短确认 / 命令 / 跳过）、`none-installed`（命中了但推荐的都是你没装的，`missing` 里有名字）、`disabled`（规则表关了）。

**规则文件查找顺序**：`--rules` → `$SKILL_ROUTER_RULES` → 项目 `./.skill-router/rules.json` → `~/.skill-router/rules.json` → `~/.dsh/skill-router/rules.json`（旧版 DSH 插件位置，兼容用）→ 包内 `rules.json`。

**已安装 skill 扫描目录**（`scan` 和 `route` 的过滤都用它）：项目级 `./.agents/skills`、`./.claude/skills`、`./.codex/skills`、`./.cursor/skills`、`./.dsh/skills`、`./.workbuddy/skills`，以及用户级同名目录和 `~/.config/opencode/skills`；还可用 `SKILL_ROUTER_SKILLS_DIRS` 或 `--skills-dir` 追加。一个目录里有 `SKILL.md` 才算 skill。

也可以当库用（ESM，无依赖）：

```js
import { compileRules, decide, filterDecision, hintText } from 'agent-skill-router/router'
```

### 方式三：DSH 原生插件（零配置，自动注入）

这是「模型不用自己想起路由」的完全体：插件在每条人类消息入库后做判断，并在模型第一轮请求之前把提示注入会话（显示为一条可折叠的「已注入上下文」提示行，不会冒充你说的话）。

```bash
# 1. 装插件（已发布到 npm）
dsh plugin --profile desktop add agent-skill-router
```

备用：用 GitHub Release 的 tgz 安装：

```bash
dsh plugin --profile desktop add https://github.com/Esa-M-JZ/agent-skill-router/releases/download/v0.2.1/agent-skill-router-0.2.1.tgz
```

2. 编辑 `~/.dsh/profiles/desktop/package.json`，在 `dsh.profile.bundles` 里加上 `"agent-skill-router"`：

   ```json
   "bundles": [..., "agent-skill-router"]
   ```

3. 完全退出并重启 DeepSeek Harness。

> - 0.1.x 时代它叫 `dsh-skill-router`。如装过旧版，先把 profile 的 `dependencies` 与 `dsh.profile.bundles` 里的 `dsh-skill-router` 移除，再装本包，避免两个插件同时注入；旧规则文件 `~/.dsh/skill-router/rules.json` 会被自动识别，无需搬移。
> - 数据目录：规则 `~/.skill-router/rules.json`（或旧路径），决策日志 `decisions.jsonl`（记录 `queued → inject → used`，每条 `used` 带 `afterHint` 用来核对「提示了有没有真的加载」）。
> - 已加载过的 skill 本轮不再提示；同一个 skill 5 分钟内不重复提示（`rehintMs` 可调）；`/` 开头的命令与「好」「继续」这类短确认直接跳过。
> - 本地 HTTP 接口（需 DSH 登录态）：`POST /api/dsh-skill-router/route`（dry-run）、`GET /api/dsh-skill-router/stats`。

## 规则表格式（`~/.skill-router/rules.json`）

```jsonc
{
  "enabled": true,
  "rehintMs": 300000,            // 仅 DSH 插件用：同一 skill 未加载时，多久后才允许再次提示
  "rules": [                      // 按顺序匹配，先命中先用
    {
      "id": "web-new",
      "match": ["(做|建|设计).{0,12}(网页|落地页|官网)"],  // 正则数组（不区分大小写），任一命中
      "skipIf": ["简历|邮件"],                             // 可选：命中这些则不使用本条
      "skills": ["hallmark", "taste-skill"],              // 按顺序推荐，第一个是「先加载」
      "hint": "先 hallmark 定方向，再 taste-skill 拉审美",  // 可选：会带进提示文本
      "also": [                                           // 可选：命中后按条件追加
        { "match": ["动效|动画"], "skills": ["gsap-animation"] }
      ]
    }
  ]
}
```

仓库里的 `rules.json` 是**作者本机的实战规则表（28 条）**，覆盖网页/前端动效、视频制作、自媒体、简历求职、技术方案、代码、写作去 AI 味、办公文档等场景，可以直接当模板改。

**写规则的几个建议：**

- 规则按「越具体越靠前」排；先写窄场景，再写兜底（如 `resume-diagnose` 在 `resume-general` 前面）。
- `match` 用任务里**真正会出现的中文说法**，别写太宽（比如「帮我做」会误伤一切）；拿不准就 `route` 试两句。
- 描述 skill 时用**动作 + 对象**（「做网页」「改简历」「口播视频」），不要用「高级」「帮忙」这种泛词。
- 改了没生效？`route --json` 看 `reason` 和 `rulesSource`，确认读的是哪个文件、有没有被 `skipIf` 或已安装过滤挡掉。

## 实测验证（2026-12-27，DSH 0.3.0-rc.5）

- **端到端**：新会话发「帮我做一个个人作品集网站，要高级一点」→ 会话日志顺序为「用户消息入库 → 提示入库（next-step）→ step/start → 提示消息（seq 10）排在用户消息（seq 11）之前」→ 模型第一句「我先加载这次的设计方向技能」→ 依次 `skill(hallmark)`、`skill(taste-skill)`，`decisions.jsonl` 里记录 `afterHint: true`。
- **测试**：`npm test`，39 个用例全过（路由命中与假阳性、`skipIf`、`also`、已安装过滤、规则文件优先级、CLI 各命令、扫描容错）。
- **踩坑记录**：不要在会话 append 的回调里同步调 `agent.inject()`——DSH 会报 `session append cannot reenter while another append is being published`。插件协议是：消息入库时只暂存（`queued`），等 `agent/status` 翻成 `running`（setPhase 之后、driver 领取消息之前）再注入；若 agent 本来就在 running，则 `setImmediate` 注入；没被消费的提示在回到 idle 时从 inbox 移除。

### DSH 0.4.0-rc.1 复验（2026-12-28）

- DSH 0.4 启动时会按 `engines.dsh` 检查插件，不满足的 bundle 会被**静默跳过**；本包一直声明的是开放下限 `>=0.2.1-rc.2`（不设上限），所以升级后无需改代码即可加载。
- 实跑证据：升级后的会话里 `~/.dsh/skill-router/decisions.jsonl` 照常记录 `queued → inject (via: status) → used (afterHint: true)`，提示注入与 skill 加载链路正常。
- 0.2.1 起在 README/CHANGELOG 中记录该复验结果；无代码改动。

## 目录结构

```
agent-skill-router/
├── SKILL.md              # 通用 Skill 入口（Agent Skills 标准）
├── bin/skill-router.mjs  # 零依赖 CLI：route / list / scan / init
├── router.js             # 纯函数核心：compileRules / decide / shouldSkip / filterDecision / hintText
├── installed.js          # 已安装 skill 扫描、规则文件定位
├── rules.json            # 示例规则表（作者实战 28 条）
├── index.js              # 可选：DSH 原生插件（宿主半部）
├── cordis.patch.yml      # DSH bundle 注入声明
├── docs/                 # 截图
└── test/                 # 39 个用例（node --test）
```

## 开发

```bash
git clone https://github.com/Esa-M-JZ/agent-skill-router.git
cd agent-skill-router
npm test          # node --test，39 个用例
npm pack          # 生成 agent-skill-router-0.2.1.tgz
```

## 限制

- 规则是**关键词 / 正则**，不是语义模型：说法太绕会漏判（`--json` 看 `reason: no-rule`，补一条 `match` 即可）；也可能误命中（用 `skipIf` 或把规则写窄）。这是故意的：确定性、零成本、可预测。
- 它只负责「让模型想起来用 skill」，最终加载与否仍由模型决定；DSH 插件可用 `decisions.jsonl` 里的 `used` / `afterHint` 核对遵守率。
- 通用 Skill 方式依赖 Agent 愿意按描述加载本 skill；如果你的 Agent 对 skill 触发很保守，用 DSH 原生插件或加一行 AGENTS.md 提示最稳。
- npm 包 `agent-skill-router` 只包含路由核心、CLI 与 DSH 插件；`test/` 与截图不在包内（GitHub 仓库里有）。

## 作者的其他作品

- [dsh-task-eta](https://github.com/Esa-M-JZ/dsh-task-eta) — DeepSeek Harness 插件：开始即显示预计用时、进度条、定时回看提醒与完成响铃。

## License

MIT © 2026 Esa-M-JZ
