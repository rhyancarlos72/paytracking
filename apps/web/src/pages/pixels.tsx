import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { CheckCircle2, ChevronDown, Code2, ExternalLink, Plus, Target } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { PageHeader } from '../components/shell';
import { useToast } from '../components/toast';
import { Badge, Button, Card, CodeBlock, ConfirmButton, EmptyState, ErrorState, Field, Input, Modal, Segmented, Select, Skeleton, Spinner, Switch } from '../components/ui';
import { del, get, post, put } from '../lib/api';
import { relative } from '../lib/format';
import { useSession } from '../lib/session';
import { mask, Name, useNamesHidden } from '../lib/privacy';

const CURRENCIES = ['BRL', 'EUR', 'USD', 'GBP', 'CHF', 'CAD', 'AUD', 'MXN', 'ARS', 'CLP', 'COP', 'PEN', 'PYG', 'UYU', 'JPY', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'RON', 'TRY', 'ZAR', 'AED', 'INR'];
const COUNTRIES = ['BR', 'PT', 'ES', 'IT', 'FR', 'DE', 'NL', 'BE', 'IE', 'AT', 'CH', 'GB', 'US', 'CA', 'MX', 'AR', 'CL', 'CO', 'PE', 'PY', 'UY', 'AU', 'JP', 'PL', 'SE', 'NO', 'DK', 'FI', 'TR', 'ZA', 'AE', 'IN'];

interface Pixel {
  id: string; name: string; metaPixelId: string; capiTokenConfigured: boolean; testEventCode: string | null; currency: string; country: string;
  publicKey: string; active: boolean; icRuleType: string; icRuleValue: string | null; sendRefundEvent: boolean; productIds: string[];
  snippets: { salesPage: string; salesPageWithClickIc: string; checkoutPage: string; globalCheckoutLoader: string };
}

interface Activity { lastVisitAt: string | null; lastVisitPage: string | null; lastCheckoutAt: string | null }
const useActivity = (id: string, live = false) => useQuery<Activity>({
  queryKey: ['pixel-activity', id], queryFn: ({ signal }) => get(`/v1/pixels/${id}/activity`, signal),
  staleTime: live ? 0 : 60_000, refetchInterval: (q) => (live && !(q.state.data?.lastVisitAt && q.state.data.lastCheckoutAt) ? 5000 : false),
});

const schema = z.object({
  name: z.string().trim().min(1, 'Informe um nome').max(120),
  metaPixelId: z.string().trim().regex(/^\d{6,32}$/, 'Apenas dígitos (6 a 32)'),
  capiToken: z.string().trim().max(1000).optional(),
  testEventCode: z.string().trim().max(64).optional(),
  currency: z.string(),
  country: z.string(),
  productIds: z.string().max(5000).optional(),
  icRuleType: z.enum(['none', 'contains', 'equals', 'starts_with']),
  icRuleValue: z.string().max(500).optional(),
  sendRefundEvent: z.boolean(),
});
type Form = z.infer<typeof schema>;

