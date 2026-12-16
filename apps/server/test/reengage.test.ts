import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newAccount, newPlatformAdmin, setup, type TestEnv } from './helpers.js';
import { reengageMail, runReengage, unsubscribeToken } from '../src/maintenance/reengage.js';
import { mailHeaders, renderHtml } from '../src/lib/mailer.js';

let env: TestEnv;
beforeAll(async () => { env = await setup(); });
afterAll(async () => { await env.close(); });

const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
const reminders = (to: string) => env.mailer.sent.filter((m) => m.to === to && m.kind === 'marketing');
const setActive = (userId: string, days: number) => env.db.query('UPDATE users SET last_active_at = $2 WHERE id = $1', [userId, ago(days)]);

describe('recuperação de quem parou de entrar', () => {
  it('7 dias → 1º lembrete; 21 dias e 14 depois → 2º; depois para. Voltou a entrar → recomeça', async () => {
    const a = await newAccount(env);
    const ativo = await newAccount(env);
    await setActive(a.userId, 8);
    await setActive(ativo.userId, 2);

    await runReengage(env.ctx, { ignoreHours: true });
    expect(reminders(a.email)).toHaveLength(1);
    expect(reminders(ativo.email)).toHaveLength(0);
    const m1 = reminders(a.email)[0]!;
    expect(m1.subject).toContain('Sentimos sua falta');
    expect(m1.text).toContain('/entrar?email=');
    expect(m1.unsubscribeUrl).toContain('/v1/public/unsubscribe?u=');

    // de novo na mesma semana: nada
    await runReengage(env.ctx, { ignoreHours: true });
    expect(reminders(a.email)).toHaveLength(1);

    // 22 dias sem entrar, mas o 1º saiu há pouco: ainda não
    await setActive(a.userId, 22);
    await runReengage(env.ctx, { ignoreHours: true });
    expect(reminders(a.email)).toHaveLength(1);

    // 15 dias depois do 1º: 2º lembrete
    await env.db.query('UPDATE users SET reengage_sent_at = $2 WHERE id = $1', [a.userId, ago(15)]);
    await runReengage(env.ctx, { ignoreHours: true });
    expect(reminders(a.email)).toHaveLength(2);
    expect(reminders(a.email)[1]!.subject).toContain('continua te esperando');

    // depois do 2º, nunca mais (mesmo muito tempo depois)
    await env.db.query('UPDATE users SET reengage_sent_at = $2, last_active_at = $3 WHERE id = $1', [a.userId, ago(60), ago(90)]);
    await runReengage(env.ctx, { ignoreHours: true });
    expect(reminders(a.email)).toHaveLength(2);

    // voltou a entrar: a contagem recomeça e, se sumir de novo, recebe o 1º outra vez
    await a.client.post('/v1/auth/logout');
    await a.client.post('/v1/auth/login', { email: a.email, password: 'SenhaForte123' });
    await runReengage(env.ctx, { ignoreHours: true });
    expect((await env.db.query('SELECT reengage_stage FROM users WHERE id = $1', [a.userId])).rows[0].reengage_stage).toBe(0);
    await setActive(a.userId, 9);
    await runReengage(env.ctx, { ignoreHours: true });
    expect(reminders(a.email)).toHaveLength(3);
  });

  it('descadastro: GET só pergunta, POST confirma; quem saiu, conta bloqueada e admin nunca recebem', async () => {
    const a = await newAccount(env);
    const blocked = await newAccount(env);
    await setActive(a.userId, 10);
    await setActive(blocked.userId, 10);
    await env.db.query(`UPDATE users SET blocked_at = now() WHERE id = $1`, [blocked.userId]);

    const t = unsubscribeToken(env.ctx, a.userId);
    const bad = await env.app.inject({ method: 'GET', url: `/v1/public/unsubscribe?u=${a.userId}&t=errado` });
    expect(bad.statusCode).toBe(400);
    const get = await env.app.inject({ method: 'GET', url: `/v1/public/unsubscribe?u=${a.userId}&t=${t}` });
    expect(get.statusCode).toBe(200);
    expect(get.body).toContain('Sim, parar de receber');
    expect((await env.db.query('SELECT marketing_opt_out_at FROM users WHERE id = $1', [a.userId])).rows[0].marketing_opt_out_at).toBeNull();
    // 1 clique do Gmail (sem Origin, corpo List-Unsubscribe=One-Click)
    const post = await env.app.inject({ method: 'POST', url: `/v1/public/unsubscribe?u=${a.userId}&t=${t}`, payload: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect(post.statusCode).toBe(200);

    await runReengage(env.ctx, { ignoreHours: true });
    expect(reminders(a.email)).toHaveLength(0);
    expect(reminders(blocked.email)).toHaveLength(0);

    // religar nas configurações
    const me = (await a.client.get('/v1/auth/me')).data.user;
    expect(me.reminders).toBe(false);
    await a.client.patch('/v1/auth/preferences', { reminders: true });
    expect((await a.client.get('/v1/auth/me')).data.user.reminders).toBe(true);
  });

  it('e-mail: logo, botão "Entrar no PayTracking", descadastro no rodapé e cabeçalho de 1 clique; texto escapado', () => {
    const mail = reengageMail(env.ctx, { id: '00000000-0000-0000-0000-000000000001', email: 'x@y.com', name: '<b>Ana</b> Souza', days: 9 }, 1);
    const html = renderHtml(mail);
    expect(html).toContain('Entrar no PayTracking');
    expect(html).toContain('Criar uma nova senha');
    expect(html).toContain('Não quero mais receber estes lembretes');
    expect(html).not.toContain('<b>Ana</b>');
    expect(html).toContain('Oi, &lt;b&gt;Ana&lt;/b&gt;!');
    expect(mailHeaders(mail)).toMatchObject({ 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
    // e-mails de segurança continuam sem descadastro
    expect(mailHeaders({ to: 'x', subject: 's', text: 't' })).toBeUndefined();
  });

  it('WhatsApp: cadastro e configurações normalizam o número; inválido dá erro claro', async () => {
    const a = await newAccount(env);
    expect((await a.client.patch('/v1/auth/preferences', { phone: '(11) 99999-8888' })).status).toBe(200);
    expect((await a.client.get('/v1/auth/me')).data.user.phone).toBe('5511999998888');
    const bad = await a.client.patch('/v1/auth/preferences', { phone: '123' });
    expect(bad.status).toBe(400);
    expect(bad.data.error.message).toContain('WhatsApp inválido');
    await a.client.patch('/v1/auth/preferences', { phone: '' });
    expect((await a.client.get('/v1/auth/me')).data.user.phone).toBeNull();
  });
});

describe('fila "Chamar hoje no WhatsApp" do admin', () => {
  it('7 dias → 1ª mensagem; marcar tira da fila; 21 dias e 14 depois → 2ª; voltou a entrar → recomeça; só admin vê', async () => {
    const admin = await newPlatformAdmin(env);
    const a = await newAccount(env);
    const semFone = await newAccount(env);
    await env.db.query(`UPDATE users SET phone = '5511999998888' WHERE id = $1`, [a.userId]);
    await setActive(a.userId, 8);
    await setActive(semFone.userId, 8);
    const fila = async () => (await admin.client.get('/v1/admin/whatsapp-queue')).data as { due: Array<{ id: string; stage: number }>; inactiveWithoutPhone: number };
    const mine = async () => (await fila()).due.find((x) => x.id === a.userId);

    expect((await a.client.get('/v1/admin/whatsapp-queue')).status).toBe(403);
    expect((await a.client.post(`/v1/admin/users/${a.userId}/whatsapp-done`, { stage: 1 })).status).toBe(403);

    const f = await fila();
    expect(f.due.find((x) => x.id === a.userId)?.stage).toBe(1);
    expect(f.due.some((x) => x.id === semFone.userId)).toBe(false);
    expect(f.inactiveWithoutPhone).toBeGreaterThanOrEqual(1);

    expect((await admin.client.post(`/v1/admin/users/${a.userId}/whatsapp-done`, { stage: 1 })).status).toBe(200);
    expect(await mine()).toBeUndefined();

    await setActive(a.userId, 22);
    expect(await mine()).toBeUndefined(); // 1ª foi agora há pouco
    await env.db.query('UPDATE users SET wa_sent_at = $2 WHERE id = $1', [a.userId, ago(15)]);
    expect((await mine())?.stage).toBe(2);
    await admin.client.post(`/v1/admin/users/${a.userId}/whatsapp-done`, { stage: 2, skipped: true });
    await env.db.query('UPDATE users SET wa_sent_at = $2, last_active_at = $3 WHERE id = $1', [a.userId, ago(60), ago(90)]);
    expect(await mine()).toBeUndefined(); // depois da 2ª, nunca mais

    await env.db.query('UPDATE users SET last_active_at = now() WHERE id = $1', [a.userId]); // voltou
    await fila();
    expect((await env.db.query('SELECT wa_stage FROM users WHERE id = $1', [a.userId])).rows[0].wa_stage).toBe(0);
    await setActive(a.userId, 9);
    expect((await mine())?.stage).toBe(1);

    await env.db.query('UPDATE users SET marketing_opt_out_at = now() WHERE id = $1', [a.userId]);
    expect(await mine()).toBeUndefined(); // desligou os lembretes
  });
});
