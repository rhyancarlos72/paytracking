import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { wakeDispatcher } from './capi/wake.js';
import { createHash, randomUUID } from 'node:crypto';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { ZodError } from 'zod';
import type { Ctx } from './context.js';
import { resolveSession } from './auth/service.js';
import { authRoutes } from './auth/routes.js';
import { twoFactorRoutes } from './auth/two-factor.js';
import { googleRoutes } from './auth/google.js';
import { orgRoutes } from './orgs/routes.js';
import { pixelRoutes } from './pixels/routes.js';
import { integrationRoutes } from './integrations/routes.js';
import { webhookRoutes } from './webhooks/routes.js';
import { collectRoutes } from './collect/routes.js';
import { reportRoutes } from './reports/routes.js';
import { metaRoutes } from './meta/routes.js';
import { billingRoutes } from './billing/routes.js';
import { adminRoutes } from './admin/routes.js';
import { adminUserRoutes } from './admin/users.js';
import { whatsappQueueRoutes } from './admin/whatsapp-queue.js';
import { pushRoutes } from './notifications/routes.js';
import { saleSoundRoutes } from './notifications/sound.js';
import { legalRoutes } from './legal/pages.js';
import { agentRoutes, renderSpa } from './discovery/agent.js';
import { platformTrackingRoutes } from './platform/tracking.js';
import { supportRoutes } from './support/routes.js';
import { reengageRoutes } from './maintenance/reengage.js';
import { AppError } from './lib/errors.js';
import { FLOOD_LIMITS, FloodGuard } from './lib/flood.js';
import { SESSION_COOKIE } from './lib/http.js';
import { loadLandingSsr } from './discovery/landing-ssr.js';
import { trustHopsAndCloudflare } from './lib/cloudflare.js';

/** Rotas públicas chamadas por terceiros (gateways, navegador do visitante, Meta). */
const SEVERITY: Record<string, string> = { trace: 'DEBUG', debug: 'DEBUG', info: 'INFO', warn: 'WARNING', error: 'ERROR', fatal: 'CRITICAL' };

const PUBLIC_PREFIXES = ['/v1/webhooks', '/api/', '/v1/collect', '/v1/pixel-config', '/v1/meta/callback', '/v1/public/', '/healthz', '/pixel.js', '/utms.js', '/checkout-loader'];
const isPublic = (url: string) => PUBLIC_PREFIXES.some((p) => url.startsWith(p));

/** Classifica a falha de conexão com o Postgres/Neon em um motivo curto e seguro de expor. */
export function dbFailureReason(e: unknown): string {
  const err = e as { code?: string; message?: string };
  const m = String(err.message ?? '').toLowerCase();
  const code = String(err.code ?? '');
  if (/compute time quota|exceeded the compute|quota/.test(m)) return 'neon_quota_exceeded';
  if (/endpoint is disabled|endpoint has been disabled|project.*suspended|is not active/.test(m)) return 'neon_endpoint_disabled';
  if (/data transfer|storage limit|size limit|disk|project size/.test(m) || code === '53100') return 'storage_limit';
  if (code === '28P01' || code === '28000' || /password authentication failed|authentication/.test(m)) return 'auth_failed';
  if (code === '3D000' || /database .* does not exist/.test(m)) return 'database_not_found';
  if (code === '53300' || /too many connections|remaining connection slots/.test(m)) return 'too_many_connections';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || /getaddrinfo/.test(m)) return 'dns';
  if (code === 'ECONNREFUSED' || /econnrefused/.test(m)) return 'connection_refused';
  if (code === 'ETIMEDOUT' || /timeout|timed out/.test(m)) return 'timeout';
  if (/ssl|tls|certificate/.test(m)) return 'tls';
  return code ? `pg_${code}` : 'unknown';
}

