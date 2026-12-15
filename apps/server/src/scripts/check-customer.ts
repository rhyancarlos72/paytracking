import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';
import { createCtx } from '../context.js';
import { emailLookupHash } from '../tracking/identity.js';

/**
 * Conferência avulsa (somente leitura): onde foi parar o pagamento de um cliente.
 * O e-mail vem da variável LOOKUP_EMAIL (nunca fica no repositório) e não é impresso.
 * Procura: conta no PayTracking + cobranças do plano, vendas com esse e-mail e webhooks
 * recebidos nos últimos dias cujo corpo menciona o e-mail (inclusive os rejeitados).
 *   LOOKUP_EMAIL=... node --env-file=.env dist/scripts/check-customer.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const ctx = createCtx(config, pool, { log: { info() {}, warn() {}, error() {} } });
const out = (o: unknown) => console.log(JSON.stringify(o, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));

const email = String(process.env.LOOKUP_EMAIL ?? '').trim().toLowerCase();
const days = Math.min(30, Math.max(1, Number(process.env.LOOKUP_DAYS ?? 7)));
if (!email.includes('@')) { out({ erro: 'LOOKUP_EMAIL ausente' }); process.exit(1); }

// 1) conta no PayTracking (cliente do plano)
const u = await pool.query(
  `SELECT u.id, u.created_at, u.email_verified_at IS NOT NULL AS verificado FROM users u WHERE u.email = $1`, [email]);
out({ contaPayTracking: u.rowCount ? { criada: u.rows[0].created_at, emailVerificado: u.rows[0].verificado } : null });
for (const user of u.rows) {
  const orgs = await pool.query(
    `SELECT o.id, o.name, m.role, o.plan_status, o.plan_expires_at, o.created_at FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE m.user_id = $1`, [user.id]);
  for (const o of orgs.rows) {
    const ch = await pool.query(
      `SELECT status, amount_minor, created_at, paid_at, expires_at FROM billing_charges WHERE org_id = $1 ORDER BY created_at DESC LIMIT 10`, [o.id]);
    const meta = await pool.query(`SELECT status, last_error, selected_ad_account_id IS NOT NULL AS conta, updated_at FROM meta_connections WHERE org_id = $1`, [o.id]);
    out({ org: o.name, papel: o.role, plano: o.plan_status, venceEm: o.plan_expires_at, criada: o.created_at, cobrancas: ch.rows, meta: meta.rows[0] ?? null });
  }
  const s = await pool.query(`SELECT max(last_seen_at) AS ultimo_acesso, count(*)::int AS sessoes FROM sessions WHERE user_id = $1`, [user.id]);
  out({ sessoes: s.rows[0] });
}

// 2) vendas registradas com esse e-mail (como compradora)
const pays = await pool.query(
  `SELECT p.id, o.name AS org, p.provider, p.status, p.amount_minor, p.currency, p.created_at, p.approved_at, p.purchase_capi_status,
          p.pixel_id IS NOT NULL AS tem_pixel, p.products
     FROM payments p JOIN organizations o ON o.id = p.org_id WHERE p.customer_email_hash = $1 ORDER BY p.created_at`, [emailLookupHash(email)]);
for (const p of pays.rows) {
  const tr = await pool.query(`SELECT from_status, to_status, occurred_at FROM payment_transitions WHERE payment_id = $1 ORDER BY id`, [p.id]);
  const rc = await pool.query(`SELECT received_at, outcome, reason, gateway_event FROM webhook_receipts WHERE payment_id = $1 ORDER BY id`, [p.id]);
  out({ venda: { ...p, id: undefined, products: (p.products ?? []).map((x: { name?: string }) => x.name) }, transicoes: tr.rows, webhooks: rc.rows });
}
out({ vendasComEsseEmail: pays.rowCount });

// 3) webhooks recentes que mencionam o e-mail (pega os que falharam antes de virar venda)
const rows = await pool.query(
  `SELECT w.id, w.received_at, w.provider, w.outcome, w.reason, w.gateway_event, w.signature_ok, w.payment_id IS NOT NULL AS virou_venda,
          o.name AS org, i.name AS integracao, i.active AS integracao_ativa, w.body_enc
     FROM webhook_receipts w LEFT JOIN organizations o ON o.id = w.org_id LEFT JOIN integrations i ON i.id = w.integration_id
    WHERE w.received_at > now() - make_interval(days => $1) AND w.body_enc IS NOT NULL ORDER BY w.id`, [days]);
let n = 0;
for (const r of rows.rows) {
  let body = '';
  try { body = ctx.box.decrypt(r.body_enc).toLowerCase(); } catch { continue; }
  if (!body.includes(email) && !body.includes(encodeURIComponent(email))) continue;
  n++;
  out({ webhook: { ...r, body_enc: undefined } });
}
out({ webhooksLidos: rows.rowCount, webhooksComEsseEmail: n, dias: days });
await pool.end();
