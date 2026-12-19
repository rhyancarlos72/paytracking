import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_URL, newAccount, newIntegration, newPixel, setup, type TestEnv } from './helpers.js';

let env: TestEnv;
beforeAll(async () => { env = await setup(); });
afterAll(async () => { await env.close(); });

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  env.app.inject({ method: 'POST', url: url.replace(API_URL, ''), payload: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
const visit = (key: string, xid: string) => env.app.inject({
  method: 'POST', url: `/v1/collect?k=${key}`,
  payload: JSON.stringify({ event: 'checkout', event_id: `ic-${xid}`, external_id: xid, fbp: 'fb.1.1793370000000.123456', event_source_url: 'https://loja.com/oferta' }),
  headers: { 'content-type': 'text/plain', 'user-agent': 'Mozilla/5.0 Comprador', 'x-forwarded-for': '189.1.2.3' },
});
const hotmart = (tx: string, xcod: string) => ({
  id: `evt-${tx}`, event: 'PURCHASE_APPROVED',
  data: {
    buyer: { email: `${tx.toLowerCase()}@cliente.com` }, product: { id: 88 },
    purchase: { transaction: tx, status: 'APPROVED', approved_date: Date.now() - 1000, price: { value: 19.9, currency_value: 'BRL' }, origin: { xcod, sck: xcod } },
  },
});
const pixelOf = async (tx: string) => (await env.db.query('SELECT pixel_id FROM payments WHERE transaction_id = $1', [tx])).rows[0]?.pixel_id;

describe('mesmo produto em vários pixels', () => {
  it('cadastro aceita o mesmo ID de produto em dois pixels', async () => {
    const acc = await newAccount(env);
    const a = await newPixel(acc.client, { name: 'Etiquetas BR', productIds: ['88'] });
    const b = await newPixel(acc.client, { name: 'Etiquetas Inglês', productIds: ['88', '99'] });
    expect(a.productIds).toEqual(['88']);
    expect(b.productIds).toEqual(['88', '99']);
    // editar um não tira o produto do outro
    const r = await acc.client.get('/v1/pixels');
    expect(r.data.pixels.map((p: any) => p.productIds.includes('88'))).toEqual([true, true]);
  });

  it('a venda vai para o pixel da página que o comprador visitou; sem visita, para o primeiro', async () => {
    const acc = await newAccount(env);
    const a = await newPixel(acc.client, { name: 'A', productIds: ['88'] });
    const b = await newPixel(acc.client, { name: 'B', productIds: ['88'] });
    const integ = await newIntegration(acc.client, 'hotmart', { secret: 'HOTTOK' });
    expect((await visit(b.publicKey, 'xid-viu-b')).statusCode).toBeLessThan(300);
    await post(integ.webhookUrl, hotmart('HPB0001', 'external_id=xid-viu-b'), { 'x-hotmart-hottok': 'HOTTOK' });
    expect(await pixelOf('HPB0001')).toBe(b.id);
    expect((await visit(a.publicKey, 'xid-viu-a')).statusCode).toBeLessThan(300);
    await post(integ.webhookUrl, hotmart('HPA0001', 'external_id=xid-viu-a'), { 'x-hotmart-hottok': 'HOTTOK' });
    expect(await pixelOf('HPA0001')).toBe(a.id);
    await post(integ.webhookUrl, hotmart('HPX0001', 'external_id=xid-desconhecido'), { 'x-hotmart-hottok': 'HOTTOK' });
    expect(await pixelOf('HPX0001')).toBe(a.id);
  });

  it('pixel-config com a chave do pixel escolhe o próprio pixel', async () => {
    const acc = await newAccount(env);
    await newPixel(acc.client, { name: 'A', productIds: ['P-SH'] });
    const b = await newPixel(acc.client, { name: 'B', productIds: ['P-SH'], metaPixelId: '222333444555' });
    const r = await env.app.inject({ method: 'GET', url: `/v1/pixel-config?produto_id=P-SH&key=${b.publicKey}` });
    expect(r.statusCode).toBe(200);
    expect(r.json().public_key).toBe(b.publicKey);
  });
});
