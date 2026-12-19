import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';
import { createCtx } from '../context.js';
import { getConnection } from '../meta/service.js';

/**
 * Conferência (somente leitura) da troca de pixel ao duplicar: para campanhas cujo nome contém NAME_MATCH,
 * mostra o pixel de cada conjunto, os pixels da conta de anúncios e quais têm API de Conversões na PayTracking.
 * Sem dados de clientes.
 *   PIXEL_MATCH=8925994244120320 NAME_MATCH=MSC node --env-file=.env dist/scripts/check-pixel-swap.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const ctx = createCtx(config, pool, { log: { info() {}, warn() {}, error() {} } });
const out = (o: unknown) => console.log(JSON.stringify(o));
const match = (process.env.PIXEL_MATCH ?? '').trim();
const name = (process.env.NAME_MATCH ?? '').trim().toLowerCase();

const px = (await pool.query(`SELECT org_id FROM pixels WHERE meta_pixel_id = $1 LIMIT 1`, [match])).rows[0];
const conn = px && await getConnection(ctx, px.org_id);
const acc0 = px && (await pool.query('SELECT selected_ad_account_id FROM meta_connections WHERE org_id = $1', [px.org_id])).rows[0]?.selected_ad_account_id;
if (!conn || !acc0) { out({ erro: 'sem conexão ou conta' }); process.exit(0); }
const acc = acc0.startsWith('act_') ? acc0 : `act_${acc0}`;
const client = conn.client as any;
const ours = (await pool.query(`SELECT meta_pixel_id, name, capi_token_enc IS NOT NULL AS token, active,
  (SELECT count(*)::int FROM pixel_products pp WHERE pp.pixel_id = p.id) produtos FROM pixels p WHERE org_id = $1`, [px.org_id])).rows;
out({ pixelsPayTracking: ours });
try {
  const list: any[] = await client.getAll(`/${acc}/adspixels`, { fields: 'id,name', limit: '200' }, 3);
  out({ pixelsDaConta: list.map((x) => ({ id: x.id, name: x.name, capiNaPayTracking: !!ours.find((o: any) => o.meta_pixel_id === String(x.id) && o.token && o.active) })) });
} catch (e) { out({ adspixelsErro: (e as Error).message }); }
try {
  const camps: any[] = await client.getAll(`/${acc}/campaigns`, { fields: 'id,name,effective_status', limit: '300' }, 5);
  for (const c of camps.filter((x) => String(x.name).toLowerCase().includes(name)).slice(0, 15)) {
    try {
      const adsets: any[] = await client.getAll(`/${c.id}/adsets`, { fields: 'name,promoted_object,effective_status', limit: '100' }, 3);
      out({ campanha: c.name, status: c.effective_status, conjuntos: adsets.map((s) => ({ nome: s.name, status: s.effective_status, pixel: s.promoted_object?.pixel_id ?? null, evento: s.promoted_object?.custom_event_type ?? null, convPers: s.promoted_object?.custom_conversion_id ?? null })) });
    } catch (e) { out({ campanha: c.name, erro: (e as Error).message }); }
  }
} catch (e) { out({ campanhasErro: (e as Error).message }); }
await pool.end();
