import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newAccount, newPixel, setup, type TestEnv } from './helpers.js';

let env: TestEnv;
beforeAll(async () => { env = await setup(); });
afterAll(async () => { await env.close(); });
const collect = (key: string, body: object) => env.app.inject({
  method: 'POST', url: `/v1/collect?k=${key}`, payload: JSON.stringify(body),
  headers: { 'content-type': 'text/plain', 'user-agent': 'Mozilla/5.0 (iPhone) Inscrito', 'x-forwarded-for': '189.40.1.2' },
});
const outbox = async (pixelId: string) => (await env.db.query(
  `SELECT event_name, event_id, payload FROM capi_outbox WHERE pixel_id = $1 AND event_name = 'CompleteRegistration'`, [pixelId])).rows;

describe('CompleteRegistration copiado do fbq da página', () => {
  it('só vai à Meta nos pixels que ligaram a cópia, com o mesmo event_id e os dados do inscrito', async () => {
    const acc = await newAccount(env);
    const off = await newPixel(acc.client, { metaPixelId: '1111111111' });
    const on = await newPixel(acc.client, { metaPixelId: '2222222222' });
    await env.db.query(`UPDATE pixels SET mirror_events = '{CompleteRegistration}' WHERE id = $1`, [on.id]);
    const body = { event: 'complete_registration', event_id: 'reg-1', email: 'Ana@Exemplo.com', phone: '11988887777', fbp: 'fb.1.1700000000000.123456789', event_source_url: 'https://site.com/inscricao' };

    const r1 = await collect(off.publicKey, body);
    expect(r1.json()).toMatchObject({ ignored: true, reason: 'mirror_off' });
    expect(await outbox(off.id)).toHaveLength(0);

    expect((await collect(on.publicKey, body)).statusCode).toBe(200);
    const rows = await outbox(on.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].event_id).toBe('reg-1');
    expect(Object.keys(rows[0].payload.user_data)).toEqual(expect.arrayContaining(['em', 'ph', 'fbp', 'client_ip_address', 'client_user_agent', 'country']));
    expect(rows[0].payload.event_source_url).toBe('https://site.com/inscricao');
    // mesmo evento de novo (recarregou a página): não duplica
    await collect(on.publicKey, body);
    expect(await outbox(on.id)).toHaveLength(1);
  });

  it('um webhook de checkout com esse nome não vira venda nem evento', async () => {
    const { mapEventName, mapMirrorEvent } = await import('@pt/domain');
    expect(mapEventName('complete_registration')).toBeNull();
    expect(mapMirrorEvent('CompleteRegistration')).toBe('CompleteRegistration');
    expect(mapMirrorEvent('complete-registration')).toBe('CompleteRegistration');
  });
});
