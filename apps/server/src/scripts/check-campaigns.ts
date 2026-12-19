import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';
import { createCtx } from '../context.js';
import { getConnection } from '../meta/service.js';
import { minorToNumber } from '@pt/domain';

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

// vendas reais, convertidas para BRL pela cotação do dia da venda (base EUR, como o painel)
const rows = (await pool.query(
  `SELECT (approved_at AT TIME ZONE '${TZ}')::date::text AS dia, currency, amount_minor, net_minor, utm_source,
          coalesce(utm_campaign, '(sem)') AS camp, coalesce(utm_content, '(sem)') AS anuncio,
          coalesce(products->0->>'name', products->0->>'id', '(sem)') AS produto
     FROM payments WHERE org_id = $1 AND status = 'approved' AND approved_at >= ($2::date::timestamp AT TIME ZONE '${TZ}')`, [px.org_id, since])).rows;
const curs = [...new Set(rows.map((r) => r.currency).concat('BRL'))];
const fx = (await pool.query(`SELECT rate_date::text AS d, quote, rate::float AS r FROM fx_rates WHERE base = 'EUR' AND quote = ANY($1)
  AND rate_date >= ($2::date - 10) ORDER BY rate_date`, [curs, since])).rows;
const rate = (cur: string, day: string) => { let r: number | null = null; for (const x of fx) if (x.quote === cur && x.d <= day) r = x.r; return r ?? fx.filter((x) => x.quote === cur).at(-1)?.r ?? null; };
const brl = (minor: unknown, cur: string, day: string) => {
  const v = minorToNumber(BigInt(String(minor)), cur);
  if (cur === 'BRL') return v;
  const a = rate(cur, day), b = rate('BRL', day);
  return a && b ? (v / a) * b : NaN;
};
const add = (m: Map<string, any>, k: string, r: any) => { const o = m.get(k) ?? { vendas: 0, brl: 0, liquidoBrl: 0, moedas: new Set<string>() }; o.vendas++; o.brl += brl(r.amount_minor, r.currency, r.dia); o.liquidoBrl += brl(r.net_minor ?? r.amount_minor, r.currency, r.dia); o.moedas.add(r.currency); m.set(k, o); };
const fmt = (m: Map<string, any>) => [...m].map(([k, o]) => ({ k, vendas: o.vendas, brl: +o.brl.toFixed(2), liquidoBrl: +o.liquidoBrl.toFixed(2), moedas: [...o.moedas].join(',') })).sort((a, b) => b.brl - a.brl);
const byUtm = new Map(), byDay = new Map(), byProd = new Map(), byCur = new Map();
for (const r of rows) { add(byUtm, `${r.camp} >> ${r.anuncio}`, r); add(byDay, r.dia, r); add(byProd, r.produto, r); add(byCur, r.currency, r); }
out({ vendasPorMoeda: fmt(byCur) });
out({ vendasReaisPorDia: fmt(byDay).sort((a, b) => a.k.localeCompare(b.k)) });
out({ vendasPorProduto: fmt(byProd).slice(0, 25) });
out({ vendasReaisPorUtm: fmt(byUtm).slice(0, 80) });
await pool.end();
