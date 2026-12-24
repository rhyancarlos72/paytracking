import type { FastifyInstance } from 'fastify';
import { isPlatformAdminEmail } from '../auth/service.js';
import { REVIEW_SCOPES, runReviewCalls, saveReviewResult } from './app-review.js';
import { z } from 'zod';
import { localDate, matchUtmToRow, parseAmount, PERIOD_PRESETS, reportWindow, currencyExponent, type PeriodPreset } from '@pt/domain';
import type { Ctx } from '../context.js';
import { randomToken } from '../lib/crypto.js';
import { AppError, badRequest } from '../lib/errors.js';
import { jsonSafe, parse, requireRole } from '../lib/http.js';
import { audit } from '../orgs/routes.js';
import { FxTable } from '../fx/service.js';
import { resolveAlert } from '../capi/outbox.js';
import { exchangeCode, MetaApiError, MetaClient, metaAuthUrl, metaRedirectUri, normalizeAccountId } from './client.js';
import { CrossAccountCopier, crossAccountHint, type CopyResult, type MoneyConverter } from './cross-account.js';
import { accountFunds, adAccounts, entities, getConnection, handleMetaError, invalidateCache, invalidateEntities, metaMoneyToMinor, patchEntity } from './service.js';

export const periodQuery = z.object({
  preset: z.enum(PERIOD_PRESETS as unknown as [PeriodPreset, ...PeriodPreset[]]).default('today'),
  since: z.string().optional(),
  until: z.string().optional(),
});

function metaError(e: unknown): never {
  if (e instanceof MetaApiError) {
    if (e.isTokenError) throw new AppError(409, 'meta_token_expired', 'A conexão com o Facebook Ads expirou ou foi revogada. Reconecte a conta.');
    if (e.isRateLimit) throw new AppError(429, 'meta_rate_limited', 'Limite de chamadas da Meta atingido. Tente novamente em alguns minutos.');
    if (e.isPermission) throw new AppError(403, 'meta_permission', `A Meta recusou a operação por permissão: ${e.message}. Reconecte concedendo "ads_management".`);
    throw new AppError(502, 'meta_error', `Erro da Meta: ${e.message}`);
  }
  throw e;
}

/** Desempate entre cópias com o mesmo nome: ativa primeiro, depois a que mais gastou no período. */
function rankOf(r: { effectiveStatus?: string; status?: string; spend?: string }): number {
  const active = (r.effectiveStatus || r.status || '').toUpperCase() === 'ACTIVE' ? 1e12 : 0;
  return active + (Number.parseFloat(r.spend ?? '0') || 0);
}

