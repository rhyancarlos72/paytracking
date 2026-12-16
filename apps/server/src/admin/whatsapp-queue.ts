import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { notFound } from '../lib/errors.js';
import { jsonSafe, parse, requirePlatformAdmin } from '../lib/http.js';

/**
 * Admin → "Chamar hoje no WhatsApp": quem tem WhatsApp e completou 7 (1ª mensagem) ou 21 dias (2ª) sem entrar.
 * O envio é manual (o admin clica e o WhatsApp abre com a mensagem pronta); aqui só se marca quem já foi chamado.
 * Mesmas regras do e-mail de lembrete: não chama bloqueado, admin nem quem desligou os lembretes; se a pessoa
 * voltar a entrar, a contagem recomeça.
 */
export const WA_STEPS = [
  { stage: 1, inactiveDays: 7, gapDays: 0 },
  { stage: 2, inactiveDays: 21, gapDays: 14 },
] as const;

export async function whatsappQueue(ctx: Ctx) {
  await ctx.db.query(`UPDATE users SET wa_stage = 0 WHERE wa_stage > 0 AND last_active_at > wa_sent_at`);
  const r = await ctx.db.query(
    `SELECT u.id, u.name, u.email, u.phone, u.last_active_at, u.wa_stage + 1 AS stage,
            floor(extract(epoch FROM ($1::timestamptz - u.last_active_at)) / 86400)::int AS days
       FROM users u
      WHERE u.phone IS NOT NULL AND u.marketing_opt_out_at IS NULL AND u.blocked_at IS NULL AND NOT u.is_platform_admin
        AND u.last_active_at IS NOT NULL
        AND ((u.wa_stage = 0 AND u.last_active_at < $1::timestamptz - make_interval(days => $2))
          OR (u.wa_stage = 1 AND u.last_active_at < $1::timestamptz - make_interval(days => $3)
              AND u.wa_sent_at < $1::timestamptz - make_interval(days => $4)))
      ORDER BY u.last_active_at DESC
      LIMIT 100`,
    [ctx.now(), WA_STEPS[0].inactiveDays, WA_STEPS[1].inactiveDays, WA_STEPS[1].gapDays],
  );
  const noPhone = await ctx.db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM users u WHERE u.phone IS NULL AND u.blocked_at IS NULL AND NOT u.is_platform_admin
        AND u.marketing_opt_out_at IS NULL AND u.last_active_at < $1::timestamptz - interval '7 days'`, [ctx.now()]);
  return {
    due: r.rows.map((u) => ({ id: u.id, name: u.name, email: u.email, phone: u.phone, lastActiveAt: u.last_active_at, days: u.days, stage: Number(u.stage) })),
    inactiveWithoutPhone: noPhone.rows[0]?.n ?? 0,
  };
}

export function whatsappQueueRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/v1/admin/whatsapp-queue', async (req) => {
    requirePlatformAdmin(req);
    return jsonSafe(await whatsappQueue(ctx));
  });

  /** marca a pessoa como chamada (ou pulada) nesta etapa — ela sai da fila até a próxima etapa */
  app.post('/v1/admin/users/:id/whatsapp-done', async (req) => {
    const admin = requirePlatformAdmin(req);
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const b = parse(z.object({ stage: z.number().int().min(1).max(2), skipped: z.boolean().default(false) }), req.body);
    const r = await ctx.db.query(
      `UPDATE users SET wa_stage = GREATEST(wa_stage, $2), wa_sent_at = $3 WHERE id = $1 RETURNING id`, [id, b.stage, ctx.now()]);
    if (!r.rowCount) throw notFound('Usuário não encontrado.');
    await ctx.db.query(`INSERT INTO audit_log(user_id, action, target, metadata) VALUES ($1, $2, $3, $4)`,
      [admin.user.id, b.skipped ? 'admin.whatsapp_skipped' : 'admin.whatsapp_sent', id, JSON.stringify({ stage: b.stage })]);
    return { ok: true };
  });
}
