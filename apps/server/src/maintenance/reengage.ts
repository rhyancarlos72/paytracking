import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Ctx } from '../context.js';

/**
 * Recuperação de clientes que pararam de entrar no painel.
 *  - 1º lembrete: 7 dias sem entrar;
 *  - 2º (e último): 21 dias sem entrar e pelo menos 14 dias depois do 1º.
 * Voltou a entrar → a contagem recomeça (pode receber de novo numa próxima ausência).
 * Nunca envia para: quem pediu para sair da lista, conta bloqueada, admin da plataforma.
 * Só envia em horário comercial (9h–20h de Brasília) e no máximo BATCH por rodada.
 */
export const REENGAGE_STEPS = [
  { stage: 1, inactiveDays: 7, gapDays: 0 },
  { stage: 2, inactiveDays: 21, gapDays: 14 },
] as const;
const BATCH = 40;

/** token de descadastro: HMAC do id (não expira, não dá acesso a nada além de sair da lista) */
export function unsubscribeToken(ctx: Ctx, userId: string): string {
  return createHmac('sha256', Buffer.from(ctx.config.ENCRYPTION_KEY, 'base64')).update(`unsub:${userId}`).digest('base64url').slice(0, 32);
}
export function checkUnsubscribeToken(ctx: Ctx, userId: string, token: string): boolean {
  const a = Buffer.from(unsubscribeToken(ctx, userId));
  const b = Buffer.from(String(token));
  return a.length === b.length && timingSafeEqual(a, b);
}
export const unsubscribeUrl = (ctx: Ctx, userId: string) =>
  `${ctx.config.PUBLIC_API_URL}/v1/public/unsubscribe?u=${userId}&t=${unsubscribeToken(ctx, userId)}`;

const firstName = (name: string | null) => (name ?? '').trim().split(/\s+/)[0]?.slice(0, 40) || '';

/** link de volta ao painel: login com o e-mail já preenchido + UTM para medir o retorno */
export function loginUrl(ctx: Ctx, email: string, stage: number): string {
  const q = new URLSearchParams({ email, utm_source: 'email', utm_medium: 'lembrete', utm_campaign: `volta_${stage}` });
  return `${ctx.config.APP_URL}/entrar?${q}`;
}

export function reengageMail(ctx: Ctx, u: { id: string; email: string; name: string | null; days: number }, stage: number) {
  const hi = firstName(u.name) ? `Oi, ${firstName(u.name)}!` : 'Oi!';
  const forgot = `${ctx.config.APP_URL}/esqueci-senha`;
  const text = stage === 1
    ? `${hi} Faz ${u.days} dias que você não entra no PayTracking.\n\n`
      + 'Seu painel continua do jeito que você deixou: vendas aprovadas, campanhas, pixel e o envio de conversões para a Meta.\n\n'
      + 'Dê uma olhada em como estão as suas vendas hoje: '
      + `${loginUrl(ctx, u.email, 1)}\n\n`
      + `Não lembra a senha? ${forgot}\n\n`
      + 'Qualquer dúvida, é só responder este e-mail.'
    : `${hi} Seu painel do PayTracking está te esperando.\n\n`
      + 'Com ele você vê qual campanha realmente vende, recebe aviso a cada venda aprovada e manda as compras para a Meta pela API de Conversões, o que ajuda o algoritmo a achar mais compradores.\n\n'
      + 'Entre e confira em menos de um minuto: '
      + `${loginUrl(ctx, u.email, 2)}\n\n`
      + `Esqueceu a senha? ${forgot}\n\n`
      + 'Se precisar de ajuda para configurar, responda este e-mail que a gente te ajuda.';
  return {
    to: u.email,
    subject: stage === 1 ? 'Sentimos sua falta — PayTracking' : 'Seu painel continua te esperando — PayTracking',
    text,
    kind: 'marketing' as const,
    unsubscribeUrl: unsubscribeUrl(ctx, u.id),
    buttons: ['Entrar no PayTracking', 'Criar uma nova senha'],
  };
}

const businessHours = (d: Date) => {
  const h = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: 'America/Sao_Paulo' }).format(d)) % 24;
  return h >= 9 && h < 20;
};