export async function buildApp(ctx: Ctx): Promise<FastifyInstance> {
  const app = Fastify({
    logger: ctx.config.NODE_ENV === 'test' ? false : {
      level: ctx.config.isProd ? 'info' : 'debug',
      formatters: { level: (label, level) => ({ level, severity: SEVERITY[label] ?? 'DEFAULT' }) },
      redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-hotmart-hottok"]', 'req.headers["security-token"]'],
      serializers: {
        // nunca registra a querystring (tokens de webhook legados vão na URL)
        req: (r) => ({ method: r.method, url: String(r.url).split('?')[0]!.replace(/^(\/v1\/webhooks\/[^/]+\/)[^/]+$/, '$1[token]'), id: r.id }),
      },
    },
    // número = confia só nos N últimos saltos (o que o proxy acrescentou), igual ao proxy-addr
    // N saltos da hospedagem + saltos da Cloudflare (quando o domínio estiver atrás dela): req.ip = IP real do visitante
    trustProxy: typeof ctx.config.TRUST_PROXY === 'number'
      ? trustHopsAndCloudflare(ctx.config.TRUST_PROXY)
      : ctx.config.TRUST_PROXY,
    bodyLimit: 1_048_576,
    // conexões ociosas/lentas não ficam presas (cada conexão aberta pesa no limite de processos da hospedagem)
    connectionTimeout: 60_000,
    keepAliveTimeout: 5_000,
    genReqId: () => randomUUID(),
  });

  await app.register(cookie);
  // BIGINT (dinheiro em unidade mínima, ids bigserial) é serializado como string exata.
  app.setReplySerializer((payload) => JSON.stringify(payload, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));

  // Corpo cru preservado: assinaturas HMAC são calculadas sobre os bytes exatos.
  app.addContentTypeParser(['application/json', 'text/plain'], { parseAs: 'string' }, (req, body, done) => {
    const s = String(body);
    req.rawBody = s;
    if (!s.trim()) return done(null, {});
    try {
      done(null, JSON.parse(s));
    } catch {
      // texto não-JSON (ex.: corpo de teste do gateway) — a rota decide
      done(null, null);
    }
  });
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (req, body, done) => {
    const s = String(body);
    req.rawBody = s;
    done(null, Object.fromEntries(new URLSearchParams(s)));
  });
  app.addContentTypeParser('*', { parseAs: 'string' }, (req, body, done) => {
    req.rawBody = String(body);
    done(null, null);
  });

  const flood = new FloodGuard();
  const appOrigin = new URL(ctx.config.APP_URL).origin;
  const apiOrigin = new URL(ctx.config.PUBLIC_API_URL).origin;

  // Prazo máximo por pedido: nenhum pedido fica aberto esperando indefinidamente (ex.: a Meta lenta). Na hospedagem,
  // pedidos presos fazem o servidor abrir mais processos até estourar o limite da conta — e aí a Hostinger liga o
  // captcha "não sou robô" para TODOS, bloqueando webhooks e o pixel. Duplicar campanhas pode levar mais tempo.
  app.addHook('onRequest', async (req, reply) => {
    const ms = /\/duplicate$|\/v1\/meta\/callback|\/v1\/admin\/meta-review\/run/.test(req.url.split('?')[0]!) ? 90_000 : ctx.config.REQUEST_TIMEOUT_MS;
    const timer = setTimeout(() => {
      if (reply.sent || reply.raw.headersSent) return;
      req.log.warn({ url: req.url.split('?')[0], ms }, 'pedido excedeu o tempo máximo');
      reply.code(503).header('Retry-After', '30').send({ error: { code: 'timeout', message: 'A operação demorou demais. Tente de novo em instantes.' } });
    }, ms);
    timer.unref();
    reply.raw.once('close', () => clearTimeout(timer));
    reply.raw.once('finish', () => clearTimeout(timer));
  });

  // escrita terminada (transação já confirmada): acorda o worker para enviar eventos novos na hora
  app.addHook('onResponse', async (req) => { if (req.method !== 'GET' && req.method !== 'HEAD') wakeDispatcher(); });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Permissions-Policy', 'geolocation=(), microphone=(), camera=(), payment=(), usb=(), interest-cohort=()');
    reply.header('X-Permitted-Cross-Domain-Policies', 'none');
    if (ctx.config.isProd) reply.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    const url = req.url;
    const rule = FLOOD_LIMITS.find((r) => url.startsWith(r.prefix));
    if (rule && !flood.allow(`${rule.group}:${req.ip}`, rule.limit)) {
      return reply.code(429).header('Retry-After', '60').send({ error: { code: 'rate_limited', message: 'Muitas requisições. Tente em 1 minuto.' } });
    }
    if (url.startsWith('/v1/') && !isPublic(url)) {
      reply.header('Cache-Control', 'no-store');
      // Proteção CSRF: cookie SameSite=Lax + Origin obrigatório e igual ao do painel em métodos de escrita.
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        const origin = String(req.headers.origin ?? '');
        if (origin !== appOrigin && origin !== apiOrigin) {
          return reply.code(403).send({ error: { code: 'bad_origin', message: 'Origem da requisição não permitida.' } });
        }
      }
    }
    const token = req.cookies[SESSION_COOKIE];
    if (token && (url.startsWith('/v1/') || url === '/v1')) {
      req.auth = (await resolveSession(ctx, token)) ?? undefined;
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof ZodError) return reply.code(400).send({ error: { code: 'bad_request', message: 'Dados inválidos.' } });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: { code: 'bad_request', message: (err as Error).message } });
    req.log.error({ err }, 'erro não tratado');
    return reply.code(500).send({ error: { code: 'internal', message: 'Erro interno. Tente novamente.', requestId: req.id } });
  });

  app.get('/healthz', async (_req, reply) => {
    try {
      await ctx.db.query('SELECT 1');
      return { ok: true };
    } catch (e) {
      // motivo genérico (sem senha, host ou mensagem crua) para diagnosticar quedas do banco sem abrir os logs
      return reply.code(503).send({ ok: false, db: 'unavailable', reason: dbFailureReason(e) });
    }
  });

  // contato para relatar falhas de segurança (RFC 9116)
  app.get('/.well-known/security.txt', async (_req, reply) => {
    const expires = new Date(Date.now() + 180 * 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z');
    const contact = ctx.config.SECURITY_CONTACT || `mailto:${(/<([^>]+)>/.exec(ctx.config.MAIL_FROM)?.[1] ?? ctx.config.MAIL_FROM).trim()}`;
    reply.type('text/plain; charset=utf-8').header('Cache-Control', 'public, max-age=86400');
    return `Contact: ${contact}\nExpires: ${expires}\nPreferred-Languages: pt-BR, en\nCanonical: ${ctx.config.APP_URL.replace(/\/$/, '')}/.well-known/security.txt\n`;
  });

  // Digital Asset Links: autoriza o app Android (TWA) a abrir o painel em tela cheia
  app.get('/.well-known/assetlinks.json', async (_req, reply) => {
    const pkg = ctx.config.ANDROID_APP_PACKAGE.trim();
    const fingerprints = ctx.config.ANDROID_CERT_SHA256.split(',').map((f) => f.trim().toUpperCase()).filter((f) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f));
    reply.type('application/json; charset=utf-8').header('Cache-Control', 'public, max-age=3600').header('Access-Control-Allow-Origin', '*');
    if (!pkg || !fingerprints.length) return [];
    return [{
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: fingerprints },
    }];
  });

  // llms.txt (llmstxt.org): Markdown com título H1, resumo e links das páginas públicas.
  // Antes o endereço caía no index.html e as auditorias (Lighthouse) liam HTML no lugar do arquivo.
  app.get('/llms.txt', async (_req, reply) => {
    const base = ctx.config.APP_URL.replace(/\/+$/, '');
    reply.type('text/markdown; charset=utf-8').header('Cache-Control', 'public, max-age=86400');
    return [
      '# PayTracking',
      '',
      '> Rastreamento de vendas para Meta Ads: recebe as vendas confirmadas dos gateways (Hotmart, Kiwify, Cakto, Kirvano e checkout próprio), atribui cada venda à campanha, ao conjunto e ao anúncio e envia o Purchase à Conversions API da Meta. Preço fixo mensal, sem taxa por venda.',
      '',
      '## Páginas',
      '',
      `- [Página inicial](${base}/): o que o PayTracking faz, planos e teste grátis.`,
      `- [Criar conta](${base}/criar-conta): teste grátis.`,
      `- [Política de privacidade](${base}/privacidade): dados tratados, finalidade e retenção.`,
      `- [Termos de uso](${base}/termos): condições do serviço.`,
      '',
      '## Privado (não indexar nem usar)',
      '',
      '- O painel (após o login) e a API `/v1/` contêm dados das contas dos clientes.',
      '',
    ].join('\n');
  });

  authRoutes(app, ctx);
  twoFactorRoutes(app, ctx);
  googleRoutes(app, ctx);
  orgRoutes(app, ctx);
  pixelRoutes(app, ctx);
  integrationRoutes(app, ctx);
  webhookRoutes(app, ctx);
  collectRoutes(app, ctx);
  reportRoutes(app, ctx);
  metaRoutes(app, ctx);
  billingRoutes(app, ctx);
  adminRoutes(app, ctx);
  adminUserRoutes(app, ctx);
  whatsappQueueRoutes(app, ctx);
  pushRoutes(app, ctx);
  saleSoundRoutes(app, ctx);
  legalRoutes(app, ctx);
  agentRoutes(app, ctx);
  platformTrackingRoutes(app, ctx);
  supportRoutes(app, ctx);
  reengageRoutes(app, ctx);

  // Scripts do navegador (pixel.js e loaders), com cache curto e CORS aberto.
  // padrões relativos a apps/server/{src,dist}: funcionam sem configurar nada fora do Docker
  const here = path.dirname(fileURLToPath(import.meta.url));
  const firstDir = (...dirs: string[]) => dirs.find((d) => existsSync(d)) ?? dirs[dirs.length - 1]!;
  // dist/pixel e dist/web: cópias feitas pelo build (pasta dist autossuficiente); depois, o monorepo
  const pixelDir = ctx.config.PIXEL_DIST_DIR || firstDir(path.join(here, 'pixel'), path.resolve(here, '../../../packages/pixel/dist'));
  const scripts: Record<string, string> = {
    '/pixel.js': 'pixel.js',
    '/utms.js': 'utms.js',
    '/checkout-loader.js': 'checkout-loader.js',
    '/checkout-loader-ic-only.js': 'checkout-loader.js',
  };
  // em memória e já comprimidos (brotli/gzip): resposta instantânea, sem ler o disco a cada visita
  const compiled = new Map<string, { raw: Buffer; br: Buffer; gz: Buffer; etag: string }>();
  const loadScript = (file: string) => {
    const p = path.join(pixelDir, file);
    if (!existsSync(p)) return null;
    let c = compiled.get(p);
    if (!c) {
      const raw = readFileSync(p);
      c = {
        raw,
        br: brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } }),
        gz: gzipSync(raw, { level: 9 }),
        etag: `"${createHash('sha256').update(raw).digest('base64url').slice(0, 16)}"`,
      };
      compiled.set(p, c);
    }
    return c;
  };
  for (const [route, file] of Object.entries(scripts)) {
    app.get(route, async (req, reply) => {
      const c = loadScript(file);
      if (!c) return reply.code(404).send('// build do pixel ausente');
      reply.header('Content-Type', 'application/javascript; charset=utf-8');
      // 1 h no navegador e no CDN; depois usa o que tem e revalida em segundo plano (ETag)
      reply.header('Cache-Control', 'public, max-age=3600, stale-while-revalidate=604800');
      reply.header('ETag', c.etag);
      reply.header('Vary', 'Accept-Encoding');
      reply.header('Access-Control-Allow-Origin', '*');
      reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
      reply.header('Timing-Allow-Origin', '*');
      if (req.headers['if-none-match'] === c.etag) return reply.code(304).send();
      const accept = String(req.headers['accept-encoding'] ?? '');
      if (/\bbr\b/.test(accept)) return reply.header('Content-Encoding', 'br').send(c.br);
      if (/\bgzip\b/.test(accept)) return reply.header('Content-Encoding', 'gzip').send(c.gz);
      return reply.send(c.raw);
    });
  }

  // Painel (SPA) servido pelo mesmo container quando WEB_DIST_DIR estiver definido.
  const webDir = ctx.config.WEB_DIST_DIR || firstDir(path.join(here, 'web', 'index.html'), path.resolve(here, '../../web/dist/index.html')).replace(/[\\/]index\.html$/, '');
  if (existsSync(path.join(webDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webDir, wildcard: false, maxAge: '1h', index: false,
      preCompressed: true, // entrega o .br/.gz gerado no build quando o navegador aceita
      setHeaders(res, filePath) {
        // service worker e manifest sempre revalidados (senão o celular fica com a versão antiga)
        if (/(?:^|[\\/])(?:sw\.js|manifest\.webmanifest)$/.test(filePath)) res.header('Cache-Control', 'no-cache');
        // app Android: baixa como arquivo (com o nome certo) e sempre a versão mais nova
        else if (/\.apk$/i.test(filePath)) {
          res.header('Content-Type', 'application/vnd.android.package-archive');
          res.header('Content-Disposition', 'attachment; filename="PayTracking.apk"');
          res.header('Cache-Control', 'no-cache');
        }
        // arquivos com hash no nome nunca mudam
        else if (/[\\/]assets[\\/]/.test(filePath)) res.header('Cache-Control', 'public, max-age=31536000, immutable');
      },
    });
    // verificação de propriedade do Google Search Console (meta tag na página inicial)
    const gsv = ctx.config.GOOGLE_SITE_VERIFICATION.replace(/[^\w-]/g, '');
    const indexHtml = readFileSync(path.join(webDir, 'index.html'), 'utf8')
      .replace('</head>', gsv ? `  <meta name="google-site-verification" content="${gsv}" />\n  </head>` : '</head>');
    const landing = await loadLandingSsr(webDir, [path.join(here, 'ssr', 'landing.js'), path.resolve(here, '../../web/dist-ssr/landing.js')],
      { priceMinor: ctx.config.PLAN_PRICE_MINOR, currency: 'BRL', trialDays: ctx.config.PLAN_TRIAL_DAYS },
      (err) => app.log.error({ err }, 'página de vendas pronta indisponível; o navegador vai desenhar'));
    app.setNotFoundHandler((req, reply) => {
      // arquivo de build inexistente (ex.: aba aberta durante um deploy pedindo um chunk antigo):
      // 404 de verdade, nunca o index.html — senão o navegador recebe HTML no lugar de JS
      // também qualquer outro arquivo (ex.: /.well-known/ai-catalog.json, /sitemap.xml): HTML com 200 no lugar de
      // JSON/XML quebra buscadores, agentes de IA e o Lighthouse ("Malformed JSON … <!doctype")
      const pathOnly = req.url.split('?')[0]!;
      const isAsset = /^\/assets\//.test(pathOnly) || pathOnly.startsWith('/.well-known/') || /\.[a-z0-9]{1,12}$/i.test(pathOnly);
      if (req.method === 'GET' && !isAsset && !req.url.startsWith('/v1/') && !req.url.startsWith('/api/')) {
        reply.header('Content-Security-Policy', [
          "default-src 'self'", "script-src 'self' https://connect.facebook.net", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com data:", "img-src 'self' data: https:", "connect-src 'self' https://www.facebook.com https://connect.facebook.net",
          "media-src 'self' data: blob:", "worker-src 'self'", "manifest-src 'self'", "object-src 'none'",
          "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'",
          ...(ctx.config.isProd ? ['upgrade-insecure-requests'] : []),
        ].join('; '));
        reply.header('Cross-Origin-Opener-Policy', 'same-origin');
        // por rota: robots/canonical/JSON-LD/conteúdo da página inicial, Markdown para agentes e 404 real para rota inexistente
        return renderSpa(ctx, req, reply, indexHtml, landing);
      }
      return reply.code(404).send({ error: { code: 'not_found', message: 'Rota não encontrada.' } });
    });
  }

  return app;
}
