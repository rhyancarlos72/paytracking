import clsx from 'clsx';
import { PlayCircle } from 'lucide-react';
import { useState } from 'react';
import { PageHeader } from '../components/shell';
import { useSupport, whatsappUrl, WhatsAppIcon } from '../components/support';
import { Card } from '../components/ui';
import { useSession } from '../lib/session';

/** Tutoriais em vídeo (public/tutoriais). `narrado: false` = só legendas, até a narração ficar pronta. */
const TUTORIALS: Array<{ id: string; title: string; desc: string; min: string; narrado: boolean }> = [
  { id: '01-como-instalar-o-pixel', title: 'Como instalar o pixel', desc: 'Cadastre o pixel, cole o código no <head> da página e teste.', min: '2:22', narrado: true },
  { id: '02-como-conectar-a-kiwify', title: 'Como conectar a plataforma de pagamento', desc: 'Exemplo com a Kiwify: webhook, segredo e a primeira venda. Vale para Hotmart, Cakto, Kirvano e GG Checkout.', min: '2:03', narrado: true },
  { id: '03-parametros-de-url-nos-anuncios', title: 'Parâmetros de URL nos anúncios', desc: 'Para cada venda chegar com a campanha, o conjunto e o anúncio certos.', min: '1:37', narrado: false },
  { id: '04-como-conectar-o-meta-ads', title: 'Como conectar o Meta Ads', desc: 'Gasto, ROAS e lucro de cada campanha ao lado das vendas.', min: '1:21', narrado: true },
  { id: '05-campanhas-roas-e-lucro', title: 'Campanhas, ROAS e lucro', desc: 'Como ler o Resumo e a tela de Campanhas para decidir onde investir.', min: '2:25', narrado: false },
];

