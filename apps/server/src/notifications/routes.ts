import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { auth, parse, requireRole } from '../lib/http.js';
import { localDate } from '@pt/domain';
import { resolveAlert } from '../capi/outbox.js';
import { hit } from '../lib/rate-limit.js';
import { dayResult, LOW_BALANCE_ALERT, reportPayload } from './auto.js';
import { sendPushToUser } from './push.js';
import { getNotifyStyle, saleTexts } from './style.js';
import { getVapidKeys } from './vapid.js';

/** "Android · Chrome", "iPhone · Safari (app)"… a partir do User-Agent (só para exibição). */
export function deviceName(ua: string): string {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Dispositivo';
  const browser = /EdgA?\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /OPR\//.test(ua) ? 'Opera'
    : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'navegador';
  return `${os} · ${browser}`;
}

export function pushRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/v1/push/config', async (req) => {
    const a = auth(req);
    const keys = await getVapidKeys(ctx);
    const n = await ctx.db.query('SELECT count(*)::int AS n FROM push_subscriptions WHERE user_id = $1 AND org_id = $2', [a.user.id, a.org.id]);
    return { vapidPublicKey: keys.publicKey, configured: true, subscriptions: n.rows[0]?.n ?? 0 };
  });

  app.get('/v1/push/devices', async (req) => {
    const a = auth(req);
    const r = await ctx.db.query(
      `SELECT id, endpoint, user_agent, created_at, last_success_at FROM push_subscriptions
        WHERE user_id = $1 AND org_id = $2 ORDER BY created_at DESC`,
      [a.user.id, a.org.id],
    );
    return {
      devices: r.rows.map((d) => ({
        id: d.id, name: deviceName(String(d.user_agent ?? '')), createdAt: d.created_at, lastSuccessAt: d.last_success_at,
        // o painel compara com a inscrição deste navegador para mostrar "este dispositivo"
        endpointHash: Buffer.from(String(d.endpoint)).toString('base64url').slice(-24),
      })),
    };
  });

  app.post('/v1/push/subscriptions', async (req) => {
    const a = requireRole(req, 'viewer');
    const b = parse(z.object({
      endpoint: z.string().url().max(800).refine((u) => u.startsWith('https://'), 'endpoint de push precisa ser https'),
      keys: z.object({ p256dh: z.string().min(10).max(255), auth: z.string().min(8).max(255) }),
    }), req.body);
    await ctx.db.query(
      `INSERT INTO push_subscriptions(user_id, org_id, endpoint, p256dh, auth, user_agent) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, org_id = EXCLUDED.org_id, p256dh = EXCLUDED.p256dh,
         auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent`,
      [a.user.id, a.org.id, b.endpoint, b.keys.p256dh, b.keys.auth, String(req.headers['user-agent'] ?? '').slice(0, 255)],
    );
    return { ok: true };
  });

  app.post('/v1/push/unsubscribe', async (req) => {
    const a = auth(req);
    const { endpoint } = parse(z.object({ endpoint: z.string().url().max(800) }), req.body);
    await ctx.db.query('DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2', [endpoint, a.user.id]);
    return { ok: true };
  });

  app.delete('/v1/push/devices/:id', async (req) => {
    const a = auth(req);
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const r = await ctx.db.query('DELETE FROM push_subscriptions WHERE id = $1 AND user_id = $2', [id, a.user.id]);
    return { ok: (r.rowCount ?? 0) > 0 };
  });

  app.post('/v1/push/test', async (req) => {
    const a = requireRole(req, 'viewer');
    const t = saleTexts(await getNotifyStyle(ctx, a.org.id), 'R$ 197,00', 'teste', 'teste');
    return sendPushToUser(ctx, a.user.id, a.org.id, {
      kind: 'test', title: `${t.title} (teste)`, body: t.body, url: '/', tag: `test-${Date.now()}`,
    });
  });

  /** Avisos automáticos: resultado do dia (12h e 22h) e saldo de anúncios acabando. */
  const autoNotices = async (orgId: string) => {
    const r = await ctx.db.query('SELECT notify_midday, notify_night, notify_low_balance, notify_low_balance_at FROM organizations WHERE id = $1', [orgId]);
    const o = r.rows[0];
    return { midday: o.notify_midday as boolean, night: o.notify_night as boolean, lowBalance: o.notify_low_balance as boolean, lowBalanceAt: Number(o.notify_low_balance_at) };
  };
  app.get('/v1/push/auto', async (req) => autoNotices(auth(req).org.id));

  app.put('/v1/push/auto', async (req) => {
    const a = requireRole(req, 'admin');
    const b = parse(z.object({
      midday: z.boolean().optional(), night: z.boolean().optional(), lowBalance: z.boolean().optional(),
      lowBalanceAt: z.number().int().min(1).max(1_000_000).optional(),
    }), req.body);
    await ctx.db.query(
      `UPDATE organizations SET notify_midday = COALESCE($2, notify_midday), notify_night = COALESCE($3, notify_night),
              notify_low_balance = COALESCE($4, notify_low_balance), notify_low_balance_at = COALESCE($5, notify_low_balance_at),
              low_balance_state = CASE WHEN $4 = false THEN NULL ELSE low_balance_state END, updated_at = now() WHERE id = $1`,
      [a.org.id, b.midday ?? null, b.night ?? null, b.lowBalance ?? null, b.lowBalanceAt ?? null]);
    if (b.lowBalance === false) await resolveAlert(ctx.db, a.org.id, LOW_BALANCE_ALERT);
    return autoNotices(a.org.id);
  });

  /** "Receber agora": o resultado de hoje, só nos aparelhos de quem pediu. */
  app.post('/v1/push/report-now', async (req) => {
    const a = requireRole(req, 'viewer');
    await hit(ctx.db, `report-now:${a.user.id}`, 10, 3600);
    const p = reportPayload('midday', await dayResult(ctx, a.org), localDate(ctx.now(), a.org.timezone));
    return sendPushToUser(ctx, a.user.id, a.org.id, { ...p, tag: `report-now-${Date.now()}` });
  });

  /** Título e assinatura das notificações de venda (push e aviso no painel). */
  app.get('/v1/push/style', async (req) => {
    const a = auth(req);
    return getNotifyStyle(ctx, a.org.id);
  });

  app.put('/v1/push/style', async (req) => {
    const a = requireRole(req, 'admin');
    const body = parse(z.object({
      title: z.string().trim().max(60).nullable().optional(),
      label: z.string().trim().max(60).nullable().optional(),
    }), req.body);
    await ctx.db.query('UPDATE organizations SET notify_title = $2, notify_label = $3, updated_at = now() WHERE id = $1',
      [a.org.id, body.title || null, body.label || null]);
    return getNotifyStyle(ctx, a.org.id);
  });
}
