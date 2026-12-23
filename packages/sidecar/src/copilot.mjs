import crypto from 'node:crypto';
import path from 'node:path';
import { AtomicJsonStore } from './store.mjs';

const DEFAULT_CADENCE_STEPS = 12;
const MIN_CADENCE_STEPS = 3;
const MAX_CADENCE_STEPS = 50;
const MAX_CONSECUTIVE_ERRORS = 3;
const MAX_SAME_TARGET_REPEATS = 3;

function clampCadence(val, fallback = DEFAULT_CADENCE_STEPS) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.max(1, Math.min(MAX_CADENCE_STEPS, Math.floor(n)));
}

export class PeerCopilotEngine {
  constructor(stateDir, onEvent = () => {}) {
    this.store = new AtomicJsonStore(path.join(stateDir, 'copilot.json'), {
      activeCharterId: null,
      preferredNavigatorModel: null,
      preferredCadenceSteps: DEFAULT_CADENCE_STEPS,
      chartersBySession: {},
      charters: {},
      gates: [],
      verdicts: [],
    });
    if (!this.store.data.chartersBySession) {
      this.store.data.chartersBySession = {};
    }
    this.onEvent = onEvent;
  }

  getPreferredNavigatorModel() {
    return this.store.data.preferredNavigatorModel || null;
  }

  setPreferredNavigatorModel(model) {
    if (!model) return null;
    this.store.data.preferredNavigatorModel = String(model);
    this.store.save();
    return this.store.data.preferredNavigatorModel;
  }

  getPreferredCadenceSteps() {
    return clampCadence(this.store.data.preferredCadenceSteps, DEFAULT_CADENCE_STEPS);
  }

  setPreferredCadenceSteps(steps) {
    const n = Number(steps);
    if (!Number.isFinite(n) || n < 1) return this.getPreferredCadenceSteps();
    const clamped = Math.max(MIN_CADENCE_STEPS, Math.min(MAX_CADENCE_STEPS, Math.floor(n)));
    this.store.data.preferredCadenceSteps = clamped;
    this.store.save();
    return clamped;
  }

  getCharterForSession(sessionId) {
    if (!sessionId) {
      return this.store.data.activeCharterId
        ? this.store.data.charters[this.store.data.activeCharterId] || null
        : null;
    }
    const cid = this.store.data.chartersBySession[sessionId];
    if (cid && this.store.data.charters[cid]) {
      return this.store.data.charters[cid];
    }
    // Fallback scan if charter was created with sessionId directly
    const found = Object.values(this.store.data.charters)
      .filter((c) => c.sessionId === sessionId && c.status !== 'completed')
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
    return found || null;
  }

  getBadgesBySession() {
    const out = {};
    for (const c of Object.values(this.store.data.charters)) {
      if (!c.sessionId || c.status === 'completed') continue;
      const pendingGates = this.store.data.gates.filter(
        (g) => g.charterId === c.id && g.status === 'pending'
      ).length;
      out[c.sessionId] = {
        charterId: c.id,
        hasCharter: true,
        status: c.status,
        driverModel: c.driverModel,
        navigatorModel: c.navigatorModel,
        pendingGates,
        swapCount: c.swapCount,
      };
    }
    return out;
  }

  getState({ sessionId = null, verdictLimit = 30 } = {}) {
    const safeLimit = Math.max(1, Math.min(200, Number.isFinite(Number(verdictLimit)) ? Math.floor(Number(verdictLimit)) : 30));
    if (sessionId) {
      const active = this.getCharterForSession(sessionId);
      const activeId = active && active.status !== 'completed' ? active.id : null;
      const sessionCharterIds = new Set(
        Object.values(this.store.data.charters)
          .filter((c) => c.sessionId === sessionId)
          .map((c) => c.id)
      );
      const allSessionVerdicts = this.store.data.verdicts.filter(
        (v) => v.sessionId === sessionId || sessionCharterIds.has(v.charterId)
      );
      return {
        sessionId,
        activeCharter: activeId ? active : null,
        charters: Object.values(this.store.data.charters).filter((c) => c.sessionId === sessionId),
        pendingGates: this.store.data.gates.filter(
          (g) => g.status === 'pending' && activeId && g.charterId === activeId
        ),
        recentVerdicts: allSessionVerdicts.slice(0, safeLimit),
        totalVerdicts: allSessionVerdicts.length,
        preferredCadenceSteps: this.getPreferredCadenceSteps(),
      };
    }

    const active = this.store.data.activeCharterId
      ? this.store.data.charters[this.store.data.activeCharterId] || null
      : null;
    return {
      sessionId: null,
      activeCharter: active && active.status !== 'completed' ? active : null,
      charters: Object.values(this.store.data.charters),
      pendingGates: this.store.data.gates.filter((g) => g.status === 'pending'),
      recentVerdicts: this.store.data.verdicts.slice(0, safeLimit),
      totalVerdicts: this.store.data.verdicts.length,
      preferredCadenceSteps: this.getPreferredCadenceSteps(),
    };
  }

