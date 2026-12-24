import { reportWindow } from '@pt/domain';
import { planState } from '../auth/service.js';
import type { Ctx } from '../context.js';
import { entities } from './service.js';

/**
 * Deixa pronta a lista de campanhas de HOJE de quem usou o painel nos últimos 3 dias. O cache é por dia: sem
 * isto, a primeira abertura do dia esperava a Meta montar tudo (vários segundos numa conta grande).
 */
export async function warmCampaigns(ctx: Ctx): Promise<number> {
  const now = ctx.now();
  const r = await ctx.db.query(
    `SELECT o.id, o.timezone, o.plan_status, o.plan_expires_at
       FROM organizations o JOIN meta_connections c ON c.org_id = o.id
      WHERE c.status = 'active' AND c.selected_ad_account_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
                     WHERE m.org_id = o.id AND u.last_active_at > $1::timestamptz - interval '3 days')`, [now]);
  let n = 0;
  for (const o of r.rows) { // uma conta por vez: não concorre com quem está usando o painel
    if (planState(o, now).blocked) continue;
    const w = reportWindow('today', o.timezone, { now });
    try {
      await Promise.all([entities(ctx, o.id, 'campaign', w.since, w.until, [], [], true), entities(ctx, o.id, 'adset', w.since, w.until, [], [], true)]);
      n++;
    } catch (e) { ctx.log.warn({ err: String(e).slice(0, 200), orgId: o.id }, 'campanhas de hoje não preparadas'); }
  }
  return n;
}