/** Uma rodada: envia os lembretes devidos. Retorna quantos foram enviados. */
export async function runReengage(ctx: Ctx, opts: { ignoreHours?: boolean } = {}): Promise<number> {
  if (!opts.ignoreHours && !businessHours(ctx.now())) return 0;
  // voltou a entrar depois do último lembrete: recomeça a contagem
  await ctx.db.query(`UPDATE users SET reengage_stage = 0 WHERE reengage_stage > 0 AND last_active_at > reengage_sent_at`);
  let sent = 0;
  for (const step of [...REENGAGE_STEPS].reverse()) { // o 2º primeiro: quem já está nele não recebe o 1º de novo
    const r = await ctx.db.query<{ id: string; email: string; name: string | null; days: number; is_platform_admin: boolean }>(
      `SELECT u.id, u.email, u.name, u.is_platform_admin,
              floor(extract(epoch FROM ($1::timestamptz - u.last_active_at)) / 86400)::int AS days
         FROM users u
        WHERE u.marketing_opt_out_at IS NULL AND u.blocked_at IS NULL AND NOT u.is_platform_admin
          AND u.last_active_at IS NOT NULL
          AND u.last_active_at < $1::timestamptz - make_interval(days => $2)
          AND u.reengage_stage = $3 - 1
          AND (u.reengage_sent_at IS NULL OR u.reengage_sent_at < $1::timestamptz - make_interval(days => $4))
        ORDER BY u.last_active_at DESC
        LIMIT $5`,
      [ctx.now(), step.inactiveDays, step.stage, step.gapDays, BATCH - sent],
    );
    for (const u of r.rows) {
      // marca antes de enviar: se o envio falhar, não fica tentando de novo a cada rodada (não vira spam)
      const claim = await ctx.db.query(
        `UPDATE users SET reengage_stage = $2, reengage_sent_at = $3 WHERE id = $1 AND reengage_stage = $2 - 1 RETURNING id`,
        [u.id, step.stage, ctx.now()],
      );
      if (!claim.rowCount) continue;
      try {
        await ctx.mailer.send(reengageMail(ctx, u, step.stage));
        await ctx.db.query(`INSERT INTO audit_log(user_id, action, target) VALUES ($1, 'reengage.email', $2)`, [u.id, String(step.stage)]);
        sent++;
      } catch (e) {
        ctx.log.warn({ err: String(e).slice(0, 200) }, 'lembrete de volta não enviado');
      }
    }
    if (sent >= BATCH) break;
  }
  return sent;
}

const page = (title: string, body: string) => `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} — PayTracking</title></head>
<body style="margin:0;background:#f1f0f7;font-family:Inter,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0b0d1a"><main style="max-width:480px;margin:64px auto;padding:0 16px">
<div style="background:#fff;border-radius:20px;padding:32px;box-shadow:0 1px 3px rgba(16,12,40,.06)"><p style="margin:0 0 8px;font-weight:700;color:#6d4aff">PayTracking</p>
<h1 style="margin:0 0 12px;font-size:22px">${title}</h1>${body}</div></main></body></html>`;

/**
 * Descadastro dos lembretes. GET só mostra a confirmação (antivírus de e-mail abrem links sozinhos);
 * POST confirma — inclusive o "cancelar inscrição" de 1 clique do Gmail (List-Unsubscribe-Post).
 */
export function reengageRoutes(app: import('fastify').FastifyInstance, ctx: Ctx) {
  const valid = (u: unknown, t: unknown) => /^[0-9a-f-]{36}$/i.test(String(u ?? '')) && checkUnsubscribeToken(ctx, String(u), String(t ?? ''));
  app.get('/v1/public/unsubscribe', async (req, reply) => {
    const q = req.query as { u?: string; t?: string };
    reply.header('Content-Type', 'text/html; charset=utf-8').header('Cache-Control', 'no-store')
      .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    if (!valid(q.u, q.t)) return reply.code(400).send(page('Link inválido', '<p>Este link de descadastro não é válido.</p>'));
    const action = `/v1/public/unsubscribe?u=${encodeURIComponent(String(q.u))}&t=${encodeURIComponent(String(q.t))}`;
    return reply.send(page('Parar de receber lembretes?', `<p style="line-height:1.6;color:#2b2f40">Você não vai mais receber e-mails de lembrete do PayTracking. Os avisos importantes da sua conta (senha, segurança, pagamento) continuam chegando.</p>
<form method="post" action="${action}"><button type="submit" style="margin-top:12px;padding:12px 22px;border:0;border-radius:12px;background:#6d4aff;color:#fff;font-weight:700;font-size:15px;cursor:pointer">Sim, parar de receber</button></form>`));
  });
  app.post('/v1/public/unsubscribe', async (req, reply) => {
    const q = req.query as { u?: string; t?: string };
    if (!valid(q.u, q.t)) return reply.code(400).send({ ok: false });
    await ctx.db.query('UPDATE users SET marketing_opt_out_at = COALESCE(marketing_opt_out_at, now()) WHERE id = $1', [q.u]);
    reply.header('Content-Type', 'text/html; charset=utf-8').header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    return reply.send(page('Pronto', '<p style="line-height:1.6;color:#2b2f40">Você não vai mais receber lembretes. Se mudar de ideia, é só religar em Configurações no painel.</p>'));
  });
}
