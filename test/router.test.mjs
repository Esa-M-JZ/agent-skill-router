import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { compileRules, decide, filterDecision, hintText, shouldSkip, extractText, skillNameFromCall } from '../router.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const raw = JSON.parse(readFileSync(join(HERE, '..', 'rules.json'), 'utf8'))
const rules = compileRules(raw.rules)

function route(text) {
  return shouldSkip(text) ? null : decide(text, rules)
}

test('rule table compiles', () => {
  assert.equal(rules.length, raw.rules.length)
  assert.ok(rules.length >= 20)
})

test('web new project routes hallmark -> taste-skill', () => {
  const d = route('帮我做一个个人作品集网站，要高级一点')
  assert.equal(d.ruleId, 'web-new')
  assert.deepEqual(d.skills.slice(0, 2), ['hallmark', 'taste-skill'])
})

test('web new with motion gets gsap as an add-on', () => {
  const d = route('做一个落地页，加滚动动画')
  assert.equal(d.ruleId, 'web-new')
  assert.deepEqual(d.skills, ['hallmark', 'taste-skill', 'gsap-animation'])
})

test('pure motion request goes to gsap only', () => {
  const d = route('给这个页面加滚动动画')
  assert.equal(d.ruleId, 'web-motion')
  assert.deepEqual(d.skills, ['gsap-animation'])
})

test('design + motion keyword near 网页 still adds gsap via also', () => {
  const d = route('重新设计一下这个官网页面，要有滚动动效和转场')
  assert.equal(d.ruleId, 'web-new')
  assert.ok(d.skills.includes('hallmark'))
  assert.ok(d.skills.includes('gsap-animation'))
})

test('browser tasks', () => {
  assert.equal(route('帮我打开这个网页填一下表单').ruleId, 'browser')
  assert.equal(route('登录一下后台然后截个图给我').ruleId, 'browser')
  assert.equal(route('https://example.com 帮我看看').ruleId, 'browser')
})

test('reading a screenshot goes to vision, not browser', () => {
  assert.equal(route('你看这个截图里写的什么').ruleId, 'vision')
  assert.equal(route('帮我截图保存这个页面').ruleId, 'browser')
})

test('video routes', () => {
  assert.equal(route('做一个科普视频讲讲 RAG').ruleId, 'video-explainer')
  assert.equal(route('把这篇文案变成口播视频').ruleId, 'video-talkcraft')
  assert.equal(route('用我的前端项目做一个产品宣传片').ruleId, 'video-shotcraft')
  assert.equal(route('用 hyperframes 网页导出 mp4').ruleId, 'video-hyperframes')
  assert.equal(route('用 remotion 做个视频').ruleId, 'video-remotion')
})

test('zimeiti routes to taishang-laojun', () => {
  assert.equal(route('我想做自媒体，不知道拍什么选题').ruleId, 'zimeiti')
  assert.equal(route('帮我起个视频标题').ruleId, 'zimeiti')
  assert.equal(route('写一个口播稿').ruleId, 'zimeiti')
})

test('resume chain routes by stage', () => {
  assert.equal(route('帮我诊断一下我的简历').ruleId, 'resume-diagnose')
  assert.equal(route('帮我改一下简历里的工作经历').ruleId, 'resume-rewrite')
  assert.equal(route('准备一下明天模拟面试').ruleId, 'resume-interview')
  assert.equal(route('帮我看看简历').ruleId, 'resume-general')
  assert.equal(route('我的简历和这个岗位 jd 匹配吗').ruleId, 'resume-keyword')
})

test('career pack triggers', () => {
  assert.equal(route('你还记得我的经历吗').ruleId, 'career-pack')
  assert.equal(route('帮我写一段面试话术').ruleId, 'career-pack')
  assert.equal(route('dsh-task-eta 现在多少 star').ruleId, 'career-pack')
})

