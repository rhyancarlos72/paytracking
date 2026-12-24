import { localDate, parseAmount } from '@pt/domain';
import type { Ctx } from '../context.js';
import { raiseAlert } from '../capi/outbox.js';
import { MetaApiError, MetaClient, metricsFromInsight, type MetricRow } from './client.js';

export interface Connection {
  client: MetaClient;
  accountId: string | null;
  accountCurrency: string | null;
  status: string;
  expiresAt: Date | null;
  scopes: string[];
}

export async function getConnection(ctx: Ctx, orgId: string): Promise<Connection | null> {
  const r = await ctx.db.query(
    'SELECT access_token_enc, selected_ad_account_id, ad_account_currency, status, token_expires_at, scopes FROM meta_connections WHERE org_id = $1',
    [orgId],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    client: new MetaClient(ctx, ctx.box.decrypt(row.access_token_enc)),
    accountId: row.selected_ad_account_id,
    accountCurrency: row.ad_account_currency?.trim() ?? null,
    status: row.status,
    expiresAt: row.token_expires_at,
    scopes: row.scopes,
  };
}

/** Token expirado/revogado → marca a conexão e gera alerta acionável (cenário 12). */
export async function handleMetaError(ctx: Ctx, orgId: string, e: unknown): Promise<never> {
  if (e instanceof MetaApiError && e.isTokenError) {
    await ctx.db.query(`UPDATE meta_connections SET status = 'expired', last_error = $2, updated_at = now() WHERE org_id = $1`, [orgId, e.message]);
    await raiseAlert(ctx.db, orgId, {
      kind: 'meta_token', severity: 'critical', dedupKey: 'meta_token',
      title: 'Conexão com o Facebook Ads expirou ou foi revogada', detail: 'Reconecte a conta em Integrações → Meta Ads.',
    });
  } else if (e instanceof MetaApiError) {
    await ctx.db.query('UPDATE meta_connections SET last_error = $2, updated_at = now() WHERE org_id = $1', [orgId, e.message]);
  }
  throw e;
}

/** Buscas à Meta em andamento (por organização + chave): pedidos iguais simultâneos esperam a MESMA chamada. */
const inflight = new Map<string, Promise<unknown>>();
/** Até quanto tempo um resultado vencido ainda é mostrado enquanto a atualização roda em segundo plano. */
const STALE_MAX_SEC = 24 * 3600;

/**
 * Cache dos dados da Meta com "stale-while-revalidate":
 *  - dentro do prazo (ttl): devolve o guardado;
 *  - vencido (até 24 h): devolve o guardado NA HORA e atualiza em segundo plano;
 *  - sem nada guardado: busca na Meta (uma única chamada para pedidos simultâneos iguais).
 * Antes, toda tela esperava a Meta (às vezes 30 s+) e cada usuário com o painel aberto disparava a própria
 * chamada — os pedidos ficavam abertos e a hospedagem estourava o limite de processos (bloqueio com captcha).
 */
/**
 * Mudanças feitas pelo painel (orçamento, pausar/ativar) aplicadas NA HORA sobre os dados da Meta.
 * Antes, cada mudança apagava todo o cache: a tela seguinte esperava a Meta de novo (vários segundos)
 * e uma busca que já estava em andamento devolvia — e gravava — o valor ANTIGO. A Meta também leva
 * alguns segundos para refletir a mudança nas leituras; até ela confirmar (ou por 5 min), vale a nossa.
 */
type EntityPatch = Partial<Record<'daily_budget' | 'lifetime_budget' | 'status' | 'effective_status', string>>;
const PATCH_TTL_MS = 5 * 60_000;
const patches = new Map<string, Array<{ id: string; patch: EntityPatch; at: number }>>();
// campanhas, conjuntos e anúncios (o nível Anúncios tinha ficado de fora: ativar um anúncio voltava a mostrar "Pausado")
const ENTITY_PREFIXES = ['campaign:', 'adset:', 'ad:'];
const isEntityKey = (key: string) => ENTITY_PREFIXES.some((p) => key.startsWith(p));
const ENTITY_SQL = `(cache_key LIKE 'campaign:%' OR cache_key LIKE 'adset:%' OR cache_key LIKE 'ad:%')`;

