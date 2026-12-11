import React from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  MinusCircle,
  ShieldCheck,
  Activity,
  Gauge,
  Target,
  FlaskConical,
  Share2,
} from 'lucide-react';
import type { PillarScore, ReviewVerdict, VerdictDecision } from '../types/review';

interface VerdictBannerProps {
  verdict?: ReviewVerdict;
  onOpenExport?: () => void;
}

const decisionConfig: Record<
  VerdictDecision,
  {
    label: string;
    container: string;
    badge: string;
    icon: React.ReactNode;
  }
> = {
  approve: {
    label: 'Aprovar',
    container:
      'bg-emerald-50/80 dark:bg-emerald-950/20 border-emerald-300/80 dark:border-emerald-500/30',
    badge:
      'bg-emerald-600 text-white dark:bg-emerald-500/90 dark:text-slate-950',
    icon: <CheckCircle2 className="w-4 h-4 shrink-0" />,
  },
  approve_with_comments: {
    label: 'Aprovar com comentários',
    container:
      'bg-amber-50/80 dark:bg-amber-950/20 border-amber-300/80 dark:border-amber-500/30',
    badge:
      'bg-amber-500 text-slate-950 dark:bg-amber-400 dark:text-slate-950',
    icon: <AlertTriangle className="w-4 h-4 shrink-0" />,
  },
  request_changes: {
    label: 'Solicitar alterações',
    container:
      'bg-rose-50/80 dark:bg-rose-950/25 border-rose-300/80 dark:border-rose-500/35',
    badge:
      'bg-rose-600 text-white dark:bg-rose-500 dark:text-white',
    icon: <XCircle className="w-4 h-4 shrink-0" />,
  },
};

const riskConfig: Record<
  ReviewVerdict['riskLevel'],
  { label: string; className: string }
> = {
  low: {
    label: 'Risco: Baixo',
    className:
      'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30',
  },
  medium: {
    label: 'Risco: Médio',
    className:
      'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30',
  },
  high: {
    label: 'Risco: Alto',
    className:
      'bg-orange-500/20 text-orange-800 dark:text-orange-300 border-orange-500/40',
  },
  critical: {
    label: 'Risco: Crítico',
    className:
      'bg-rose-500/20 text-rose-800 dark:text-rose-300 border-rose-500/40',
  },
};

const pillarStatusStyle: Record<
  PillarScore['status'],
  {
    dot: string;
    chip: string;
    statusIcon: React.ReactNode;
    statusLabel: string;
  }
> = {
  pass: {
    dot: 'bg-emerald-500',
    chip: 'bg-white/80 dark:bg-slate-900/70 border-emerald-500/35 text-emerald-900 dark:text-emerald-200',
    statusIcon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />,
    statusLabel: 'Aprovado',
  },
  warn: {
    dot: 'bg-amber-500',
    chip: 'bg-white/80 dark:bg-slate-900/70 border-amber-500/40 text-amber-900 dark:text-amber-200',
    statusIcon: <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />,
    statusLabel: 'Atenção',
  },
  fail: {
    dot: 'bg-rose-500',
    chip: 'bg-white/80 dark:bg-slate-900/70 border-rose-500/45 text-rose-900 dark:text-rose-200',
    statusIcon: <XCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />,
    statusLabel: 'Falha',
  },
  not_evaluated: {
    dot: 'bg-slate-400',
    chip: 'bg-white/60 dark:bg-slate-900/50 border-slate-300/80 dark:border-slate-700 text-slate-600 dark:text-slate-400',
    statusIcon: <MinusCircle className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />,
    statusLabel: 'Não avaliado',
  },
};

const PILLAR_META: Array<{
  key: keyof ReviewVerdict['pillars'];
  label: string;
  icon: React.ReactNode;
}> = [
  { key: 'regression', label: 'Regressão', icon: <Activity className="w-3.5 h-3.5" /> },
  { key: 'security', label: 'Segurança', icon: <ShieldCheck className="w-3.5 h-3.5" /> },
  { key: 'performance', label: 'Performance', icon: <Gauge className="w-3.5 h-3.5" /> },
  { key: 'objective', label: 'Objetivo', icon: <Target className="w-3.5 h-3.5" /> },
  { key: 'testing', label: 'Testes', icon: <FlaskConical className="w-3.5 h-3.5" /> },
];

export const VerdictBanner: React.FC<VerdictBannerProps> = ({ verdict, onOpenExport }) => {
  if (!verdict) return null;

  const decision = decisionConfig[verdict.decision];
  const risk = riskConfig[verdict.riskLevel];

  return (
    <section
      aria-label="Veredito executivo da revisão"
      className={`border-b px-4 py-2.5 shrink-0 ${decision.container}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Decisão principal + Risco */}
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold shadow-sm ${decision.badge}`}
          >
            {decision.icon}
            <span>{decision.label}</span>
          </span>
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold ${risk.className}`}
          >
            {risk.label}
          </span>
        </div>

        {/* Semáforo dos 5 pilares */}
        <div className="flex flex-wrap items-center gap-1.5" role="list" aria-label="Pilares de qualidade">
          {PILLAR_META.map(({ key, label, icon }) => {
            const pillar = verdict.pillars[key];
            const style = pillarStatusStyle[pillar.status];
            return (
              <div
                key={key}
                role="listitem"
                title={`${label} (${style.statusLabel}): ${pillar.summary}`}
                aria-label={`${label}: ${style.statusLabel} (${pillar.findingsCount} achados)`}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition ${style.chip}`}
              >
                {style.statusIcon}
                <span className="text-slate-500 dark:text-slate-400">{icon}</span>
                <span>{label}</span>
                {pillar.status !== 'not_evaluated' && (
                  <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-slate-200/80 dark:bg-slate-800 text-[10px] font-mono font-semibold text-slate-800 dark:text-slate-200">
                    {pillar.findingsCount}
                  </span>
                )}
              </div>
            );
          })}
          {onOpenExport && (
            <button
              type="button"
              onClick={onOpenExport}
              className="ml-1 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-300/90 dark:border-slate-700 bg-white/85 dark:bg-slate-900/85 hover:bg-white dark:hover:bg-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-200 transition shadow-sm"
            >
              <Share2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>Exportar Review</span>
            </button>
          )}
        </div>
      </div>

      {/* Motivos objetivos */}
      {verdict.reasons.length > 0 && (
        <ul className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-700 dark:text-slate-300">
          {verdict.reasons.map((reason, idx) => (
            <li key={idx} className="inline-flex items-center gap-1.5">
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${pillarStatusStyle[verdict.decision === 'approve' ? 'pass' : verdict.decision === 'approve_with_comments' ? 'warn' : 'fail'].dot}`} />
              <span>{reason}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
