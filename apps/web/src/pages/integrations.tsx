import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { CheckCircle2, ChevronDown, Code2, Download, EyeOff, FileCode2, KeyRound, Plug, Plus, Send, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PageHeader } from '../components/shell';
import { useToast } from '../components/toast';
import { Badge, Button, Callout, Card, CodeBlock, ConfirmButton, EmptyState, ErrorState, Field, Input, Modal, Select, Skeleton, Spinner, Switch } from '../components/ui';
import { del, get, patch, post } from '../lib/api';
import { buildPaytrackingPhp, checkoutEndpoint, downloadText } from '../lib/dispatch-php';
import { int, relative } from '../lib/format';
import { useSession } from '../lib/session';
import { mask, Name, useNamesHidden } from '../lib/privacy';
import { MetaUtmCard, UtmScriptCard } from '../components/meta-utm';

interface Integration {
  id: string; provider: string; providerLabel: string; authMethod: string; requiresSecret: boolean; configurableAmountUnit: boolean;
  name: string; tokenHint: string; secretConfigured: boolean; defaultPixelId: string | null; amountUnit: 'major' | 'minor'; active: boolean;
  lastReceivedAt: string | null; stats: Record<string, number> | null; sendToMeta: boolean;
}
interface Revealed { id: string; rotated?: boolean; url: string; token: string; provider: string; secret?: string; sendToMeta?: boolean }