function overlay<T>(orgId: string, key: string, data: T, fresh: boolean): T {
  const list = patches.get(orgId);
  if (!list?.length || !isEntityKey(key) || !Array.isArray(data)) return data;
  const now = Date.now();
  const live = list.filter((p) => now - p.at < PATCH_TTL_MS);
  const out = (data as Array<Record<string, unknown>>).map((row) => {
    let r = row;
    for (const p of live) {
      if (String(row.id) !== p.id) continue;
      // a Meta já devolve o valor novo: a correção cumpriu o papel e sai da lista
      if (fresh && Object.entries(p.patch).every(([k, v]) => String(row[k] ?? '') === v)) { p.at = 0; continue; }
      r = { ...r, ...p.patch };
    }
    return r;
  });
  const keep = live.filter((p) => p.at > 0);
  if (keep.length) patches.set(orgId, keep); else patches.delete(orgId);
  return out as T;
}

/** Aplica uma mudança feita pelo painel aos dados guardados (e às próximas leituras da Meta). */
export async function patchEntity(ctx: Ctx, orgId: string, id: string, patch: EntityPatch) {
  patches.set(orgId, [...(patches.get(orgId) ?? []).filter((p) => p.id !== id), { id, patch, at: Date.now() }]);
  const r = await ctx.db.query<{ cache_key: string; data: unknown }>(
    `SELECT cache_key, data FROM meta_insights_cache WHERE org_id = $1 AND ${ENTITY_SQL}`, [orgId]);
  for (const row of r.rows) {
    if (!Array.isArray(row.data) || !row.data.some((x: any) => String(x?.id) === id)) continue;
    const data = row.data.map((x: any) => (String(x?.id) === id ? { ...x, ...patch } : x));
    await ctx.db.query('UPDATE meta_insights_cache SET data = $3 WHERE org_id = $1 AND cache_key = $2', [orgId, row.cache_key, JSON.stringify(data)]);
  }
}

/** Itens novos (cópia de campanha/conjunto): só as listas de campanhas e conjuntos precisam vir da Meta de novo. */
export async function invalidateEntities(ctx: Ctx, orgId: string) {
  await ctx.db.query(`DELETE FROM meta_insights_cache WHERE org_id = $1 AND ${ENTITY_SQL}`, [orgId]);
  for (const k of inflight.keys()) if (ENTITY_PREFIXES.some((p) => k.startsWith(`${orgId}|${p}`))) inflight.delete(k);
}

/** Pedido "Atualizar": ignora o cache, mas no máximo uma busca na Meta a cada FRESH_MIN_SEC por tela (limite de uso da Meta). */
const FRESH_MIN_SEC = 10;

async function cached<T>(ctx: Ctx, orgId: string, key: string, ttlSec: number, load: () => Promise<T>, fresh = false): Promise<T> {
  const r = await ctx.db.query(
    'SELECT data, EXTRACT(EPOCH FROM (now() - fetched_at))::int AS age FROM meta_insights_cache WHERE org_id = $1 AND cache_key = $2',
    [orgId, key],
  );
  const row = r.rows[0] as { data: T; age: number } | undefined;
  const refresh = () => {
    const k = `${orgId}|${key}`;
    let p = inflight.get(k) as Promise<T> | undefined;
    if (!p) {
      p = (async () => {
        const t0 = Date.now();
        const data = overlay(orgId, key, await load(), true);
        const ms = Date.now() - t0;
        if (ms > 3000) ctx.log.info({ ms, tipo: key.split(':')[0], itens: Array.isArray(data) ? data.length : null }, 'Meta demorou a responder');
        await ctx.db.query(
          `INSERT INTO meta_insights_cache(org_id, cache_key, data) VALUES ($1, $2, $3)
           ON CONFLICT (org_id, cache_key) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`,
          [orgId, key, JSON.stringify(data)],
        );
        return data;
      })().finally(() => inflight.delete(k));
      inflight.set(k, p);
    }
    return p;
  };
  // "Atualizar": espera os números novos da Meta (antes devolvia os guardados e só atualizava em segundo
  // plano — o gasto do dia só aparecia certo depois de clicar várias vezes)
  if (fresh && (!row || row.age >= FRESH_MIN_SEC)) return refresh();
  if (row && row.age <= ttlSec) return overlay(orgId, key, row.data, false);
  if (row && row.age <= STALE_MAX_SEC) {
    // falha em segundo plano: registra (token vencido vira alerta e marca a conexão, como no caminho normal)
    refresh().catch((e) => handleMetaError(ctx, orgId, e).catch(() => ctx.log.warn({ err: String(e), key }, 'atualização da Meta em segundo plano falhou')));
    return overlay(orgId, key, row.data, false);
  }
  return refresh();
}

