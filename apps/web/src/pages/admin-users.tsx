import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertTriangle, Ban, CheckCircle2, CreditCard, Mail, MessageCircle, MonitorSmartphone, Search, ShieldCheck, Target, Unlock } from 'lucide-react';
import { useState } from 'react';
import { useToast } from '../components/toast';
import { Badge, Button, EmptyState, ErrorState, Input, Modal, Pager, Skeleton } from '../components/ui';
import { get, post, qs } from '../lib/api';
import { dateTime, formatPhone, int, money, PROVIDER_LABEL, relative, whatsappLink } from '../lib/format';

interface Flag { code: string; label: string }
interface AdminUser {
  id: string; email: string; name: string | null; createdAt: string; lastSeenAt: string | null;
  emailVerified: boolean; google: boolean; twoFactor: boolean; blocked: { at: string; reason: string | null } | null;
  org: { id: string; name: string; role: string; planStatus: string; planExpiresAt: string | null; count: number } | null;
  billing: { paidCount: number; paidTotalMinor: string; lastPaidAt: string | null };
  usage: { pixels: number; pixelsActive: number; providers: string[]; metaConnected: boolean; sales30d: number; events3d: number };
  flags: Flag[];
  phone?: string | null;
  origin?: { label: string; campaign: string | null; referrer: string | null };
  reengage?: { stage: number; sentAt: string | null; optedOut: boolean };
}

/** mensagem pronta para o WhatsApp: nome + link de entrar com o e-mail já preenchido */
function waMessage(u: { name: string | null; email: string }, stage = 1): string {
  const first = (u.name ?? '').trim().split(/\s+/)[0];
  const link = `${location.origin}/entrar?email=${encodeURIComponent(u.email)}&utm_source=whatsapp&utm_medium=lembrete&utm_campaign=volta_${stage}`;
  const hi = `Oi${first ? `, ${first}` : ''}! Aqui é da equipe PayTracking 👋`;
  const body = stage >= 2
    ? 'Passando para lembrar que o seu painel continua aqui, com tudo configurado. Se quiser, te ajudo a deixar o rastreio redondo em poucos minutos, é só me responder.'
    : 'Vi que faz um tempinho que você não entra no painel. Ficou alguma dúvida ou travou em alguma configuração? Posso te ajudar por aqui.';
  return `${hi} ${body}\n\nPara entrar: ${link}\nSe não lembrar a senha, é só clicar em "Esqueci minha senha".`;
}

interface WaItem { id: string; name: string | null; email: string; phone: string; lastActiveAt: string; days: number; stage: number }

