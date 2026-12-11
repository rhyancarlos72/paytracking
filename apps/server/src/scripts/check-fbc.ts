import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';

/**
 * Conferência (somente leitura) do fbc enviado na API de Conversões: compara o fbclid dentro do fbc com o
 * fbclid do endereço da página (event_source_url). Mostra só contagens, tamanhos e o TIPO de diferença.
 *   DAYS=7 node --env-file=.env dist/scripts/check-fbc.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const out = (o: unknown) => console.log(JSON.stringify(o));
const days = Number(process.env.DAYS ?? 7);

const r = await pool.query(
  `SELECT event_name, payload->'user_data'->>'fbc' AS fbc, payload->>'event_source_url' AS url, payload->>'action_source' AS src
     FROM capi_outbox WHERE created_at > now() - make_interval(days => $1) AND payload->'user_data' ? 'fbc'`, [days]);
const stats: Record<string, Record<string, number>> = {};
const lens: number[] = [];
const examples: Record<string, string[]> = {};
const bump = (ev: string, k: string) => { (stats[ev] ??= {})[k] = ((stats[ev] ??= {})[k] ?? 0) + 1; };
for (const row of r.rows) {
  const ev = row.event_name as string;
  bump(ev, 'total');
  const fbc = String(row.fbc);
  lens.push(fbc.length);
  const m = /^fb\.\d\.(\d+)\.(.+)$/.exec(fbc);
  if (!m) { bump(ev, 'formato_invalido'); continue; }
  const inFbc = m[2]!;
  let urlId: string | null = null;
  try { const u = new URL(row.url); const all = u.searchParams.getAll('fbclid'); urlId = all[0] ?? null; if (all.length > 1) bump(ev, 'url_com_fbclid_repetido'); } catch { /* sem url */ }
  if (fbc.length >= 255) bump(ev, 'fbc_com_255+');
  if (m[1]!.length !== 13) bump(ev, 'timestamp_nao_ms');
  if (!urlId) { bump(ev, 'url_sem_fbclid'); continue; }
  let kind = 'igual';
  if (inFbc !== urlId) {
    if (inFbc.toLowerCase() === urlId.toLowerCase()) kind = 'DIF_maiusculas';
    else if (urlId.startsWith(inFbc)) kind = 'DIF_cortado';
    else if (inFbc.startsWith(urlId)) kind = 'DIF_fbc_maior_que_url';
    else if (decodeURIComponent(inFbc) === urlId || inFbc === decodeURIComponent(urlId)) kind = 'DIF_codificacao';
    else kind = 'DIF_outro_clique';
    const shape = (s: string) => `len=${s.length} fim=${s.slice(-6).replace(/[A-Za-z0-9]/g, 'x')}`;
    (examples[kind] ??= []).length < 5 && examples[kind]!.push(`fbc:${shape(inFbc)} url:${shape(urlId)} ${ev}`);
  }
  bump(ev, kind);
}
lens.sort((a, b) => a - b);
out({ dias: days, eventosComFbc: r.rowCount, tamanhoFbc: { min: lens[0], mediana: lens[lens.length >> 1], p99: lens[Math.floor(lens.length * 0.99)], max: lens[lens.length - 1] } });
out({ porEvento: stats });
out({ exemplos: examples });
await pool.end();
