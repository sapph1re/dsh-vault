window.__ModuleLoader__.load({
  id: '@dsh-vault/dsh-plugin',
  factory(require) {
    const React = require('react');
    let ReactDOM = null;
    try { ReactDOM = require('react-dom'); } catch {}
    const h = React.createElement;
    const { useState, useEffect, useCallback, useMemo, useRef } = React;

    const API_BASE = '/dsh-vault-api';
    const STYLE_EL_ID = 'dsh-vault-plugin-styles';
    const TREE_STYLE_EL_ID = 'dsh-vault-tree-styles';
    const COLLAPSED_STORAGE_KEY = 'dshv:collapsedParents';

    // ── Minimal, Native, Light & Dark High-Contrast CSS ──────────────────────
    const GLOBAL_CSS = `
/* Header utility cluster */
.dshv-cluster {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.dshv-hdr-pill {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #64748b);
  border-radius: var(--dsw-radius-sm, 7px);
  padding: 0 8px;
  height: 26px;
  font-size: 11.5px;
  font-weight: 500;
  font-family: var(--dsw-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 196px;
  min-width: 0;
  white-space: nowrap;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.dshv-hdr-pill:hover,
.dshv-hdr-pill[data-open="true"] {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.11));
  color: var(--dsw-alias-label-primary, #0f172a);
}
@media (max-width: 960px) {
  .dshv-hdr-pill {
    max-width: 128px;
    padding: 0 6px;
    gap: 4px;
  }
}
.dshv-hdr-pill[data-active="true"] {
  background: rgba(2,132,199,0.10);
  border-color: rgba(2,132,199,0.28);
  color: var(--dsw-alias-label-primary, #0f172a);
}
.dshv-hdr-pill[data-warn="true"] {
  background: rgba(217,119,6,0.12);
  border-color: rgba(217,119,6,0.34);
  color: #b45309;
}
.dshv-hdr-pill[data-danger="true"] {
  background: rgba(220,38,38,0.12);
  border-color: rgba(220,38,38,0.34);
  color: #dc2626;
}
.dshv-hdr-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dshv-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #16a34a;
  flex-shrink: 0;
}
.dshv-dot.warn { background: #d97706; }
.dshv-dot.danger { background: #dc2626; }
.dshv-dot.info { background: #0284c7; }
.dshv-dot.muted { background: #94a3b8; }

/* Inline mini RAM progress bar inside header pill */
.dshv-ram-mini-track {
  display: inline-flex;
  align-items: stretch;
  width: 30px;
  height: 5px;
  border-radius: 999px;
  background: rgba(128,128,128,0.28);
  overflow: hidden;
  flex-shrink: 0;
}
.dshv-ram-mini-fill {
  display: block;
  height: 100%;
  min-width: 0;
  border-radius: 999px;
  transition: width 0.25s ease, background-color 0.25s ease;
}
.dshv-ram-readout {
  font-family: var(--dsh-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* Native floating popover surface */
.dshv-popover {
  position: fixed;
  z-index: 2500;
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, #0f172a);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  border-radius: 11px;
  box-shadow: 0 12px 32px rgba(0,0,0,0.16), 0 2px 6px rgba(0,0,0,0.08);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-family: var(--dsw-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
  font-size: 12px;
  line-height: 1.42;
  overflow-y: auto;
  box-sizing: border-box;
  animation: dshvPopIn 0.11s ease-out;
}
@keyframes dshvPopIn {
  from { opacity: 0; transform: translateY(-3px) scale(0.985); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.dshv-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dshv-pop-title {
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.dshv-sep {
  height: 1px;
  background: var(--dsw-alias-border-l2, rgba(128,128,128,0.18));
  margin: 0;
  border: 0;
}

/* Sleek native ON/OFF toggle switch */
.dshv-switch {
  appearance: none;
  position: relative;
  width: 34px;
  height: 19px;
  border-radius: 999px;
  border: none;
  padding: 0;
  background: rgba(128,128,128,0.32);
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.16s ease;
}
.dshv-switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 15px;
  height: 15px;
  border-radius: 999px;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(0,0,0,0.24);
  transition: transform 0.16s ease;
}
.dshv-switch[aria-checked="true"] {
  background: #0284c7;
}
.dshv-switch[aria-checked="true"]::after {
  transform: translateX(15px);
}
.dshv-switch:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* Minimal controls inside popovers */
.dshv-label {
  display: block;
  font-size: 11px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary, #64748b);
  margin-bottom: 4px;
}
.dshv-select {
  width: 100%;
  height: 30px;
  box-sizing: border-box;
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.07));
  color: var(--dsw-alias-label-primary, inherit);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  border-radius: 7px;
  padding: 0 8px;
  font-size: 12px;
  font-family: inherit;
  outline: none;
}
.dshv-select:focus {
  border-color: #0284c7;
}
.dshv-btn {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08));
  color: var(--dsw-alias-label-primary, inherit);
  border-radius: 7px;
  padding: 4px 9px;
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  white-space: nowrap;
  transition: background 0.12s ease;
}
.dshv-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.16));
}
.dshv-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}
.dshv-btn.primary {
  background: #0284c7;
  border-color: transparent;
  color: #ffffff;
  font-weight: 600;
}
.dshv-btn.primary:hover:not(:disabled) { filter: brightness(1.06); }
.dshv-btn.danger {
  background: rgba(220,38,38,0.10);
  border-color: rgba(220,38,38,0.34);
  color: #dc2626;
}
.dshv-btn.sm { padding: 3px 7px; font-size: 11px; }
.dshv-link {
  font-size: 11px;
  color: #0284c7;
  text-decoration: none;
  font-weight: 500;
  outline: none;
  border-radius: 4px;
}
.dshv-link:hover { text-decoration: underline; }
.dshv-link:focus-visible { box-shadow: 0 0 0 2px rgba(2,132,199,0.4); }

.dshv-pair-strip {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  gap: 6px;
  align-items: center;
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.06));
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.18));
  border-radius: 8px;
  padding: 7px 9px;
}
.dshv-cadence-box {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.dshv-cadence-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dshv-range {
  width: 100%;
  height: 18px;
  margin: 0;
  accent-color: #0284c7;
  cursor: pointer;
}
.dshv-cadence-scale {
  display: flex;
  justify-content: space-between;
  font-size: 9.5px;
  color: var(--dsw-alias-label-secondary, #64748b);
  opacity: 0.78;
}
.dshv-role-k {
  font-size: 9.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--dsw-alias-label-tertiary, #64748b);
}
.dshv-role-v {
  font-size: 11.5px;
  font-weight: 600;
  font-family: var(--dsh-font-family-code, ui-monospace, monospace);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dshv-muted {
  color: var(--dsw-alias-label-tertiary, #64748b);
  font-size: 11px;
}
.dshv-mono {
  font-family: var(--dsh-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.dshv-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  background: rgba(100,116,139,0.16);
  color: var(--dsw-alias-label-secondary, #475569);
  flex-shrink: 0;
}
.dshv-badge.ok { background: rgba(22,163,74,0.15); color: #16a34a; }
.dshv-badge.warn { background: rgba(217,119,6,0.16); color: #d97706; }
.dshv-badge.danger { background: rgba(220,38,38,0.15); color: #dc2626; }
.dshv-badge.info { background: rgba(2,132,199,0.15); color: #0284c7; }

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
.dshv-list-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.14));
  min-width: 0;
}
.dshv-list-row:last-child { border-bottom: none; padding-bottom: 0; }

.dshv-notice {
  padding: 6px 8px;
  border-radius: 7px;
  font-size: 11px;
  line-height: 1.38;
  border: 1px solid rgba(128,128,128,0.22);
  border-left-width: 3px;
  background: rgba(128,128,128,0.06);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
}
.dshv-notice.ok { border-color: rgba(22,163,74,0.32); border-left-color: #16a34a; background: rgba(22,163,74,0.08); }
.dshv-notice.warn { border-color: rgba(217,119,6,0.36); border-left-color: #d97706; background: rgba(217,119,6,0.09); }
.dshv-notice.danger { border-color: rgba(220,38,38,0.36); border-left-color: #dc2626; background: rgba(220,38,38,0.08); }

/* Read-only charter checklist & clickable timestamped verdicts */
.dshv-crit-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border-radius: 7px;
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.06));
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
}
.dshv-crit-item {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 11.5px;
  line-height: 1.38;
}
.dshv-crit-icon {
  flex-shrink: 0;
  font-size: 11px;
  line-height: 1.35;
  color: var(--dsw-alias-label-tertiary, #64748b);
}
.dshv-crit-icon.done { color: #16a34a; font-weight: 700; }

.dshv-verdict-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 6px 7px;
  border-radius: 7px;
  border: 1px solid transparent;
  text-align: left;
  background: transparent;
  color: inherit;
  font-family: inherit;
  width: 100%;
  box-sizing: border-box;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.dshv-verdict-item.clickable {
  cursor: pointer;
}
.dshv-verdict-item.clickable:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.10));
  border-color: var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
}
.dshv-verdict-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.dshv-verdict-time {
  font-size: 10.5px;
  color: var(--dsw-alias-label-tertiary, #64748b);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex-shrink: 0;
}

/* Transparent Navigator steering cards inside the Chat timeline */
[data-dshv-nav-msg="1"] {
  border-left: 3px solid #0284c7 !important;
  box-shadow: inset 0 0 0 1px rgba(2,132,199,0.22);
  border-radius: 10px;
}
[data-dshv-nav-msg="1"][data-dshv-nav-tone="warn"] {
  border-left-color: #d97706 !important;
  box-shadow: inset 0 0 0 1px rgba(217,119,6,0.26);
}
@keyframes dshvJumpFlash {
  0% { box-shadow: 0 0 0 0 rgba(2,132,199,0.65); }
  45% { box-shadow: 0 0 0 4px rgba(2,132,199,0.38); }
  100% { box-shadow: 0 0 0 0 rgba(2,132,199,0); }
}
.dshv-jump-flash {
  animation: dshvJumpFlash 1.6s ease-out;
}

/* ── Left Sidebar Native Nested Sessions Visual Tree ── */
[data-dshv-tree-group="1"] {
  display: flex !important;
  flex-direction: column !important;
}
[data-dshv-tree-group="1"] > [class*="projectRow"] {
  order: -100000 !important;
}
[data-dshv-tree-group="1"] > [role="group"] {
  order: -50000 !important;
}
[data-dshv-tree-group="1"] > [data-row-key^="overflow:"] {
  order: 1000000 !important;
}
.dshv-row-marks {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: 3px;
  flex-shrink: 0;
}
.dshv-row-mark {
  font-size: 10px;
  font-weight: 700;
  color: #0284c7;
  line-height: 1;
}
.dshv-row-mark.warn { color: #d97706; }
.dshv-row-mark.muted { color: var(--dsw-alias-label-tertiary, #64748b); }
.dshv-collapse-btn {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #64748b);
  width: 16px;
  height: 16px;
  padding: 0;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.12s ease, color 0.12s ease, transform 0.14s ease;
}
.dshv-collapse-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.18));
  color: var(--dsw-alias-label-primary, inherit);
}
.dshv-collapse-btn svg {
  display: block;
  transition: transform 0.14s ease;
}
.dshv-collapse-btn[data-collapsed="true"] svg {
  transform: rotate(-90deg);
}
.dshv-collapse-action {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #64748b);
  height: 20px;
  min-width: 20px;
  padding: 0 4px;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  font-size: 10.5px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.12s ease, color 0.12s ease;
}
.dshv-collapse-action:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.18));
  color: var(--dsw-alias-label-primary, inherit);
}
.dshv-collapse-action svg {
  display: block;
  transition: transform 0.14s ease;
}
.dshv-collapse-action[data-collapsed="true"] svg {
  transform: rotate(-90deg);
}
/* Avoid duplicate chevrons: only show hover quick-action chevron when DSH status dots occupy the leading slot */
[class*="sessionRow"]:has(.dshv-collapse-btn) .dshv-collapse-action {
  display: none;
}
.dshv-collapsed-pill {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0 5px;
  height: 16px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  background: rgba(128,128,128,0.16);
  color: var(--dsw-alias-label-secondary, #64748b);
  flex-shrink: 0;
}
.dshv-hover-meta {
  margin-top: 5px;
  padding-top: 5px;
  border-top: 1px solid rgba(255,255,255,0.14);
  font-size: 11px;
  color: var(--dsw-alias-hovercard-label-secondary, rgba(255,255,255,0.78));
  display: flex;
  flex-direction: column;
  gap: 2px;
}
`;

    // ── Helpers ──────────────────────────────────────────────────────────────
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

    function shortModel(raw) {
      if (!raw) return '—';
      const s = String(raw).trim();
      const parts = s.split('/');
      const last = parts[parts.length - 1] || s;
      return last.length > 18 ? `${last.slice(0, 17)}…` : last;
    }

    function formatRamCompact(mb) {
      if (mb === null || mb === undefined || !Number.isFinite(Number(mb))) return 'RAM';
      const n = Number(mb);
      if (n >= 1024) return `${(n / 1024).toFixed(1)}G`;
      return `${Math.round(n)}M`;
    }

    function formatCreditsCompact(credits) {
      if (credits === null || credits === undefined || !Number.isFinite(Number(credits))) return '—';
      const n = Number(credits);
      if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
      return `${Math.round(n)}`;
    }

    function formatDaysUntilRenewalDay(dayOfMonth) {
      const d = Number(dayOfMonth);
      if (!Number.isInteger(d) || d < 1 || d > 31) return null;
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate();
      let target = new Date(today.getFullYear(), today.getMonth(), Math.min(d, daysInMonth(today.getFullYear(), today.getMonth())));
      if (target < today) {
        const ny = today.getMonth() === 11 ? today.getFullYear() + 1 : today.getFullYear();
        const nm = (today.getMonth() + 1) % 12;
        target = new Date(ny, nm, Math.min(d, daysInMonth(ny, nm)));
      }
      const days = Math.round((target.getTime() - today.getTime()) / 86_400_000);
      if (days === 0) return 'renews today';
      return days === 1 ? 'in 1 day' : `in ${days} days`;
    }

    function formatCountdownShort(iso) {
      if (!iso) return '';
      const diff = Math.round((Date.parse(iso) - Date.now()) / 1000);
      if (diff <= 0) return 'now';
      if (diff < 60) return `${diff}s`;
      const m = Math.floor(diff / 60);
      const s = diff % 60;
      return s > 0 ? `${m}m ${s}s` : `${m}m`;
    }

    function formatLocalVerdictTime(iso) {
      if (!iso) return { short: '', full: '' };
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return { short: '', full: '' };
      const now = new Date();
      const sameDay = d.getFullYear() === now.getFullYear()
        && d.getMonth() === now.getMonth()
        && d.getDate() === now.getDate();
      try {
        const short = sameDay
          ? new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(d)
          : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
        const full = new Intl.DateTimeFormat(undefined, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }).format(d);
        return { short, full };
      } catch {
        return { short: d.toLocaleTimeString(), full: d.toLocaleString() };
      }
    }

    /**
     * Find a Navigator steering message in the active Chat timeline by verdict ID (or note prefix),
     * scroll it smoothly into view, and flash a subtle highlight ring.
     */
    function jumpToVerdictInChat(verdict) {
      if (!verdict || typeof document === 'undefined') return false;
      window.__dshvAllowScrollUntil = Date.now() + 900;
      const vid = verdict.id || '';
      let target = vid ? document.querySelector(`[data-dshv-verdict-id="${String(vid).replace(/["\\]/g, '\\$&')}"]`) : null;

      if (!target) {
        const noteNeedle = verdict.note ? String(verdict.note).trim().slice(0, 48) : '';
        const candidates = document.querySelectorAll('main p, main div, [data-phase="active"] p, [data-phase="active"] div');
        let best = null;
        for (const el of candidates) {
          if (el.closest('.dshv-popover')) continue;
          const txt = el.textContent || '';
          if (vid && txt.includes(vid)) {
            if (!best || txt.length < best.textContent.length) best = el;
          } else if (!best && noteNeedle.length >= 16 && txt.includes(noteNeedle) && /\[NAVIGATOR|\[DRIVER↔NAVIGATOR/i.test(txt)) {
            best = el;
          }
        }
        target = best;
      }

      if (!target) return false;
      const card = target.closest('[data-dshv-nav-msg="1"]') || target;
      try {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.classList.remove('dshv-jump-flash');
        void card.offsetWidth;
        card.classList.add('dshv-jump-flash');
        setTimeout(() => card.classList.remove('dshv-jump-flash'), 1700);
      } catch {}
      return true;
    }

    /**
     * Lightweight DOM observer that visually styles Navigator steering bubbles in the Chat timeline
     * and attaches `data-dshv-verdict-id` anchors so verdicts in the Pair popover can jump right to them.
     */
    function startChatSteerHighlighter() {
      let rafId = null;
      let disposed = false;

      const scan = () => {
        rafId = null;
        if (disposed || typeof document === 'undefined') return;
        const root = document.querySelector('[data-phase="active"]') || document.body;
        if (!root) return;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const val = node.nodeValue;
          if (!val || (!val.includes('[NAVIGATOR') && !val.includes('[DRIVER↔NAVIGATOR'))) continue;
          const el = node.parentElement;
          if (!el || el.closest('.dshv-popover')) continue;
          // Find the nearest compact message bubble container (avoid tagging whole scroll container)
          let bubble = el;
          for (let depth = 0; depth < 4 && bubble.parentElement; depth += 1) {
            const parent = bubble.parentElement;
            if ((parent.textContent || '').length > (bubble.textContent || '').length + 80) break;
            bubble = parent;
          }
          if (bubble.getAttribute('data-dshv-nav-msg') !== '1') {
            bubble.setAttribute('data-dshv-nav-msg', '1');
            const isWarn = /interrupt_and_redirect|escalate_to_user/i.test(val);
            bubble.setAttribute('data-dshv-nav-tone', isWarn ? 'warn' : 'info');
          }
          const vidMatch = val.match(/\b(vrd-[a-f0-9]+)\b/i);
          if (vidMatch && !bubble.getAttribute('data-dshv-verdict-id')) {
            bubble.setAttribute('data-dshv-verdict-id', vidMatch[1]);
          }
        }
      };

      const schedule = () => {
        if (disposed || rafId !== null) return;
        rafId = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(scan) : setTimeout(scan, 32);
      };

      let observer = null;
      if (typeof MutationObserver !== 'undefined' && document.body) {
        observer = new MutationObserver(schedule);
        observer.observe(document.body, { childList: true, subtree: true });
      }
      schedule();

      return () => {
        disposed = true;
        if (observer) observer.disconnect();
        if (rafId !== null) {
          if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
          else clearTimeout(rafId);
        }
      };
    }

    function ramSeverity(totalMb, softMb, hardMb, pressure) {
      if (pressure === 'critical' || (hardMb && totalMb >= hardMb)) return 'danger';
      if (pressure === 'warn' || (softMb && totalMb >= softMb)) return 'warn';
      return 'ok';
    }

    function matchModelKey(raw, models) {
      if (!raw || !models.length) return '';
      const exact = models.find((m) => m.key === raw || m.model === raw);
      return exact ? exact.key : '';
    }

    // ── Shared Live Hub (single EventSource + debounced badge/rguard cache) ──
    function createVaultClientHub() {
      let badges = {};
      let badgesJson = '{}';
      let rguardSummary = null;
      let rguardJson = 'null';
      let preferredNavigatorModel = null;
      let sidecarOnline = false;
      let badgeVersion = 0;
      let stateVersion = 0;
      let rguardVersion = 0;
      const badgeListeners = new Set();
      const stateListeners = new Set();
      const rguardListeners = new Set();
      const collapseListeners = new Set();

      const loadCollapsed = () => {
        try {
          const raw = window.localStorage?.getItem(COLLAPSED_STORAGE_KEY);
          if (!raw) return new Set();
          const arr = JSON.parse(raw);
          return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
        } catch {
          return new Set();
        }
      };
      const collapsedParents = loadCollapsed();
      const saveCollapsed = () => {
        try {
          window.localStorage?.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify([...collapsedParents]));
        } catch {}
      };
      const emitCollapse = () => {
        for (const fn of collapseListeners) { try { fn(); } catch {} }
      };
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
      const emitRguard = () => {
        rguardVersion += 1;
        for (const fn of rguardListeners) { try { fn(rguardVersion); } catch {} }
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
          const nextRg = data.rguardSummary || null;
          const nextRgJson = JSON.stringify(nextRg);
          if (data.preferredNavigatorModel) preferredNavigatorModel = data.preferredNavigatorModel;

          const badgesChanged = nextJson !== badgesJson || nextOnline !== sidecarOnline;
          const rgChanged = nextRgJson !== rguardJson || nextOnline !== sidecarOnline;

          badges = nextBadges;
          badgesJson = nextJson;
          rguardSummary = nextRg;
          rguardJson = nextRgJson;
          sidecarOnline = nextOnline;

          if (badgesChanged) emitBadges();
          if (rgChanged) emitRguard();
          if (forceStateEmit || badgesChanged) emitState();
        } catch {
          if (sidecarOnline) {
            sidecarOnline = false;
            emitBadges();
            emitRguard();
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
        }, 180);
      };

      const connectSse = () => {
        if (disposed || typeof EventSource === 'undefined') return;
        try {
          es = new EventSource(`${API_BASE}/events`);
          es.onopen = () => {
            if (!sidecarOnline) {
              sidecarOnline = true;
              emitBadges();
              emitRguard();
            }
            fetchBadges(true);
          };
          es.onmessage = (ev) => {
            let parsed = null;
            try { parsed = JSON.parse(ev.data); } catch {}
            if (parsed?.type === 'rguard_watchdog' && parsed.watchdog) {
              const wd = parsed.watchdog;
              const allowed = Array.isArray(wd.allowed_units) ? wd.allowed_units : Array.isArray(wd.allow_units) ? wd.allow_units : [];
              rguardSummary = {
                active: true,
                totalMb: wd.tree_mem_mb ?? wd.total_mb ?? null,
                warnMb: wd.thresholds?.warn_mb ?? wd.soft_mb ?? null,
                termMb: wd.thresholds?.term_mb ?? wd.hard_mb ?? null,
                killMb: wd.thresholds?.kill_mb ?? wd.hard_mb ?? null,
                tier: wd.tier ?? null,
                pressure: wd.pressure_label ?? wd.pressure ?? null,
                procCount: wd.proc_count ?? null,
                allowCount: allowed.length,
                killsCount: rguardSummary?.killsCount || 0,
                warningsCount: rguardSummary?.warningsCount || 0,
              };
              rguardJson = JSON.stringify(rguardSummary);
              emitRguard();
              scheduleRefresh(false);
              return;
            }
            scheduleRefresh(true);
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

      const countHiddenDescendants = (parentSid) => {
        if (!parentSid) return 0;
        const childrenByParent = new Map();
        for (const [sid, info] of Object.entries(badges || {})) {
          const p = info?.nested?.parentDshSessionId;
          if (!p || p === sid) continue;
          if (!childrenByParent.has(p)) childrenByParent.set(p, []);
          childrenByParent.get(p).push(sid);
        }
        const seen = new Set([parentSid]);
        const queue = [...(childrenByParent.get(parentSid) || [])];
        let count = 0;
        while (queue.length > 0) {
          const cur = queue.shift();
          if (seen.has(cur)) continue;
          seen.add(cur);
          count += 1;
          for (const ch of childrenByParent.get(cur) || []) queue.push(ch);
        }
        return count;
      };

      return {
        getBadges: () => badges,
        getRguardSummary: () => rguardSummary,
        getPreferredNavigatorModel: () => preferredNavigatorModel,
        isOnline: () => sidecarOnline,
        isCollapsed: (sid) => Boolean(sid && collapsedParents.has(sid)),
        toggleCollapsed(sid) {
          if (!sid) return false;
          if (collapsedParents.has(sid)) collapsedParents.delete(sid);
          else collapsedParents.add(sid);
          saveCollapsed();
          emitCollapse();
          return collapsedParents.has(sid);
        },
        countDescendants: (sid) => countHiddenDescendants(sid),
        subscribeCollapse(fn) {
          collapseListeners.add(fn);
          return () => collapseListeners.delete(fn);
        },
        refresh: () => fetchBadges(true),
        subscribeBadges(fn) {
          badgeListeners.add(fn);
          return () => badgeListeners.delete(fn);
        },
        subscribeState(fn) {
          stateListeners.add(fn);
          return () => stateListeners.delete(fn);
        },
        subscribeRguard(fn) {
          rguardListeners.add(fn);
          return () => rguardListeners.delete(fn);
        },
        dispose() {
          disposed = true;
          clearTimeout(reconnectTimer);
          clearTimeout(debounceTimer);
          clearInterval(pollTimer);
          try { es?.close(); } catch {}
          badgeListeners.clear();
          stateListeners.clear();
          rguardListeners.clear();
          collapseListeners.clear();
        },
      };
    }

    // ── Anchored Viewport-Clamped Popover Surface (flips above when near bottom!) ──
    function PopoverSurface({ anchorRef, width = 290, onClose, children, testId }) {
      const popRef = useRef(null);
      const [pos, setPos] = useState(null);

      const updatePos = useCallback(() => {
        const el = anchorRef?.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const vw = window.innerWidth || 1200;
        const vh = window.innerHeight || 800;
        const effWidth = Math.min(width, vw - 24);
        const alignRight = rect.left > vw * 0.45;
        const rawLeft = alignRight ? rect.right - effWidth : rect.left;
        const left = Math.max(12, Math.min(rawLeft, vw - effWidth - 12));

        const spaceBelow = vh - rect.bottom - 14;
        const spaceAbove = rect.top - 14;
        const openAbove = spaceBelow < 280 && spaceAbove > spaceBelow;

        if (openAbove) {
          setPos({
            left,
            bottom: Math.max(12, vh - rect.top + 6),
            top: undefined,
            width: effWidth,
            maxHeight: Math.max(140, Math.min(440, spaceAbove)),
          });
        } else {
          setPos({
            left,
            top: Math.max(12, rect.bottom + 6),
            bottom: undefined,
            width: effWidth,
            maxHeight: Math.max(120, Math.min(440, spaceBelow)),
          });
        }
      }, [anchorRef, width]);

      useEffect(() => {
        updatePos();
        const onScroll = (e) => {
          if (popRef.current && e?.target && popRef.current.contains(e.target)) return;
          updatePos();
        };
        window.addEventListener('resize', updatePos);
        window.addEventListener('scroll', onScroll, true);
        return () => {
          window.removeEventListener('resize', updatePos);
          window.removeEventListener('scroll', onScroll, true);
        };
      }, [updatePos]);

      useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') onClose(); };
        const onPointer = (e) => {
          const t = e.target;
          if (popRef.current?.contains(t)) return;
          if (anchorRef?.current?.contains(t)) return;
          onClose();
        };
        document.addEventListener('keydown', onKey);
        document.addEventListener('pointerdown', onPointer, true);
        return () => {
          document.removeEventListener('keydown', onKey);
          document.removeEventListener('pointerdown', onPointer, true);
        };
      }, [anchorRef, onClose]);

      if (!pos) return null;

      const style = {
        left: `${pos.left}px`,
        width: `${pos.width}px`,
        maxHeight: `${pos.maxHeight}px`,
        ...(pos.top !== undefined ? { top: `${pos.top}px` } : { bottom: `${pos.bottom}px` }),
      };

      const node = h(
        'div',
        {
          ref: popRef,
          className: 'dshv-popover',
          role: 'dialog',
          'data-dshv-popover': testId || 'popover',
          style,
        },
        children
      );

      if (ReactDOM && typeof ReactDOM.createPortal === 'function' && document.body) {
        return ReactDOM.createPortal(node, document.body);
      }
      return node;
    }

    const noopSessionsHook = () => undefined;

    // ── Header Pair Pill + Minimal Popover (also reused in Hero options!) ────
    function PairControl({ sessionId, useSessions, ctx, hub, isOpen, onToggleOpen, onClose, compact = false }) {
      const btnRef = useRef(null);
      const useSess = typeof useSessions === 'function' ? useSessions : noopSessionsHook;
      const sessionSummary = useSess((s) => (sessionId ? s?.byId?.[sessionId] : undefined));
      const [, setBadgeTick] = useState(0);
      const [wsVersion, setWsVersion] = useState(0);
      const [state, setState] = useState(null);
      const [busyKey, setBusyKey] = useState(null);
      const [notice, setNotice] = useState(null);
      const [selectedNav, setSelectedNav] = useState('');
      const [showModelEdit, setShowModelEdit] = useState(false);
      const [cadenceDraft, setCadenceDraft] = useState(12);
      const [verdictLimit, setVerdictLimit] = useState(10);
      const cadenceTimerRef = useRef(null);

      const sessionIdRef = useRef(sessionId);
      sessionIdRef.current = sessionId;
      const verdictLimitRef = useRef(verdictLimit);
      verdictLimitRef.current = verdictLimit;
      const reqSeqRef = useRef(0);
      const abortRef = useRef(null);

      useEffect(() => hub.subscribeBadges(() => setBadgeTick((v) => v + 1)), [hub]);
      useEffect(() => {
        const unsub = ctx.workspaces?.list?.subscribe?.(() => setWsVersion((v) => v + 1));
        return typeof unsub === 'function' ? unsub : undefined;
      }, [ctx]);

      const badge = sessionId ? hub.getBadges()[sessionId] : null;
      const isPaired = Boolean(badge?.hasCharter || state?.copilot?.activeCharter);
      const sidecarOnline = hub.isOnline();

      const loadPairState = useCallback(async (explicitLimit = null) => {
        const targetSid = sessionIdRef.current;
        if (!targetSid) return;
        const limit = explicitLimit ?? verdictLimitRef.current;
        const seq = ++reqSeqRef.current;
        if (abortRef.current) { try { abortRef.current.abort(); } catch {} }
        const ac = new AbortController();
        abortRef.current = ac;
        try {
          const data = await apiJson(
            `/state?sessionId=${encodeURIComponent(targetSid)}&verdictLimit=${encodeURIComponent(String(limit))}`,
            { signal: ac.signal }
          );
          if (seq !== reqSeqRef.current || sessionIdRef.current !== targetSid) return;
          setState(data);
          const srvCadence = Number(data?.copilot?.activeCharter?.cadenceSteps ?? data?.preferredCadenceSteps ?? data?.copilot?.preferredCadenceSteps);
          if (Number.isFinite(srvCadence) && srvCadence >= 1) {
            setCadenceDraft(srvCadence);
          }
          const catalog = data.models || [];
          setSelectedNav((cur) => {
            if (cur && catalog.some((m) => m.key === cur)) return cur;
            const pref = matchModelKey(data.preferredNavigatorModel || data.navigator?.model, catalog);
            if (pref) return pref;
            return catalog[1]?.key || catalog[0]?.key || data.preferredNavigatorModel || data.navigator?.model || '';
          });
        } catch (err) {
          if (err?.name === 'AbortError' || seq !== reqSeqRef.current) return;
          setNotice({ tone: 'danger', text: err.message });
        }
      }, []);

      // Reset on session change
      useEffect(() => {
        setState(null);
        setNotice(null);
        setBusyKey(null);
        setShowModelEdit(false);
        setVerdictLimit(10);
        return () => { if (abortRef.current) { try { abortRef.current.abort(); } catch {} } };
      }, [sessionId]);

      useEffect(() => {
        if (!isOpen || !sessionId) return;
        loadPairState();
        return hub.subscribeState(() => loadPairState());
      }, [isOpen, sessionId, loadPairState, hub]);

      const run = async (key, fn, okText = null) => {
        const captured = sessionIdRef.current;
        setBusyKey(key);
        setNotice(null);
        try {
          const out = await fn();
          if (sessionIdRef.current !== captured) return out;
          if (okText) {
            const msg = typeof okText === 'function' ? okText(out) : okText;
            if (msg) setNotice(typeof msg === 'object' ? msg : { tone: 'ok', text: String(msg) });
          }
          await hub.refresh();
          return out;
        } catch (err) {
          if (sessionIdRef.current === captured) {
            setNotice({ tone: 'danger', text: err.message });
          }
          return null;
        } finally {
          if (sessionIdRef.current === captured) setBusyKey(null);
        }
      };

      const workspaceInfo = useMemo(() => {
        try {
          const list = ctx.workspaces?.list?.getSnapshot?.()?.items || [];
          const found = list.find((w) => Array.isArray(w.sessionIds) && w.sessionIds.includes(sessionId));
          if (found) return { id: found.workspaceId, path: found.path };
        } catch {}
        return { id: null, path: sessionSummary?.cwd || null };
      }, [ctx, sessionId, sessionSummary?.cwd, wsVersion]);

      const charter = state?.copilot?.activeCharter || null;
      const models = state?.models || [];
      const verdicts = state?.copilot?.recentVerdicts || [];
      const totalVerdicts = Number(state?.copilot?.totalVerdicts ?? verdicts.length);
      const disabled = busyKey !== null || !sidecarOnline || !sessionId;

      const driverDisplay = shortModel(charter?.driverModel || badge?.driverModel);
      const navDisplay = shortModel(charter?.navigatorModel || badge?.navigatorModel);

      const liveSessionModel = useMemo(() => {
        try {
          const binding = ctx.sessions?.binding?.(sessionId);
          const ms = binding?.session?.projections?.faceOf?.('modelSelection')?.getSnapshot?.();
          const sel = ms?.next || ms?.pending || ms?.lastUsed;
          if (sel?.provider && sel?.model) return `${sel.provider}/${sel.model}`;
        } catch {}
        return null;
      }, [ctx, sessionId, isOpen]);

      const handleTogglePair = () => {
        if (!sessionId) return;
        const nextEnabled = !isPaired;
        run(
          'toggle',
          () => apiJson('/pair/toggle', {
            method: 'POST',
            body: {
              sessionId,
              enabled: nextEnabled,
              driverModel: liveSessionModel || undefined,
              navigatorModel: selectedNav || undefined,
              title: sessionSummary?.title || 'Pair Session',
              workspaceId: workspaceInfo.id,
              workspacePath: workspaceInfo.path,
            },
          }),
          nextEnabled ? 'Pair Mode enabled' : 'Pair Mode turned off'
        );
      };

      const handleDriverSelectChange = (e) => {
        const nextModel = e.target.value;
        if (!isPaired || !sessionId || !nextModel) return;
        run(
          'drv-model',
          () => apiJson('/copilot/models', { method: 'POST', body: { sessionId, driverModel: nextModel } }),
          (out) => out?.modelSwitched
            ? `Driver switched live to ${shortModel(nextModel)}`
            : { tone: 'warn', text: `Driver set to ${shortModel(nextModel)} (live model unchanged)` }
        );
      };

      const handleNavSelectChange = (e) => {
        const nextModel = e.target.value;
        setSelectedNav(nextModel);
        if (!isPaired) {
          apiJson('/pair/preferred-model', { method: 'POST', body: { navigatorModel: nextModel } }).catch(() => {});
        } else if (sessionId) {
          run('nav-model', () => apiJson('/copilot/models', { method: 'POST', body: { sessionId, navigatorModel: nextModel } }), 'Navigator model updated');
        }
      };

      const commitCadence = useCallback((steps) => {
        const n = Math.max(4, Math.min(30, Math.round(Number(steps) || 12)));
        if (!isPaired) {
          apiJson('/pair/preferred-model', { method: 'POST', body: { cadenceSteps: n } }).catch(() => {});
        } else if (sessionId) {
          apiJson('/copilot/models', { method: 'POST', body: { sessionId, cadenceSteps: n } })
            .then(() => loadPairState())
            .catch((err) => setNotice({ tone: 'danger', text: err.message }));
        }
      }, [isPaired, sessionId, loadPairState]);

      const handleCadenceInput = (e) => {
        const val = Number(e.target.value);
        setCadenceDraft(val);
        if (cadenceTimerRef.current) clearTimeout(cadenceTimerRef.current);
        cadenceTimerRef.current = setTimeout(() => {
          cadenceTimerRef.current = null;
          commitCadence(val);
        }, 220);
      };

      useEffect(() => () => {
        if (cadenceTimerRef.current) clearTimeout(cadenceTimerRef.current);
      }, []);

      const cadenceTag = cadenceDraft <= 8 ? 'Frequent' : cadenceDraft <= 16 ? 'Balanced' : 'Relaxed';
      const renderCadenceSlider = () => h(
        'div',
        { className: 'dshv-cadence-box' },
        h(
          'div',
          { className: 'dshv-cadence-head' },
          h('label', { className: 'dshv-label', style: { margin: 0 } }, 'Check frequency'),
          h('span', { className: 'dshv-muted dshv-mono', style: { fontSize: 10.5 } }, `every ${cadenceDraft} steps · ${cadenceTag}`)
        ),
        h('input', {
          type: 'range',
          className: 'dshv-range',
          min: 4,
          max: 30,
          step: 2,
          value: Math.max(4, Math.min(30, cadenceDraft)),
          disabled: !sidecarOnline,
          title: 'How many Driver tool calls between automatic Navigator checks',
          onChange: handleCadenceInput,
        }),
        h(
          'div',
          { className: 'dshv-cadence-scale' },
          h('span', null, 'Frequent (4)'),
          h('span', null, 'Balanced (12)'),
          h('span', null, 'Relaxed (30)')
        )
      );

      const pillLabel = isPaired
        ? (compact ? `${driverDisplay} ↔ ${navDisplay}` : `${driverDisplay} ↔ ${navDisplay}`)
        : 'Pair';

      return h(
        React.Fragment,
        null,
        h(
          'button',
          {
            ref: btnRef,
            type: 'button',
            className: 'dshv-hdr-pill',
            'data-dshv-trigger': 'pair',
            'data-open': String(isOpen),
            'data-active': String(isPaired),
            title: isPaired
              ? `Pair Mode active: ${charter?.driverModel || badge?.driverModel || '?'} ↔ ${charter?.navigatorModel || badge?.navigatorModel || '?'}`
              : 'Toggle Pair Mode (Driver ↔ Navigator)',
            onClick: onToggleOpen,
          },
          h('span', { style: { fontSize: 12, lineHeight: 1 } }, '⇄'),
          h('span', { className: 'dshv-hdr-text' }, pillLabel),
          isPaired ? h('span', { className: 'dshv-dot' }) : null
        ),
        isOpen
          ? h(
              PopoverSurface,
              { anchorRef: btnRef, width: isPaired ? 320 : 264, onClose, testId: 'pair' },
              // Header + sleek ON/OFF switch
              h(
                'div',
                { className: 'dshv-pop-head' },
                h(
                  'span',
                  { className: 'dshv-pop-title' },
                  h('span', null, '⇄'),
                  'Pair Mode',
                  !sidecarOnline ? h('span', { className: 'dshv-badge danger' }, 'Offline') : null
                ),
                h('button', {
                  type: 'button',
                  role: 'switch',
                  'aria-checked': String(isPaired),
                  'aria-label': 'Toggle Pair Mode',
                  className: 'dshv-switch',
                  disabled,
                  onClick: handleTogglePair,
                })
              ),

              notice
                ? h(
                    'div',
                    { className: `dshv-notice ${notice.tone || 'ok'}` },
                    h('span', null, String(notice.text ?? '')),
                    h('button', {
                      type: 'button',
                      style: { border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', padding: '0 2px', opacity: 0.7 },
                      onClick: () => setNotice(null),
                    }, '×')
                  )
                : null,

              // ── OFF state: literally 1 Navigator dropdown + calm hint ──
              !isPaired
                ? h(
                    React.Fragment,
                    null,
                    h(
                      'div',
                      null,
                      h('label', { className: 'dshv-label' }, 'Navigator model'),
                      models.length > 0
                        ? h(
                            'select',
                            { className: 'dshv-select', value: selectedNav, disabled: !sidecarOnline, onChange: handleNavSelectChange },
                            models.map((m) => h('option', { key: m.key, value: m.key }, m.label))
                          )
                        : h('div', { className: 'dshv-muted' }, selectedNav || 'Using configured default Navigator')
                    ),
                    renderCadenceSlider(),
                    h(
                      'div',
                      { className: 'dshv-muted' },
                      'Peer model watches tool steps automatically. The agent sets its own goal & criteria.'
                    )
                  )
                : // ── ON state: compact observer view ──
                  h(
                    React.Fragment,
                    null,
                    h(
                      'div',
                      { className: 'dshv-pair-strip' },
                      h(
                        'div',
                        { style: { minWidth: 0 } },
                        h('div', { className: 'dshv-role-k' }, 'Driver'),
                        h('div', { className: 'dshv-role-v', title: charter?.driverModel || badge?.driverModel }, driverDisplay)
                      ),
                      h('span', { className: 'dshv-muted', style: { fontSize: 13 } }, '⇄'),
                      h(
                        'div',
                        { style: { minWidth: 0, textAlign: 'right' } },
                        h('div', { className: 'dshv-role-k' }, 'Navigator'),
                        h('div', { className: 'dshv-role-v', title: charter?.navigatorModel || badge?.navigatorModel }, navDisplay)
                      )
                    ),

                    h(
                      'div',
                      { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dshv-btn sm',
                          disabled,
                          onClick: () => run(
                            'swap',
                            () => apiJson('/copilot/swap', { method: 'POST', body: { sessionId, reason: 'Manual swap from Pair header' } }),
                            (out) => out?.modelSwitched
                              ? `Swapped live to ${shortModel(out.currentDriver)}`
                              : { tone: 'warn', text: out?.modelSwitchError ? `Swap failed: ${out.modelSwitchError}` : `Roles swapped (${shortModel(out?.currentDriver)} ↔ ${shortModel(out?.currentNavigator)})` }
                          ),
                        },
                        busyKey === 'swap' ? 'Swapping…' : '⇄ Swap'
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dshv-btn sm',
                          disabled,
                          onClick: () => run(
                            'review',
                            () => apiJson('/copilot/review', { method: 'POST', body: { sessionId } }),
                            (out) => out?.skipped
                              ? { tone: 'warn', text: `Navigator skipped: ${out.reason || 'not configured'}` }
                              : `Verdict: ${out?.verdict?.decision || 'done'}`
                          ),
                        },
                        busyKey === 'review' ? 'Reviewing…' : 'Ask Navigator'
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dshv-btn sm',
                          style: { marginLeft: 'auto' },
                          onClick: () => setShowModelEdit((v) => !v),
                        },
                        showModelEdit ? 'Done' : 'Model'
                      )
                    ),

                    showModelEdit && models.length > 0
                      ? h(
                          'div',
                          { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                          h(
                            'div',
                            null,
                            h('label', { className: 'dshv-label' }, 'Driver model (live)'),
                            h(
                              'select',
                              {
                                className: 'dshv-select',
                                value: matchModelKey(charter?.driverModel, models) || '',
                                disabled,
                                onChange: handleDriverSelectChange,
                              },
                              models.map((m) => h('option', { key: m.key, value: m.key }, m.label))
                            )
                          ),
                          h(
                            'div',
                            null,
                            h('label', { className: 'dshv-label' }, 'Navigator model'),
                            h(
                              'select',
                              {
                                className: 'dshv-select',
                                value: matchModelKey(charter?.navigatorModel || selectedNav, models) || selectedNav,
                                disabled,
                                onChange: handleNavSelectChange,
                              },
                              models.map((m) => h('option', { key: m.key, value: m.key }, m.label))
                            )
                          )
                        )
                      : null,

                    renderCadenceSlider(),

                    charter?.goal
                      ? h(
                          'div',
                          { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary, #475569)' } },
                          charter.goal
                        )
                      : null,

                    charter?.acceptanceCriteria?.length > 0
                      ? h(
                          'div',
                          { className: 'dshv-crit-list', title: 'Checklist tracked automatically by Driver & Navigator' },
                          h('div', { className: 'dshv-role-k' }, 'Charter Checklist'),
                          charter.acceptanceCriteria.map((ac) =>
                            h(
                              'div',
                              { key: ac.id, className: 'dshv-crit-item' },
                              h('span', { className: `dshv-crit-icon ${ac.verified ? 'done' : ''}`, 'aria-hidden': true }, ac.verified ? '✓' : '○'),
                              h('span', { style: ac.verified ? { opacity: 0.68 } : undefined }, ac.text)
                            )
                          )
                        )
                      : null,

                    verdicts.length > 0
                      ? h(
                          'div',
                          { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                          h('hr', { className: 'dshv-sep' }),
                          h(
                            'div',
                            { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
                            h('div', { className: 'dshv-role-k' }, `Recent Verdicts (${totalVerdicts})`),
                            h('span', { className: 'dshv-muted', style: { fontSize: 10 } }, 'Click steer to jump')
                          ),
                          verdicts.map((v) => {
                            const ts = formatLocalVerdictTime(v.at);
                            const hasChatAnchor = v.decision !== 'approve_continue';
                            return h(
                              hasChatAnchor ? 'button' : 'div',
                              {
                                key: v.id,
                                ...(hasChatAnchor ? { type: 'button' } : {}),
                                className: `dshv-verdict-item ${hasChatAnchor ? 'clickable' : ''}`,
                                title: hasChatAnchor
                                  ? `${ts.full ? `${ts.full} · ` : ''}Jump to this steering message in Chat`
                                  : ts.full || undefined,
                                ...(hasChatAnchor
                                  ? {
                                      onClick: () => {
                                        onClose();
                                        setTimeout(() => jumpToVerdictInChat(v), 40);
                                      },
                                    }
                                  : {}),
                              },
                              h(
                                'div',
                                { className: 'dshv-verdict-head' },
                                h(
                                  'span',
                                  { className: `dshv-badge ${v.decision === 'approve_continue' ? 'ok' : v.decision === 'swap_roles' ? 'info' : 'warn'}` },
                                  v.decision
                                ),
                                ts.short ? h('span', { className: 'dshv-verdict-time', title: ts.full }, ts.short) : null
                              ),
                              v.note ? h('div', { style: { fontSize: 11, lineHeight: 1.38 } }, v.note) : null
                            );
                          }),
                          totalVerdicts > verdicts.length
                            ? h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'dshv-btn sm',
                                  style: { width: '100%', marginTop: 2 },
                                  onClick: () => {
                                    const nextLimit = verdictLimit + 10;
                                    setVerdictLimit(nextLimit);
                                    loadPairState(nextLimit);
                                  },
                                },
                                `Show more (+${Math.min(10, totalVerdicts - verdicts.length)})`
                              )
                            : null
                        )
                      : h('div', { className: 'dshv-muted' }, `Watching steps (every ${charter?.cadenceSteps || cadenceDraft || 12} calls, loops & errors).`)
                  )
            )
          : null
      );
    }

    // ── Header Conditional Wake Pill (ONLY shown when agent has >=1 pending wakeup!) ──
    function WakeControl({ sessionId, hub, isOpen, onToggleOpen, onClose }) {
      const btnRef = useRef(null);
      const [, setBadgeTick] = useState(0);
      const [, setClockTick] = useState(0);
      const [wakeups, setWakeups] = useState([]);
      const [busyId, setBusyId] = useState(null);
      const [errText, setErrText] = useState(null);

      const sessionIdRef = useRef(sessionId);
      sessionIdRef.current = sessionId;
      const reqSeqRef = useRef(0);
      const abortRef = useRef(null);

      useEffect(() => hub.subscribeBadges(() => setBadgeTick((v) => v + 1)), [hub]);

      const badge = sessionId ? hub.getBadges()[sessionId] : null;
      const pendingCount = badge?.pendingWakeups || 0;

      const loadWakeups = useCallback(async () => {
        const targetSid = sessionIdRef.current;
        if (!targetSid) return;
        const seq = ++reqSeqRef.current;
        if (abortRef.current) { try { abortRef.current.abort(); } catch {} }
        const ac = new AbortController();
        abortRef.current = ac;
        try {
          const data = await apiJson(`/state?sessionId=${encodeURIComponent(targetSid)}`, { signal: ac.signal });
          if (seq !== reqSeqRef.current || sessionIdRef.current !== targetSid) return;
          setWakeups((data.wakeups || []).filter((w) => w.status === 'pending'));
        } catch {}
      }, []);

      useEffect(() => {
        setWakeups([]);
        setErrText(null);
        setBusyId(null);
        if (pendingCount > 0 || isOpen) loadWakeups();
        return () => { if (abortRef.current) { try { abortRef.current.abort(); } catch {} } };
      }, [sessionId, pendingCount, isOpen, loadWakeups]);

      useEffect(() => {
        if (pendingCount <= 0 && !isOpen) return;
        const unsub = hub.subscribeState(() => loadWakeups());
        const t = setInterval(() => setClockTick((n) => n + 1), 5000);
        return () => { unsub(); clearInterval(t); };
      }, [pendingCount, isOpen, hub, loadWakeups]);

      if (pendingCount <= 0 && !isOpen) return null;

      const nextTimer = wakeups.find((w) => w.kind === 'timer' && w.fireAt);
      const countdown = nextTimer ? formatCountdownShort(nextTimer.fireAt) : '';

      const handleCancel = async (id) => {
        const capturedSid = sessionIdRef.current;
        const wasLast = wakeups.length <= 1;
        setBusyId(id);
        setErrText(null);
        try {
          await apiJson('/wakeups/cancel', { method: 'POST', body: { id } });
          if (sessionIdRef.current === capturedSid) {
            if (wasLast) onClose();
            await hub.refresh();
          }
        } catch (err) {
          if (sessionIdRef.current === capturedSid) setErrText(err.message);
        } finally {
          if (sessionIdRef.current === capturedSid) setBusyId(null);
        }
      };

      return h(
        React.Fragment,
        null,
        h(
          'button',
          {
            ref: btnRef,
            type: 'button',
            className: 'dshv-hdr-pill',
            'data-dshv-trigger': 'wake',
            'data-open': String(isOpen),
            'data-active': 'true',
            title: 'Agent-scheduled autonomous wakeups for this session',
            onClick: onToggleOpen,
          },
          h('span', { style: { fontSize: 12, lineHeight: 1 } }, '⏱'),
          h('span', { className: 'dshv-hdr-text' }, countdown ? `${pendingCount} · ${countdown}` : `${pendingCount}`)
        ),
        isOpen
          ? h(
              PopoverSurface,
              { anchorRef: btnRef, width: 290, onClose, testId: 'wake' },
              h(
                'div',
                { className: 'dshv-pop-head' },
                h('span', { className: 'dshv-pop-title' }, '⏱ Agent Wakeups'),
                h('span', { className: 'dshv-badge info' }, `${wakeups.length} pending`)
              ),
              errText ? h('div', { className: 'dshv-notice danger' }, h('span', null, errText)) : null,
              wakeups.length === 0
                ? h('div', { className: 'dshv-muted' }, 'No pending wakeups for this session.')
                : h(
                    'div',
                    null,
                    wakeups.map((w) => {
                      const watchTarget = w.watchPath || w.filePath || '';
                      const metaLabel = w.kind === 'timer'
                        ? formatCountdownShort(w.fireAt)
                        : (w.kind === 'job_pid' || w.kind === 'process_exit')
                          ? `PID ${w.pid}`
                          : watchTarget.split('/').pop();
                      return h(
                        'div',
                        { key: w.id, className: 'dshv-list-row' },
                        h(
                          'div',
                          { style: { minWidth: 0, flex: 1 } },
                          h(
                            'div',
                            { style: { display: 'flex', alignItems: 'center', gap: 5 } },
                            h('span', { className: 'dshv-badge info' }, w.kind),
                            h('span', { className: 'dshv-muted dshv-mono' }, metaLabel)
                          ),
                          h('div', { style: { marginTop: 3, fontSize: 11.5 } }, w.prompt)
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dshv-btn sm danger',
                            disabled: busyId === w.id,
                            onClick: () => handleCancel(w.id),
                          },
                          busyId === w.id ? '…' : 'Cancel'
                        )
                      );
                    })
                  )
            )
          : null
      );
    }

    // ── Header RAM Guard Mini Progress-Bar Pill + Live Popover ───────────────
    function RamGuardControl({ hub, isOpen, onToggleOpen, onClose }) {
      const btnRef = useRef(null);
      const [, setRgTick] = useState(0);
      const [detail, setDetail] = useState(null);
      const abortRef = useRef(null);

      useEffect(() => hub.subscribeRguard(() => setRgTick((v) => v + 1)), [hub]);

      const loadDetail = useCallback(async () => {
        if (abortRef.current) { try { abortRef.current.abort(); } catch {} }
        const ac = new AbortController();
        abortRef.current = ac;
        try {
          const data = await apiJson('/rguard', { signal: ac.signal });
          setDetail(data.rguard || null);
        } catch {}
      }, []);

      useEffect(() => {
        if (!isOpen) return;
        loadDetail();
        const unsub = hub.subscribeRguard(() => loadDetail());
        return () => {
          unsub();
          if (abortRef.current) { try { abortRef.current.abort(); } catch {} }
        };
      }, [isOpen, loadDetail, hub]);

      const summary = hub.getRguardSummary();
      const wd = detail?.watchdog || null;
      const totalMb = wd?.tree_mem_mb ?? wd?.total_mb ?? summary?.totalMb ?? null;
      const warnMb = wd?.thresholds?.warn_mb ?? wd?.soft_mb ?? summary?.warnMb ?? 2662;
      const termMb = wd?.thresholds?.term_mb ?? summary?.termMb ?? 4096;
      const killMb = wd?.thresholds?.kill_mb ?? wd?.hard_mb ?? summary?.killMb ?? 5530;
      const pressure = wd?.pressure_label ?? wd?.pressure ?? summary?.pressure ?? 'normal';
      const tier = wd?.tier ?? summary?.tier ?? null;
      const killsCount = detail?.kills?.length ?? summary?.killsCount ?? 0;
      const pct = totalMb !== null && killMb > 0 ? Math.max(4, Math.min(100, Math.round((totalMb / killMb) * 100))) : 0;
      const sev = tier === 'kill' || tier === 'term' ? 'danger'
        : tier === 'warn' ? 'warn'
        : totalMb !== null ? ramSeverity(totalMb, warnMb, termMb, pressure) : 'ok';
      const barColor = sev === 'danger' ? '#dc2626' : sev === 'warn' ? '#d97706' : '#16a34a';
      const allowedUnits = Array.isArray(wd?.allowed_units) ? wd.allowed_units : Array.isArray(wd?.allow_units) ? wd.allow_units : [];

      return h(
        React.Fragment,
        null,
        h(
          'button',
          {
            ref: btnRef,
            type: 'button',
            className: 'dshv-hdr-pill',
            'data-dshv-trigger': 'ram',
            'data-open': String(isOpen),
            'data-warn': String(sev === 'warn'),
            'data-danger': String(sev === 'danger'),
            title: totalMb !== null
              ? `RAM Guard: ${Math.round(totalMb)} MB (warn ${warnMb} · term ${termMb} · kill ${killMb} MB, pressure: ${pressure})`
              : 'RAM Guard Watchdog',
            onClick: onToggleOpen,
          },
          h('span', { className: 'dshv-ram-readout' }, formatRamCompact(totalMb)),
          h(
            'span',
            { className: 'dshv-ram-mini-track', 'aria-hidden': true },
            h('span', {
              className: 'dshv-ram-mini-fill',
              style: { width: `${totalMb !== null ? pct : 0}%`, backgroundColor: barColor },
            })
          ),
          killsCount > 0 ? h('span', { className: 'dshv-dot danger', title: `${killsCount} OOM kill(s)` }) : null
        ),
        isOpen
          ? h(
              PopoverSurface,
              { anchorRef: btnRef, width: 316, onClose, testId: 'ram' },
              h(
                'div',
                { className: 'dshv-pop-head' },
                h('span', { className: 'dshv-pop-title' }, 'RAM Guard'),
                h(
                  'span',
                  { className: `dshv-badge ${sev}` },
                  totalMb !== null ? `Pressure: ${pressure}` : 'Standby'
                )
              ),

              totalMb !== null
                ? h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
                    h(
                      'div',
                      { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' } },
                      h('span', { className: 'dshv-mono', style: { fontWeight: 700, fontSize: 13 } }, `${Math.round(totalMb)} MB`),
                      h('span', { className: 'dshv-muted dshv-mono' }, `warn ${warnMb} · kill ${killMb} MB`)
                    ),
                    h(
                      'div',
                      { className: 'dshv-bar-track' },
                      h('div', { className: 'dshv-bar-fill', style: { width: `${pct}%`, backgroundColor: barColor } })
                    )
                  )
                : h('div', { className: 'dshv-muted' }, 'Waiting for Whole-Tree RAM Watchdog telemetry…'),

              wd?.top_procs?.length > 0
                ? h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
                    h('hr', { className: 'dshv-sep' }),
                    h('div', { className: 'dshv-role-k' }, `Top Processes (${wd.proc_count ?? wd.top_procs.length})`),
                    wd.top_procs.slice(0, 5).map((p, idx) =>
                      h(
                        'div',
                        { key: `${p.pid}-${idx}`, className: 'dshv-list-row', style: { padding: '3px 0' } },
                        h('span', {
                          className: 'dshv-mono',
                          style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 },
                          title: p.cmd || p.name,
                        }, `${p.name || 'proc'} (${p.pid})`),
                        h('span', { className: 'dshv-mono', style: { fontWeight: 600, flexShrink: 0 } }, `${Math.round(p.mem_mb ?? p.mb ?? 0)} MB`)
                      )
                    )
                  )
                : null,

              allowedUnits.length > 0
                ? h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
                    h('hr', { className: 'dshv-sep' }),
                    h('div', { className: 'dshv-role-k' }, 'Active ram-allow Units'),
                    allowedUnits.map((u, idx) =>
                      h(
                        'div',
                        { key: idx, className: 'dshv-list-row', style: { padding: '3px 0' } },
                        h('span', {
                          className: 'dshv-mono',
                          style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 },
                          title: u.note || u.name,
                        }, u.note || u.name || `PID ${u.pid}`),
                        h('span', { className: 'dshv-badge info' }, u.limit_gb ? `${Math.round(u.mem_mb ?? 0)}M / ${u.limit_gb}G` : `${u.limit_mb || '?'} MB`)
                      )
                    )
                  )
                : null,

              (detail?.kills?.length > 0 || detail?.warnings?.length > 0)
                ? h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
                    h('hr', { className: 'dshv-sep' }),
                    h('div', { className: 'dshv-role-k' }, `Stops & Warnings (${detail?.kills?.length || 0} / ${detail?.warnings?.length || 0})`),
                    (detail.kills || []).slice(0, 3).map((k, idx) =>
                      h(
                        'div',
                        { key: `k-${idx}`, className: 'dshv-notice danger' },
                        h('span', null, `Stopped ${k.offender || 'process'} (${k.reason || 'limit'}) at ${k.mem_mb ?? '?'} MB`)
                      )
                    ),
                    (detail.warnings || []).slice(0, 2).map((w, idx) =>
                      h(
                        'div',
                        { key: `w-${idx}`, className: 'dshv-notice warn' },
                        h('span', null, w.message || `${w.offender || 'tree'} warning at ${w.mem_mb ?? '?'} MB`)
                      )
                    )
                  )
                : h('div', { className: 'dshv-muted' }, 'No memory stops this session. Use ram-allow <GB> for heavy builds.')
            )
          : null
      );
    }

    // ── Header Venice.ai Subscription Credits Pill + Popover ─────────────────
    const VENICE_PLANS = [
      { label: '1k Pro', credits: 1000 },
      { label: '7.5k Pro+', credits: 7500 },
      { label: '22.5k Max', credits: 22500 },
    ];

    function VeniceQuotaControl({ isOpen, onToggleOpen, onClose }) {
      const btnRef = useRef(null);
      const [quota, setQuota] = useState(null);
      const [busy, setBusy] = useState(false);
      const [editingRenewal, setEditingRenewal] = useState(false);
      const [renewalDraft, setRenewalDraft] = useState('');
      const abortRef = useRef(null);

      const loadQuota = useCallback(async (force = false) => {
        if (abortRef.current) { try { abortRef.current.abort(); } catch {} }
        const ac = new AbortController();
        abortRef.current = ac;
        if (force) setBusy(true);
        try {
          const data = await apiJson(`/venice/quota${force ? '?force=1' : ''}`, { signal: ac.signal });
          setQuota(data);
        } catch (err) {
          if (err?.name !== 'AbortError') {
            setQuota((prev) => prev || { configured: false });
          }
        } finally {
          if (force) setBusy(false);
        }
      }, []);

      useEffect(() => {
        loadQuota(false);
        const t = setInterval(() => loadQuota(false), 120_000);
        return () => {
          clearInterval(t);
          if (abortRef.current) { try { abortRef.current.abort(); } catch {} }
        };
      }, [loadQuota]);

      useEffect(() => {
        if (isOpen) loadQuota(false);
      }, [isOpen, loadQuota]);

      // Completely hidden when no Venice API key is configured!
      if (!quota || !quota.configured) return null;

      const available = quota.available === true;
      const usedPct = available ? Number(quota.usedPct ?? 0) : 0;
      const sev = !available || quota.accessPermitted === false || usedPct >= 95
        ? 'danger'
        : usedPct >= 80
          ? 'warn'
          : 'info';
      const barColor = sev === 'danger' ? '#dc2626' : sev === 'warn' ? '#d97706' : '#2563eb';
      const pillReadout = available ? formatCreditsCompact(quota.availableCredits) : 'Venice';
      const renewalLabel = formatDaysUntilRenewalDay(quota.renewalDay);

      const handlePlanSelect = async (credits) => {
        setBusy(true);
        try {
          const res = await apiJson('/venice/config', { method: 'POST', body: { monthlyCredits: credits } });
          if (res?.quota) setQuota(res.quota);
          else await loadQuota(true);
        } catch {} finally {
          setBusy(false);
        }
      };

      const handleSaveRenewalDay = async (e) => {
        e.preventDefault();
        const raw = renewalDraft.trim();
        const day = raw === '' ? null : Number(raw);
        if (day !== null && (!Number.isInteger(day) || day < 1 || day > 31)) return;
        setBusy(true);
        try {
          const res = await apiJson('/venice/config', { method: 'POST', body: { renewalDay: day } });
          if (res?.quota) setQuota(res.quota);
          else await loadQuota(true);
          setEditingRenewal(false);
        } catch {} finally {
          setBusy(false);
        }
      };

      return h(
        React.Fragment,
        null,
        h(
          'button',
          {
            ref: btnRef,
            type: 'button',
            className: 'dshv-hdr-pill',
            'data-dshv-trigger': 'venice',
            'data-open': String(isOpen),
            'data-warn': String(sev === 'warn'),
            'data-danger': String(sev === 'danger' && available),
            title: available
              ? `Venice Credits: ${formatCreditsCompact(quota.usedCredits)} used · ${formatCreditsCompact(quota.availableCredits)} available (${usedPct}%)`
              : `Venice Credits: ${quota.error || 'unavailable'}`,
            onClick: onToggleOpen,
          },
          h('span', { style: { fontSize: 10.5, fontWeight: 700, opacity: 0.72 } }, 'V'),
          h('span', { className: 'dshv-ram-readout' }, pillReadout),
          h(
            'span',
            { className: 'dshv-ram-mini-track', 'aria-hidden': true },
            h('span', {
              className: 'dshv-ram-mini-fill',
              style: { width: `${available ? Math.max(4, usedPct) : 0}%`, backgroundColor: barColor },
            })
          )
        ),
        isOpen
          ? h(
              PopoverSurface,
              { anchorRef: btnRef, width: 304, onClose, testId: 'venice' },
              h(
                'div',
                { className: 'dshv-pop-head' },
                h(
                  'span',
                  { className: 'dshv-pop-title' },
                  'Venice Credits',
                  quota.apiTier ? h('span', { className: `dshv-badge ${sev}` }, String(quota.apiTier)) : null
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshv-btn sm',
                    disabled: busy,
                    title: 'Refresh Venice balance now',
                    onClick: () => loadQuota(true),
                  },
                  busy ? '…' : '↻'
                )
              ),

              !available
                ? h(
                    'div',
                    { className: 'dshv-notice warn' },
                    h('span', null, quota.error || 'Could not fetch Venice balance.')
                  )
                : h(
                    React.Fragment,
                    null,
                    h(
                      'div',
                      { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12 } },
                      h(
                        'div',
                        null,
                        h('div', { className: 'dshv-role-k' }, 'Used'),
                        h('div', { className: 'dshv-mono', style: { fontSize: 18, fontWeight: 700, lineHeight: 1.2, marginTop: 2 } }, formatCreditsCompact(quota.usedCredits))
                      ),
                      h(
                        'div',
                        { style: { textAlign: 'right' } },
                        h('div', { className: 'dshv-role-k' }, 'Available'),
                        h('div', { className: 'dshv-mono', style: { fontSize: 18, fontWeight: 700, lineHeight: 1.2, marginTop: 2 } }, formatCreditsCompact(quota.availableCredits))
                      )
                    ),
                    h(
                      'div',
                      { className: 'dshv-bar-track', style: { height: 7 } },
                      h('div', { className: 'dshv-bar-fill', style: { width: `${Math.max(2, usedPct)}%`, backgroundColor: barColor } })
                    ),
                    h(
                      'div',
                      { className: 'dshv-muted', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 } },
                      h('span', null, `${usedPct}% of ${formatCreditsCompact(quota.poolCredits)} pool`),
                      !editingRenewal
                        ? h(
                            'button',
                            {
                              type: 'button',
                              style: {
                                border: 'none',
                                background: 'transparent',
                                color: 'inherit',
                                fontSize: 11,
                                cursor: 'pointer',
                                padding: 0,
                                textDecoration: 'underline',
                                textDecorationStyle: 'dotted',
                                textUnderlineOffset: '2px',
                              },
                              title: 'Set monthly billing renewal day (1–31)',
                              onClick: () => {
                                setRenewalDraft(quota.renewalDay ? String(quota.renewalDay) : '');
                                setEditingRenewal(true);
                              },
                            },
                            renewalLabel ? `↻ ${renewalLabel}` : 'Set renewal day'
                          )
                        : h(
                            'form',
                            { onSubmit: handleSaveRenewalDay, style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
                            h('input', {
                              type: 'number',
                              min: 1,
                              max: 31,
                              placeholder: 'Day',
                              value: renewalDraft,
                              onChange: (e) => setRenewalDraft(e.target.value),
                              style: {
                                width: 46,
                                height: 22,
                                fontSize: 11,
                                padding: '0 5px',
                                borderRadius: 5,
                                border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))',
                                background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.1))',
                                color: 'var(--dsw-alias-label-primary, inherit)',
                                outline: 'none',
                              },
                            }),
                            h('button', { type: 'submit', className: 'dshv-btn sm primary', disabled: busy, style: { padding: '2px 6px' } }, 'OK'),
                            h('button', { type: 'button', className: 'dshv-btn sm', onClick: () => setEditingRenewal(false), style: { padding: '2px 5px' } }, '×')
                          )
                    ),
                    h('hr', { className: 'dshv-sep' }),
                    h(
                      'div',
                      null,
                      h('div', { className: 'dshv-role-k', style: { marginBottom: 5 } }, 'Monthly Plan Baseline'),
                      h(
                        'div',
                        { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
                        VENICE_PLANS.map((p) =>
                          h(
                            'button',
                            {
                              key: p.credits,
                              type: 'button',
                              className: `dshv-btn sm ${quota.monthlyCredits === p.credits ? 'primary' : ''}`,
                              disabled: busy,
                              onClick: () => handlePlanSelect(p.credits),
                            },
                            p.label
                          )
                        )
                      )
                    ),
                    (quota.usd > 0 || quota.diem > 0 || quota.earnedCredits > 0)
                      ? h(
                          'div',
                          { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
                          h('hr', { className: 'dshv-sep' }),
                          quota.usd > 0
                            ? h('div', { className: 'dshv-list-row', style: { padding: '2px 0' } },
                                h('span', { className: 'dshv-muted' }, 'Pay-as-you-go USD'),
                                h('span', { className: 'dshv-mono', style: { fontWeight: 600 } }, `$${Number(quota.usd).toFixed(2)}`)
                              )
                            : null,
                          quota.diem > 0
                            ? h('div', { className: 'dshv-list-row', style: { padding: '2px 0' } },
                                h('span', { className: 'dshv-muted' }, 'DIEM Balance'),
                                h('span', { className: 'dshv-mono', style: { fontWeight: 600 } },
                                  quota.diemEpochAllocation
                                    ? `${Number(quota.diem).toFixed(2)} / ${quota.diemEpochAllocation}`
                                    : Number(quota.diem).toFixed(2)
                                )
                              )
                            : null,
                          quota.earnedCredits > 0
                            ? h('div', { className: 'dshv-list-row', style: { padding: '2px 0' } },
                                h('span', { className: 'dshv-muted' }, 'Earned Credits'),
                                h('span', { className: 'dshv-mono', style: { fontWeight: 600 } }, formatCreditsCompact(quota.earnedCredits))
                              )
                            : null
                        )
                      : null,
                    h(
                      'div',
                      { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 2 } },
                      h('span', { className: 'dshv-muted' }, '100 credits = $1'),
                      h(
                        'a',
                        {
                          href: 'https://venice.ai/subscription',
                          target: '_blank',
                          rel: 'noopener noreferrer',
                          className: 'dshv-link',
                        },
                        'venice.ai/subscription ↗'
                      )
                    )
                  )
            )
          : null
      );
    }

    // ── Unified Header Utilities Cluster (Pair + conditional Wake + RAM Guard + Venice) ──
    function HeaderUtilitiesCluster({ sessionId, useSessions, ctx, hub }) {
      const [openPopover, setOpenPopover] = useState(null); // null | 'pair' | 'wake' | 'ram' | 'venice'

      useEffect(() => {
        setOpenPopover(null);
      }, [sessionId]);

      const toggle = useCallback((name) => setOpenPopover((cur) => (cur === name ? null : name)), []);
      const close = useCallback(() => setOpenPopover(null), []);

      return h(
        'div',
        { className: 'dshv-cluster' },
        h(PairControl, {
          sessionId,
          useSessions,
          ctx,
          hub,
          isOpen: openPopover === 'pair',
          onToggleOpen: () => toggle('pair'),
          onClose: close,
        }),
        h(WakeControl, {
          sessionId,
          hub,
          isOpen: openPopover === 'wake',
          onToggleOpen: () => toggle('wake'),
          onClose: close,
        }),
        h(VeniceQuotaControl, {
          isOpen: openPopover === 'venice',
          onToggleOpen: () => toggle('venice'),
          onClose: close,
        }),
        h(RamGuardControl, {
          hub,
          isOpen: openPopover === 'ram',
          onToggleOpen: () => toggle('ram'),
          onClose: close,
        })
      );
    }

    // ── Fresh Session Hero Option (`conversation.hero.options`) ──────────────
    function HeroPairOption({ sessionId, useSessions, ctx, hub }) {
      const [isOpen, setIsOpen] = useState(false);

      useEffect(() => { setIsOpen(false); }, [sessionId]);
      const toggle = useCallback(() => setIsOpen((v) => !v), []);
      const close = useCallback(() => setIsOpen(false), []);

      return h(PairControl, {
        sessionId,
        useSessions,
        ctx,
        hub,
        compact: true,
        isOpen,
        onToggleOpen: toggle,
        onClose: close,
      });
    }

    // ── Chevron SVG (down = expanded, rotated -90deg = collapsed) ───────────
    function TreeChevronIcon({ size = 11 }) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M2.75 4.25L6 7.5L9.25 4.25',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        })
      );
    }

    // ── Left Sidebar Row Leading (collapsible chevron for ANY parent at any depth!) ──
    function SessionRowLeading({ sessionId, hub }) {
      const [, setTick] = useState(0);
      useEffect(() => {
        const u1 = hub.subscribeBadges(() => setTick((n) => n + 1));
        const u2 = hub.subscribeCollapse(() => setTick((n) => n + 1));
        return () => { u1(); u2(); };
      }, [hub]);

      const b = sessionId ? hub.getBadges()[sessionId] : null;
      const childCount = b?.nested?.childCount || 0;
      if (childCount <= 0) return null;

      const collapsed = hub.isCollapsed(sessionId);
      const totalDesc = hub.countDescendants(sessionId);
      const onToggle = (e) => {
        e.stopPropagation();
        e.preventDefault();
        hub.toggleCollapsed(sessionId);
      };
      const stopMouse = (e) => { e.stopPropagation(); };

      return h(
        'button',
        {
          type: 'button',
          className: 'dshv-collapse-btn',
          'data-dshv-collapse-toggle': sessionId,
          'data-collapsed': String(collapsed),
          'aria-expanded': String(!collapsed),
          'aria-label': collapsed
            ? `Expand ${totalDesc} nested session${totalDesc === 1 ? '' : 's'}`
            : `Collapse ${totalDesc} nested session${totalDesc === 1 ? '' : 's'}`,
          title: collapsed
            ? `Expand ${totalDesc} nested session${totalDesc === 1 ? '' : 's'}`
            : `Collapse nested sessions`,
          onMouseDown: stopMouse,
          onDoubleClick: stopMouse,
          onClick: onToggle,
        },
        h(TreeChevronIcon, { size: 11 })
      );
    }

    // ── Left Sidebar Hover Action (always-reachable collapse/expand even while streaming!) ──
    function SessionRowCollapseAction({ sessionId, hub }) {
      const [, setTick] = useState(0);
      useEffect(() => {
        const u1 = hub.subscribeBadges(() => setTick((n) => n + 1));
        const u2 = hub.subscribeCollapse(() => setTick((n) => n + 1));
        return () => { u1(); u2(); };
      }, [hub]);

      const b = sessionId ? hub.getBadges()[sessionId] : null;
      const childCount = b?.nested?.childCount || 0;
      if (childCount <= 0) return null;

      const collapsed = hub.isCollapsed(sessionId);
      const totalDesc = hub.countDescendants(sessionId);
      const onToggle = (e) => {
        e.stopPropagation();
        e.preventDefault();
        hub.toggleCollapsed(sessionId);
      };

      return h(
        'button',
        {
          type: 'button',
          className: 'dshv-collapse-action',
          'data-dshv-collapse-action': sessionId,
          'data-collapsed': String(collapsed),
          'aria-expanded': String(!collapsed),
          title: collapsed
            ? `Expand ${totalDesc} nested session${totalDesc === 1 ? '' : 's'}`
            : `Collapse ${totalDesc} nested session${totalDesc === 1 ? '' : 's'}`,
          onMouseDown: (e) => e.stopPropagation(),
          onClick: onToggle,
        },
        h(TreeChevronIcon, { size: 11 }),
        collapsed ? h('span', null, String(totalDesc)) : null
      );
    }

    // ── Left Sidebar Row Trailing (collapsed count pill + minimal micro-badges; zero duplicate dots!) ──
    function SessionRowTrailing({ sessionId, hub }) {
      const [, setTick] = useState(0);
      useEffect(() => {
        const u1 = hub.subscribeBadges(() => setTick((n) => n + 1));
        const u2 = hub.subscribeCollapse(() => setTick((n) => n + 1));
        return () => { u1(); u2(); };
      }, [hub]);
      const b = sessionId ? hub.getBadges()[sessionId] : null;
      if (!b) return null;

      const hasChildren = (b.nested?.childCount || 0) > 0;
      const collapsed = hasChildren && hub.isCollapsed(sessionId);
      const totalDesc = collapsed ? hub.countDescendants(sessionId) : 0;
      const hasPair = Boolean(b.hasCharter);
      const hasWakes = Boolean(b.pendingWakeups > 0);
      // Only surface explicit blocked/failed child states (DSH already renders native leading running/done dots!)
      const alertStatus = b.nested?.isNestedChild && (b.nested.status === 'blocked' || b.nested.status === 'failed')
        ? b.nested.status
        : null;

      if (!collapsed && !alertStatus && !hasPair && !hasWakes) return null;

      return h(
        'span',
        { className: 'dshv-row-marks' },
        collapsed
          ? h('span', { className: 'dshv-collapsed-pill', title: `${totalDesc} nested session${totalDesc === 1 ? '' : 's'} collapsed` }, `▸ ${totalDesc}`)
          : null,
        alertStatus
          ? h('span', { className: `dshv-dot ${alertStatus === 'failed' ? 'danger' : 'warn'}`, title: `Nested (${b.nested.role}): ${alertStatus}` })
          : null,
        hasPair ? h('span', { className: 'dshv-row-mark', title: `Pair: ${b.driverModel} ↔ ${b.navigatorModel}` }, '⇄') : null,
        hasWakes ? h('span', { className: 'dshv-row-mark muted', title: `${b.pendingWakeups} pending wakeup(s)` }, '⏱') : null
      );
    }

    // ── Left Sidebar Top-Down Tree Syncer (works in BOTH recent & manual sort, even for blank rows, with multi-level collapse!) ──
    function startSidebarTreeSync(hub) {
      let rafId = null;
      let disposed = false;

      const sync = () => {
        rafId = null;
        if (disposed || typeof document === 'undefined') return;

        const badges = hub.getBadges() || {};
        const depthCssLines = [];
        const parentOf = new Map();
        const childrenOf = new Map();

        for (const [sid, info] of Object.entries(badges)) {
          const n = info?.nested;
          if (!n?.isNestedChild) continue;
          const depth = Math.max(1, Math.min(4, Number(n.depth || 1)));
          const safeSid = String(sid).replace(/["\\]/g, '\\$&');
          const padLeft = 12 + depth * 12;
          const connLeft = padLeft - 11;
          depthCssLines.push(
            `[data-row-key="session:${safeSid}"] { padding-left: ${padLeft}px !important; position: relative; }`,
            `[data-row-key="session:${safeSid}"]:not([class*="dropBefore"])::before { content: ''; position: absolute; top: 0; bottom: 48%; left: ${connLeft}px; width: 7px; border-left: 1.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.38)); border-bottom: 1.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.38)); border-bottom-left-radius: 4px; pointer-events: none; }`
          );
          if (n.parentDshSessionId && n.parentDshSessionId !== sid) {
            parentOf.set(sid, n.parentDshSessionId);
            if (!childrenOf.has(n.parentDshSessionId)) childrenOf.set(n.parentDshSessionId, []);
            childrenOf.get(n.parentDshSessionId).push({ sid, createdAt: n.createdAt || '' });
          }
        }

        // Determine which nested sessions are hidden because ANY ancestor is collapsed
        const hiddenIds = new Set();
        for (const sid of parentOf.keys()) {
          let cur = parentOf.get(sid);
          const seen = new Set([sid]);
          while (cur && !seen.has(cur)) {
            if (hub.isCollapsed(cur)) {
              hiddenIds.add(sid);
              const safeSid = String(sid).replace(/["\\]/g, '\\$&');
              depthCssLines.push(`[data-row-key="session:${safeSid}"] { display: none !important; }`);
              break;
            }
            seen.add(cur);
            cur = parentOf.get(cur);
          }
        }

        // Sort siblings chronologically (oldest first) so Child 1 -> Grandchild -> Child 2 reads top-down
        for (const list of childrenOf.values()) {
          list.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.sid.localeCompare(b.sid));
        }

        let treeStyleEl = document.getElementById(TREE_STYLE_EL_ID);
        if (!treeStyleEl) {
          treeStyleEl = document.createElement('style');
          treeStyleEl.id = TREE_STYLE_EL_ID;
          document.head.appendChild(treeStyleEl);
        }
        const nextCss = depthCssLines.join('\n');
        if (treeStyleEl.textContent !== nextCss) {
          treeStyleEl.textContent = nextCss;
        }

        // Group live Left-Sidebar session rows by their shared flex container and apply DFS top-down CSS `order` + collapse display
        const rows = document.querySelectorAll('[data-row-key^="session:"]');
        const containers = new Map();
        for (const rowEl of rows) {
          const rawKey = rowEl.getAttribute('data-row-key') || '';
          const sid = rawKey.slice('session:'.length);
          if (!sid) continue;

          // Determine the direct flex-item child inside the workspace group container
          let itemEl = rowEl;
          let containerEl = rowEl.parentElement;
          if (
            containerEl &&
            containerEl.parentElement &&
            containerEl.querySelectorAll('[data-row-key^="session:"]').length === 1 &&
            !containerEl.querySelector('[class*="projectRow"]')
          ) {
            itemEl = containerEl;
            containerEl = containerEl.parentElement;
          }
          if (!containerEl) continue;
          if (!containers.has(containerEl)) containers.set(containerEl, []);
          containers.get(containerEl).push({ sid, itemEl, rowEl });
        }

        for (const [containerEl, entries] of containers.entries()) {
          const present = new Set(entries.map((e) => e.sid));
          const hasAnyNested = entries.some((e) => parentOf.has(e.sid) && present.has(parentOf.get(e.sid)));
          if (!hasAnyNested) {
            if (containerEl.getAttribute('data-dshv-tree-group')) {
              containerEl.removeAttribute('data-dshv-tree-group');
              for (const e of entries) {
                if (e.itemEl.style.order) e.itemEl.style.order = '';
                if (e.itemEl !== e.rowEl && e.itemEl.style.display === 'none') e.itemEl.style.display = '';
              }
            }
            continue;
          }

          if (containerEl.getAttribute('data-dshv-tree-group') !== '1') {
            containerEl.setAttribute('data-dshv-tree-group', '1');
          }

          const domIndex = new Map();
          entries.forEach((e, idx) => domIndex.set(e.sid, idx));
          const entryBySid = new Map(entries.map((e) => [e.sid, e]));

          // Find root ancestor present in this container
          const rootOf = (sid) => {
            let cur = sid;
            const seen = new Set([cur]);
            while (parentOf.has(cur) && present.has(parentOf.get(cur)) && !seen.has(parentOf.get(cur))) {
              cur = parentOf.get(cur);
              seen.add(cur);
            }
            return cur;
          };

          // Each root tree inherits the smallest (most recent) DOM index of ANY node in its subtree!
          const rootMinIdx = new Map();
          for (const e of entries) {
            const r = rootOf(e.sid);
            const idx = domIndex.get(e.sid);
            if (!rootMinIdx.has(r) || idx < rootMinIdx.get(r)) {
              rootMinIdx.set(r, idx);
            }
          }

          const roots = [...rootMinIdx.keys()].sort((a, b) => rootMinIdx.get(a) - rootMinIdx.get(b));
          const ordered = [];
          const visited = new Set();
          const walk = (sid) => {
            if (visited.has(sid) || !present.has(sid)) return;
            visited.add(sid);
            ordered.push(sid);
            for (const ch of childrenOf.get(sid) || []) {
              walk(ch.sid);
            }
          };
          for (const r of roots) walk(r);
          for (const e of entries) {
            if (!visited.has(e.sid)) ordered.push(e.sid);
          }

          ordered.forEach((sid, rank) => {
            const entry = entryBySid.get(sid);
            if (!entry) return;
            const targetOrder = String(rank);
            if (entry.itemEl.style.order !== targetOrder) {
              entry.itemEl.style.order = targetOrder;
            }
            // If HoverCard wraps rowEl, also hide/show the wrapper cleanly so zero flex gaps appear!
            if (entry.itemEl !== entry.rowEl) {
              const targetDisplay = hiddenIds.has(sid) ? 'none' : '';
              if (entry.itemEl.style.display !== targetDisplay) {
                entry.itemEl.style.display = targetDisplay;
              }
            }
          });
        }
      };

      const schedule = () => {
        if (disposed || rafId !== null) return;
        rafId = typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame(sync)
          : setTimeout(sync, 16);
      };

      const unsubBadges = hub.subscribeBadges(schedule);
      const unsubCollapse = hub.subscribeCollapse(schedule);
      let observer = null;
      if (typeof MutationObserver !== 'undefined' && document.body) {
        observer = new MutationObserver(schedule);
        observer.observe(document.body, { childList: true, subtree: true });
      }
      schedule();

      return () => {
        disposed = true;
        unsubBadges();
        unsubCollapse();
        if (observer) observer.disconnect();
        if (rafId !== null) {
          if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
          else clearTimeout(rafId);
        }
        const el = document.getElementById(TREE_STYLE_EL_ID);
        if (el && el.parentNode) el.parentNode.removeChild(el);
        for (const grp of document.querySelectorAll('[data-dshv-tree-group="1"]')) {
          grp.removeAttribute('data-dshv-tree-group');
          for (const child of grp.children) {
            if (child.style?.order) child.style.order = '';
            if (child.style?.display === 'none') child.style.display = '';
          }
        }
      };
    }

    // ── Left Sidebar Row Hover Info (`sidebar.session.row.hover`) ────────────
    function SessionRowHover({ sessionId, hub }) {
      const [, setTick] = useState(0);
      useEffect(() => hub.subscribeBadges(() => setTick((n) => n + 1)), [hub]);
      const b = sessionId ? hub.getBadges()[sessionId] : null;
      if (!b) return null;

      const lines = [];
      if (b.nested?.isNestedChild) {
        lines.push(`Nested · ${b.nested.role || 'worker'} · ${b.nested.status || 'idle'}${b.nested.parentTitle ? ` · under ${b.nested.parentTitle}` : ''}`);
        if (b.nested.summary) lines.push(b.nested.summary.slice(0, 140));
      } else if (b.nested?.childCount > 0) {
        lines.push(`Orchestrator · ${b.nested.childCount} nested session${b.nested.childCount === 1 ? '' : 's'}`);
      }
      if (b.hasCharter) {
        lines.push(`Pair: ${shortModel(b.driverModel)} ↔ ${shortModel(b.navigatorModel)}${b.pendingGates > 0 ? ` · ${b.pendingGates} gate pending` : ''}`);
      }
      if (b.pendingWakeups > 0) {
        lines.push(`${b.pendingWakeups} agent wakeup${b.pendingWakeups === 1 ? '' : 's'} scheduled`);
      }

      if (lines.length === 0) return null;

      return h(
        'div',
        { className: 'dshv-hover-meta' },
        lines.map((line, i) => h('div', { key: i }, line))
      );
    }

    // ── Smart Chat Scroll Guard (prevents unwanted snap-to-bottom when reading history!) ──
    function startChatScrollGuard() {
      if (typeof document === 'undefined' || typeof window === 'undefined') return () => {};
      let disposed = false;
      let rafId = null;
      const restorers = new Map(); // HTMLElement -> () => void
      const pinnedAway = new WeakMap(); // HTMLElement -> boolean

      const allowUntil = (ms) => {
        const until = Date.now() + ms;
        if (!window.__dshvAllowScrollUntil || until > window.__dshvAllowScrollUntil) {
          window.__dshvAllowScrollUntil = until;
        }
      };

      const isAllowedNow = () => Date.now() <= (window.__dshvAllowScrollUntil || 0);

      const onGlobalClick = (e) => {
        const t = e.target;
        if (!t || typeof t.closest !== 'function') return;
        // Switching sessions in Left Sidebar -> allow initial scroll restore
        if (t.closest('[data-row-key^="session:"]')) {
          allowUntil(900);
          return;
        }
        // Clicking DSH's own "Return to bottom" button inside conversation pane (NOT composer submit, NOT our popovers)
        const btn = t.closest('button');
        if (
          btn &&
          !btn.closest('.dshv-popover') &&
          !btn.closest('[data-composer-seat]') &&
          !btn.closest('form') &&
          (btn.closest('[data-conversation-scroll]') || btn.closest('main'))
        ) {
          const label = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''} ${btn.textContent || ''}`.trim();
          const looksLikeScrollToBottom = /bottom|latest|newest|down|tail|вниз|конец/i.test(label)
            || (label === '' && btn.querySelector('svg') && !btn.closest('article') && !btn.closest('[data-dshv-nav-msg]'));
          if (looksLikeScrollToBottom) {
            allowUntil(700);
            for (const el of restorers.keys()) pinnedAway.set(el, false);
          }
        }
      };

      const attachGuard = (el) => {
        if (!el || restorers.has(el)) return;
        const proto = Object.getPrototypeOf(el);
        const scrollTopDesc =
          Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop') ||
          (proto ? Object.getOwnPropertyDescriptor(proto, 'scrollTop') : null);
        if (!scrollTopDesc?.get || !scrollTopDesc?.set) return;

        const origGet = () => scrollTopDesc.get.call(el);
        const origSet = (v) => scrollTopDesc.set.call(el, v);
        const origScrollTo = typeof el.scrollTo === 'function' ? el.scrollTo.bind(el) : null;

        const shouldBlockDownwardTailJump = (nextTop) => {
          if (isAllowedNow()) return false;
          if (!Number.isFinite(nextTop)) return false;
          const currentTop = origGet();
          const floor = Math.max(0, el.scrollHeight - el.clientHeight);
          const distFromBottom = floor - currentTop;
          const targetDistFromBottom = floor - nextTop;
          // Only block downward jumps aiming at the bottom tail (preserves upward scroll & history-prepend anchoring!)
          const aimingAtTail = nextTop > currentTop + 12 && targetDistFromBottom <= 120;
          if (!aimingAtTail) return false;
          return Boolean(pinnedAway.get(el)) || distFromBottom > 40;
        };

        const onWheel = (ev) => {
          if (ev.deltaY < 0) {
            pinnedAway.set(el, true);
          } else if (ev.deltaY > 0) {
            const floor = Math.max(0, el.scrollHeight - el.clientHeight);
            if (floor - origGet() <= 28) pinnedAway.set(el, false);
          }
        };
        const onScroll = () => {
          const floor = Math.max(0, el.scrollHeight - el.clientHeight);
          const dist = floor - origGet();
          if (dist > 48) pinnedAway.set(el, true);
          else if (dist <= 24) pinnedAway.set(el, false);
        };
        const onKeyDown = (ev) => {
          if (ev.key === 'ArrowUp' || ev.key === 'PageUp' || ev.key === 'Home') {
            pinnedAway.set(el, true);
          } else if (ev.key === 'End') {
            allowUntil(500);
            pinnedAway.set(el, false);
          }
        };

        try {
          Object.defineProperty(el, 'scrollTop', {
            configurable: true,
            get: () => origGet(),
            set: (val) => {
              const num = Number(val);
              if (shouldBlockDownwardTailJump(num)) return;
              origSet(val);
            },
          });
        } catch {
          return;
        }

        if (origScrollTo) {
          el.scrollTo = function guardedScrollTo(arg1, arg2) {
            let nextTop = NaN;
            let isSmooth = false;
            if (arg1 && typeof arg1 === 'object') {
              if (arg1.top !== undefined) nextTop = Number(arg1.top);
              isSmooth = arg1.behavior === 'smooth';
            } else if (arg2 !== undefined) {
              nextTop = Number(arg2);
            }
            if (shouldBlockDownwardTailJump(nextTop)) {
              // Settle DSH's ScrollFollow controller cleanly so `this.target` doesn't stay stuck
              if (isSmooth) {
                queueMicrotask(() => {
                  try { el.dispatchEvent(new Event('scrollend')); } catch {}
                });
              }
              return;
            }
            return origScrollTo(arg1, arg2);
          };
        }

        el.addEventListener('wheel', onWheel, { passive: true });
        el.addEventListener('scroll', onScroll, { passive: true });
        el.addEventListener('keydown', onKeyDown, { passive: true });
        el.setAttribute('data-dshv-scroll-guarded', '1');

        restorers.set(el, () => {
          el.removeEventListener('wheel', onWheel);
          el.removeEventListener('scroll', onScroll);
          el.removeEventListener('keydown', onKeyDown);
          el.removeAttribute('data-dshv-scroll-guarded');
          try { delete el.scrollTop; } catch {}
          if (origScrollTo) {
            try { delete el.scrollTo; } catch {}
          }
        });
      };

      const scan = () => {
        rafId = null;
        if (disposed) return;
        // Primary: official DSH conversation scrollport (`[data-conversation-scroll]`)
        const primary = document.querySelectorAll('[data-conversation-scroll]');
        if (primary.length > 0) {
          for (const el of primary) attachGuard(el);
        } else {
          // Fallback for DSH 0.2.x if data-conversation-scroll is absent
          const spacer = document.querySelector('[data-chat-turn-spacer]');
          let cur = spacer?.parentElement || null;
          while (cur && cur !== document.body) {
            const ov = window.getComputedStyle?.(cur)?.overflowY || '';
            if (ov === 'auto' || ov === 'scroll') {
              attachGuard(cur);
              break;
            }
            cur = cur.parentElement;
          }
        }
        // Prune detached elements
        for (const [el, restore] of [...restorers.entries()]) {
          if (!el.isConnected) {
            restore();
            restorers.delete(el);
          }
        }
      };

      const schedule = () => {
        if (disposed || rafId !== null) return;
        rafId = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(scan) : setTimeout(scan, 32);
      };

      document.addEventListener('click', onGlobalClick, true);
      let obs = null;
      if (typeof MutationObserver !== 'undefined' && document.body) {
        obs = new MutationObserver(schedule);
        obs.observe(document.body, { childList: true, subtree: true });
      }
      schedule();

      return () => {
        disposed = true;
        document.removeEventListener('click', onGlobalClick, true);
        if (obs) obs.disconnect();
        if (rafId !== null) {
          if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
          else clearTimeout(rafId);
        }
        for (const restore of restorers.values()) { try { restore(); } catch {} }
        restorers.clear();
      };
    }

    // ── Cordis Client Plugin Registration ────────────────────────────────────
    return {
      name: 'dsh-vault-plugin-client',
      inject: ['slots', 'uiWorkspace', 'workspaces'],
      apply(ctx) {
        // Inject single <style> into document.head
        let styleEl = document.getElementById(STYLE_EL_ID);
        if (!styleEl) {
          styleEl = document.createElement('style');
          styleEl.id = STYLE_EL_ID;
          styleEl.textContent = GLOBAL_CSS;
          document.head.appendChild(styleEl);
        } else {
          styleEl.textContent = GLOBAL_CSS;
        }
        ctx.effect(() => () => {
          const el = document.getElementById(STYLE_EL_ID);
          if (el && el.parentNode) el.parentNode.removeChild(el);
        }, 'dsh-vault-plugin: styles');

        const hub = createVaultClientHub();
        ctx.effect(() => () => hub.dispose(), 'dsh-vault-plugin: event hub');
        ctx.effect(() => startSidebarTreeSync(hub), 'dsh-vault-plugin: sidebar tree sync');
        ctx.effect(() => startChatSteerHighlighter(), 'dsh-vault-plugin: chat steer highlighter');
        ctx.effect(() => startChatScrollGuard(), 'dsh-vault-plugin: chat scroll guard');

        // 1. Minimalist Header Utilities (Pair + conditional Wake + RAM Guard mini-bar)
        ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'dsh-vault-header-utilities',
          order: -2,
          inject: (sessionId) => ({ sessionId, ctx, hub }),
        }, HeaderUtilitiesCluster)), 'dsh-vault-plugin: header utilities');

        // 2. Fresh Empty Session Hero Option (1-click Pair toggle before first prompt!)
        ctx.effect(() => ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
          name: 'conversation.hero.options',
          id: 'dsh-vault-hero-pair',
          order: 80,
          inject: (sessionId) => ({ sessionId, ctx, hub }),
        }, HeroPairOption)), 'dsh-vault-plugin: hero pair');

        // 3. Left Sidebar Collapsible Disclosure Chevrons (Leading + Hover Quick Action) & Micro-Badges
        ctx.effect(() => ctx.slots.inject('sidebar.session.row.leading', () => ctx.slots.register({
          name: 'sidebar.session.row.leading',
          id: 'dsh-vault-row-leading',
          order: 5,
          inject: () => ({ hub }),
        }, SessionRowLeading)), 'dsh-vault-plugin: row leading');

        ctx.effect(() => ctx.slots.inject('sidebar.workspaces.session.row.action', () => ctx.slots.register({
          name: 'sidebar.workspaces.session.row.action',
          id: 'dsh-vault-row-collapse-action',
          order: 1,
          inject: () => ({ hub }),
        }, SessionRowCollapseAction)), 'dsh-vault-plugin: row collapse action');

        ctx.effect(() => ctx.slots.inject('sidebar.session.row.trailing', () => ctx.slots.register({
          name: 'sidebar.session.row.trailing',
          id: 'dsh-vault-row-trailing',
          order: 10,
          inject: () => ({ hub }),
        }, SessionRowTrailing)), 'dsh-vault-plugin: row trailing');

        // 4. Left Sidebar Hover Summary for Nested & Paired Sessions
        ctx.effect(() => ctx.slots.inject('sidebar.session.row.hover', () => ctx.slots.register({
          name: 'sidebar.session.row.hover',
          id: 'dsh-vault-row-hover',
          order: 40,
          inject: () => ({ hub }),
        }, SessionRowHover)), 'dsh-vault-plugin: row hover');
      },
    };
  },
});
