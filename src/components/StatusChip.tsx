import type { ExpirationStatus } from '../lib/expiry';
import { STATUS_LABEL } from '../lib/expiry';

export function statusClass(status: ExpirationStatus): string {
  return status.toLowerCase().replace(/_/g, '-');
}

export function StatusDot({ status }: { status: ExpirationStatus }) {
  return <span className={`dot dot--${statusClass(status)}`} aria-hidden="true" />;
}

export function StatusChip({ status }: { status: ExpirationStatus }) {
  return (
    <span className={`chip chip--${statusClass(status)}`}>
      <StatusDot status={status} />
      {STATUS_LABEL[status]}
    </span>
  );
}
