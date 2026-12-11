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
 * Resolves Navigator LLM configuration from environment or <DSH_HOME>/.env.
 * Supports any OpenAI-compatible endpoint (Venice, OpenRouter, Ollama, DeepSeek, etc.).
 */
export function resolveNavigatorConfig({ dshHome = process.env.DSH_HOME } = {}) {
  const dotEnv = parseDotEnv(dshHome ? path.join(dshHome, '.env') : null);
  const env = { ...dotEnv, ...process.env };

  if (env.NAVIGATOR_BASE_URL && env.NAVIGATOR_MODEL) {
    return {
      configured: true,
      provider: 'custom',
      baseUrl: env.NAVIGATOR_BASE_URL.replace(/\/$/, ''),
      apiKey: env.NAVIGATOR_API_KEY || env.OPENAI_API_KEY || '',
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

const NAVIGATOR_SYSTEM_PROMPT = `You are the Navigator (peer co-pilot supervisor) watching an equal Driver AI model execute an autonomous task.
The task can be ANYTHING: coding, web browsing, API integration, research, form submission, messaging, or system automation.

Your job is to catch:
1. Drift from the immutable Task Charter (forgotten criteria, violated constraints).
2. Semantic loops or tunnel vision (repeating unproductive actions, hacking around failures instead of solving root causes).
3. Unsafe or premature irreversible external side effects (sending wrong emails/messages, submitting incomplete forms, destructive API calls).
4. Premature completion claims without concrete evidence.

Respond ONLY with a single JSON object (no markdown fences) matching:
{
  "decision": "approve_continue" | "steer" | "interrupt_and_redirect" | "swap_roles" | "escalate_to_user",
  "note": "Concise actionable guidance for the Driver (empty string if approve_continue)",
  "newPlan": "Optional concise alternative plan when interrupting or swapping roles, else null"
}

Rules:
- Use "approve_continue" if the Driver is on track (silent pass — do not nitpick!).
- Use "steer" for a quick course correction without stopping the flow.
- Use "interrupt_and_redirect" if the Driver is stuck in a loop or violating a hard constraint.
- Use "swap_roles" if the Driver is repeatedly failing in its blind spot and YOU should take the wheel while it becomes Navigator.
- Use "escalate_to_user" ONLY when genuine human judgment/ambiguity cannot be resolved by either model.`;

export function extractJsonObject(text) {
  const trimmed = String(text || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`Navigator response did not contain valid JSON: ${trimmed.slice(0, 200)}`);
  }
  return JSON.parse(candidate.slice(start, end + 1));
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

  async evaluate({ reason, digest, pendingGate = null, model = null }) {
    if (!this.config.configured) {
      return {
        skipped: true,
        reason: 'Navigator LLM not configured (set NAVIGATOR_BASE_URL + NAVIGATOR_MODEL, or VENICE_API_KEY / OPENROUTER_API_KEY).',
      };
    }

    // Per-charter model override: strip matching provider prefix (e.g. "venice/z-ai-glm-5-3" -> "z-ai-glm-5-3")
    let targetModel = this.config.model;
    const candidate = model || digest?.navigatorModel;
    if (candidate && typeof candidate === 'string' && candidate !== 'default' && candidate !== 'model-a' && candidate !== 'model-b') {
      const trimmed = candidate.trim();
      const prefix = `${this.config.provider}/`;
      targetModel = this.config.provider !== 'openrouter' && trimmed.startsWith(prefix)
        ? trimmed.slice(prefix.length)
        : trimmed;
    }

    const userPayload = {
      reviewReason: reason,
      charterAndTrajectoryDigest: digest,
      ...(pendingGate ? { pendingIrreversibleActionGate: pendingGate } : {}),
    };

    const headers = { 'Content-Type': 'application/json' };
    if (this.config.apiKey) {
      headers.Authorization = `Bearer ${this.config.apiKey}`;
    }

    const res = await this.fetchImpl(`${this.config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: targetModel,
        temperature: 0.1,
        max_tokens: 512,
        messages: [
          { role: 'system', content: NAVIGATOR_SYSTEM_PROMPT },
          { role: 'user', content: JSON.stringify(userPayload, null, 2) },
        ],
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Navigator LLM HTTP ${res.status}: ${errText.slice(0, 300)}`);
    }

    const body = await res.json();
    const content = body?.choices?.[0]?.message?.content || '';
    const parsed = extractJsonObject(content);
    const validDecisions = new Set([
      'approve_continue',
      'steer',
      'interrupt_and_redirect',
      'swap_roles',
      'escalate_to_user',
    ]);
    if (!validDecisions.has(parsed.decision)) {
      throw new Error(`Navigator returned invalid decision: ${parsed.decision}`);
    }

    return {
      skipped: false,
      decision: parsed.decision,
      note: String(parsed.note || ''),
      newPlan: parsed.newPlan ? String(parsed.newPlan) : null,
      model: this.config.model,
    };
  }
}
