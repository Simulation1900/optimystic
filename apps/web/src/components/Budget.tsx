import { Fragment, useMemo, useRef, useState, type FormEvent } from 'react';
import { addMonths, cents, fmt, guessCat, rememberedCat, monthBounds, monthLabel, monthPace, nextCardBills, r2, shortDate, uid, withPending, type CardExpense, type Month, type PendingCharge } from '@optimystic/core';
import { api } from '../api';
import { dispatch, flush, getState, openMonth, toast, useDerived, useStore } from '../store';
import { ask, Field, Modal, money2, usePhone } from '../ui';

const run = (f: () => void) => { try { f(); } catch (e) { toast((e as Error).message, true); } };

const NO_PENDING: PendingCharge[] = [];
/** Next month's card bills, with the budget as the reference for what's still to come (pending charges counted). */
export function useNextCardBills() {
  const month = useStore(s => s.month)!, key = useStore(s => s.key), today = useStore(s => s.today);
  const pending = useStore(s => (s.server?.key === key ? s.server.pending : undefined)) || NO_PENDING;
  return useMemo(() => nextCardBills(pending.length ? withPending(month, pending, key) : month, key, today), [month, key, today, pending]);
}

export function BudgetTab() {
  const month = useStore(s => s.month)!, key = useStore(s => s.key), today = useStore(s => s.today);
  const st = useDerived()!.budget;
  const b = month.budget, pace = monthPace(key, today);
  const saving = r2((Number(b.baseline) || 0) - st.projected);
  const [quick, setQuick] = useState(false);
  const pending = useStore(s => (s.server?.key === key ? s.server.pending : undefined)) || [];
  const statements = useStore(s => (s.server?.key === key ? s.server.statements : undefined)) || [];
  const pendingTotal = r2(pending.reduce((t, p) => t + p.amount, 0));
  const next = useNextCardBills();
  const pend = usePendingSums(key);
  const planned = useStore(s => (s.server?.key === key ? s.server.planned : undefined)) || [];
  const plannedMonths = [...new Set(planned.map(p => p.month))];
  const leftAfterPending = r2(st.left - pendingTotal);
  return (
    <section id="budget">
      <div className="hhead">
        <div><div className="eyebrow">Credit cards · calendar month</div><h2>Card budget</h2></div>
        <div className="hsub">Expenses logged here become next month’s card bills when you start a new month.</div>
      </div>
      <SyncLine />
      <div className="bsum">
        <div className="stat"><div className="k">Spent this month</div><div className="v num" data-testid="budget-spent">{fmt(st.spent)}</div><div className="sub">{b.expenses.length} expenses{pendingTotal ? <> · <span data-testid="pending-total">+{fmt(pendingTotal)} pending</span></> : null}</div></div>
        <div className="stat"><div className="k">Budget</div><div className="v num">{fmt(st.limit)}</div><div className="sub">{b.cats.length} categories</div></div>
        <div className="stat"><div className="k">Left to spend</div><div className={`v num ${leftAfterPending < 0 ? 'neg' : ''}`} data-testid="left-to-spend">{fmt(leftAfterPending)}</div>
          <div className="sub">{pendingTotal ? `after ${fmt(pendingTotal)} pending · ` : ''}{pace > 0 && pace < 1 ? Math.round(pace * 100) + '% of the month gone' : pace >= 1 ? 'month is over' : 'month hasn’t started'}</div></div>
        <div className="stat"><div className="k">Card bills next month</div><div className="v num" data-testid="card-bills-next">{fmt(next.total)}</div><div className="sub">each card’s budget, or its charges once over</div></div>
        <div className="stat"><div className="k">Vs. before the budget</div><div className={`v num ${saving >= 0 ? 'pos' : 'neg'}`}>{saving >= 0 ? '' : '−'}{fmt(Math.abs(saving))}</div>
          <div className="sub">a month, vs. <Field inputMode="decimal" aria-label="Typical monthly card spending before the budget" value={b.baseline} format={v => (Number(v) || 0).toFixed(0)}
            style={{ width: 62, border: 'none', borderBottom: '1px dashed var(--faint)', background: 'transparent', font: 'inherit', color: 'inherit' }}
            onCommit={v => run(() => dispatch({ type: 'budget.update', version: month.meta?.version, patch: { baseline: v } }))} /> average</div></div>
      </div>
      {plannedMonths.map(pm => {
        const rows = planned.filter(p => p.month === pm);
        const total = r2(rows.reduce((t, p) => t + p.limit, 0));
        return (
          <div key={pm} className="hcard planned" data-testid={`planned-${pm}`}>
            <div className="kv"><span><b>Planned for {monthLabel(pm)}</b></span><b className="num">{fmt(total)}</b></div>
            <div className="hnote">{rows.map(p => `${p.name} ${fmt(p.limit)}`).join(' · ')}</div>
            <div className="hnote">These limits replace the copied ones when you start {monthLabel(pm)}; other categories keep theirs.{' '}
              <button className="linkbtn" onClick={async () => {
                if (!(await ask(`Clear the limits planned for ${monthLabel(pm)}?`, 'Clear'))) return;
                try { await api('DELETE', `/api/planned/${pm}`); await openMonth(key); } catch (e) { toast((e as Error).message, true); }
              }}>Clear</button></div>
          </div>
        );
      })}
      <div className="bcards">
        {st.cards.map(c => {
          const cp = pend.byCard[c.id] || 0;
          return (
            <div key={c.id} className="hcard bcard" style={{ ['--c' as string]: c.color || 'var(--accent)' }}>
              <div className="optname"><span className="dot" style={{ background: c.color || 'var(--accent)' }} />{c.name}</div>
              <div className="big num" style={{ marginTop: 8 }}>{fmt(c.spent)}</div>
              <div className="hnote">spent of {fmt(c.budget)} budgeted this month</div>
              <SpendBar cls="pace" spent={c.spent} pending={cp} limit={c.budget}>{pace > 0 && pace < 1 && <b style={{ left: pace * 100 + '%' }} title="Where you'd be at an even pace" />}</SpendBar>
              {cp > 0 && <div className="hnote" data-testid={`card-pending-${c.id}`}>+{fmt(cp)} pending</div>}
              {(() => {
                const s = statements.find(x => x.cardId === c.id);
                if (!s) return <>
                  <div className="kv"><span>Projected bill</span><b className="num">{fmt(c.projected)}</b></div>
                  <div className="hnote">{c.billName ? `Becomes “${c.billName}” next month` : 'Not linked to a bill'}</div>
                </>;
                const card = month.budget.cards.find(x => x.id === c.id);
                return <div data-testid={`statement-${c.id}`}>
                  <div className="kv"><span>Statement {shortDate(s.start)} – {shortDate(s.end)}</span><b className="num">{fmt(s.soFar)}{s.closed ? '' : ' so far'}</b></div>
                  <div className="kv"><span>{s.entered !== null ? 'Statement balance (from the bank)' : s.closed ? 'Statement total' : 'Projected statement'}</span><b className="num" data-testid={`statement-amount-${c.id}`}>{fmt(s.amount)}</b></div>
                  <label className="kv">
                    <span>Bank’s statement balance</span>
                    <span className="inwrap money" style={{ maxWidth: 120 }}><Field inputMode="decimal" placeholder={s.closed ? 'Enter it' : 'Once it closes'} aria-label={`${c.name} statement balance from the bank`}
                      value={s.entered ?? ''} format={v => v === '' || v === null || v === undefined ? '' : (Number(v) || 0).toFixed(2)}
                      onCommit={v => run(() => dispatch({ type: 'card.update', id: c.id, version: card?.version, patch: { statementBalance: v } }))} /></span>
                  </label>
                  {s.entered !== null
                    ? <div className="hnote">{`Paying ${fmt(s.entered)} by the due date keeps this card at zero interest. The charges here come to ${fmt(s.soFar)}; clear the box to go back to them.`}</div>
                    : s.closed && <div className="hnote">The bank’s statement can differ from the charges here (posting dates, fees, interest). Enter its balance to pay exactly that.</div>}
                  <div className="hnote">{s.billName ? `This month’s “${s.billName}”${s.dueDate ? `, due ${shortDate(s.dueDate)}` : ''}. ${s.closed ? 'Final.' : `Final once it closes ${shortDate(s.end)}.`}` : 'Not linked to a bill'}</div>
                  {(() => { const n = next.cards.find(x => x.cardId === c.id); return n?.start ? <div className="kv" data-testid={`next-statement-${c.id}`}><span>Next statement {shortDate(n.start)} – {shortDate(n.end!)}</span><b className="num">≈ {fmt(n.amount)}</b></div> : null; })()}
                  {s.incomplete && <div className="hwarn">Part of this statement is from {monthLabel(addMonths(mkeyOf(s.start), 0))}, which isn’t in the planner, so the total may be short.</div>}
                </div>;
              })()}
            </div>
          );
        })}
      </div>
      <div className="bgrid">
        <Categories month={month} />
        <div>
          <div className="hcard addcard">
            <h3>Add an expense</h3>
            <AddExpense month={month} mkey={key} today={today} />
          </div>
          <div className="hcard csvcard">
            <CsvImport month={month} mkey={key} />
            <div className="hdiv" />
            <Cards month={month} />
          </div>
        </div>
      </div>
      <Expenses month={month} mkey={key} />
      <button className="fab" aria-label="Add an expense" onClick={() => setQuick(true)}>+</button>
      {quick && (
        <Modal sheet onClose={() => setQuick(false)} label="Add an expense">
          <h3>Add an expense</h3>
          <AddExpense month={month} mkey={key} today={today} onDone={() => setQuick(false)} autoFocus />
        </Modal>
      )}
    </section>
  );
}

