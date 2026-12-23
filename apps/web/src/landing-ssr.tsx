import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Suspense } from 'react';
import { renderToString } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { ToastProvider } from './components/toast';
import LandingPage from './pages/landing';

/**
 * Página de vendas em HTML pronto, gerada pelo servidor: o visitante vê o conteúdo antes do JavaScript.
 * A árvore precisa ser equivalente à de main.tsx (mesmos componentes que geram HTML), porque o navegador
 * aproveita este HTML (hydrateRoot) em vez de desenhar de novo.
 */
export function renderLanding(plan: { priceMinor: number; currency: string; trialDays: number }): string {
  const qc = new QueryClient();
  qc.setQueryData(['public-plan'], plan);
  const html = renderToString(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <StaticRouter location="/">
          <Suspense fallback={null}><LandingPage /></Suspense>
        </StaticRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  qc.clear();
  return html;
}
