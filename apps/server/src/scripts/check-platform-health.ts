import { createPool } from '@pt/db';
import { loadConfig } from '../config.js';

/**
 * Auditoria (somente leitura) da saúde da plataforma vista pelo cliente: integrações recebendo vendas,
 * vendas indo para a Meta, filas, conexões e alertas. Só contagens e motivos de erro — sem nome, e-mail
 * ou dado de comprador; lojas aparecem só como "loja N".
 *   node --env-file=.env dist/scripts/check-platform-health.js
 */
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
const out = (k: string, v: unknown) => console.log(JSON.stringify({ [k]: v }, (_k, x) => (typeof x === 'bigint' ? Number(x) : x)));
const q = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows;

const orgIdx = new Map<string, number>();
const org = (id: string) => { if (!orgIdx.has(id)) orgIdx.set(id, orgIdx.size + 1); return `loja ${orgIdx.get(id)}`; };

out('integracoes', await q(`SELECT provider, count(*)::int AS total, count(*) FILTER (WHERE active)::int AS ativas,
    count(*) FILTER (WHERE active AND last_received_at > now() - interval '24 hours')::int AS recebeu_24h,
    count(*) FILTER (WHERE active AND last_received_at > now() - interval '7 days')::int AS recebeu_7d,
    count(*) FILTER (WHERE active AND last_received_at IS NULL)::int AS nunca_recebeu,
    count(*) FILTER (WHERE active AND default_pixel_id IS NULL)::int AS sem_pixel_padrao,
    count(*) FILTER (WHERE active AND NOT send_to_meta)::int AS nao_envia_meta
  FROM integrations GROUP BY 1 ORDER BY 2 DESC`));

out('webhooks7d', await q(`SELECT provider, outcome, signature_ok, count(*)::int AS n, max(received_at) AS ultimo,
    round(percentile_cont(0.95) WITHIN GROUP (ORDER BY processing_ms))::int AS p95_ms
  FROM webhook_receipts WHERE received_at > now() - interval '7 days' GROUP BY 1, 2, 3 ORDER BY 1, 4 DESC`));
out('webhookMotivos7d', await q(`SELECT provider, outcome, left(coalesce(reason, ''), 120) AS motivo, count(*)::int AS n
  FROM webhook_receipts WHERE received_at > now() - interval '7 days' AND outcome NOT IN ('processed', 'duplicate')
  GROUP BY 1, 2, 3 ORDER BY 4 DESC LIMIT 25`));

out('vendas7d', await q(`SELECT provider, status, count(*)::int AS n, count(*) FILTER (WHERE pixel_id IS NULL)::int AS sem_pixel,
    count(*) FILTER (WHERE purchase_capi_status IS NOT NULL)::int AS com_status_capi,
    count(*) FILTER (WHERE purchase_capi_status = 'sent')::int AS capi_enviada
  FROM payments WHERE created_at > now() - interval '7 days' GROUP BY 1, 2 ORDER BY 1, 3 DESC`));
out('purchaseCapiStatus7d', await q(`SELECT coalesce(purchase_capi_status, '(nulo)') AS st, count(*)::int AS n
  FROM payments WHERE status = 'approved' AND created_at > now() - interval '7 days' GROUP BY 1 ORDER BY 2 DESC`));

out('capi7d', await q(`SELECT event_name, status, count(*)::int AS n FROM capi_outbox WHERE created_at > now() - interval '7 days'
  GROUP BY 1, 2 ORDER BY 1, 3 DESC`));
out('capiErros7d', await q(`SELECT event_name, last_error_class, last_http_status, left(coalesce(last_error, ''), 160) AS erro, count(*)::int AS n,
    count(DISTINCT org_id)::int AS lojas FROM capi_outbox
  WHERE created_at > now() - interval '7 days' AND (status = 'dead' OR (last_error IS NOT NULL AND status <> 'sent'))
  GROUP BY 1, 2, 3, 4 ORDER BY 5 DESC LIMIT 20`));
out('capiFila', await q(`SELECT status, count(*)::int AS n, min(created_at) AS mais_antigo FROM capi_outbox
  WHERE status IN ('pending', 'sending') GROUP BY 1`));

const px = await q(`SELECT p.org_id, p.active, (p.capi_token_enc IS NOT NULL) AS tem_token,
    (SELECT max(received_at) FROM tracking_events t WHERE t.pixel_id = p.id AND t.received_at > now() - interval '7 days') AS ultimo_evento
  FROM pixels p`);
out('pixels', {
  total: px.length, ativos: px.filter((r) => r.active).length,
  ativosSemTokenCapi: px.filter((r) => r.active && !r.tem_token).length,
  ativosComEvento24h: px.filter((r) => r.active && r.ultimo_evento && Date.now() - new Date(r.ultimo_evento).getTime() < 864e5).length,
  ativosSemEvento7d: px.filter((r) => r.active && !r.ultimo_evento).length,
});

out('metaConexoes', (await q(`SELECT org_id, status, selected_ad_account_id IS NOT NULL AS conta, token_expires_at, left(coalesce(last_error, ''), 140) AS erro, updated_at
  FROM meta_connections ORDER BY updated_at DESC`)).map((r) => ({ loja: org(r.org_id), status: r.status, contaEscolhida: r.conta,
  tokenVence: r.token_expires_at, erro: r.erro || undefined, atualizado: r.updated_at })));

out('alertasAbertos', await q(`SELECT kind, severity, left(title, 100) AS titulo, count(*)::int AS lojas, sum(occurrences)::int AS ocorrencias, max(last_seen_at) AS ultimo
  FROM alerts WHERE resolved_at IS NULL GROUP BY 1, 2, 3 ORDER BY 4 DESC LIMIT 25`));

// lojas pagantes/em teste cuja integração parou de receber (recebia antes, nada há 3+ dias)
out('integracoesParadas', (await q(`SELECT i.org_id, i.provider, i.last_received_at, o.plan_status FROM integrations i JOIN organizations o ON o.id = i.org_id
  WHERE i.active AND i.last_received_at < now() - interval '3 days' AND i.last_received_at > now() - interval '30 days'
    AND o.plan_status IN ('active', 'trial', 'exempt') ORDER BY i.last_received_at`)).map((r) => ({ loja: org(r.org_id), provider: r.provider, ultimo: r.last_received_at, plano: r.plan_status })));

out('push', await q(`SELECT count(*)::int AS inscricoes, count(DISTINCT user_id)::int AS usuarios FROM push_subscriptions`));
out('planos', await q(`SELECT plan_status, count(*)::int AS n FROM organizations GROUP BY 1 ORDER BY 2 DESC`));
await pool.end();
