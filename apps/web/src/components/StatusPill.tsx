import type { CheckStatus, RunStatus } from '../api/types';

export type PillVariant = CheckStatus | RunStatus | 'scope' | 'neutral';

export function StatusPill({
  status,
  label,
}: {
  status: PillVariant;
  label?: string;
}) {
  return <span className={`pill pill-${status}`}>{label ?? status}</span>;
}
