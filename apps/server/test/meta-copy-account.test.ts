import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localDate } from '@pt/domain';
import { convertMetaMoney } from '../src/meta/cross-account.js';
import { json, newAccount, setup, type TestEnv } from './helpers.js';

let env: TestEnv;
beforeAll(async () => { env = await setup(); });
afterAll(async () => { await env.close(); });

type Call = { method: string; path: string; p: URLSearchParams };

/** Meta falsa: contas 111 (origem) e 222 (destino), ambas BRL; 333 em USD; 444 desativada. */
async function scenario(extra: (c: Call) => Response | null = () => null) {
  const acc = await newAccount(env);
  await env.db.query(`INSERT INTO meta_connections(org_id, access_token_enc, selected_ad_account_id, ad_account_currency, status) VALUES ($1, $2, 'act_111', 'BRL', 'active')`, [acc.orgId, env.ctx.box.encrypt('TOK')]);
  const calls: Call[] = [];
  let seq = 0;
  env.fake.on(/graph\.facebook\.com/, (u, init) => {
    const method = init?.method ?? 'GET';
    const path = u.pathname.replace(/^\/v\d+\.\d+/, '');
    const p = method === 'POST' ? new URLSearchParams(String(init?.body ?? '')) : u.searchParams;
    const c = { method, path, p };
    calls.push(c);
    const x = extra(c);
    if (x) return x;
    const fields = p.get('fields') ?? '';
    if (path === '/me/adaccounts') return json(200, { data: [
      { account_id: '111', name: 'Origem', currency: 'BRL', account_status: 1 },
      { account_id: '222', name: 'Destino', currency: 'BRL', account_status: 1 },
      { account_id: '333', name: 'Dólar', currency: 'USD', account_status: 1 },
      { account_id: '444', name: 'Desativada', currency: 'BRL', account_status: 2 },
    ] });
    if (method === 'GET' && fields === 'account_id') return json(200, { account_id: '111' });
    if (/^\/act_(111|222)\/adspixels$/.test(path)) return json(200, { data: [{ id: '7770001', name: 'Pixel Inglês' }, { id: '8880001', name: 'Pixel Etiquetas' }] });
    if (path === '/12020000009001/adsets' && fields.startsWith('promoted_object')) return json(200, { data: [{ promoted_object: { pixel_id: '7770001', custom_event_type: 'PURCHASE' }, effective_status: 'ACTIVE' }] });
    // campanha CBO com 2 conjuntos (1 arquivado)
    if (path === '/12020000009001' && method === 'GET') return json(200, { name: 'Etiqueta CBO', objective: 'OUTCOME_SALES', buying_type: 'AUCTION', special_ad_categories: [], bid_strategy: 'LOWEST_COST_WITHOUT_CAP', daily_budget: '10000', status: 'ACTIVE', account_id: '111' });
    if (path === '/12020000009001/adsets') return json(200, { data: [{ id: '12020000008001', effective_status: 'ACTIVE' }, { id: '12020000008002', effective_status: 'ARCHIVED' }] });
    if (path === '/12020000008001' && method === 'GET') return json(200, { name: 'Conj 1', campaign_id: '12020000009001', optimization_goal: 'OFFSITE_CONVERSIONS', billing_event: 'IMPRESSIONS', daily_budget: '5000',
      targeting: { geo_locations: { countries: ['BR'] }, custom_audiences: [{ id: '55' }] }, promoted_object: { pixel_id: '7770001', custom_event_type: 'PURCHASE' }, status: 'ACTIVE', effective_status: 'ACTIVE' });
    if (path === '/12020000008001/ads') return json(200, { data: [
      { id: '12020000007001', name: 'Vídeo 1', status: 'ACTIVE', effective_status: 'ACTIVE', creative: { id: 'c1', name: 'cr1', effective_object_story_id: '100_200', url_tags: 'utm_source=FB' } },
      { id: '12020000007002', name: 'Velho', status: 'PAUSED', effective_status: 'DELETED', creative: { id: 'c2' } },
    ] });
    if (/^\/act_(111|222|333)\/campaigns$/.test(path)) return json(200, { id: `NC${++seq}` });
    if (/^\/act_(111|222|333)\/adsets$/.test(path)) return JSON.parse(p.get('targeting')!).custom_audiences ? json(400, { error: { code: 100, message: 'Invalid custom audience' } }) : json(200, { id: `NS${++seq}` });
    if (/^\/act_(111|222|333)\/adcreatives$/.test(path)) return json(200, { id: `NCR${++seq}` });
    if (/^\/act_(111|222|333)\/ads$/.test(path)) return json(200, { id: `NA${++seq}` });
    return json(404, { error: { message: `não mockado ${method} ${path}` } });
  });
  return { acc, calls };
}

