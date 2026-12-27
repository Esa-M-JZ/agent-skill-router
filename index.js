/**
 * agent-skill-router — optional DeepSeek Harness (DSH) plugin half.
 *
 * The router core (router.js) and the CLI (bin/skill-router.mjs) are agent-agnostic;
 * this file is only the zero-config integration for DSH: it watches every human
 * prompt, matches it against the editable rule table, and injects ONE short
 * user-role notice into the session so the agent loads the right skill before it
 * starts working. Zero LLM calls, deterministic, ~40 tokens on a hit and 0 otherwise.
 *
 * Data dir: $SKILL_ROUTER_HOME → ~/.skill-router (used when it already holds a
 * rules.json) → legacy ~/.dsh/skill-router (0.1.x installs) → ~/.skill-router.
 *
 * Timing (verified against dsh-agent-loop 0.3.0-rc.5):
 *  - A prompt arrives as `agent/inbox/spliced` (followup/steer) — we must NOT
 *    inject there synchronously: the session is mid-append and DSH rejects
 *    re-entrant appends ("session append cannot reenter while another append
 *    is being published").
 *  - The agent then flips `agent/status` to running; `agent.inject()` at that
 *    moment is allowed and lands in the "next-step" queue, which the driver
 *    claims BEFORE the user message for step 1. So the model sees the hint in
 *    the very same first request.
 *  - If the agent was already running, we defer with setImmediate and splice
 *    into the inbox so the hint is seen at the next step boundary.
 *  - A hint that is never claimed by the time the agent goes idle is removed
 *    from the inbox again (no stale hint leaking into a later turn).
 *
 * Also logs every decision / skill load to <dataDir>/decisions.jsonl
 * so compliance can be measured afterwards.
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  PLUGIN_SOURCE_KIND,
  compileRules,
  decide,
  extractText,
  hintText,
  shouldSkip,
  skillNameFromCall,
} from './router.js'

export const name = 'skill-router'
export const inject = ['webServer']

const HERE = dirname(fileURLToPath(import.meta.url))
const MAX_BODY_BYTES = 16 * 1024
const DEFAULT_REHINT_MS = 5 * 60 * 1000
const PENDING_TTL_MS = 2 * 60 * 1000
const MAX_SEEN_IDS = 500

function dshHome() {
  return process.env.DSH_HOME && process.env.DSH_HOME.trim() !== '' ? process.env.DSH_HOME : join(homedir(), '.dsh')
}
function dataDir() {
  const custom = process.env.SKILL_ROUTER_HOME
  if (custom && custom.trim() !== '') return custom.trim()
  const unified = join(homedir(), '.skill-router')
  if (existsSync(join(unified, 'rules.json'))) return unified
  const legacy = join(dshHome(), 'skill-router')
  if (existsSync(join(legacy, 'rules.json'))) return legacy
  return unified
}
function rulesFile() {
  const explicit = process.env.SKILL_ROUTER_RULES
  if (explicit && explicit.trim() !== '') return explicit.trim()
  return join(dataDir(), 'rules.json')
}
function logFile() {
  return join(dataDir(), 'decisions.jsonl')
}

function sendJson(response, code, payload) {
  response.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(payload))
}

function rejectIfUntrusted(ctx, request, response) {
  try {
    const connection = ctx.get('connection')
    const rejection = typeof connection?.requestRejection === 'function' ? connection.requestRejection(request) : undefined
    if (rejection !== undefined) {
      sendJson(response, rejection, { error: rejection === 401 ? '请先登录 DSH。' : '已拒绝不可信或跨站请求。' })
      return true
    }
  } catch {
    sendJson(response, 503, { error: '宿主认证服务暂不可用。' })
    return true
  }
  return false
}

async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('request body too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function ensureDirs() {
  try {
    mkdirSync(dataDir(), { recursive: true })
  } catch {
    /* ignore */
  }
}

