/**
 * agent-skill-router — installed-skill discovery & rule-file resolution.
 *
 * Zero dependencies. The point of scanning is portability: a rule table written
 * on one machine can be shared as-is, because `route` drops recommendations the
 * current machine doesn't have installed.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Directory that contains package.json / rules.json / bin/. */
export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)))

/** Env var: explicit path to a rules file (second priority after `--rules`). */
export const RULES_ENV = 'SKILL_ROUTER_RULES'
/** Env var: override the data dir (default `~/.skill-router`). */
export const HOME_ENV = 'SKILL_ROUTER_HOME'
/** Env var: extra skill roots, separated by the OS path delimiter. */
export const SKILLS_DIRS_ENV = 'SKILL_ROUTER_SKILLS_DIRS'

export function dataDir(env = process.env) {
  const custom = env[HOME_ENV]
  return custom && custom.trim() !== '' ? resolve(custom.trim()) : join(homedir(), '.skill-router')
}

export function userRulesFile(env = process.env) {
  return join(dataDir(env), 'rules.json')
}

export function projectRulesFile(cwd = process.cwd()) {
  return join(resolve(cwd), '.skill-router', 'rules.json')
}

export function bundledRulesFile() {
  return join(PACKAGE_ROOT, 'rules.json')
}

/** Rules file used by dsh-skill-router 0.1.x (kept so early DSH users keep working). */
export function legacyDshRulesFile(env = process.env) {
  const dshHome = env.DSH_HOME && env.DSH_HOME.trim() !== '' ? resolve(env.DSH_HOME.trim()) : join(homedir(), '.dsh')
  return join(dshHome, 'skill-router', 'rules.json')
}

/**
 * Rule file lookup order:
 *   --rules flag → $SKILL_ROUTER_RULES → <cwd>/.skill-router/rules.json
 *   → ~/.skill-router/rules.json → ~/.dsh/skill-router/rules.json (legacy) → bundled rules.json
 */
export function resolveRulesFile({ explicit, cwd = process.cwd(), env = process.env } = {}) {
  if (explicit) {
    const path = resolve(cwd, explicit)
    return { path, source: 'flag', exists: existsSync(path) }
  }
  const fromEnv = env[RULES_ENV]
  if (fromEnv && fromEnv.trim() !== '') {
    const path = resolve(cwd, fromEnv.trim())
    return { path, source: 'env', exists: existsSync(path) }
  }
  const project = projectRulesFile(cwd)
  if (existsSync(project)) return { path: project, source: 'project', exists: true }
  const user = userRulesFile(env)
  if (existsSync(user)) return { path: user, source: 'user', exists: true }
  const legacy = legacyDshRulesFile(env)
  if (existsSync(legacy)) return { path: legacy, source: 'legacy-dsh', exists: true }
  return { path: bundledRulesFile(), source: 'bundled', exists: existsSync(bundledRulesFile()) }
}

const PROJECT_SKILL_DIRS = [
  '.agents/skills',
  '.claude/skills',
  '.codex/skills',
  '.cursor/skills',
  '.dsh/skills',
  '.workbuddy/skills',
  '.skill-router/skills',
]

const HOME_SKILL_DIRS = [
  '.agents/skills',
  '.dsh/skills',
  '.claude/skills',
  '.codex/skills',
  '.cursor/skills',
  '.workbuddy/skills',
  '.config/opencode/skills',
]

/** Places where agents keep their skills, project-level first. Missing dirs are skipped by the scanner. */
export function defaultSkillDirs({ cwd = process.cwd(), env = process.env, home = homedir() } = {}) {
  const dirs = []
  const extra = env[SKILLS_DIRS_ENV]
  if (extra && extra.trim() !== '') {
    for (const part of extra.split(delimiter)) {
      if (part.trim() !== '') dirs.push(resolve(cwd, part.trim()))
    }
  }
  for (const rel of PROJECT_SKILL_DIRS) dirs.push(join(resolve(cwd), rel))
  for (const rel of HOME_SKILL_DIRS) dirs.push(join(home, rel))
  const seen = new Set()
  return dirs.filter((d) => {
    const key = d.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Minimal YAML frontmatter reader: flat `key: value` lines only (enough for name/description). */
function readFrontmatter(file) {
  const meta = {}
  try {
    const head = readFileSync(file, 'utf8').slice(0, 8192)
    const m = head.match(/^---\r?\n([\s\S]*?)\r?\n---/)
    if (!m) return meta
    for (const line of m[1].split(/\r?\n/)) {
      const mm = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/)
      if (!mm) continue
      let value = mm[2].trim()
      if (/^["'].*["']$/.test(value)) value = value.slice(1, -1)
      meta[mm[1]] = value
    }
  } catch {
    /* unreadable skill file → still counts as a directory skill */
  }
  return meta
}

function isDirectoryEntry(root, entry) {
  if (entry.isDirectory()) return true
  if (!entry.isSymbolicLink()) return false
  try {
    return statSync(join(root, entry.name)).isDirectory()
  } catch {
    return false
  }
}

/**
 * Scan skill roots. A skill = a sub-directory containing `SKILL.md` (any case).
 * @returns {{ roots: {dir: string, count: number}[], skills: {name: string, dir: string, root: string, description: string}[] }}
 */
export function scanInstalledSkills({ dirs = defaultSkillDirs() } = {}) {
  const roots = []
  const skills = []
  const seen = new Set()
  for (const root of dirs) {
    let entries
    try {
      if (!statSync(root).isDirectory()) continue
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    let count = 0
    for (const entry of entries) {
      if (entry.name.startsWith('.') || !isDirectoryEntry(root, entry)) continue
      const dir = join(root, entry.name)
      let files
      try {
        files = readdirSync(dir)
      } catch {
        continue
      }
      const skillFile = files.find((f) => f.toLowerCase() === 'skill.md')
      if (!skillFile) continue
      const meta = readFrontmatter(join(dir, skillFile))
      const name = typeof meta.name === 'string' && meta.name.trim() !== '' ? meta.name.trim() : entry.name
      const key = name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const description = typeof meta.description === 'string' ? meta.description.slice(0, 200) : ''
      skills.push({ name, dir, root, description })
      count += 1
    }
    roots.push({ dir: root, count })
  }
  return { roots, skills }
}

/** Lower-cased set of installed skill names, ready for `filterDecision`. */
export function skillNameSet(scan) {
  return new Set((scan?.skills ?? []).map((s) => String(s.name).toLowerCase()))
}