export default function PixelsPage() {
  useNamesHidden(); // redesenha ao ligar/desligar o olho (selects e títulos)
  const s = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery<{ pixels: Pixel[] }>({ queryKey: ['pixels'], queryFn: () => get('/v1/pixels') });
  const [editing, setEditing] = useState<Pixel | 'new' | null>(null);
  const [install, setInstall] = useState<Pixel | null>(null);
  const [sp, setSp] = useSearchParams();
  useEffect(() => {
    if (sp.get('novo') && s.can('admin')) { setEditing('new'); const n = new URLSearchParams(sp); n.delete('novo'); setSp(n, { replace: true }); }
  }, [sp, s, setSp]);
  // atalho do Resumo: abre direto o passo a passo do script
  useEffect(() => {
    if (!sp.get('instalar') || !q.data) return;
    setInstall(q.data.pixels.find((p) => p.active) ?? q.data.pixels[0] ?? null);
    const n = new URLSearchParams(sp); n.delete('instalar'); setSp(n, { replace: true });
  }, [sp, q.data, setSp]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['pixels'] });
  const toggle = useMutation({ mutationFn: (id: string) => post(`/v1/pixels/${id}/toggle`), onSuccess: refresh, onError: (e) => toast.err(e) });
  const verify = useMutation({
    mutationFn: (id: string) => post<{ ok: boolean; message: string }>(`/v1/pixels/${id}/verify`),
    onSuccess: (r) => (r.ok ? toast.ok('Conexão com a Meta confirmada', r.message) : toast.err(new Error(r.message), 'Não deu para confirmar o pixel com a Meta')),
    onError: (e) => toast.err(e),
  });
  const admin = s.can('admin');
  return (
    <>
      <PageHeader title="Pixels" description="É o pixel que mostra para a Meta quem visitou, foi ao checkout e comprou."
        actions={admin && <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>Novo pixel</Button>} />
      {q.isError ? <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card>
        : !q.data ? <div className="grid gap-4 md:grid-cols-2"><Skeleton className="h-48" /><Skeleton className="h-48" /></div>
        : q.data.pixels.length === 0 ? <Card><EmptyState icon={<Target className="h-5 w-5" />} title="Crie seu primeiro pixel" description="Você só precisa do ID do pixel e do token de acesso. Os dois ficam no Gerenciador de Eventos da Meta."
            action={admin && <Button variant="primary" onClick={() => setEditing('new')}>Criar pixel</Button>} /></Card>
        : (
          <div className="grid gap-4 xl:grid-cols-2">
            {q.data.pixels.map((p) => (
              <div key={p.id} className="card card-interactive p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className={p.active ? 'icon-tile-primary h-11 w-11' : 'icon-tile h-11 w-11'} aria-hidden><Target className="h-5 w-5" /></span>
                    <div className="min-w-0">
                    <p className="truncate font-semibold"><Name kind="pixel" value={p.name} /></p>
                    <p className="mt-0.5 font-mono text-xs text-muted">Pixel {p.metaPixelId}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={p.active ? 'ok' : 'neutral'} dot>{p.active ? 'Ativo' : 'Inativo'}</Badge>
                    {admin && <Switch checked={p.active} label={`${p.active ? 'Desativar' : 'Ativar'} ${mask('pixel', p.name)}`} onChange={() => toggle.mutate(p.id)} />}
                  </div>
                </div>
                <PixelFacts p={p} />
                <div className="mt-5 flex flex-wrap gap-2">
                  <Button size="sm" variant="primary" icon={<Code2 className="h-4 w-4" />} onClick={() => setInstall(p)}>Instalar script</Button>
                  {admin && <Button size="sm" onClick={() => setEditing(p)}>Editar</Button>}
                  {admin && <Button size="sm" icon={<CheckCircle2 className="h-4 w-4" />} loading={verify.isPending && verify.variables === p.id} onClick={() => verify.mutate(p.id)}>Testar conexão</Button>}
                  {admin && <ConfirmButton size="sm" variant="ghost" danger title={`Excluir o pixel "${mask('pixel', p.name)}"?`} confirmLabel="Excluir"
                    description="Eventos na fila deste pixel serão descartados. O histórico de vendas é preservado."
                    onConfirm={async () => { await del(`/v1/pixels/${p.id}`); toast.ok('Pixel excluído'); await refresh(); }}>Excluir</ConfirmButton>}
                </div>
              </div>
            ))}
          </div>
        )}
      {editing && <PixelForm pixel={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={async (p) => { await refresh(); setEditing(null); if (editing === 'new') { setInstall(p); verify.mutate(p.id); } }} />}
      {install && <InstallModal pixel={install} onClose={() => setInstall(null)} />}
    </>
  );
}

