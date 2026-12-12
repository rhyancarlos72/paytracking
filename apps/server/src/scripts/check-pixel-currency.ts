import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';

/**
 * Conferência (somente leitura): moeda e país de cada pixel, integrações ligadas a ele e em que moedas
 * chegaram as vendas e os eventos nos últimos dias. Só contagens e configurações — nenhum dado de cliente.
 *   DAYS=30 node --env-file=.env dist/scripts/check-pixel-currency.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 1);
const out = (o: unknown) => console.log(JSON.stringify(o));
const days = Number(process.env.DAYS ?? 30);
const px = await pool.query(`SELECT p.id, p.org_id, p.name, p.meta_pixel_id, p.currency, p.country, p.active, p.ic_rule_type, p.ic_rule_value,
    (SELECT count(*)::int FROM pixel_products pp WHERE pp.pixel_id = p.id) produtos, p.updated_at
  FROM pixels p ORDER BY p.org_id, p.name`);
for (const p of px.rows) {
  const integ = await pool.query(`SELECT provider, name, amount_unit, active, last_received_at FROM integrations WHERE default_pixel_id = $1`, [p.id]);
  const pay = await pool.query(`SELECT provider, status, currency, count(*)::int n, sum(amount_minor)::text soma FROM payments
     WHERE pixel_id = $1 AND created_at > now() - make_interval(days => $2) GROUP BY 1, 2, 3 ORDER BY 4 DESC`, [p.id, days]);
  const ev = await pool.query(`SELECT event_name, source, currency, count(*)::int n FROM tracking_events
     WHERE pixel_id = $1 AND received_at > now() - make_interval(days => $2) AND event_name <> 'PageView' GROUP BY 1, 2, 3 ORDER BY 1, 2`, [p.id, days]);
  const pages = await pool.query(`SELECT regexp_replace(split_part(page_url, '?', 1), '^https?://', '') pagina, count(*)::int n FROM tracking_events
     WHERE pixel_id = $1 AND received_at > now() - make_interval(days => $2) AND event_name = 'PageView' GROUP BY 1 ORDER BY 2 DESC LIMIT 5`, [p.id, days]);
  out({ pixel: p.name, org: String(p.org_id).slice(0, 8), metaPixelId: p.meta_pixel_id, moeda: p.currency, pais: p.country, ativo: p.active,
    regraIC: `${p.ic_rule_type}:${p.ic_rule_value ?? ''}`, produtosVinculados: p.produtos, alterado: p.updated_at,
    integracoes: integ.rows, vendas: pay.rows, eventos: ev.rows, paginas: pages.rows });
}
const unl = await pool.query(`SELECT provider, status, currency, count(*)::int n FROM payments WHERE pixel_id IS NULL AND created_at > now() - make_interval(days => $1) GROUP BY 1, 2, 3`, [days]);
out({ vendasSemPixel: unl.rows });
await pool.end();
