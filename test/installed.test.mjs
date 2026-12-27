import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import {
  SKILLS_DIRS_ENV,
  RULES_ENV,
  bundledRulesFile,
  dataDir,
  defaultSkillDirs,
  resolveRulesFile,
  scanInstalledSkills,
  skillNameSet,
} from '../installed.js'

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skill-router-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeSkill(root, folder, frontmatter) {
  const dir = join(root, folder)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\n${frontmatter}\n---\n\n# ${folder}\n`, 'utf8')
  return dir
}

test('scanInstalledSkills finds dirs with SKILL.md, reads frontmatter, skips others', (t) => {
  const base = tempDir(t)
  const rootA = join(base, 'root-a')
  const rootB = join(base, 'root-b')
  makeSkill(rootA, 'skill-alpha', 'name: skill-alpha\ndescription: "Alpha skill: does A"')
  makeSkill(rootA, 'folder-name-only', 'description: no name field')
  makeSkill(rootA, '.hidden', 'name: hidden')
  mkdirSync(join(rootA, 'not-a-skill'), { recursive: true })
  writeFileSync(join(rootA, 'not-a-skill', 'README.md'), 'x', 'utf8')
  makeSkill(rootB, 'skill-alpha', 'name: skill-alpha\ndescription: duplicate name in later root')
  makeSkill(rootB, 'skill-beta', 'name: skill-beta\ndescription: beta')

  const scan = scanInstalledSkills({ dirs: [rootA, rootB, join(base, 'missing')] })
  const byName = Object.fromEntries(scan.skills.map((s) => [s.name, s]))
  assert.deepEqual(Object.keys(byName).sort(), ['folder-name-only', 'skill-alpha', 'skill-beta'])
  assert.equal(scan.skills.length, 3, 'duplicate name in a later root is ignored')
  assert.equal(byName['skill-alpha'].description, 'Alpha skill: does A')
  assert.equal(byName['skill-alpha'].root, rootA)
  assert.equal(byName['folder-name-only'].description, 'no name field')
  assert.deepEqual(scan.roots.map((r) => r.count), [2, 1], 'missing root dirs are skipped')
  assert.deepEqual([...skillNameSet(scan)].sort(), ['folder-name-only', 'skill-alpha', 'skill-beta'])
})

test('scanInstalledSkills tolerates a lowercase skill.md file name', (t) => {
  const root = tempDir(t)
  const dir = join(root, 'lower')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'skill.md'), '---\nname: lower\ndescription: lower-case file name\n---\n', 'utf8')
  const scan = scanInstalledSkills({ dirs: [root] })
  assert.deepEqual(scan.skills.map((s) => s.name), ['lower'])
})

test('defaultSkillDirs honours SKILL_ROUTER_SKILLS_DIRS and includes common roots', () => {
  const home = join(tmpdir(), 'fake-home-skill-router')
  const cwd = join(tmpdir(), 'fake-project-skill-router')
  const extraA = join(tmpdir(), 'extra-a')
  const extraB = join(tmpdir(), 'extra-b')
  const dirs = defaultSkillDirs({ cwd, home, env: { [SKILLS_DIRS_ENV]: [extraA, extraB].join(delimiter) } })
  assert.equal(dirs[0], resolve(extraA))
  assert.equal(dirs[1], resolve(extraB))
  assert.ok(dirs.includes(join(home, '.agents/skills')))
  assert.ok(dirs.includes(join(home, '.dsh/skills')))
  assert.ok(dirs.includes(join(cwd, '.agents/skills')))
  assert.equal(new Set(dirs.map((d) => d.toLowerCase())).size, dirs.length, 'no duplicates')
})

test('resolveRulesFile: flag > env > project > user > bundled', (t) => {
  const base = tempDir(t)
  const cwd = join(base, 'cwd')
  const home = join(base, 'data-home')
  mkdirSync(cwd, { recursive: true })
  const env = { [RULES_ENV]: '', SKILL_ROUTER_HOME: home, DSH_HOME: join(base, 'no-dsh-here') }

  // nothing on disk → bundled
  let rf = resolveRulesFile({ cwd, env })
  assert.equal(rf.source, 'bundled')
  assert.equal(rf.path, bundledRulesFile())

  // legacy dsh-skill-router 0.1.x rules file is still picked up when the user file is absent
  const fakeDsh = join(base, 'fake-dsh')
  mkdirSync(join(fakeDsh, 'skill-router'), { recursive: true })
  writeFileSync(join(fakeDsh, 'skill-router', 'rules.json'), '{"rules":[]}', 'utf8')
  rf = resolveRulesFile({ cwd, env: { ...env, DSH_HOME: fakeDsh } })
  assert.equal(rf.source, 'legacy-dsh')
  assert.equal(rf.path, join(fakeDsh, 'skill-router', 'rules.json'))

  // user file
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'rules.json'), '{"rules":[]}', 'utf8')
  rf = resolveRulesFile({ cwd, env })
  assert.equal(rf.source, 'user')
  assert.equal(rf.path, join(home, 'rules.json'))
  assert.equal(dataDir(env), home)

  // project file wins over user file
  mkdirSync(join(cwd, '.skill-router'), { recursive: true })
  writeFileSync(join(cwd, '.skill-router', 'rules.json'), '{"rules":[]}', 'utf8')
  rf = resolveRulesFile({ cwd, env })
  assert.equal(rf.source, 'project')

  // env file wins over project
  const envFile = join(base, 'env-rules.json')
  writeFileSync(envFile, '{"rules":[]}', 'utf8')
  rf = resolveRulesFile({ cwd, env: { ...env, [RULES_ENV]: envFile } })
  assert.equal(rf.source, 'env')
  assert.equal(rf.path, envFile)

  // explicit flag wins over everything; missing explicit file reports exists:false
  const flagFile = join(base, 'flag-rules.json')
  writeFileSync(flagFile, '{"rules":[]}', 'utf8')
  rf = resolveRulesFile({ explicit: flagFile, cwd, env: { ...env, [RULES_ENV]: envFile } })
  assert.equal(rf.source, 'flag')
  rf = resolveRulesFile({ explicit: join(base, 'nope.json'), cwd, env })
  assert.equal(rf.exists, false)
})
