export function statusBadgeClass(status: string): string {
  if (['COMPLETED', 'ACTIVE', 'approved'].includes(status)) return 'badge ok';
  if (['FAILED', 'CANCELLED', 'rejected', 'rate_limited', 'auth_expired'].includes(status))
    return 'badge err';
  if (['AWAITING_HUMAN', 'AWAITING_PLAN_APPROVAL', 'PAUSED', 'FIXING'].includes(status))
    return 'badge warn';
  if (['IMPLEMENTING', 'VERIFYING', 'REVIEWING', 'UPDATING_DOCUMENTATION'].includes(status))
    return 'badge purple';
  return 'badge info';
}