test('grill / code / humanizer / memory / office', () => {
  assert.equal(route('我有个想法，你帮我看看可不可行').ruleId, 'grill-me')
  assert.equal(route('帮我设计一个技术方案').ruleId, 'grill-me')
  assert.equal(route('这个函数报错了，帮我 debug').ruleId, 'code')
  assert.equal(route('把这段文案改得自然一点，去掉AI味').ruleId, 'humanizer')
  assert.equal(route('整理一下你的长期记忆').ruleId, 'memory')
  assert.equal(route('帮我做一个 excel 表格').ruleId, 'office')
})

test('cli calling rules', () => {
  assert.equal(route('用 codex 跑一下这个任务').ruleId, 'cli-codex')
  assert.equal(route('用 kimi -p 总结这个文件').ruleId, 'cli-kimi')
})

test('find-skills', () => {
  assert.equal(route('有没有做动画的 skill 推荐').ruleId, 'find-skills')
})

test('skipIf blocks a rule and later rules still get a chance', () => {
  const r = compileRules([
    { id: 'first', match: ['落地页'], skipIf: ['不要'], skills: ['a'] },
    { id: 'second', match: ['落地页'], skills: ['b'] },
  ])
  assert.equal(decide('帮我做个落地页', r).ruleId, 'first')
  assert.equal(decide('不要落地页，换个方案', r).ruleId, 'second')
  assert.equal(decide('随便聊聊', r), null)
})

test('trivial messages are skipped', () => {
  for (const t of ['好', '好的', '嗯嗯', '继续', 'ok', '谢谢', '/clear', '', 'hi']) {
    assert.equal(route(t), null, t)
  }
})

test('no false positive on games / generic chat', () => {
  // 本机没有游戏类 skill：不命中任何规则就不提示，绝不硬推不相关的 skill
  assert.equal(route('帮我做一个小游戏，用 canvas 写'), null)
  assert.equal(route('今天天气怎么样'), null)
})

test('hintText is one short agent-neutral line containing the first skill', () => {
  const d = route('帮我做一个个人主页')
  const s = hintText(d, d.skills)
  assert.ok(s.startsWith('【技能路由】'))
  assert.ok(s.includes('hallmark'))
  assert.ok(s.includes('skill 加载工具'))
  assert.ok(!s.includes('skill 工具'))
  assert.ok(s.length < 140)
})

test('hintText drops the tail when only one skill remains', () => {
  const d = route('帮我做一个个人主页')
  const s = hintText(d, ['hallmark'])
  assert.ok(s.includes('hallmark'))
  assert.ok(!s.includes('其余按需加载'))
  assert.ok(s.includes('先 hallmark 定方向'))
})

test('filterDecision keeps installed skills in order and lists missing ones', () => {
  const d = { ruleId: 'x', skills: ['a', 'b', 'c'], hint: '' }
  const r = filterDecision(d, new Set(['C', 'A']))
  assert.deepEqual(r.skills, ['a', 'c'])
  assert.deepEqual(r.missing, ['b'])
  assert.deepEqual(d.skills, ['a', 'b', 'c'], 'must not mutate input')
})

test('filterDecision passes everything through when nothing is known about installed skills', () => {
  const d = { ruleId: 'x', skills: ['a', 'b'], hint: '' }
  assert.deepEqual(filterDecision(d, new Set()), { skills: ['a', 'b'], missing: [] })
  assert.deepEqual(filterDecision(null, new Set(['a'])), { skills: [], missing: [] })
})

test('extractText handles string and content parts', () => {
  assert.equal(extractText('abc'), 'abc')
  assert.equal(extractText([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]), 'a\nb')
  assert.equal(extractText(null), '')
})

test('skillNameFromCall parses object and JSON string', () => {
  assert.equal(skillNameFromCall({ name: 'hallmark' }), 'hallmark')
  assert.equal(skillNameFromCall('{"name":"humanizer"}'), 'humanizer')
  assert.equal(skillNameFromCall('not json'), null)
  assert.equal(skillNameFromCall({}), null)
})