  createCharter({
    sessionId = null,
    workspaceId = null,
    workspacePath = null,
    title,
    goal,
    acceptanceCriteria = [],
    constraints = [],
    highRiskActions = ['send_email', 'send_message', 'submit_form', 'http_post', 'http_delete', 'delete_file'],
    driverModel = 'model-a',
    navigatorModel = 'model-b',
    cadenceSteps = null,
  }) {
    if (!goal) throw new Error('goal is required');
    // Auto-complete any previous active charter for the same sessionId & cancel its stale pending gates
    if (sessionId) {
      for (const prev of Object.values(this.store.data.charters)) {
        if (prev.sessionId === sessionId && prev.status !== 'completed') {
          prev.status = 'completed';
          for (const g of this.store.data.gates) {
            if (g.charterId === prev.id && g.status === 'pending') {
              g.status = 'cancelled';
              g.decisionNote = 'Superseded by new Task Charter';
              g.resolvedAt = new Date().toISOString();
            }
          }
        }
      }
    }

    const id = `ch-${crypto.randomBytes(4).toString('hex')}`;
    const safeCriteria = Array.isArray(acceptanceCriteria) ? acceptanceCriteria.map((s) => String(s)) : [];
    const safeConstraints = Array.isArray(constraints) ? constraints.map((s) => String(s)) : [];
    const charter = {
      id,
      sessionId: sessionId || null,
      workspaceId: workspaceId || null,
      workspacePath: workspacePath || null,
      title: String(title || String(goal).slice(0, 72)),
      goal: String(goal),
      acceptanceCriteria: safeCriteria.map((text, idx) => ({
        id: `ac-${idx + 1}`,
        text,
        verified: false,
        evidence: null,
      })),
      constraints: safeConstraints,
      highRiskActions,
      driverModel,
      navigatorModel,
      cadenceSteps: clampCadence(cadenceSteps, this.getPreferredCadenceSteps()),
      status: 'active',
      createdAt: new Date().toISOString(),
      stepsSinceLastReview: 0,
      stepsSinceLastSwap: 0,
      consecutiveErrors: 0,
      consecutiveInterventions: 0,
      swapCount: 0,
      lastSwapAt: null,
      recentSteps: [],
    };

    this.store.data.charters[id] = charter;
    if (sessionId) {
      this.store.data.chartersBySession[sessionId] = id;
    }
    if (navigatorModel && navigatorModel !== 'model-b') {
      this.store.data.preferredNavigatorModel = String(navigatorModel);
    }
    this.store.data.activeCharterId = id;
    this.store.save();
    this.onEvent({ type: 'charter_created', charter, sessionId: charter.sessionId });
    return charter;
  }

  updateCharter({
    charterId = null,
    sessionId = null,
    title,
    goal,
    acceptanceCriteria,
    constraints,
    driverModel,
    navigatorModel,
    cadenceSteps,
  }) {
    const charter = this._requireCharter(charterId, sessionId);
    if (title) charter.title = String(title);
    if (goal) charter.goal = String(goal);
    if (Array.isArray(acceptanceCriteria)) {
      const prevByText = new Map(
        (charter.acceptanceCriteria || []).map((c) => [String(c.text || '').trim(), c])
      );
      charter.acceptanceCriteria = acceptanceCriteria.map((item, idx) => {
        if (typeof item === 'string') {
          const prev = prevByText.get(item.trim());
          return {
            id: prev?.id || `ac-${idx + 1}`,
            text: item,
            verified: Boolean(prev?.verified),
            evidence: prev?.evidence || null,
          };
        }
        const txt = String(item.text || '');
        const prev = prevByText.get(txt.trim());
        return {
          id: item.id || prev?.id || `ac-${idx + 1}`,
          text: txt,
          verified: item.verified !== undefined ? Boolean(item.verified) : Boolean(prev?.verified),
          evidence: item.evidence !== undefined ? item.evidence : (prev?.evidence || null),
        };
      });
    }
    if (Array.isArray(constraints)) {
      charter.constraints = constraints.map((s) => String(s));
    }
    if (driverModel) charter.driverModel = String(driverModel);
    if (navigatorModel) {
      charter.navigatorModel = String(navigatorModel);
      this.store.data.preferredNavigatorModel = String(navigatorModel);
    }
    if (cadenceSteps !== undefined && Number.isFinite(Number(cadenceSteps)) && Number(cadenceSteps) >= 1) {
      const nextCadence = clampCadence(cadenceSteps, this.getPreferredCadenceSteps());
      charter.cadenceSteps = nextCadence;
      if (nextCadence >= MIN_CADENCE_STEPS) {
        this.store.data.preferredCadenceSteps = nextCadence;
      }
    }
    this.store.save();
    this.onEvent({ type: 'charter_updated', charter, sessionId: charter.sessionId });
    return charter;
  }

