import crypto from 'node:crypto';
import path from 'node:path';
import { AtomicJsonStore } from './store.mjs';

const DEFAULT_CADENCE_STEPS = 6;
const MAX_CONSECUTIVE_ERRORS = 3;
const MAX_SAME_TARGET_REPEATS = 3;

export class PeerCopilotEngine {
  constructor(stateDir, onEvent = () => {}) {
    this.store = new AtomicJsonStore(path.join(stateDir, 'copilot.json'), {
      activeCharterId: null,
      charters: {},
      gates: [],
      verdicts: [],
    });
    this.onEvent = onEvent;
  }

  getState() {
    const active = this.store.data.activeCharterId
      ? this.store.data.charters[this.store.data.activeCharterId] || null
      : null;
    return {
      activeCharter: active,
      charters: Object.values(this.store.data.charters),
      pendingGates: this.store.data.gates.filter((g) => g.status === 'pending'),
      recentVerdicts: this.store.data.verdicts.slice(0, 30),
    };
  }

  createCharter({
    title,
    goal,
    acceptanceCriteria = [],
    constraints = [],
    highRiskActions = ['send_email', 'send_message', 'submit_form', 'http_post', 'http_delete', 'delete_file'],
    driverModel = 'model-a',
    navigatorModel = 'model-b',
    cadenceSteps = DEFAULT_CADENCE_STEPS,
  }) {
    if (!goal) throw new Error('goal is required');
    const id = `ch-${crypto.randomBytes(4).toString('hex')}`;
    const charter = {
      id,
      title: title || goal.slice(0, 72),
      goal,
      acceptanceCriteria: acceptanceCriteria.map((text, idx) => ({
        id: `ac-${idx + 1}`,
        text,
        verified: false,
        evidence: null,
      })),
      constraints,
      highRiskActions,
      driverModel,
      navigatorModel,
      cadenceSteps,
      status: 'active',
      createdAt: new Date().toISOString(),
      stepsSinceLastReview: 0,
      consecutiveErrors: 0,
      swapCount: 0,
      recentSteps: [],
    };

    this.store.data.charters[id] = charter;
    this.store.data.activeCharterId = id;
    this.store.save();
    this.onEvent({ type: 'charter_created', charter });
    return charter;
  }

  _requireCharter(charterId) {
    const id = charterId || this.store.data.activeCharterId;
    const charter = id ? this.store.data.charters[id] : null;
    if (!charter) throw new Error('No active Task Charter found. Create one with charter_create first.');
    return charter;
  }

  /**
   * Domain-agnostic trajectory step tracker (works for coding, browsing, APIs, messaging, research).
   * Returns deterministic zero-token trigger verdict indicating if Navigator review is now required.
   */
  reportStep({ charterId, tool, target = '', summary = '', status = 'ok', isExternalSideEffect = false }) {
    const charter = this._requireCharter(charterId);
    const step = {
      at: new Date().toISOString(),
      driver: charter.driverModel,
      tool,
      target,
      summary: summary.slice(0, 400),
      status,
      isExternalSideEffect,
    };

    charter.recentSteps.push(step);
    if (charter.recentSteps.length > 40) {
      charter.recentSteps = charter.recentSteps.slice(-40);
    }
    charter.stepsSinceLastReview += 1;
    charter.consecutiveErrors = status === 'error' ? charter.consecutiveErrors + 1 : 0;

    // Zero-token heuristic triggers
    const triggers = [];
    if (charter.stepsSinceLastReview >= charter.cadenceSteps) {
      triggers.push(`cadence_reached(${charter.stepsSinceLastReview}_steps)`);
    }
    if (charter.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
      triggers.push(`consecutive_errors(${charter.consecutiveErrors})`);
    }
    if (target) {
      const lastWindow = charter.recentSteps.slice(-6);
      const sameTargetCount = lastWindow.filter((s) => s.tool === tool && s.target === target).length;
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

    this.store.save();
    this.onEvent({ type: 'step_recorded', charterId: charter.id, step, triggers });

    return {
      charterId: charter.id,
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
  requestPreActionGate({ charterId, action, target, payloadPreview, rationale }) {
    const charter = this._requireCharter(charterId);
    const gate = {
      id: `gate-${crypto.randomBytes(4).toString('hex')}`,
      charterId: charter.id,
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
    this.onEvent({ type: 'pre_action_gate_opened', gate });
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
  submitVerdict({ charterId, gateId, decision, note = '', newPlan = null }) {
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

    const charter = this._requireCharter(charterId);
    const record = {
      id: `vrd-${crypto.randomBytes(4).toString('hex')}`,
      charterId: charter.id,
      gateId: gateId || null,
      byNavigator: charter.navigatorModel,
      againstDriver: charter.driverModel,
      decision,
      note,
      newPlan,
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
      charter.consecutiveErrors = 0;
    } else if (decision === 'escalate_to_user') {
      charter.status = 'escalated_to_user';
    }

    this.store.data.verdicts.unshift(record);
    if (this.store.data.verdicts.length > 200) {
      this.store.data.verdicts = this.store.data.verdicts.slice(0, 200);
    }
    this.store.save();
    this.onEvent({ type: 'verdict_submitted', verdict: record, charter });
    return {
      verdict: record,
      currentDriver: charter.driverModel,
      currentNavigator: charter.navigatorModel,
      silentToDriver: decision === 'approve_continue',
    };
  }

  swapRolesManual(charterId, reason = 'Manual swap from dashboard') {
    return this.submitVerdict({ charterId, decision: 'swap_roles', note: reason });
  }

  verifyCriterion({ charterId, criterionId, verified, evidence }) {
    const charter = this._requireCharter(charterId);
    const crit = charter.acceptanceCriteria.find((c) => c.id === criterionId);
    if (!crit) throw new Error(`Criterion not found: ${criterionId}`);
    crit.verified = Boolean(verified);
    crit.evidence = evidence || null;
    this.store.save();
    this.onEvent({ type: 'criterion_updated', charterId: charter.id, criterion: crit });
    return crit;
  }

  evaluatePreExitGate(charterId) {
    const charter = this._requireCharter(charterId);
    const unverified = charter.acceptanceCriteria.filter((c) => !c.verified);
    const pendingGates = this.store.data.gates.filter((g) => g.charterId === charter.id && g.status === 'pending');
    return {
      readyToFinish: unverified.length === 0 && pendingGates.length === 0,
      unverifiedCriteria: unverified,
      pendingGates,
      digestForNavigator: this.buildNavigatorDigest(charter.id),
    };
  }

  buildNavigatorDigest(charterId) {
    const charter = this._requireCharter(charterId);
    return {
      charterId: charter.id,
      title: charter.title,
      goal: charter.goal,
      constraints: charter.constraints,
      acceptanceCriteria: charter.acceptanceCriteria,
      driverModel: charter.driverModel,
      navigatorModel: charter.navigatorModel,
      swapCount: charter.swapCount,
      consecutiveErrors: charter.consecutiveErrors,
      lastSteps: charter.recentSteps.slice(-10),
    };
  }
}
