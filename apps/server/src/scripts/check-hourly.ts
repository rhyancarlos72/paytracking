import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';
import { createCtx } from '../context.js';
import { getConnection } from '../meta/service.js';

/**
 * Conferência (somente leitura): métricas da conta de anúncios hora a hora, para comparar o dia de hoje
 * com os anteriores até o mesmo horário. Só métricas de anúncio — nenhum dado de cliente.
 *   PIXEL_MATCH=8925994244120320 DAYS=7 node --env-file=.env dist/scripts/check-hourly.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const ctx = createCtx(config, pool, { log: { info() {}, warn() {}, error() {} } });
const out = (o: unknown) => console.log(JSON.stringify(o));
const match = (process.env.PIXEL_MATCH ?? '').trim();
const days = Number(process.env.DAYS ?? 7);
const TZ = 'America/Sao_Paulo';
const act = (x: any, t: string) => Number((x.actions ?? []).find((a: any) => a.action_type === t)?.value ?? 0);

const px = (await pool.query(`SELECT org_id FROM pixels WHERE meta_pixel_id = $1 OR name ILIKE $2 LIMIT 1`, [match, `%${match}%`])).rows[0];
const conn = px && await getConnection(ctx, px.org_id);
const acc0 = px && (await pool.query('SELECT selected_ad_account_id FROM meta_connections WHERE org_id = $1', [px.org_id])).rows[0]?.selected_ad_account_id;
if (!conn || !acc0) { out({ erro: 'sem conexão ou conta' }); process.exit(0); }
const acc = acc0.startsWith('act_') ? acc0 : `act_${acc0}`;
const until = new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const since = new Date(Date.now() - (days - 1) * 86400000).toLocaleDateString('en-CA', { timeZone: TZ });
try {
  const rows: any[] = await (conn.client as any).getAll(`/${acc}/insights`, {
    level: 'account', time_increment: '1', breakdowns: 'hourly_stats_aggregated_by_advertiser_time_zone',
    fields: 'spend,impressions,reach,clicks,inline_link_clicks,actions,date_start', time_range: JSON.stringify({ since, until }), limit: '500',
  });
  out({ horas: rows.map((x) => [x.date_start, String(x.hourly_stats_aggregated_by_advertiser_time_zone).slice(0, 2), Number(x.spend), Number(x.impressions), Number(x.clicks), Number(x.inline_link_clicks ?? 0),
    act(x, 'landing_page_view'), act(x, 'offsite_conversion.fb_pixel_initiate_checkout') || act(x, 'initiate_checkout'), act(x, 'offsite_conversion.fb_pixel_purchase') || act(x, 'purchase')]) });
} catch (e) { out({ erro: (e as Error).message }); }
const tz = (await (conn.client as any).getAll(`/${acc}`.replace(/\/$/, ''), { fields: 'timezone_name' }).catch(() => null));
out({ fuso: tz });
await pool.end();