function PixelForm({ pixel, onClose, onSaved }: { pixel: Pixel | null; onClose: () => void; onSaved: (p: Pixel) => void }) {
  const toast = useToast();
  const f = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: pixel ? {
      name: pixel.name, metaPixelId: pixel.metaPixelId, capiToken: '', testEventCode: pixel.testEventCode ?? '', currency: pixel.currency, country: pixel.country,
      productIds: pixel.productIds.join(', '), icRuleType: pixel.icRuleType as Form['icRuleType'], icRuleValue: pixel.icRuleValue ?? '', sendRefundEvent: pixel.sendRefundEvent,
    } : { currency: 'BRL', country: 'BR', icRuleType: 'none', sendRefundEvent: true },
  });
  const err = f.formState.errors;
  const ic = f.watch('icRuleType');
  const submit = f.handleSubmit(async (v) => {
    if (!pixel && !v.capiToken) { f.setError('capiToken', { message: 'Cole o token de acesso da Meta' }); return; }
    const body = {
      ...v, capiToken: v.capiToken || undefined, testEventCode: v.testEventCode || null,
      productIds: (v.productIds ?? '').split(/[\s,;]+/).filter(Boolean), icRuleValue: v.icRuleType === 'none' ? null : v.icRuleValue,
    };
    try {
      const r = pixel ? await put<{ pixel: Pixel }>(`/v1/pixels/${pixel.id}`, body) : await post<{ pixel: Pixel }>('/v1/pixels', body);
      toast.ok(pixel ? 'Pixel atualizado' : 'Pixel criado');
      onSaved(r.pixel);
    } catch (e) { toast.err(e); }
  });
  return (
    <Modal open onClose={onClose} size="lg" title={pixel ? `Editar ${pixel.name}` : 'Novo pixel'} description={pixel ? undefined : 'Depois de salvar, conferimos a conexão com a Meta e mostramos o script pronto para colar.'}
      footer={<><Button variant="ghost" onClick={onClose}>Cancelar</Button><Button variant="primary" loading={f.formState.isSubmitting} onClick={submit}>Salvar</Button></>}>
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={submit}>
        <Field label="Nome" htmlFor="n" hint="Só para você identificar aqui." error={err.name?.message}><Input id="n" {...f.register('name')} placeholder="Ex.: Curso Premium" /></Field>
        <Field label="ID do pixel" htmlFor="pid" hint="Só números. Gerenciador de Eventos → seu pixel." error={err.metaPixelId?.message}><Input id="pid" inputMode="numeric" {...f.register('metaPixelId')} /></Field>
        <div className="sm:col-span-2">
          <Field label="Token de acesso da Meta" htmlFor="tok" error={err.capiToken?.message}
            hint={pixel ? 'Deixe em branco para manter o token atual. Ele nunca é exibido após salvo.' : 'Gerenciador de Eventos → seu pixel → Configurações → Gerar token de acesso.'}>
            <Input id="tok" type="password" autoComplete="off" {...f.register('capiToken')} placeholder={pixel ? '•••••••• (configurado)' : 'EAAG…'} />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="IDs dos produtos (opcional)" htmlFor="prod" hint="Tem um pixel só? Pode deixar vazio. Com mais de um, separe por vírgula: vendas desses produtos são enviadas a este pixel. O mesmo produto pode estar em mais de um pixel: a venda vai para o pixel da página que o comprador visitou.">
            <Input id="prod" {...f.register('productIds')} placeholder="9452226, 1234567" />
          </Field>
        </div>
        <details className="group sm:col-span-2" open={!!err.icRuleValue || undefined}>
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-sm font-semibold text-primary [&::-webkit-details-marker]:hidden">Opções avançadas<ChevronDown className="h-4 w-4 transition group-open:rotate-180" aria-hidden /></summary>
          <p className="mt-1 text-xs text-muted">Moeda, país, regra do checkout e código de teste. Vende no Brasil em reais? Não precisa mexer.</p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label="Moeda dos eventos" htmlFor="cur" hint="Usada quando o gateway não informa a moeda."><Select id="cur" {...f.register('currency')}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Select></Field>
        <Field label="País de venda" htmlFor="cty"><Select id="cty" {...f.register('country')}>{COUNTRIES.map((c) => <option key={c}>{c}</option>)}</Select></Field>
        <Field label="Quando contar a ida ao checkout" htmlFor="icr" hint="Vale para o script com registro no clique.">
          <Select id="icr" {...f.register('icRuleType')}>
            <option value="none">Automático (recomendado)</option>
            <option value="contains">Link do botão contém…</option>
            <option value="equals">Link do botão igual a…</option>
            <option value="starts_with">Link do botão começa com…</option>
          </Select>
        </Field>
        {ic !== 'none' ? <Field label="Link ou parte do link" htmlFor="icv"><Input id="icv" {...f.register('icRuleValue')} placeholder="pay.hotmart.com" /></Field> : <div />}
        <Field label="Código de teste da Meta" htmlFor="tec" hint="Só para testar no Gerenciador de Eventos (test_event_code). Apague depois."><Input id="tec" {...f.register('testEventCode')} placeholder="TEST12345" /></Field>
        <div className="flex items-end gap-3 pb-1">
          <Switch checked={f.watch('sendRefundEvent')} onChange={(v) => f.setValue('sendRefundEvent', v)} label="Avisar a Meta sobre reembolsos" />
          <span className="text-sm">Avisar a Meta sobre reembolsos</span>
        </div>
          </div>
        </details>
      </form>
    </Modal>
  );
}

