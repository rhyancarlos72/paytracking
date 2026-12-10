import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';
import { createCtx } from '../context.js';
import { getConnection } from '../meta/service.js';

/**
 * Conferência (somente leitura), dia a dia, de um pixel e da conta de anúncios ligada a ele:
 * eventos recebidos/enviados, cobertura de fbp/fbc, atraso de envio, cliques x visualizações da página
 * (connect rate) e o retorno de desduplicação da Meta. Só contagens — nenhum dado de cliente.
 *   PIXEL_MATCH=8925994244120320 DAYS=7 node --env-file=.env dist/scripts/check-daily-health.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const ctx = createCtx(config, pool, { log: { info() {}, warn() {}, error() {} } });
const out = (o: unknown) => console.log(JSON.stringify(o));
const match = (process.env.PIXEL_MATCH ?? '').trim();
const days = Number(process.env.DAYS ?? 7);
const TZ = 'America/Sao_Paulo';
const graph = `${config.META_GRAPH_BASE_URL}/${config.META_GRAPH_VERSION}`;

const px = (await pool.query(`SELECT id, org_id, name, meta_pixel_id, capi_token_enc FROM pixels WHERE meta_pixel_id = $1 OR name ILIKE $2`, [match, `%${match}%`])).rows;
for (const p of px) {
  out({ pixel: p.name, metaPixelId: p.meta_pixel_id });
  const te = await pool.query(
    `SELECT (received_at AT TIME ZONE '${TZ}')::date AS dia, event_name, source, count(*)::int AS n,
            count(DISTINCT split_part(split_part(page_url, '?', 1), '#', 1))::int AS paginas
       FROM tracking_events WHERE pixel_id = $1 AND received_at > now() - make_interval(days => $2)
        AND event_name IN ('PageView', 'InitiateCheckout', 'Purchase')
      GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`, [p.id, days]);
  out({ trackingEvents: te.rows });
  const host = await pool.query(
    `SELECT (received_at AT TIME ZONE '${TZ}')::date AS dia, split_part(split_part(page_url, '//', 2), '?', 1) AS pagina,
            count(*) FILTER (WHERE event_name='PageView')::int AS pv, count(*) FILTER (WHERE event_name='InitiateCheckout')::int AS ic,
            round(100.0*count(*) FILTER (WHERE event_name='InitiateCheckout')/greatest(count(*) FILTER (WHERE event_name='PageView'),1),1) AS ic_pct
       FROM tracking_events WHERE pixel_id = $1 AND received_at > now() - make_interval(days => $2) AND source='browser'
        AND event_name IN ('PageView','InitiateCheckout') GROUP BY 1, 2 HAVING count(*) > 5 ORDER BY 1, 2`, [p.id, days]);
  out({ porPagina: host.rows.map((r) => `${new Date(r.dia).toISOString().slice(5, 10)} ${r.pagina} pv=${r.pv} ic=${r.ic} (${r.ic_pct}%)`) });
  const hours = await pool.query(
    `SELECT date_trunc('hour', received_at AT TIME ZONE '${TZ}') AS hora, count(*) FILTER (WHERE event_name='PageView')::int AS pv,
            count(*) FILTER (WHERE event_name='InitiateCheckout')::int AS ic
       FROM tracking_events WHERE pixel_id = $1 AND received_at > now() - interval '40 hours' GROUP BY 1 ORDER BY 1`, [p.id]);
  out({ porHora: hours.rows.map((r) => `${new Date(r.hora).toISOString().slice(5, 13)} pv=${r.pv} ic=${r.ic}`) });
  const co = await pool.query(
    `SELECT (created_at AT TIME ZONE '${TZ}')::date AS dia, event_name, count(*)::int AS n,
            count(*) FILTER (WHERE status='sent')::int AS sent, count(*) FILTER (WHERE status='dead')::int AS dead,
            count(*) FILTER (WHERE status IN ('pending','sending'))::int AS pend,
            round(100.0*count(*) FILTER (WHERE payload->'user_data' ? 'fbp')/greatest(count(*),1))::int AS fbp_pct,
            round(100.0*count(*) FILTER (WHERE payload->'user_data' ? 'fbc')/greatest(count(*),1))::int AS fbc_pct,
            round(100.0*count(*) FILTER (WHERE payload->'user_data' ? 'external_id')/greatest(count(*),1))::int AS xid_pct,
            round(100.0*count(*) FILTER (WHERE payload->'user_data' ? 'client_ip_address')/greatest(count(*),1))::int AS ip_pct,
            round(100.0*count(*) FILTER (WHERE payload->'user_data'->>'client_ip_address' LIKE '%:%')/greatest(count(*),1))::int AS ipv6_pct,
            round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM sent_at - created_at))::numeric, 1) AS atraso_med_s,
            max(last_error) AS erro
       FROM capi_outbox WHERE pixel_id = $1 AND created_at > now() - make_interval(days => $2)
        AND event_name IN ('PageView', 'InitiateCheckout', 'Purchase')
      GROUP BY 1, 2 ORDER BY 1, 2`, [p.id, days]);
  out({ capiOutbox: co.rows });
  // PageViews com o mesmo event_id dos dois lados (navegador registrou e servidor enviou)
  const pair = await pool.query(
    `SELECT (t.received_at AT TIME ZONE '${TZ}')::date AS dia, t.event_name, count(*)::int AS browser,
            count(c.id)::int AS com_par_capi
       FROM tracking_events t LEFT JOIN capi_outbox c ON c.pixel_id = t.pixel_id AND c.event_name = t.event_name AND c.event_id = t.event_id
      WHERE t.pixel_id = $1 AND t.received_at > now() - make_interval(days => $2) AND t.event_name IN ('PageView','InitiateCheckout')
      GROUP BY 1, 2 ORDER BY 1, 2`, [p.id, days]);
  out({ pares: pair.rows });

  let tok: string | null = null;
  if (p.capi_token_enc) tok = ctx.box.decrypt(p.capi_token_enc);
  const q = new URLSearchParams({ dataset_id: p.meta_pixel_id, fields: 'web{event_name,event_match_quality,event_coverage,dedupe_key_feedback,data_freshness,acr}' });
  const conn = await getConnection(ctx, p.org_id);
  try {
    let j: any;
    if (tok) { const r = await fetch(`${graph}/dataset_quality?${q}&access_token=${encodeURIComponent(tok)}`); j = await r.json(); if (!r.ok) throw new Error(j?.error?.message); }
    else j = await conn!.client.get('/dataset_quality', Object.fromEntries(q));
    const web: any[] = j?.web ?? j?.data?.[0]?.web ?? [];
    out({ metaQuality: web.filter((w) => ['PageView', 'InitiateCheckout', 'Purchase'].includes(w?.event_name)) });
  } catch (e) { out({ metaQualityError: (e as Error).message }); }

  if (!conn) { out({ insights: 'sem conexão' }); continue; }
  const acc = (await pool.query('SELECT selected_ad_account_id FROM meta_connections WHERE org_id = $1', [p.org_id])).rows[0]?.selected_ad_account_id;
  if (!acc) { out({ insights: 'sem conta selecionada' }); continue; }
  const until = new Date().toLocaleDateString('en-CA', { timeZone: TZ });
  const since = new Date(Date.now() - (days - 1) * 86400000).toLocaleDateString('en-CA', { timeZone: TZ });
  try {
    const rows: any[] = await (conn.client as any).accountInsightsDaily(acc.startsWith('act_') ? acc : `act_${acc}`, since, until);
    out({ insights: rows.map((x) => {
      const lpv = Number((x.actions ?? []).find((a: any) => a.action_type === 'landing_page_view')?.value ?? 0);
      const clicks = Number(x.inline_link_clicks ?? 0);
      const act = (t: string) => Number((x.actions ?? []).find((a: any) => a.action_type === t)?.value ?? 0);
      const buy = act('offsite_conversion.fb_pixel_purchase') || act('purchase');
      return { dia: x.date_start, gasto: x.spend, impressoes: x.impressions, ctr: x.ctr, cpc: x.cpc, cliquesLink: clicks, lpv, connectRate: clicks ? Math.round(1000 * lpv / clicks) / 10 : null,
        icMeta: act('offsite_conversion.fb_pixel_initiate_checkout') || act('initiate_checkout'), comprasMeta: buy, cpa: buy ? Math.round(100 * Number(x.spend) / buy) / 100 : null };
    }) });
  } catch (e) { out({ insightsError: (e as Error).message }); }
}
await pool.end();
