// "Ask": a chat about the household's money. Claude gets the same data as the advice brief (cached between messages,
// so follow-ups are cheap), answers from it, and can change card budget limits (now or planned ahead) and add goals. Replies stream to the browser as server-sent
// events. Every call is costed against the same monthly cap as Refresh advice.
import Anthropic from '@anthropic-ai/sdk';
import type { FastifyInstance } from 'fastify';
import type { Db } from './db.js';
import type { Config } from './config.js';
import { requireUser } from './auth.js';
import { addMonths, applyOp, clone, GOAL_KINDS, isMonthKey, monthLabel } from '@optimystic/core';
import { createGoal, GoalError } from './goals.js';
import { PlanError, setPlanned } from './planned.js';
import { tx } from './db.js';
import { aiClient, monthSpend, recordUsage } from './aiadvice.js';
import { listMonths, loadMonth, lockMonths, saveMonth } from './repo.js';
import { refreshStatementBills } from './planner.js';

const HISTORY = 20;
const PER_HOUR = 40;

const RULES = `You are the household's budgeting assistant inside their self-hosted Bill Planner app. The household data
follows: their accounts, monthly bills, transfers, loans, HELOC, card spending by category (pending charges included and
marked), goals with progress, a month-by-month table, and the latest advice they received.

How to answer:
- Use only the numbers in the data and arithmetic on them. Never invent balances, rates, income or dates. If the data
  doesn't say, say so and suggest where in the app to look or what to enter.
- Be brief and concrete: a short paragraph or a few bullets, exact dollar figures, the names of the bills, categories,
  merchants, loans and accounts involved. Show a quick calculation when it helps.
- When an account ends the month short, the household covers it by drawing on the HELOC, so a shortfall is a HELOC
  draw: it adds to the balance at the HELOC's rate and raises the payment.
- You can change two things, only when the person asks (or clearly says yes to a change you suggested), never on your
  own initiative:
  - A card budget category's monthly limit, with set_category_limit. By default in the month they're viewing (named at
    the start of their message); pass month for another month. A month after the latest one in the planner isn't
    started yet: the limit is planned and applied when they start that month ("New month"); say so. Use category_id
    from card_budget.categories. Setting several categories (a whole budget plan) is one call per category; when they
    say "everything else $0", set each remaining category to 0 too. planned_limits in the data lists plans already made.
  - A goal, with add_goal. card_spending is a cap on a month's total card spending (target = the cap). Set start_month
    to the month the goal is for (a future month is fine) and put any breakdown they gave in notes.
  After a change, say what changed (old and new). Anything else (bills, accounts, transfers, loans, settings, editing
  or ending goals) you can't change: say exactly where in the app to do it.
- Don't recommend specific investment products; for tax or legal questions, suggest a professional.
- Plain text with simple "- " bullets; no headings, tables or code blocks.`;

const TOOLS: Anthropic.Tool[] = [{
  name: 'set_category_limit',
  description: 'Change the monthly spending limit of one card budget category: in the month the person is viewing, or in another month (a month not started yet gets the limit planned, applied when it is started). Only call this when the person asked to change a budget amount or agreed to a change you proposed.',
  input_schema: {
    type: 'object',
    properties: {
      category_id: { type: 'string', description: 'The category_id from card_budget.categories.' },
      new_limit: { type: 'number', description: 'The new monthly limit in dollars (0 or more).' },
      month: { type: 'string', description: 'YYYY-MM. Leave out for the month being viewed.' }
    },
    required: ['category_id', 'new_limit']
  },
  eager_input_streaming: true
} as Anthropic.Tool, {
  name: 'add_goal',
  description: 'Add a household goal. Only call this when the person asked for a goal or agreed to one you proposed.',
  input_schema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: Object.keys(GOAL_KINDS), description: 'loan_payoff and savings need ref; card_spending is a cap on a month\'s total card spending.' },
      title: { type: 'string', description: 'Short name, e.g. "January card budget: about $1,275".' },
      target: { type: 'number', description: 'The amount to reach: a balance, or a monthly cap (required for card_spending and savings).' },
      ref: { type: 'string', description: 'The loan or account name, for loan_payoff or savings.' },
      start_month: { type: 'string', description: 'YYYY-MM the goal starts (may be a future month). Leave out for the latest month.' },
      due_month: { type: 'string', description: 'YYYY-MM to reach it by (optional).' },
      notes: { type: 'string', description: 'Details, such as the category breakdown.' }
    },
    required: ['kind', 'title']
  },
  eager_input_streaming: true
} as Anthropic.Tool];

