---
name: agent-skill-router
description: "任务→Skill 路由器：开始任何任务前，先跑一次本地规则匹配，判断这轮该加载哪些已安装的 skill（做网页→hallmark+taste-skill、做视频→video-shotcraft、简历→resume-*、文档→office 等）。当用户发来新的任务请求，或你不确定该用哪个 skill 时使用：先加载本技能，运行 route 命令，命中就先加载推荐 skill 再动手。零模型调用、约 40 token。"
license: MIT
---

# agent-skill-router（任务 → Skill 路由器）

你（Agent）装了很多 skill，但每轮能看到的只是每个 skill 的一行 description——几十个挤在一起，经常想不起来用，最后还是靠模型本身硬做。本技能用一个**本地正则规则表**补上这一步：

**接到任务 → 跑 `route` → 命中就先把对应 skill 加载进来 → 再动手。**

规则表是一份 JSON（`~/.skill-router/rules.json`），不调用任何模型：命中才输出一行提示（约 40 token），不命中零成本。规则里推荐的是别人机器上的 skill 也没关系——`route` 会自动过滤，只返回你本机确实装了的。

## 什么时候用

- 用户发来一个**新任务**（不是「好」「继续」这类短确认）→ 在动手之前先跑一次。
- 你已经知道该用哪个 skill，并且已经加载了它 → 不用跑。
- 用户只是闲聊、追问上一轮细节 → 不用跑。

## 怎么用

在本 SKILL.md 所在目录执行（`<skill-dir>` 指本文件所在的文件夹）：

```bash
node "<skill-dir>/bin/skill-router.mjs" route "<用户这条消息的原文>" --json
```

看返回的 JSON：

- `matched: true` → `skills` 是**已过滤为本机已安装**的推荐 skill（按建议顺序），`hint` 是一句话提示。
  - **先加载 `skills[0]` 再动手**；`skills` 里其余的按需加载（一般这轮任务都要用）。
  - `missing` 里是规则推荐了但本机没装的，忽略即可（可以顺口提醒用户去装）。
- `matched: false` → 这轮没有更合适的 skill，按你本来方式做。**不要硬找**，也不要为了用 skill 而用 skill。

用了路由的话，在回复最后加一行：`已加载 skill：xxx, yyy`，方便用户核对。

## 规则表

- 第一次使用先生成一份自己的规则：
  `node "<skill-dir>/bin/skill-router.mjs" init`
  会复制示例到 `~/.skill-router/rules.json`（项目级也可以放 `./.skill-router/rules.json`，优先级更高）。
- 看本机装了哪些 skill：`node "<skill-dir>/bin/skill-router.mjs" scan`
- 改规则：编辑 `~/.skill-router/rules.json`，保存即生效（每次 `route` 重新读取）。
  每条规则：`match`（正则数组，任一命中）、`skills`（按顺序）、`hint`（一句话）、可选的 `skipIf` / `also`。完整字段见仓库 README。
- 示例规则表引用的是作者本机的 skill 名字，**按你的 `scan` 结果改 `skills` 即可**；也可以让用户直接把 `scan` 的输出交给你，你帮他把 `rules.json` 写好。

## 不要做的事

- 不要因为路由命中就跳过对任务本身的判断：路由结果和任务明显不符时，以任务为准。
- 不要修改本技能目录里的文件；自定义规则只写在 `~/.skill-router/rules.json`。
- 不要在没有命中时反复调用 `route` 换说法重试，一次就够。
