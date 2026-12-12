import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';

/**
 * Conferência (somente leitura): PageView e InitiateCheckout das páginas de venda numa faixa de horário,
 * dia a dia, por página e por campanha. Só contagens — nenhum dado de cliente.
 *   PIXEL_MATCH=8925994244120320 DAYS=8 H0=6 H1=17 node --env-file=.env dist/scripts/check-funnel-window.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const out = (o: unknown) => console.log(JSON.stringify(o));
const match = (process.env.PIXEL_MATCH ?? '').trim();
const days = Number(process.env.DAYS ?? 8);
const h0 = Number(process.env.H0 ?? 6), h1 = Number(process.env.H1 ?? 17);
const TZ = 'America/Sao_Paulo';
const px = (await pool.query(`SELECT id FROM pixels WHERE meta_pixel_id = $1 OR name ILIKE $2 LIMIT 1`, [match, `%${match}%`])).rows[0];
const base = `FROM tracking_events WHERE pixel_id = $1 AND source = 'browser' AND received_at > now() - make_interval(days => $2)
  AND extract(hour from received_at AT TIME ZONE '${TZ}') BETWEEN $3 AND $4`;
const pag = await pool.query(
  `SELECT to_char(received_at AT TIME ZONE '${TZ}', 'MM-DD') dia, regexp_replace(split_part(split_part(page_url, '?', 1), '#', 1), '^https?://', '') pagina,
          count(*) FILTER (WHERE event_name = 'PageView')::int pv, count(*) FILTER (WHERE event_name = 'InitiateCheckout')::int ic
     ${base} GROUP BY 1, 2 HAVING count(*) > 5 ORDER BY 2, 1`, [px.id, days, h0, h1]);
out({ porPagina: pag.rows.map((r) => `${r.dia} ${r.pagina} pv=${r.pv} ic=${r.ic} (${r.pv ? Math.round(1000 * r.ic / r.pv) / 10 : 0}%)`) });
const camp = await pool.query(
  `SELECT to_char(received_at AT TIME ZONE '${TZ}', 'MM-DD') dia, left(coalesce(nullif(split_part(utm_campaign, '|', 1), ''), '(sem utm)'), 50) campanha,
          count(*) FILTER (WHERE event_name = 'PageView')::int pv, count(*) FILTER (WHERE event_name = 'InitiateCheckout')::int ic
     ${base} GROUP BY 1, 2 ORDER BY 2, 1`, [px.id, days, h0, h1]);
const m = new Map<string, string[]>();
for (const r of camp.rows) (m.get(r.campanha) ?? m.set(r.campanha, []).get(r.campanha)!).push(`${r.dia}:${r.pv}/${r.ic}`);
out({ porCampanha_pv_ic: Object.fromEntries([...m].filter(([, v]) => v.length >= 2)) });
const hr = await pool.query(
  `SELECT to_char(received_at AT TIME ZONE '${TZ}', 'MM-DD') dia, count(*) FILTER (WHERE event_name = 'PageView')::int pv,
          count(*) FILTER (WHERE event_name = 'InitiateCheckout')::int ic, count(DISTINCT utm_campaign)::int campanhas
     ${base} GROUP BY 1 ORDER BY 1`, [px.id, days, h0, h1]);
out({ total: hr.rows });
await pool.end();