/** A limit changed by chat. `planned`: the month isn't started yet, so it's a planned limit. */
export type LimitChange = { kind: 'limit'; month: string; categoryId: string; name: string; from: number; to: number; planned?: boolean };
export type GoalAdded = { kind: 'goal'; goalId: number; title: string; month: string };

/** Apply one limit change the way the app's own edits are applied: locked, versioned, audited, statements refreshed. */
async function setCategoryLimit(db: Db, userId: number, viewing: string, input: unknown): Promise<LimitChange> {
  const x = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const id = typeof x.category_id === 'string' ? x.category_id : '';
  const limit = Number(x.new_limit);
  if (!id || !Number.isFinite(limit) || limit < 0 || limit > 100000) throw new Error('category_id and a new_limit from 0 to 100000 are required.');
  const key = x.month === undefined || x.month === null || x.month === '' ? viewing : String(x.month);
  if (!isMonthKey(key)) throw new Error('month looks like 2027-01.');
  const months = await listMonths(db);
  if (!months.includes(key)) {
    if (months.length && key < months[months.length - 1]) throw new Error(`${key} isn't in the planner, and it's before the latest month, so it can't be planned.`);
    try {
      const p = await tx(db, async c => { await c.query('LOCK TABLE planned_limits IN SHARE ROW EXCLUSIVE MODE'); return setPlanned(c, key, id, limit, userId); });
      return { kind: 'limit', month: key, categoryId: id, name: p.name, from: p.from, to: p.to, planned: true };
    } catch (e) { throw e instanceof PlanError ? new Error(e.message) : e; }
  }
  return tx(db, async c => {
    await lockMonths(c, [key]);
    const before = await loadMonth(c, key);
    if (!before) throw new Error(`There's no ${key} in the planner.`);
    const cat = before.budget.cats.find(k => k.id === id);
    if (!cat) throw new Error(`No category ${id} in ${key}.`);
    const after = clone(before);
    applyOp(after, key, { type: 'cat.update', id, patch: { limit: Math.round(limit * 100) / 100 } });
    await saveMonth(c, key, before, after, userId, 'chat');
    await refreshStatementBills(c, [key, addMonths(key, 1)], userId);
    return { kind: 'limit', month: key, categoryId: id, name: cat.name, from: Number(cat.limit) || 0, to: Number(after.budget.cats.find(k => k.id === id)!.limit) || 0 };
  });
}

async function addGoal(db: Db, userId: number, input: unknown): Promise<GoalAdded> {
  const x = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  try {
    const g = await createGoal(db, userId, { kind: x.kind, title: x.title, target: x.target ?? undefined, ref: x.ref, startMonth: x.start_month, dueMonth: x.due_month, notes: x.notes });
    return { kind: 'goal', goalId: g.id, title: g.title, month: g.startMonth };
  } catch (e) { throw e instanceof GoalError ? new Error(e.message) : e; }
}

const describeChange = (ch: LimitChange | GoalAdded) => ch.kind === 'goal' ? `Added the goal “${ch.title}”.`
  : `${ch.planned ? 'Planned' : 'Changed'} ${ch.name} for ${monthLabel(ch.month)}: $${ch.from} → $${ch.to}.`;