const ttlFor = (until: string) => (until >= localDate(new Date(), 'UTC') ? 300 : 6 * 3600);

export interface DailySpend extends MetricRow {
  date: string;
}

/** Gasto/métricas diárias da conta selecionada (moeda da conta). null = sem conexão. */
export async function accountDaily(ctx: Ctx, orgId: string, since: string, until: string, fresh = false): Promise<{ currency: string; days: DailySpend[] } | null> {
  const conn = await getConnection(ctx, orgId);
  if (!conn || !conn.accountId || conn.status !== 'active') return null;
  try {
    const rows = await cached(ctx, orgId, `daily:${conn.accountId}:${since}:${until}`, ttlFor(until), () =>
      conn.client.accountInsightsDaily(conn.accountId!, since, until), fresh);
    const days = rows.map((r: any) => ({ ...metricsFromInsight(r), date: String(r.date_start) }));
    return { currency: days[0]?.currency ?? conn.accountCurrency ?? 'BRL', days };
  } catch (e) {
    return handleMetaError(ctx, orgId, e);
  }
}

export interface EntityRow extends MetricRow {
  id: string;
  name: string;
  status: string;
  effectiveStatus: string;
  objective?: string;
  campaignId?: string;
  campaignName?: string;
  adsetId?: string;
  adsetName?: string;
  dailyBudgetMinor: string | null;
  lifetimeBudgetMinor: string | null;
}

/**
 * Período ainda não aberto numa conta grande: a lista completa leva 10–16 s na Meta (1.000+ campanhas). Se a lista de
 * outro período já está guardada, reaproveita nomes, situação e orçamento e pede só os números do período.
 * O resultado entra como "vencido": é mostrado na hora e a busca completa em segundo plano o substitui.
 * Qualquer falha aqui só faz seguir o caminho normal.
 */
async function quickStart(ctx: Ctx, orgId: string, conn: Connection, level: 'campaign' | 'adset' | 'ad', key: string, since: string, until: string, campaignIds: string[], adsetIds: string[]) {
  try {
    const r = await ctx.db.query(
      `SELECT data FROM meta_insights_cache
        WHERE org_id = $1 AND cache_key LIKE $2 AND fetched_at > now() - interval '24 hours'
          AND NOT EXISTS (SELECT 1 FROM meta_insights_cache k WHERE k.org_id = $1 AND k.cache_key = $3 AND k.fetched_at > now() - make_interval(secs => $4))
        ORDER BY fetched_at DESC LIMIT 1`,
      [orgId, `${level}:${conn.accountId!.replace(/_/g, '\\_')}:____-__-__:____-__-__:`, key, STALE_MAX_SEC]);
    const list = r.rows[0]?.data;
    if (!Array.isArray(list) || !list.length) return;
    const inC = new Set(campaignIds); const inS = new Set(adsetIds);
    const base = list.filter((x: any) => (!inC.size || inC.has(String(x.campaign_id))) && (!inS.size || inS.has(String(x.adset_id))));
    if (!base.length) return;
    const nums = new Map((await conn.client.insightsByLevel(conn.accountId!, level, since, until, campaignIds, adsetIds)).map((i: any) => [String(i[`${level}_id`]), i]));
    const data = base.map(({ insights: _old, ...x }: any) => (nums.has(String(x.id)) ? { ...x, insights: { data: [nums.get(String(x.id))] } } : x));
    await ctx.db.query(
      `INSERT INTO meta_insights_cache(org_id, cache_key, data, fetched_at) VALUES ($1, $2, $3, now() - interval '1 hour') ON CONFLICT (org_id, cache_key) DO NOTHING`,
      [orgId, key, JSON.stringify(data)]);
  } catch (e) { ctx.log.warn({ err: String(e).slice(0, 200) }, 'início rápido das campanhas falhou'); }
}

