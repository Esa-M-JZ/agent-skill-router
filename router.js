/**
 * agent-skill-router — pure routing logic (no fs, no network, zero dependencies).
 *
 * Shared by: the CLI (bin/skill-router.mjs), the optional DSH plugin (index.js)
 * and the unit tests.
 */

export const PLUGIN_SOURCE_KIND = 'skill-router'

/** Compile the JSON rule table into RegExp objects. Bad patterns are skipped. */
export function compileRules(raw) {
  const out = []
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!r || typeof r.id !== 'string' || !Array.isArray(r.skills) || r.skills.length === 0) continue
    const compiled = {
      id: r.id,
      skills: r.skills.filter((s) => typeof s === 'string' && s.trim() !== ''),
      hint: typeof r.hint === 'string' ? r.hint : '',
      patterns: [],
      skip: [],
      also: [],
    }
    for (const p of Array.isArray(r.match) ? r.match : []) {
      try {
        compiled.patterns.push(new RegExp(p, 'i'))
      } catch {
        /* ignore malformed pattern */
      }
    }
    for (const p of Array.isArray(r.skipIf) ? r.skipIf : []) {
      try {
        compiled.skip.push(new RegExp(p, 'i'))
      } catch {
        /* ignore malformed pattern */
      }
    }
    for (const a of Array.isArray(r.also) ? r.also : []) {
      const pats = []
      for (const p of Array.isArray(a?.match) ? a.match : []) {
        try {
          pats.push(new RegExp(p, 'i'))
        } catch {
          /* ignore */
        }
      }
      const skills = Array.isArray(a?.skills) ? a.skills.filter((s) => typeof s === 'string' && s) : []
      if (pats.length > 0 && skills.length > 0) compiled.also.push({ patterns: pats, skills })
    }
    if (compiled.patterns.length > 0 && compiled.skills.length > 0) out.push(compiled)
  }
  return out
}

const TRIVIAL = /^(好|好的|好吧|嗯|嗯嗯|行|可以|继续|是的|对|谢谢|收到|明白|ok|okay|thanks|thx|继续吧|开始吧|go|yes|no|不|不行|算了|停|等等|wait)[\s。，,.!！?？~～…]*$/i

/** Messages that should never trigger a skill hint. */
export function shouldSkip(text) {
  const t = String(text ?? '').trim()
  if (t.length < 4) return true
  if (t.startsWith('/')) return true
  if (TRIVIAL.test(t)) return true
  if (t.includes('【技能路由】')) return true
  if (!/[\u4e00-\u9fff]/.test(t) && t.length < 6) return true
  return false
}

/**
 * First matching rule wins (rules are ordered by priority in rules.json).
 * @returns {{ruleId: string, skills: string[], hint: string} | null}
 */
export function decide(text, rules) {
  const t = String(text ?? '').slice(0, 3000)
  for (const rule of rules) {
    if (rule.skip.some((re) => re.test(t))) continue
    if (!rule.patterns.some((re) => re.test(t))) continue
    const skills = [...rule.skills]
    for (const a of rule.also) {
      if (a.patterns.some((re) => re.test(t))) {
        for (const s of a.skills) if (!skills.includes(s)) skills.push(s)
      }
    }
    return { ruleId: rule.id, skills, hint: rule.hint }
  }
  return null
}

/** Text of a message's content parts. */
export function extractText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const c of content) {
    if (typeof c === 'string') parts.push(c)
    else if (c && typeof c === 'object' && c.type === 'text' && typeof c.text === 'string') parts.push(c.text)
  }
  return parts.join('\n').trim()
}

/** One short agent-visible instruction line (≈40 tokens on a hit, 0 otherwise). */
export function hintText(decision, fresh) {
  const list = fresh.join(' → ')
  let s = `【技能路由】这轮任务建议先加载 skill：${list}。动手前先用你的 skill 加载工具加载 ${fresh[0]}`
  if (fresh.length > 1) s += '，其余按需加载'
  if (decision?.hint) s += `（${decision.hint}）`
  return s + '。'
}

/**
 * Keep only recommended skills that are actually installed.
 * An empty / missing set means "we don't know what's installed" → no filtering.
 * @returns {{ skills: string[], missing: string[] }}
 */
export function filterDecision(decision, installedNames) {
  if (!decision) return { skills: [], missing: [] }
  const all = Array.isArray(decision.skills) ? decision.skills : []
  if (!installedNames || installedNames.size === 0) return { skills: [...all], missing: [] }
  const have = new Set()
  for (const n of installedNames) have.add(String(n).toLowerCase())
  const skills = []
  const missing = []
  for (const s of all) (have.has(String(s).toLowerCase()) ? skills : missing).push(s)
  return { skills, missing }
}

/** Extract the skill name from a `skill` tool call's arguments (object or JSON string). */
export function skillNameFromCall(args) {
  let a = args
  if (typeof a === 'string') {
    try {
      a = JSON.parse(a)
    } catch {
      return null
    }
  }
  if (!a || typeof a !== 'object') return null
  const n = a.name ?? a.skill ?? a.skill_name
  return typeof n === 'string' && n.trim() !== '' ? n.trim() : null
}
