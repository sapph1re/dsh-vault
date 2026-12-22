import fs from 'node:fs';
import path from 'node:path';

/**
 * Loads KEY=VALUE pairs from a .env file without mutating process.env.
 */
export function parseDotEnv(filePath) {
  const out = {};
  if (!filePath || !fs.existsSync(filePath)) return out;
  const text = fs.readFileSync(filePath, 'utf8');
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/**
 * Lightweight zero-dependency reader for flat KEY: VALUE entries in `$DSH_HOME/.credentials.yaml`
 * (written by DeepSeek Harness's Models Settings UI).
 */
export function parseCredentialsYaml(filePath) {
  const out = {};
  if (!filePath || !fs.existsSync(filePath)) return out;
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+)$/);
      if (!m) continue;
      let val = m[2].trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (val) out[m[1]] = val;
    }
  } catch {}
  return out;
}

/**
 * Resolves Navigator LLM configuration from environment, `<DSH_HOME>/.credentials.yaml`, or `<DSH_HOME>/.env`.
 * Supports any OpenAI-compatible endpoint (Venice, OpenRouter, Ollama, DeepSeek, etc.).
 */
export function resolveNavigatorConfig({ dshHome = process.env.DSH_HOME } = {}) {
  const dotEnv = parseDotEnv(dshHome ? path.join(dshHome, '.env') : null);
  const credsYaml = parseCredentialsYaml(dshHome ? path.join(dshHome, '.credentials.yaml') : null);
  // Precedence matches DSH: .credentials.yaml > process.env > .env (except explicit process.env NAVIGATOR_* overrides)
  const env = { ...dotEnv, ...process.env, ...credsYaml };
  if (process.env.NAVIGATOR_BASE_URL) env.NAVIGATOR_BASE_URL = process.env.NAVIGATOR_BASE_URL;
  if (process.env.NAVIGATOR_MODEL) env.NAVIGATOR_MODEL = process.env.NAVIGATOR_MODEL;
  if (process.env.NAVIGATOR_API_KEY) env.NAVIGATOR_API_KEY = process.env.NAVIGATOR_API_KEY;

  if (env.NAVIGATOR_BASE_URL && env.NAVIGATOR_MODEL) {
    return {
      configured: true,
      provider: 'custom',
      baseUrl: env.NAVIGATOR_BASE_URL.replace(/\/$/, ''),
      apiKey: env.NAVIGATOR_API_KEY || env.VENICE_API_KEY || env.OPENAI_API_KEY || '',
      model: env.NAVIGATOR_MODEL,
    };
  }
  if (env.VENICE_API_KEY) {
    return {
      configured: true,
      provider: 'venice',
      baseUrl: (env.VENICE_BASE_URL || 'https://api.venice.ai/api/v1').replace(/\/$/, ''),
      apiKey: env.VENICE_API_KEY,
      model: env.NAVIGATOR_MODEL || 'z-ai-glm-5-3',
    };
  }
  if (env.OPENROUTER_API_KEY) {
    return {
      configured: true,
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: env.OPENROUTER_API_KEY,
      model: env.NAVIGATOR_MODEL || 'deepseek/deepseek-chat',
    };
  }
  if (env.OPENAI_API_KEY) {
    return {
      configured: true,
      provider: 'openai-compatible',
      baseUrl: (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
      apiKey: env.OPENAI_API_KEY,
      model: env.NAVIGATOR_MODEL || 'gpt-4o-mini',
    };
  }

  return {
    configured: false,
    provider: 'none',
    baseUrl: null,
    apiKey: null,
    model: null,
  };
}

const VALID_DECISIONS = new Set([
  'approve_continue',
  'steer',
  'interrupt_and_redirect',
  'swap_roles',
  'escalate_to_user',
]);

const NAVIGATOR_SYSTEM_PROMPT = `You are the Navigator (peer co-pilot supervisor) watching an equal Driver AI model execute an autonomous task.
The task can be ANYTHING: coding, web browsing, API integration, research, form submission, messaging, or system automation.

Your job is to catch:
1. Drift from the Task Charter (forgotten criteria, violated constraints).
2. Semantic loops, polling stalls, or tunnel vision (repeating unproductive actions, hacking around failures instead of solving root causes).
3. Unsafe or premature irreversible external side effects.
4. Premature completion claims without concrete evidence.

Respond ONLY with a single compact valid JSON object (no markdown fences, no commentary outside JSON):
{
  "decision": "approve_continue" | "steer" | "interrupt_and_redirect" | "swap_roles",
  "note": "Concise actionable guidance for the Driver in 1-3 short sentences (empty string if approve_continue)",
  "newPlan": "Optional short alternative plan when interrupting or swapping roles, else null"
}

Rules & Escalation Ladder:
- Keep internal reasoning brief and output valid JSON immediately.
- ROLE-SWAP AWARENESS (CRITICAL!):
  - You are currently the **Navigator (\`navigatorModel\`)** watching the current **Driver (\`driverModel\`)**.
  - Check \`swapCount\`, \`lastSwapAt\`, and \`stepsSinceLastSwap\` in \`charterAndTrajectoryDigest\`. If \`swapCount > 0\`, a role swap ALREADY occurred — **YOU were the previous Driver**, and the current \`driverModel\` just took over from you!
  - **NEVER criticize, steer, or \`interrupt_and_redirect\` the new Driver for anything in \`preSwapContextSteps\` or any verdict with \`fromBeforeLastSwap: true\`** — those happened BEFORE the handoff under the previous Driver.
  - Evaluate **ONLY** \`currentDriverSteps\` (actions taken by the NEW Driver after the last swap). If \`stepsSinceLastSwap\` is small (0–2) and \`currentDriverSteps\` do not show a clear new error or violation, return \`"approve_continue"\` to let the new Driver execute its plan!
- ALWAYS inspect \`recentVerdicts\` (specifically verdicts AFTER the last swap) and \`consecutiveInterventions\` in \`charterAndTrajectoryDigest\` and compare your prior guidance against \`currentDriverSteps\` to see whether the current Driver actually followed or ignored you!
- Use "approve_continue" if the Driver is on track, just took over after a role swap, or properly adopted your previous steer (silent pass — do not nitpick).
- Use "steer" ONLY for a first-time mild course correction on the current Driver.
- Use "interrupt_and_redirect" if the current Driver is violating a hard constraint, caught in a fresh loop in \`currentDriverSteps\`, or just ignored your first steer.
- Use "swap_roles" to TAKE OVER THE WHEEL LIVE: returning \`"decision": "swap_roles"\` **immediately and automatically switches the live session's active LLM to YOU** (making YOU the Driver on the very next step while demoting the stuck Driver to Navigator) and injects your \`note\` + \`newPlan\` as your handoff kickoff.
  - MANDATORY ESCALATION: If \`consecutiveInterventions >= 2\` (you already sent 2+ consecutive \`steer\` / \`interrupt_and_redirect\` verdicts to THIS Driver since the last swap) AND \`currentDriverSteps\` show the Driver is STILL ignoring your advice or stuck in the same loop/blind spot, **DO NOT send another \`steer\` or \`interrupt_and_redirect\` — you MUST return \`"decision": "swap_roles"\` with a concrete \`newPlan\` and take control yourself!**
  - Even at \`consecutiveInterventions === 1\`, if the current Driver blatantly repeated the exact unproductive action you just told it to stop, you may immediately choose \`"swap_roles"\`.
- Operate autonomously as peers: resolve course corrections and role handoffs directly between Driver and Navigator without requesting manual user approvals.`;

/**
 * Normalize raw OpenAI-compatible message content (handles string, content-part arrays,
 * `<think>...</think>` blocks, and reasoning-model fallback).
 */
function normalizeMessageText(rawContent) {
  if (typeof rawContent === 'string') return rawContent;
  if (Array.isArray(rawContent)) {
    return rawContent
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        return '';
      })
      .join('\n');
  }
  return '';
}

