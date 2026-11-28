import { describe, expect, it } from 'vitest';
import { acctStats, applyOp, buildNewMonth, EXTERNAL, helocCalc, helocNextPayment, monthTotals, readBackup, shortfalls, surplusAccounts, toBackup, type Month } from '../src/index.js';
import { sampleMonth, seqId } from './helpers.js';

const K = '2026-11';
const left = (m: Month, id: string) => acctStats(m, m.accounts.find(a => a.id === id)!).left;

describe('transfers between accounts', () => {
  it('move left-after-bills from one account to another; household left over and balances stay put', () => {
    const m = sampleMonth();
    const before = monthTotals(m).left;
    applyOp(m, K, { type: 'transfer.add', id: 't1', fromId: 'chk1', toId: 'sav1', amount: '600', note: 'cover the card' });
    expect(left(m, 'chk1')).toBe(721.76);
    expect(left(m, 'sav1')).toBe(0);
    expect(acctStats(m, m.accounts[0])).toMatchObject({ xferOut: 600, xferIn: 0 });
    expect(m.accounts.map(a => a.balance)).toEqual([580, 120, 300]);
    expect(monthTotals(m).left).toBe(before);
    expect(shortfalls(m)).toEqual([]);
  });

  it('done is only a marker; editing and removing put the numbers back', () => {
    const m = sampleMonth();
    applyOp(m, K, { type: 'transfer.add', id: 't1', fromId: 'chk1', toId: 'sav1', amount: 600 });
    const onHand = (id: string) => acctStats(m, m.accounts.find(a => a.id === id)!).onHand;
    expect([onHand('chk1'), onHand('sav1')]).toEqual([1960, 300]);  // not done yet: still in Checking
    applyOp(m, K, { type: 'transfer.update', id: 't1', patch: { done: true } });
    expect([onHand('chk1'), onHand('sav1')]).toEqual([1360, 900]);
    expect(left(m, 'sav1')).toBe(0);
    applyOp(m, K, { type: 'transfer.update', id: 't1', patch: { amount: 100, toId: 'chk2' } });
    expect(left(m, 'chk2')).toBe(570.37);
    expect(left(m, 'sav1')).toBe(-600);
    applyOp(m, K, { type: 'transfer.remove', id: 't1' });
    expect(left(m, 'chk1')).toBe(1321.76);
    expect(left(m, 'chk2')).toBe(470.37);
  });

  it('refuses the same account twice, a missing account, or no amount', () => {
    const m = sampleMonth();
    expect(() => applyOp(m, K, { type: 'transfer.add', id: 't1', fromId: 'chk1', toId: 'chk1', amount: 5 })).toThrow(/two different/);
    expect(() => applyOp(m, K, { type: 'transfer.add', id: 't1', fromId: 'chk1', toId: 'nope', amount: 5 })).toThrow(/isn’t in this month/);
    expect(() => applyOp(m, K, { type: 'transfer.add', id: 't1', fromId: 'chk1', toId: 'sav1', amount: 0 })).toThrow(/amount/);
    expect(m.transfers).toEqual([]);
  });

  it('removing an account removes its transfers', () => {
    const m = sampleMonth();
    applyOp(m, K, { type: 'transfer.add', id: 't1', fromId: 'chk1', toId: 'sav1', amount: 50 });
    applyOp(m, K, { type: 'account.remove', id: 'sav1' });
    expect(m.transfers).toEqual([]);
    expect(left(m, 'chk1')).toBe(1321.76);
  });

  it('suggests where a shortfall transfer could come from', () => {
    const m = sampleMonth();
    expect(surplusAccounts(m, 'sav1').map(x => [x.account.id, x.left])).toEqual([['chk1', 1321.76], ['chk2', 470.37]]);
  });

  it('a new month copies monthly transfers (not done) and leaves one-offs; forecast balances include them', () => {
    const m = sampleMonth();
    applyOp(m, K, { type: 'transfer.add', id: 't1', fromId: 'chk1', toId: 'sav1', amount: 500, recurring: true });
    applyOp(m, K, { type: 'transfer.add', id: 't2', fromId: 'chk2', toId: 'sav1', amount: 100 });
    applyOp(m, K, { type: 'transfer.update', id: 't1', patch: { done: true } });
    const nm = buildNewMonth(m, { balances: 'forecast', cardBills: 'keep', copyOneTime: false }, seqId);
    expect(nm.transfers).toHaveLength(1);
    expect(nm.transfers[0]).toMatchObject({ fromId: 'chk1', toId: 'sav1', amount: 500, recurring: true, done: false });
    expect(nm.transfers[0].id).not.toBe('t1');
    expect(nm.accounts.map(a => a.balance)).toEqual([821.76, 370.37, 0]);
  });

  it('round-trips through a backup; older backups without transfers read as none', () => {
    const st = { current: K, months: { [K]: sampleMonth() } };
    applyOp(st.months[K], K, { type: 'transfer.add', id: 't1', fromId: 'chk1', toId: 'sav1', amount: 5, note: 'x' });
    expect(readBackup(JSON.parse(JSON.stringify(toBackup(st)))).months[K].transfers).toEqual([{ id: 't1', fromId: 'chk1', toId: 'sav1', amount: 5, note: 'x', recurring: false, done: false }]);
    const old = JSON.parse(JSON.stringify(toBackup(st)));
    delete old.months[K].transfers;
    expect(readBackup(old).months[K].transfers).toEqual([]);
  });
});

