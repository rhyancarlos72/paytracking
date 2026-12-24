import { createECDH, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deviceName } from '../src/notifications/routes.js';
import { runBalanceCheck, runDayReports } from '../src/notifications/auto.js';
import { json, newAccount, newIntegration, newPixel, setup, type TestEnv } from './helpers.js';

// http_ece é a criptografia de payload do Web Push (dependência do web-push)
const ece = createRequire(createRequire(import.meta.url).resolve('web-push'))('http_ece') as {
  decrypt(buf: Buffer, p: { version: string; privateKey: ReturnType<typeof createECDH>; authSecret: string }): Buffer;
};

let env: TestEnv;
beforeAll(async () => { env = await setup(); });
afterAll(async () => { await env.close(); });
beforeEach(() => env.fake.reset());

/** "Celular" de teste: chaves ECDH próprias, como o navegador gera ao se inscrever. */
function fakeDevice(name: string) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16).toString('base64url');
  return {
    ecdh, auth,
    sub: { endpoint: `https://push.example.com/${name}-${randomBytes(4).toString('hex')}`, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth } },
    decrypt(body: Buffer) { return JSON.parse(ece.decrypt(body, { version: 'aes128gcm', privateKey: ecdh, authSecret: auth }).toString('utf8')); },
  };
}

const captured: Array<{ url: string; headers: Record<string, string>; body: Buffer }> = [];
function pushService(status = 201) {
  env.fake.on(/push\.example\.com/, async (url, init) => {
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), String(v)]));
    captured.push({ url: url.href, headers, body: Buffer.from(init?.body as Uint8Array) });
    return new Response(null, { status });
  });
}
const waitFor = async (cond: () => boolean) => { for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 25)); }; // até 10 s (CI lenta)

