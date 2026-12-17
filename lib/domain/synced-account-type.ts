import { woobNativeId } from "@/lib/domain/sync-ids";

/**
 * The types a user can give an account a Woob bank syncs (v2.22) - what a bank
 * account can actually be. Real estate and cars hold a value typed by hand, so
 * they are never a bank's to report.
 */
export const SYNCED_ACCOUNT_TYPES = ["CHECKING", "SAVINGS", "MEAL_VOUCHER", "EMPLOYEE_SAVINGS", "INVESTMENT", "CRYPTO", "LOAN"] as const;
export type SyncedAccountType = (typeof SYNCED_ACCOUNT_TYPES)[number];

export function isSyncedAccountType(value: unknown): value is SyncedAccountType {
  return (SYNCED_ACCOUNT_TYPES as readonly unknown[]).includes(value);
}

/**
 * The types a manual balance account can switch between (v2.24): all four
 * keep their figures as dated balances, so nothing has to be converted. The
 * way out of CHECKING for a company savings plan created before
 * EMPLOYEE_SAVINGS existed, which no sync will ever retype.
 */
export const MANUAL_BALANCE_TYPES = ["CHECKING", "SAVINGS", "MEAL_VOUCHER", "EMPLOYEE_SAVINGS"] as const;

export function isManualBalanceType(value: unknown): value is (typeof MANUAL_BALANCE_TYPES)[number] {
  return (MANUAL_BALANCE_TYPES as readonly unknown[]).includes(value);
}

/**
 * Only Woob accounts: theirs is the one sync that reads what the user picked
 * (sync_woob.py / sync_lcl.py). Trade Republic writes fixed kinds, and a
 * GoCardless loan would need its own sign handling.
 */
export function canPickSyncedType(syncId: string | null | undefined): boolean {
  return woobNativeId(syncId) !== null;
}
