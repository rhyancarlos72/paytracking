import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { warmCampaigns } from '../src/meta/warm.js';
import { json, newAccount, setup, type TestEnv } from './helpers.js';

let env: TestEnv;
beforeAll(async () => { env = await setup(); });
afterAll(async () => { await env.close(); });
beforeEach(() => env.fake.reset());

const connect = async () => {
  const acc = await newAccount(env);
  await env.db.query(`INSERT INTO meta_connections(org_id, access_token_enc, selected_ad_account_id, ad_account_currency, status) VALUES ($1, $2, 'act_9', 'BRL', 'active')`, [acc.orgId, env.ctx.box.encrypt('TOK')]);
  return acc;
};
const meta = (delay: number) => {
  const seen = { calls: 0, now: 0, max: 0 };
  const h = (rows: unknown[]) => async () => {
    seen.calls++; seen.now++; seen.max = Math.max(seen.max, seen.now);
    await new Promise((r) => setTimeout(r, delay));
    seen.now--;
    return json(200, { data: rows });
  };
  env.fake.on(/act_9\/campaigns/, h([{ id: '100001', name: 'Camp', status: 'ACTIVE', effective_status: 'ACTIVE' }]));
  env.fake.on(/act_9\/adsets/, h([{ id: '200001', name: 'Conj', campaign_id: '100001', status: 'ACTIVE', effective_status: 'ACTIVE' }]));
  return seen;
};

describe('velocidade de Campanhas', () => {
  it('sem nada guardado, pede campanhas e conjuntos à Meta ao mesmo tempo', async () => {
    const acc = await connect();
    const seen = meta(150);
    const r = await acc.client.get('/v1/meta/campaigns?preset=today');
    expect(r.data).toMatchObject({ connected: true, ageSec: 0, rows: [{ id: '100001' }] });
    expect(seen).toMatchObject({ calls: 2, max: 2 });
  });

  it('lista de hoje preparada antes: abre sem esperar a Meta; informa quando a cópia é antiga', async () => {
    await env.db.query('DELETE FROM meta_connections');
    const acc = await connect();
    const idle = await connect(); // parou de usar: não gasta consulta à Meta
    await env.db.query(`UPDATE users SET last_active_at = now() - interval '10 days' WHERE id IN (SELECT user_id FROM memberships WHERE org_id = $1)`, [idle.orgId]);
    await env.db.query(`UPDATE users SET last_active_at = now() WHERE id IN (SELECT user_id FROM memberships WHERE org_id = $1)`, [acc.orgId]);
    const seen = meta(1);
    expect(await warmCampaigns(env.ctx)).toBe(1);
    expect(seen.calls).toBe(2);
    expect((await acc.client.get('/v1/meta/campaigns?preset=today')).data.rows).toHaveLength(1);
    expect(seen.calls).toBe(2);
    await env.db.query(`UPDATE meta_insights_cache SET fetched_at = now() - interval '20 minutes'`);
    expect((await acc.client.get('/v1/meta/campaigns?preset=today')).data.ageSec).toBeGreaterThan(1000);
  });

  it('período novo: aproveita a lista guardada, pede só os números e depois confere com a busca completa', async () => {
    await env.db.query('DELETE FROM meta_connections');
    const acc = await connect();
    const seen = meta(1);
    await acc.client.get('/v1/meta/campaigns?preset=today');
    env.fake.reset();
    const full = meta(400);
    const asked: string[] = [];
    env.fake.on(/act_9\/insights/, (u) => {
      const level = u.searchParams.get('level')!; asked.push(level);
      return json(200, { data: [{ [`${level}_id`]: level === 'campaign' ? '100001' : '200001', spend: '12.50', account_currency: 'BRL' }] });
    });
    const t = Date.now();
    const r = await acc.client.get('/v1/meta/campaigns?preset=last_7d');
    expect(r.status).toBe(200);
    expect(Date.now() - t).toBeLessThan(390);
    expect(asked.sort()).toEqual(['adset', 'campaign']);
    expect(r.data.rows[0]).toMatchObject({ id: '100001', name: 'Camp' });
    expect(JSON.stringify(r.data.rows[0])).toContain('1250');
    expect(r.data.ageSec).toBeGreaterThan(3000);
    await new Promise((x) => setTimeout(x, 700));
    expect(full.calls).toBe(2);
    expect((await acc.client.get('/v1/meta/campaigns?preset=last_7d')).data.ageSec).toBeLessThan(5);
    expect(seen.calls).toBe(2);
  });

  it('início rápido recusado pela Meta: segue pela busca completa', async () => {
    await env.db.query('DELETE FROM meta_connections');
    const acc = await connect();
    meta(1);
    await acc.client.get('/v1/meta/campaigns?preset=today');
    env.fake.on(/act_9\/insights/, () => json(400, { error: { message: 'não', code: 100 } }));
    expect((await acc.client.get('/v1/meta/campaigns?preset=last_7d')).data).toMatchObject({ connected: true, ageSec: 0, rows: [{ id: '100001' }] });
  });
});