/** Onde colar a URL em cada plataforma e, quando existe, onde está o segredo. */
const GUIDE: Record<string, { where: string; steps: string[]; secret?: string }> = {
  kiwify: { where: 'Kiwify → Apps → Webhooks → Adicionar', steps: ['Na Kiwify, abra Apps → Webhooks → Adicionar.', 'Cole a URL acima e salve o webhook.'], secret: 'Copie o “Token” que a Kiwify mostra no webhook e cole aqui.' },
  hotmart: { where: 'Hotmart → Ferramentas → Webhook', steps: ['Na Hotmart, abra Ferramentas → Webhook (versão 2.0).', 'Cole a URL acima e marque: compra aprovada, completa, reembolso, chargeback e cancelamento.'], secret: 'Copie o Hottok da Hotmart e cole aqui.' },
  cakto: { where: 'Cakto → Integrações → Webhooks', steps: ['Na Cakto, abra Integrações → Webhooks.', 'Cole a URL acima e salve.'], secret: 'Use aqui o mesmo “secret” do webhook na Cakto.' },
  kirvano: { where: 'Kirvano → Integrações → Webhooks', steps: ['Na Kirvano, abra Integrações → Webhooks.', 'Cole a URL acima e salve.'], secret: 'Use aqui o mesmo token do webhook na Kirvano.' },
  lowify: { where: 'Lowify → Integrações → Webhooks', steps: ['Na Lowify, abra Integrações → Webhooks.', 'Cole a URL acima e salve. Ela já autentica, não precisa de segredo.', 'Confira o valor (reais ou centavos) com um pagamento de teste.'] },
  wiapay: { where: 'Wiapay → Configurações → Webhooks', steps: ['Na Wiapay, abra Configurações → Webhooks.', 'Cole a URL acima e salve. Ela já autentica, não precisa de segredo.', 'Confira o valor (reais ou centavos) com um pagamento de teste.'] },
  ggcheckout: { where: 'GG Checkout → Configurações → Webhook', steps: ['Na GG Checkout, abra Configurações → Webhook → Criar Webhook → Adicionar integração.', 'Origem: Checkout · Produtos: Todos os produtos · Eventos: marque todos de Pix, Cartão e Assinatura renovada.', 'Cole a URL e o Secret acima e salve.'] },
  checkout: { where: 'No servidor do seu checkout', steps: ['Baixe o paytracking.php, suba na pasta dos webhooks e chame quando o PIX for gerado e quando for pago.'] },
};
const NO_DOUBLE = 'Para a Meta não contar a compra duas vezes, não cadastre este mesmo pixel no campo de Pixel do Facebook da plataforma: o PayTracking já envia o Purchase pela API, com os dados do clique no anúncio.';
const randomSecret = () => `whsec_${Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
/** Ordem da vitrine: as mais usadas primeiro. */
const ORDER = ['kiwify', 'hotmart', 'cakto', 'kirvano', 'ggcheckout', 'lowify', 'wiapay', 'checkout'];
interface Provider { provider: string; label: string; authMethod: string; requiresSecret: boolean; configurableAmountUnit: boolean }
const useProviders = () => {
  const q = useQuery<{ providers: Provider[] }>({ queryKey: ['providers'], queryFn: () => get('/v1/integrations/providers'), staleTime: 3_600_000 });
  const pos = (p: string) => (ORDER.indexOf(p) + 1 || 99);
  return [...(q.data?.providers ?? [])].sort((a, b) => pos(a.provider) - pos(b.provider));
};

// marcas: letras brancas sobre tons escuros (contraste ≥ 4,5:1)
const MARK: Record<string, { letter: string; cls: string }> = {
  checkout: { letter: '', cls: 'bg-gradient-to-br from-[#3b82f6] to-[#1d4ed8]' },
  kiwify: { letter: 'K', cls: 'bg-gradient-to-br from-emerald-600 to-emerald-800' },
  hotmart: { letter: 'H', cls: 'bg-gradient-to-br from-orange-600 to-red-700' },
  cakto: { letter: 'C', cls: 'bg-gradient-to-br from-sky-600 to-blue-800' },
  kirvano: { letter: 'Kv', cls: 'bg-gradient-to-br from-violet-600 to-purple-800' },
  lowify: { letter: 'L', cls: 'bg-gradient-to-br from-teal-600 to-cyan-800' },
  wiapay: { letter: 'W', cls: 'bg-gradient-to-br from-pink-600 to-rose-800' },
  ggcheckout: { letter: 'GG', cls: 'bg-gradient-to-br from-blue-600 to-blue-800' },
};
// logos oficiais das plataformas (public/brands); `fill` = a imagem já é um quadrado colorido e ocupa o bloco todo
const BRAND: Record<string, { src: string; fill?: boolean }> = {
  kiwify: { src: '/brands/kiwify.svg' },
  hotmart: { src: '/brands/hotmart.svg' },
  cakto: { src: '/brands/cakto.svg' },
  kirvano: { src: '/brands/kirvano.png' },
  lowify: { src: '/brands/lowify.png', fill: true },
  ggcheckout: { src: '/brands/ggcheckout.png', fill: true },
};
function ProviderMark({ provider, className }: { provider: string; className?: string }) {
  const b = BRAND[provider];
  if (b) {
    return (
      <span aria-hidden className={clsx('flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white shadow-sm ring-1 ring-inset ring-black/10', className ?? 'h-11 w-11')}>
        <img src={b.src} alt="" draggable={false} className={b.fill ? 'h-full w-full object-cover' : 'h-[68%] w-[68%] object-contain'} />
      </span>
    );
  }
  const m = MARK[provider] ?? { letter: provider[0]?.toUpperCase() ?? '?', cls: 'bg-surface-3' };
  return (
    <span aria-hidden className={clsx('flex shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white shadow-sm ring-1 ring-inset ring-white/10', m.cls, className ?? 'h-11 w-11')}>
      {provider === 'checkout' ? <Code2 className="h-5 w-5" /> : m.letter}
    </span>
  );
}

export default function IntegrationsPage() {
  useNamesHidden(); // redesenha ao ligar/desligar o olho (selects e títulos)
  const s = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const [revealed, setRevealed] = useState<Revealed | null>(null); // com o passo a passo aberto, confere a chegada do primeiro aviso
  const q = useQuery<{ integrations: Integration[] }>({ queryKey: ['integrations'], queryFn: () => get('/v1/integrations'), refetchInterval: revealed ? 4000 : false });
  const pixels = useQuery({ queryKey: ['pixels'], queryFn: () => get('/v1/pixels') });
  const [creating, setCreating] = useState<string | null>(null);
  const [secretFor, setSecretFor] = useState<Integration | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['integrations'] });
  const update = useMutation({ mutationFn: ({ id, body }: { id: string; body: object }) => patch(`/v1/integrations/${id}`, body), onSuccess: () => { toast.ok('Integração atualizada'); void refresh(); }, onError: (e) => toast.err(e) });
  const admin = s.can('admin');
  const pixelName = (id: string | null) => (pixels.data?.pixels ?? []).find((p: any) => p.id === id)?.name;

  // ?nova=1 (paleta de comandos) ou ?nova=checkout abre o assistente
  useEffect(() => {
    const v = sp.get('nova');
    if (v && admin) { if (v === '1') document.getElementById('plataformas')?.scrollIntoView({ behavior: 'smooth' }); else setCreating(v); const n = new URLSearchParams(sp); n.delete('nova'); setSp(n, { replace: true }); }
  }, [sp, admin, setSp]);

  return (
    <>
      <PageHeader title="Integrações" eyebrow="Configuração" description="Conecte onde você vende. Só entra como venda o pagamento aprovado." />

      {revealed && <RevealedPanel key={revealed.token} r={revealed} integ={(q.data?.integrations ?? []).find((i) => i.id === revealed.id)} onSaved={refresh} onDone={() => setRevealed(null)} />}

      {q.isError ? <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card>
        : !q.data ? <div className="grid gap-4 xl:grid-cols-2"><Skeleton className="h-64" /><Skeleton className="h-64" /></div>
        : q.data.integrations.length === 0 ? (!admin && <Card><EmptyState icon={<Plug />} title="Nenhuma integração" description="Peça ao administrador da conta para conectar a plataforma de pagamento." /></Card>)
        : (
          <div className="grid gap-5 xl:grid-cols-2">
            {q.data.integrations.map((i) => {
              const missingSecret = i.requiresSecret && !i.secretConfigured;
              const rejected = i.stats?.rejected ?? 0;
              return (
                <article key={i.id} className="card card-interactive p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <ProviderMark provider={i.provider} />
                      <div className="min-w-0"><h2 className="truncate font-semibold">{i.name}</h2><p className="truncate text-xs text-muted">{i.name === i.providerLabel ? 'Avisos de venda por webhook' : i.providerLabel}</p></div>
                    </div>
                    <div className="flex items-center gap-2">
                      {i.active && !i.sendToMeta && <Badge tone="info"><EyeOff className="h-3 w-3" aria-hidden />Modo sombra</Badge>}
                      <Badge tone={i.active ? (missingSecret ? 'warn' : i.lastReceivedAt ? 'ok' : 'info') : 'neutral'} dot>{!i.active ? 'Pausada' : missingSecret ? 'Falta o segredo' : i.lastReceivedAt ? 'Ativa' : 'Aguardando 1ª venda'}</Badge>
                      {admin && <Switch checked={i.active} label={`Ativar ${i.name}`} onChange={(v) => update.mutate({ id: i.id, body: { active: v } })} />}
                    </div>
                  </div>

                  <div className="mt-5 grid grid-cols-3 items-stretch gap-2">
                    <Metric label="Processados (7 dias)" value={int(i.stats?.processed ?? 0)} />
                    <Metric label="Rejeitados" value={int(rejected)} tone={rejected > 0 ? 'err' : undefined} />
                    <Metric label="Último webhook" value={relative(i.lastReceivedAt)} small />
                  </div>

                  <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 text-[13px]">
                    <dt className="text-muted">Token</dt><dd className="font-mono">{i.tokenHint}</dd>
                    <dt className="text-muted">Segredo</dt><dd>{i.secretConfigured ? <span className="inline-flex items-center gap-1 text-ok"><ShieldCheck className="h-3.5 w-3.5" aria-hidden />configurado</span> : i.requiresSecret ? <span className="text-err">obrigatório</span> : 'opcional'}</dd>
                    <dt className="text-muted">Pixel padrão</dt><dd className="truncate"><Name kind="pixel" value={pixelName(i.defaultPixelId)} fallback="por produto" /></dd>
                    {i.configurableAmountUnit && <><dt className="text-muted">Unidade do valor</dt><dd>{i.amountUnit === 'minor' ? 'centavos' : 'reais'}</dd></>}
                  </dl>
                  <div className={clsx('mt-4 flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3', i.sendToMeta ? 'border-border bg-surface-2/40' : 'border-info/30 bg-info/[0.06]')}>
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-[13px] font-semibold">{i.sendToMeta ? <Send className="h-3.5 w-3.5 text-primary" aria-hidden /> : <EyeOff className="h-3.5 w-3.5 text-info" aria-hidden />}{i.sendToMeta ? 'Enviando à Meta' : 'Modo sombra: registra sem enviar à Meta'}</p>
                      <p className="mt-0.5 text-xs text-muted">{i.sendToMeta ? 'Vendas aprovadas viram Purchase na Conversions API.' : 'Use enquanto o sistema antigo ainda envia as conversões. Ao ligar, só as vendas novas são enviadas.'}</p>
                    </div>
                    {admin && <Switch checked={i.sendToMeta} label={`Enviar vendas de ${i.name} à Meta`} onChange={(v) => update.mutate({ id: i.id, body: { sendToMeta: v } })} />}
                  </div>
                  <details className="group mt-3 text-xs text-muted">
                    <summary className="inline-flex cursor-pointer list-none items-center gap-1 font-semibold text-primary [&::-webkit-details-marker]:hidden">Como configurar<ChevronDown className="h-3.5 w-3.5 transition group-open:rotate-180" aria-hidden /></summary>
                    <p className="mt-2 leading-relaxed">{GUIDE[i.provider]?.where}. {GUIDE[i.provider]?.secret} {i.provider !== 'checkout' && NO_DOUBLE} A URL completa só aparece na criação: se perdeu, use “Novo token”.</p>
                  </details>

                  {admin && (
                    <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4">
                      {i.provider === 'checkout' && (
                        <Button size="sm" icon={<Download className="h-4 w-4" />} title="O token só aparece na criação: o arquivo vem sem ele (defina PAYTRACKING_TOKEN). Para um arquivo completo, use “Novo token”."
                          onClick={() => downloadText('paytracking.php', buildPaytrackingPhp({ webhookUrl: checkoutEndpoint(location.origin), token: null }))}>
                          <span className="sm:hidden">Baixar PHP</span><span className="hidden sm:inline">Baixar paytracking.php (sem token)</span>
                        </Button>
                      )}
                      <Button size="sm" icon={<KeyRound className="h-4 w-4" />} onClick={() => setSecretFor(i)}>{i.secretConfigured ? 'Trocar segredo' : 'Definir segredo'}</Button>
                      <Select aria-label="Pixel padrão" className="h-8 w-[180px] rounded-lg text-base sm:text-[13px]" value={i.defaultPixelId ?? ''} onChange={(e) => update.mutate({ id: i.id, body: { defaultPixelId: e.target.value || null } })}>
                        <option value="">Pixel: por produto</option>
                        {(pixels.data?.pixels ?? []).map((p: any) => <option key={p.id} value={p.id}>{mask('pixel', p.name)}</option>)}
                      </Select>
                      {i.configurableAmountUnit && (
                        <Select aria-label="Unidade do valor" className="h-8 w-[150px] rounded-lg text-base sm:text-[13px]" value={i.amountUnit} onChange={(e) => update.mutate({ id: i.id, body: { amountUnit: e.target.value } })}>
                          <option value="major">Valor em reais</option><option value="minor">Valor em centavos</option>
                        </Select>
                      )}
                      <ConfirmButton size="sm" title="Gerar nova URL e token?" description="A URL e o token atuais deixam de funcionar imediatamente. Atualize no gateway (ou baixe o PHP de novo)." confirmLabel="Gerar"
                        onConfirm={async () => { const r = await post(`/v1/integrations/${i.id}/rotate-token`); setRevealed({ id: i.id, rotated: true, url: r.webhookUrl, token: r.token, provider: i.provider }); }}>Novo token</ConfirmButton>
                      <ConfirmButton size="sm" variant="ghost" danger title={`Excluir ${i.name}?`} description="Webhooks enviados para esta URL passam a ser recusados." confirmLabel="Excluir"
                        onConfirm={async () => { await del(`/v1/integrations/${i.id}`); await refresh(); }}>Excluir</ConfirmButton>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}

      {admin && <PlatformGallery connected={(q.data?.integrations ?? []).map((i) => i.provider)} onPick={setCreating} />}

      <h2 className="mb-4 mt-10 text-lg font-semibold">Para cada venda aparecer com o anúncio certo</h2>
      <MetaUtmCard className="mb-6" />
      <UtmScriptCard />

      {creating && <CreateModal provider={creating} pixels={pixels.data?.pixels ?? []} onClose={() => setCreating(null)} onCreated={(r) => { setCreating(null); setRevealed(r); void refresh(); }} />}
      {secretFor && <SecretModal integ={secretFor} onClose={() => setSecretFor(null)} onSave={async (secret) => { await update.mutateAsync({ id: secretFor.id, body: { secret } }); setSecretFor(null); }} />}
    </>
  );
}

function Metric({ label, value, tone, small }: { label: string; value: string; tone?: 'err'; small?: boolean }) {
  return (
    <div className="rounded-xl border border-border bg-surface-2/50 px-3 py-2.5">
      <p className="text-[11px] leading-tight text-muted sm:truncate">{label}</p>
      <p className={clsx('num mt-1 font-semibold leading-tight sm:truncate', small ? 'text-[13px]' : 'text-lg', tone === 'err' && 'text-err')}>{value}</p>
    </div>
  );
}

/** Vitrine: a pessoa clica na plataforma que já usa. */
function PlatformGallery({ connected, onPick }: { connected: string[]; onPick: (provider: string) => void }) {
  const list = useProviders();
  return (
    <section id="plataformas" className="scroll-mt-20 pt-2" aria-labelledby="plataformas-t">
      <h2 id="plataformas-t" className={clsx('text-lg font-semibold', connected.length > 0 && 'mt-8')}>{connected.length ? 'Conectar outra plataforma' : 'Onde você vende?'}</h2>
      <p className="mt-0.5 text-sm text-muted">Clique na plataforma, copie a URL e cole lá. Leva cerca de 2 minutos.</p>
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
        {list.length === 0 && Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-[76px]" />)}
        {list.map((p) => {
          const n = connected.filter((c) => c === p.provider).length;
          return (
            <button key={p.provider} type="button" onClick={() => onPick(p.provider)} aria-label={`Conectar ${p.label}`}
              className="card card-interactive group flex items-center gap-3 p-3.5 text-left sm:p-4">
              <ProviderMark provider={p.provider} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold leading-tight">{p.label}</span>
                <span className={clsx('mt-1 block text-xs', n ? 'text-ok' : 'text-muted')}>{n ? (n > 1 ? `${n} conectadas` : 'Conectada') : 'Conectar'}</span>
              </span>
              <Plus className="hidden h-4 w-4 shrink-0 text-subtle transition group-hover:text-primary sm:block" aria-hidden />
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** Passo a passo depois de criar: colar a URL, salvar o segredo e ver o primeiro aviso chegar. */
function ConnectSteps({ r, integ, onSaved }: { r: Revealed; integ?: Integration; onSaved: () => void }) {
  const toast = useToast();
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const g = GUIDE[r.provider];
  const needsSecret = !!g?.secret;
  const saved = !!integ?.secretConfigured;
  const received = !!integ?.lastReceivedAt;
  const rejected = integ?.stats?.rejected ?? 0;
  const Step = ({ n, done, title, children }: { n: number; done?: boolean; title: string; children: ReactNode }) => (
    <li className="flex gap-3 sm:gap-4">
      <span className={clsx('flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold', done ? 'bg-ok/15 text-ok' : 'bg-primary/15 text-primary')}>{done ? <CheckCircle2 className="h-4 w-4" aria-label="Feito" /> : n}</span>
      <div className="min-w-0 flex-1 pt-1"><h3 className="font-semibold">{title}</h3><div className="mt-2 space-y-3 text-sm text-muted">{children}</div></div>
    </li>
  );
  return (
    <ol className="relative mt-6 space-y-7">
      {Step({ n: 1, title: 'Cole esta URL na plataforma', children: <>
        <CodeBlock label="URL do webhook" code={r.url} />
        {r.provider === 'ggcheckout' && r.secret && <CodeBlock label="Secret" code={r.secret} />}
        <ul className="space-y-1.5">{g?.steps.map((t) => <li key={t} className="flex gap-2"><span aria-hidden>•</span><span>{t}</span></li>)}</ul>
        <p className="text-xs">{NO_DOUBLE}</p>
      </> })}
      {needsSecret && Step({ n: 2, done: saved, title: saved ? 'Segredo salvo' : 'Cole o segredo aqui', children: saved ? <p>Só avisos verdadeiros da plataforma são aceitos.</p> : <>
        <p>{g!.secret}</p>
        <form className="flex max-w-xl gap-2" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true);
          try { await patch(`/v1/integrations/${r.id}`, { secret }); setSecret(''); toast.ok('Segredo salvo'); onSaved(); } catch (x) { toast.err(x); } finally { setBusy(false); }
        }}>
          <Input aria-label="Segredo do webhook" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
          <Button type="submit" variant="primary" loading={busy} disabled={secret.trim().length < 4}>Salvar</Button>
        </form>
        <p className="text-xs">Sem ele, os avisos são recusados por segurança e nenhuma venda entra.</p>
      </> })}
      {!r.rotated && Step({ n: needsSecret ? 3 : 2, done: received, title: received ? 'Primeiro aviso recebido. Tudo pronto!' : 'Aguardando o primeiro aviso…', children: received ? <p>As próximas vendas aparecem sozinhas em Vendas.</p> : <>
        <p className="flex items-center gap-2"><Spinner className="h-4 w-4 shrink-0" />Faça uma venda de teste. Esta tela avisa sozinha quando chegar.</p>
        {rejected > 0 && <p className="text-warn">Chegou um aviso, mas ele foi recusado: {saved ? 'o segredo não confere com o da plataforma.' : 'falta salvar o segredo no passo 2.'}</p>}
      </> })}
    </ol>
  );
}

function RevealedPanel({ r, integ, onSaved, onDone }: { r: Revealed; integ?: Integration; onSaved: () => void; onDone: () => void }) {
  const isCheckout = r.provider === 'checkout';
  const endpoint = checkoutEndpoint(r.url);
  const [downloaded, setDownloaded] = useState(false);
  const top = useRef<HTMLElement>(null);
  // o painel entra acima da lista: leva a pessoa até ele, senão o passo a passo fica fora da tela
  useEffect(() => { top.current?.scrollIntoView({ block: 'start' }); }, []);
  return (
    <section ref={top} className="card relative mb-6 scroll-mt-20 overflow-hidden border-ok/30 p-5 animate-slide-up sm:p-6">
      <div className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-ok/10 blur-3xl" aria-hidden />
      <div className="relative flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <ProviderMark provider={r.provider} className="h-10 w-10" />
          <div>
            <h2 className="text-lg font-semibold">{isCheckout ? 'Checkout próprio criado' : r.rotated ? 'Nova URL gerada' : `Conectar ${integ?.providerLabel ?? 'plataforma'}`}</h2>
            <p className="text-sm text-muted">{isCheckout ? 'Copie agora: o token não será exibido novamente.' : 'Copie a URL agora: ela não será exibida de novo.'}</p>
          </div>
        </div>
        <Button size="sm" onClick={onDone}>Concluído</Button>
      </div>

      {isCheckout ? (
        <div className="relative mt-6 grid gap-6 lg:grid-cols-2">
          <div className="space-y-4">
            <div className="rounded-2xl border border-primary/25 bg-primary/[0.06] p-5">
              <p className="flex items-center gap-2 text-sm font-semibold"><FileCode2 className="h-4 w-4 text-primary" aria-hidden />1. Baixe o paytracking.php já configurado</p>
              <p className="mt-1 text-xs text-muted">Gerado no seu navegador com a URL, o token{r.secret ? ' e o segredo' : ''} desta integração. É um arquivo novo e independente: pode ficar ao lado do paytrack_dispatch.php antigo sem misturar nada. Guarde como um segredo.</p>
              <Button variant="primary" className="mt-4 w-full" icon={downloaded ? <CheckCircle2 className="h-4 w-4" /> : <Download className="h-4 w-4" />}
                onClick={() => { downloadText('paytracking.php', buildPaytrackingPhp({ webhookUrl: endpoint, token: r.token, secret: r.secret })); setDownloaded(true); }}>
                {downloaded ? 'Baixado — baixar de novo' : 'Baixar paytracking.php'}
              </Button>
              {!r.secret && <p className="mt-3 text-xs text-warn">Sem segredo: qualquer pessoa com o token consegue enviar vendas. Defina um segredo no cartão da integração e baixe o arquivo de novo.</p>}
            </div>
            {r.sendToMeta === false && (
              <Callout tone="info" title="Modo sombra ligado">As vendas serão registradas aqui, mas nada vai para a Meta enquanto o sistema antigo estiver ativo. Quando trocar, ligue “Enviar à Meta” no cartão da integração.</Callout>
            )}
            <CodeBlock label="URL (Authorization: Bearer)" code={endpoint} />
            <CodeBlock label="Token" code={r.token} />
          </div>
          <div className="space-y-4">
            <p className="text-sm font-semibold">2. Suba na pasta dos webhooks e inclua no topo</p>
            <CodeBlock label="webhook do gateway (EFI, Woovi…)" code={"require_once __DIR__ . '/paytracking.php';"} />
            <p className="text-sm font-semibold">3. Chame nos momentos certos</p>
            <CodeBlock label="PIX gerado · pago · estorno · expirado" code={[
              '// PIX/boleto gerado → venda pendente (não vira Purchase)',
              "\\PayTracking\\Checkout::pixGerado($transacao, 'efi');",
              '',
              '// PIX pago → venda aprovada → Purchase na Meta (com order bumps via $pdo)',
              "\\PayTracking\\Checkout::pagamentoAprovado($transacao, $pdo, 'efi');",
              '',
              '// estorno do pagamento',
              "\\PayTracking\\Checkout::reembolso($transacao, 'efi');",
              '',
              '// PIX expirado / pedido cancelado antes de pagar',
              "\\PayTracking\\Checkout::cancelado($transacao, 'efi');",
            ].join('\n')} />
            <p className="text-xs text-muted">Nunca interrompe o seu checkout: retorna <code className="font-mono">true</code>/<code className="font-mono">false</code> e registra o motivo em <code className="font-mono">logs/paytracking.log</code>. Pode manter as chamadas do arquivo antigo enquanto migra — o Purchase usa o mesmo event_id, então a Meta conta uma venda só.</p>
          </div>
        </div>
      ) : (
        <ConnectSteps r={r} integ={integ} onSaved={onSaved} />
      )}
    </section>
  );
}

function CreateModal({ provider, pixels, onClose, onCreated }: { provider: string; pixels: any[]; onClose: () => void; onCreated: (r: Revealed) => void }) {
  const toast = useToast();
  const [secret, setSecret] = useState('');
  const [pixel, setPixel] = useState('');
  const [unit, setUnit] = useState<'major' | 'minor'>('major');
  const [sendToMeta, setSendToMeta] = useState(true);
  const [busy, setBusy] = useState(false);
  const meta = useProviders().find((p) => p.provider === provider);
  const isCheckout = provider === 'checkout';
  return (
    <Modal open size="lg" onClose={onClose} title={`Conectar ${meta?.label ?? 'plataforma'}`} description={isCheckout ? GUIDE.checkout!.steps[0] : 'Confira as opções e gere a sua URL. O próximo passo mostra onde colar.'} footer={<>
      <Button variant="ghost" onClick={onClose}>Cancelar</Button>
      <Button variant="primary" loading={busy} disabled={secret.length > 0 && secret.length < 4} onClick={async () => {
        setBusy(true);
        try {
          const sec = provider === 'ggcheckout' ? randomSecret() : secret || undefined; // na GG quem define o Secret somos nós
          const r = await post('/v1/integrations', { provider, secret: sec, defaultPixelId: pixel || undefined, amountUnit: unit, sendToMeta });
          onCreated({ id: r.integration.id, url: r.webhookUrl, token: r.token, provider, secret: sec, sendToMeta });
        } catch (e) { toast.err(e); } finally { setBusy(false); }
      }}>{isCheckout ? 'Criar integração' : 'Gerar minha URL'}</Button>
    </>}>
      <div className="space-y-5">
        {isCheckout && (
          <Field label="Segredo de assinatura (recomendado)" htmlFor="sec" hint="Vai junto no paytracking.php. Com ele, o PayTracking só aceita envios assinados com HMAC-SHA256.">
            <div className="flex gap-2">
              <Input id="sec" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
              <Button onClick={() => setSecret(randomSecret())}>Gerar</Button>
            </div>
          </Field>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Pixel padrão" htmlFor="px" hint="Usado quando o produto da venda não estiver em nenhum pixel.">
            <Select id="px" value={pixel} onChange={(e) => setPixel(e.target.value)}>
              <option value="">Somente por produto</option>
              {pixels.map((p) => <option key={p.id} value={p.id}>{mask('pixel', p.name)}</option>)}
            </Select>
          </Field>
          {meta?.configurableAmountUnit && (
            <Field label="Unidade do valor enviado" htmlFor="unit" hint="O sistema não adivinha: confirme com um pagamento de teste.">
              <Select id="unit" value={unit} onChange={(e) => setUnit(e.target.value as 'major' | 'minor')}><option value="major">Reais (197.00)</option><option value="minor">Centavos (19700)</option></Select>
            </Field>
          )}
        </div>
        <div className={clsx('flex items-start justify-between gap-4 rounded-2xl border p-4', sendToMeta ? 'border-border' : 'border-info/30 bg-info/[0.06]')}>
          <div>
            <p className="text-sm font-semibold">Enviar vendas à Meta (Conversions API)</p>
            <p className="mt-1 text-xs text-muted">{sendToMeta
              ? 'Desligue se outro sistema (ex.: o PayTracking antigo) ainda envia estas conversões: as vendas ficam registradas aqui em modo sombra, sem duplicar nada na Meta.'
              : 'Modo sombra: tudo é registrado e aparece no painel, mas nada vai para a Meta. Ligue quando o sistema antigo for desativado.'}</p>
          </div>
          <Switch checked={sendToMeta} label="Enviar vendas à Meta" onChange={setSendToMeta} />
        </div>
        {isCheckout && <Callout tone="info" title="Order bumps, UTMs e event_id já incluídos">O paytracking.php lê os bumps da tabela transacoes_adicionais e reaproveita o purchase_event_id salvo pelo seu checkout, para a Meta deduplicar com o Pixel.</Callout>}
      </div>
    </Modal>
  );
}

function SecretModal({ integ, onClose, onSave }: { integ: Integration; onClose: () => void; onSave: (s: string | null) => Promise<void> }) {
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal open onClose={onClose} title={`Segredo — ${integ.name}`} description={integ.authMethod} footer={<>
      {!integ.requiresSecret && integ.secretConfigured && <Button variant="ghost" onClick={async () => { setBusy(true); await onSave(null).finally(() => setBusy(false)); }}>Remover segredo</Button>}
      <Button variant="primary" loading={busy} disabled={v.length < 4} onClick={async () => { setBusy(true); await onSave(v).finally(() => setBusy(false)); }}>Salvar</Button>
    </>}>
      <Field label="Novo segredo" htmlFor="ns" hint={integ.provider === 'checkout' ? 'Depois de salvar, baixe o paytracking.php de novo (ou defina PAYTRACKING_SECRET com o mesmo valor). Armazenado criptografado.' : 'Armazenado criptografado. Nunca é exibido novamente.'}>
        <Input id="ns" type="password" autoComplete="off" value={v} onChange={(e) => setV(e.target.value)} />
      </Field>
    </Modal>
  );
}