  closeCharter({ charterId = null, sessionId = null }) {
    const charter = this._requireCharter(charterId, sessionId);
    charter.status = 'completed';
    for (const g of this.store.data.gates) {
      if (g.charterId === charter.id && g.status === 'pending') {
        g.status = 'cancelled';
        g.decisionNote = 'Charter closed';
        g.resolvedAt = new Date().toISOString();
      }
    }
    if (charter.sessionId && this.store.data.chartersBySession[charter.sessionId] === charter.id) {
      delete this.store.data.chartersBySession[charter.sessionId];
    }
    if (this.store.data.activeCharterId === charter.id) {
      this.store.data.activeCharterId = null;
    }
    this.store.save();
    this.onEvent({ type: 'charter_closed', charterId: charter.id, sessionId: charter.sessionId });
    return charter;
  }

  _requireCharter(charterId, sessionId = null, { allowCompleted = false } = {}) {
    let charter = charterId ? this.store.data.charters[charterId] : null;
    if (!charter && sessionId) {
      charter = this.getCharterForSession(sessionId);
    }
    if (!charter && !sessionId && this.store.data.activeCharterId) {
      charter = this.store.data.charters[this.store.data.activeCharterId] || null;
    }
    if (!charter || (!allowCompleted && charter.status === 'completed')) {
      throw new Error(
        sessionId
          ? `No active Task Charter for session '${sessionId}'. Create one first.`
          : 'No active Task Charter found. Create one with charter_create first.'
      );
    }
    return charter;
  }

  /**
   * Domain-agnostic trajectory step tracker (works for coding, browsing, APIs, messaging, research).
   * Returns deterministic zero-token trigger verdict indicating if Navigator review is now required.
   */
  reportStep({ charterId, sessionId = null, tool, target = '', summary = '', status = 'ok', isExternalSideEffect = false }) {
    const charter = this._requireCharter(charterId, sessionId);
    const currentEpoch = charter.swapCount || 0;
    const step = {
      at: new Date().toISOString(),
      driver: charter.driverModel,
      swapEpoch: currentEpoch,
      tool: String(tool || 'tool'),
      target: String(target || ''),
      summary: String(summary || '').slice(0, 400),
      status,
      isExternalSideEffect,
    };

    charter.recentSteps.push(step);
    if (charter.recentSteps.length > 40) {
      charter.recentSteps = charter.recentSteps.slice(-40);
    }
    charter.stepsSinceLastReview += 1;
    charter.stepsSinceLastSwap = (charter.stepsSinceLastSwap || 0) + 1;
    charter.consecutiveErrors = status === 'error' ? charter.consecutiveErrors + 1 : 0;

    // Zero-token heuristic triggers (isolated to current swapEpoch + post-review window so steers never spam back-to-back!)
    const triggers = [];
    if (charter.stepsSinceLastReview >= charter.cadenceSteps) {
      triggers.push(`cadence_reached(${charter.stepsSinceLastReview}_steps)`);
    }
    if (charter.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS && charter.stepsSinceLastReview >= 2) {
      triggers.push(`consecutive_errors(${charter.consecutiveErrors})`);
    }
    if (target && charter.stepsSinceLastReview >= MAX_SAME_TARGET_REPEATS) {
      const currentEpochSteps = charter.recentSteps.filter((s) => (s.swapEpoch ?? 0) === currentEpoch);
      const sinceReviewWindow = currentEpochSteps.slice(-Math.min(6, charter.stepsSinceLastReview));
      const sameTargetCount = sinceReviewWindow.filter((s) => s.tool === tool && s.target === target).length;
      if (sameTargetCount >= MAX_SAME_TARGET_REPEATS) {
        triggers.push(`repeated_target_loop(${tool}:${target} x${sameTargetCount})`);
      }
    }
    if (status === 'resource_killed') {
      triggers.push('rguard_resource_killed');
    }
    if (isExternalSideEffect) {
      triggers.push('external_side_effect_recorded');
    }
    if (triggers.length > 0 && (charter.consecutiveInterventions || 0) >= 2) {
      triggers.push(`driver_ignored_prior_interventions(${charter.consecutiveInterventions}_consecutive)`);
    }

    this.store.save();
    this.onEvent({ type: 'step_recorded', charterId: charter.id, sessionId: charter.sessionId, step, triggers });

    return {
      charterId: charter.id,
      sessionId: charter.sessionId,
      driver: charter.driverModel,
      navigator: charter.navigatorModel,
      needsNavigatorReview: triggers.length > 0,
      triggers,
      digestForNavigator: triggers.length > 0 ? this.buildNavigatorDigest(charter.id) : null,
    };
  }

