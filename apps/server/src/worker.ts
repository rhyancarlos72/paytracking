import type { Ctx } from './context.js';
import { dispatchBatch } from './capi/dispatcher.js';
import { refreshRates } from './fx/service.js';
import { raiseAlert } from './capi/outbox.js';
import { onWake } from './capi/wake.js';
import { cleanupEvents } from './maintenance/events.js';
import { reconcileBilling } from './billing/routes.js';
import { runReengage } from './maintenance/reengage.js';
import { startAutoNotices } from './notifications/auto.js';

/**
 * Worker: entrega da CAPI (loop curto), câmbio (a cada 6h), retenção e manutenção (a cada hora).
 * Pode rodar em processo separado (`pnpm worker`) ou embutido no servidor (EMBEDDED_WORKER=true).
 */

export async function maintenance(ctx: Ctx): Promise<Record<string, number>> {
  const q = (sql: string, p: unknown[] = []) => ctx.db.query(sql, p).then((r) => r.rowCount ?? 0);
  const events = await cleanupEvents(ctx);
  const out = {
    ...events,
    trackingRollup: await q(`DELETE FROM tracking_rollup WHERE hour < now() - make_interval(days => $1)`, [ctx.config.TRACKING_RETENTION_DAYS]),
    capiRollup: await q(`DELETE FROM capi_rollup WHERE hour < now() - make_interval(days => $1)`, [ctx.config.TRACKING_RETENTION_DAYS]),
    webhookBodies: await q(`UPDATE webhook_receipts SET body_enc = NULL WHERE body_enc IS NOT NULL AND received_at < now() - make_interval(days => $1)`, [ctx.config.WEBHOOK_BODY_RETENTION_DAYS]),
    // recibos sem valor de auditoria; os de token inválido (sem conta) só 7 dias — impede que alguém encha o banco
    // mandando lixo para a URL de webhook
    webhookReceipts: await q(
      `DELETE FROM webhook_receipts WHERE outcome <> 'processed'
          AND received_at < now() - make_interval(days => CASE WHEN org_id IS NULL THEN 7 ELSE $1::int END)`,
      [ctx.config.WEBHOOK_RECEIPT_RETENTION_DAYS],
    ),
    identities: await q(`DELETE FROM visitor_identities WHERE updated_at < now() - interval '120 days'`),
    sessions: await q(`DELETE FROM sessions WHERE expires_at < now() - interval '7 days' OR revoked_at < now() - interval '7 days'`),
    tokens: await q(`DELETE FROM auth_tokens WHERE expires_at < now() - interval '1 day'`),
    rateLimits: await q(`DELETE FROM rate_limits WHERE window_end < now()`),
    oauthStates: await q(`DELETE FROM oauth_states WHERE expires_at < now()`),
    cache: await q(`DELETE FROM meta_insights_cache WHERE fetched_at < now() - interval '2 days'`),
    expiredCharges: await q(`UPDATE billing_charges SET status = 'expired' WHERE status = 'pending' AND expires_at < now()`),
  };
  // aviso antecipado de expiração do token da Meta (~60 dias)
  const exp = await ctx.db.query(
    `SELECT org_id FROM meta_connections WHERE status = 'active' AND token_expires_at IS NOT NULL AND token_expires_at < now() + interval '7 days'`,
  );
  for (const r of exp.rows) {
    await raiseAlert(ctx.db, r.org_id, {
      kind: 'meta_token_expiring', severity: 'warning', dedupKey: 'meta_token_expiring',
      title: 'A conexão com o Facebook Ads expira em menos de 7 dias', detail: 'Reconecte a conta em Integrações → Meta Ads para renovar.',
    });
  }
  return out;
}

/**
 * Quando a fila está vazia, o worker dorme até o próximo reenvio agendado, limitado a
 * `idleMaxMs`. Evento novo acorda o worker na hora (onWake). Um worker em processo separado não
 * recebe esse sinal: use um `idleMaxMs` curto nele (worker-main usa 5 s).
 */