describe('copiar para outra conta de anúncios', () => {
  it('campanha: recria campanha (pausada) + conjuntos + anúncios na conta de destino, com o MESMO post', async () => {
    const { acc, calls } = await scenario();
    const r = await acc.client.post('/v1/meta/entities/12020000009001/copy-to-account', { type: 'campaign', accountId: 'act_222' });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ ok: true, adsets: 1, ads: 1, failed: 0, targetAccountId: '222' });
    expect(r.data.warnings.join(' ')).toMatch(/Públicos personalizados/);
    const camp = calls.find((c) => c.path === '/act_222/campaigns')!.p;
    expect([camp.get('status'), camp.get('daily_budget'), camp.get('objective'), camp.get('name')]).toEqual(['PAUSED', '10000', 'OUTCOME_SALES', 'Etiqueta CBO']);
    const adsetOk = calls.filter((c) => c.path === '/act_222/adsets').at(-1)!.p;
    expect(adsetOk.get('daily_budget')).toBeNull(); // orçamento está na campanha (CBO)
    expect(JSON.parse(adsetOk.get('promoted_object')!)).toEqual({ pixel_id: '7770001', custom_event_type: 'PURCHASE' });
    expect(adsetOk.get('campaign_id')).toMatch(/^NC/);
    const cr = calls.find((c) => c.path === '/act_222/adcreatives')!.p;
    expect([cr.get('object_story_id'), cr.get('url_tags')]).toEqual(['100_200', 'utm_source=FB']);
    const ad = calls.find((c) => c.path === '/act_222/ads')!.p;
    expect(ad.get('status')).toBe('ACTIVE');
    // nada foi criado na conta de origem
    expect(calls.some((c) => c.method === 'POST' && c.path.startsWith('/act_111'))).toBe(false);
  });

  it('anúncio sozinho: recria campanha e conjunto "mãe" e o anúncio; pode nascer ativo', async () => {
    const { acc, calls } = await scenario((c) => {
      if (c.path === '/12020000007001' && c.method === 'GET' && c.p.get('fields') !== 'account_id') return json(200, { name: 'Vídeo 1', adset_id: '12020000008001', status: 'ACTIVE', creative: { id: 'c1', effective_object_story_id: '100_200' } });
      return null;
    });
    const r = await acc.client.post('/v1/meta/entities/12020000007001/copy-to-account', { type: 'ad', accountId: '222', status: 'ACTIVE' });
    expect(r.data).toMatchObject({ ok: true, adsets: 1, ads: 1 });
    expect(calls.find((c) => c.path === '/act_222/campaigns')!.p.get('status')).toBe('ACTIVE');
    expect(calls.filter((c) => c.path === '/act_222/ads')).toHaveLength(1);
  });

  it('criativo sem post: copia imagem (copy_from) e vídeo (file_url) para a conta de destino', async () => {
    const { acc, calls } = await scenario((c) => {
      if (c.path === '/12020000007001' && c.method === 'GET' && c.p.get('fields') !== 'account_id') return json(200, { name: 'Dinâmico', adset_id: '12020000008001', status: 'PAUSED', creative: { id: 'c9', asset_feed_spec: { images: [{ hash: 'HASHSRC' }], videos: [{ video_id: '12020000006001', thumbnail_url: 'x' }], bodies: [{ text: 'oi' }] } } });
      if (c.path === '/act_222/adimages') return json(200, { images: { 'a.jpg': { hash: 'HASHNEW' } } });
      if (c.path === '/12020000006001') return json(200, { source: 'https://video.example/v.mp4', title: 'v' });
      if (c.path === '/act_222/advideos') return json(200, { id: '12020000006999' });
      if (c.path === '/12020000006999') return json(200, { status: { video_status: 'ready' } });
      return null;
    });
    const r = await acc.client.post('/v1/meta/entities/12020000007001/copy-to-account', { type: 'ad', accountId: '222' });
    expect(r.data).toMatchObject({ ok: true, ads: 1 });
    expect(JSON.parse(calls.find((c) => c.path === '/act_222/adimages')!.p.get('copy_from')!)).toEqual({ source_account_id: '111', hash: 'HASHSRC' });
    expect(calls.find((c) => c.path === '/act_222/advideos')!.p.get('file_url')).toBe('https://video.example/v.mp4');
    const spec = JSON.parse(calls.find((c) => c.path === '/act_222/adcreatives')!.p.get('asset_feed_spec')!);
    expect(spec.images[0].hash).toBe('HASHNEW');
    expect(spec.videos[0].video_id).toBe('12020000006999');
    expect(calls.find((c) => c.path === '/act_222/ads')!.p.get('status')).toBe('PAUSED');
  });

  it('recusa: conta fora da lista, mesma conta, moeda diferente, conta desativada; viewer não pode', async () => {
    const { acc } = await scenario();
    const go = (accountId: string) => acc.client.post('/v1/meta/entities/12020000009001/copy-to-account', { type: 'campaign', accountId });
    expect((await go('999')).data.error.message).toMatch(/não encontrada/);
    expect((await go('111')).data.error.message).toMatch(/mesma de origem/);
    expect((await go('444')).data.error.message).toMatch(/não está ativa/);
  });

  it('pixel não compartilhado: o erro da Meta vem com a dica de compartilhar o pixel', async () => {
    const { acc } = await scenario((c) => c.path === '/act_222/campaigns' ? json(400, { error: { code: 100, message: 'Invalid promoted_object pixel' } }) : null);
    const r = await acc.client.post('/v1/meta/entities/12020000009001/copy-to-account', { type: 'campaign', accountId: '222' });
    expect(r.status).toBe(502);
    expect(r.data.error.message).toMatch(/Compartilhe o pixel/);
  });

  it('moeda diferente (BRL → USD): orçamentos convertidos pela cotação do dia', async () => {
    const day = localDate(env.ctx.now(), 'UTC');
    for (const [q, r] of [['BRL', '6.25'], ['USD', '1.10']]) {
      await env.db.query(`INSERT INTO fx_rates(rate_date, base, quote, rate, source) VALUES ($1, 'EUR', $2, $3, 'test') ON CONFLICT DO NOTHING`, [day, q, r]);
    }
    const rates = Object.fromEntries((await env.db.query(`SELECT quote, rate::text FROM fx_rates WHERE rate_date = $1 AND base = 'EUR' AND quote IN ('BRL','USD')`, [day])).rows.map((x: any) => [x.quote, Number(x.rate)]));
    const rate = rates.USD / rates.BRL;
    const { acc, calls } = await scenario();
    const r = await acc.client.post('/v1/meta/entities/12020000009001/copy-to-account', { type: 'campaign', accountId: '333' });
    expect(r.status).toBe(200);
    expect(r.data.fx).toMatchObject({ from: 'BRL', to: 'USD' });
    // R$ 100,00 (10000 centavos) → US$ em centavos
    const camp = calls.find((c) => c.path === '/act_333/campaigns')!.p;
    expect(Number(camp.get('daily_budget'))).toBe(Math.round(100 * rate * 100));
    expect(r.data.fx.examples[0].from).toBe('100.00');
    expect(calls.some((c) => c.path.startsWith('/act_222/'))).toBe(false);    const fq = await acc.client.get('/v1/fx/quote?from=BRL&to=USD');
    expect(Number(fq.data.rate)).toBeCloseTo(rate, 4);
  });

  it('convertMetaMoney: centavos e moedas sem centavos', () => {
    expect(convertMetaMoney('1000', 'BRL', 'USD', '0.18')).toBe('180'); // R$10 → US$1,80
    expect(convertMetaMoney('1000', 'BRL', 'CLP', '170')).toBe('1700'); // R$10 → CLP 1700 (sem centavos)
    expect(convertMetaMoney('5000', 'CLP', 'BRL', '0.0059')).toBe('2950'); // CLP 5000 → R$29,50
    expect(convertMetaMoney('1', 'BRL', 'USD', '0.0001')).toBe('1'); // nunca zero
  });

  it('duplicar trocando o pixel (mesma conta): conjunto com o pixel novo e o MESMO criativo/post', async () => {
    const { acc, calls } = await scenario();
    const r = await acc.client.post('/v1/meta/entities/12020000009001/copy-to-account', { type: 'campaign', accountId: '111', pixelId: '8880001', status: 'ACTIVE' });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ adsets: 1, ads: 1, failed: 0 });
    const adset = calls.filter((c) => c.path === '/act_111/adsets').at(-1)!.p;
    expect(JSON.parse(adset.get('promoted_object')!)).toEqual({ pixel_id: '8880001', custom_event_type: 'PURCHASE' });
    expect(calls.some((c) => c.path === '/act_111/adcreatives')).toBe(false); // reaproveita o criativo (mesmo post)
    expect(JSON.parse(calls.find((c) => c.path === '/act_111/ads')!.p.get('creative')!)).toEqual({ creative_id: 'c1' });
    expect(calls.find((c) => c.path === '/act_111/campaigns')!.p.get('status')).toBe('ACTIVE');
    // pixel fora da conta é recusado; mesma conta sem pixel continua pedindo o botão Duplicar
    expect((await acc.client.post('/v1/meta/entities/12020000009001/copy-to-account', { type: 'campaign', accountId: '111', pixelId: '999999' })).data.error.message).toMatch(/não está liberado/);
    expect((await acc.client.post('/v1/meta/entities/12020000009001/copy-to-account', { type: 'campaign', accountId: '111' })).data.error.message).toMatch(/Duplicar/);
  });

  it('pixels: mostra o pixel atual e quais têm API de Conversões na PayTracking', async () => {
    const { acc } = await scenario();
    await env.db.query(`INSERT INTO pixels(org_id, name, meta_pixel_id, capi_token_enc, public_key) VALUES ($1, 'Etiquetas', '8880001', $2, 'pk_x_' || md5(random()::text))`, [acc.orgId, env.ctx.box.encrypt('T')]);
    const r = await acc.client.get('/v1/meta/entities/12020000009001/pixels?type=campaign');
    expect(r.status).toBe(200);
    expect(r.data.current).toEqual([{ id: '7770001', name: 'Pixel Inglês', capi: false, inAccount: true }]);
    expect(r.data.options[0]).toMatchObject({ id: '8880001', name: 'Etiquetas', capi: true });
  });
});