export function registerChat(app: FastifyInstance, db: Db, cfg: Config, h: { makeBrief: (n: number, q: string) => Promise<(Record<string, unknown> & { instructions: string }) | null> }) {
  const hits = new Map<number, number[]>();
  const allow = (uid: number) => {
    const now = Date.now(), list = (hits.get(uid) || []).filter(t => now - t < 3600_000);
    if (list.length >= PER_HOUR) return false;
    list.push(now); hits.set(uid, list); return true;
  };

  app.get('/api/chat', async (req, reply) => {
    const user = requireUser(req, reply); if (!user) return;
    const r = await db.query('SELECT role, content, created_at FROM chat_messages WHERE user_id = $1 ORDER BY id DESC LIMIT 60', [user.id]);
    return { available: !!cfg.anthropicApiKey, messages: r.rows.reverse().map(m => ({ role: m.role, content: m.content, at: new Date(m.created_at).toISOString() })) };
  });

  app.delete('/api/chat', async (req, reply) => {
    const user = requireUser(req, reply); if (!user) return;
    await db.query('DELETE FROM chat_messages WHERE user_id = $1', [user.id]);
    return { ok: true };
  });

  app.post('/api/chat', async (req, reply) => {
    const user = requireUser(req, reply); if (!user) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const message = String(body.message ?? '').trim().slice(0, 4000);
    const months = await listMonths(db);
    const viewing = isMonthKey(body.month) && months.includes(body.month as string) ? body.month as string : months[months.length - 1];
    if (!message) return reply.code(400).send({ error: 'Type a question first.' });
    if (!cfg.anthropicApiKey) return reply.code(400).send({ error: 'No Claude API key is set on the server, so chat is off.' });
    const spent = await monthSpend(db, cfg);
    if (spent >= cfg.aiMonthlyBudgetUsd) return reply.code(429).send({ error: `This month’s AI budget of $${cfg.aiMonthlyBudgetUsd} is used up.` });
    if (!allow(user.id)) return reply.code(429).send({ error: `That’s ${PER_HOUR} questions this hour. Try again a bit later.` });
    const brief = await h.makeBrief(6, '');
    if (!brief) return reply.code(404).send({ error: 'There are no months in the planner yet.' });

    // Leave out what changes on every call (the brief's timestamp) so the data block stays cached between messages.
    const { instructions: _i, return_format: _r, generated_at: _g, question: _q, ...data } = brief;
    const history = (await db.query('SELECT role, content FROM chat_messages WHERE user_id = $1 ORDER BY id DESC LIMIT $2', [user.id, HISTORY])).rows.reverse();
    while (history.length && history[0].role !== 'user') history.shift();
    await db.query('INSERT INTO chat_messages (user_id, role, content) VALUES ($1, $2, $3)', [user.id, 'user', message]);

    reply.hijack();
    const out = reply.raw;
    out.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' });
    const send = (e: Record<string, unknown>) => { if (!out.writableEnded) out.write(`data: ${JSON.stringify(e)}\n\n`); };
    let text = '', cost = 0;
    const changes: Array<LimitChange | GoalAdded> = [];
    const system: Anthropic.TextBlockParam[] = [{ type: 'text', text: RULES },
      { type: 'text', text: `Household data (JSON):\n${JSON.stringify(data)}`, cache_control: { type: 'ephemeral' } }];
    const convo: Anthropic.MessageParam[] = [...history.map(m => ({ role: m.role as 'user' | 'assistant', content: String(m.content) })),
      { role: 'user', content: `(Viewing ${viewing}.) ${message}` }];
    try {
      for (let turn = 0; turn < 8; turn++) {
        const stream = aiClient(cfg).messages.stream({ model: cfg.chatModel, max_tokens: 4000, system, tools: TOOLS, messages: convo });
        for await (const ev of stream) {
          if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') { text += ev.delta.text; send({ type: 'text', text: ev.delta.text }); }
        }
        const msg = await stream.finalMessage();
        cost += await recordUsage(db, user.id, 'chat', msg.model || cfg.chatModel, msg.usage);
        if (msg.stop_reason === 'refusal') { send({ type: 'error', message: 'Claude declined to answer that.' }); return; }
        if (msg.stop_reason !== 'tool_use') break;
        const results: Anthropic.ToolResultBlockParam[] = [];
        for (const b of msg.content) {
          if (b.type !== 'tool_use') continue;
          try {
            const ch = b.name === 'set_category_limit' ? await setCategoryLimit(db, user.id, viewing, b.input)
              : b.name === 'add_goal' ? await addGoal(db, user.id, b.input) : null;
            if (!ch) throw new Error(`Unknown tool ${b.name}.`);
            changes.push(ch);
            send({ type: 'change', ...ch });
            results.push({ type: 'tool_result', tool_use_id: b.id, content: JSON.stringify({ ok: true, ...ch }) });
          } catch (err) {
            results.push({ type: 'tool_result', tool_use_id: b.id, is_error: true, content: (err as Error).message });
          }
        }
        convo.push({ role: 'assistant', content: msg.content }, { role: 'user', content: results });
        if (text && !text.endsWith('\n')) { text += '\n\n'; send({ type: 'text', text: '\n\n' }); }
      }
      if (!text.trim() && !changes.length) { send({ type: 'error', message: 'Claude didn’t send an answer. Try asking again.' }); return; }
      const saved = text.trim() || changes.map(describeChange).join('\n');
      await db.query('INSERT INTO chat_messages (user_id, role, content) VALUES ($1, $2, $3)', [user.id, 'assistant', saved]);
      send({ type: 'done', costUsd: Math.round(cost * 10000) / 10000 });
    } catch (e) {
      const m = e instanceof Anthropic.AuthenticationError ? 'The Claude API key on the server was refused.'
        : e instanceof Anthropic.RateLimitError ? 'Claude is busy right now. Try again in a minute.'
          : e instanceof Anthropic.APIError ? `Claude returned an error (${e.status ?? 'no status'}). Try again.` : 'Something went wrong while answering. Try again.';
      if (text.trim()) await db.query('INSERT INTO chat_messages (user_id, role, content) VALUES ($1, $2, $3)', [user.id, 'assistant', text]).catch(() => undefined);
      send({ type: 'error', message: m });
    } finally {
      out.end();
    }
  });
}
