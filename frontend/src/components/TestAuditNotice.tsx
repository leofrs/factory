import React, { useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  FileCode2,
  FlaskConical,
  ShieldAlert,
} from 'lucide-react';
import type { TestAuditReport, TestDegradationFlag } from '../types/review';

interface TestAuditNoticeProps {
  testAudit?: TestAuditReport;
  onSelectFile?: (filePath: string) => void;
}

const DEGRADATION_LABELS: Record<TestDegradationFlag['kind'], string> = {
  deleted_test_file: 'Arquivo deletado',
  skipped_test: 'Teste pulado',
  removed_assertions: 'Asserções removidas',
};

export const TestAuditNotice: React.FC<TestAuditNoticeProps> = ({
  testAudit,
  onSelectFile,
}) => {
  const [expanded, setExpanded] = useState(false);

  if (
    !testAudit ||
    (testAudit.missingTestsCount === 0 && testAudit.degradedTestsCount === 0)
  ) {
    return null;
  }

  const hasDegradation = testAudit.degradedTestsCount > 0;
  const criticalSet = new Set(testAudit.criticalUntestedFiles);
  const otherUntestedFiles = testAudit.fileMappings
    .filter((m) => m.matchedTestFiles.length === 0 && !criticalSet.has(m.sourceFile))
    .map((m) => m.sourceFile);

  const borderClasses = hasDegradation
    ? 'border-rose-500/40 bg-rose-50/70 dark:bg-rose-950/20'
    : 'border-amber-500/40 bg-amber-50/70 dark:bg-amber-950/20';

  const titleColor = hasDegradation
    ? 'text-rose-800 dark:text-rose-300'
    : 'text-amber-800 dark:text-amber-300';

  return (
    <div className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-100/50 dark:bg-slate-950/40">
      <div className={`rounded-xl border shadow-sm overflow-hidden ${borderClasses}`}>
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left hover:bg-white/40 dark:hover:bg-slate-900/40 transition"
        >
          <span className={`inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider ${titleColor}`}>
            {hasDegradation ? (
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <FlaskConical className="w-3.5 h-3.5 shrink-0" />
            )}
            Auditoria de Testes
          </span>

          <span className="inline-flex items-center gap-1.5 shrink-0">
            {testAudit.missingTestsCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30">
                {testAudit.missingTestsCount} sem teste
              </span>
            )}
            {testAudit.degradedTestsCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/15 text-rose-800 dark:text-rose-300 border border-rose-500/30">
                {testAudit.degradedTestsCount} degradado{testAudit.degradedTestsCount > 1 ? 's' : ''}
              </span>
            )}
            <ChevronDown
              className={`w-3.5 h-3.5 text-slate-500 dark:text-slate-400 transition-transform ${
                expanded ? 'rotate-180' : ''
              }`}
            />
          </span>
        </button>

        {expanded && (
          <div className="px-3 pb-3 pt-2 border-t border-slate-200/70 dark:border-slate-800/70 bg-white/85 dark:bg-slate-900/80 space-y-2.5 text-[11px]">
            <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
              {testAudit.summary}
            </p>

            {testAudit.degradations.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-400">
                  Degradações detectadas
                </div>
                {testAudit.degradations.map((flag, idx) => (
                  <div
                    key={`${flag.filePath}-${flag.lineNumber}-${flag.kind}-${idx}`}
                    className="rounded-lg border border-rose-500/25 bg-rose-500/5 dark:bg-rose-950/30 px-2 py-1.5 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold text-rose-800 dark:text-rose-300">
                        {DEGRADATION_LABELS[flag.kind]}
                      </span>
                      <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                        L{flag.lineNumber}
                      </span>
                    </div>
                    <p className="text-[10px] text-slate-700 dark:text-slate-300 leading-snug">
                      {flag.message}
                    </p>
                    <button
                      type="button"
                      onClick={() => onSelectFile?.(flag.filePath)}
                      title={flag.filePath}
                      className="w-full flex items-center gap-1 text-left font-mono text-[10px] text-indigo-700 dark:text-indigo-300 hover:underline truncate"
                    >
                      <FileCode2 className="w-3 h-3 shrink-0" />
                      <span className="truncate">{flag.filePath}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}

            {testAudit.criticalUntestedFiles.length > 0 && (
              <div className="space-y-1">
                <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  Arquivos críticos sem teste ({testAudit.criticalUntestedFiles.length})
                </div>
                <div className="space-y-1">
                  {testAudit.criticalUntestedFiles.map((filePath) => (
                    <button
                      key={filePath}
                      type="button"
                      onClick={() => onSelectFile?.(filePath)}
                      title={filePath}
                      className="w-full flex items-center gap-1.5 px-2 py-1 rounded-md border border-amber-500/25 bg-amber-500/5 hover:bg-amber-500/15 text-left font-mono text-[10px] text-slate-800 dark:text-slate-200 transition truncate"
                    >
                      <FileCode2 className="w-3 h-3 shrink-0 text-amber-700 dark:text-amber-400" />
                      <span className="truncate">{filePath}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {otherUntestedFiles.length > 0 && (
              <div className="space-y-1">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                  Demais arquivos sem teste ({otherUntestedFiles.length})
                </div>
                <div className="space-y-1">
                  {otherUntestedFiles.map((filePath) => (
                    <button
                      key={filePath}
                      type="button"
                      onClick={() => onSelectFile?.(filePath)}
                      title={filePath}
                      className="w-full flex items-center gap-1.5 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 text-left font-mono text-[10px] text-slate-700 dark:text-slate-300 transition truncate"
                    >
                      <FileCode2 className="w-3 h-3 shrink-0 text-slate-500 dark:text-slate-400" />
                      <span className="truncate">{filePath}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
