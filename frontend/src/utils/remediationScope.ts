import type { ReviewAnalysis, ReviewSessionState } from '../types/review';

export function remediationScope(analysis: ReviewAnalysis, session?: ReviewSessionState | null) {
  const findingIds = analysis.findings.filter(f => !['dismissed', 'resolved'].includes(session?.findingStates[f.id]?.status ?? 'open')).map(f => f.id);
  const fingerprint = JSON.stringify(analysis.findings.map(f => [f.id, session?.findingStates[f.id]?.status ?? 'open']).sort((a, b) => a[0].localeCompare(b[0])));
  return { findingIds, fingerprint };
}