export function metaRoutes(app: FastifyInstance, ctx: Ctx) {
  const configured = () => !!ctx.config.META_APP_ID && !!ctx.config.META_APP_SECRET;

  app.get('/v1/meta/status', async (req) => {
    const a = requireRole(req, 'viewer');
    const r = await ctx.db.query(
      'SELECT selected_ad_account_id, ad_account_currency, status, token_expires_at, scopes, last_error, updated_at FROM meta_connections WHERE org_id = $1',
      [a.org.id],
    );
    return {
      appConfigured: configured(),
      loginMode: ctx.config.META_LOGIN_CONFIG_ID ? 'business_login' : 'classic',
      redirectUri: metaRedirectUri(ctx),
      graphVersion: ctx.config.META_GRAPH_VERSION,
      connection: r.rows[0] ?? null,
    };
  });

  app.post('/v1/meta/connect', async (req) => {
    const a = requireRole(req, 'admin');
    if (!configured()) throw badRequest('META_APP_ID e META_APP_SECRET não estão configurados no servidor.');
    const state = randomToken(24);
    await ctx.db.query(`INSERT INTO oauth_states(state, org_id, user_id, expires_at) VALUES ($1, $2, $3, now() + interval '10 minutes')`, [state, a.org.id, a.user.id]);
    // admin da plataforma: pede também as permissões de Página, para as chamadas de teste da revisão do app
    return { url: metaAuthUrl(ctx, state, a.user.isPlatformAdmin ? REVIEW_SCOPES : []) };
  });

  /** Callback OAuth: o state é de uso único, expira em 10 min e é amarrado à organização (cenário 11). */
  app.get('/v1/meta/callback', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const back = (params: Record<string, string>) => reply.redirect(`${ctx.config.APP_URL}/integracoes/meta?${new URLSearchParams(params)}`);
    const st = await ctx.db.query('DELETE FROM oauth_states WHERE state = $1 AND expires_at > now() RETURNING org_id, user_id', [q.state ?? '']);
    const row = st.rows[0];
    if (!row) return back({ error: 'Falha de validação do OAuth (state inválido ou expirado). Tente novamente.' });
    if (req.auth && req.auth.user.id !== row.user_id) return back({ error: 'Sessão diferente da que iniciou a conexão.' });
    if (q.error || !q.code) return back({ error: `Conexão cancelada: ${q.error_description ?? q.error ?? 'sem código'}` });
    try {
      const tok = await exchangeCode(ctx, q.code);
      const client = new MetaClient(ctx, tok.token);
      const scopes = await client.permissions().catch(() => [] as string[]);
      await ctx.db.query(
        `INSERT INTO meta_connections(org_id, connected_by, access_token_enc, token_expires_at, scopes, status)
         VALUES ($1, $2, $3, $4, $5, 'active')
         ON CONFLICT (org_id) DO UPDATE SET connected_by = EXCLUDED.connected_by, access_token_enc = EXCLUDED.access_token_enc,
           token_expires_at = EXCLUDED.token_expires_at, scopes = EXCLUDED.scopes, status = 'active', last_error = NULL, updated_at = now()`,
        [row.org_id, row.user_id, ctx.box.encrypt(tok.token), tok.expiresAt, scopes],
      );
      await invalidateCache(ctx, row.org_id);
      await resolveAlert(ctx.db, row.org_id, 'meta_token');
      await audit(ctx, row.org_id, row.user_id, 'meta.connected', undefined, { scopes });
      // conexão do admin da plataforma: faz sozinho as chamadas de teste que a Meta exige para o acesso avançado
      const u = await ctx.db.query<{ email: string; email_verified_at: Date | null }>('SELECT email, email_verified_at FROM users WHERE id = $1', [row.user_id]);
      if (u.rows[0] && isPlatformAdminEmail(ctx, u.rows[0].email, !!u.rows[0].email_verified_at)) {
        runReviewCalls(ctx, tok.token)
          .then((r) => saveReviewResult(ctx, r))
          .catch((e) => ctx.log.warn({ err: String(e) }, 'chamadas de teste da revisão do app falharam'));
      }
      return back({ connected: '1' });
    } catch (e) {
      return back({ error: `Não foi possível conectar: ${(e as Error).message}` });
    }
  });

  app.post('/v1/meta/disconnect', async (req) => {
    const a = requireRole(req, 'admin');
    await ctx.db.query('DELETE FROM meta_connections WHERE org_id = $1', [a.org.id]);
    await invalidateCache(ctx, a.org.id);
    await audit(ctx, a.org.id, a.user.id, 'meta.disconnected');
    return { ok: true };
  });

  /** Cotação do dia entre duas moedas (usada para mostrar a conversão de orçamento ao copiar entre contas). */
  app.get('/v1/fx/quote', async (req) => {
    requireRole(req, 'viewer');
    const q = parse(z.object({ from: z.string().regex(/^[A-Z]{3}$/), to: z.string().regex(/^[A-Z]{3}$/) }), req.query);
    const today = localDate(ctx.now(), 'UTC');
    const t = await FxTable.loadFor(ctx, [q.from, q.to], today, today);
    const r = t.quote(q.from, q.to, today);
    return r ? { rate: r.rate, date: r.rateDate } : null;
  });

  app.get('/v1/meta/ad-accounts', async (req) => {
    const a = requireRole(req, 'viewer');
    const conn = await getConnection(ctx, a.org.id);
    if (!conn) return { accounts: [], selected: null };
    try {
      const accounts = await adAccounts(ctx, a.org.id, conn);
      return {
        selected: conn.accountId,
        accounts: accounts.map((x: any) => ({ id: normalizeAccountId(String(x.account_id)), name: x.name, currency: x.currency, status: x.account_status, timezone: x.timezone_name, funds: accountFunds(x) })),
      };
    } catch (e) {
      return handleMetaError(ctx, a.org.id, e).catch(metaError);
    }
  });

  app.post('/v1/meta/ad-account', async (req) => {
    const a = requireRole(req, 'admin');
    const { accountId, currency } = parse(z.object({ accountId: z.string().min(3).max(40), currency: z.string().regex(/^[A-Z]{3}$/) }), req.body);
    const r = await ctx.db.query(
      'UPDATE meta_connections SET selected_ad_account_id = $2, ad_account_currency = $3, updated_at = now() WHERE org_id = $1',
      [a.org.id, normalizeAccountId(accountId), currency],
    );
    if (!r.rowCount) throw badRequest('Conecte o Facebook Ads antes.');
    await invalidateCache(ctx, a.org.id);
    await audit(ctx, a.org.id, a.user.id, 'meta.ad_account_selected', accountId);
    return { ok: true };
  });

  /**
   * Campanhas/conjuntos com métricas da Meta + vendas RASTREADAS (payments) casadas por UTM.
   * As duas fontes são devolvidas lado a lado (não há mais max() escondido — P-21).
   * Valores da Meta são convertidos da moeda da conta para a moeda de relatório pela
   * cotação do último dia do período (fxDate).
   */
  app.get('/v1/meta/campaigns', async (req) => {
    const a = requireRole(req, 'viewer');
    const q = parse(periodQuery.extend({
      level: z.enum(['campaign', 'adset', 'ad']).default('campaign'),
      campaignIds: z.string().optional(),
      adsetIds: z.string().optional(),
      /** botão "Atualizar": busca na Meta na hora, sem usar o cache */
      fresh: z.enum(['1', 'true']).optional(),
    }), req.query);
    const w = reportWindow(q.preset as PeriodPreset, a.org.timezone, { since: q.since, until: q.until });
    const ids = (v?: string) => (v ?? '').split(',').map((s) => s.replace(/\D+/g, '')).filter(Boolean);
    return campaignReport(ctx, a.org, q.level, w, ids(q.campaignIds), q.level === 'ad' ? ids(q.adsetIds) : [], !!q.fresh);
  });

  const entityParams = z.object({ id: z.string().regex(/^\d{5,30}$/) });

  async function client(orgId: string) {
    const conn = await getConnection(ctx, orgId);
    if (!conn) throw badRequest('Conecte o Facebook Ads antes.');
    return conn;
  }

  app.post('/v1/meta/entities/:id/status', async (req) => {
    const a = requireRole(req, 'admin');
    const { id } = parse(entityParams, req.params);
    const { status } = parse(z.object({ status: z.enum(['ACTIVE', 'PAUSED']) }), req.body);
    const conn = await client(a.org.id);
    try { await conn.client.updateStatus(id, status); } catch (e) { metaError(e); }
    // na hora, sem esperar a Meta recarregar tudo (antes: apagava o cache inteiro e a tela demorava)
    // ativar: o status efetivo fica com a Meta (pode ser "conjunto/campanha pausada"); pausar: pausado na hora
    await patchEntity(ctx, a.org.id, id, status === 'PAUSED' ? { status, effective_status: status } : { status });
    await audit(ctx, a.org.id, a.user.id, 'meta.status_changed', id, { status });
    return { ok: true, status };
  });

  app.post('/v1/meta/entities/:id/duplicate', async (req) => {
    const a = requireRole(req, 'admin');
    const { id } = parse(entityParams, req.params);
    const { type } = parse(z.object({ type: z.enum(['campaign', 'adset', 'ad']) }), req.body);
    const conn = await client(a.org.id);
    let res: Awaited<ReturnType<typeof conn.client.duplicate>> | undefined;
    try { res = await conn.client.duplicate(id, type); } catch (e) { metaError(e); }
    await invalidateEntities(ctx, a.org.id); // a cópia precisa aparecer: só as listas voltam a vir da Meta
    await audit(ctx, a.org.id, a.user.id, 'meta.duplicated', id, { type, newId: res!.newId, adsets: res!.adsets, ads: res!.ads, failed: res!.failed });
    return { ok: true, ...res! };
  });

  /** Copiar para OUTRA conta de anúncios (outra conta ou BM a que quem conectou o Facebook tem acesso). */
  /**
   * Pixel(s) usados por uma campanha/conjunto/anúncio e os pixels da conta (de destino, se informada),
   * marcando quais têm API de Conversões configurada na PayTracking. Usado para oferecer a troca de pixel
   * ao duplicar quando o pixel atual não tem API de Conversões.
   */
  app.get('/v1/meta/entities/:id/pixels', async (req) => {
    const a = requireRole(req, 'admin');
    const { id } = parse(entityParams, req.params);
    const q = parse(z.object({
      type: z.enum(['campaign', 'adset', 'ad']),
      accountId: z.string().trim().transform((v) => v.replace(/^act_/, '').replace(/\D+/g, '')).pipe(z.string().min(3).max(30)).optional(),
    }), req.query);
    const conn = await client(a.org.id);
    const known = await ctx.db.query<{ meta_pixel_id: string; name: string; capi: boolean }>(
      `SELECT meta_pixel_id, name, (capi_token_enc IS NOT NULL AND active) AS capi FROM pixels WHERE org_id = $1`, [a.org.id]);
    const capi = new Map(known.rows.map((r) => [r.meta_pixel_id, r]));
    try {
      const src = await conn.client.get(`/${id}`, { fields: 'account_id' });
      const account = q.accountId ?? String(src?.account_id ?? '').replace(/\D+/g, '');
      let adsets: any[];
      if (q.type === 'campaign') adsets = await conn.client.getAll(`/${id}/adsets`, { fields: 'promoted_object,effective_status', limit: '100' }, 3);
      else if (q.type === 'adset') adsets = [await conn.client.get(`/${id}`, { fields: 'promoted_object' })];
      else { const ad = await conn.client.get(`/${id}`, { fields: 'adset{promoted_object}' }); adsets = [ad?.adset ?? {}]; }
      const used = [...new Set(adsets.map((s) => String(s?.promoted_object?.pixel_id ?? '')).filter(Boolean))];
      const list: any[] = await conn.client.getAll(`/act_${account}/adspixels`, { fields: 'id,name', limit: '200' }, 3);
      const names = new Map(list.map((x) => [String(x.id), String(x.name ?? '')]));
      const info = (pid: string) => ({ id: pid, name: capi.get(pid)?.name ?? names.get(pid) ?? pid, capi: !!capi.get(pid)?.capi, inAccount: names.has(pid) });
      return {
        accountId: account,
        current: used.map(info),
        options: list.map((x) => info(String(x.id))).sort((x, y) => Number(y.capi) - Number(x.capi) || x.name.localeCompare(y.name)),
      };
    } catch (e) {
      if (e instanceof MetaApiError) metaError(e);
      throw e;
    }
  });

  app.post('/v1/meta/entities/:id/copy-to-account', async (req) => {
    const a = requireRole(req, 'admin');
    const { id } = parse(entityParams, req.params);
    const b = parse(z.object({
      type: z.enum(['campaign', 'adset', 'ad']),
      accountId: z.string().trim().transform((v) => v.replace(/^act_/, '').replace(/\D+/g, '')).pipe(z.string().min(3).max(30)),
      status: z.enum(['ACTIVE', 'PAUSED']).default('PAUSED'),
      /** Trocar o pixel dos conjuntos copiados (ex.: pixel sem API de Conversões → pixel com). */
      pixelId: z.string().trim().regex(/^\d{6,32}$/).optional(),
    }), req.body);
    const conn = await client(a.org.id);
    let res: CopyResult | undefined;
    try {
      const accounts: any[] = await conn.client.adAccounts();
      const target = accounts.find((x) => normalizeAccountId(String(x.account_id)).replace(/\D+/g, '') === b.accountId);
      if (!target) throw badRequest('Conta de destino não encontrada entre as contas que o seu Facebook acessa.');
      const src = await conn.client.get(`/${id}`, { fields: 'account_id' });
      const sourceAccount = String(src?.account_id ?? '').replace(/\D+/g, '');
      if (!sourceAccount) throw badRequest('Não foi possível identificar a conta de origem.');
      if (sourceAccount === b.accountId && !b.pixelId) throw badRequest('A conta de destino é a mesma de origem: use o botão Duplicar.');
      if (b.pixelId) {
        const px: any[] = await conn.client.getAll(`/act_${b.accountId}/adspixels`, { fields: 'id', limit: '200' }, 3);
        if (!px.some((x) => String(x.id) === b.pixelId)) throw badRequest('Esse pixel não está liberado para a conta de anúncio. Compartilhe-o com a conta no Gerenciador de Negócios (Fontes de dados → Pixels → Atribuir ativos).');
      }
      const srcAcc = accounts.find((x) => String(x.account_id).replace(/\D+/g, '') === sourceAccount);
      const srcCur = String(srcAcc?.currency ?? conn.accountCurrency ?? '');
      if (Number(target.account_status) !== 1) throw badRequest('A conta de destino não está ativa na Meta (desativada ou com pendência de pagamento).');
      // moedas diferentes: orçamentos, limite de gasto e lances são convertidos pela cotação do dia
      let fx: MoneyConverter | null = null;
      const tgtCur = String(target.currency ?? '');
      if (srcCur && tgtCur && srcCur !== tgtCur) {
        const today = localDate(ctx.now(), 'UTC');
        const table = await FxTable.loadFor(ctx, [srcCur, tgtCur], today, today);
        const q = table.quote(srcCur, tgtCur, today);
        if (!q) throw badRequest(`Não há cotação de ${srcCur} para ${tgtCur} agora para converter os orçamentos. Tente de novo em alguns minutos.`);
        fx = { from: srcCur, to: tgtCur, rate: q.rate, rateDate: q.rateDate };
      }
      res = await new CrossAccountCopier(conn.client, b.accountId, sourceAccount, b.status, 5000, fx, b.pixelId ?? null).run(id, b.type);
    } catch (e) {
      if (e instanceof MetaApiError) metaError(new MetaApiError(crossAccountHint(e.message), e.code, e.httpStatus, e.fbtraceId));
      throw e;
    }
    await audit(ctx, a.org.id, a.user.id, 'meta.copied_to_account', id, { type: b.type, target: b.accountId, newId: res!.newId, adsets: res!.adsets, ads: res!.ads, failed: res!.failed, pixelId: b.pixelId, fx: res!.fx ? { from: res!.fx.from, to: res!.fx.to, rate: res!.fx.rate } : undefined });
    return { ok: true, ...res! };
  });

  /** Orçamento informado NA MOEDA DA CONTA (exibida na tela) — sem câmbio implícito. */
  app.post('/v1/meta/entities/:id/budget', async (req) => {
    const a = requireRole(req, 'admin');
    const { id } = parse(entityParams, req.params);
    const b = parse(z.object({ type: z.enum(['daily', 'lifetime']), amount: z.string().min(1).max(20) }), req.body);
    const conn = await client(a.org.id);
    const cur = conn.accountCurrency;
    if (!cur) throw badRequest('Selecione a conta de anúncios novamente para identificar a moeda.');
    const minor = parseAmount(b.amount, cur, 'major');
    if (minor === null || minor <= 0n) throw badRequest('Valor de orçamento inválido.');
    const field = b.type === 'daily' ? 'daily_budget' : 'lifetime_budget';
    try { await conn.client.updateBudget(id, field, minor); } catch (e) { metaError(e); }
    await patchEntity(ctx, a.org.id, id, { [field]: minor.toString() });
    await audit(ctx, a.org.id, a.user.id, 'meta.budget_changed', id, { type: b.type, amountMinor: minor.toString(), currency: cur });
    return { ok: true, amountMinor: minor.toString(), currency: cur, exponent: currencyExponent(cur) };
  });
}