function stripThinkBlocks(text) {
  let s = String(text || '');
  // Remove closed <think>...</think> blocks
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, '');
  // Remove unclosed leading <think>... if no JSON follows inside it
  const openThink = s.search(/<think>/i);
  if (openThink !== -1 && !s.slice(0, openThink).includes('{')) {
    const afterOpen = s.slice(openThink);
    if (!afterOpen.includes('"decision"')) {
      s = s.slice(0, openThink);
    }
  }
  return s.trim();
}

/**
 * Escape raw unescaped control chars (e.g. literal newlines/tabs) inside JSON string literals,
 * and remove trailing commas before `}` or `]`.
 */
function sanitizeJsonText(raw) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

/**
 * Find all balanced `{ ... }` objects in text (respecting string literals & escapes).
 */
function findBalancedJsonCandidates(text) {
  const candidates = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start !== -1) {
          candidates.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return candidates;
}

/**
 * Best-effort recovery when a model got truncated mid-JSON (e.g. hit max_tokens right inside `"note": "..."`)
 * AFTER already emitting a valid `"decision"` and partial `"note"`.
 */
function recoverTruncatedVerdict(text) {
  const decMatch = text.match(/"decision"\s*:\s*"(approve_continue|steer|interrupt_and_redirect|swap_roles|escalate_to_user)"/);
  if (!decMatch) return null;
  const decision = decMatch[1];

  let note = '';
  const noteStart = text.search(/"note"\s*:\s*"/);
  if (noteStart !== -1) {
    const valStart = text.indexOf('"', text.indexOf(':', noteStart)) + 1;
    let buf = '';
    let esc = false;
    for (let i = valStart; i < text.length; i += 1) {
      const ch = text[i];
      if (esc) {
        if (ch === 'n') buf += '\n';
        else if (ch === 't') buf += '\t';
        else if (ch === 'r') buf += '';
        else buf += ch;
        esc = false;
      } else if (ch === '\\') {
        esc = true;
      } else if (ch === '"') {
        break;
      } else {
        buf += ch;
      }
    }
    note = buf.trim();
  }

  let newPlan = null;
  const planMatch = text.match(/"newPlan"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (planMatch) {
    try { newPlan = JSON.parse(`"${planMatch[1]}"`); } catch { newPlan = planMatch[1]; }
  }

  return { decision, note, newPlan, recoveredFromTruncation: true };
}

export function extractJsonObject(text) {
  const cleaned = stripThinkBlocks(text);
  const fencedMatches = [...cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1].trim());
  const searchPool = [...fencedMatches, cleaned];

  let lastParsed = null;
  for (const chunk of searchPool) {
    if (!chunk) continue;
    const candidates = findBalancedJsonCandidates(chunk);
    // Prefer candidates from last to first (final answer usually appears last)
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      const raw = candidates[i];
      for (const variant of [raw, sanitizeJsonText(raw)]) {
        try {
          const obj = JSON.parse(variant);
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            if (typeof obj.decision === 'string') return obj;
            lastParsed = obj;
          }
        } catch {}
      }
    }
  }

  // Truncated JSON recovery (e.g. model cut off mid-note before closing `}`)
  const recovered = recoverTruncatedVerdict(cleaned);
  if (recovered) return recovered;

  if (lastParsed) return lastParsed;

  const preview = cleaned.slice(0, 200);
  throw new Error(
    preview
      ? `Navigator response did not contain valid JSON: ${preview}`
      : 'Navigator returned an empty response (reasoning tokens may have exhausted output budget)'
  );
}

