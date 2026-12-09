import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';

/**
 * Conferência (somente leitura): quanto tempo a Meta leva para receber o Purchase.
 * Mede, por período: venda registrada → Purchase entregue (capi_outbox.created_at → sent_at) e
 * aprovação no gateway → entregue (payments.approved_at → sent_at). Só números, nenhum dado de comprador.
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const out = (o: unknown) => console.log(JSON.stringify(o));

for (const [label, since] of [['24h', "now() - interval '24 hours'"], ['7d', "now() - interval '7 days'"]] as const) {
  const r = await pool.query(`
    WITH p AS (
      SELECT o.status, o.attempts, EXTRACT(EPOCH FROM (o.sent_at - o.created_at)) AS q,
             EXTRACT(EPOCH FROM (o.sent_at - pay.approved_at)) AS g,
             EXTRACT(EPOCH FROM (o.created_at - pay.approved_at)) AS w
        FROM capi_outbox o LEFT JOIN payments pay ON pay.id = o.payment_id
       WHERE o.event_name = 'Purchase' AND o.created_at >= ${since})
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE status = 'sent')::int AS sent,
           count(*) FILTER (WHERE status IN ('pending','sending'))::int AS waiting,
           count(*) FILTER (WHERE status = 'dead')::int AS failed,
           count(*) FILTER (WHERE attempts > 1)::int AS retried,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY q) AS queue_p50,
           percentile_cont(0.9) WITHIN GROUP (ORDER BY q) AS queue_p90,
           max(q) AS queue_max,
           count(*) FILTER (WHERE q <= 5)::int AS within_5s,
           count(*) FILTER (WHERE q <= 60)::int AS within_60s,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY g) AS approve_to_meta_p50,
           percentile_cont(0.9) WITHIN GROUP (ORDER BY g) AS approve_to_meta_p90,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY w) AS approve_to_webhook_p50,
           percentile_cont(0.9) WITHIN GROUP (ORDER BY w) AS approve_to_webhook_p90
      FROM p`);
  const x = r.rows[0];
  const s = (v: unknown) => (v == null ? null : Math.round(Number(v) * 10) / 10);
  out({ period: label, total: x.total, sent: x.sent, waiting: x.waiting, failed: x.failed, retried: x.retried,
    registeredToMetaSec: { p50: s(x.queue_p50), p90: s(x.queue_p90), max: s(x.queue_max), within5s: x.within_5s, within60s: x.within_60s },
    approvedToMetaSec: { p50: s(x.approve_to_meta_p50), p90: s(x.approve_to_meta_p90) },
    approvedToWebhookSec: { p50: s(x.approve_to_webhook_p50), p90: s(x.approve_to_webhook_p90) } });
  const slow = await pool.query(`
    SELECT round(EXTRACT(EPOCH FROM (sent_at - created_at)))::int AS sec, attempts, last_error_class
      FROM capi_outbox WHERE event_name = 'Purchase' AND created_at >= ${since} AND sent_at - created_at > interval '60 seconds'
     ORDER BY sent_at - created_at DESC LIMIT 8`);
  if (slow.rowCount) out({ period: label, slowest: slow.rows });
}
const att = await pool.query(`
  SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY a.duration_ms) AS p50, percentile_cont(0.9) WITHIN GROUP (ORDER BY a.duration_ms) AS p90
    FROM capi_attempts a JOIN capi_outbox o ON o.id = a.outbox_id
   WHERE o.event_name = 'Purchase' AND a.attempted_at >= now() - interval '7 days'`);
out({ metaApiCallMs: { p50: Math.round(Number(att.rows[0].p50 ?? 0)), p90: Math.round(Number(att.rows[0].p90 ?? 0)) } });
await pool.end();