export async function entities(
  ctx: Ctx, orgId: string, level: 'campaign' | 'adset' | 'ad', since: string, until: string, campaignIds: string[] = [], adsetIds: string[] = [],
  fresh = false,
): Promise<{ currency: string; rows: EntityRow[]; ageSec: number } | null> {
  const conn = await getConnection(ctx, orgId);
  if (!conn || !conn.accountId || conn.status !== 'active') return null;
  try {
    const key = `${level}:${conn.accountId}:${since}:${until}:${campaignIds.join(',')}${adsetIds.length ? `:${adsetIds.join(',')}` : ''}`;
    if (!fresh) await quickStart(ctx, orgId, conn, level, key, since, until, campaignIds, adsetIds);
    const raw = await cached(ctx, orgId, key, Math.min(ttlFor(until), 120), () =>
      level === 'campaign' ? conn.client.campaigns(conn.accountId!, since, until)
        : level === 'adset' ? conn.client.adsets(conn.accountId!, since, until, campaignIds)
          : conn.client.ads(conn.accountId!, since, until, campaignIds, adsetIds), fresh);
    const age = await ctx.db.query('SELECT EXTRACT(EPOCH FROM (now() - fetched_at))::int AS age FROM meta_insights_cache WHERE org_id = $1 AND cache_key = $2', [orgId, key]);
    const currency = conn.accountCurrency ?? 'BRL';
    const rows: EntityRow[] = raw.map((c: any) => ({
      ...metricsFromInsight(c.insights?.data?.[0]),
      currency,
      id: String(c.id), name: String(c.name ?? ''), status: String(c.status ?? ''), effectiveStatus: String(c.effective_status ?? c.status ?? ''),
      objective: c.objective, campaignId: c.campaign_id, campaignName: c.campaign?.name,
      adsetId: c.adset_id != null ? String(c.adset_id) : undefined, adsetName: c.adset?.name,
      dailyBudgetMinor: c.daily_budget != null ? String(c.daily_budget) : null,
      lifetimeBudgetMinor: c.lifetime_budget != null ? String(c.lifetime_budget) : null,
    }));
    return { currency, rows, ageSec: Number(age.rows[0]?.age ?? 0) };
  } catch (e) {
    return handleMetaError(ctx, orgId, e);
  }
}

/** "12.34" (moeda da conta) → unidade mínima. */
export const metaMoneyToMinor = (v: string, currency: string): bigint => parseAmount(v, currency, 'major') ?? 0n;

/** Contas de anúncios com saldo: sempre atual (no máximo uma busca na Meta a cada 10 s por organização). */
export const adAccounts = (ctx: Ctx, orgId: string, conn: Connection): Promise<any[]> =>
  cached(ctx, orgId, 'accounts', 0, () => conn.client.adAccountsWithFunds(), true);

export interface AccountFunds {
  /** paga antes (PIX/boleto): o anúncio roda enquanto houver saldo */
  prepaid: boolean;
  /** saldo pré-pago restante; null quando a Meta não informa */
  balanceMinor: string | null;
  /** quanto falta para o limite de gastos da conta; null = sem limite */
  capLeftMinor: string | null;
  /** cartão: já gasto e ainda não cobrado (é dívida, não saldo) */
  owedMinor: string | null;
}

/**
 * A Meta não tem um campo "saldo restante": `balance` é o valor A PAGAR. O saldo pré-pago só vem no texto da
 * forma de pagamento (tipo 20), ex.: "Saldo disponível (R$1.234,56 BRL)". Nada é estimado quando ele falta.
 */
export function accountFunds(x: any): AccountFunds | null {
  if (x?.balance === undefined && x?.spend_cap === undefined && !x?.funding_source_details) return null;
  const currency = String(x.currency ?? 'BRL');
  const text = String(x.funding_source_details?.display_string ?? '');
  const stored = Number(x.funding_source_details?.type) === 20;
  const prepaid = x.is_prepay_account === true || stored;
  const minor = (v: unknown) => parseAmount(v, currency, 'minor');
  // só lê o texto quando ele fala de saldo: em cartão o número seria o final do cartão
  const found = prepaid && !text.includes('*') && (stored || /saldo|balance|fundos|funds/i.test(text)) ? /\d[\d.,\s\u00a0]*/.exec(text)?.[0].replace(/[\s\u00a0]/g, '').replace(/[.,]$/, '') : undefined;
  const cap = minor(x.spend_cap) ?? 0n;
  const left = cap - (minor(x.amount_spent) ?? 0n);
  return {
    prepaid,
    balanceMinor: found ? parseAmount(found, currency, 'major')?.toString() ?? null : null,
    capLeftMinor: cap > 0n ? (left > 0n ? left : 0n).toString() : null,
    owedMinor: prepaid ? null : minor(x.balance)?.toString() ?? null,
  };
}

export async function invalidateCache(ctx: Ctx, orgId: string) {
  await ctx.db.query('DELETE FROM meta_insights_cache WHERE org_id = $1', [orgId]);
}