function Tutorials() {
  const [cur, setCur] = useState(0);
  const t = TUTORIALS[cur]!;
  return (
    <section className="card overflow-hidden p-0" aria-labelledby="tutoriais">
      <div className="flex items-center justify-between gap-3 px-5 pb-3 pt-5">
        <div><h2 id="tutoriais" className="text-[17px] font-semibold">Tutoriais em vídeo</h2><p className="text-[13px] text-muted">Passo a passo de cada integração, do pixel ao lucro por campanha.</p></div>
      </div>
      <div className="grid gap-0 lg:grid-cols-[1fr_300px]">
        <div className="bg-black">
          <video key={t.id} className="aspect-video w-full" src={`/tutoriais/${t.id}.mp4`} poster={`/tutoriais/${t.id}.jpg`} controls playsInline preload="metadata" aria-label={`Tutorial: ${t.title}`} />
        </div>
        <ol className="max-h-[420px] divide-y divide-border overflow-y-auto border-t border-border lg:border-l lg:border-t-0">
          {TUTORIALS.map((x, i) => (
            <li key={x.id}>
              <button type="button" onClick={() => setCur(i)} aria-current={i === cur}
                className={clsx('flex w-full gap-3 px-4 py-3 text-left transition', i === cur ? 'bg-primary/[0.08]' : 'hover:bg-surface-2/60')}>
                <span className={clsx('mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold', i === cur ? 'bg-primary text-white' : 'bg-surface-2 text-muted')}>
                  {i === cur ? <PlayCircle className="h-4 w-4" aria-hidden /> : i + 1}
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold leading-snug">{x.title}</span>
                  <span className="mt-0.5 block text-xs text-muted">{x.min}{x.narrado ? '' : ' · com legendas'}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      </div>
      <p className="border-t border-border px-5 py-3 text-[13px] text-muted">{t.desc}</p>
    </section>
  );
}

const SECTIONS: Array<{ q: string; a: string[] }> = [
  { q: 'Como uma venda vira Purchase na Meta?', a: [
    'O gateway envia o webhook → validamos a assinatura → registramos o pagamento → só quando o status real for APROVADO o Purchase entra na fila → o worker envia à Conversions API e marca "Enviado" apenas quando a Meta confirma o recebimento (events_received).',
    'PIX ou boleto gerado ficam como "Pendente" e nunca geram Purchase. Uma página de obrigado também não gera Purchase.',
  ] },
  { q: 'Por que a Meta mostra números diferentes dos meus?', a: [
    'A receita confirmada vem dos pagamentos aprovados pelos gateways. Os números da Meta usam a janela de atribuição dela e incluem os Purchases que enviamos. Por isso mostramos os dois lado a lado, sem somar.',
  ] },
  { q: 'Como não contar a ida ao checkout em dobro?', a: [
    'Em Pixels → Instalar script, diga onde o cliente paga. Se for na Kiwify, Hotmart ou outra plataforma, contamos no clique do botão de compra. Se o checkout for seu, contamos quando a página de pagamento abre.', 'Use só um dos dois. O navegador e o servidor enviam o mesmo código de evento (event_id), então a Meta não conta o par duas vezes.',
  ] },
  { q: 'Como as moedas são tratadas?', a: [
    'Cada evento vai à Meta na moeda original da venda. Nos relatórios, tudo é convertido para a moeda da organização pela cotação do dia da venda (Banco Central Europeu). Sem cotação, a venda é marcada como "não convertida" — nunca estimamos.',
    'Orçamentos de campanha são exibidos e editados na moeda da conta de anúncios.',
  ] },
  { q: 'Um evento falhou. E agora?', a: [
    'Em Diagnóstico → Entrega CAPI você vê a mensagem exata da Meta. Corrija a causa (ex.: token expirado no pixel) e clique em "Reprocessar falhas" em Eventos. Reprocessar não duplica: o event_id é o mesmo.',
  ] },
  { q: 'Meu gateway reenviou o mesmo webhook. Vou contar duas vezes?', a: [
    'Não. Cada transação é única por gateway e o status só avança (pendente → aprovado → reembolsado). Reenvios aparecem como "Duplicado" em Diagnóstico → Webhooks.',
  ] },
  { q: 'Como testar a instalação do pixel?', a: [
    'Abra sua página com ?pt_test=1 no final da URL. Um painel mostra cada evento disparado e a resposta do servidor. Para validar no Gerenciador de Eventos, preencha o Código de teste da Meta em Pixels → Editar → Opções avançadas e apague depois.',
  ] },
  { q: 'Formato do webhook do checkout próprio', a: [
    'POST /v1/webhooks/checkout com Authorization: Bearer <token>. Corpo JSON: event (ex.: "paid", "pix_generated", "refunded"), transaction_id, value (reais), currency, customer { email, phone, name, document }, product_id e tracking { fbp, fbc, external_id, purchase_event_id, utm_* }.',
    'Com segredo configurado, envie X-Paytrack-Signature: sha256=<HMAC-SHA256 do corpo> e, para proteção contra replay, X-Paytrack-Timestamp (o HMAC passa a cobrir "<timestamp>.<corpo>").',
  ] },
];

export default function HelpPage() {
  const s = useSession();
  const support = useSupport().data;
  return (
    <>
      <PageHeader title="Ajuda" description="Como o PayTracking funciona e como resolver os problemas mais comuns." />
      <div className="max-w-4xl space-y-3">
        <Tutorials />
        {support?.whatsapp && (
          <section className="card flex flex-wrap items-center justify-between gap-4 p-5">
            <div className="flex items-center gap-3.5">
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#25d366]/15 text-[#128c4a] ring-1 ring-inset ring-[#25d366]/30 dark:text-[#25d366]" aria-hidden><WhatsAppIcon className="h-6 w-6" /></span>
              <div><h2 className="text-[17px] font-semibold">Ainda com dúvida?</h2><p className="text-[13px] text-muted">Fale direto com o suporte pelo WhatsApp.</p></div>
            </div>
            <a href={whatsappUrl(support.whatsapp, `${support.message}\n\nSou ${s.user.name ?? 'cliente'}, da loja "${s.org.name}".`)} target="_blank" rel="noopener noreferrer"
              className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#25d366] px-5 text-sm font-bold text-[#0b2e17] transition hover:brightness-105">
              <WhatsAppIcon className="h-5 w-5" />Chamar no WhatsApp
            </a>
          </section>
        )}
        {SECTIONS.map((s) => (
          <Card key={s.q} padded={false}>
            <details className="group">
              <summary className="cursor-pointer list-none px-5 py-4 font-medium marker:hidden">
                <span className="flex items-center justify-between gap-4">{s.q}<span className="text-muted transition-transform group-open:rotate-45" aria-hidden>+</span></span>
              </summary>
              <div className="space-y-2 px-5 pb-5 text-sm leading-relaxed text-muted">{s.a.map((p) => <p key={p}>{p}</p>)}</div>
            </details>
          </Card>
        ))}
      </div>
    </>
  );
}