  /**
   * Pre-Action Gate for irreversible external actions (sending messages/emails, submitting forms, mutating APIs, deletes).
   */
  requestPreActionGate({ charterId, sessionId = null, action, target, payloadPreview, rationale }) {
    const charter = this._requireCharter(charterId, sessionId);
    const gate = {
      id: `gate-${crypto.randomBytes(4).toString('hex')}`,
      charterId: charter.id,
      sessionId: charter.sessionId || sessionId || null,
      driver: charter.driverModel,
      navigator: charter.navigatorModel,
      action,
      target,
      payloadPreview: String(payloadPreview || '').slice(0, 1000),
      rationale: String(rationale || ''),
      status: 'pending',
      decisionNote: null,
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    };
    this.store.data.gates.unshift(gate);
    this.store.save();
    this.onEvent({ type: 'pre_action_gate_opened', gate, sessionId: gate.sessionId });
    return {
      gate,
      charterSummary: {
        goal: charter.goal,
        constraints: charter.constraints,
      },
    };
  }

  /**
   * Symmetrical Navigator verdict:
   * approve_continue | steer | interrupt_and_redirect | swap_roles | escalate_to_user
   */
  submitVerdict({ charterId, sessionId = null, gateId, decision, note = '', newPlan = null, skipBridge = false }) {
    const allowed = new Set([
      'approve_continue',
      'steer',
      'interrupt_and_redirect',
      'swap_roles',
      'escalate_to_user',
    ]);
    if (!allowed.has(decision)) {
      throw new Error(`Invalid decision '${decision}'. Allowed: ${[...allowed].join(', ')}`);
    }

    // If gateId is given without charterId, look up the gate's charter automatically!
    let resolvedCharterId = charterId;
    if (!resolvedCharterId && gateId) {
      const gate = this.store.data.gates.find((g) => g.id === gateId);
      if (gate) resolvedCharterId = gate.charterId;
    }

    const charter = this._requireCharter(resolvedCharterId, sessionId);
    const record = {
      id: `vrd-${crypto.randomBytes(4).toString('hex')}`,
      charterId: charter.id,
      sessionId: charter.sessionId || sessionId || null,
      gateId: gateId || null,
      byNavigator: charter.navigatorModel,
      againstDriver: charter.driverModel,
      decision,
      note,
      newPlan,
      swapEpoch: decision === 'swap_roles' ? (charter.swapCount || 0) + 1 : (charter.swapCount || 0),
      at: new Date().toISOString(),
    };

    charter.stepsSinceLastReview = 0;

    if (gateId) {
      const gate = this.store.data.gates.find((g) => g.id === gateId);
      if (gate) {
        gate.status = decision === 'approve_continue' ? 'approved' : 'blocked';
        gate.decisionNote = note;
        gate.resolvedAt = record.at;
      }
    }

    if (decision === 'swap_roles') {
      const prevDriver = charter.driverModel;
      charter.driverModel = charter.navigatorModel;
      charter.navigatorModel = prevDriver;
      charter.swapCount += 1;
      charter.lastSwapAt = record.at;
      charter.stepsSinceLastSwap = 0;
      charter.consecutiveErrors = 0;
      charter.consecutiveInterventions = 0;
    } else if (decision === 'approve_continue') {
      charter.consecutiveInterventions = 0;
    } else if (decision === 'steer' || decision === 'interrupt_and_redirect') {
      charter.consecutiveInterventions = (charter.consecutiveInterventions || 0) + 1;
    } else if (decision === 'escalate_to_user') {
      charter.status = 'escalated_to_user';
    }

    this.store.data.verdicts.unshift(record);
    if (this.store.data.verdicts.length > 200) {
      this.store.data.verdicts = this.store.data.verdicts.slice(0, 200);
    }
    this.store.save();
    this.onEvent({ type: 'verdict_submitted', verdict: record, charter, sessionId: charter.sessionId, skipBridge });
    return {
      verdict: record,
      currentDriver: charter.driverModel,
      currentNavigator: charter.navigatorModel,
      silentToDriver: decision === 'approve_continue',
    };
  }

