import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { json, newAccount, setup, type TestEnv } from './helpers.js';

let env: TestEnv;
beforeAll(async () => { env = await setup(); });
afterAll(async () => { await env.close(); });
beforeEach(() => env.fake.reset());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ID = '120000000000777';
async function connected() {
  const acc = await newAccount(env);
  await env.db.query(`INSERT INTO meta_connections(org_id, access_token_enc, selected_ad_account_id, ad_account_currency, status) VALUES ($1, $2, 'act_77', 'BRL', 'active')`, [acc.orgId, env.ctx.box.encrypt('TOK')]);
  return acc;
}
const list = (budget: string, status = 'ACTIVE') => ({ data: [{ id: ID, name: 'Black', status, effective_status: status, daily_budget: budget, insights: { data: [{ spend: '10.00', impressions: '1', clicks: '1' }] } }] });
const row = (r: any) => r.data.rows.find((x: any) => x.id === ID);

describe('campanhas: orçamento e pausar/ativar aparecem na hora', () => {
  it('novo orçamento aparece na hora, mesmo com a Meta lenta e ainda devolvendo o valor antigo', async () => {
    const acc = await connected();
    env.fake.on(/act_77\/campaigns/, () => json(200, list('5000')));
    env.fake.on(/act_77\/adsets/, () => json(200, { data: [] }));
    env.fake.on(new RegExp(`/${ID}(\\?|$)`), () => json(200, { success: true }));
    expect(row(await acc.client.get('/v1/meta/campaigns?preset=today')).budget.amountMinor).toBe('5000');

    // a Meta fica lenta e ainda não reflete a mudança (leitura atrasada)
    env.fake.reset();
    env.fake.on(/act_77\/campaigns/, async () => { await sleep(1500); return json(200, list('5000')); });
    env.fake.on(/act_77\/adsets/, async () => { await sleep(1500); return json(200, { data: [] }); });
    env.fake.on(new RegExp(`/${ID}(\\?|$)`), () => json(200, { success: true }));
    // uma atualização em segundo plano JÁ em andamento (vai trazer o valor antigo)
    await env.db.query(`UPDATE meta_insights_cache SET fetched_at = now() - interval '1 hour' WHERE org_id = $1`, [acc.orgId]);
    await acc.client.get('/v1/meta/campaigns?preset=today');

    const up = await acc.client.post(`/v1/meta/entities/${ID}/budget`, { type: 'daily', amount: '80,00' });
    expect(up.status).toBe(200);
    const t0 = Date.now();
    const after = await acc.client.get('/v1/meta/campaigns?preset=today');
    expect(Date.now() - t0).toBeLessThan(800); // não espera a Meta
    expect(row(after).budget.amountMinor).toBe('8000');

    // a busca antiga termina e a Meta ainda devolve 50,00: o valor novo continua valendo
    await sleep(1800);
    expect(row(await acc.client.get('/v1/meta/campaigns?preset=today')).budget.amountMinor).toBe('8000');
  });

  it('pausar aparece na hora e a Meta confirmando não muda nada', async () => {
    const acc = await connected();
    env.fake.on(/act_77\/campaigns/, () => json(200, list('5000')));
    env.fake.on(/act_77\/adsets/, () => json(200, { data: [] }));
    env.fake.on(new RegExp(`/${ID}(\\?|$)`), () => json(200, { success: true }));
    expect(row(await acc.client.get('/v1/meta/campaigns?preset=today')).status).toBe('ACTIVE');
    expect((await acc.client.post(`/v1/meta/entities/${ID}/status`, { status: 'PAUSED' })).status).toBe(200);
    const r = row(await acc.client.get('/v1/meta/campaigns?preset=today'));
    expect(r.status).toBe('PAUSED');
    expect(r.effectiveStatus).toBe('PAUSED');
    // a Meta confirma: a próxima leitura dela já vem pausada
    env.fake.reset();
    env.fake.on(/act_77\/campaigns/, () => json(200, list('5000', 'PAUSED')));
    env.fake.on(/act_77\/adsets/, () => json(200, { data: [] }));
    await env.db.query(`UPDATE meta_insights_cache SET fetched_at = now() - interval '1 day' WHERE org_id = $1`, [acc.orgId]);
    expect(row(await acc.client.get('/v1/meta/campaigns?preset=today')).status).toBe('PAUSED');
  });
});

describe('anúncios: ativar aparece na hora (o nível Anúncios ficava "Pausado")', () => {
  const AD = '120220000000777';
  const ads = (status: string, effective = status) => ({ data: [{ id: AD, name: 'Vídeo 1', status, effective_status: effective, adset_id: '120210000000777', adset: { name: 'Canecas 4' }, campaign_id: ID, campaign: { name: 'Canecas' }, insights: { data: [{ spend: '1.00', impressions: '1', clicks: '1' }] } }] });
  const adRow = (r: any) => r.data.rows.find((x: any) => x.id === AD);

  it('continua ativo mesmo com a Meta ainda devolvendo pausado, e mostra quando o conjunto acima está pausado', async () => {
    const acc = await connected();
    env.fake.on(/act_77\/ads/, () => json(200, ads('PAUSED')));
    env.fake.on(new RegExp(`/${AD}(\\?|$)`), () => json(200, { success: true }));
    const url = `/v1/meta/campaigns?preset=today&level=ad&campaignIds=${ID}`;
    expect(adRow(await acc.client.get(url)).status).toBe('PAUSED');
    expect((await acc.client.post(`/v1/meta/entities/${AD}/status`, { status: 'ACTIVE' })).status).toBe(200);
    expect(adRow(await acc.client.get(url)).status).toBe('ACTIVE');
    // leitura atrasada da Meta (ainda pausado) ao vencer o cache: continua ativo
    await env.db.query(`UPDATE meta_insights_cache SET fetched_at = now() - interval '1 day' WHERE org_id = $1`, [acc.orgId]);
    expect(adRow(await acc.client.get(url)).status).toBe('ACTIVE');
    // a Meta confirma: anúncio ligado, mas o conjunto está pausado
    env.fake.reset();
    env.fake.on(/act_77\/ads/, () => json(200, ads('ACTIVE', 'ADSET_PAUSED')));
    await env.db.query(`UPDATE meta_insights_cache SET fetched_at = now() - interval '1 day' WHERE org_id = $1`, [acc.orgId]);
    const r = adRow(await acc.client.get(`${url}&fresh=1`));
    expect(r.status).toBe('ACTIVE');
    expect(r.effectiveStatus).toBe('ADSET_PAUSED');
  });
});
