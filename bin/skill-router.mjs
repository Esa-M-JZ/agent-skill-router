#!/usr/bin/env node
/**
 * agent-skill-router — zero-dependency CLI.
 *
 *   skill-router route "<task text>" [--json] [--all] [--rules <file>] [--skills-dir <dir>]...
 *   skill-router list   [--json] [--rules <file>]
 *   skill-router scan   [--json] [--skills-dir <dir>]...
 *   skill-router init   [--force] [--local] [--out <file>]
 *
 * Text mode contract: `route` prints ONE line when a rule hits (and the skills
 * it recommends are installed), and prints nothing otherwise. Use `--json` for
 * diagnostics (ruleId / missing / reason ...).
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileRules, decide, filterDecision, hintText, shouldSkip } from '../router.js'
import {
  bundledRulesFile,
  defaultSkillDirs,
  projectRulesFile,
  resolveRulesFile,
  scanInstalledSkills,
  skillNameSet,
  userRulesFile,
} from '../installed.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8'))

const VALUE_FLAGS = new Set(['--rules', '--out', '--skills-dir', '--home'])
const BOOL_FLAGS = new Set(['--json', '--all', '--force', '--local', '--help', '-h', '--version', '-v'])

function fail(message) {
  process.stderr.write(`agent-skill-router: ${message}\n`)
  process.exit(1)
}

function parseArgv(argv) {
  const flags = { skillsDir: [] }
  const rest = []
  const assign = (key, value) => {
    if (key === '--skills-dir') flags.skillsDir.push(value)
    else if (key === '--rules') flags.rules = value
    else if (key === '--out') flags.out = value
    else if (key === '--home') flags.home = value
    else flags[key.replace(/^--?/, '')] = true
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--') {
      rest.push(...argv.slice(i + 1))
      break
    }
    if (a.startsWith('--') && a.includes('=')) {
      const key = a.slice(0, a.indexOf('='))
      if (VALUE_FLAGS.has(key)) {
        assign(key, a.slice(a.indexOf('=') + 1))
        continue
      }
    }
    if (VALUE_FLAGS.has(a)) {
      const value = argv[i + 1]
      if (value === undefined) fail(`缺少参数值：${a}`)
      assign(a, value)
      i += 1
      continue
    }
    if (BOOL_FLAGS.has(a)) {
      assign(a, true)
      continue
    }
    rest.push(a)
  }
  return { flags, rest }
}

function envWith(flags) {
  return flags.home ? { ...process.env, SKILL_ROUTER_HOME: flags.home } : process.env
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8').trim()
}

function loadRulePack(rulesPath) {
  let raw
  try {
    raw = JSON.parse(readFileSync(rulesPath, 'utf8'))
  } catch (error) {
    fail(`规则文件读取失败：${rulesPath}\n${error instanceof Error ? error.message : String(error)}`)
  }
  return {
    enabled: raw.enabled !== false,
    rules: compileRules(raw.rules),
    rawCount: Array.isArray(raw.rules) ? raw.rules.length : 0,
  }
}

function resolveSkillsDirs(flags, env) {
  if (flags.skillsDir.length > 0) return flags.skillsDir.map((d) => resolve(d))
  return defaultSkillDirs({ env })
}

/** `--json` → pretty JSON on stdout; otherwise call `human()` which returns a string or null (null = print nothing). */
function emit(flags, payload, human) {
  if (flags.json) {
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n')
    return
  }
  const line = typeof human === 'function' ? human() : human
  if (typeof line === 'string' && line !== '') process.stdout.write(line + '\n')
}

async function cmdRoute(rest, flags) {
  const env = envWith(flags)
  let text = rest.join(' ').trim()
  if (text === '' || text === '-') text = await readStdin()
  if (text === '') fail('缺少任务文本：skill-router route "帮我做一个落地页"（或用 - 从 stdin 读取）')

  const rf = resolveRulesFile({ explicit: flags.rules, env })
  if (!rf.exists) fail(`找不到规则文件：${rf.path}`)
  const pack = loadRulePack(rf.path)

  const base = {
    text: text.replace(/\s+/g, ' ').slice(0, 120),
    rulesFile: rf.path,
    rulesSource: rf.source,
  }
  const noHit = (reason, extra = {}) =>
    emit(flags, { ...base, matched: false, reason, ruleId: null, skills: [], missing: [], installedChecked: false, hint: null, ...extra }, null)

  if (!pack.enabled) return noHit('disabled')
  if (shouldSkip(text)) return noHit('skipped')
  const decision = decide(text, pack.rules)
  if (!decision) return noHit('no-rule')

  let skills = decision.skills
  let missing = []
  let installedChecked = false
  if (!flags.all) {
    const scan = scanInstalledSkills({ dirs: resolveSkillsDirs(flags, env) })
    if (scan.skills.length > 0) {
      installedChecked = true
      const filtered = filterDecision(decision, skillNameSet(scan))
      skills = filtered.skills
      missing = filtered.missing
    }
  }
  if (skills.length === 0) {
    return emit(
      flags,
      { ...base, matched: false, reason: 'none-installed', ruleId: decision.ruleId, skills: [], missing, installedChecked, hint: null },
      null,
    )
  }
  const hint = hintText(decision, skills)
  return emit(
    flags,
    { ...base, matched: true, reason: 'hit', ruleId: decision.ruleId, skills, missing, installedChecked, hint },
    hint,
  )
}

