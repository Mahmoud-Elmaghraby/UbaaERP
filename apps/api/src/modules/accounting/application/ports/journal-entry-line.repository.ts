import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { JournalEntryLine, JournalEntryLineToPersist } from '../../domain/journal-entry.entity';

export interface AccountMoneyTotals {
  totalDebitMinorUnits: string;
  totalCreditMinorUnits: string;
}

export interface PostedLedgerLine {
  id: string;
  journalEntryId: string;
  /** The account this line posts to (a group account's ledger lists several). */
  accountId: string;
  entryNumber: string;
  entryDate: string;
  /** The line's own text, falling back to its entry's description (auto-posting writes the header only). */
  description: string | null;
  /** The document that generated the entry (auto-posting), so the ledger can link to it. */
  sourceReferenceType: string | null;
  sourceReferenceId: string | null;
  debitAmountMinorUnits: string;
  creditAmountMinorUnits: string;
  /** Bank reconciliation status (Stage 5) — carried through here so BankAccountsService.getRegister() doesn't need a second query per line. */
  isReconciled: boolean;
  reconciledAt: Date | null;
}

export interface PostedSumOptions {
  /** Leave out entries made for these sources (the year-end closing, for the income statement). */
  excludeSourceReferenceTypes?: string[];
  /** Only lines tagged with this cost center. */
  costCenterId?: string;
  /** Only lines of this branch (migration 0130). */
  branchId?: string;
  /** Only lines of these branches (a user limited to several branches). */
  branchIds?: string[];
}

/** Filters for the general ledger's line list. */
export interface PostedLedgerOptions {
  fromDate?: string;
  toDate?: string;
  costCenterId?: string;
  branchId?: string;
  branchIds?: string[];
}

export interface JournalEntryLineRepository {
  listByJournalEntryId(db: Kysely<TenantDatabase>, journalEntryId: string): Promise<JournalEntryLine[]>;
  createMany(
    db: Kysely<TenantDatabase>,
    journalEntryId: string,
    lines: JournalEntryLineToPersist[],
  ): Promise<JournalEntryLine[]>;
  deleteByJournalEntryId(db: Kysely<TenantDatabase>, journalEntryId: string): Promise<void>;

  /** Posted lines for one account, optionally date-bounded, joined with their parent entry — same order as listPostedByAccounts (bank register). */
  listPostedByAccount(
    db: Kysely<TenantDatabase>,
    accountId: string,
    fromDate?: string,
    toDate?: string,
  ): Promise<PostedLedgerLine[]>;

  /**
   * Posted lines for a set of accounts (one leaf, or every leaf under a group), filtered, joined
   * with their parent entry. Ordered by entry_date, then the entry's creation, then line_order,
   * so one entry's lines stay together and a running balance reads in posting order.
   */
  listPostedByAccounts(
    db: Kysely<TenantDatabase>,
    accountIds: string[],
    options?: PostedLedgerOptions,
  ): Promise<PostedLedgerLine[]>;

  /** Sum of posted debit/credit for one account, strictly before `beforeDate` (a general-ledger opening balance). */
  sumPostedByAccountBefore(
    db: Kysely<TenantDatabase>,
    accountId: string,
    beforeDate: string,
  ): Promise<AccountMoneyTotals>;

  /** Sum of posted debit/credit per account across a set of accountIds, optionally date-bounded (trial balance / income statement / balance sheet). Accounts with no activity are omitted from the result map. */
  sumPostedByAccounts(
    db: Kysely<TenantDatabase>,
    accountIds: string[],
    fromDate?: string,
    toDate?: string,
    options?: PostedSumOptions,
  ): Promise<Record<string, AccountMoneyTotals>>;

  /**
   * Bank reconciliation (Stage 5) — flips one line's isReconciled flag,
   * stamping/clearing reconciledAt to match. Returns null if the line
   * doesn't exist. BankAccountsService is what checks the line actually
   * belongs to the bank account's linked GL account before calling this
   * — the repository itself has no notion of "bank account."
   */
  setReconciled(db: Kysely<TenantDatabase>, lineId: string, reconciled: boolean): Promise<JournalEntryLine | null>;
}

export const JOURNAL_ENTRY_LINE_REPOSITORY = Symbol('JOURNAL_ENTRY_LINE_REPOSITORY');