function PixelFacts({ p }: { p: Pixel }) {
  const a = useActivity(p.id).data;
  const seen = (at: string | null | undefined, none: string) => (a === undefined ? '…' : at ? <span className="text-ok">recebendo · {relative(at)}</span> : <span className="text-muted">{none}</span>);
  return (
    <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-[13px]">
      <dt className="text-muted">Token da Meta</dt><dd>{p.capiTokenConfigured ? <span className="text-ok">salvo</span> : <span className="text-err">falta cadastrar</span>}</dd>
      <dt className="text-muted">Visitas na página</dt><dd>{seen(a?.lastVisitAt, 'nenhuma em 7 dias')}</dd>
      <dt className="text-muted">Idas ao checkout</dt><dd>{seen(a?.lastCheckoutAt, 'nenhuma em 7 dias')}</dd>
      <dt className="text-muted">Produtos</dt><dd className="truncate" title={p.productIds.join(', ')}>{p.productIds.length ? p.productIds.join(', ') : 'nenhum informado'}</dd>
      <dt className="text-muted">Moeda e país</dt><dd>{p.currency} · {p.country}</dd>
      {p.testEventCode && <><dt className="text-warn">Modo de teste</dt><dd className="text-warn">{p.testEventCode} (apague quando terminar)</dd></>}
    </dl>
  );
}

const PLACES = {
  html: { label: 'HTML próprio', steps: ['Abra o arquivo da página de vendas.', 'Cole o código logo depois de <head> e publique.'] },
  wp: { label: 'WordPress', steps: ['Use um plugin de código no cabeçalho, como o WPCode.', 'Cole no campo do cabeçalho (Header), salve e limpe o cache do site.'] },
  other: { label: 'Outro construtor', steps: ['Nas configurações da página, procure por “código no head”, “cabeçalho” ou “scripts personalizados”.', 'Cole o código e publique a página de novo.'] },
} as const;