  swapRolesManual(charterId = null, reason = 'Manual swap from Copilot panel', sessionId = null) {
    return this.submitVerdict({ charterId, sessionId, decision: 'swap_roles', note: reason });
  }

  verifyCriterion({ charterId = null, sessionId = null, criterionId, verified, evidence }) {
    const charter = this._requireCharter(charterId, sessionId);
    const crit = charter.acceptanceCriteria.find((c) => c.id === criterionId);
    if (!crit) throw new Error(`Criterion not found: ${criterionId}`);
    crit.verified = Boolean(verified);
    crit.evidence = evidence || null;
    this.store.save();
    this.onEvent({ type: 'criterion_updated', charterId: charter.id, sessionId: charter.sessionId, criterion: crit });
    return crit;
  }

  evaluatePreExitGate(charterId = null, sessionId = null) {
    const charter = this._requireCharter(charterId, sessionId);
    const unverified = charter.acceptanceCriteria.filter((c) => !c.verified);
    const pendingGates = this.store.data.gates.filter((g) => g.charterId === charter.id && g.status === 'pending');
    return {
      // Autonomous peer mode: never deadlock completion on stale offline gates that have no human approval UI.
      readyToFinish: unverified.length === 0,
      unverifiedCriteria: unverified,
      pendingGates,
      digestForNavigator: this.buildNavigatorDigest(charter.id),
    };
  }

  buildNavigatorDigest(charterId = null, sessionId = null) {
    const charter = this._requireCharter(charterId, sessionId);
    const currentEpoch = charter.swapCount || 0;
    const currentDriverSteps = charter.recentSteps
      .filter((s) => (s.swapEpoch ?? 0) === currentEpoch)
      .slice(-10);
    const preSwapContextSteps = currentEpoch > 0
      ? charter.recentSteps
          .filter((s) => (s.swapEpoch ?? 0) < currentEpoch)
          .slice(-3)
      : [];
    const recentVerdicts = this.store.data.verdicts
      .filter((v) => v.charterId === charter.id)
      .slice(0, 6)
      .reverse()
      .map((v) => ({
        at: v.at,
        byNavigator: v.byNavigator,
        againstDriver: v.againstDriver,
        decision: v.decision,
        note: String(v.note || '').slice(0, 260),
        newPlan: v.newPlan ? String(v.newPlan).slice(0, 200) : null,
        fromBeforeLastSwap: currentEpoch > 0 && (v.swapEpoch ?? 0) < currentEpoch,
        isLastSwapEvent: currentEpoch > 0 && v.decision === 'swap_roles' && v.swapEpoch === currentEpoch,
      }));
    return {
      charterId: charter.id,
      sessionId: charter.sessionId,
      title: charter.title,
      goal: charter.goal,
      constraints: charter.constraints,
      acceptanceCriteria: charter.acceptanceCriteria,
      driverModel: charter.driverModel,
      navigatorModel: charter.navigatorModel,
      stepsSinceLastReview: charter.stepsSinceLastReview,
      stepsSinceLastSwap: charter.stepsSinceLastSwap || 0,
      lastSwapAt: charter.lastSwapAt || null,
      consecutiveErrors: charter.consecutiveErrors,
      consecutiveInterventions: charter.consecutiveInterventions || 0,
      swapCount: currentEpoch,
      recentVerdicts,
      currentDriverSteps,
      ...(preSwapContextSteps.length > 0 ? { preSwapContextSteps } : {}),
      // Legacy alias kept strictly scoped to currentDriverSteps so Navigator never blames the new Driver for pre-swap steps!
      recentSteps: currentDriverSteps,
    };
  }
}