function ensureRulesFile() {
  ensureDirs()
  const file = rulesFile()
  if (existsSync(file)) return
  try {
    mkdirSync(dirname(file), { recursive: true })
  } catch {
    /* ignore */
  }
  copyFileSync(join(HERE, 'rules.json'), file)
}

/** Rule table loader with mtime cache — edits to rules.json apply on the next message. */
function createRuleLoader() {
  let cached = null
  return function load() {
    ensureRulesFile()
    const file = rulesFile()
    const mtime = statSync(file).mtimeMs
    if (cached !== null && cached.mtime === mtime) return cached
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    const pack = {
      mtime,
      enabled: raw.enabled !== false,
      rehintMs: Number.isFinite(Number(raw.rehintMs)) ? Number(raw.rehintMs) : DEFAULT_REHINT_MS,
      rules: compileRules(raw.rules),
    }
    cached = pack
    return pack
  }
}

export function apply(ctx) {
  const loadRules = createRuleLoader()
  ensureRulesFile()

  /** sessionId → agent (agent.id === session.id, same as memory-evolve advisor). */
  const agents = new Map()
  /** sessionId → Set<skillName> actually loaded through the `skill` tool. */
  const loaded = new Map()
  /** sessionId → Map<skillName, lastHintTs>. */
  const hinted = new Map()
  /** sessionId → { decision, fresh, text, at } waiting for a safe moment to inject. */
  const pending = new Map()
  /** sessionId → Set<messageId> of hints we injected. */
  const injectedIds = new Map()
  /** message ids already routed (a prompt fires both inbox/spliced and user/message). */
  const seenMessages = new Set()

  const log = (entry) => {
    try {
      ensureDirs()
      appendFileSync(logFile(), JSON.stringify({ t: new Date().toISOString(), ...entry }) + '\n', 'utf8')
    } catch {
      /* logging must never break a turn */
    }
  }
  const snippet = (text) => String(text ?? '').replace(/\s+/g, ' ').slice(0, 50)

  const rememberMessage = (id) => {
    if (typeof id !== 'string' || id === '') return true
    if (seenMessages.has(id)) return false
    seenMessages.add(id)
    if (seenMessages.size > MAX_SEEN_IDS) {
      const first = seenMessages.values().next().value
      seenMessages.delete(first)
    }
    return true
  }

  const lookupAgent = (sid) => {
    const a = agents.get(sid)
    if (a) return a
    try {
      return ctx.get?.('agents')?.get?.(sid)
    } catch {
      return undefined
    }
  }

  /** Inject the pending hint for a session (must run OUTSIDE a session append publication). */
  function flush(sid, via) {
    const item = pending.get(sid)
    if (!item) return
    pending.delete(sid)
    if (Date.now() - item.at > PENDING_TTL_MS) {
      log({ sid, type: 'stale', rule: item.decision.ruleId, skills: item.fresh, via })
      return
    }
    const agent = lookupAgent(sid)
    if (!agent || typeof agent.inject !== 'function') {
      log({ sid, type: 'dropped', rule: item.decision.ruleId, skills: item.fresh, why: 'no-agent', via })
      return
    }
    // A skill may have been loaded between queueing and flushing.
    const loadedSet = loaded.get(sid) ?? new Set()
    const fresh = item.fresh.filter((s) => !loadedSet.has(s))
    if (fresh.length === 0) {
      log({ sid, type: 'skip', rule: item.decision.ruleId, skills: item.fresh, why: 'loaded-before-flush', via })
      return
    }
    const id = randomUUID()
    const message = {
      role: 'user',
      id,
      content: [{ type: 'text', text: hintText(item.decision, fresh) }],
      source: { kind: PLUGIN_SOURCE_KIND, form: 'notice', summary: '技能路由：' + fresh.join(' → ') },
    }
    try {
      agent.inject(message)
      const hintMap = hinted.get(sid) ?? new Map()
      const now = Date.now()
      for (const s of fresh) hintMap.set(s, now)
      hinted.set(sid, hintMap)
      const ids = injectedIds.get(sid) ?? new Set()
      ids.add(id)
      injectedIds.set(sid, ids)
      log({ sid, type: 'inject', rule: item.decision.ruleId, skills: fresh, via, text: snippet(item.text) })
    } catch (error) {
      log({ sid, type: 'error', rule: item.decision.ruleId, error: error instanceof Error ? error.message : String(error), via })
    }
  }

  /** Take back hints that were never claimed before the agent went idle. */
  function cleanupInjected(sid, agent) {
    const ids = injectedIds.get(sid)
    if (!ids || ids.size === 0) return
    injectedIds.delete(sid)
    let removed = 0
    for (const id of ids) {
      try {
        if (agent?.inbox?.remove?.(id)) removed += 1
      } catch {
        /* ignore */
      }
    }
    if (removed > 0) log({ sid, type: 'cleanup', removed })
  }

  function handleUserMessage(sid, text, messageId) {
    if (!rememberMessage(messageId)) return
    if (shouldSkip(text)) return
    let pack
    try {
      pack = loadRules()
    } catch (error) {
      log({ sid, type: 'rules-error', error: error instanceof Error ? error.message : String(error) })
      return
    }
    if (!pack.enabled) return
    const decision = decide(text, pack.rules)
    if (decision === null) return

    const loadedSet = loaded.get(sid) ?? new Set()
    const hintMap = hinted.get(sid) ?? new Map()
    const now = Date.now()
    const fresh = decision.skills.filter((s) => !loadedSet.has(s) && now - (hintMap.get(s) ?? 0) > pack.rehintMs)
    if (fresh.length === 0) {
      log({ sid, type: 'skip', rule: decision.ruleId, skills: decision.skills, why: 'already-loaded-or-hinted' })
      return
    }
    pending.set(sid, { decision, fresh, text, at: now })
    log({ sid, type: 'queued', rule: decision.ruleId, skills: fresh, text: snippet(text) })

    // Agent already mid-turn: no idle→running transition will come before the next
    // step boundary, so inject on the next macrotask (after this append finishes).
    const agent = lookupAgent(sid)
    if (agent && agent.status === 'running') {
      setImmediate(() => flush(sid, 'running-immediate'))
    }
  }

  function noteSkillUsed(sid, skill) {
    if (!sid || !skill) return
    const set = loaded.get(sid) ?? new Set()
    loaded.set(sid, set)
    if (set.has(skill)) return
    set.add(skill)
    log({ sid, type: 'used', skill, afterHint: hinted.get(sid)?.has(skill) === true })
  }

  // ---- cordis wiring (all global so isolated scopes still receive events) ----
  const on = (event, fn) => {
    if (typeof ctx.on !== 'function') return
    if (typeof ctx.effect === 'function') ctx.effect(() => ctx.on(event, fn, { global: true }))
    else ctx.on(event, fn, { global: true })
  }

  on('agent/created', (payload) => {
    const agent = payload?.agent
    if (agent?.id !== undefined) agents.set(agent.id, agent)
  })
  on('agent/disposed', (payload) => {
    const id = payload?.agent?.id
    if (id === undefined) return
    agents.delete(id)
    loaded.delete(id)
    hinted.delete(id)
    pending.delete(id)
    injectedIds.delete(id)
  })
  on('session/disposed', (session) => {
    const id = session?.id
    if (id === undefined) return
    loaded.delete(id)
    hinted.delete(id)
    pending.delete(id)
    injectedIds.delete(id)
  })

  // The safe injection moment: setPhase('running') emits agent/status synchronously
  // before the driver claims inbox messages for step 1.
  on('agent/status', (payload) => {
    try {
      const agent = payload?.agent
      const status = payload?.status
      const sid = agent?.id
      if (sid === undefined) return
      if (status === 'running') flush(sid, 'status')
      else if (status === 'idle') cleanupInjected(sid, agent)
    } catch {
      /* never throw into the event bus */
    }
  })

  on('session/event', (session, event) => {
    try {
      const sid = session?.id
      if (typeof sid !== 'string' || sid === '') return
      if (!event || typeof event !== 'object') return
      if (event.type === 'agent/inbox/spliced') {
        // Prompts arrive here first (agent.followup / agent.steer splice into the inbox).
        const inserted = Array.isArray(event.data?.inserted) ? event.data.inserted : []
        for (const m of inserted) {
          const role = m?.role
          if (m && m.source?.kind === 'user' && (role === undefined || role === 'user')) {
            handleUserMessage(sid, extractText(m.content), m.id)
          }
        }
        return
      }
      if (event.type !== 'user/message') return
      if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') return
      const msg = event.data
      if (!msg || msg.role !== 'user' || msg.source?.kind !== 'user') return
      handleUserMessage(sid, extractText(msg.content), msg.id)
    } catch {
      /* never throw into the event bus */
    }
  })

  // Track real skill loads: tool name is `skill` (also catches nested dispatch).
  const trackTool = (exec) => {
    try {
      if (!exec || exec.name !== 'skill') return
      const sid = exec.agent?.session?.id ?? exec.sessionId ?? exec.session?.id
      noteSkillUsed(sid, skillNameFromCall(exec.arguments))
    } catch {
      /* ignore */
    }
  }
  if (typeof ctx.on === 'function') {
    const pre = async (exec, next) => {
      trackTool(exec)
      return next()
    }
    if (typeof ctx.effect === 'function') ctx.effect(() => ctx.on('tools/pre-execute', pre), 'skill-router: pre-execute')
    else ctx.on('tools/pre-execute', pre)
  }

  // ---- HTTP endpoints (dry-run + stats), following dsh-task-eta's idiom ----
  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : null
  if (webServer && typeof webServer.register === 'function') {
    const route = (path, method, handler) =>
      ctx.effect(() => {
        const dispose = webServer.register({
          kind: 'exact',
          path,
          handler: async (request, response) => {
            if (rejectIfUntrusted(ctx, request, response)) return
            if (request.method !== method && request.method !== 'HEAD') {
              response.writeHead(405, { allow: method })
              response.end()
              return
            }
            try {
              await handler(request, response)
            } catch (error) {
              sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) })
            }
          },
        })
        return () => {
          try {
            dispose?.()
          } catch {
            /* ignore */
          }
        }
      }, `skill-router: route ${method} ${path}`)

    route('/api/dsh-skill-router/route', 'POST', async (request, response) => {
      const body = await readJsonBody(request)
      const text = typeof body.text === 'string' ? body.text : ''
      const pack = loadRules()
      const decision = shouldSkip(text) ? null : decide(text, pack.rules)
      sendJson(response, 200, {
        enabled: pack.enabled,
        decision,
        hint: decision ? hintText(decision, decision.skills) : null,
      })
    })

    route('/api/dsh-skill-router/stats', 'GET', async (_request, response) => {
      let lines = []
      try {
        lines = readFileSync(logFile(), 'utf8').split('\n').filter(Boolean).slice(-500)
      } catch {
        /* no log yet */
      }
      const entries = lines
        .map((l) => {
          try {
            return JSON.parse(l)
          } catch {
            return null
          }
        })
        .filter(Boolean)
      const count = (type) => entries.filter((e) => e.type === type).length
      let ruleCount = 0
      try {
        ruleCount = loadRules().rules.length
      } catch {
        /* ignore */
      }
      sendJson(response, 200, {
        rules: ruleCount,
        queued: count('queued'),
        inject: count('inject'),
        used: entries.filter((e) => e.type === 'used').length,
        recent: entries.slice(-20),
      })
    })
  } else {
    ctx.logger?.warn?.('[skill-router] webServer 不可用，HTTP 接口未注册（路由功能不受影响）。')
  }
}
