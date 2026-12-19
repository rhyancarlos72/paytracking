import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';
import { createCtx } from '../context.js';
import { monthlySummary } from '../reports/dashboard.js';

/**
 * Conferência (somente leitura): o mesmo resumo mês a mês do "Story do mês" para a conta dona do pixel PIXEL_MATCH.
 * Só totais agregados (sem dados de clientes).
 *   PIXEL_MATCH=8925994244120320 MONTHS=13 node --env-file=.env dist/scripts/check-monthly.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const ctx = createCtx(config, pool, { log: { info() {}, warn() {}, error() {} } });
const px = (await pool.query(`SELECT org_id FROM pixels WHERE meta_pixel_id = $1 LIMIT 1`, [(process.env.PIXEL_MATCH ?? '').trim()])).rows[0];
if (!px) { console.log(JSON.stringify({ erro: 'pixel não encontrado' })); process.exit(0); }
const o = (await pool.query(`SELECT * FROM organizations WHERE id = $1`, [px.org_id])).rows[0];
const org = {
  id: o.id, name: o.name, reporting_currency: String(o.reporting_currency).trim(), timezone: o.timezone, plan_status: o.plan_status, plan_expires_at: o.plan_expires_at,
  goal_daily_minor: o.goal_daily_minor, goal_monthly_minor: o.goal_monthly_minor, fee_estimate_bp: Number(o.fee_estimate_bp ?? 0),
};
const r = await monthlySummary(ctx, org, Number(process.env.MONTHS ?? 13));
console.log(JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
await pool.end();
process.exit(0);