/** Passo a passo do script: onde o cliente paga define o código certo; no fim a tela espera a primeira visita. */
function InstallModal({ pixel, onClose }: { pixel: Pixel; onClose: () => void }) {
  const integ = useQuery<{ integrations: Array<{ provider: string }> }>({ queryKey: ['integrations'], queryFn: () => get('/v1/integrations') });
  const list = integ.data?.integrations ?? [];
  const [choice, setChoice] = useState<'platform' | 'own' | null>(null);
  const pay = choice ?? (list.some((i) => i.provider === 'checkout') ? 'own' : 'platform');
  const [place, setPlace] = useState<keyof typeof PLACES>('html');
  const [url, setUrl] = useState('');
  const act = useActivity(pixel.id, true).data;
  const visited = !!act?.lastVisitAt;
  const testUrl = (() => {
    try { const u = new URL(/^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`); if (!u.hostname.includes('.')) return null; u.searchParams.set('pt_test', '1'); return u.href; } catch { return null; }
  })();
  const step = (n: number, title: string, children: ReactNode, done = false) => (
    <li className="flex gap-3 sm:gap-4">
      <span className={clsx('flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold', done ? 'bg-ok/15 text-ok' : 'bg-primary/15 text-primary')}>{done ? <CheckCircle2 className="h-4 w-4" aria-label="Feito" /> : n}</span>
      <div className="min-w-0 flex-1 pt-1"><h3 className="font-semibold">{title}</h3><div className="mt-2 space-y-3 text-sm text-muted">{children}</div></div>
    </li>
  );
  return (
    <Modal open onClose={onClose} size="lg" title={`Instalar ${pixel.name}`} description="Siga os passos. No fim, esta tela confirma que está funcionando.">
      <ol className="space-y-7">
        {step(1, 'Onde o cliente paga?', <>
          <Segmented label="Onde o cliente paga" value={pay} onChange={setChoice} options={[{ value: 'platform', label: 'Kiwify, Hotmart e outras' }, { value: 'own', label: 'Checkout próprio' }]} />
          <p className="text-xs">{pay === 'platform' ? 'A ida ao checkout é contada no clique do botão de compra. Se você já colou um código no seu próprio checkout, escolha “Checkout próprio” para não contar em dobro.' : 'A ida ao checkout é contada quando a página de pagamento abre.'}</p>
        </>)}
        {step(2, 'Cole o código na página de vendas', <>
          <CodeBlock label="Página de vendas" code={pay === 'own' ? pixel.snippets.salesPage : pixel.snippets.salesPageWithClickIc} />
          <Segmented label="Tipo de página" value={place} onChange={setPlace} options={(Object.keys(PLACES) as Array<keyof typeof PLACES>).map((k) => ({ value: k, label: PLACES[k].label }))} />
          <ul className="space-y-1.5">{PLACES[place].steps.map((t) => <li key={t} className="flex gap-2"><span aria-hidden>•</span><span>{t}</span></li>)}</ul>
          <p className="text-xs">Este código já inclui o Pixel da Meta. Se a página já tem este mesmo pixel instalado, tire o antigo para não contar visita em dobro.</p>
        </>)}
        {pay === 'own' && step(3, 'Cole também no seu checkout', <>
          <p>Escolha só um dos dois:</p>
          <CodeBlock label="Um checkout por produto" code={pixel.snippets.checkoutPage} />
          <CodeBlock label="Um checkout para vários produtos (usa ?produto_id= do link)" code={pixel.snippets.globalCheckoutLoader} />
        </>)}
        {step(pay === 'own' ? 4 : 3, visited ? 'Script funcionando!' : 'Abra a página para testar', visited ? <>
          <p>Última visita {relative(act!.lastVisitAt)}{act!.lastVisitPage && <> em <span className="break-all font-medium text-fg">{act!.lastVisitPage}</span></>}.</p>
          <p className={clsx('flex items-center gap-2', act!.lastCheckoutAt && 'text-ok')}>{act!.lastCheckoutAt ? <><CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />Ida ao checkout também recebida.</> : <><Spinner className="h-4 w-4 shrink-0" />{pay === 'own' ? 'Agora abra o seu checkout para testar.' : 'Agora clique no botão de compra da página para testar.'}</>}</p>
        </> : <>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input aria-label="Endereço da página de vendas" inputMode="url" placeholder="suapagina.com.br" value={url} onChange={(e) => setUrl(e.target.value)} />
            <Button variant="primary" className="shrink-0" disabled={!testUrl} icon={<ExternalLink className="h-4 w-4" />} onClick={() => testUrl && window.open(testUrl, '_blank', 'noopener')}>Abrir e testar</Button>
          </div>
          <p className="flex items-center gap-2"><Spinner className="h-4 w-4 shrink-0" />Aguardando a primeira visita. Esta tela avisa sozinha.</p>
        </>, visited)}
      </ol>
      <p className="mt-6 border-t border-border pt-4 text-xs text-muted">A compra não depende deste código: ela chega pela integração com a sua plataforma de pagamento.</p>
    </Modal>
  );
}