async function cmdList(_rest, flags) {
  const env = envWith(flags)
  const rf = resolveRulesFile({ explicit: flags.rules, env })
  if (!rf.exists) fail(`找不到规则文件：${rf.path}`)
  const raw = (() => {
    try {
      return JSON.parse(readFileSync(rf.path, 'utf8'))
    } catch (error) {
      fail(`规则文件读取失败：${rf.path}\n${error instanceof Error ? error.message : String(error)}`)
    }
  })()
  const rules = (Array.isArray(raw.rules) ? raw.rules : []).map((r) => ({
    id: r?.id ?? '',
    skills: Array.isArray(r?.skills) ? r.skills : [],
    hint: typeof r?.hint === 'string' ? r.hint : '',
    patterns: Array.isArray(r?.match) ? r.match.length : 0,
  }))
  emit(flags, { rulesFile: rf.path, rulesSource: rf.source, count: rules.length, rules }, () => {
    if (rules.length === 0) return `（没有规则）${rf.path}`
    const width = Math.min(20, Math.max(...rules.map((r) => r.id.length)))
    const lines = rules.map((r) => `${r.id.padEnd(width)}  ${r.skills.join(' → ')}${r.hint ? `   // ${r.hint}` : ''}`)
    lines.push('', `${rules.length} 条规则 · ${rf.path}（${rf.source}）`)
    return lines.join('\n')
  })
}

async function cmdScan(_rest, flags) {
  const env = envWith(flags)
  const dirs = resolveSkillsDirs(flags, env)
  const scan = scanInstalledSkills({ dirs })
  const checked = scan.roots.filter((r) => r.count > 0)
  emit(
    flags,
    { dirs: scan.roots, count: scan.skills.length, skills: scan.skills },
    () => {
      if (scan.skills.length === 0) {
        return `没扫到已安装的 skill（扫了 ${scan.roots.length} 个候选目录）。\n用 --skills-dir <目录> 指定，或设环境变量 SKILL_ROUTER_SKILLS_DIRS（多个用系统路径分隔符隔开）。`
      }
      const lines = []
      for (const root of checked) {
        lines.push(`${root.dir}  (${root.count})`)
        for (const s of scan.skills.filter((x) => x.root === root.dir)) {
          const desc = s.description ? `  ${s.description.replace(/\s+/g, ' ').slice(0, 60)}` : ''
          lines.push(`  - ${s.name}${desc}`)
        }
      }
      lines.push('', `共 ${scan.skills.length} 个 skill，来自 ${checked.length} 个目录`)
      return lines.join('\n')
    },
  )
}

async function cmdInit(_rest, flags) {
  const env = envWith(flags)
  const target = flags.out ? resolve(flags.out) : flags.local ? projectRulesFile(process.cwd()) : userRulesFile(env)
  if (existsSync(target) && !flags.force) {
    process.stdout.write(`规则文件已存在，未覆盖：${target}\n如需重置为示例规则，加 --force（会覆盖原文件）。\n`)
    return
  }
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(bundledRulesFile(), target)
  const shown = target.replace(/\\/g, '/')
  process.stdout.write(
    [
      `已写入示例规则：${shown}`,
      '',
      '下一步：',
      '  1. 看看本机装了哪些 skill：  skill-router scan',
      '  2. 打开上面的 rules.json，把 skills 改成你装的那些名字（match 是正则，hint 是一句话提示）',
      '     ——也可以把 scan 的输出丢给你的 Agent，让它帮你写规则。',
      '  3. 试一条：                  skill-router route "帮我做一个落地页，要高级一点"',
      '',
      '提示：route 会自动过滤掉本机没装的 skill；规则表可以直接抄别人的。',
    ].join('\n') + '\n',
  )
}

function helpText() {
  return `agent-skill-router v${PKG.version} — 任务 → Skill 路由器（零模型调用，零依赖）

用法：
  agent-skill-router route "<任务文本>" [选项]      判断这轮该先加载哪些 skill
  agent-skill-router list   [选项]                  列出当前规则表
  agent-skill-router scan   [选项]                  扫描本机已安装的 skill
  agent-skill-router init   [选项]                  生成一份可编辑的 ~/.skill-router/rules.json
  agent-skill-router --version | --help

route 选项：
  --json              输出结构化结果（matched / ruleId / skills / missing / hint / reason ...）
  --all               不按“已安装”过滤（默认：扫到已安装 skill 时自动过滤掉没装的）
  --rules <文件>      指定规则文件（默认顺序：$SKILL_ROUTER_RULES → ./.skill-router/rules.json
                      → ~/.skill-router/rules.json → ~/.dsh/skill-router/rules.json → 包内 rules.json）
  --skills-dir <目录> 指定 skill 根目录（可重复；默认扫常见 Agent 的 skills 目录）
  --home <目录>       覆盖数据目录（默认 ~/.skill-router）

文本模式下 route 只在命中时输出一行提示，未命中静默；需要判断原因请加 --json。
任务文本省略或写 - 时从 stdin 读取。

例子：
  agent-skill-router route "帮我做一个个人作品集网站，要高级一点"
  agent-skill-router route "帮我把这篇文案变成口播视频" --json
  agent-skill-router scan
  agent-skill-router init --force`
}

async function main() {
  const argv = process.argv.slice(2)
  const { flags, rest } = parseArgv(argv)
  const cmd = rest[0]
  const args = rest.slice(1)
  if (flags.version || flags.v || cmd === 'version') {
    process.stdout.write(PKG.version + '\n')
    return
  }
  if (flags.help || flags.h || !cmd || cmd === 'help') {
    process.stdout.write(helpText() + '\n')
    return
  }
  if (cmd === 'route') return cmdRoute(args, flags)
  if (cmd === 'list') return cmdList(args, flags)
  if (cmd === 'scan') return cmdScan(args, flags)
  if (cmd === 'init') return cmdInit(args, flags)
  fail(`未知命令：${cmd}\n运行 agent-skill-router --help 查看用法`)
}

main().catch((error) => fail(error instanceof Error ? error.stack || error.message : String(error)))
