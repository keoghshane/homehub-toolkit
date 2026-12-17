import type { CheckStatus, RunStatus } from '../api/types';
import { AlertTriangleIcon, CheckIcon, MinusIcon, XIcon } from './Icons';

export type PillVariant = CheckStatus | RunStatus | 'scope' | 'neutral';

const DEFAULT_LABELS: Record<PillVariant, string> = {
  pass: 'Pass',
  warn: 'Needs review',
  fail: 'Fail',
  skip: 'Skipped',
  scope: 'Archive only',
  neutral: 'Neutral',
};

export function StatusPill({
  status,
  label,
  icon = 'auto',
  title,
}: {
  status: PillVariant;
  label?: string;
  icon?: 'auto' | 'dot' | 'none';
  title?: string;
}) {
  const displayLabel = label ?? DEFAULT_LABELS[status];

  let iconNode = null;
  if (icon === 'dot') {
    iconNode = <span className="pill-dot" aria-hidden="true" />;
  } else if (icon === 'auto') {
    switch (status) {
      case 'pass':
        iconNode = <CheckIcon size={12} />;
        break;
      case 'warn':
      case 'scope':
        iconNode = <AlertTriangleIcon size={12} />;
        break;
      case 'fail':
        iconNode = <XIcon size={12} />;
        break;
      case 'skip':
      case 'neutral':
        iconNode = <MinusIcon size={12} />;
        break;
    }
  }

  return (
    <span className={`pill pill-${status}`} title={title}>
      {iconNode}
      <span>{displayLabel}</span>
    </span>
  );
}
