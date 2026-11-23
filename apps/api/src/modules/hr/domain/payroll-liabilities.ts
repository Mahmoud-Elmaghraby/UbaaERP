/**
 * The part of an employee's (prorated, possibly capped) component deductions that is owed to a
 * third party, per liability account (migration 0139): each liability component's share of the
 * raw deductions, applied to the deductions actually taken. When every deduction is a liability,
 * the rounding remainder goes to the last account so the shares add up exactly.
 */
export function liabilityShares(
  lines: { kind: string; accountId: string | null; value: bigint }[],
  rawDeductions: bigint,
  takenDeductions: bigint,
): { accountId: string; amountMinorUnits: string }[] {
  if (rawDeductions <= 0n || takenDeductions <= 0n) return [];
  const raw = new Map<string, bigint>();
  for (const line of lines) {
    if (line.kind !== 'deduction' || !line.accountId) continue;
    raw.set(line.accountId, (raw.get(line.accountId) ?? 0n) + line.value);
  }
  const entries = [...raw.entries()].filter(([, value]) => value > 0n);
  const shares = entries.map(([accountId, value]) => ({ accountId, amount: (takenDeductions * value) / rawDeductions }));
  const rawLiability = entries.reduce((sum, [, value]) => sum + value, 0n);
  if (shares.length > 0 && rawLiability === rawDeductions) {
    const allocated = shares.reduce((sum, share) => sum + share.amount, 0n);
    shares[shares.length - 1]!.amount += takenDeductions - allocated;
  }
  return shares.filter((share) => share.amount > 0n).map((share) => ({ accountId: share.accountId, amountMinorUnits: share.amount.toString() }));
}
