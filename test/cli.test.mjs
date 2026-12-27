import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const BIN = join(HERE, '..', 'bin', 'skill-router.mjs')
const PKG = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8'))

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skill-router-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function run(args, { cwd, env = {} } = {}) {
  const clean = { ...process.env }
  for (const k of ['SKILL_ROUTER_RULES', 'SKILL_ROUTER_HOME', 'SKILL_ROUTER_SKILLS_DIRS']) delete clean[k]
  const res = spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    cwd,
    env: { ...clean, ...env },
  })
  return { code: res.status, stdout: res.stdout, stderr: res.stderr }
}

function makeSkill(root, name) {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: test skill ${name}\n---\n`, 'utf8')
}

function setup(t) {
  const base = tempDir(t)
  const skills = join(base, 'skills')
  makeSkill(skills, 'skill-x')
  makeSkill(skills, 'skill-y')
  const empty = join(base, 'empty-skills')
  mkdirSync(empty, { recursive: true })
  const rules = join(base, 'rules.json')
  writeFileSync(
    rules,
    JSON.stringify({
      enabled: true,
      rules: [
        { id: 'demo-web', match: ['做.{0,4}(网页|落地页)'], skills: ['skill-x', 'skill-y', 'not-installed'], hint: '先 x 再 y' },
        { id: 'demo-other', match: ['别的任务'], skills: ['not-installed'] },
        { id: 'demo-disabled-skip', match: ['跳过我'], skipIf: ['不要'], skills: ['skill-x'] },
      ],
    }),
    'utf8',
  )
  return { base, skills, empty, rules }
}

test('route --json filters out skills that are not installed', (t) => {
  const { skills, rules } = setup(t)
  const r = run(['route', '帮我做一个落地页', '--rules', rules, '--skills-dir', skills, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.matched, true)
  assert.equal(out.reason, 'hit')
  assert.equal(out.ruleId, 'demo-web')
  assert.deepEqual(out.skills, ['skill-x', 'skill-y'])
  assert.deepEqual(out.missing, ['not-installed'])
  assert.equal(out.installedChecked, true)
  assert.ok(out.hint.startsWith('【技能路由】'))
  assert.ok(out.hint.includes('skill-x → skill-y'))
  assert.ok(out.hint.includes('先 x 再 y'))
  assert.equal(out.rulesSource, 'flag')
})

test('route text mode prints exactly the hint line on a hit and nothing otherwise', (t) => {
  const { skills, rules } = setup(t)
  const hit = run(['route', '帮我做一个落地页', '--rules', rules, '--skills-dir', skills])
  assert.equal(hit.code, 0, hit.stderr)
  assert.ok(hit.stdout.startsWith('【技能路由】'))
  assert.equal(hit.stdout.trim().split('\n').length, 1)

  const miss = run(['route', '今天天气怎么样', '--rules', rules, '--skills-dir', skills])
  assert.equal(miss.code, 0, miss.stderr)
  assert.equal(miss.stdout, '')

  const skip = run(['route', '不要跳过我的落地页', '--rules', rules, '--skills-dir', skills, '--json'])
  assert.equal(JSON.parse(skip.stdout).matched, false)
})

test('route reports none-installed when the rule only recommends missing skills', (t) => {
  const { skills, rules } = setup(t)
  const r = run(['route', '别的任务', '--rules', rules, '--skills-dir', skills, '--json'])
  const out = JSON.parse(r.stdout)
  assert.equal(out.matched, false)
  assert.equal(out.reason, 'none-installed')
  assert.equal(out.ruleId, 'demo-other')
  assert.deepEqual(out.missing, ['not-installed'])
})

test('route --all disables installed filtering; empty skill dirs mean nothing is filtered', (t) => {
  const { skills, empty, rules } = setup(t)
  const all = JSON.parse(run(['route', '帮我做一个落地页', '--rules', rules, '--skills-dir', skills, '--all', '--json']).stdout)
  assert.deepEqual(all.skills, ['skill-x', 'skill-y', 'not-installed'])
  assert.deepEqual(all.missing, [])

  const unknown = JSON.parse(run(['route', '帮我做一个落地页', '--rules', rules, '--skills-dir', empty, '--json']).stdout)
  assert.equal(unknown.installedChecked, false)
  assert.deepEqual(unknown.skills, ['skill-x', 'skill-y', 'not-installed'])
})

test('route reads the task text from stdin when omitted', (t) => {
  const { skills, rules } = setup(t)
  const res = spawnSync(process.execPath, [BIN, 'route', '--rules', rules, '--skills-dir', skills, '--json'], {
    encoding: 'utf8',
    input: '帮我做一个落地页\n',
  })
  assert.equal(res.status, 0, res.stderr)
  assert.deepEqual(JSON.parse(res.stdout).skills, ['skill-x', 'skill-y'])
})

test('route respects enabled:false and exits 1 on a missing rules file', (t) => {
  const { base, rules } = setup(t)
  const off = join(base, 'off.json')
  writeFileSync(off, JSON.stringify({ enabled: false, rules: [{ id: 'x', match: ['落地页'], skills: ['skill-x'] }] }), 'utf8')
  const out = JSON.parse(run(['route', '帮我做一个落地页', '--rules', off, '--all', '--json']).stdout)
  assert.equal(out.matched, false)
  assert.equal(out.reason, 'disabled')

  const bad = run(['route', '帮我做一个落地页', '--rules', join(base, 'nope.json')])
  assert.equal(bad.code, 1)
  assert.ok(bad.stderr.includes('找不到规则文件'))
  assert.ok(rules)
})

test('route: skipped/trivial messages and empty text', (t) => {
  const { rules } = setup(t)
  for (const text of ['好', '继续', '/clear', 'ok']) {
    const out = JSON.parse(run(['route', text, '--rules', rules, '--all', '--json']).stdout)
    assert.equal(out.matched, false, text)
    assert.equal(out.reason, 'skipped', text)
  }
  const empty = run(['route', '', '--rules', rules])
  assert.equal(empty.code, 1)
  assert.ok(empty.stderr.includes('缺少任务文本'))
})

test('list returns the compiled rule overview', (t) => {
  const { rules } = setup(t)
  const out = JSON.parse(run(['list', '--rules', rules, '--json']).stdout)
  assert.equal(out.count, 3)
  assert.deepEqual(out.rules.map((r) => r.id), ['demo-web', 'demo-other', 'demo-disabled-skip'])
  const human = run(['list', '--rules', rules])
  assert.ok(human.stdout.includes('demo-web'))
  assert.ok(human.stdout.includes('skill-x → skill-y'))
})

test('scan lists installed skills and their roots', (t) => {
  const { skills, empty } = setup(t)
  const out = JSON.parse(run(['scan', '--skills-dir', skills, '--skills-dir', empty, '--json']).stdout)
  assert.equal(out.count, 2)
  assert.deepEqual(out.skills.map((s) => s.name), ['skill-x', 'skill-y'])
  const human = run(['scan', '--skills-dir', skills])
  assert.ok(human.stdout.includes('skill-x'))
  assert.ok(human.stdout.includes('共 2 个 skill'))
})

test('init copies the bundled rules into the data dir and refuses to overwrite without --force', (t) => {
  const dataHome = tempDir(t)
  const first = run(['init', '--home', dataHome])
  assert.equal(first.code, 0, first.stderr)
  const target = join(dataHome, 'rules.json')
  const written = JSON.parse(readFileSync(target, 'utf8'))
  assert.ok(Array.isArray(written.rules) && written.rules.length >= 20)

  writeFileSync(target, '{"rules":[]}', 'utf8')
  const second = run(['init', '--home', dataHome])
  assert.ok(second.stdout.includes('已存在'))
  assert.equal(JSON.parse(readFileSync(target, 'utf8')).rules.length, 0)

  const forced = run(['init', '--home', dataHome, '--force'])
  assert.equal(forced.code, 0, forced.stderr)
  assert.ok(JSON.parse(readFileSync(target, 'utf8')).rules.length >= 20)
})

test('route uses ~/.skill-router/rules.json (via SKILL_ROUTER_HOME) as the default rules file', (t) => {
  const { rules } = setup(t)
  const dataHome = tempDir(t)
  writeFileSync(join(dataHome, 'rules.json'), readFileSync(rules, 'utf8'), 'utf8')
  const out = JSON.parse(run(['route', '帮我做一个落地页', '--all', '--json'], { env: { SKILL_ROUTER_HOME: dataHome } }).stdout)
  assert.equal(out.matched, true)
  assert.equal(out.rulesSource, 'user')
})

test('--version prints package version; unknown command exits 1', () => {
  const v = run(['--version'])
  assert.equal(v.code, 0)
  assert.equal(v.stdout.trim(), PKG.version)
  const bad = run(['nope'])
  assert.equal(bad.code, 1)
  assert.ok(bad.stderr.includes('未知命令'))
})
