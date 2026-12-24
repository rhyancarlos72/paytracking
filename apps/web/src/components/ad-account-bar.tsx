import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Wallet } from 'lucide-react';
import { get, post } from '../lib/api';
import { money } from '../lib/format';
import { mask, useNamesHidden } from '../lib/privacy';
import { useSession } from '../lib/session';
import { useToast } from './toast';
import { Select, Skeleton } from './ui';

export interface AdAccount {
  id: string; name: string; currency: string; status: number;
  funds: { prepaid: boolean; balanceMinor: string | null; capLeftMinor: string | null; owedMinor: string | null } | null;
}
/** Situação da conta na Meta (account_status); 1 = ativa, sem aviso. */
const STATUS: Record<number, string> = { 2: 'desativada', 3: 'pagamento pendente', 7: 'em análise', 8: 'pagamento pendente', 9: 'pagamento pendente', 100: 'em encerramento', 101: 'encerrada' };

export const useAdAccounts = () => useQuery<{ selected: string | null; accounts: AdAccount[] }>({
  queryKey: ['meta-ad-accounts'], queryFn: ({ signal }) => get('/v1/meta/ad-accounts', signal), staleTime: 60_000, refetchInterval: 180_000,
});

/** O número principal e a explicação, sem chamar dívida de cartão de "saldo". */
function fundsText(a: AdAccount): { label: string; value: string; note: string; tone?: string } {
  const f = a.funds;
  if (!f) return { label: 'Saldo', value: '—', note: 'A Meta não informou os dados de pagamento.' };
  const cap = f.capLeftMinor !== null ? money(f.capLeftMinor, a.currency) : null;
  if (f.prepaid) {
    if (f.balanceMinor === null) return { label: 'Saldo restante', value: '—', note: 'A Meta não informou o saldo desta conta.' };
    const empty = Number(f.balanceMinor) <= 0;
    return { label: 'Saldo restante', value: money(f.balanceMinor, a.currency), tone: empty ? 'text-err' : 'text-ok', note: empty ? 'Sem saldo: os anúncios param até você recarregar.' : cap ? `Limite de gastos restante: ${cap}` : 'Conta pré-paga' };
  }
  const owed = f.owedMinor !== null ? `${money(f.owedMinor, a.currency)} a pagar` : null;
  if (cap) return { label: 'Limite restante', value: cap, tone: Number(f.capLeftMinor) <= 0 ? 'text-err' : undefined, note: owed ? `Cobrança no cartão · ${owed}` : 'Limite de gastos da conta' };
  return { label: 'A pagar', value: f.owedMinor !== null ? money(f.owedMinor, a.currency) : '—', note: 'Cobrança depois do gasto: não há saldo a acabar.' };
}

/** Troca a conta de anúncios e mostra o saldo sem sair de Campanhas. */
export function AdAccountBar({ onChanged }: { onChanged: () => void }) {
  useNamesHidden();
  const s = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const q = useAdAccounts();
  const select = useMutation({
    mutationFn: (a: AdAccount) => post('/v1/meta/ad-account', { accountId: a.id, currency: a.currency }),
    onSuccess: async (_r, a) => {
      toast.ok('Conta de anúncios trocada', mask('conta', a.name) ?? undefined);
      onChanged();
      qc.setQueryData<{ selected: string | null; accounts: AdAccount[] }>(['meta-ad-accounts'], (old) => old && { ...old, selected: a.id });
      // apaga da tela as campanhas da conta anterior: ninguém pausa ou duplica na conta errada
      void qc.resetQueries({ queryKey: ['campaigns'] });
      void qc.invalidateQueries({ predicate: (x) => x.queryKey[0] !== 'campaigns' && x.queryKey[0] !== 'meta-ad-accounts' });
    },
    onError: (e) => toast.err(e),
  });
  if (q.isLoading) return <Skeleton className="mb-5 h-[76px]" />;
  const list = q.data?.accounts ?? [];
  if (!list.length) return null;
  const cur = list.find((a) => a.id === q.data!.selected);
  const shown = select.isPending ? select.variables : cur;
  const f = shown && fundsText(shown);
  return (
    <section aria-label="Conta de anúncios" className="card mb-5 flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
      <label className="min-w-0 sm:w-[360px]">
        <span className="mb-1.5 block text-xs font-medium text-muted">Conta de anúncios</span>
        <Select aria-label="Conta de anúncios" value={shown?.id ?? ''} disabled={!s.can('admin') || select.isPending}
          onChange={(e) => { const a = list.find((x) => x.id === e.target.value); if (a && a.id !== cur?.id) select.mutate(a); }}>
          <option value="" disabled>Escolha a conta…</option>
          {list.map((a) => {
            const t = a.funds?.prepaid && a.funds.balanceMinor !== null ? ` · saldo ${money(a.funds.balanceMinor, a.currency)}` : '';
            return <option key={a.id} value={a.id}>{mask('conta', a.name)}{STATUS[a.status] ? ` (${STATUS[a.status]})` : ''}{t}</option>;
          })}
        </Select>
      </label>
      {f && (
        <div className="flex min-w-0 items-center gap-3">
          <span className="icon-tile-primary h-10 w-10 shrink-0" aria-hidden><Wallet className="h-5 w-5" /></span>
          <div className="min-w-0">
            <p className="flex flex-wrap items-baseline gap-x-2"><span className="text-[13px] text-muted">{f.label}</span><span className={clsx('num font-display text-xl font-bold', f.tone)}>{f.value}</span></p>
            <p className="text-xs text-muted">{STATUS[shown!.status] ? <span className="font-semibold text-warn">Situação na Meta: {STATUS[shown!.status]}. </span> : null}{f.note}</p>
          </div>
        </div>
      )}
    </section>
  );
}
