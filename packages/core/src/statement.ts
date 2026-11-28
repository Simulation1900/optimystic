// Card statements: each card's bill is the statement that closes during the month (paid in full around the 25th).
import type { Month } from './types.js';
import { r2 } from './money.js';
import { addMonths, daysIn } from './dates.js';

const iso = (key: string, day: number) => `${key}-${String(Math.min(day, daysIn(key))).padStart(2, '0')}`;
const dayAfter = (d: string) => new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
const days = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000) + 1;

/** The statement cycle that closes in month `key`: from the day after last month's closing to this month's. */
export function cycleClosingIn(key: string, closeDay: number): { start: string; end: string } {
  return { start: dayAfter(iso(addMonths(key, -1), closeDay)), end: iso(key, closeDay) };
}

export interface Statement {
  cardId: string; cardName: string; billName: string;
  start: string; end: string; dueDate: string | null;
  /** Net charges in the cycle so far (returns subtract). */
  soFar: number;
  closed: boolean;
  /**
   * The bill: the bank's statement balance when it's been entered; otherwise the statement total once closed, and
   * before that, charges so far + the card's budget for the days left.
   */
  amount: number;
  /** The statement balance entered from the bank (null = not entered; the amount comes from the charges). */
  entered: number | null;
  /** Charges in the cycle dated in a month the planner doesn't have (so the total may be short). */
  incomplete: boolean;
}

/**
 * The statement each card with a closing day has in month `key`. `months` needs `key` and the month before it
 * (a cycle straddles the two); `today` is 'YYYY-MM-DD' in the household's time zone.
 */
export function statementsFor(months: Record<string, Month>, key: string, today: string): Statement[] {
  const m = months[key];
  if (!m) return [];
  const prevKey = addMonths(key, -1);
  return m.budget.cards.filter(c => c.closeDay).map(c => {
    const { start, end } = cycleClosingIn(key, c.closeDay!);
    // A statement holds what posted in its cycle (the bank's posting date when sync gave one, else the charge date).
    const charges = [m, months[prevKey]].filter(Boolean).flatMap(x => x!.budget.expenses)
      .filter(e => { const d = e.posted || e.date; return e.cardId === c.id && d >= start && d <= end; });
    const soFar = r2(charges.reduce((t, e) => t + Math.round(e.amount * 100), 0) / 100);
    const closed = today > end;
    let amount = soFar;
    if (!closed) {
      const budget = m.budget.cats.filter(k => k.cardId === c.id).reduce((t, k) => t + (Number(k.limit) || 0), 0);
      const total = days(start, end), left = today < start ? total : days(today, end) - 1;
      amount = r2(soFar + budget * Math.max(0, left) / total);
    }
    const entered = c.statementBalance === null || c.statementBalance === undefined ? null : r2(Number(c.statementBalance) || 0);
    if (entered !== null) amount = entered;
    const dueKey = addMonths(key, 1);
    return {
      cardId: c.id, cardName: c.name, billName: c.billName, start, end, soFar, closed, amount, entered,
      dueDate: c.dueDay ? iso(dueKey, c.dueDay) : null,
      incomplete: !months[prevKey] && start < `${key}-01`
    };
  });
}

/**
 * Set each statement card's linked bill in month `key` to its statement amount. Paid bills are left alone (the
 * payment was made). Returns the bills changed. Only cards with a closing day are touched.
 */
export function applyStatementBills(months: Record<string, Month>, key: string, today: string): string[] {
  const m = months[key];
  if (!m) return [];
  const changed: string[] = [];
  for (const s of statementsFor(months, key, today)) {
    if (!s.billName) continue;
    const b = m.bills.find(x => x.name.trim().toLowerCase() === s.billName.trim().toLowerCase());
    if (!b || b.paid || Math.round(b.amount * 100) === Math.round(s.amount * 100)) continue;
    b.amount = s.amount;
    changed.push(b.id);
  }
  return changed;
}

export interface NextCardBill {
  cardId: string; name: string; billName: string; color: string;
  /** Next month's bill: the statement closing next month for a card with a closing day, else this calendar month's. */
  amount: number;
  /** Charges already on it. */
  soFar: number;
  /** The card's monthly budget (its categories' limits): the reference for what's still to come. */
  budget: number;
  /** For a statement card, the cycle: start and end. */
  start?: string; end?: string;
}

/**
 * Next month's card bills, with each card's budget as the reference for spending still to come (not this month's
 * overspending, which a card with a closing day has mostly already billed on this month's statement).
 * - With a closing day: the statement that closes next month = charges already in its cycle (by posting date when
 *   known) + the card's budget for the days of the cycle still to come.
 * - Without one: this calendar month's charges + what's left in the card's categories (the bill is the month's spend).
 * `m` is month `key` (pass it with pending charges added to count those); `today` is 'YYYY-MM-DD'.
 */
export function nextCardBills(m: Month, key: string, today: string): { cards: NextCardBill[]; total: number } {
  const b = m.budget;
  const cards = b.cards.map(c => {
    const mine = b.cats.filter(k => k.cardId === c.id);
    const budget = r2(mine.reduce((t, k) => t + (Number(k.limit) || 0), 0));
    const base = { cardId: c.id, name: c.name, billName: c.billName, color: c.color, budget };
    if (c.closeDay) {
      const { start, end } = cycleClosingIn(addMonths(key, 1), c.closeDay);
      const soFar = r2(b.expenses.filter(e => { const d = e.posted || e.date; return e.cardId === c.id && d >= start && d <= end; })
        .reduce((t, e) => t + Math.round(e.amount * 100), 0) / 100);
      const total = days(start, end), left = today < start ? total : today > end ? 0 : days(today, end) - 1;
      return { ...base, start, end, soFar, amount: r2(soFar + budget * Math.max(0, left) / total) };
    }
    const spent = r2(b.expenses.filter(e => e.cardId === c.id).reduce((t, e) => t + Math.round(e.amount * 100), 0) / 100);
    const rest = mine.reduce((t, k) => {
      const used = b.expenses.filter(e => e.catId === k.id).reduce((s, e) => s + e.amount, 0);
      return t + Math.max(0, (Number(k.limit) || 0) - used);
    }, 0);
    return { ...base, soFar: spent, amount: r2(spent + rest) };
  });
  return { cards, total: r2(cards.reduce((t, c) => t + Math.round(c.amount * 100), 0) / 100) };
}