/**
 * Campanhas/conjuntos da Meta + vendas rastreadas e pendentes casadas por UTM (usado pela rota
 * /v1/meta/campaigns e pelo script de conferência scripts/check-pending).
 */
export async function campaignReport(
  ctx: Ctx, org: { id: string; timezone: string; reporting_currency: string }, level: 'campaign' | 'adset' | 'ad',
  w: ReturnType<typeof reportWindow>, campaignIds: string[] = [], adsetIds: string[] = [], fresh = false,
) {
  const q = { level };
  let data;
  // campanhas e conjuntos pedidos à Meta ao mesmo tempo (antes um esperava o outro: o dobro do tempo sem cache)
  const adsetsReq = level === 'campaign' ? entities(ctx, org.id, 'adset', w.since, w.until).catch(() => null) : null;
  try {
    data = await entities(ctx, org.id, q.level, w.since, w.until, campaignIds, adsetIds, fresh);
  } catch (e) {
    metaError(e);
  }
  if (!data) return { connected: false, rows: [] };
  const rep = org.reporting_currency;

  // mapa conjunto → campanha para roll-up (vendas que trazem só o conjunto em utm_content)
  let adsetMap: Map<string, string> = new Map();
  if (q.level === 'campaign') {
    const adsets = await adsetsReq;
    // por ID sempre; por nome, a cópia ativa e com mais gasto (nomes duplicados não se sobrescrevem ao acaso)
    const byName = new Map<string, { campaignId: string; rank: number }>();
    for (const a of adsets?.rows ?? []) {
      adsetMap.set(`id:${a.id}`, a.campaignId ?? '');
      const k = a.name.trim().toLowerCase();
      const cur = byName.get(k);
      if (!cur || rankOf(a) > cur.rank) byName.set(k, { campaignId: a.campaignId ?? '', rank: rankOf(a) });
    }
    for (const [k, v] of byName) adsetMap.set(`name:${k}`, v.campaignId);
  }

  const pays = await ctx.db.query(
    // aprovadas pelo dia da aprovação; pendentes (Pix/boleto gerado e ainda não pago) pelo dia em que foram geradas,
    // o mesmo critério do card "Pendentes" do Resumo
    `SELECT status, amount_minor, currency, COALESCE(approved_at, created_at) AS at, utm_campaign, utm_content, utm_term, utm_medium, utm_id
       FROM payments WHERE org_id = $1
        AND ((status = 'approved' AND approved_at >= $2 AND approved_at < $3)
          OR (status = 'pending' AND created_at >= $2 AND created_at < $3))`,
    [org.id, w.startUtc, w.endUtc],
  );
  const fx = await FxTable.loadFor(ctx, [rep, data.currency, ...pays.rows.map((p) => String(p.currency ?? '').trim())], w.since, w.until);
  const acc = data.rows.map(() => ({ sales: 0, revenue: 0n, unconverted: 0, pending: 0, pendingRevenue: 0n }));
  const unattributed = { sales: 0, revenueMinor: 0n, noUtm: 0, unknownCampaign: 0, pending: 0, pendingRevenueMinor: 0n };
  const rows = data.rows.map((r) => ({ id: r.id, name: r.name, rank: rankOf(r) }));
  for (const p of pays.rows) {
    // campo do próprio nível primeiro: conjunto = utm_medium ({{adset.name}}|{{adset.id}}), campanha = utm_campaign
    // anúncio = utm_content ({{ad.name}}|{{ad.id}}); não usa campanha/conjunto, que podem ter o mesmo nome de um anúncio
    const values: string[] = (q.level === 'ad'
      ? [p.utm_content, p.utm_term, p.utm_id]
      : q.level === 'adset'
        ? [p.utm_medium, p.utm_content, p.utm_campaign, p.utm_term, p.utm_id]
        : [p.utm_campaign, p.utm_id, p.utm_medium, p.utm_content, p.utm_term]).filter(Boolean);
    if (q.level === 'campaign') {
      // conjunto → campanha ("nome|id"): primeiro pelo ID do conjunto, depois pelo nome (campo do conjunto primeiro)
      const parts = [p.utm_medium, p.utm_content, p.utm_term].filter(Boolean)
        .flatMap((v) => [String(v).trim(), ...String(v).split('|').map((x) => x.trim())]).filter(Boolean);
      const parent = parts.map((v) => adsetMap.get(`id:${v}`)).find(Boolean)
        ?? parts.map((v) => adsetMap.get(`name:${v.toLowerCase()}`)).find(Boolean);
      if (parent) values.push(parent);
    }
    // cotação do dia LOCAL da venda (mesmo critério do Resumo; antes usava o dia em UTC)
    const day = localDate(p.at, org.timezone);
    const pending = p.status === 'pending';
    const value = p.amount_minor != null && p.currency ? fx.convert(BigInt(p.amount_minor), String(p.currency).trim(), rep, day) : null;
    const i = matchUtmToRow(values, rows);
    if (pending) {
      if (i < 0) { unattributed.pending++; if (value?.converted) unattributed.pendingRevenueMinor += value.amountMinor; continue; }
      acc[i]!.pending++;
      if (value?.converted) acc[i]!.pendingRevenue += value.amountMinor;
      continue;
    }
    if (i < 0) {
      // venda que não casou com nenhuma campanha/conjunto da conta: entra na linha "Sem campanha identificada",
      // para o total das Campanhas bater com o faturamento do Resumo
      unattributed.sales++;
      if (values.length === 0) unattributed.noUtm++; else unattributed.unknownCampaign++;
      if (value?.converted) unattributed.revenueMinor += value.amountMinor;
      continue;
    }
    acc[i]!.sales++;
    if (value) {
      if (value.converted) acc[i]!.revenue += value.amountMinor; else acc[i]!.unconverted++;
    }
  }

  const fxDate = w.until;
  const conv = (v: string) => fx.convert(metaMoneyToMinor(v, data!.currency), data!.currency, rep, fxDate);
  const metaConvertible = fx.quote(data.currency, rep, fxDate) !== null;
  return jsonSafe({
    connected: true,
    ageSec: data.ageSec,
    window: { since: w.since, until: w.until },
    accountCurrency: data.currency,
    reportingCurrency: rep,
    fx: { date: fxDate, converted: metaConvertible, rate: fx.quote(data.currency, rep, fxDate)?.rate ?? null },
    unattributed,
    rows: data.rows.map((r, i) => ({
      id: r.id, name: r.name, status: r.status, effectiveStatus: r.effectiveStatus, objective: r.objective,
      campaignId: r.campaignId, campaignName: r.campaignName, adsetId: r.adsetId, adsetName: r.adsetName,
      budget: r.dailyBudgetMinor != null
        ? { type: 'daily', amountMinor: r.dailyBudgetMinor, currency: data!.currency }
        : r.lifetimeBudgetMinor != null ? { type: 'lifetime', amountMinor: r.lifetimeBudgetMinor, currency: data!.currency } : null,
      spendMinor: conv(r.spend).amountMinor,
      cpcMinor: conv(r.cpc).amountMinor,
      impressions: r.impressions, clicks: r.clicks, linkClicks: r.linkClicks, uniqueLinkClicks: r.uniqueLinkClicks, landingPageViews: r.landingPageViews, ctr: r.ctr,
      meta: { purchases: r.purchases, revenueMinor: conv(r.revenue).amountMinor },
      tracked: { sales: acc[i]!.sales, revenueMinor: acc[i]!.revenue, unconverted: acc[i]!.unconverted, pending: acc[i]!.pending, pendingRevenueMinor: acc[i]!.pendingRevenue },
    })),
  });
}
