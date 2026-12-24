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
});
