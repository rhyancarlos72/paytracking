import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';
import { createCtx } from '../context.js';
import { getConnection } from '../meta/service.js';

/**
 * Conferência (somente leitura): desempenho dia a dia por campanha, por conjunto e por posicionamento
 * na conta de anúncios ligada a um pixel. Só métricas de anúncio — nenhum dado de cliente.
 *   PIXEL_MATCH=8925994244120320 DAYS=7 node --env-file=.env dist/scripts/check-adsets.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const ctx = createCtx(config, pool, { log: { info() {}, warn() {}, error() {} } });
const out = (o: unknown) => console.log(JSON.stringify(o));
const match = (process.env.PIXEL_MATCH ?? '').trim();
const days = Number(process.env.DAYS ?? 7);
const TZ = 'America/Sao_Paulo';
const FIELDS = 'campaign_id,campaign_name,adset_id,adset_name,spend,impressions,reach,frequency,cpm,ctr,cpc,inline_link_clicks,actions,date_start';

const act = (x: any, t: string) => Number((x.actions ?? []).find((a: any) => a.action_type === t)?.value ?? 0);
const row = (x: any) => {
  const clicks = Number(x.inline_link_clicks ?? 0);
  const lpv = act(x, 'landing_page_view');
  const ic = act(x, 'offsite_conversion.fb_pixel_initiate_checkout') || act(x, 'initiate_checkout');
  const buy = act(x, 'offsite_conversion.fb_pixel_purchase') || act(x, 'purchase');
  const spend = Number(x.spend ?? 0);
  return [x.date_start?.slice(5), spend.toFixed(0), Number(x.cpm ?? 0).toFixed(1), Number(x.frequency ?? 0).toFixed(2),
    Number(x.ctr ?? 0).toFixed(2), Number(x.cpc ?? 0).toFixed(2), clicks ? Math.round(100 * lpv / clicks) : '-',
    ic, buy, buy ? (spend / buy).toFixed(1) : '-'].join(' | ');
};

const px = (await pool.query(`SELECT org_id FROM pixels WHERE meta_pixel_id = $1 OR name ILIKE $2 LIMIT 1`, [match, `%${match}%`])).rows[0];
const conn = px && await getConnection(ctx, px.org_id);
const acc0 = px && (await pool.query('SELECT selected_ad_account_id FROM meta_connections WHERE org_id = $1', [px.org_id])).rows[0]?.selected_ad_account_id;
if (!conn || !acc0) { out({ erro: 'sem conexão ou conta' }); process.exit(0); }
const acc = acc0.startsWith('act_') ? acc0 : `act_${acc0}`;
const client = conn.client as any;
const until = new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const since = new Date(Date.now() - (days - 1) * 86400000).toLocaleDateString('en-CA', { timeZone: TZ });
const time_range = JSON.stringify({ since, until });
out({ colunas: 'dia | gasto | cpm | freq | ctr | cpc | connect% | IC | compras | cpa' });

for (const level of ['campaign', 'adset'] as const) {
  try {
    const rows: any[] = await client.getAll(`/${acc}/insights`, { level, time_increment: '1', fields: FIELDS, time_range, limit: '500' });
    const groups = new Map<string, any[]>();
    for (const r of rows) {
      const k = level === 'campaign' ? r.campaign_name : `${r.campaign_name} > ${r.adset_name}`;
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
    }
    for (const [k, rs] of groups) out({ [level]: k, dias: rs.sort((a, b) => a.date_start.localeCompare(b.date_start)).map(row) });
  } catch (e) { out({ [`${level}Erro`]: (e as Error).message }); }
}

try {
  const st: any[] = await client.getAll(`/${acc}/adsets`, { fields: 'name,campaign{name},effective_status,daily_budget,optimization_goal,bid_strategy,updated_time,targeting{publisher_platforms,facebook_positions,instagram_positions,age_min,age_max}', effective_status: JSON.stringify(['ACTIVE']), limit: '200' });
  out({ conjuntosAtivos: st.map((s) => ({ nome: `${s.campaign?.name} > ${s.name}`, orcDia: s.daily_budget ? Number(s.daily_budget) / 100 : null, otimiza: s.optimization_goal, lance: s.bid_strategy, alterado: s.updated_time, plataformas: s.targeting?.publisher_platforms ?? 'automático', fb: s.targeting?.facebook_positions, ig: s.targeting?.instagram_positions })) });
} catch (e) { out({ conjuntosErro: (e as Error).message }); }

try {
  const rows: any[] = await client.getAll(`/${acc}/insights`, { level: 'account', time_increment: '1', breakdowns: 'publisher_platform,platform_position', fields: 'spend,impressions,cpm,ctr,cpc,frequency,inline_link_clicks,actions,date_start', time_range, limit: '500' });
  const groups = new Map<string, any[]>();
  for (const r of rows) { const k = `${r.publisher_platform}/${r.platform_position}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(r); }
  for (const [k, rs] of groups) {
    if (rs.reduce((s, r) => s + Number(r.spend), 0) < 5) continue;
    out({ posicionamento: k, dias: rs.sort((a, b) => a.date_start.localeCompare(b.date_start)).map(row) });
  }
} catch (e) { out({ posicionamentoErro: (e as Error).message }); }
await pool.end();
