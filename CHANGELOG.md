# Changelog

## 0.2.1 — 2026-12-28

**记录 DSH 0.4 兼容性复验（无代码改动）**

- 在 DSH 0.4.0-rc.1 上复验通过：`engines.dsh` 为开放下限 `>=0.2.1-rc.2`，不会被 DSH 0.4 的启动兼容性检查跳过；`decisions.jsonl` 实测 `queued → inject → used (afterHint: true)` 正常。
- README 增加「DSH 0.4.0-rc.1 复验」小节，更新 0.2.1 安装链接；新增本 CHANGELOG。
- 通用 `SKILL.md` / CLI / 路由核心与 0.2.0 完全一致。

## 0.2.0 — 2026-12-27

- 由 `dsh-skill-router` 通用化改名为 `agent-skill-router`：通用 `SKILL.md`（Agent Skills 标准）+ 零依赖 CLI + 可选 DSH 原生插件（自动注入路由提示）。
- 支持 Claude Code、Codex、Cursor、WorkBuddy、DSH 等 Agent；新增已安装 skill 扫描、规则文件多级查找、`decisions.jsonl` 决策日志（`queued → inject → used`）。
