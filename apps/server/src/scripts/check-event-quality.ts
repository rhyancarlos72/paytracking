import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';
import { createCtx } from '../context.js';
import { getConnection } from '../meta/service.js';

/**
 * Conferência (somente leitura) da qualidade dos eventos de um pixel.
 *   PIXEL_MATCH="prime fin" EVENT=CompleteRegistration node --env-file=.env dist/scripts/check-event-quality.js
 * Mostra: o que o PayTracking enviou pela API de Conversões (contagens e cobertura de cada dado,
 * nunca os dados) e a nota de qualidade que a própria Meta dá (Dataset Quality API).
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const ctx = createCtx(config, pool, { log: { info() {}, warn() {}, error() {} } });
const out = (o: unknown) => console.log(JSON.stringify(o));
const match = (process.env.PIXEL_MATCH ?? '').trim();
const events = (process.env.EVENT ?? 'CompleteRegistration').split(',').map((e) => e.trim()).filter(Boolean);
const graph = `${config.META_GRAPH_BASE_URL}/${config.META_GRAPH_VERSION}`;

const px = await pool.query(
  `SELECT p.id, p.org_id, p.name, p.meta_pixel_id, p.active, p.capi_token_enc IS NOT NULL AS has_token, o.name AS org
     FROM pixels p JOIN organizations o ON o.id = p.org_id
    WHERE p.name ILIKE $1 OR o.name ILIKE $1 OR p.meta_pixel_id = $2`, [`%${match.replace(/\s+/g, '%')}%`, match]);
out({ match, events, pixels: px.rows.map((r) => ({ name: r.name, org: r.org, metaPixelId: r.meta_pixel_id, active: r.active, capiToken: r.has_token })) });

const FIELDS = ['em', 'ph', 'fn', 'ln', 'ct', 'st', 'zp', 'country', 'external_id', 'fbp', 'fbc', 'client_ip_address', 'client_user_agent'];
for (const p of px.rows) {
  const byEvent = await pool.query(
    `SELECT event_name, status, count(*)::int AS n FROM capi_outbox WHERE pixel_id = $1 AND created_at > now() - interval '7 days'
      GROUP BY 1, 2 ORDER BY 1, 2`, [p.id]);
  out({ pixel: p.name, sentByPayTracking7d: byEvent.rows });
  for (const event of events) {
  const cov = await pool.query(
    `SELECT count(*)::int AS n, ${FIELDS.map((f) => `count(*) FILTER (WHERE payload->'user_data' ? '${f}')::int AS "${f}"`).join(', ')},
            count(*) FILTER (WHERE payload->'user_data'->>'client_ip_address' LIKE '%:%')::int AS ipv6,
            count(*) FILTER (WHERE payload ? 'event_source_url')::int AS source_url,
            count(*) FILTER (WHERE last_error IS NOT NULL)::int AS with_error,
            max(last_error) AS sample_error
       FROM capi_outbox WHERE pixel_id = $1 AND event_name = $2 AND created_at > now() - interval '7 days'`, [p.id, event]);
  out({ pixel: p.name, event, coverage7d: cov.rows[0] });
  }

  // nota da Meta: primeiro com o token da API de Conversões do pixel, depois com a conexão do Facebook Ads
  const q = new URLSearchParams({ dataset_id: p.meta_pixel_id, fields: 'web{event_match_quality,event_name,event_coverage,dedupe_key_feedback,data_freshness,acr,event_potential_aly_acr_increase}' });
  let done = false;
  if (p.has_token) {
    const tok = await pool.query('SELECT capi_token_enc FROM pixels WHERE id = $1', [p.id]);
    const r = await fetch(`${graph}/dataset_quality?${q}&access_token=${encodeURIComponent(ctx.box.decrypt(tok.rows[0].capi_token_enc))}`);
    const j: any = await r.json().catch(() => null);
    if (r.ok) { out({ pixel: p.name, metaQuality: filter(j) }); done = true; } else out({ pixel: p.name, metaQualityCapiTokenError: j?.error?.message ?? r.status });
  }
  if (!done) {
    const conn = await getConnection(ctx, p.org_id);
    if (!conn) { out({ pixel: p.name, metaQuality: 'sem conexão do Facebook Ads nesta conta' }); continue; }
    try { out({ pixel: p.name, metaQuality: filter(await conn.client.get('/dataset_quality', Object.fromEntries(q))) }); }
    catch (e) { out({ pixel: p.name, metaQualityError: (e as Error).message }); }
  }
}
await pool.end();

/** Só o evento pedido (ou todos, se não houver), sem nada além das notas e coberturas. */
function filter(j: any) {
  const web: any[] = j?.web ?? j?.data?.[0]?.web ?? [];
  const want = events.map((e) => e.toLowerCase());
  const mine = web.filter((w) => want.includes(String(w?.event_name ?? '').toLowerCase()));
  return { events: (mine.length ? mine : web).slice(0, 12), allEventNames: web.map((w) => w?.event_name) };
}
