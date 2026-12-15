import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';

/**
 * Conferência avulsa (somente leitura): cobranças PIX da assinatura que NÃO estão pagas no nosso banco,
 * conferidas uma a uma na API da Woovi. Mostra as que a Woovi diz que foram pagas (cliente pagou e
 * não foi liberado). Não altera nada.
 *   node --env-file=.env dist/scripts/check-billing.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const out = (o: unknown) => console.log(JSON.stringify(o, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));

const all = await pool.query(`SELECT status, count(*)::int AS n FROM billing_charges GROUP BY 1`);
out({ cobrancasNoBanco: all.rows });
const r = await pool.query(
  `SELECT b.correlation_id, b.status, b.amount_minor, b.created_at, o.name AS org, o.plan_status, o.plan_expires_at
     FROM billing_charges b JOIN organizations o ON o.id = b.org_id WHERE b.status <> 'paid' ORDER BY b.created_at`,
);
const tally: Record<string, number> = {};
for (const row of r.rows) {
  let st = 'erro';
  let paidAt: string | null = null;
  let value: number | null = null;
  try {
    const res = await fetch(`${config.WOOVI_API_BASE}/api/v1/charge/${encodeURIComponent(row.correlation_id)}`, {
      headers: { Authorization: config.WOOVI_APP_ID }, signal: AbortSignal.timeout(10_000),
    });
    const j: any = await res.json().catch(() => ({}));
    st = res.ok ? String(j?.charge?.status ?? 'sem_status') : `http_${res.status}`;
    paidAt = j?.charge?.paidAt ?? null;
    value = j?.charge?.value ?? null;
  } catch { /* */ }
  tally[st] = (tally[st] ?? 0) + 1;
  if (st === 'COMPLETED') {
    out({ pagoNaWooviMasNaoLiberado: { org: row.org, nossoStatus: row.status, valor: value, criada: row.created_at, pagoEm: paidAt, plano: row.plan_status, venceEm: row.plan_expires_at } });
  }
}
out({ naoPagasNoBanco: r.rowCount, statusNaWoovi: tally });
await pool.end();