export function startWorker(ctx: Ctx, opts: { intervalMs?: number; idleMaxMs?: number } = {}) {
  let stopped = false;
  const interval = opts.intervalMs ?? 1000;
  const idleMax = opts.idleMaxMs ?? ctx.config.CAPI_IDLE_POLL_SECONDS * 1000;
  let lastFx = 0;
  let lastMaint = 0;
  let lastBilling = 0;
  let lastReengage = 0;
  let woken = false;
  let wakeUp: (() => void) | null = null;
  const sleep = (ms: number) => new Promise<void>((resolve) => {
    if (woken || stopped) { woken = false; return resolve(); }
    const t = setTimeout(() => { wakeUp = null; resolve(); }, ms);
    wakeUp = () => { clearTimeout(t); wakeUp = null; resolve(); };
  });
  const offWake = onWake(() => {
    // pequeno atraso: o sinal sai ao fim da requisição, logo após o COMMIT
    setTimeout(() => { if (wakeUp) wakeUp(); else woken = true; }, 50);
  });
  /** Milissegundos até o próximo item vencer na fila (null = fila vazia). */
  const nextDueMs = async (): Promise<number | null> => {
    const r = await ctx.db.query(
      `SELECT GREATEST(0, EXTRACT(EPOCH FROM (min(CASE WHEN status = 'pending' THEN next_attempt_at ELSE locked_until END) - now())) * 1000)::bigint AS ms
         FROM capi_outbox WHERE status = 'pending' OR (status = 'sending' AND locked_until IS NOT NULL)`,
    );
    const v = r.rows[0]?.ms;
    return v === null || v === undefined ? null : Number(v);
  };

  const loop = async () => {
    while (!stopped) {
      try {
        const s = ctx.config.CAPI_DISPATCH === 'paused' ? { claimed: 0, sent: 0, retried: 0, dead: 0 } : await dispatchBatch(ctx, 50);
        if (s.claimed) ctx.log.info({ ...s }, 'capi dispatch');
        const now = Date.now();
        if (now - lastFx > 6 * 3600_000) {
          lastFx = now;
          refreshRates(ctx).then((r) => ctx.log.info(r, 'câmbio atualizado')).catch((e) => ctx.log.warn({ err: String(e) }, 'câmbio falhou'));
        }
        // PIX da assinatura: confere na Woovi as cobranças em aberto (caso o webhook não chegue)
        if (now - lastBilling > 120_000) {
          lastBilling = now;
          reconcileBilling(ctx).then((n) => { if (n) ctx.log.info({ n }, 'assinaturas liberadas pela consulta à Woovi'); })
            .catch((e) => ctx.log.warn({ err: String(e) }, 'conferência de PIX falhou'));
        }
        // lembretes para quem parou de entrar (7 e 21 dias)
        if (now - lastReengage > 1800_000) {
          lastReengage = now;
          runReengage(ctx).then((n) => { if (n) ctx.log.info({ n }, 'lembretes de volta enviados'); })
            .catch((e) => ctx.log.warn({ err: String(e) }, 'lembretes de volta falharam'));
        }
        if (now - lastMaint > 3600_000) {
          lastMaint = now;
          maintenance(ctx).then((r) => ctx.log.info(r, 'manutenção')).catch((e) => ctx.log.warn({ err: String(e) }, 'manutenção falhou'));
        }
        if (s.claimed >= 50) continue; // ainda há fila cheia: segue direto
        if (s.claimed > 0) { await sleep(interval); continue; }
        // ociosa: dorme até o próximo reenvio agendado (ou idleMax); evento novo acorda antes
        const due = ctx.config.CAPI_DISPATCH === 'paused' ? null : await nextDueMs();
        await sleep(Math.min(idleMax, Math.max(interval, due ?? idleMax)));
      } catch (e) {
        // banco indisponível: espera e tenta de novo, sem derrubar o processo (cenário 19)
        ctx.log.error({ err: String(e) }, 'worker: erro no ciclo');
        await sleep(5000);
      }
    }
  };
  const done = loop();
  const notices = startAutoNotices(ctx);
  return { stop: async () => { stopped = true; offWake(); wakeUp?.(); await Promise.all([done, notices.stop()]); } };
}
