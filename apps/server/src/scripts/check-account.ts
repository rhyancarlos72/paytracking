import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';
import { createCtx } from '../context.js';
import { getConnection } from '../meta/service.js';

/**
 * Conferência (somente leitura): status da conta de anúncios ligada a um pixel — bloqueio, pagamento,
 * limite de gastos — e quantas campanhas/conjuntos/anúncios estão em cada status (com motivo de reprovação).
 * Só dados de anúncio — nenhum dado de cliente.
 *   PIXEL_MATCH=8925994244120320 node --env-file=.env dist/scripts/check-account.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const ctx = createCtx(config, pool, { log: { info() {}, warn() {}, error() {} } });
const out = (o: unknown) => console.log(JSON.stringify(o));
const match = (process.env.PIXEL_MATCH ?? '').trim();

const px = (await pool.query(`SELECT org_id FROM pixels WHERE meta_pixel_id = $1 OR name ILIKE $2 LIMIT 1`, [match, `%${match}%`])).rows[0];
const conn = px && await getConnection(ctx, px.org_id);
const acc0 = px && (await pool.query('SELECT selected_ad_account_id FROM meta_connections WHERE org_id = $1', [px.org_id])).rows[0]?.selected_ad_account_id;
if (!conn || !acc0) { out({ erro: 'sem conexão ou conta' }); process.exit(0); }
const acc = acc0.startsWith('act_') ? acc0 : `act_${acc0}`;
const client = conn.client as any;

try {
  const a = await client.get(`/${acc}`, { fields: 'name,account_status,disable_reason,currency,timezone_name,spend_cap,amount_spent,balance,is_prepay_account,funding_source_details{type},min_daily_budget' });
  out({ conta: a });
} catch (e) { out({ contaErro: (e as Error).message }); }

for (const [edge, fields] of [
  ['campaigns', 'name,effective_status,configured_status,daily_budget,lifetime_budget,updated_time,issues_info'],
  ['adsets', 'name,campaign{name},effective_status,configured_status,daily_budget,updated_time,issues_info'],
  ['ads', 'name,adset{name},campaign{name},effective_status,configured_status,updated_time,issues_info,ad_review_feedback'],
] as const) {
  try {
    const rows: any[] = await client.getAll(`/${acc}/${edge}`, { fields, limit: '500' });
    const count: Record<string, number> = {};
    for (const r of rows) count[r.effective_status] = (count[r.effective_status] ?? 0) + 1;
    const recent = rows.filter((r) => r.updated_time && Date.now() - Date.parse(r.updated_time) < 3 * 86400000)
      .map((r) => ({ nome: r.name, camp: r.campaign?.name, status: r.effective_status, config: r.configured_status, alterado: r.updated_time }));
    const problemas = rows.filter((r) => r.issues_info || r.ad_review_feedback || ['DISAPPROVED', 'WITH_ISSUES', 'PENDING_BILLING_INFO', 'ADSET_PAUSED', 'CAMPAIGN_PAUSED'].includes(r.effective_status) && r.configured_status === 'ACTIVE')
      .slice(0, 40).map((r) => ({ nome: r.name, camp: r.campaign?.name, status: r.effective_status, issues: r.issues_info, review: r.ad_review_feedback }));
    out({ [edge]: { total: rows.length, porStatus: count, alteradosUltimos3Dias: recent.slice(0, 60), problemas } });
  } catch (e) { out({ [`${edge}Erro`]: (e as Error).message }); }
}

try {
  const act: any[] = await client.getAll(`/${acc}/activities`, { fields: 'event_type,event_time,object_name,translated_event_type,extra_data', since: String(Math.floor(Date.now() / 1000) - 2 * 86400), limit: '100' });
  out({ atividades: act.slice(0, 80).map((x) => [x.event_time, x.translated_event_type ?? x.event_type, x.object_name, String(x.extra_data ?? '').slice(0, 160)]) });
} catch (e) { out({ atividadesErro: (e as Error).message }); }
await pool.end();