/** "Chamar hoje no WhatsApp": quem completou 7 ou 21 dias sem entrar. Clicar abre a conversa pronta e tira da fila. */
function WhatsAppQueue() {
  const qc = useQueryClient();
  const toast = useToast();
  const [openList, setOpenList] = useState(true);
  const q = useQuery<{ due: WaItem[]; inactiveWithoutPhone: number }>({ queryKey: ['wa-queue'], queryFn: ({ signal }) => get('/v1/admin/whatsapp-queue', signal) });
  const done = useMutation({
    mutationFn: (v: { id: string; stage: number; skipped?: boolean }) => post(`/v1/admin/users/${v.id}/whatsapp-done`, { stage: v.stage, skipped: !!v.skipped }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['wa-queue'] }); void qc.invalidateQueries({ queryKey: ['admin-users'] }); },
    onError: (e) => toast.err(e),
  });
  if (!q.data) return null;
  const n = q.data.due.length;
  return (
    <div className="card mb-5 overflow-hidden">
      <button type="button" onClick={() => setOpenList(!openList)} className="flex w-full items-center gap-3 px-5 py-4 text-left">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-ok/10 text-ok"><MessageCircle className="h-5 w-5" aria-hidden /></span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">Chamar hoje no WhatsApp {n > 0 && <Badge tone="ok">{n}</Badge>}</span>
          <span className="block text-xs text-muted">
            {n ? 'Quem completou 7 dias (1ª mensagem) ou 21 dias (2ª) sem entrar. Clique, envie no WhatsApp e a pessoa sai da lista.' : 'Ninguém para chamar hoje.'}
            {q.data.inactiveWithoutPhone > 0 && ` ${q.data.inactiveWithoutPhone} inativo(s) sem WhatsApp cadastrado recebem só o e-mail.`}
          </span>
        </span>
      </button>
      {openList && n > 0 && (
        <ul className="divide-y divide-border border-t border-border">
          {q.data.due.map((u) => (
            <li key={u.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{u.name ?? u.email}</p>
                <p className="truncate text-xs text-muted">{formatPhone(u.phone)} · {u.days} dias sem entrar · {u.stage === 1 ? '1ª mensagem' : '2ª mensagem'}</p>
              </div>
              <a href={whatsappLink(u.phone, waMessage(u, u.stage))} target="_blank" rel="noopener noreferrer"
                onClick={() => done.mutate({ id: u.id, stage: u.stage })}
                className="inline-flex h-9 items-center gap-2 rounded-xl bg-ok px-3 text-sm font-semibold text-white hover:opacity-90">
                <MessageCircle className="h-4 w-4" aria-hidden />Abrir WhatsApp
              </a>
              <button type="button" className="h-9 rounded-xl px-3 text-sm font-medium text-muted hover:bg-surface-2" disabled={done.isPending}
                onClick={() => done.mutate({ id: u.id, stage: u.stage, skipped: true })}>Pular</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
const REENGAGE_LABEL = ['', '1º lembrete enviado', '2º lembrete enviado'];
interface ListResp { users: AdminUser[]; counts: { total: number; risk: number; blocked: number; paid: number; no_pixel: number; inactive?: number }; page: number; pageSize: number }

const FILTERS = [
  { v: 'all', l: 'Todos', c: 'total' }, { v: 'risk', l: 'Sinais para conferir', c: 'risk' }, { v: 'paid', l: 'Pagantes', c: 'paid' },
  { v: 'unpaid', l: 'Nunca pagaram' }, { v: 'trial', l: 'Em teste' }, { v: 'no_pixel', l: 'Sem pixel', c: 'no_pixel' }, { v: 'inactive', l: 'Inativos 7+ dias', c: 'inactive' }, { v: 'blocked', l: 'Bloqueados', c: 'blocked' },
] as const;

const PLAN: Record<string, { l: string; tone: 'ok' | 'warn' | 'err' | 'info' | 'neutral' }> = {
  active: { l: 'Ativa', tone: 'ok' }, trial: { l: 'Teste grátis', tone: 'info' }, expired: { l: 'Vencida', tone: 'err' }, exempt: { l: 'Isenta', tone: 'neutral' },
};

const ACTION: Record<string, string> = {
  'account.created': 'Criou a conta', 'auth.login': 'Entrou com e-mail e senha', 'auth.login_google': 'Entrou com Google',
  'auth.login_failed': 'Errou a senha', 'auth.2fa_failed': 'Errou o código de 2 etapas', 'auth.password_changed': 'Trocou a senha',
  'auth.password_reset': 'Redefiniu a senha', 'auth.google_linked': 'Ligou o login com Google', 'auth.2fa_enabled': 'Ativou a verificação em 2 etapas',
  'auth.2fa_disabled': 'Desativou a verificação em 2 etapas', 'auth.2fa_recovery_used': 'Usou código de recuperação', 'auth.2fa_recovery_regenerated': 'Gerou novos códigos de recuperação',
  'pixel.created': 'Criou um pixel', 'pixel.updated': 'Editou um pixel', 'pixel.deleted': 'Excluiu um pixel', 'pixel.toggled': 'Ligou/desligou um pixel',
  'pixel.key_rotated': 'Trocou a chave de um pixel', 'pixel.activate_all': 'Ativou todos os pixels', 'pixel.deactivate_all': 'Desativou todos os pixels',
  'integration.created': 'Conectou uma integração', 'integration.updated': 'Editou uma integração', 'integration.deleted': 'Removeu uma integração', 'integration.token_rotated': 'Trocou o token de uma integração',
  'meta.connected': 'Conectou o Meta Ads', 'meta.disconnected': 'Desconectou o Meta Ads', 'meta.ad_account_selected': 'Escolheu a conta de anúncios',
  'meta.status_changed': 'Pausou/ativou campanha ou conjunto', 'meta.budget_changed': 'Alterou orçamento', 'meta.duplicated': 'Duplicou campanha ou conjunto',
  'member.invited': 'Convidou alguém para a equipe', 'member.removed': 'Removeu alguém da equipe', 'member.role_changed': 'Mudou o papel de alguém',
  'org.updated': 'Alterou dados da loja', 'billing.paid': 'Pagou a assinatura', 'capi.requeued': 'Reprocessou eventos', 'payments.fix_duplicates': 'Corrigiu vendas duplicadas',
};
const RISKY = new Set(['auth.login_failed', 'auth.2fa_failed', 'auth.2fa_disabled', 'pixel.deactivate_all']);

/** De onde vieram os cadastros (YouTube, Instagram, Meta Ads, Google, Direto...) e quantos pagaram. */
function SignupSources() {
  const [days, setDays] = useState(30);
  const q = useQuery<{ days: number; total: number; sources: Array<{ source: string; signups: number; paid: number; campaigns: Array<{ name: string; signups: number }> }> }>({
    queryKey: ['signup-sources', days], queryFn: ({ signal }) => get(`/v1/admin/signup-sources${qs({ days })}`, signal), placeholderData: (p) => p,
  });
  const max = Math.max(1, ...(q.data?.sources.map((s) => s.signups) ?? [1]));
  return (
    <section className="card mb-4 p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-base font-semibold">De onde vieram os cadastros</h2>
          <p className="text-xs text-muted">{q.data ? `${int(q.data.total)} cadastro${q.data.total === 1 ? '' : 's'} no período` : 'Carregando…'} · pelo primeiro acesso ao site (UTM, anúncio ou site que mandou)</p>
        </div>
        <div role="radiogroup" aria-label="Período" className="flex gap-1 rounded-xl border border-border bg-surface p-1">
          {[7, 30, 90, 365].map((d) => (
            <button key={d} role="radio" aria-checked={days === d} onClick={() => setDays(d)}
              className={clsx('h-8 rounded-lg px-2.5 text-xs font-semibold', days === d ? 'bg-primary text-white' : 'text-muted hover:bg-surface-2')}>{d === 365 ? '1 ano' : `${d} dias`}</button>
          ))}
        </div>
      </div>
      {q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data ? <Skeleton className="h-24" />
        : q.data.sources.length === 0 ? <p className="py-4 text-sm text-muted">Nenhum cadastro neste período.</p>
        : (
          <ul className="space-y-2.5">
            {q.data.sources.map((s) => (
              <li key={s.source} title={s.campaigns.length ? `Campanhas: ${s.campaigns.map((c) => `${c.name} (${c.signups})`).join(', ')}` : undefined}>
                <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
                  <span className="truncate font-medium">{s.source}</span>
                  <span className="shrink-0 text-xs text-muted"><span className="num font-semibold text-fg">{int(s.signups)}</span> cadastro{s.signups === 1 ? '' : 's'} · <span className="num">{int(s.paid)}</span> {s.paid === 1 ? "pagou" : "pagaram"}</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-surface-3" aria-hidden>
                  <div className="h-full rounded-full bg-primary" style={{ width: `${(s.signups / max) * 100}%` }} />
                </div>
              </li>
            ))}
          </ul>
        )}
      <p className="mt-3 text-[11px] text-muted">Dica: use links com <code>?utm_source=youtube&amp;utm_campaign=nome-do-video</code> para saber até qual vídeo ou post trouxe cada pessoa. Cadastros antigos aparecem como "Não registrado".</p>
    </section>
  );
}

export function AdminUsers() {
  const [filter, setFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery<ListResp>({
    queryKey: ['admin-users', filter, search, page],
    queryFn: ({ signal }) => get(`/v1/admin/users${qs({ filter, q: search || undefined, page })}`, signal),
    placeholderData: (p) => p,
  });
  return (
    <>
      <WhatsAppQueue />
      <SignupSources />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-label="Filtrar usuários" className="no-scrollbar flex max-w-full gap-1 overflow-x-auto rounded-2xl border border-border bg-surface p-1.5">
          {FILTERS.map((f) => {
            const n = 'c' in f ? q.data?.counts[f.c as keyof ListResp['counts']] : undefined;
            const on = filter === f.v;
            return (
              <button key={f.v} role="radio" aria-checked={on} onClick={() => { setFilter(f.v); setPage(1); }}
                className={clsx('inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-[13px] font-semibold transition',
                  on ? 'bg-gradient-to-b from-[#3b82f6] to-[#2563eb] text-white' : 'text-muted hover:bg-surface-2 hover:text-fg')}>
                {f.v === 'risk' && <AlertTriangle className={clsx('h-3.5 w-3.5', !on && 'text-warn')} aria-hidden />}{f.l}
                {n !== undefined && <span className={clsx('rounded-full px-1.5 text-[11px]', on ? 'bg-white/20' : f.v === 'risk' && n > 0 ? 'bg-warn/15 text-warn' : 'bg-surface-3')}>{int(n)}</span>}
              </button>
            );
          })}
        </div>
        <form className="relative min-w-[220px] flex-1" onSubmit={(e) => e.preventDefault()}>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input aria-label="Buscar usuário" placeholder="Buscar por e-mail, nome ou loja" className="pl-9" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </form>
      </div>

      <section className="card overflow-hidden">
        {q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data ? <div className="space-y-2 p-4">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-14" />)}</div>
          : q.data.users.length === 0 ? <EmptyState icon={<Search />} title="Ninguém por aqui" description="Nenhum usuário neste filtro." />
          : (
            <div className="overflow-x-auto">
              <table className="table-base min-w-[1100px]">
                <thead><tr><th>Usuário</th><th>Acesso</th><th>Plano</th><th>Pagamento</th><th>Configurou</th><th className="text-right">Uso</th><th>Sinais</th></tr></thead>
                <tbody>{q.data.users.map((u) => (
                  <tr key={u.id} className={clsx('cursor-pointer', u.blocked && 'bg-err/[0.04]')} onClick={() => setOpen(u.id)} tabIndex={0}
                    onKeyDown={(e) => { if (e.key === 'Enter') setOpen(u.id); }} aria-label={`Abrir ${u.email}`}>
                    <td className="max-w-[260px]">
                      <p className="truncate font-semibold">{u.name ?? '—'}</p>
                      <p className="truncate text-xs text-muted">{u.email}</p>
                      {u.phone && (
                        <a href={whatsappLink(u.phone, waMessage(u))} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}
                          className="mt-0.5 inline-flex items-center gap-1 text-xs font-semibold text-ok hover:underline" title="Abrir conversa no WhatsApp com mensagem pronta">
                          <MessageCircle className="h-3.5 w-3.5" aria-hidden />{formatPhone(u.phone)}
                        </a>
                      )}
                      <div className="mt-1 flex flex-wrap gap-1">
                        {u.blocked && <Badge tone="err">Bloqueado</Badge>}
                        {u.google && <Badge tone="neutral">Google</Badge>}
                        {u.twoFactor && <Badge tone="ok">2FA</Badge>}
                        {!u.emailVerified && <Badge tone="warn">E-mail não confirmado</Badge>}
                        {u.reengage && u.reengage.stage > 0 && <Badge tone="info">{REENGAGE_LABEL[u.reengage.stage] ?? 'Lembrete enviado'}</Badge>}
                      </div>
                    </td>
                    <td className="whitespace-nowrap text-[13px]">
                      <p>Último: <span className="font-medium">{u.lastSeenAt ? relative(u.lastSeenAt) : 'nunca'}</span></p>
                      <p className="text-xs text-muted">Cadastro {dateTime(u.createdAt)}</p>
                      {u.origin && <p className="mt-1 text-xs" title={[u.origin.campaign && `Campanha: ${u.origin.campaign}`, u.origin.referrer && `Veio de: ${u.origin.referrer}`].filter(Boolean).join('\n') || undefined}>
                        Origem: <span className={clsx('font-semibold', u.origin.label === 'Não registrado' && 'font-normal text-muted')}>{u.origin.label}</span></p>}
                    </td>
                    <td className="whitespace-nowrap">
                      {u.org ? <><Badge tone={PLAN[u.org.planStatus]?.tone ?? 'neutral'} dot>{PLAN[u.org.planStatus]?.l ?? u.org.planStatus}</Badge>
                        {u.org.planExpiresAt && <p className="mt-1 text-xs text-muted">até {dateTime(u.org.planExpiresAt)}</p>}</> : <span className="text-muted">—</span>}
                    </td>
                    <td className="whitespace-nowrap text-[13px]">
                      {u.billing.paidCount > 0
                        ? <><p className="font-semibold text-ok">{int(u.billing.paidCount)}× · {money(u.billing.paidTotalMinor, 'BRL')}</p><p className="text-xs text-muted">último {relative(u.billing.lastPaidAt!)}</p></>
                        : <span className="text-muted">nunca pagou</span>}
                    </td>
                    <td className="text-[13px]">
                      <p className={u.usage.pixels ? '' : 'text-warn'}>{u.usage.pixels ? `${int(u.usage.pixels)} pixel${u.usage.pixels > 1 ? 's' : ''} (${int(u.usage.pixelsActive)} ativo${u.usage.pixelsActive === 1 ? '' : 's'})` : 'sem pixel'}</p>
                      <p className="text-xs text-muted">{u.usage.providers.length ? u.usage.providers.map((p) => PROVIDER_LABEL[p] ?? p).join(', ') : 'sem integração'}{u.usage.metaConnected ? ' · Meta Ads' : ''}</p>
                    </td>
                    <td className="whitespace-nowrap text-right text-[13px]">
                      <p><span className="num font-semibold">{int(u.usage.sales30d)}</span> <span className="text-muted">vendas 30d</span></p>
                      <p className="text-xs text-muted"><span className="num">{int(u.usage.events3d)}</span> eventos 3d</p>
                    </td>
                    <td>{u.flags.length ? <span title={u.flags.map((f) => f.label).join('\n')} className="inline-flex items-center gap-1 rounded-full bg-warn/10 px-2 py-0.5 text-xs font-semibold text-warn ring-1 ring-inset ring-warn/25"><AlertTriangle className="h-3.5 w-3.5" aria-hidden />{u.flags.length}</span> : <span className="text-xs text-muted">—</span>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        {q.data && q.data.users.length > 0 && (
          <div className="border-t border-border p-3"><Pager page={page} hasNext={q.data.users.length === q.data.pageSize} onPage={setPage} /></div>
        )}
      </section>
      <p className="mt-3 text-xs text-muted">Mostramos só quantidades do que cada conta configurou — nunca ID, nome ou chave dos pixels, nem dados das vendas dos clientes. IPs aparecem mascarados.</p>
      <UserDetail id={open} onClose={() => setOpen(null)} />
    </>
  );
}

function UserDetail({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const d = useQuery<{ user: AdminUser; orgs: Array<{ id: string; name: string; role: string; plan_status: string }>; sessions: Array<{ ip: string | null; device: string | null; createdAt: string; lastSeenAt: string; active: boolean }>; activity: Array<{ action: string; at: string; ip: string | null }> }>({
    queryKey: ['admin-user', id], queryFn: ({ signal }) => get(`/v1/admin/users/${id}`, signal), enabled: !!id,
  });
  const block = useMutation({
    mutationFn: (blocked: boolean) => post(`/v1/admin/users/${id}/block`, { blocked, reason: reason.trim() || undefined }),
    onSuccess: (_r, blocked) => {
      toast.ok(blocked ? 'Acesso bloqueado' : 'Acesso liberado', blocked ? 'A pessoa saiu de todos os aparelhos e não consegue entrar.' : undefined);
      setReason('');
      void qc.invalidateQueries({ queryKey: ['admin-users'] });
      void qc.invalidateQueries({ queryKey: ['admin-user', id] });
    },
    onError: (e) => toast.err(e),
  });
  const u = d.data?.user;
  return (
    <Modal open={!!id} onClose={onClose} size="lg" title={u ? (u.name ?? u.email) : 'Usuário'} description={u?.email}>
      {!d.data || !u ? <Skeleton className="h-64" /> : (
        <div className="space-y-6">
          {u.blocked && <div className="rounded-xl bg-err/10 px-4 py-3 text-sm text-err ring-1 ring-inset ring-err/20"><b>Bloqueado</b> {relative(u.blocked.at)}{u.blocked.reason ? ` — ${u.blocked.reason}` : ''}</div>}
          {u.flags.length > 0 && (
            <div className="space-y-2">
              <p className="text-[13px] font-semibold">Sinais para conferir</p>
              {u.flags.map((f) => <p key={f.code} className="flex gap-2 rounded-xl bg-warn/10 px-3 py-2 text-sm text-warn ring-1 ring-inset ring-warn/20"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{f.label}</p>)}
              <p className="text-xs text-muted">São indícios, não provas: confira a atividade abaixo antes de bloquear.</p>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <Info icon={<CreditCard />} title="Pagamento" lines={[u.billing.paidCount ? `${u.billing.paidCount}× · ${money(u.billing.paidTotalMinor, 'BRL')}` : 'Nunca pagou', u.billing.lastPaidAt ? `último em ${dateTime(u.billing.lastPaidAt)}` : (u.org ? `plano: ${PLAN[u.org.planStatus]?.l ?? u.org.planStatus}` : '')]} />
            <Info icon={<Target />} title="Configuração" lines={[u.usage.pixels ? `${u.usage.pixels} pixel(s), ${u.usage.pixelsActive} ativo(s)` : 'Sem pixel', u.usage.providers.length ? u.usage.providers.map((p) => PROVIDER_LABEL[p] ?? p).join(', ') : 'Sem integração', u.usage.metaConnected ? 'Meta Ads conectado' : 'Meta Ads não conectado']} />
            <Info icon={<ShieldCheck />} title="Conta" lines={[u.google ? 'Entra com Google' : 'Entra com e-mail e senha', u.twoFactor ? '2 etapas ativa' : '2 etapas desligada', u.emailVerified ? 'E-mail confirmado' : 'E-mail NÃO confirmado', u.phone ? `WhatsApp ${formatPhone(u.phone)}` : 'Sem WhatsApp', u.reengage?.optedOut ? 'Não recebe lembretes' : (u.reengage?.stage ? `${REENGAGE_LABEL[u.reengage.stage]}${u.reengage.sentAt ? ` em ${dateTime(u.reengage.sentAt)}` : ''}` : '')]} />
          </div>
          {d.data.orgs.length > 1 && <p className="text-xs text-muted">Participa de {d.data.orgs.length} lojas: {d.data.orgs.map((o) => `${o.name} (${o.role})`).join(', ')}</p>}

          <div>
            <p className="mb-2 flex items-center gap-2 text-[13px] font-semibold"><MonitorSmartphone className="h-4 w-4 text-muted" aria-hidden />Aparelhos e acessos</p>
            {d.data.sessions.length === 0 ? <p className="text-sm text-muted">Nenhum acesso ainda.</p> : (
              <ul className="divide-y divide-border rounded-xl border border-border">
                {d.data.sessions.map((x, i) => (
                  <li key={i} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[13px]">
                    <span className="min-w-0 flex-1 truncate text-muted" title={x.device ?? ''}>{shortDevice(x.device)}</span>
                    <span className="font-mono text-xs">{x.ip ?? '—'}</span>
                    <span className="text-xs text-muted">{relative(x.lastSeenAt)}</span>
                    {x.active && <Badge tone="ok">conectado</Badge>}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <p className="mb-2 text-[13px] font-semibold">Atividade recente</p>
            {d.data.activity.length === 0 ? <p className="text-sm text-muted">Sem atividade registrada.</p> : (
              <ol className="max-h-72 space-y-1 overflow-y-auto rounded-xl border border-border p-2">
                {d.data.activity.map((a, i) => (
                  <li key={i} className={clsx('flex items-center gap-3 rounded-lg px-2 py-1.5 text-[13px]', RISKY.has(a.action) && 'bg-warn/10 text-warn')}>
                    {RISKY.has(a.action) ? <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden /> : <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden />}
                    <span className="min-w-0 flex-1 truncate">{ACTION[a.action] ?? a.action}</span>
                    {a.ip && <span className="font-mono text-xs text-muted">{a.ip}</span>}
                    <span className="whitespace-nowrap text-xs text-muted">{dateTime(a.at)}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div className="flex flex-wrap items-end gap-2 border-t border-border pt-4">
            {u.blocked ? (
              <Button variant="primary" icon={<Unlock className="h-4 w-4" />} loading={block.isPending} onClick={() => block.mutate(false)}>Desbloquear acesso</Button>
            ) : (<>
              <label className="min-w-[220px] flex-1"><span className="label">Motivo do bloqueio (só você vê)</span>
                <Input value={reason} maxLength={200} placeholder="Ex.: várias contas para repetir o teste grátis" onChange={(e) => setReason(e.target.value)} /></label>
              <Button variant="danger" icon={<Ban className="h-4 w-4" />} loading={block.isPending}
                onClick={() => { if (confirm(`Bloquear o acesso de ${u.email}? A pessoa sai de todos os aparelhos na hora.`)) block.mutate(true); }}>Bloquear acesso</Button>
            </>)}
            <a href={`mailto:${u.email}`} className="inline-flex h-10 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-primary hover:bg-surface-2"><Mail className="h-4 w-4" aria-hidden />Enviar e-mail</a>
            {u.phone && <a href={whatsappLink(u.phone, waMessage(u))} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 items-center gap-2 rounded-xl bg-ok/10 px-3 text-sm font-semibold text-ok ring-1 ring-inset ring-ok/25 hover:bg-ok/15"><MessageCircle className="h-4 w-4" aria-hidden />Chamar no WhatsApp</a>}
          </div>
        </div>
      )}
    </Modal>
  );
}

function Info({ icon, title, lines }: { icon: React.ReactNode; title: string; lines: string[] }) {
  return (
    <div className="rounded-2xl border border-border bg-surface-2/40 p-4">
      <p className="flex items-center gap-2 text-[13px] font-semibold"><span className="text-primary [&>svg]:h-4 [&>svg]:w-4" aria-hidden>{icon}</span>{title}</p>
      <ul className="mt-2 space-y-0.5 text-[13px] text-muted">{lines.filter(Boolean).map((l) => <li key={l}>{l}</li>)}</ul>
    </div>
  );
}

/** "Chrome no Windows", "Safari no iPhone"… a partir do user agent. */
function shortDevice(ua: string | null): string {
  if (!ua) return 'Navegador desconhecido';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'outro sistema';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Navegador';
  return `${br} no ${os}`;
}
