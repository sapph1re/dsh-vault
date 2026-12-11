window.__ModuleLoader__.load({
  id: '@dsh-vault/dsh-plugin',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useMemo, useRef } = React;

    const TAB_ID = 'dsh-vault-copilot';
    const TAB_KIND = 'dsh-vault-copilot';
    const NS = 'dshVaultCopilot';
    const API_BASE = '/dsh-vault-api';
    const STYLE_EL_ID = 'dsh-vault-plugin-styles';

    const DICT_EN = {
      'tab.title': 'Copilot',
      'guide.title': 'Copilot & Guard',
      'guide.description': 'Driver↔Nav, Nested Tree, Wakeups & Guard',
      'shortcut.noSession': 'Open a session first',
      'header.tooltip': 'Open Copilot & Resource Guard panel for this session',
    };

    const DICT_RU = {
      'tab.title': 'Copilot',
      'guide.title': 'Copilot и Защита',
      'guide.description': 'Парный режим, дерево сессий, wakeups и RAM Guard',
      'shortcut.noSession': 'Сначала откройте сессию',
      'header.tooltip': 'Открыть панель Copilot и защиты ресурсов для этой сессии',
    };

    // ── Hexagonal DSH Vault SVG Icon (inherits currentColor) ─────────────────
    function HexIcon({ size = 14, active = false }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          'aria-hidden': true,
          style: { display: 'block', flexShrink: 0 },
        },
        h('path', {
          d: 'M12 2L20.5 6.9V17.1L12 22L3.5 17.1V6.9L12 2Z',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinejoin: 'round',
        }),
        h('circle', {
          cx: 12,
          cy: 10.2,
          r: 2.3,
          fill: active ? 'currentColor' : 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
        }),
        h('path', {
          d: 'M10.4 14.5L12 17.5L13.6 14.5',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        })
      );
    }

    function GuideArtwork() {
      return h(
        'svg',
        { width: 32, height: 32, viewBox: '0 0 64 64', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M32 6L54 18.7V45.3L32 58L10 45.3V18.7L32 6Z',
          stroke: 'currentColor',
          strokeWidth: 2.6,
          strokeLinejoin: 'round',
          opacity: 0.9,
        }),
        h('circle', { cx: 32, cy: 26, r: 6.5, stroke: '#0284c7', strokeWidth: 2.6 }),
        h('path', {
          d: 'M27.5 37L32 45.5L36.5 37',
          stroke: '#0d9488',
          strokeWidth: 2.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        })
      );
    }

    // ── Single Head-Injected CSS (high contrast in BOTH Light & Dark themes!) ──
    const GLOBAL_CSS = `
.dshv-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  color: var(--dsw-alias-label-primary, #1f2937);
  font-family: var(--dsw-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
  font-size: 12.5px;
  line-height: 1.42;
  background: var(--dsw-alias-bg-layer-1, transparent);
}
.dshv-topbar {
  padding: 8px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}
.dshv-ctx { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.dshv-ctx-title {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dshv-ctx-sub {
  font-size: 10.5px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dshv-tabs {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
  flex-shrink: 0;
}
.dshv-tab {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280);
  border-radius: var(--dsw-radius-sm, 6px);
  padding: 5px 4px;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 0;
  white-space: nowrap;
  transition: background 0.12s, color 0.12s;
}
.dshv-tab:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1));
  color: var(--dsw-alias-label-primary, inherit);
}
.dshv-tab[data-active="true"] {
  background: var(--dsw-alias-bg-layer-2, rgba(37,99,235,0.1));
  border-color: var(--dsw-alias-border-selected, rgba(37,99,235,0.45));
  color: var(--dsw-alias-label-primary, inherit);
  font-weight: 600;
}
.dshv-count {
  font-size: 10px;
  font-weight: 700;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(2,132,199,0.18);
  color: #0284c7;
}
.dshv-count.warn { background: rgba(217,119,6,0.2); color: #d97706; }
.dshv-body {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dshv-card {
  background: var(--dsw-alias-settings-card-fill, rgba(128,128,128,0.05));
  border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, rgba(128,128,128,0.22)));
  border-radius: var(--dsw-radius-md, 9px);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.dshv-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.dshv-card-title {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--dsw-alias-label-secondary, #6b7280);
}
.dshv-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: rgba(100,116,139,0.16);
  color: var(--dsw-alias-label-secondary, #475569);
  flex-shrink: 0;
}
.dshv-pill.ok { background: rgba(22,163,74,0.16); color: #16a34a; }
.dshv-pill.warn { background: rgba(217,119,6,0.18); color: #d97706; }
.dshv-pill.danger { background: rgba(220,38,38,0.16); color: #dc2626; }
.dshv-pill.info { background: rgba(2,132,199,0.16); color: #0284c7; }
.dshv-btn {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08));
  color: var(--dsw-alias-label-primary, #1f2937);
  border-radius: var(--dsw-radius-sm, 6px);
  padding: 5px 9px;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  white-space: nowrap;
}
.dshv-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.16));
}
.dshv-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.dshv-btn.primary {
  background: linear-gradient(135deg, #2563eb, #0891b2);
  border-color: transparent;
  color: #ffffff;
  font-weight: 600;
}
.dshv-btn.primary:hover:not(:disabled) { filter: brightness(1.06); }
.dshv-btn.primary:disabled { opacity: 0.55; }
.dshv-btn.danger {
  background: rgba(220,38,38,0.12);
  border-color: rgba(220,38,38,0.38);
  color: #dc2626;
}
.dshv-btn.sm { padding: 3px 8px; font-size: 11px; }
.dshv-input, .dshv-select, .dshv-textarea {
  width: 100%;
  box-sizing: border-box;
  background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.06));
  color: var(--dsw-alias-label-primary, inherit);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  border-radius: var(--dsw-radius-sm, 6px);
  padding: 6px 8px;
  font-size: 12px;
  font-family: inherit;
  outline: none;
}
.dshv-input:focus, .dshv-select:focus, .dshv-textarea:focus {
  border-color: var(--dsw-alias-border-selected, #2563eb);
}
.dshv-select {
  height: 30px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dshv-textarea { resize: vertical; min-height: 48px; }
.dshv-label {
  display: block;
  font-size: 11px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary, #6b7280);
  margin-bottom: 3px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dshv-roles {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  gap: 6px;
  align-items: center;
}
.dshv-role-box {
  background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.06));
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
  border-radius: 7px;
  padding: 7px 8px;
  min-width: 0;
}
.dshv-role-k {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--dsw-alias-label-tertiary, #6b7280);
}
.dshv-role-v {
  font-size: 11.5px;
  font-weight: 600;
  font-family: var(--dsh-font-family-code, ui-monospace, monospace);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-top: 2px;
}
.dshv-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.14));
  min-width: 0;
}
.dshv-row:last-child { border-bottom: none; padding-bottom: 0; }
.dshv-muted { color: var(--dsw-alias-label-tertiary, #6b7280); font-size: 11px; }
.dshv-mono { font-family: var(--dsh-font-family-code, ui-monospace, monospace); font-size: 11px; word-break: break-word; }
.dshv-bar-track {
  height: 6px;
  border-radius: 999px;
  background: rgba(128,128,128,0.2);
  overflow: hidden;
}
.dshv-bar-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 0.25s ease;
}
.dshv-banner {
  padding: 7px 9px;
  border-radius: 7px;
  font-size: 11.5px;
  line-height: 1.38;
  color: var(--dsw-alias-label-primary, #1f2937);
  border: 1px solid rgba(128,128,128,0.24);
  border-left-width: 3px;
  background: rgba(128,128,128,0.08);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
}
.dshv-banner.ok { border-color: rgba(22,163,74,0.35); border-left-color: #16a34a; background: rgba(22,163,74,0.10); }
.dshv-banner.warn { border-color: rgba(217,119,6,0.40); border-left-color: #d97706; background: rgba(217,119,6,0.12); }
.dshv-banner.danger { border-color: rgba(220,38,38,0.40); border-left-color: #dc2626; background: rgba(220,38,38,0.11); }
.dshv-banner-x {
  appearance: none;
  border: none;
  background: transparent;
  color: inherit;
  opacity: 0.6;
  cursor: pointer;
  padding: 0 2px;
  font-size: 13px;
  line-height: 1;
}
.dshv-banner-x:hover { opacity: 1; }
.dshv-tree-node {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 7px;
  border-radius: 7px;
  border: 1px solid transparent;
  cursor: pointer;
  min-width: 0;
}
.dshv-tree-node:hover, .dshv-tree-node:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1));
  outline: none;
}
.dshv-tree-node[data-current="true"] {
  background: rgba(2,132,199,0.11);
  border-color: rgba(2,132,199,0.35);
}
.dshv-hdr-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280);
  border-radius: var(--dsw-radius-sm, 6px);
  padding: 4px 7px;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
}
.dshv-hdr-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1));
  color: var(--dsw-alias-label-primary, inherit);
}
.dshv-hdr-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #16a34a;
  flex-shrink: 0;
}
.dshv-hdr-dot.warn { background: #d97706; }
.dshv-tab-title {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  max-width: 100%;
  padding-right: 4px;
  overflow: hidden;
}
.dshv-tab-title-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dshv-row-mark {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 10px;
  font-weight: 700;
  color: #0284c7;
  margin-right: 2px;
  flex-shrink: 0;
}
.dshv-row-mark.warn { color: #d97706; }
`;

    // ── Shared Live Event Hub (debounced, diffed, single EventSource) ────────
    function createVaultClientHub() {
      let badges = {};
      let badgesJson = '{}';
      let sidecarOnline = false;
      let badgeVersion = 0;
      let stateVersion = 0;
      const badgeListeners = new Set();
      const stateListeners = new Set();
      let es = null;
      let reconnectTimer = null;
      let debounceTimer = null;
      let pollTimer = null;
      let disposed = false;

      const emitBadges = () => {
        badgeVersion += 1;
        for (const fn of badgeListeners) { try { fn(badgeVersion); } catch {} }
      };
      const emitState = () => {
        stateVersion += 1;
        for (const fn of stateListeners) { try { fn(stateVersion); } catch {} }
      };

      const fetchBadges = async (forceStateEmit = false) => {
        if (disposed) return;
        try {
          const r = await fetch(`${API_BASE}/badges`, { credentials: 'same-origin' });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const data = await r.json();
          const nextOnline = Boolean(data.sidecarOnline);
          const nextBadges = data.badges || {};
          const nextJson = JSON.stringify(nextBadges);
          const changed = nextJson !== badgesJson || nextOnline !== sidecarOnline;
          badges = nextBadges;
          badgesJson = nextJson;
          sidecarOnline = nextOnline;
          if (changed) emitBadges();
          if (forceStateEmit || changed) emitState();
        } catch {
          if (sidecarOnline) {
            sidecarOnline = false;
            emitBadges();
            emitState();
          }
        }
      };

      const scheduleRefresh = (needsBadges) => {
        if (disposed) return;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          if (needsBadges) fetchBadges(true);
          else emitState();
        }, 200);
      };

      const connectSse = () => {
        if (disposed || typeof EventSource === 'undefined') return;
        try {
          es = new EventSource(`${API_BASE}/events`);
          es.onopen = () => {
            if (!sidecarOnline) {
              sidecarOnline = true;
              emitBadges();
            }
            fetchBadges(true);
          };
          es.onmessage = (ev) => {
            let parsed = null;
            try { parsed = JSON.parse(ev.data); } catch {}
            // Watchdog ticks only update Guard tab state, NOT left-sidebar session badges!
            const isWatchdogOnly = parsed?.type === 'rguard_watchdog';
            scheduleRefresh(!isWatchdogOnly);
          };
          es.onerror = () => {
            try { es.close(); } catch {}
            es = null;
            if (!disposed) {
              clearTimeout(reconnectTimer);
              reconnectTimer = setTimeout(connectSse, 4000);
            }
          };
        } catch {}
      };

      fetchBadges(false);
      connectSse();
      pollTimer = setInterval(() => fetchBadges(false), 15000);

      return {
        getBadges: () => badges,
        isOnline: () => sidecarOnline,
        refresh: () => fetchBadges(true),
        subscribeBadges(fn) {
          badgeListeners.add(fn);
          return () => badgeListeners.delete(fn);
        },
        subscribeState(fn) {
          stateListeners.add(fn);
          return () => stateListeners.delete(fn);
        },
        dispose() {
          disposed = true;
          clearTimeout(reconnectTimer);
          clearTimeout(debounceTimer);
          clearInterval(pollTimer);
          try { es?.close(); } catch {}
          badgeListeners.clear();
          stateListeners.clear();
        },
      };
    }

    async function apiJson(path, { method = 'GET', body = null, signal = undefined } = {}) {
      const init = { method, credentials: 'same-origin', headers: {}, signal };
      if (body !== null) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const res = await fetch(`${API_BASE}${path}`, init);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    }

    function formatCountdown(iso) {
      if (!iso) return '';
      const diff = Math.round((Date.parse(iso) - Date.now()) / 1000);
      if (diff <= 0) return 'due now';
      if (diff < 60) return `in ${diff}s`;
      const m = Math.floor(diff / 60);
      const s = diff % 60;
      return `in ${m}m ${s}s`;
    }

    function matchModelKey(raw, models) {
      if (!raw || !models.length) return '';
      const exact = models.find((m) => m.key === raw || m.model === raw);
      return exact ? exact.key : '';
    }

    // ── Main Per-Session Right Sidebar Panel ─────────────────────────────────
    function CopilotSidebarBody({ sessionId, useSessions, ctx, hub }) {
      const sessionSummary = useSessions((s) => (sessionId ? s.byId?.[sessionId] : undefined));
      const [subTab, setSubTab] = useState('pair');
      const [state, setState] = useState(null);
      const [loading, setLoading] = useState(true);
      const [busyKey, setBusyKey] = useState(null);
      const [banner, setBanner] = useState(null); // { tone: 'ok'|'warn'|'danger'|'info', text }
      const [showAllWakeups, setShowAllWakeups] = useState(false);
      const [wsVersion, setWsVersion] = useState(0);
      const [, setTick] = useState(0);

      // Pair create form state
      const [goal, setGoal] = useState('');
      const [criteriaText, setCriteriaText] = useState('');
      const [constraintsText, setConstraintsText] = useState('');
      const [driverModel, setDriverModel] = useState('');
      const [navigatorModel, setNavigatorModel] = useState('');
      const [cadenceSteps, setCadenceSteps] = useState('6');

      // Active charter inline controls
      const [showEditModels, setShowEditModels] = useState(false);
      const [editDriver, setEditDriver] = useState('');
      const [editNav, setEditNav] = useState('');
      const [editCadence, setEditCadence] = useState('6');
      const [showManualSteer, setShowManualSteer] = useState(false);
      const [steerDecision, setSteerDecision] = useState('steer');
      const [steerNote, setSteerNote] = useState('');

      // Spawn child form state
      const [showSpawnForm, setShowSpawnForm] = useState(false);
      const [childTitle, setChildTitle] = useState('');
      const [childGoal, setChildGoal] = useState('');
      const [childRole, setChildRole] = useState('worker');
      const [childModel, setChildModel] = useState('default');
      const [childRunNow, setChildRunNow] = useState(true);
      const [msgTargetId, setMsgTargetId] = useState(null);
      const [msgDraft, setMsgDraft] = useState('');

      // Wakeup form state
      const [wkKind, setWkKind] = useState('timer');
      const [wkDelay, setWkDelay] = useState('120');
      const [wkPid, setWkPid] = useState('');
      const [wkPath, setWkPath] = useState('');
      const [wkPrompt, setWkPrompt] = useState('');

      // Race-condition guards for rapid session switching
      const sessionIdRef = useRef(sessionId);
      sessionIdRef.current = sessionId;
      const reqSeqRef = useRef(0);
      const abortRef = useRef(null);

      // Subscribe reactively to workspaces list so workspaceId updates as soon as hydrated
      useEffect(() => {
        const sub = ctx.workspaces?.list?.subscribe?.(() => setWsVersion((v) => v + 1));
        return typeof sub === 'function' ? sub : undefined;
      }, [ctx]);

      const workspaceInfo = useMemo(() => {
        try {
          const wsList = ctx.workspaces?.list?.getSnapshot?.()?.items || [];
          const found = wsList.find((w) => Array.isArray(w.sessionIds) && w.sessionIds.includes(sessionId));
          if (found) return { id: found.workspaceId, title: found.title, path: found.path };
        } catch {}
        const cleanCwd = sessionSummary?.cwd ? String(sessionSummary.cwd).replace(/\/+$/, '') : '';
        return {
          id: null,
          title: cleanCwd ? cleanCwd.split('/').pop() : 'Workspace',
          path: cleanCwd || null,
        };
      }, [ctx, sessionId, sessionSummary?.cwd, wsVersion]);

      const loadState = useCallback(async () => {
        const targetSid = sessionIdRef.current;
        if (!targetSid) {
          setState(null);
          setLoading(false);
          return;
        }
        const seq = ++reqSeqRef.current;
        if (abortRef.current) {
          try { abortRef.current.abort(); } catch {}
        }
        const ac = new AbortController();
        abortRef.current = ac;

        const qs = new URLSearchParams({ sessionId: targetSid });
        if (workspaceInfo.id) qs.set('workspaceId', workspaceInfo.id);
        if (showAllWakeups) qs.set('allWakeups', '1');

        try {
          const data = await apiJson(`/state?${qs.toString()}`, { signal: ac.signal });
          if (seq !== reqSeqRef.current || sessionIdRef.current !== targetSid) return;
          setState(data);
          const catalog = data.models || [];
          setDriverModel((cur) => cur || (catalog[0]?.key || ''));
          setNavigatorModel((cur) => {
            if (cur) return cur;
            const navMatch = matchModelKey(data.navigator?.model, catalog);
            if (navMatch) return navMatch;
            if (catalog[1]?.key) return catalog[1].key;
            if (catalog[0]?.key) return catalog[0].key;
            return data.navigator?.model || '';
          });
        } catch (err) {
          if (err?.name === 'AbortError' || seq !== reqSeqRef.current) return;
          setBanner({ tone: 'danger', text: err.message });
        } finally {
          if (seq === reqSeqRef.current && sessionIdRef.current === targetSid) {
            setLoading(false);
          }
        }
      }, [workspaceInfo.id, showAllWakeups]);

      // Reset ALL per-session view/form state immediately when switching sessions!
      useEffect(() => {
        setState(null);
        setLoading(Boolean(sessionId));
        setBusyKey(null);
        setBanner(null);
        setGoal('');
        setCriteriaText('');
        setConstraintsText('');
        setDriverModel('');
        setNavigatorModel('');
        setShowEditModels(false);
        setShowManualSteer(false);
        setShowSpawnForm(false);
        setMsgTargetId(null);
        setMsgDraft('');
        setWkPrompt('');
        loadState();
        return () => {
          if (abortRef.current) {
            try { abortRef.current.abort(); } catch {}
          }
        };
      }, [sessionId, workspaceInfo.id, showAllWakeups, loadState]);

      useEffect(() => {
        return hub.subscribeState(() => { loadState(); });
      }, [hub, loadState]);

      useEffect(() => {
        if (subTab !== 'wakeups') return;
        const t = setInterval(() => setTick((n) => n + 1), 5000);
        return () => clearInterval(t);
      }, [subTab]);

      const switchSubTab = (next) => {
        setSubTab(next);
        setBanner(null);
      };

      const runAction = async (key, fn, buildBanner = null) => {
        const capturedSid = sessionIdRef.current;
        setBusyKey(key);
        setBanner(null);
        try {
          const out = await fn();
          if (sessionIdRef.current !== capturedSid) return out;
          if (buildBanner) {
            const raw = typeof buildBanner === 'function' ? buildBanner(out) : buildBanner;
            const b = raw && typeof raw === 'object' && 'text' in raw
              ? { tone: raw.tone || 'ok', text: String(raw.text ?? '') }
              : raw ? { tone: 'ok', text: String(raw) } : null;
            if (b && b.text) setBanner(b);
          }
          await loadState();
          return out;
        } catch (err) {
          if (sessionIdRef.current === capturedSid) {
            setBanner({ tone: 'danger', text: err.message });
          }
          return null;
        } finally {
          if (sessionIdRef.current === capturedSid) {
            setBusyKey(null);
          }
        }
      };

      const models = state?.models || [];
      const sidecarOnline = state?.sidecarOnline !== false;
      const isBusy = busyKey !== null;
      const actionsDisabled = isBusy || !sidecarOnline;
      const charter = state?.copilot?.activeCharter || null;
      const pendingGates = state?.copilot?.pendingGates || [];
      const verdicts = state?.copilot?.recentVerdicts || [];
      const tree = state?.sessions?.tree || [];
      const treeMessages = state?.sessions?.recentMessages || [];
      const wakeups = state?.wakeups || [];
      const pendingWakeups = wakeups.filter((w) => w.status === 'pending').length;
      const wd = state?.rguard?.watchdog || null;

      const openSessionInDsh = (targetDshId) => {
        if (!targetDshId) return;
        try {
          if (typeof ctx.uiWorkspace?.openSession === 'function') {
            ctx.uiWorkspace.openSession(targetDshId);
          } else {
            setBanner({ tone: 'warn', text: 'Session navigation service unavailable in this view.' });
          }
        } catch (err) {
          setBanner({ tone: 'danger', text: `Cannot open session: ${err.message}` });
        }
      };

      const handleCreateCharter = (e) => {
        e.preventDefault();
        if (!goal.trim()) {
          setBanner({ tone: 'warn', text: 'Enter a goal for this session first.' });
          return;
        }
        const effectiveDriver = driverModel || models[0]?.key || 'default';
        const effectiveNav = navigatorModel || matchModelKey(state?.navigator?.model, models) || models[1]?.key || models[0]?.key || state?.navigator?.model || 'z-ai-glm-5-3';
        const acceptanceCriteria = criteriaText.split('\n').map((s) => s.trim()).filter(Boolean);
        const constraints = constraintsText.split('\n').map((s) => s.trim()).filter(Boolean);
        runAction(
          'charter',
          () => apiJson('/copilot/charter', {
            method: 'POST',
            body: {
              sessionId,
              workspaceId: workspaceInfo.id,
              workspacePath: workspaceInfo.path,
              title: sessionSummary?.title || goal.trim().slice(0, 64),
              goal: goal.trim(),
              acceptanceCriteria,
              constraints,
              driverModel: effectiveDriver,
              navigatorModel: effectiveNav,
              cadenceSteps: Number(cadenceSteps || 6),
            },
          }),
          { tone: 'ok', text: 'Pair Mode enabled for this session.' }
        ).then((out) => {
          if (out) {
            setGoal('');
            setCriteriaText('');
            setConstraintsText('');
          }
        });
      };

      const handleSpawnChild = (e) => {
        e.preventDefault();
        if (!childTitle.trim() && !childGoal.trim()) {
          setBanner({ tone: 'warn', text: 'Provide a child session title or goal.' });
          return;
        }
        runAction(
          'spawn',
          () => apiJson('/sessions/spawn', {
            method: 'POST',
            body: {
              parentDshSessionId: sessionId,
              parentTitle: sessionSummary?.title?.trim() || 'Master Session',
              workspaceId: workspaceInfo.id,
              workspace: workspaceInfo.path,
              title: childTitle.trim() || childGoal.trim().slice(0, 48),
              goal: childGoal.trim() || childTitle.trim(),
              role: childRole,
              model: childModel,
              runNow: childRunNow,
            },
          }),
          (res) => {
            if (res?.promptDelivery && !res.promptDelivery.delivered) {
              return { tone: 'warn', text: `Child created, but kickoff prompt failed: ${res.promptDelivery.reason}` };
            }
            return { tone: 'ok', text: res?.dshSessionId ? `Spawned child session (${res.dshSessionId.slice(0, 15)}…)` : 'Child session added.' };
          }
        ).then((res) => {
          if (res) {
            setChildTitle('');
            setChildGoal('');
            setShowSpawnForm(false);
          }
        });
      };

      const handleScheduleWakeup = (e) => {
        e.preventDefault();
        if (!wkPrompt.trim()) {
          setBanner({ tone: 'warn', text: 'Enter the instruction to deliver when this session wakes up.' });
          return;
        }
        if (wkKind === 'timer' && (!Number.isFinite(Number(wkDelay)) || Number(wkDelay) < 5)) {
          setBanner({ tone: 'warn', text: 'Timer delay must be at least 5 seconds.' });
          return;
        }
        if (wkKind === 'job_pid' && (!Number.isInteger(Number(wkPid)) || Number(wkPid) <= 1)) {
          setBanner({ tone: 'warn', text: 'Enter a valid positive OS PID (> 1).' });
          return;
        }
        if (wkKind === 'file_change' && !wkPath.trim()) {
          setBanner({ tone: 'warn', text: 'Enter an absolute file path to watch.' });
          return;
        }
        runAction(
          'wakeup',
          () => apiJson('/wakeups/schedule', {
            method: 'POST',
            body: {
              sessionId,
              kind: wkKind,
              delaySeconds: wkKind === 'timer' ? Number(wkDelay) : undefined,
              pid: wkKind === 'job_pid' ? Number(wkPid) : undefined,
              watchPath: wkKind === 'file_change' ? wkPath.trim() : undefined,
              prompt: wkPrompt.trim(),
            },
          }),
          { tone: 'ok', text: 'Wakeup scheduled for this session.' }
        ).then((res) => {
          if (res) setWkPrompt('');
        });
      };

      const sendNestedMessage = (node) => {
        if (!msgDraft.trim() || actionsDisabled) return;
        const text = msgDraft.trim();
        runAction(
          `msg-${node.id}`,
          () => apiJson('/sessions/message', {
            method: 'POST',
            body: {
              fromSessionId: sessionId,
              fromLabel: sessionSummary?.title?.trim() || 'Parent',
              toSessionId: node.id,
              targetDshSessionId: node.dshSessionId,
              message: text,
            },
          }),
          (res) => res?.delivery && !res.delivery.delivered
            ? { tone: 'warn', text: `Saved to inbox; live delivery note: ${res.delivery.reason}` }
            : { tone: 'ok', text: `Message delivered to ${node.title}.` }
        ).then((res) => {
          if (res) { setMsgTargetId(null); setMsgDraft(''); }
        });
      };

      const renderModelSelect = (value, onChange, includeDefault = false) => {
        const hasExact = !value || value === 'default' || models.some((m) => m.key === value);
        return h('select', { className: 'dshv-select', value, onChange: (e) => onChange(e.target.value), disabled: actionsDisabled },
          includeDefault && h('option', { value: 'default' }, 'Default session model'),
          !hasExact && value && h('option', { value }, value),
          models.map((m) => h('option', { key: m.key, value: m.key }, m.label)),
          models.length === 0 && !includeDefault && !value && h('option', { value: 'z-ai-glm-5-3' }, 'z-ai-glm-5-3')
        );
      };

      const renderTreeNodes = (nodes) => {
        const rows = [];
        const walk = (node) => {
          const isCurrent = node.dshSessionId === sessionId || node.id === sessionId;
          const statusCls = node.status === 'done' ? 'ok' : (node.status === 'blocked' || node.status === 'failed') ? 'danger' : 'info';
          const canOpen = Boolean(node.dshSessionId && !isCurrent);
          rows.push(
            h('div', { key: node.id, style: { paddingLeft: `${Math.min(node.depth, 4) * 12}px` } },
              h('div', {
                className: 'dshv-tree-node',
                role: canOpen ? 'button' : undefined,
                tabIndex: canOpen ? 0 : undefined,
                'data-current': isCurrent ? 'true' : 'false',
                onClick: () => canOpen && openSessionInDsh(node.dshSessionId),
                onKeyDown: (ev) => {
                  if (canOpen && (ev.key === 'Enter' || ev.key === ' ')) {
                    ev.preventDefault();
                    openSessionInDsh(node.dshSessionId);
                  }
                },
                title: canOpen ? `Open ${node.title}` : node.title,
              },
                h('div', { style: { minWidth: 0, flex: 1 } },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 } },
                    node.depth > 0 && h('span', { className: 'dshv-muted' }, '↳'),
                    h('span', {
                      style: { fontWeight: isCurrent ? 700 : 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
                    }, node.title),
                    isCurrent && h('span', { className: 'dshv-pill info' }, 'this')
                  ),
                  h('div', { className: 'dshv-muted', style: { display: 'flex', gap: 6, marginTop: 2 } },
                    h('span', null, node.role),
                    node.model && node.model !== 'default' && h('span', { className: 'dshv-mono' }, node.model),
                    node.summary && h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `· ${node.summary}`)
                  )
                ),
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 } },
                  h('span', { className: `dshv-pill ${statusCls}` }, node.status),
                  h('button', {
                    type: 'button',
                    className: 'dshv-btn sm',
                    title: 'Send message to this session',
                    disabled: actionsDisabled,
                    onClick: (ev) => {
                      ev.stopPropagation();
                      setMsgTargetId(msgTargetId === node.id ? null : node.id);
                      setMsgDraft('');
                    },
                  }, '✉')
                )
              ),
              msgTargetId === node.id && h('div', {
                style: { display: 'flex', gap: 5, padding: '4px 6px 6px 14px' },
              },
                h('input', {
                  className: 'dshv-input',
                  placeholder: `Message ${node.title}...`,
                  value: msgDraft,
                  onChange: (ev) => setMsgDraft(ev.target.value),
                  onKeyDown: (ev) => {
                    if (ev.key === 'Enter') {
                      ev.preventDefault();
                      sendNestedMessage(node);
                    }
                  },
                }),
                h('button', {
                  type: 'button',
                  className: 'dshv-btn primary sm',
                  disabled: actionsDisabled || !msgDraft.trim(),
                  onClick: () => sendNestedMessage(node),
                }, 'Send')
              )
            )
          );
          for (const ch of node.children || []) walk(ch);
        };
        for (const r of nodes) walk(r);
        return rows;
      };

      // ── Sub-tab 1: Pair (Driver <-> Navigator) ─────────────────────────────
      const renderPairTab = () => {
        if (!charter) {
          return h('form', { className: 'dshv-card', onSubmit: handleCreateCharter },
            h('div', { className: 'dshv-card-head' },
              h('span', { className: 'dshv-card-title' }, 'Start Pair Mode (This Session)'),
              h('span', { className: `dshv-pill ${state?.navigator?.configured ? 'ok' : 'warn'}` },
                state?.navigator?.configured ? 'Nav ready' : 'Manual Nav'
              )
            ),
            h('div', { className: 'dshv-muted' },
              'Pin a Task Charter scoped strictly to this session. Driver executes; Navigator catches drift, loops, and risky actions — and can swap roles.'
            ),
            h('div', null,
              h('label', { className: 'dshv-label' }, 'Goal'),
              h('textarea', {
                className: 'dshv-textarea',
                placeholder: 'e.g. Audit auth flow, fix token refresh bug, verify tests pass...',
                value: goal,
                onChange: (e) => setGoal(e.target.value),
              })
            ),
            h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 } },
              h('div', null,
                h('label', { className: 'dshv-label' }, 'Driver model'),
                renderModelSelect(driverModel, setDriverModel, false)
              ),
              h('div', null,
                h('label', { className: 'dshv-label' }, 'Navigator model'),
                renderModelSelect(navigatorModel, setNavigatorModel, false)
              )
            ),
            h('div', null,
              h('label', { className: 'dshv-label' }, 'Acceptance criteria (optional, 1 per line)'),
              h('textarea', {
                className: 'dshv-textarea',
                style: { minHeight: 40 },
                placeholder: 'All tests pass\nNo telemetry added',
                value: criteriaText,
                onChange: (e) => setCriteriaText(e.target.value),
              })
            ),
            h('div', null,
              h('label', { className: 'dshv-label' }, 'Constraints (optional, 1 per line)'),
              h('textarea', {
                className: 'dshv-textarea',
                style: { minHeight: 38 },
                placeholder: 'Ask before external API calls\nKeep diff minimal',
                value: constraintsText,
                onChange: (e) => setConstraintsText(e.target.value),
              })
            ),
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
              h('label', { className: 'dshv-label', style: { marginBottom: 0 } }, 'Review cadence'),
              h('select', {
                className: 'dshv-select',
                style: { width: 112 },
                value: cadenceSteps,
                onChange: (e) => setCadenceSteps(e.target.value),
              },
                h('option', { value: '4' }, 'Every 4 steps'),
                h('option', { value: '6' }, 'Every 6 steps'),
                h('option', { value: '10' }, 'Every 10 steps')
              )
            ),
            h('button', { type: 'submit', className: 'dshv-btn primary', disabled: actionsDisabled },
              busyKey === 'charter' ? 'Starting…' : 'Start Driver ↔ Navigator'
            )
          );
        }

        return h(React.Fragment, null,
          h('div', { className: 'dshv-card' },
            h('div', { className: 'dshv-card-head' },
              h('span', { className: 'dshv-card-title' }, 'Active Task Charter'),
              h('div', { style: { display: 'flex', gap: 4 } },
                h('button', {
                  type: 'button',
                  className: 'dshv-btn sm',
                  disabled: actionsDisabled,
                  onClick: () => {
                    if (!showEditModels) {
                      setEditDriver(matchModelKey(charter.driverModel, models) || charter.driverModel);
                      setEditNav(matchModelKey(charter.navigatorModel, models) || charter.navigatorModel);
                      setEditCadence(String(charter.cadenceSteps || 6));
                    }
                    setShowEditModels((v) => !v);
                  },
                }, showEditModels ? 'Cancel' : 'Models'),
                h('button', {
                  type: 'button',
                  className: 'dshv-btn sm',
                  disabled: actionsDisabled,
                  onClick: () => runAction(
                    'close',
                    () => apiJson('/copilot/close', { method: 'POST', body: { charterId: charter.id, sessionId } }),
                    { tone: 'info', text: 'Pair Mode ended for this session.' }
                  ),
                }, busyKey === 'close' ? 'Ending…' : 'End')
              )
            ),
            h('div', { style: { fontWeight: 600, fontSize: 12.5 } }, charter.goal),
            h('div', { className: 'dshv-roles' },
              h('div', { className: 'dshv-role-box' },
                h('div', { className: 'dshv-role-k' }, 'Driver'),
                h('div', { className: 'dshv-role-v', title: charter.driverModel }, charter.driverModel)
              ),
              h('button', {
                type: 'button',
                className: 'dshv-btn sm',
                title: 'Swap Driver & Navigator roles (switches live model)',
                disabled: actionsDisabled,
                onClick: () => runAction(
                  'swap',
                  () => apiJson('/copilot/swap', { method: 'POST', body: { charterId: charter.id, sessionId } }),
                  (r) => r?.modelSwitched
                    ? { tone: 'ok', text: `Swapped roles & switched live model to ${r.currentDriver}.` }
                    : { tone: 'warn', text: `Swapped roles in Charter (${r?.modelSwitchError || 'select model manually if needed'}).` }
                ),
              }, busyKey === 'swap' ? '…' : '⇄'),
              h('div', { className: 'dshv-role-box' },
                h('div', { className: 'dshv-role-k' }, 'Navigator'),
                h('div', { className: 'dshv-role-v', title: charter.navigatorModel }, charter.navigatorModel)
              )
            ),
            showEditModels && h('div', {
              style: { display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6, borderTop: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.18))' },
            },
              h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 } },
                h('div', null,
                  h('label', { className: 'dshv-label' }, 'Driver'),
                  renderModelSelect(editDriver, setEditDriver, false)
                ),
                h('div', null,
                  h('label', { className: 'dshv-label' }, 'Navigator'),
                  renderModelSelect(editNav, setEditNav, false)
                )
              ),
              h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                h('select', { className: 'dshv-select', style: { flex: 1 }, value: editCadence, onChange: (e) => setEditCadence(e.target.value) },
                  h('option', { value: '4' }, 'Every 4 steps'),
                  h('option', { value: '6' }, 'Every 6 steps'),
                  h('option', { value: '10' }, 'Every 10 steps')
                ),
                h('button', {
                  type: 'button',
                  className: 'dshv-btn primary sm',
                  disabled: actionsDisabled,
                  onClick: () => runAction(
                    'edit-models',
                    () => apiJson('/copilot/models', {
                      method: 'POST',
                      body: { charterId: charter.id, sessionId, driverModel: editDriver, navigatorModel: editNav, cadenceSteps: Number(editCadence) },
                    }),
                    { tone: 'ok', text: 'Updated Driver/Navigator models for this session.' }
                  ).then((ok) => ok && setShowEditModels(false)),
                }, 'Save')
              )
            ),
            h('div', { className: 'dshv-muted' },
              `Steps ${charter.stepsSinceLastReview}/${charter.cadenceSteps} · Swaps ${charter.swapCount} · Errors ${charter.consecutiveErrors}`
            ),
            h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
              h('button', {
                type: 'button',
                className: 'dshv-btn primary sm',
                style: { flex: 1 },
                disabled: actionsDisabled,
                onClick: () => runAction(
                  'review',
                  () => apiJson('/copilot/review', { method: 'POST', body: { charterId: charter.id, sessionId } }),
                  (r) => r?.skipped
                    ? { tone: 'warn', text: r.reason }
                    : { tone: r?.verdict?.decision === 'approve_continue' ? 'ok' : 'info', text: `Navigator verdict: ${r?.verdict?.decision || 'ok'}` }
                ),
              }, busyKey === 'review' ? 'Reviewing…' : 'Ask Navigator'),
              h('button', {
                type: 'button',
                className: 'dshv-btn sm',
                disabled: actionsDisabled,
                onClick: () => setShowManualSteer((v) => !v),
              }, showManualSteer ? 'Close' : 'Steer'),
              h('button', {
                type: 'button',
                className: 'dshv-btn sm',
                disabled: actionsDisabled,
                onClick: () => runAction(
                  'pre-exit',
                  () => apiJson('/copilot/pre-exit', { method: 'POST', body: { charterId: charter.id, sessionId } }),
                  (r) => r?.readyToFinish
                    ? { tone: 'ok', text: 'Pre-Exit Gate PASSED — ready to finish.' }
                    : { tone: 'warn', text: `Blocked: ${r?.unverifiedCriteria?.length || 0} unverified criteria, ${r?.pendingGates?.length || 0} open gates.` }
                ),
              }, busyKey === 'pre-exit' ? 'Checking…' : 'Pre-Exit')
            ),
            showManualSteer && h('div', {
              style: { display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6, borderTop: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.18))' },
            },
              h('div', { style: { display: 'flex', gap: 6 } },
                h('select', { className: 'dshv-select', style: { width: 132 }, value: steerDecision, onChange: (e) => setSteerDecision(e.target.value) },
                  h('option', { value: 'steer' }, 'steer'),
                  h('option', { value: 'interrupt_and_redirect' }, 'redirect'),
                  h('option', { value: 'escalate_to_user' }, 'escalate')
                ),
                h('input', {
                  className: 'dshv-input',
                  placeholder: 'Manual guidance for Driver...',
                  value: steerNote,
                  onChange: (e) => setSteerNote(e.target.value),
                })
              ),
              h('button', {
                type: 'button',
                className: 'dshv-btn primary sm',
                disabled: actionsDisabled || !steerNote.trim(),
                onClick: () => runAction(
                  'manual-steer',
                  () => apiJson('/copilot/verdict', {
                    method: 'POST',
                    body: { charterId: charter.id, sessionId, decision: steerDecision, note: steerNote.trim() },
                  }),
                  (res) => res?.delivery && !res.delivery.delivered
                    ? { tone: 'warn', text: `Verdict logged; live delivery note: ${res.delivery.reason}` }
                    : { tone: 'ok', text: `Sent ${steerDecision} to active session.` }
                ).then((ok) => { if (ok) { setSteerNote(''); setShowManualSteer(false); } }),
              }, 'Send Verdict to Driver')
            ),
            charter.acceptanceCriteria?.length > 0 && h('div', { style: { marginTop: 2 } },
              charter.acceptanceCriteria.map((ac) =>
                h('label', {
                  key: ac.id,
                  style: { display: 'flex', alignItems: 'flex-start', gap: 6, padding: '3px 0', cursor: 'pointer', fontSize: 11.5 },
                },
                  h('input', {
                    type: 'checkbox',
                    checked: Boolean(ac.verified),
                    disabled: actionsDisabled,
                    onChange: () => runAction(`crit-${ac.id}`, () => apiJson('/copilot/criterion', {
                      method: 'POST',
                      body: { charterId: charter.id, sessionId, criterionId: ac.id, verified: !ac.verified },
                    })),
                  }),
                  h('span', { style: { textDecoration: ac.verified ? 'line-through' : 'none', opacity: ac.verified ? 0.65 : 1 } }, ac.text)
                )
              )
            )
          ),

          pendingGates.length > 0 && h('div', { className: 'dshv-card', style: { borderColor: 'rgba(217,119,6,0.45)' } },
            h('div', { className: 'dshv-card-head' },
              h('span', { className: 'dshv-card-title', style: { color: '#d97706' } }, 'Pending Pre-Action Gates'),
              h('span', { className: 'dshv-pill warn' }, String(pendingGates.length))
            ),
            pendingGates.map((g) =>
              h('div', { key: g.id, className: 'dshv-row' },
                h('div', { style: { minWidth: 0, flex: 1 } },
                  h('div', { style: { fontWeight: 600 } }, `${g.action} → `, h('span', { className: 'dshv-mono' }, g.target)),
                  g.payloadPreview && h('div', { className: 'dshv-muted', style: { marginTop: 2 } }, g.payloadPreview)
                ),
                h('div', { style: { display: 'flex', gap: 4, flexShrink: 0 } },
                  h('button', {
                    type: 'button',
                    className: 'dshv-btn primary sm',
                    disabled: actionsDisabled,
                    onClick: () => runAction(`gate-ok-${g.id}`, () => apiJson('/copilot/verdict', {
                      method: 'POST',
                      body: { charterId: g.charterId, sessionId, gateId: g.id, decision: 'approve_continue', note: 'Approved from Copilot panel' },
                    }), { tone: 'ok', text: 'Gate approved.' }),
                  }, 'Allow'),
                  h('button', {
                    type: 'button',
                    className: 'dshv-btn danger sm',
                    disabled: actionsDisabled,
                    onClick: () => runAction(`gate-no-${g.id}`, () => apiJson('/copilot/verdict', {
                      method: 'POST',
                      body: { charterId: g.charterId, sessionId, gateId: g.id, decision: 'steer', note: 'Blocked from Copilot panel — revise approach.' },
                    }), { tone: 'warn', text: 'Gate blocked & Driver notified.' }),
                  }, 'Block')
                )
              )
            )
          ),

          h('div', { className: 'dshv-card' },
            h('div', { className: 'dshv-card-head' },
              h('span', { className: 'dshv-card-title' }, 'Navigator Verdicts'),
              h('span', { className: 'dshv-muted' }, String(verdicts.length))
            ),
            verdicts.length === 0
              ? h('div', { className: 'dshv-muted' }, 'No verdicts yet for this session.')
              : verdicts.slice(0, 10).map((v) =>
                  h('div', { key: v.id, className: 'dshv-row' },
                    h('div', { style: { minWidth: 0, flex: 1 } },
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                        h('span', {
                          className: `dshv-pill ${v.decision === 'approve_continue' ? 'ok' : v.decision === 'swap_roles' ? 'warn' : 'danger'}`,
                        }, v.decision),
                        h('span', { className: 'dshv-muted' }, `by ${v.byNavigator}`)
                      ),
                      h('div', { style: { marginTop: 3 } }, v.note || '(silent pass)')
                    )
                  )
                )
          )
        );
      };

      // ── Sub-tab 2: Tree (Nested Sessions) ──────────────────────────────────
      const renderTreeTab = () => h(React.Fragment, null,
        h('div', { className: 'dshv-card' },
          h('div', { className: 'dshv-card-head' },
            h('span', { className: 'dshv-card-title' }, 'Nested Session Tree'),
            h('button', {
              type: 'button',
              className: showSpawnForm ? 'dshv-btn sm' : 'dshv-btn primary sm',
              disabled: actionsDisabled,
              onClick: () => setShowSpawnForm((v) => !v),
            }, showSpawnForm ? 'Close' : '+ Spawn Child')
          ),
          showSpawnForm && h('form', {
            onSubmit: handleSpawnChild,
            style: { display: 'flex', flexDirection: 'column', gap: 7, paddingTop: 4, borderTop: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.18))' },
          },
            h('div', null,
              h('label', { className: 'dshv-label' }, 'Child title'),
              h('input', {
                className: 'dshv-input',
                placeholder: 'e.g. API Rate-Limit Research',
                value: childTitle,
                onChange: (e) => setChildTitle(e.target.value),
              })
            ),
            h('div', null,
              h('label', { className: 'dshv-label' }, 'Isolated goal / kickoff prompt'),
              h('textarea', {
                className: 'dshv-textarea',
                placeholder: 'Exact task for this child session to execute independently...',
                value: childGoal,
                onChange: (e) => setChildGoal(e.target.value),
              })
            ),
            h('div', { style: { display: 'grid', gridTemplateColumns: '96px 1fr', gap: 6 } },
              h('div', null,
                h('label', { className: 'dshv-label' }, 'Role'),
                h('select', { className: 'dshv-select', value: childRole, onChange: (e) => setChildRole(e.target.value) },
                  h('option', { value: 'worker' }, 'worker'),
                  h('option', { value: 'researcher' }, 'researcher'),
                  h('option', { value: 'verifier' }, 'verifier'),
                  h('option', { value: 'navigator' }, 'navigator')
                )
              ),
              h('div', null,
                h('label', { className: 'dshv-label' }, 'Model'),
                renderModelSelect(childModel, setChildModel, true)
              )
            ),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer' } },
              h('input', { type: 'checkbox', checked: childRunNow, onChange: (e) => setChildRunNow(e.target.checked) }),
              h('span', null, 'Start child session immediately with goal prompt')
            ),
            h('button', { type: 'submit', className: 'dshv-btn primary', disabled: actionsDisabled },
              busyKey === 'spawn' ? 'Spawning…' : 'Create Real Child Session'
            )
          ),
          tree.length === 0
            ? h('div', { className: 'dshv-muted' }, 'No nested child sessions for this session yet. Click "+ Spawn Child" to launch an isolated real DSH session.')
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } }, renderTreeNodes(tree))
        ),
        treeMessages.length > 0 && h('div', { className: 'dshv-card' },
          h('div', { className: 'dshv-card-head' },
            h('span', { className: 'dshv-card-title' }, 'Cross-Session Messages')
          ),
          treeMessages.slice(0, 8).map((m) =>
            h('div', { key: m.id, className: 'dshv-row' },
              h('div', { style: { minWidth: 0, flex: 1 } },
                h('div', { className: 'dshv-mono dshv-muted' }, `${String(m.fromSessionId || 'user').slice(0, 14)} → ${m.toPathName || m.toSessionId}`),
                h('div', { style: { marginTop: 2 } }, m.message)
              )
            )
          )
        )
      );

      // ── Sub-tab 3: Wakeups ─────────────────────────────────────────────────
      const renderWakeupsTab = () => h(React.Fragment, null,
        h('form', { className: 'dshv-card', onSubmit: handleScheduleWakeup },
          h('div', { className: 'dshv-card-head' },
            h('span', { className: 'dshv-card-title' }, 'Schedule Autonomous Wakeup')
          ),
          h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 } },
            h('div', null,
              h('label', { className: 'dshv-label' }, 'Trigger'),
              h('select', { className: 'dshv-select', value: wkKind, onChange: (e) => setWkKind(e.target.value) },
                h('option', { value: 'timer' }, 'Timer (seconds)'),
                h('option', { value: 'job_pid' }, 'Process PID exit'),
                h('option', { value: 'file_change' }, 'File change')
              )
            ),
            wkKind === 'timer'
              ? h('div', null,
                  h('label', { className: 'dshv-label' }, 'Delay (sec)'),
                  h('input', { className: 'dshv-input', type: 'number', min: 5, value: wkDelay, onChange: (e) => setWkDelay(e.target.value) })
                )
              : wkKind === 'job_pid'
              ? h('div', null,
                  h('label', { className: 'dshv-label' }, 'OS PID'),
                  h('input', { className: 'dshv-input', type: 'number', min: 2, placeholder: 'e.g. 12345', value: wkPid, onChange: (e) => setWkPid(e.target.value) })
                )
              : h('div', null,
                  h('label', { className: 'dshv-label' }, 'File path'),
                  h('input', { className: 'dshv-input', placeholder: '/path/to/output.json', value: wkPath, onChange: (e) => setWkPath(e.target.value) })
                )
          ),
          h('div', null,
            h('label', { className: 'dshv-label' }, 'Prompt delivered automatically to this session'),
            h('textarea', {
              className: 'dshv-textarea',
              style: { minHeight: 42 },
              placeholder: 'e.g. Check build output and continue step 3...',
              value: wkPrompt,
              onChange: (e) => setWkPrompt(e.target.value),
            })
          ),
          h('button', { type: 'submit', className: 'dshv-btn primary', disabled: actionsDisabled },
            busyKey === 'wakeup' ? 'Scheduling…' : 'Schedule Wakeup'
          )
        ),

        h('div', { className: 'dshv-card' },
          h('div', { className: 'dshv-card-head' },
            h('span', { className: 'dshv-card-title' }, showAllWakeups ? 'All Wakeups' : 'Session Wakeups'),
            h('button', {
              type: 'button',
              className: 'dshv-btn sm',
              onClick: () => setShowAllWakeups((v) => !v),
            }, showAllWakeups ? 'This session' : `All pending (${state?.allWakeupsCount || 0})`)
          ),
          wakeups.length === 0
            ? h('div', { className: 'dshv-muted' }, 'No wakeups scheduled for this session.')
            : wakeups.slice(0, 15).map((w) =>
                h('div', { key: w.id, className: 'dshv-row' },
                  h('div', { style: { minWidth: 0, flex: 1 } },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                      h('span', { className: `dshv-pill ${w.status === 'fired' ? 'ok' : w.status === 'pending' ? 'warn' : ''}` }, w.status),
                      h('strong', null, w.kind),
                      w.status === 'pending' && w.fireAt && h('span', { className: 'dshv-muted' }, formatCountdown(w.fireAt))
                    ),
                    h('div', { style: { marginTop: 2 } }, w.label),
                    showAllWakeups && w.sessionId && h('div', { className: 'dshv-mono dshv-muted' }, `session: ${String(w.sessionId).slice(0, 18)}`),
                    (w.watchPath || w.pid) && h('div', { className: 'dshv-mono dshv-muted' }, w.watchPath || `pid ${w.pid}`)
                  ),
                  w.status === 'pending' && h('button', {
                    type: 'button',
                    className: 'dshv-btn sm',
                    disabled: actionsDisabled,
                    onClick: () => runAction(`wk-cancel-${w.id}`, () => apiJson('/wakeups/cancel', { method: 'POST', body: { id: w.id } }), { tone: 'info', text: 'Wakeup cancelled.' }),
                  }, 'Cancel')
                )
              )
        )
      );

      // ── Sub-tab 4: Guard (Whole-Tree Watchdog + rguard + ram-allow) ────────
      const renderGuardTab = () => {
        const treeMemMb = Number(wd?.tree_mem_mb) || 0;
        const termMb = Math.max(1, Number(wd?.thresholds?.term_mb) || 4096);
        const pct = wd ? Math.min(100, Math.round((treeMemMb / termMb) * 100)) : 0;
        const barColor = !wd || wd.tier === 'ok' ? '#16a34a' : wd.tier === 'warn' ? '#d97706' : '#dc2626';
        const pressCls = !wd ? '' : wd.pressure_level >= 4 ? 'danger' : wd.pressure_level >= 2 ? 'warn' : 'ok';
        const allows = wd?.allowed_units || [];
        const incidents = [
          ...(state?.rguard?.kills || []).map((x) => ({ ...x, _sev: 'danger' })),
          ...(state?.rguard?.warnings || []).map((x) => ({ ...x, _sev: 'warn' })),
        ].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));

        return h(React.Fragment, null,
          h('div', { className: 'dshv-card' },
            h('div', { className: 'dshv-card-head' },
              h('span', { className: 'dshv-card-title' }, 'Whole-Tree RAM Watchdog'),
              wd && h('span', { className: `dshv-pill ${pressCls}` }, `pressure: ${wd.pressure_label || wd.pressure_level}`)
            ),
            !wd
              ? h('div', { className: 'dshv-muted' }, 'Waiting for native macOS watchdog telemetry (active when launched via DSH Vault).')
              : h(React.Fragment, null,
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' } },
                    h('strong', null, `${treeMemMb} MB`),
                    h('span', { className: 'dshv-muted' }, `/ ${termMb} MB · ${wd.proc_count || 0} proc(s)`)
                  ),
                  h('div', { className: 'dshv-bar-track' },
                    h('div', { className: 'dshv-bar-fill', style: { width: `${pct}%`, background: barColor } })
                  ),
                  (wd.top_procs || []).slice(0, 5).map((p) =>
                    h('div', { key: p.pid, className: 'dshv-row', style: { padding: '4px 0' } },
                      h('span', { className: 'dshv-mono' }, `${p.name} `, h('span', { className: 'dshv-muted' }, `(${p.pid})`)),
                      h('span', { className: 'dshv-mono' }, `${p.mem_mb} MB`)
                    )
                  )
                )
          ),
          h('div', { className: 'dshv-card' },
            h('div', { className: 'dshv-card-head' },
              h('span', { className: 'dshv-card-title' }, 'Active ram-allow Units'),
              h('span', { className: 'dshv-muted' }, String(allows.length))
            ),
            allows.length === 0
              ? h('div', { className: 'dshv-muted' }, 'None active. For heavy jobs run: ', h('span', { className: 'dshv-mono' }, 'ram-allow 12 --note "reason" -- <cmd>'))
              : allows.map((u) =>
                  h('div', { key: u.pid, className: 'dshv-row' },
                    h('div', null,
                      h('span', { className: 'dshv-pill ok' }, `${u.limit_gb} GB`), ' ',
                      h('strong', { className: 'dshv-mono' }, u.name),
                      u.note && h('div', { className: 'dshv-muted' }, u.note)
                    ),
                    h('span', { className: 'dshv-mono' }, `${u.mem_mb} MB`)
                  )
                )
          ),
          h('div', { className: 'dshv-card' },
            h('div', { className: 'dshv-card-head' },
              h('span', { className: 'dshv-card-title' }, 'Kills & Warnings'),
              h('span', { className: 'dshv-muted' }, String(incidents.length))
            ),
            incidents.length === 0
              ? h('div', { className: 'dshv-muted' }, '0 incidents — host clean.')
              : incidents.slice(0, 8).map((k, idx) =>
                  h('div', { key: `${k.at}-${idx}`, className: 'dshv-row' },
                    h('div', { style: { minWidth: 0, flex: 1 } },
                      h('span', { className: `dshv-pill ${k._sev}` }, k.reason || 'limit'),
                      k.source && h('span', { className: 'dshv-pill', style: { marginLeft: 4 } }, k.source),
                      h('div', { className: 'dshv-mono', style: { marginTop: 3 } }, k.offender || k.command),
                      k.mem_mb != null && h('div', { className: 'dshv-muted' }, `${k.mem_mb} MB`)
                    )
                  )
                )
          )
        );
      };

      const treeCount = useMemo(() => {
        let c = 0;
        const count = (arr) => { for (const n of arr || []) { c += 1; count(n.children); } };
        count(tree);
        return c;
      }, [tree]);

      if (!sessionId) {
        return h('div', { className: 'dshv-root' },
          h('div', { className: 'dshv-body' },
            h('div', { className: 'dshv-card' },
              h('div', { className: 'dshv-card-title' }, 'No Active Session'),
              h('div', { className: 'dshv-muted' }, 'Open or start a session in any workspace to manage its Pair Mode, Nested Sessions, Wakeups, and RAM Guard.')
            )
          )
        );
      }

      return h('div', { className: 'dshv-root', 'data-dsh-vault-session': sessionId },
        h('div', { className: 'dshv-topbar' },
          h('div', { className: 'dshv-ctx' },
            h('div', { className: 'dshv-ctx-title' }, sessionSummary?.title?.trim() || 'Current Session'),
            h('div', { className: 'dshv-ctx-sub' }, `${workspaceInfo.title} · ${String(sessionId).slice(0, 18)}`)
          ),
          h('span', { className: `dshv-pill ${sidecarOnline ? 'ok' : 'warn'}` },
            sidecarOnline ? 'LIVE' : 'OFFLINE'
          )
        ),

        h('div', { className: 'dshv-tabs', role: 'tablist' },
          h('button', {
            type: 'button', role: 'tab', 'aria-selected': subTab === 'pair', className: 'dshv-tab',
            'data-active': subTab === 'pair' ? 'true' : 'false',
            onClick: () => switchSubTab('pair'),
          }, 'Pair', pendingGates.length > 0 && h('span', { className: 'dshv-count warn' }, String(pendingGates.length))),
          h('button', {
            type: 'button', role: 'tab', 'aria-selected': subTab === 'tree', className: 'dshv-tab',
            'data-active': subTab === 'tree' ? 'true' : 'false',
            onClick: () => switchSubTab('tree'),
          }, 'Tree', treeCount > 0 && h('span', { className: 'dshv-count' }, String(treeCount))),
          h('button', {
            type: 'button', role: 'tab', 'aria-selected': subTab === 'wakeups', className: 'dshv-tab',
            'data-active': subTab === 'wakeups' ? 'true' : 'false',
            onClick: () => switchSubTab('wakeups'),
          }, 'Wake', pendingWakeups > 0 && h('span', { className: 'dshv-count warn' }, String(pendingWakeups))),
          h('button', {
            type: 'button', role: 'tab', 'aria-selected': subTab === 'guard', className: 'dshv-tab',
            'data-active': subTab === 'guard' ? 'true' : 'false',
            onClick: () => switchSubTab('guard'),
          }, 'Guard')
        ),

        h('div', { className: 'dshv-body' },
          !sidecarOnline && state && h('div', { className: 'dshv-banner warn' },
            h('span', null, 'Sidecar is offline. Launch DeepSeek Harness via DSH Vault with Sidecar enabled.')
          ),
          banner && h('div', { className: `dshv-banner ${banner.tone || 'info'}` },
            h('span', null, String(banner.text ?? '')),
            h('button', { type: 'button', className: 'dshv-banner-x', 'aria-label': 'Dismiss', onClick: () => setBanner(null) }, '×')
          ),
          loading && !state
            ? h('div', { className: 'dshv-muted' }, 'Loading session state…')
            : subTab === 'pair' ? renderPairTab()
            : subTab === 'tree' ? renderTreeTab()
            : subTab === 'wakeups' ? renderWakeupsTab()
            : renderGuardTab()
        )
      );
    }

    function CopilotTabTitle() {
      return h('span', { className: 'dshv-tab-title' },
        h(HexIcon, { size: 13, active: false }),
        h('span', { className: 'dshv-tab-title-text' }, 'Copilot')
      );
    }

    // ── Native Session Header Utility Button ─────────────────────────────────
    function SessionHeaderButton({ sessionId, ctx, hub, t }) {
      const [, setV] = useState(0);
      useEffect(() => hub.subscribeBadges(setV), [hub]);
      const badge = hub.getBadges()[sessionId];
      const hasGates = (badge?.pendingGates || 0) > 0;
      const hasPair = Boolean(badge?.hasCharter);
      const hasExtras = (badge?.pendingWakeups || 0) + (badge?.nested?.childCount || 0);

      const handleOpen = () => {
        try {
          if (typeof ctx.sidebarRight?.openTab === 'function') {
            ctx.sidebarRight.openTab(TAB_KIND, { params: { sessionId } });
          }
          if (typeof ctx.sidebarRight?.isExpanded === 'function' && !ctx.sidebarRight.isExpanded()) {
            ctx.sidebarRight.toggleExpanded?.();
          }
        } catch {}
      };

      return h('button', {
        type: 'button',
        className: 'dshv-hdr-btn',
        'data-dsh-vault-header-btn': 'true',
        title: t('header.tooltip'),
        onClick: handleOpen,
      },
        h(HexIcon, { size: 15, active: hasPair }),
        h('span', null, 'Copilot'),
        hasGates
          ? h('span', { className: 'dshv-hdr-dot warn', title: `${badge.pendingGates} pending gate(s)` })
          : hasPair
          ? h('span', { className: 'dshv-hdr-dot', title: 'Pair Mode active' })
          : null,
        hasExtras > 0 && h('span', { style: { fontSize: 10, fontWeight: 700, color: '#0284c7' } }, String(hasExtras))
      );
    }

    // ── Native Left-Sidebar Session Row Badge ────────────────────────────────
    function SessionRowMark({ sessionId, hub }) {
      const [, setV] = useState(0);
      useEffect(() => hub.subscribeBadges(setV), [hub]);
      const badge = hub.getBadges()[sessionId];
      if (!badge) return null;
      const hasGates = (badge.pendingGates || 0) > 0;
      const isChild = Boolean(badge.nested?.isNestedChild);
      const hasPair = Boolean(badge.hasCharter);
      if (!hasGates && !isChild && !hasPair) return null;

      return h('span', {
        className: `dshv-row-mark${hasGates ? ' warn' : ''}`,
        'data-dsh-vault-row-mark': 'true',
        title: [
          isChild ? 'Nested child session' : null,
          hasPair ? `Pair Mode: ${badge.driverModel} ↔ ${badge.navigatorModel}` : null,
          hasGates ? `${badge.pendingGates} pending Pre-Action Gate(s)` : null,
        ].filter(Boolean).join(' · '),
      }, isChild ? '↳' : '', hasPair ? '⇄' : '', hasGates ? '!' : '');
    }

    // ── Cordis Client Plugin Registration ────────────────────────────────────
    return {
      inject: ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'uiWorkspace', 'workspaces'],
      apply(ctx) {
        // Inject ONE global <style> into document.head with clean disposal
        ctx.effect(() => {
          if (typeof document === 'undefined') return undefined;
          let styleEl = document.getElementById(STYLE_EL_ID);
          if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = STYLE_EL_ID;
            styleEl.textContent = GLOBAL_CSS;
            document.head.appendChild(styleEl);
          }
          return () => {
            try { styleEl?.remove(); } catch {}
          };
        }, 'dsh-vault-plugin: stylesheet');

        const hub = createVaultClientHub();
        ctx.effect(() => () => hub.dispose(), 'dsh-vault-plugin: event hub');

        ctx.effect(() => ctx.locale.register(NS, { en: DICT_EN, ru: DICT_RU }), 'dsh-vault-plugin: locale');
        const t = ctx.locale.bind(NS);

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: TAB_KIND,
          multiple: false,
          priority: 'builtin',
          title: () => t('tab.title'),
          guide: [{
            id: 'open',
            commandId: 'dshVault.copilot',
            order: 45,
            title: () => t('guide.title'),
            description: () => t('guide.description'),
            icon: GuideArtwork,
          }],
        }), 'dsh-vault-plugin: sidebar tab type');

        ctx.inject(['shortcuts'], (sCtx) => {
          sCtx.effect(() => sCtx.shortcuts.register({
            id: 'dshVault.copilot',
            label: () => t('guide.title'),
            aliases: ['copilot', 'driver navigator', 'nested sessions', 'wakeups', 'ram guard'],
            defaults: {
              'desktop:macos': { code: 'KeyE', modifiers: ['primary', 'shift'] },
              'desktop:windows': { code: 'KeyE', modifiers: ['primary', 'shift'] },
              'desktop:linux': { code: 'KeyE', modifiers: ['primary', 'shift'] },
              'web:macos': { code: 'KeyE', modifiers: ['primary', 'shift'] },
              'web:windows': { code: 'KeyE', modifiers: ['primary', 'shift'] },
              'web:linux': { code: 'KeyE', modifiers: ['primary', 'shift'] },
            },
            regions: ['page', 'editable', 'terminal'],
            modals: [],
            resolve: ({ target }) => {
              const found = ctx.sidebarRight.commandTarget(target);
              if (found === undefined) return { status: 'blocked', reason: t('shortcut.noSession') };
              return { status: 'handled', run: () => { ctx.sidebarRight.openTabFromTarget(TAB_KIND, found); } };
            },
          }), 'dsh-vault-plugin: shortcut');
        });

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
          locale: NS,
          inject: () => ({ ctx, hub }),
        }, CopilotSidebarBody)), 'dsh-vault-plugin: sidebar body');

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: TAB_ID,
        }, CopilotTabTitle)), 'dsh-vault-plugin: sidebar title');

        ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'dsh-vault-copilot-btn',
          order: -2,
          locale: NS,
          inject: (sessionId) => ({ sessionId, ctx, hub, t }),
        }, SessionHeaderButton)), 'dsh-vault-plugin: header utility');

        ctx.effect(() => ctx.slots.inject('sidebar.session.row.leading', () => ctx.slots.register({
          name: 'sidebar.session.row.leading',
          id: 'dsh-vault-row-mark',
          order: 12,
          inject: () => ({ hub }),
        }, SessionRowMark)), 'dsh-vault-plugin: row mark');
      },
    };
  },
});
