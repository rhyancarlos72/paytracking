import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';
import { createCtx } from '../context.js';
import { getConnection } from '../meta/service.js';

/**
 * Análise (somente leitura) das campanhas de uma conta: totais do período por campanha, conjunto e anúncio,
 * o texto/título de cada anúncio ativo e as vendas reais da PayTracking por campanha e anúncio (pelas UTMs).
 * Nada é alterado na Meta. Sem dados de compradores — só valores e contagens.
 *   PIXEL_MATCH=8925994244120320 DAYS=7 node --env-file=.env dist/scripts/check-campaigns.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const ctx = createCtx(config, pool, { log: { info() {}, warn() {}, error() {} } });
const out = (o: unknown) => console.log(JSON.stringify(o, (_k, v) => (typeof v === 'bigint' ? Number(v) : v)));
const match = (process.env.PIXEL_MATCH ?? '').trim();
const days = Number(process.env.DAYS ?? 7);
const TZ = 'America/Sao_Paulo';

const px = (await pool.query(`SELECT org_id FROM pixels WHERE meta_pixel_id = $1 OR name ILIKE $2 LIMIT 1`, [match, `%${match}%`])).rows[0];
const conn = px && await getConnection(ctx, px.org_id);
const acc0 = px && (await pool.query('SELECT selected_ad_account_id FROM meta_connections WHERE org_id = $1', [px.org_id])).rows[0]?.selected_ad_account_id;
if (!conn || !acc0) { out({ erro: 'sem conexão ou conta' }); process.exit(0); }
const acc = acc0.startsWith('act_') ? acc0 : `act_${acc0}`;
const client = conn.client as any;
const until = new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const since = new Date(Date.now() - (days - 1) * 86400000).toLocaleDateString('en-CA', { timeZone: TZ });
const time_range = JSON.stringify({ since, until });
out({ periodo: { since, until } });

const act = (x: any, t: string) => Number((x.actions ?? []).find((a: any) => a.action_type === t)?.value ?? 0);
const val = (x: any, t: string) => Number((x.action_values ?? []).find((a: any) => a.action_type === t)?.value ?? 0);
const metr = (x: any) => {
  const spend = Number(x.spend ?? 0), clicks = Number(x.inline_link_clicks ?? 0), lpv = act(x, 'landing_page_view');
  const ic = act(x, 'offsite_conversion.fb_pixel_initiate_checkout') || act(x, 'initiate_checkout');
  const buy = act(x, 'offsite_conversion.fb_pixel_purchase') || act(x, 'purchase');
  const buyVal = val(x, 'offsite_conversion.fb_pixel_purchase') || val(x, 'purchase');
  const v3 = act(x, 'video_view'), imp = Number(x.impressions ?? 0);
  return { gasto: +spend.toFixed(2), imp, freq: +Number(x.frequency ?? 0).toFixed(2), cpm: +Number(x.cpm ?? 0).toFixed(2), ctr: +Number(x.inline_link_click_ctr ?? x.ctr ?? 0).toFixed(2),
    cpc: clicks ? +(spend / clicks).toFixed(2) : null, cliques: clicks, connect: clicks ? Math.round(100 * lpv / clicks) : null, ic, compras: buy,
    cpa: buy ? +(spend / buy).toFixed(2) : null, valorMeta: +buyVal.toFixed(2), roasMeta: spend ? +(buyVal / spend).toFixed(2) : null,
    hook: imp && v3 ? Math.round(100 * v3 / imp) : null };
};
const FIELDS = 'campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,frequency,cpm,ctr,inline_link_click_ctr,inline_link_clicks,actions,action_values';

for (const level of ['account', 'campaign', 'adset', 'ad'] as const) {
  try {
    const rows: any[] = await client.getAll(`/${acc}/insights`, { level, fields: FIELDS, time_range, limit: '500' });
    out({ [level]: rows.filter((r) => Number(r.spend) > 0).sort((a, b) => Number(b.spend) - Number(a.spend)).slice(0, 60).map((r) => ({
      id: r.ad_id ?? r.adset_id ?? r.campaign_id, nome: level === 'ad' ? `${r.campaign_name} > ${r.adset_name} > ${r.ad_name}` : level === 'adset' ? `${r.campaign_name} > ${r.adset_name}` : r.campaign_name, ...metr(r) })) });
  } catch (e) { out({ [`${level}Erro`]: (e as Error).message }); }
}
try {
  const rows: any[] = await client.getAll(`/${acc}/insights`, { level: 'account', time_increment: '1', fields: 'spend,impressions,inline_link_clicks,inline_link_click_ctr,cpm,frequency,actions,action_values,date_start', time_range, limit: '100' });
  out({ porDia: rows.map((r) => ({ dia: r.date_start, ...metr(r) })) });
} catch (e) { out({ porDiaErro: (e as Error).message }); }

try {
  const ads: any[] = await client.getAll(`/${acc}/ads`, { fields: 'name,effective_status,created_time,adset{name,daily_budget,optimization_goal},campaign{name,objective,daily_budget},creative{title,body,object_type,call_to_action_type,asset_feed_spec{bodies,titles}}', effective_status: JSON.stringify(['ACTIVE']), limit: '200' });
  out({ anunciosAtivos: ads.map((a) => ({ id: a.id, nome: a.name, criado: a.created_time?.slice(0, 10), camp: a.campaign?.name, objetivo: a.campaign?.objective, orcCamp: a.campaign?.daily_budget ? Number(a.campaign.daily_budget) / 100 : null,
    conj: a.adset?.name, orcConj: a.adset?.daily_budget ? Number(a.adset.daily_budget) / 100 : null, otimiza: a.adset?.optimization_goal, tipo: a.creative?.object_type, cta: a.creative?.call_to_action_type,
    titulo: (a.creative?.title ?? a.creative?.asset_feed_spec?.titles?.[0]?.text ?? '').slice(0, 120), texto: (a.creative?.body ?? a.creative?.asset_feed_spec?.bodies?.[0]?.text ?? '').slice(0, 600) })) });
} catch (e) { out({ anunciosErro: (e as Error).message }); }

const sales = await pool.query(
  `SELECT coalesce(utm_campaign, '(sem)') AS camp, coalesce(utm_content, '(sem)') AS anuncio, count(*)::int AS vendas,
          round(sum(amount_minor) / 100.0, 2) AS bruto, round(sum(coalesce(net_minor, amount_minor)) / 100.0, 2) AS liquido
     FROM payments WHERE org_id = $1 AND status = 'approved' AND approved_at >= ($2::date::timestamp AT TIME ZONE '${TZ}')
    GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 80`, [px.org_id, since]);
out({ vendasReaisPorUtm: sales.rows });
const tot = await pool.query(
  `SELECT (approved_at AT TIME ZONE '${TZ}')::date AS dia, count(*)::int AS vendas, round(sum(amount_minor) / 100.0, 2) AS bruto, round(sum(coalesce(net_minor, amount_minor)) / 100.0, 2) AS liquido,
          count(*) FILTER (WHERE utm_source ILIKE ANY(ARRAY['%fb%','%facebook%','%ig%','%instagram%','%meta%']))::int AS de_meta
     FROM payments WHERE org_id = $1 AND status = 'approved' AND approved_at >= ($2::date::timestamp AT TIME ZONE '${TZ}') GROUP BY 1 ORDER BY 1`, [px.org_id, since]);
out({ vendasReaisPorDia: tot.rows });
const prod = await pool.query(
  `SELECT coalesce(products->0->>'name', products->0->>'id', '(sem)') AS produto, count(*)::int AS vendas, round(sum(amount_minor) / 100.0, 2) AS bruto
     FROM payments WHERE org_id = $1 AND status = 'approved' AND approved_at >= ($2::date::timestamp AT TIME ZONE '${TZ}') GROUP BY 1 ORDER BY 2 DESC LIMIT 20`, [px.org_id, since]);
out({ vendasPorProduto: prod.rows });
await pool.end();