describe('external deposits (money from outside the household)', () => {
  it('add to one account and to the household; count toward cash on hand once done', () => {
    const m = sampleMonth();
    const before = monthTotals(m);
    expect(shortfalls(m).map(x => [x.account.id, x.need])).toEqual([['sav1', 600]]);
    applyOp(m, K, { type: 'transfer.add', id: 'd1', fromId: EXTERNAL, toId: 'sav1', amount: '600', note: 'Tax refund' });
    expect(acctStats(m, m.accounts[2])).toMatchObject({ extIn: 600, xferIn: 0, xferOut: 0, left: 0 });
    expect(left(m, 'chk1')).toBe(1321.76);
    expect(shortfalls(m)).toEqual([]);
    const after = monthTotals(m);
    expect(after.left).toBe(before.left + 600);
    expect(after.deposits).toBe(before.deposits + 600);
    expect(after.onHand).toBe(before.onHand);
    applyOp(m, K, { type: 'transfer.update', id: 'd1', patch: { done: true } });
    expect(monthTotals(m).onHand).toBe(before.onHand + 600);
    expect(m.accounts.map(a => a.balance)).toEqual([580, 120, 300]);
  });

  it('needs a real account and an amount; can be switched to and from a transfer', () => {
    const m = sampleMonth();
    expect(() => applyOp(m, K, { type: 'transfer.add', id: 'd1', fromId: EXTERNAL, toId: 'nope', amount: 5 })).toThrow(/deposit into/);
    expect(() => applyOp(m, K, { type: 'transfer.add', id: 'd1', fromId: EXTERNAL, toId: 'sav1', amount: 0 })).toThrow(/amount to deposit/);
    applyOp(m, K, { type: 'transfer.add', id: 'd1', fromId: EXTERNAL, toId: 'sav1', amount: 50 });
    applyOp(m, K, { type: 'transfer.update', id: 'd1', patch: { fromId: 'chk1' } });
    expect(acctStats(m, m.accounts[0])).toMatchObject({ xferOut: 50 });
    applyOp(m, K, { type: 'transfer.update', id: 'd1', patch: { fromId: EXTERNAL } });
    expect(acctStats(m, m.accounts[0])).toMatchObject({ xferOut: 0 });
    expect(acctStats(m, m.accounts[2])).toMatchObject({ extIn: 50 });
  });

  it('removing the account removes its deposits; monthly ones carry into a new month; backups keep them', () => {
    const m = sampleMonth();
    applyOp(m, K, { type: 'transfer.add', id: 'd1', fromId: EXTERNAL, toId: 'sav1', amount: 600, recurring: true });
    applyOp(m, K, { type: 'transfer.add', id: 'd2', fromId: EXTERNAL, toId: 'chk2', amount: 25 });
    const nm = buildNewMonth(m, { balances: 'forecast', cardBills: 'keep', copyOneTime: false }, seqId);
    expect(nm.transfers.map(t => [t.fromId, t.toId, t.amount, t.done])).toEqual([[EXTERNAL, 'sav1', 600, false]]);
    const st = { current: K, months: { [K]: m } };
    expect(readBackup(JSON.parse(JSON.stringify(toBackup(st)))).months[K].transfers.map(t => t.id)).toEqual(['d1', 'd2']);
    applyOp(m, K, { type: 'account.remove', id: 'sav1' });
    expect(m.transfers.map(t => t.id)).toEqual(['d2']);
  });
});

describe('next HELOC payment (for a draw from the transfer dialog)', () => {
  it('a draw leaves this month’s bill alone and shows up in next month’s payment', () => {
    const m = sampleMonth();
    expect(helocNextPayment(m, K)).toEqual({ key: '2026-12', amount: 373.71, interestOnly: true, balance: 55001.82 }); // 31 days
    expect(helocNextPayment(m, K, 1000).amount).toBe(380.51); // 56,001.82 × 8% × 31 ÷ 365
    const before = helocCalc(m, K).thisMonth;
    applyOp(m, K, { type: 'heloc.draw', id: 'd1', acctId: 'sav1', amount: 1000 });
    expect(helocCalc(m, K).thisMonth).toBe(before); // 361.66: still on the balance before the draw
    expect(helocNextPayment(m, K).amount).toBe(380.51);
    // paying this month’s bill splits it on that same balance: all interest, nothing to principal
    applyOp(m, K, { type: 'bill.update', id: 'b-heloc', patch: { paid: true } });
    expect(m.bills.find(b => b.id === 'b-heloc')!.helocApplied).toEqual({ interest: 361.66, principal: 0 });
    expect(helocNextPayment(m, K).amount).toBe(380.51);
  });

  it('counts the principal an unpaid bill will still pay off', () => {
    const m = sampleMonth();
    m.bills.find(b => b.id === 'b-heloc')!.amount = 1361.66; // 1,000 over the interest
    expect(helocNextPayment(m, K).balance).toBe(54001.82);
  });

  it('principal and interest in the repayment period', () => {
    const m = sampleMonth();
    const p = helocNextPayment(m, '2036-01');
    expect(p.interestOnly).toBe(false);
    expect(p.key).toBe('2036-02');
    expect(helocNextPayment(m, '2036-01', 5000).amount).toBeGreaterThan(p.amount);
  });
});
