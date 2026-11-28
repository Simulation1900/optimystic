// The shapes here match the HTML planner's saved state (and its JSON backups) field for field,
// so a backup can be loaded, worked on and exported again without translation.

/** Row bookkeeping the server adds. Never part of the planner math. */
export interface RowMeta {
  version?: number;
  updatedAt?: string;
  updatedBy?: string | null;
}

export interface Account extends RowMeta {
  id: string;
  name: string;
  balance: number;
  deposit?: number;
  color?: string;
}

export interface HelocApplied { interest: number; principal: number }
export interface LoanApplied { loanId: string; interest: number; principal: number; escrow: number }
/** Left by an older planner version that took paid bills out of account balances. */
export interface BalanceApplied { acctId: string; amount: number }

export interface Bill extends RowMeta {
  id: string;
  name: string;
  amount: number;
  accountId: string | null;
  recurring: boolean;
  dueDay: number | null;
  paid: boolean;
  helocApplied?: HelocApplied | null;
  loanApplied?: LoanApplied | null;
  balanceApplied?: BalanceApplied | null;
}

export type LoanKind = 'car' | 'home' | 'other';

export interface Loan extends RowMeta {
  id: string;
  kind: LoanKind;
  name: string;
  lender: string;
  balance: number;
  rate: number;
  payment: number;
  escrow: number;
  original: number;
  open: string;
  term: number;
  vin: string;
  purchasePrice: number;
  value: number;
  valueAsOf: string;
  valueRate: number;
  valueEstimated: boolean;
  billName: string;
  customPmt: number;
}

export interface HelocDraw extends RowMeta {
  id: string;
  acctId: string;
  amount: number;
}

export interface Heloc extends RowMeta {
  limit: number;
  rate: number;
  start: string;
  drawYears: number;
  repayYears: number;
  balance: number;
  available: number;
  ytdInterest: number;
  customPmt?: number;
  draws: HelocDraw[];
}

export interface BudgetCard extends RowMeta {
  id: string;
  name: string;
  billName: string;
  color: string;
  /** Day of the month the statement closes (null = the card's bill follows the calendar-month budget instead). */
  closeDay?: number | null;
  /** Day of the month the payment is due (shown on the card's bill). */
  dueDay?: number | null;
  /**
   * The statement balance from the bank for the statement that closes this month (null = not entered). When set,
   * the card's bill is this amount: the bank's statement can differ from the charges the planner has (posting dates,
   * fees, interest), and paying it in full is what keeps the card at zero interest.
   */
  statementBalance?: number | null;
}

export interface BudgetCategory extends RowMeta {
  id: string;
  name: string;
  limit: number;
  cardId: string;
}

export type ExpenseSource = 'manual' | 'csv' | 'sync';

export interface CardExpense extends RowMeta {
  id: string;
  date: string;
  desc: string;
  amount: number;
  catId: string;
  cardId: string;
  source?: ExpenseSource;
  /** True when a person picked (or kept) the category; CSV and sync guesses are false. Teaches the category memory. */
  catChosen?: boolean;
  /** The bank's transaction id, for charges brought in (or matched) by card sync. */
  externalId?: string;
  /**
   * The day the bank posted it ('YYYY-MM-DD'), from card sync (null: not known, e.g. typed in or a CSV line).
   * Statements go by this: a charge made the day before a statement closes can post after it and land on the next.
   */
  posted?: string | null;
}

export interface Budget {
  baseline: number;
  cards: BudgetCard[];
  cats: BudgetCategory[];
  expenses: CardExpense[];
}

/**
 * Money moved between two of the household's accounts this month, or into one from outside the household
 * (an external deposit: `fromId` is EXTERNAL, e.g. a refund, a gift or money from another household). It counts against the "from" account's
 * left-after-bills and adds to the "to" account's; balances aren't touched (they come from the bank).
 * `done` is only a marker, like a paid bill.
 */
/** A transfer's `fromId` when the money comes from outside the household (an external deposit). */
export const EXTERNAL = '';

export interface Transfer extends RowMeta {
  id: string;
  /** An account id, or EXTERNAL. */
  fromId: string;
  toId: string;
  amount: number;
  note: string;
  recurring: boolean;
  done: boolean;
}

export interface Month {
  accounts: Account[];
  bills: Bill[];
  transfers: Transfer[];
  loans: Loan[];
  heloc: Heloc;
  budget: Budget;
  /** A month that only tracks card spending (made to hold older card charges): no accounts, bills or loans. */
  cardOnly?: boolean;
  /** Month row bookkeeping (server only). */
  meta?: RowMeta;
}

/** The whole planner: what the HTML planner kept in localStorage and exports as a backup. */
export interface PlannerState {
  current: string;
  months: Record<string, Month>;
  tab?: string;
}