/** A charge in a category: a posted expense or a pending charge. */
type CatItem = { id: string; date: string; desc: string; amount: number; cardId: string; exp?: CardExpense; pend?: PendingCharge };

function Categories({ month }: { month: Month }) {
  const b = month.budget, st = useDerived()!.budget;
  const mkey = useStore(s => s.key);
  const pend = usePendingSums(mkey);
  const pending = useStore(s => (s.server?.key === mkey ? s.server.pending : undefined)) || [];
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<CardExpense | null>(null);
  const [pickPending, setPickPending] = useState<PendingCharge | null>(null);
  const phone = usePhone();
  // Pending first (newest first), then posted (newest first): the same order as the Expenses list.
  const itemsOf = (catId: string): CatItem[] => [
    ...pending.filter(p => p.catId === catId).sort((x, y) => y.date.localeCompare(x.date)).map(p => ({ id: 'p' + p.id, date: p.date, desc: p.desc, amount: p.amount, cardId: p.cardId, pend: p })),
    ...b.expenses.filter(e => e.catId === catId).sort((x, y) => y.date.localeCompare(x.date) || y.id.localeCompare(x.id))
      .map(e => ({ id: e.id, date: e.date, desc: e.desc, amount: Number(e.amount) || 0, cardId: e.cardId, exp: e }))
  ];
  return (
    <div className="hcard">
      <h3>Categories</h3>
      {editing && <ExpenseSheet e={editing} month={month} mkey={mkey} onClose={() => setEditing(null)} />}
      {pickPending && <PendingSheet p={pickPending} month={month} onClose={() => setPickPending(null)} />}
      <table className="btable cattable"><thead><tr><th>Category</th><th className="hide-sm">Card</th><th className="r">Limit</th><th className="r">Spent</th><th className="r">Left</th><th className="hide-sm" /><th /></tr></thead>
        <tbody>{b.cats.map(k => {
          const sp = r2(st.byCat[k.id] || 0), pp = pend.byCat[k.id] || 0, lim = Number(k.limit) || 0, left = r2(lim - sp - pp);
          const items = itemsOf(k.id), isOpen = open === k.id;
          const bar = (cls: string, phoneBar: boolean) => (
            <button type="button" className={`catbar ${phoneBar ? 'phone-only' : ''}`} aria-expanded={isOpen}
              aria-label={`${isOpen ? 'Hide' : 'Show'} the ${items.length} charge${items.length === 1 ? '' : 's'} in ${k.name}`}
              data-testid={phoneBar ? undefined : `catbar-${k.id}`} onClick={() => setOpen(isOpen ? null : k.id)}>
              <SpendBar cls={cls} spent={sp} pending={pp} limit={lim} label={phoneBar ? undefined : `${k.name} spent`} />
              {!phoneBar && !isOpen && <CatPop items={items} />}
            </button>
          );
          return (<Fragment key={k.id}>
            <tr data-cat={k.name} className={isOpen ? 'catopen' : ''}>
              <td><Field aria-label="Category name" value={k.name} onCommit={v => run(() => dispatch({ type: 'cat.update', id: k.id, version: k.version, patch: { name: v } }))} />
                {bar('minibar', true)}</td>
              <td className="hide-sm"><select aria-label={`${k.name} card`} value={k.cardId} onChange={e => run(() => dispatch({ type: 'cat.update', id: k.id, version: k.version, patch: { cardId: e.target.value } }))}>
                {b.cards.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></td>
              <td className="r"><Field className="r lim" inputMode="decimal" aria-label={`${k.name} monthly limit`} value={lim} format={money2}
                onCommit={v => run(() => dispatch({ type: 'cat.update', id: k.id, version: k.version, patch: { limit: v } }))} /></td>
              <td className="r num">{fmt(sp)}{pp > 0 && <div className="pendnote" data-testid={`cat-pending-${k.id}`}>+{fmt(pp)} pending</div>}</td>
              <td className={`r num ${left < 0 ? 'neg' : ''}`}>{fmt(left)}</td>
              <td className="hide-sm" style={{ width: '18%' }}>{bar('minibar', false)}</td>
              <td><button className="x" title="Remove category" aria-label={`Remove ${k.name}`} onClick={async () => {
                const n = b.expenses.filter(x => x.catId === k.id).length;
                const other = b.cats.find(x => x.name.toLowerCase() === 'other' && x.id !== k.id);
                if (await ask(`Remove “${k.name}”?${n ? `\n\nIts ${n} expense(s) move to ${other ? '“Other”' : 'the first category'}.` : ''}`, 'Remove'))
                  run(() => dispatch({ type: 'cat.remove', id: k.id, version: k.version }));
              }}>×</button></td>
            </tr>
            {/* Span only the visible columns: hidden ones counted in a span would add empty columns on a phone. */}
            {isOpen && <tr className="catitems"><td colSpan={phone ? 5 : 7}>
              <CatItems items={items} name={k.name} cardName={id => b.cards.find(c => c.id === id)?.name || ''}
                onEdit={i => (i.exp ? setEditing(i.exp) : i.pend && setPickPending(i.pend))} />
            </td></tr>}
          </Fragment>);
        })}</tbody>
        <tfoot><tr><td><b>Total</b></td><td className="hide-sm" /><td className="r num"><b>{fmt(st.limit)}</b></td><td className="r num"><b>{fmt(st.spent)}</b>{pend.total > 0 && <div className="pendnote">+{fmt(pend.total)} pending</div>}</td><td className={`r num ${st.left - pend.total < 0 ? 'neg' : ''}`} data-testid="cats-left-total"><b>{fmt(r2(st.left - pend.total))}</b></td><td className="hide-sm" /><td /></tr></tfoot>
      </table>
      <button className="linkbtn" onClick={() => run(() => dispatch({ type: 'cat.add', id: 'cat-' + uid(), cardId: b.cards[0]?.id }))}>+ Add category</button>
    </div>
  );
}

function AddExpense({ month, mkey, today, onDone, autoFocus }: { month: Month; mkey: string; today: string; onDone?: () => void; autoFocus?: boolean }) {
  const b = month.budget, { first, last } = monthBounds(mkey);
  const dflt = today >= first && today <= last ? today : first;
  const cardFor = (catId: string) => b.cats.find(x => x.id === catId)?.cardId || b.cards[0]?.id || '';
  const [desc, setDesc] = useState(''), [amt, setAmt] = useState(''), [date, setDate] = useState(dflt);
  const [cat, setCat] = useState(b.cats[0]?.id || ''), [card, setCard] = useState(cardFor(b.cats[0]?.id || ''));
  const touched = useRef(false);
  const descRef = useRef<HTMLInputElement>(null);
  const memory = useStore(s => s.server?.catMemory);
  const [fromPast, setFromPast] = useState<string | null>(null);
  function onDesc(v: string) {
    setDesc(v);
    if (touched.current) return;
    // Past choices for this merchant come first, then the keyword rules.
    const past = rememberedCat(v, b, memory);
    setFromPast(past ? past.name : null);
    const k = past || guessCat(v, b);
    if (k) { setCat(k.id); setCard(k.cardId || card); }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    const amount = cents(amt);
    if (!desc.trim() || !amount || !date) return;
    try {
      dispatch({ type: 'expense.add', id: uid(), date, desc: desc.trim(), amount, catId: cat, cardId: card });
      setDesc(''); setAmt(''); touched.current = false; setFromPast(null);
      onDone ? onDone() : descRef.current?.focus();
    } catch (err) { toast((err as Error).message, true); }
  }
  return (
    <form className="addexp" autoComplete="off" onSubmit={submit}>
      <div className="full"><label htmlFor={`bDesc${onDone ? 'q' : ''}`}>Description</label><input ref={descRef} id={`bDesc${onDone ? 'q' : ''}`} placeholder="e.g. Kroger" required autoFocus={autoFocus} value={desc} onChange={e => onDesc(e.target.value)} /></div>
      <div><label htmlFor={`bAmt${onDone ? 'q' : ''}`}>Amount</label><input id={`bAmt${onDone ? 'q' : ''}`} inputMode="decimal" placeholder="0.00" required value={amt} onChange={e => setAmt(e.target.value)} /></div>
      <div><label htmlFor={`bDate${onDone ? 'q' : ''}`}>Date</label><input type="date" id={`bDate${onDone ? 'q' : ''}`} min={first} max={last} required value={date} onChange={e => setDate(e.target.value)} /></div>
      <div><label htmlFor={`bCat${onDone ? 'q' : ''}`}>Category</label><select id={`bCat${onDone ? 'q' : ''}`} value={cat} onChange={e => { touched.current = true; setFromPast(null); setCat(e.target.value); setCard(cardFor(e.target.value)); }}>
        {b.cats.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}</select>
        {fromPast && <div className="hnote" data-testid="cat-from-past" style={{ marginTop: 4 }}>Suggested from your past purchases at this store</div>}</div>
      <div><label htmlFor={`bCard${onDone ? 'q' : ''}`}>Card</label><select id={`bCard${onDone ? 'q' : ''}`} value={card} onChange={e => setCard(e.target.value)}>
        {b.cards.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
      <div className="full"><button className="pbtn wide" type="submit" style={{ marginTop: 4 }}>Add expense</button></div>
    </form>
  );
}

function CsvImport({ month, mkey }: { month: Month; mkey: string }) {
  const b = month.budget;
  const [card, setCard] = useState(b.cards[0]?.id || '');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  async function onFile(f: File) {
    setBusy(true); setStatus('Reading…');
    try {
      await flush();
      const r = await api<{ message: string }>('POST', '/api/budget/import', { card, csv: await f.text(), month: mkey });
      setStatus(r.message);
      await openMonth(getState().key);
    } catch (e) { setStatus((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <>
      <div className="settings-label">Import a card download (CSV)</div>
      <div className="btools">
        <select aria-label="Card the file is from" value={card} onChange={e => setCard(e.target.value)}>{b.cards.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <label className="mini" style={{ cursor: busy ? 'wait' : 'pointer' }}>Choose CSV<input type="file" accept=".csv,text/csv" hidden disabled={busy} data-testid="csv-input"
          onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} /></label>
      </div>
      <div className="hnote">Payments are skipped, returns count as credits, and each line is filed in the month of its date. Lines already logged aren’t added twice. Lines from a month that isn’t in the planner yet are skipped.</div>
      <div className={`bstatus ${status.startsWith('✓') ? 'ok' : ''}`} role="status" data-testid="csv-status">{status}</div>
    </>
  );
}

function Cards({ month }: { month: Month }) {
  const b = month.budget, billNames = [...new Set(month.bills.map(x => x.name))];
  return (
    <>
      <h3>Cards</h3>
      <p className="hnote" style={{ margin: '0 0 8px' }}>With a closing day, a card’s bill is the statement that closes that month (paid in full); without one, it follows the calendar-month budget.</p>
      <table className="btable cardtable"><thead><tr><th>Card</th><th>Bill</th><th className="r">Closes</th><th className="r">Due</th><th /></tr></thead>
        <tbody>{b.cards.map(c => (
          <tr key={c.id}>
            <td><Field aria-label="Card name" value={c.name} onCommit={v => run(() => dispatch({ type: 'card.update', id: c.id, version: c.version, patch: { name: v } }))} /></td>
            <td><select aria-label={`${c.name} bill`} value={c.billName} onChange={e => run(() => dispatch({ type: 'card.update', id: c.id, version: c.version, patch: { billName: e.target.value } }))}>
              <option value="">(no bill)</option>
              {billNames.concat(c.billName && !billNames.includes(c.billName) ? [c.billName] : []).map(n => <option key={n} value={n}>{n}</option>)}
            </select></td>
            <td className="r"><Field className="r day" inputMode="numeric" commitAfterMs={1200} aria-label={`${c.name} statement closing day`} placeholder="—" value={c.closeDay ?? ''}
              onCommit={v => run(() => dispatch({ type: 'card.update', id: c.id, version: c.version, patch: { closeDay: v || null } }))} /></td>
            <td className="r"><Field className="r day" inputMode="numeric" commitAfterMs={1200} aria-label={`${c.name} payment due day`} placeholder="—" value={c.dueDay ?? ''}
              onCommit={v => run(() => dispatch({ type: 'card.update', id: c.id, version: c.version, patch: { dueDay: v || null } }))} /></td>
            <td><button className="x" title="Remove card" aria-label={`Remove ${c.name}`} onClick={async () => {
              if (b.cards.length <= 1) return toast('Keep at least one card.', true);
              const to = b.cards.find(x => x.id !== c.id)!;
              if (await ask(`Remove “${c.name}”? Its expenses and categories move to “${to.name}”.`, 'Remove')) run(() => dispatch({ type: 'card.remove', id: c.id, version: c.version }));
            }}>×</button></td>
          </tr>
        ))}</tbody></table>
      <button className="linkbtn" onClick={() => run(() => dispatch({ type: 'card.add', id: 'card-' + uid() }))}>+ Add card</button>
    </>
  );
}

function Expenses({ month, mkey }: { month: Month; mkey: string }) {
  const b = month.budget;
  const [group, setGroup] = useState<'date' | 'cat' | 'card'>('date');
  const [fCat, setFCat] = useState(''), [fCard, setFCard] = useState('');
  const ex = b.expenses.filter(e => (!fCat || e.catId === fCat) && (!fCard || e.cardId === fCard))
    .slice().sort((x, y) => y.date.localeCompare(x.date) || y.id.localeCompare(x.id));
  const phone = usePhone();
  const [editing, setEditing] = useState<CardExpense | null>(null);
  const [pickPending, setPickPending] = useState<PendingCharge | null>(null);
  const row = (e: CardExpense) => (
    <tr key={e.id} data-expense={e.desc}>
      <td className="num">{shortDate(e.date)}</td>
      <td>{phone
        ? <button type="button" className="rowbtn" onClick={() => setEditing(e)} aria-label={`Edit ${e.desc}`}>{e.desc}<span className="rowcat">{b.cats.find(k => k.id === e.catId)?.name || 'No category'}</span></button>
        : <Field aria-label="Description" value={e.desc} onCommit={v => run(() => dispatch({ type: 'expense.update', id: e.id, version: e.version, patch: { desc: v } }))} />}</td>
      <td className="hide-sm"><select aria-label={`${e.desc} category`} value={e.catId} onChange={x => run(() => dispatch({ type: 'expense.update', id: e.id, version: e.version, patch: { catId: x.target.value } }))}>
        {b.cats.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}</select></td>
      <td className="hide-sm"><select aria-label={`${e.desc} card`} value={e.cardId} onChange={x => run(() => dispatch({ type: 'expense.update', id: e.id, version: e.version, patch: { cardId: x.target.value } }))}>
        {b.cards.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></td>
      <td className="r"><Field className="r lim" inputMode="decimal" aria-label={`${e.desc} amount`} value={e.amount} format={money2}
        onCommit={v => run(() => dispatch({ type: 'expense.update', id: e.id, version: e.version, patch: { amount: v } }))} /></td>
      <td><button className="x" title="Delete expense" aria-label={`Delete ${e.desc}`} onClick={() => run(() => dispatch({ type: 'expense.remove', id: e.id, version: e.version }))}>×</button></td>
    </tr>
  );
  const pend = (useStore(s => (s.server?.key === mkey ? s.server.pending : undefined)) || [])
    .filter(p => (!fCat || p.catId === fCat) && (!fCard || p.cardId === fCard));
  const cardName = (id: string) => b.cards.find(c => c.id === id)?.name || '';
  // Pending charges sit on top, greyed: not in any total until they post (their id and amount can change).
  const pendRows = pend.map(p => (
    <tr key={'p' + p.id} className="pendrow" data-testid="pending-row">
      <td className="num">{shortDate(p.date)}</td>
      <td>{phone
        ? <button type="button" className="rowbtn" onClick={() => setPickPending(p)} aria-label={`Category for pending ${p.desc}`}>{p.desc} <span className="tag">Pending</span><span className="rowcat">{b.cats.find(k => k.id === p.catId)?.name || 'No category'}</span></button>
        : <>{p.desc} <span className="tag">Pending</span></>}</td>
      <td className="hide-sm"><select aria-label={`${p.desc} pending category`} value={p.catId || ''} onChange={x => setPendingCategory(p.id, x.target.value)}>
        {!p.catId && <option value="">—</option>}
        {b.cats.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}</select></td>
      <td className="hide-sm">{cardName(p.cardId)}</td>
      <td className="r num">{fmt(p.amount)}</td><td />
    </tr>
  ));
  let body;
  if (!ex.length && pendRows.length) body = null;
  else if (!ex.length) body = <tr><td colSpan={6} className="hnote" style={{ padding: '18px 6px' }}>No expenses {b.expenses.length ? 'match the filter' : `logged for ${monthLabel(mkey)} yet`}.</td></tr>;
  else if (group === 'date') body = ex.map(row);
  else {
    const groups = group === 'cat' ? b.cats.map(k => [k.id, k.name]) : b.cards.map(c => [c.id, c.name]);
    const field = group === 'cat' ? 'catId' : 'cardId';
    body = groups.map(([id, name]) => {
      const rows = ex.filter(e => e[field] === id);
      if (!rows.length) return null;
      const tot = r2(rows.reduce((t, e) => t + (Number(e.amount) || 0), 0));
      return [<tr className="grp" key={'g' + id}><td colSpan={4}>{name} · {rows.length}</td><td className="r num">{fmt(tot)}</td><td /></tr>, ...rows.map(row)];
    });
  }
  return (
    <div className="hcard">
      <div className="charthead"><h3>Expenses in {monthLabel(mkey)}</h3>
        <div className="btools">
          <select aria-label="Sort" value={group} onChange={e => setGroup(e.target.value as 'date')}><option value="date">Newest first</option><option value="cat">Group by category</option><option value="card">Group by card</option></select>
          <select aria-label="Filter by category" value={fCat} onChange={e => setFCat(e.target.value)}><option value="">All categories</option>{b.cats.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}</select>
          <select aria-label="Filter by card" value={fCard} onChange={e => setFCard(e.target.value)}><option value="">All cards</option>{b.cards.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </div></div>
      {editing && <ExpenseSheet e={editing} month={month} mkey={mkey} onClose={() => setEditing(null)} />}
      {pickPending && <PendingSheet p={pickPending} month={month} onClose={() => setPickPending(null)} />}
      <div className="bscroll"><table className="btable exptable"><thead><tr><th>Date</th><th>Description</th><th className="hide-sm">Category</th><th className="hide-sm">Card</th><th className="r">Amount</th><th /></tr></thead><tbody>{pendRows}{body}</tbody></table></div>
    </div>
  );
}

/** Card sync status on the Card budget tab, with Sync now. Hidden until card sync is connected. */
function SyncLine() {
  const sync = useStore(s => s.server?.sync);
  const [busy, setBusy] = useState(false);
  if (!sync?.connected) return null;
  async function run() {
    setBusy(true);
    try {
      await flush();
      const r = await api<{ lastResult: { message: string } | null; lastError: string | null }>('POST', '/api/sync/run');
      await openMonth(getState().key);
      if (r.lastError) toast(r.lastError, true); else if (r.lastResult) toast(r.lastResult.message);
    } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); }
  }
  const when = sync.lastSyncAt ? new Date(sync.lastSyncAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : 'not yet';
  return (
    <div className={`banner ${sync.lastError || sync.behind?.length ? 'warnbanner' : ''}`} data-testid="sync-line">
      <span className="grow">{sync.lastError ? <><b>Card sync needs attention.</b> {sync.lastError}</> : <>Cards synced {when}.</>}
        {!!sync.behind?.length && <span data-testid="sync-behind"> {sync.behind.map(b => `${b.name}’s newest charge is from ${new Date(b.newestCharge).toLocaleDateString([], { month: 'short', day: 'numeric' })}`).join('; ')}, so its bank data may be behind (charges you see in its app may not be here yet).</span>}</span>
      <button className="mini" onClick={run} disabled={busy}>{busy ? 'Syncing…' : 'Sync now'}</button>
    </div>
  );
}

const mkeyOf = (iso: string) => iso.slice(0, 7);

/** Pending charges dated this month, summed by category and by card (they show in the bars, not in Spent). */
function usePendingSums(key: string) {
  const pending = useStore(s => (s.server?.key === key ? s.server.pending : undefined)) || [];
  const byCat: Record<string, number> = {}, byCard: Record<string, number> = {};
  pending.forEach(p => {
    if (p.catId) byCat[p.catId] = r2((byCat[p.catId] || 0) + p.amount);
    byCard[p.cardId] = r2((byCard[p.cardId] || 0) + p.amount);
  });
  return { byCat, byCard, total: r2(pending.reduce((t, p) => t + p.amount, 0)) };
}

/** A spend bar: posted charges solid, pending ones translucent after them, red once the two together pass the limit. */
function SpendBar({ spent, pending, limit, cls = 'minibar', label, children }: { spent: number; pending: number; limit: number; cls?: string; label?: string; children?: React.ReactNode }) {
  const pct = (v: number) => (limit > 0 ? Math.max(0, Math.min(100, v / limit * 100)) : (v > 0 ? 100 : 0));
  const solid = pct(spent), both = pct(spent + pending);
  return (
    <div className={`${cls} ${spent + pending > limit + 0.004 ? 'over' : ''}`} role={label ? 'progressbar' : undefined} aria-label={label}
      aria-valuenow={label ? Math.round(both) : undefined} aria-valuemin={label ? 0 : undefined} aria-valuemax={label ? 100 : undefined}>
      <i style={{ width: solid + '%' }} />
      {pending > 0 && <i className="pendseg" data-testid="pending-seg" style={{ left: solid + '%', width: Math.max(0, both - solid) + '%' }} title={`${fmt(pending)} pending`} />}
      {children}
    </div>
  );
}

/** The hover list on a category's bar (pointer devices only; CSS hides it elsewhere). Spans, since it sits in a button. */
function CatPop({ items }: { items: CatItem[] }) {
  return (
    <span className="catpop" role="tooltip">
      {items.length ? items.map(i => (
        <span key={i.id} className={`cpi ${i.pend ? 'pend' : ''}`}>
          <span className="cd num">{shortDate(i.date)}</span>
          <span className="cn">{i.desc}{i.pend && <span className="tag">Pending</span>}</span>
          <span className="ca num">{fmt(i.amount)}</span>
        </span>
      )) : <span className="cpe">No charges yet.</span>}
      {items.length > 0 && <span className="cph">Click the bar for details</span>}
    </span>
  );
}

const SOURCE: Record<string, string> = { manual: 'Added by hand', csv: 'CSV import', sync: 'Card sync' };

/** A category's charges, opened from its bar. Each one expands to its details. */
function CatItems({ items, name, cardName, onEdit }: { items: CatItem[]; name: string; cardName: (id: string) => string; onEdit: (i: CatItem) => void }) {
  const [shown, setShown] = useState<string | null>(null);
  if (!items.length) return <div className="hnote" data-testid="cat-items">Nothing in {name} yet this month.</div>;
  return (
    <ul className="citems" data-testid="cat-items" aria-label={`Charges in ${name}`}>
      {items.map(i => {
        const on = shown === i.id;
        return (
          <li key={i.id} className={`${i.pend ? 'pend' : ''} ${on ? 'on' : ''}`}>
            <button type="button" className="citem" aria-expanded={on} onClick={() => setShown(on ? null : i.id)}>
              <span className="cd num">{shortDate(i.date)}</span>
              <span className="cn">{i.desc}{i.pend && <span className="tag">Pending</span>}</span>
              <span className="ca num">{fmt(i.amount)}</span>
              <span className="chev" aria-hidden="true">{on ? '▾' : '▸'}</span>
            </button>
            {on && <div className="cdetail" data-testid="cat-item-detail">
              <div className="kv"><span>Date</span><b>{new Date(i.date + 'T12:00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</b></div>
              <div className="kv"><span>Card</span><b>{cardName(i.cardId) || '—'}</b></div>
              <div className="kv"><span>Amount</span><b className="num">{fmt(i.amount)}</b></div>
              <div className="kv"><span>Status</span><b>{i.pend ? 'Pending · not in Spent until it posts' : 'Posted'}</b></div>
              {i.exp && <div className="kv"><span>From</span><b>{SOURCE[i.exp.source || 'manual'] || 'Added by hand'}</b></div>}
              <button type="button" className="mini" onClick={() => onEdit(i)}>{i.pend ? 'Change category' : 'Edit'}</button>
            </div>}
          </li>
        );
      })}
    </ul>
  );
}

async function setPendingCategory(id: string, catId: string) {
  try {
    await api('POST', `/api/sync/pending/${encodeURIComponent(id)}/category`, { catId });
    await openMonth(getState().key);
  } catch (e) { toast((e as Error).message, true); }
}

/** Edit one card expense (on a phone, where the table hides the category and card columns). */
function ExpenseSheet({ e, month, mkey, onClose }: { e: CardExpense; month: Month; mkey: string; onClose: () => void }) {
  const b = month.budget, { first, last } = monthBounds(mkey);
  const [desc, setDesc] = useState(e.desc), [amt, setAmt] = useState(e.amount.toFixed(2)), [date, setDate] = useState(e.date);
  const [cat, setCat] = useState(e.catId), [card, setCard] = useState(e.cardId);
  function save(ev: FormEvent) {
    ev.preventDefault();
    const patch: Record<string, unknown> = {};
    if (desc.trim() && desc.trim() !== e.desc) patch.desc = desc;
    if (cents(amt) && cents(amt) !== e.amount) patch.amount = amt;
    if (date !== e.date) patch.date = date;
    if (cat !== e.catId) patch.catId = cat;
    if (card !== e.cardId) patch.cardId = card;
    if (Object.keys(patch).length) run(() => dispatch({ type: 'expense.update', id: e.id, version: e.version, patch }));
    onClose();
  }
  return (
    <Modal sheet onClose={onClose} label={`Edit ${e.desc}`}>
      <h3>Edit expense</h3>
      <form className="addexp" onSubmit={save}>
        <div className="full"><label htmlFor="eCat">Category</label><select id="eCat" value={cat} onChange={x => setCat(x.target.value)} autoFocus>{b.cats.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}</select></div>
        <div className="full"><label htmlFor="eDesc">Description</label><input id="eDesc" value={desc} onChange={x => setDesc(x.target.value)} /></div>
        <div><label htmlFor="eAmt">Amount</label><input id="eAmt" inputMode="decimal" value={amt} onChange={x => setAmt(x.target.value)} /></div>
        <div><label htmlFor="eDate">Date</label><input id="eDate" type="date" min={first} max={last} value={date} onChange={x => setDate(x.target.value)} /></div>
        <div className="full"><label htmlFor="eCard">Card</label><select id="eCard" value={card} onChange={x => setCard(x.target.value)}>{b.cards.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div className="full dlgbtns" style={{ marginTop: 8 }}>
          <button type="button" className="del" onClick={async () => { if (await ask(`Delete “${e.desc}”?`, 'Delete')) { run(() => dispatch({ type: 'expense.remove', id: e.id, version: e.version })); onClose(); } }}>Delete</button>
          <span className="spacer" />
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="pbtn">Save</button>
        </div>
      </form>
      {e.source === 'sync' && <p className="hnote" style={{ marginTop: 8 }}>Brought in by card sync. A new category is remembered for this store.</p>}
    </Modal>
  );
}

/** Pick the category of a pending charge (remembered for the store, so it posts there too). */
function PendingSheet({ p, month, onClose }: { p: PendingCharge; month: Month; onClose: () => void }) {
  return (
    <Modal sheet onClose={onClose} label={`Category for ${p.desc}`}>
      <h3>{p.desc}</h3>
      <p className="lede">{fmt(p.amount)} · pending. Pick its category; it keeps it when it posts.</p>
      <div className="sheetlist">
        {month.budget.cats.map(k => (
          <button key={k.id} type="button" className={p.catId === k.id ? 'on' : ''} onClick={() => { setPendingCategory(p.id, k.id); onClose(); }}>
            <span className="sn">{k.name}</span>{p.catId === k.id && <span className="after">✓</span>}
          </button>
        ))}
      </div>
    </Modal>
  );
}