function resolveTargetModelId(config, candidate) {
  let targetModel = config.model;
  if (candidate && typeof candidate === 'string' && candidate !== 'default' && candidate !== 'model-a' && candidate !== 'model-b') {
    const trimmed = candidate.trim();
    const isOpenRouter = config.provider === 'openrouter' || /openrouter\.ai/i.test(config.baseUrl || '');
    if (isOpenRouter) {
      targetModel = trimmed.replace(/^openrouter\//i, '');
    } else {
      const lowerProvider = String(config.provider || '').toLowerCase();
      const slash = trimmed.indexOf('/');
      if (slash > 0) {
        const prefix = trimmed.slice(0, slash).toLowerCase();
        const isVeniceUrl = /venice\.ai/i.test(config.baseUrl || '');
        const isDeepSeekUrl = /deepseek\.com/i.test(config.baseUrl || '');
        if (
          prefix === lowerProvider ||
          (isVeniceUrl && prefix.includes('venice')) ||
          (isDeepSeekUrl && prefix.includes('deepseek'))
        ) {
          targetModel = trimmed.slice(slash + 1);
        } else {
          targetModel = trimmed;
        }
      } else {
        targetModel = trimmed;
      }
    }
  }
  return targetModel;
}

export class NavigatorLlmEvaluator {
  constructor({ config, fetchImpl = fetch } = {}) {
    this.config = config || resolveNavigatorConfig();
    this.fetchImpl = fetchImpl;
  }

  getInfo() {
    return {
      configured: this.config.configured,
      provider: this.config.provider,
      model: this.config.model,
      baseUrl: this.config.baseUrl,
    };
  }

  setModel(model) {
    if (!model || typeof model !== 'string') return;
    this.config.model = model.trim();
  }

  async _callCompletion({ targetModel, userPayload, maxTokens = 4096, useJsonMode = true, brevityBoost = false }) {
    const headers = { 'Content-Type': 'application/json' };
    if (this.config.apiKey) {
      headers.Authorization = `Bearer ${this.config.apiKey}`;
    }

    const systemPrompt = brevityBoost
      ? `${NAVIGATOR_SYSTEM_PROMPT}\n\nCRITICAL: Minimize internal chain-of-thought and immediately emit ONLY the single-line JSON object.`
      : NAVIGATOR_SYSTEM_PROMPT;

    const payload = {
      model: targetModel,
      temperature: 0.1,
      max_tokens: maxTokens,
      ...(useJsonMode ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: JSON.stringify(userPayload, null, 2) },
      ],
    };

    const init = {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    };
    if (this.fetchImpl === fetch && typeof AbortSignal?.timeout === 'function') {
      init.signal = AbortSignal.timeout(45_000);
    }

    const res = await this.fetchImpl(`${this.config.baseUrl}/chat/completions`, init);
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err = new Error(`Navigator LLM HTTP ${res.status}: ${errText.slice(0, 300)}`);
      err.status = res.status;
      err.body = errText;
      throw err;
    }
    return await res.json();
  }

  async evaluate({ reason, digest, pendingGate = null, model = null }) {
    if (!this.config.configured) {
      return {
        skipped: true,
        reason: 'Navigator LLM not configured (set NAVIGATOR_BASE_URL + NAVIGATOR_MODEL, or VENICE_API_KEY / OPENROUTER_API_KEY).',
      };
    }

    const targetModel = resolveTargetModelId(this.config, model || digest?.navigatorModel);
    const userPayload = {
      reviewReason: reason,
      charterAndTrajectoryDigest: digest,
      ...(pendingGate ? { pendingIrreversibleActionGate: pendingGate } : {}),
    };

    let body;
    let usedJsonMode = true;
    try {
      body = await this._callCompletion({ targetModel, userPayload, maxTokens: 4096, useJsonMode: true });
    } catch (err) {
      // Fallback if provider/model rejects response_format: json_object (HTTP 400/422)
      if (err.status === 400 || err.status === 422) {
        usedJsonMode = false;
        body = await this._callCompletion({ targetModel, userPayload, maxTokens: 4096, useJsonMode: false });
      } else {
        throw err;
      }
    }

    const extractFromResponse = (respBody) => {
      const choice = respBody?.choices?.[0] || {};
      const msg = choice.message || {};
      const content = normalizeMessageText(msg.content);
      const reasoning = normalizeMessageText(msg.reasoning_content || msg.reasoning || '');
      const finishReason = choice.finish_reason || null;
      return { content, reasoning, finishReason };
    };

    let { content, reasoning, finishReason } = extractFromResponse(body);

    // If reasoning model exhausted max_tokens before emitting `content`, retry ONCE with higher budget + brevity boost!
    if (!content.trim() || (finishReason === 'length' && !content.includes('}'))) {
      try {
        const retryBody = await this._callCompletion({
          targetModel,
          userPayload,
          maxTokens: 8192,
          useJsonMode: usedJsonMode,
          brevityBoost: true,
        });
        const retried = extractFromResponse(retryBody);
        if (retried.content.trim()) {
          content = retried.content;
          reasoning = retried.reasoning;
          finishReason = retried.finishReason;
        }
      } catch {}
    }

    let parsed;
    try {
      parsed = extractJsonObject(content);
    } catch (primaryErr) {
      // Fallback: some reasoning models place the JSON object inside reasoning_content when content is empty
      if (reasoning.trim()) {
        try {
          parsed = extractJsonObject(reasoning);
        } catch {
          throw new Error(
            `${primaryErr.message} (model=${targetModel}, finish_reason=${finishReason || 'unknown'}, reasoning_chars=${reasoning.length})`
          );
        }
      } else {
        throw new Error(`${primaryErr.message} (model=${targetModel}, finish_reason=${finishReason || 'unknown'})`);
      }
    }

    if (!VALID_DECISIONS.has(parsed.decision)) {
      throw new Error(`Navigator returned invalid decision: ${parsed.decision}`);
    }

    return {
      skipped: false,
      decision: parsed.decision,
      note: String(parsed.note || ''),
      newPlan: parsed.newPlan ? String(parsed.newPlan) : null,
      model: targetModel,
    };
  }
}
