import { createPool } from '@pt/db';
import { reportWindow } from '@pt/domain';
import { loadConfig } from '../config.js';
import { createCtx } from '../context.js';
import { campaignReport } from '../meta/routes.js';

/**
 * Conferência (somente leitura): as vendas pendentes estão chegando nas campanhas?
 * Roda o MESMO cálculo da tela de Campanhas e compara com a contagem direta no banco.
 * Imprime só contagens e nomes de campanha (nenhum dado de comprador).
 *   node --env-file=.env dist/scripts/check-pending.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const ctx = createCtx(config, pool, { log: { info() {}, warn() {}, error() {} } });
const out = (o: unknown) => console.log(JSON.stringify(o));

const orgs = await pool.query(
  `SELECT o.id, o.name, o.timezone, o.reporting_currency FROM organizations o
     JOIN meta_connections m ON m.org_id = o.id AND m.status = 'active' AND m.selected_ad_account_id IS NOT NULL`,
);
out({ check: 'pending', orgsWithMeta: orgs.rowCount });
for (const org of orgs.rows) {
  for (const preset of ['today', 'last_7d'] as const) {
    const w = reportWindow(preset, org.timezone);
    const db = await pool.query(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE COALESCE(utm_campaign, utm_medium, utm_content, utm_term, utm_id) IS NOT NULL)::int AS with_utm
         FROM payments WHERE org_id = $1 AND status = 'pending' AND created_at >= $2 AND created_at < $3`,
      [org.id, w.startUtc, w.endUtc],
    );
    let r: any;
    try { r = await campaignReport(ctx, org, 'campaign', w); } catch (e) { out({ org: org.name, preset, pendingInDb: db.rows[0].n, error: (e as Error).message }); continue; }
    const inCampaigns = (r.rows ?? []).reduce((n: number, x: any) => n + (x.tracked?.pending ?? 0), 0);
    const unk = await pool.query(
      `SELECT utm_campaign, count(*)::int AS n FROM payments WHERE org_id = $1 AND status = 'pending' AND created_at >= $2 AND created_at < $3
        GROUP BY 1 ORDER BY 2 DESC LIMIT 15`, [org.id, w.startUtc, w.endUtc]);
    out({
      org: org.name, preset, window: `${w.since}..${w.until}`,
      pendingInDb: db.rows[0].n, pendingWithUtm: db.rows[0].with_utm,
      pendingInCampaigns: inCampaigns, pendingWithoutCampaign: r.unattributed?.pending ?? 0,
      matches: inCampaigns + (r.unattributed?.pending ?? 0) === db.rows[0].n,
      byCampaign: (r.rows ?? []).filter((x: any) => x.tracked?.pending > 0).map((x: any) => ({ campaign: x.name, pending: x.tracked.pending, approved: x.tracked.sales })),
      pendingUtmCampaigns: unk.rows.map((x) => ({ utm_campaign: x.utm_campaign ?? '(sem utm)', n: x.n })),
    });
    if (preset === 'last_7d') {
      // a UTM falta mais nos pendentes do que nos aprovados? (por plataforma: indica webhook de pendente sem UTM)
      const byProv = await pool.query(
        `SELECT provider, status, count(*)::int AS n,
                count(*) FILTER (WHERE COALESCE(utm_campaign, utm_medium, utm_content, utm_term, utm_id) IS NOT NULL)::int AS with_utm,
                count(*) FILTER (WHERE status = 'approved' AND pending_at IS NOT NULL)::int AS were_pending
           FROM payments WHERE org_id = $1 AND created_at >= $2 AND created_at < $3 AND status IN ('pending', 'approved')
          GROUP BY 1, 2 ORDER BY 1, 2`, [org.id, w.startUtc, w.endUtc]);
      out({ org: org.name, utmCoverageByProvider: byProv.rows });
    }
  }
}
await pool.end();
