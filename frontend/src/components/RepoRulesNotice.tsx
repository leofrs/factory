import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  ScrollText,
  ShieldAlert,
  Terminal,
} from 'lucide-react';
import type { RepoChecksConfig, RepoRulesMetadata } from '../types/review';

interface RepoRulesNoticeProps {
  repoName: string;
  repoRules?: RepoRulesMetadata;
}

type CheckConsentStatus = 'approved' | 'blocked';

const STORAGE_CHECKS_CONSENT_KEY = 'changestack.repoChecksConsent';

const CHECK_LABELS: Array<{ key: keyof RepoChecksConfig; label: string }> = [
  { key: 'typecheck', label: 'typecheck' },
  { key: 'test', label: 'test' },
  { key: 'lint', label: 'lint' },
  { key: 'build', label: 'build' },
];

function formatCompactRevision(revision: string): string {
  const trimmed = revision.trim();
  if (/^[0-9a-f]{12,40}$/i.test(trimmed)) {
    return trimmed.slice(0, 7);
  }
  return trimmed;
}

function getConsentStorageId(repoName: string, rulesHash: string): string {
  return `${repoName}:${rulesHash}`;
}

function readStoredConsent(consentId: string): CheckConsentStatus {
  try {
    const raw = window.localStorage.getItem(STORAGE_CHECKS_CONSENT_KEY);
    if (!raw) return 'blocked';
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return parsed?.[consentId] === 'approved' ? 'approved' : 'blocked';
  } catch {
    return 'blocked';
  }
}

function writeStoredConsent(consentId: string, status: CheckConsentStatus): void {
  try {
    const raw = window.localStorage.getItem(STORAGE_CHECKS_CONSENT_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, CheckConsentStatus>) : {};
    const next: Record<string, CheckConsentStatus> =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ...parsed } : {};
    next[consentId] = status;
    window.localStorage.setItem(STORAGE_CHECKS_CONSENT_KEY, JSON.stringify(next));
  } catch {
    // ignora storage indisponível
  }
}

export const RepoRulesNotice: React.FC<RepoRulesNoticeProps> = ({ repoName, repoRules }) => {
  const hasRules = Boolean(repoRules && repoRules.loadedRuleFiles.length > 0);
  const consentId = repoRules ? getConsentStorageId(repoName, repoRules.rulesHash) : '';

  const [consent, setConsent] = useState<CheckConsentStatus>(() =>
    consentId ? readStoredConsent(consentId) : 'blocked'
  );

  useEffect(() => {
    if (!consentId) {
      setConsent('blocked');
      return;
    }
    setConsent(readStoredConsent(consentId));
  }, [consentId]);

  if (!hasRules || !repoRules) {
    return null;
  }

  const compactRevision = formatCompactRevision(repoRules.baseRevision);
  const customChecksEntries = repoRules.config?.checks
    ? CHECK_LABELS.flatMap(({ key, label }) => {
        const cmd = repoRules.config?.checks?.[key];
        return typeof cmd === 'string' && cmd.trim().length > 0
          ? [{ key, label, command: cmd.trim() }]
          : [];
      })
    : [];

  const showChecksAlert = repoRules.hasCustomChecks && customChecksEntries.length > 0;

  const handleUpdateConsent = (next: CheckConsentStatus) => {
    if (!consentId) return;
    writeStoredConsent(consentId, next);
    setConsent(next);
  };

  return (
    <div className="p-3 border-b border-slate-200 dark:border-slate-800 bg-slate-100/50 dark:bg-slate-950/40 space-y-2.5">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 px-3 py-2.5 shadow-sm space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300">
            <ScrollText className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
            Regras do repositório (base)
          </span>
          {compactRevision && (
            <span
              title={`Revisão base: ${repoRules.baseRevision}`}
              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[10px] text-slate-700 dark:text-slate-300 shrink-0"
            >
              @{compactRevision}
            </span>
          )}
        </div>

        <div className="flex flex-wrap gap-1">
          {repoRules.loadedRuleFiles.map((filePath) => (
            <span
              key={filePath}
              className="px-1.5 py-0.5 rounded bg-indigo-500/10 dark:bg-indigo-500/15 border border-indigo-500/25 font-mono text-[10px] text-indigo-800 dark:text-indigo-300"
            >
              {filePath}
            </span>
          ))}
        </div>

        {repoRules.truncated && (
          <div className="flex items-center gap-1.5 text-[10px] text-amber-800 dark:text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-md px-2 py-1">
            <AlertTriangle className="w-3 h-3 shrink-0" />
            <span>Conteúdo truncado no limite de 6.000 chars.</span>
          </div>
        )}
      </div>

      {showChecksAlert && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-50/90 dark:bg-amber-950/25 px-3 py-2.5 shadow-sm space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-1.5">
              <ShieldAlert className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <div className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                  Checks customizados em .changestack.json
                </div>
                <p className="text-[10px] text-amber-800/90 dark:text-amber-300/90 leading-snug mt-0.5">
                  Comandos vindos do repositório nunca são executados sem aprovação explícita do usuário.
                </p>
              </div>
            </div>
            <span
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 ${
                consent === 'approved'
                  ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/35'
                  : 'bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
              }`}
            >
              {consent === 'approved' ? (
                <>
                  <CheckCircle2 className="w-3 h-3" /> Confirmado
                </>
              ) : (
                <>
                  <Lock className="w-3 h-3" /> Bloqueado
                </>
              )}
            </span>
          </div>

          <div className="space-y-1">
            {customChecksEntries.map((item) => (
              <div
                key={item.key}
                className="flex items-start gap-1.5 rounded-md bg-white/80 dark:bg-slate-900/80 border border-amber-500/25 px-2 py-1 text-[10px]"
              >
                <Terminal className="w-3 h-3 text-slate-500 dark:text-slate-400 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <span className="font-semibold text-slate-700 dark:text-slate-300 mr-1.5">
                    {item.label}:
                  </span>
                  <code className="font-mono text-slate-900 dark:text-slate-100 break-all">
                    {item.command}
                  </code>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <button
              type="button"
              onClick={() => handleUpdateConsent('approved')}
              disabled={consent === 'approved'}
              className={`px-2 py-1 rounded-md text-[10px] font-semibold transition border ${
                consent === 'approved'
                  ? 'bg-emerald-600/20 text-emerald-800 dark:text-emerald-300 border-emerald-500/30 cursor-default'
                  : 'bg-amber-600 hover:bg-amber-700 text-white border-amber-700'
              }`}
            >
              Confirmar comandos
            </button>
            <button
              type="button"
              onClick={() => handleUpdateConsent('blocked')}
              disabled={consent === 'blocked'}
              className={`px-2 py-1 rounded-md text-[10px] font-semibold transition border ${
                consent === 'blocked'
                  ? 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700 cursor-default'
                  : 'bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700'
              }`}
            >
              Manter bloqueado
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