describe('Web Push (notificações no celular)', () => {
  it('chaves VAPID geradas uma vez, guardadas cifradas e estáveis', async () => {
    const acc = await newAccount(env);
    const a = (await acc.client.get('/v1/push/config')).data;
    const b = (await acc.client.get('/v1/push/config')).data;
    expect(a).toMatchObject({ configured: true });
    expect(a.vapidPublicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect(b.vapidPublicKey).toBe(a.vapidPublicKey);
    const row = (await env.db.query(`SELECT value FROM app_settings WHERE key = 'vapid_private_enc'`)).rows[0];
    expect(row.value.startsWith('v1.')).toBe(true); // privada cifrada (SecretBox), nunca em texto
  });

  it('venda aprovada chega cifrada no celular, com valor e link da venda', async () => {
    const acc = await newAccount(env);
    await newPixel(acc.client);
    const dev = fakeDevice('android');
    expect((await acc.client.post('/v1/push/subscriptions', dev.sub)).status).toBe(200);
    const ck = await newIntegration(acc.client, 'checkout');
    pushService();
    captured.length = 0;
    const r = await env.app.inject({ method: 'POST', url: '/v1/webhooks/checkout', payload: JSON.stringify({ event: 'paid', transaction_id: 'PUSH-1', value: '197,00' }), headers: { 'content-type': 'application/json', authorization: `Bearer ${ck.token}` } });
    expect(r.json()).toMatchObject({ status: 'approved' });
    await waitFor(() => captured.length > 0);
    const req = captured.find((c) => c.url === dev.sub.endpoint)!;
    expect(req.headers['content-encoding']).toBe('aes128gcm');
    expect(req.headers.urgency).toBe('high');
    expect(req.headers.authorization).toMatch(/^vapid t=.+, k=/);
    expect(req.body.toString('utf8')).not.toContain('197'); // payload cifrado
    const msg = dev.decrypt(req.body);
    expect(msg).toMatchObject({ type: 'sale', title: 'Venda aprovada! 🔥', url: `/vendas/${r.json().paymentId}` });
    expect(msg.body.replace(/\s/g, ' ')).toContain('R$ 197,00');
  });

  it('modo privado ("olho"): o push da venda não mostra o nome do pixel', async () => {
    const acc = await newAccount(env);
    const px = await newPixel(acc.client, { name: 'Pixel Segredo Lançamento' });
    const dev = fakeDevice('iphone');
    await acc.client.post('/v1/push/subscriptions', dev.sub);
    const ck = await newIntegration(acc.client, 'checkout', { defaultPixelId: px.id });
    pushService();
    const sell = async (id: string) => {
      captured.length = 0;
      await env.app.inject({ method: 'POST', url: '/v1/webhooks/checkout', payload: JSON.stringify({ event: 'paid', transaction_id: id, value: '97,00' }), headers: { 'content-type': 'application/json', authorization: `Bearer ${ck.token}` } });
      await waitFor(() => captured.length > 0);
      return dev.decrypt(captured.find((c) => c.url === dev.sub.endpoint)!.body);
    };
    expect((await sell('PRIV-1')).body).toContain('Pixel Segredo Lançamento');
    expect((await acc.client.patch('/v1/auth/preferences', { hideNames: true })).status).toBe(200);
    expect((await acc.client.get('/v1/auth/me')).data.user.hideNames).toBe(true);
    const hidden = await sell('PRIV-2');
    expect(hidden.body).not.toContain('Pixel Segredo');
    expect(hidden.body.replace(/\s/g, ' ')).toContain('R$ 97,00');
  });

  it('texto personalizado: título e assinatura (ex.: @ do Instagram) no lugar do nome do pixel', async () => {
    const acc = await newAccount(env);
    const px = await newPixel(acc.client, { name: 'Pixel Prime' });
    const dev = fakeDevice('android');
    await acc.client.post('/v1/push/subscriptions', dev.sub);
    const ck = await newIntegration(acc.client, 'checkout', { defaultPixelId: px.id });
    expect((await acc.client.get('/v1/push/style')).data).toEqual({ title: null, label: null });
    const saved = await acc.client.put('/v1/push/style', { title: '💸 Caiu mais uma!', label: '@rhyan.alb' });
    expect(saved.status).toBe(200);
    expect(saved.data).toEqual({ title: '💸 Caiu mais uma!', label: '@rhyan.alb' });
    pushService();
    captured.length = 0;
    await env.app.inject({ method: 'POST', url: '/v1/webhooks/checkout', payload: JSON.stringify({ event: 'paid', transaction_id: 'STYLE-1', value: '197,00' }), headers: { 'content-type': 'application/json', authorization: `Bearer ${ck.token}` } });
    await waitFor(() => captured.length > 0);
    const msg = dev.decrypt(captured.find((c) => c.url === dev.sub.endpoint)!.body);
    expect(msg.title).toBe('💸 Caiu mais uma!');
    expect(msg.body).toContain('@rhyan.alb');
    expect(msg.body).not.toContain('Pixel Prime');
    // limpar volta ao padrão
    expect((await acc.client.put('/v1/push/style', { title: '', label: null })).data).toEqual({ title: null, label: null });
  });

  it('inscrição expirada (410) é removida', async () => {
    const acc = await newAccount(env);
    const dev = fakeDevice('velho');
    await acc.client.post('/v1/push/subscriptions', dev.sub);
    pushService(410);
    const r = (await acc.client.post('/v1/push/test')).data;
    expect(r).toMatchObject({ sent: 0, removed: 1 });
    expect((await env.db.query('SELECT count(*)::int n FROM push_subscriptions WHERE endpoint = $1', [dev.sub.endpoint])).rows[0].n).toBe(0);
  });

  it('teste vai só para os dispositivos de quem pediu; lista e remove dispositivos', async () => {
    const acc = await newAccount(env);
    const mine = fakeDevice('meu');
    await acc.client.req('POST', '/v1/push/subscriptions', mine.sub, { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile' });
    const other = await newAccount(env);
    const theirs = fakeDevice('outro');
    await other.client.post('/v1/push/subscriptions', theirs.sub);
    pushService();
    captured.length = 0;
    expect((await acc.client.post('/v1/push/test')).data).toMatchObject({ sent: 1 });
    expect(captured.map((c) => c.url)).toEqual([mine.sub.endpoint]);
    expect(mine.decrypt(captured[0]!.body).type).toBe('test');

    const devices = (await acc.client.get('/v1/push/devices')).data.devices;
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ name: 'Android · Chrome' });
    expect(devices[0].lastSuccessAt).toBeTruthy();
    // não remove dispositivo de outra pessoa
    expect((await other.client.del(`/v1/push/devices/${devices[0].id}`)).data).toEqual({ ok: false });
    expect((await acc.client.del(`/v1/push/devices/${devices[0].id}`)).data).toEqual({ ok: true });
  });

  it('endpoint de push sem https é recusado', async () => {
    const acc = await newAccount(env);
    const dev = fakeDevice('x');
    expect((await acc.client.post('/v1/push/subscriptions', { ...dev.sub, endpoint: 'http://push.example.com/x' })).status).toBe(400);
  });

  it('nome do dispositivo', () => {
    expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit Version/18.0 Mobile Safari/604.1')).toBe('iPhone · Safari');
    expect(deviceName('Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36 Edg/130')).toBe('Windows · Edge');
  });

  describe('avisos automáticos', () => {
    const at = (iso: string) => { env.now.value = new Date(iso); };
    afterAll(() => { env.now.value = new Date(); });
    const DAY = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10); // amanhã: o dia só tem as vendas deste teste
    const hour = (h: number, m = 0) => at(new Date(Date.parse(`${DAY}T00:00:00-03:00`) + (h * 60 + m) * 60_000).toISOString());
    let balance = '80,00';
    let spend: string | null = '100.00';
    const metaAccount = async () => {
      const acc = await newAccount(env);
      await env.db.query('DELETE FROM push_subscriptions');
      await env.db.query(`UPDATE meta_connections SET status = 'expired'`);
      await env.db.query(`UPDATE organizations SET plan_status = 'exempt', timezone = 'America/Sao_Paulo' WHERE id = $1`, [acc.orgId]);
      await env.db.query(`INSERT INTO meta_connections(org_id, access_token_enc, selected_ad_account_id, ad_account_currency, status) VALUES ($1, $2, 'act_55', 'BRL', 'active')`, [acc.orgId, env.ctx.box.encrypt('TOK')]);
      env.fake.on(/me\/adaccounts/, () => json(200, { data: [{ account_id: '55', name: 'Loja Secreta', account_status: 1, currency: 'BRL', is_prepay_account: true, balance: '0', spend_cap: '0', amount_spent: '0', funding_source_details: { type: 20, display_string: `Saldo disponível (R$${balance} BRL)` } }] }));
      env.fake.on(/act_55\/insights/, () => (spend === null ? json(400, { error: { message: 'falhou', code: 100 } })
        : json(200, { data: [{ date_start: DAY, date_stop: DAY, spend, account_currency: 'BRL' }] })));
      const dev = fakeDevice('auto');
      await acc.client.post('/v1/push/subscriptions', dev.sub);
      pushService();
      captured.length = 0;
      const msgs = () => captured.filter((c) => c.url === dev.sub.endpoint).map((c) => { const m = dev.decrypt(c.body); return { ...m, title: m.title.replace(/\s/g, ' '), body: m.body.replace(/\s/g, ' ') }; });
      const sale = (id: string, minor: number) => env.db.query(`INSERT INTO payments(org_id, provider, transaction_id, status, amount_minor, currency, approved_at, created_at)
        VALUES ($1, 'checkout', $2, 'approved', $3, 'BRL', $4, $4)`, [acc.orgId, id, minor, `${DAY}T09:00:00-03:00`]);
      return { acc, msgs, sale };
    };

    it('12h e 22h: lucro, ROI e vendas, uma vez cada; prejuízo não ganha parabéns', async () => {
      spend = '100.00';
      const { msgs, sale } = await metaAccount();
      await sale('AUTO-1', 30000);
      hour(11, 45); await runDayReports(env.ctx);
      expect(msgs()).toHaveLength(0);
      hour(12); await runDayReports(env.ctx); await runDayReports(env.ctx);
      hour(12, 15); await runDayReports(env.ctx);
      expect(msgs()).toHaveLength(1);
      expect(msgs()[0]).toMatchObject({ type: 'report', url: '/', title: 'Lucro até agora: R$ 200,00 🚀', body: 'ROI 3,00 • 1 venda • Faturou R$ 300,00 • Gastou R$ 100,00' });
      // o gasto subiu depois: o aviso da noite busca o número novo, não o guardado
      spend = '450.00';
      await env.db.query(`UPDATE meta_insights_cache SET fetched_at = now() - interval '1 hour'`);
      hour(22); await runDayReports(env.ctx);
      expect(msgs()).toHaveLength(2);
      expect(msgs()[1].title).toBe('Hoje fechou com prejuízo de R$ 150,00');
      expect(msgs()[1].body).toContain('ROI 0,67');
      hour(22, 30); await runDayReports(env.ctx);
      expect(msgs()).toHaveLength(2);
    });

    it('Meta fora do ar: espera; às 22h30 envia sem inventar lucro', async () => {
      spend = null;
      const { msgs, sale } = await metaAccount();
      await sale('AUTO-2', 5000);
      hour(22); await runDayReports(env.ctx);
      expect(msgs()).toHaveLength(0);
      hour(22, 30); await runDayReports(env.ctx);
      expect(msgs()).toHaveLength(1);
      expect(msgs()[0].title).toBe('Hoje você faturou R$ 50,00 🎉');
      expect(msgs()[0].body).toContain('a Meta não informou o gasto');
    });

    it('desligado ou dia parado: não envia; só admin altera', async () => {
      spend = '0';
      const { acc, msgs, sale } = await metaAccount();
      hour(12); await runDayReports(env.ctx);
      expect(msgs()).toHaveLength(0);
      await sale('AUTO-3', 5000);
      expect((await acc.client.put('/v1/push/auto', { night: false })).data).toEqual({ midday: true, night: false, lowBalance: true, lowBalanceAt: 50 });
      hour(22); await runDayReports(env.ctx);
      expect(msgs()).toHaveLength(0);
      expect((await acc.client.put('/v1/push/auto', { lowBalanceAt: 0 })).status).toBe(400);
      await env.db.query(`UPDATE memberships SET role = 'viewer' WHERE org_id = $1`, [acc.orgId]);
      expect((await acc.client.put('/v1/push/auto', { night: true })).status).toBe(403);
    });

    it('saldo acabando: avisa uma vez, de novo só se zerar ou depois de recarregar', async () => {
      const { acc, msgs } = await metaAccount();
      const check = async (v: string) => { balance = v; await env.db.query('DELETE FROM meta_insights_cache'); await runBalanceCheck(env.ctx); return msgs().length; };
      const open = async () => (await env.db.query(`SELECT title FROM alerts WHERE org_id = $1 AND kind = 'ad_balance_low' AND resolved_at IS NULL`, [acc.orgId])).rowCount;
      expect(await check('80,00')).toBe(0);
      expect(await check('49,90')).toBe(1);
      expect(msgs()[0]).toMatchObject({ type: 'alert', url: '/campanhas', title: 'Saldo dos anúncios acabando: R$ 49,90 ⚠️' });
      expect(msgs()[0].body).toContain('Loja Secreta');
      expect(await open()).toBe(1);
      expect(await check('30,00')).toBe(1);
      expect(await check('0,00')).toBe(2);
      expect(msgs()[1].title).toBe('O saldo dos anúncios acabou');
      expect(await check('200,00')).toBe(2);
      expect(await open()).toBe(0);
      await acc.client.patch('/v1/auth/preferences', { hideNames: true });
      expect(await check('50,00')).toBe(3);
      expect(msgs()[2].body).not.toContain('Loja Secreta');
      await acc.client.put('/v1/push/auto', { lowBalance: false });
      expect(await open()).toBe(0);
      expect(await check('10,00')).toBe(3);
    });
  });
});
