// Planned card budget limits: limits set ahead of time for a month that isn't in the planner yet (say, January while
// it's still November). They're applied when that month is started and then cleared.
import type { FastifyInstance } from 'fastify';
import { isMonthKey, type Month } from '@optimystic/core';
import type { Db, Tx } from './db.js';
import { requireUser } from './auth.js';
import { listMonths, loadMonth } from './repo.js';

type Q = Tx | Db | { query: Tx['query'] };

export interface PlannedLimit { month: string; catId: string; name: string; limit: number }

export class PlanError extends Error {}

/** Every planned limit, soonest month first, named from the latest month's categories. */
export async function loadPlanned(c: Q): Promise<PlannedLimit[]> {
  const rows = (await c.query('SELECT month_key, cat_key, monthly_limit FROM planned_limits ORDER BY month_key, cat_key')).rows;
  if (!rows.length) return [];
  const latest = (await listMonths(c as Tx)).slice(-1)[0];
  const m = latest ? await loadMonth(c as Tx, latest) : null;
  const name = (id: string) => m?.budget.cats.find(k => k.id === id)?.name ?? id;
  const order = (id: string) => { const i = m?.budget.cats.findIndex(k => k.id === id) ?? -1; return i < 0 ? 1e9 : i; };
  return rows.map(r => ({ month: r.month_key as string, catId: r.cat_key as string, name: name(r.cat_key as string), limit: Number(r.monthly_limit) }))
    .sort((a, b) => a.month.localeCompare(b.month) || order(a.catId) - order(b.catId));
}

/**
 * Plan a category's limit for a month that doesn't exist yet (`limit` null removes the plan). The month has to be after
 * the latest one in the planner, and the category one the latest month has (a new month copies its categories).
 * Returns the category's name and the limit it would otherwise start with (the latest month's, or the earlier plan).
 */
export async function setPlanned(c: Q, key: string, catId: string, limit: number | null, userId: number | null) {
  if (!isMonthKey(key)) throw new PlanError('Months look like 2027-01.');
  const months = await listMonths(c as Tx);
  const latest = months.slice(-1)[0];
  if (!latest) throw new PlanError('Make a month first.');
  if (key <= latest) throw new PlanError(`${key} is already in the planner (or before it): change its limit there.`);
  const m = await loadMonth(c as Tx, latest);
  const cat = m?.budget.cats.find(k => k.id === catId);
  if (!cat) throw new PlanError(`No category ${catId} in ${latest}.`);
  const prev = (await c.query('SELECT monthly_limit FROM planned_limits WHERE month_key = $1 AND cat_key = $2', [key, catId])).rows[0];
  const from = prev ? Number(prev.monthly_limit) : Number(cat.limit) || 0;
  if (limit === null) {
    await c.query('DELETE FROM planned_limits WHERE month_key = $1 AND cat_key = $2', [key, catId]);
  } else {
    if (!Number.isFinite(limit) || limit < 0 || limit > 100000) throw new PlanError('A limit is from 0 to 100000.');
    await c.query(`INSERT INTO planned_limits (month_key, cat_key, monthly_limit, updated_by) VALUES ($1, $2, $3, $4)
      ON CONFLICT (month_key, cat_key) DO UPDATE SET monthly_limit = EXCLUDED.monthly_limit, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [key, catId, Math.round(limit * 100) / 100, userId]);
  }
  return { name: cat.name, from, to: limit === null ? (Number(cat.limit) || 0) : Math.round(limit * 100) / 100 };
}

/** Starting month `key`: put its planned limits on the new month's categories, then drop those plans (and stale ones). */
export async function applyPlanned(c: Q, key: string, m: Month): Promise<number> {
  const rows = (await c.query('SELECT cat_key, monthly_limit FROM planned_limits WHERE month_key = $1', [key])).rows;
  let n = 0;
  for (const r of rows) {
    const cat = m.budget.cats.find(k => k.id === r.cat_key);
    if (cat) { cat.limit = Number(r.monthly_limit); n++; }
  }
  await c.query('DELETE FROM planned_limits WHERE month_key <= $1', [key]);
  return n;
}

export function registerPlanned(app: FastifyInstance, db: Db) {
  app.get('/api/planned', async (req, reply) => {
    if (!requireUser(req, reply)) return;
    return { planned: await loadPlanned(db) };
  });
  // { month, catId, limit } (limit null or '' removes it)
  app.put('/api/planned', async (req, reply) => {
    const user = requireUser(req, reply); if (!user) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      const limit = b.limit === null || b.limit === undefined || b.limit === '' ? null : Number(b.limit);
      await setPlanned(db, String(b.month ?? ''), String(b.catId ?? ''), limit, user.id);
      return { planned: await loadPlanned(db) };
    } catch (e) {
      if (e instanceof PlanError) return reply.code(400).send({ error: e.message });
      throw e;
    }
  });
  app.delete('/api/planned/:month', async (req, reply) => {
    if (!requireUser(req, reply)) return;
    await db.query('DELETE FROM planned_limits WHERE month_key = $1', [(req.params as { month: string }).month]);
    return { planned: await loadPlanned(db) };
  });
}
