import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';

/**
 * Conferência (somente leitura) de que os dados estão no banco: totais e horário do registro mais recente
 * de cada tabela principal, e eventos recebidos por hora nas últimas 12 h. Só contagens e horários.
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 1);
const out = (o: unknown) => console.log(JSON.stringify(o));
const host = (() => { try { return new URL(config.DATABASE_URL).hostname.replace(/^[^.]+/, '***'); } catch { return '?'; } })();
out({ banco: host, agora: new Date().toISOString() });
for (const [t, col] of [['users', 'created_at'], ['organizations', 'created_at'], ['pixels', 'created_at'], ['integrations', 'created_at'],
  ['payments', 'created_at'], ['tracking_events', 'received_at'], ['capi_outbox', 'created_at'], ['meta_connections', 'created_at'], ['schema_migrations', 'applied_at']] as const) {
  try {
    const r = await pool.query(`SELECT count(*)::bigint AS n, max(${col}) AS ultimo FROM ${t}`);
    out({ tabela: t, total: String(r.rows[0].n), ultimo: r.rows[0].ultimo });
  } catch (e) { out({ tabela: t, erro: (e as Error).message }); }
}
const h = await pool.query(`SELECT date_trunc('hour', received_at) AS hora, count(*)::int AS eventos FROM tracking_events
  WHERE received_at > now() - interval '12 hours' GROUP BY 1 ORDER BY 1`);
out({ eventosPorHora: h.rows.map((r) => `${new Date(r.hora).toISOString().slice(5, 13)}h=${r.eventos}`) });
const p = await pool.query(`SELECT date_trunc('hour', COALESCE(updated_at, created_at)) AS hora, count(*)::int AS n FROM payments
  WHERE COALESCE(updated_at, created_at) > now() - interval '24 hours' GROUP BY 1 ORDER BY 1`);
out({ vendasAtualizadasPorHora24h: p.rows.map((r) => `${new Date(r.hora).toISOString().slice(5, 13)}h=${r.n}`) });
const o = await pool.query(`SELECT status, count(*)::int AS n FROM capi_outbox WHERE created_at > now() - interval '12 hours' GROUP BY 1`);
out({ envioMeta12h: o.rows });
await pool.end();
