import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accountFunds } from '../src/meta/service.js';
import { json, newAccount, setup, type TestEnv } from './helpers.js';

let env: TestEnv;
beforeAll(async () => { env = await setup(); });
afterAll(async () => { await env.close(); });
beforeEach(() => env.fake.reset());

const pre = (display_string: string, extra = {}) => accountFunds({ currency: 'BRL', is_prepay_account: true, balance: '0', spend_cap: '0', amount_spent: '5000', funding_source_details: { type: 20, display_string }, ...extra });

describe('saldo da conta de anúncios', () => {
  it('pré-paga: lê o saldo em português e em inglês', () => {
    expect(pre('Saldo disponível (R$1.234,56 BRL)')).toEqual({ prepaid: true, balanceMinor: '123456', capLeftMinor: null, owedMinor: null });
    expect(pre('Saldo disponível (R$\u00a087,30 BRL)')?.balanceMinor).toBe('8730');
    expect(pre('Available Balance (R$1,234.56 BRL)')?.balanceMinor).toBe('123456');
    expect(pre('Saldo disponível (R$0,00 BRL)')?.balanceMinor).toBe('0');
  });
  it('pré-paga sem o valor: não inventa saldo (nem usa o final do cartão)', () => {
    expect(pre('')?.balanceMinor).toBeNull();
    expect(pre('Visa *4321', { funding_source_details: { type: 1, display_string: 'Visa *4321' } })?.balanceMinor).toBeNull();
  });
  it('cartão: o valor em aberto é "a pagar", nunca saldo; limite restante quando há limite', () => {
    const card = { currency: 'BRL', is_prepay_account: false, balance: '15000', amount_spent: '80000', funding_source_details: { type: 1, display_string: 'Visa *4321' } };
    expect(accountFunds({ ...card, spend_cap: '0' })).toEqual({ prepaid: false, balanceMinor: null, capLeftMinor: null, owedMinor: '15000' });
    expect(accountFunds({ ...card, spend_cap: '100000' })?.capLeftMinor).toBe('20000');
    expect(accountFunds({ ...card, spend_cap: '70000' })?.capLeftMinor).toBe('0');
  });
  it('sem permissão para a cobrança: as contas continuam aparecendo, sem saldo', async () => {
    const acc = await newAccount(env);
    await env.db.query(`INSERT INTO meta_connections(org_id, access_token_enc, selected_ad_account_id, ad_account_currency, status) VALUES ($1, $2, 'act_55', 'BRL', 'active')`, [acc.orgId, env.ctx.box.encrypt('TOK')]);
    env.fake.on(/me\/adaccounts/, (u) => (u.searchParams.get('fields')!.includes('funding_source')
      ? json(400, { error: { message: 'sem permissão', code: 100 } })
      : json(200, { data: [{ account_id: '55', name: 'Loja', account_status: 1, currency: 'BRL' }] })));
    const r = await acc.client.get('/v1/meta/ad-accounts');
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ selected: 'act_55', accounts: [{ id: 'act_55', name: 'Loja', funds: null }] });
  });
});
