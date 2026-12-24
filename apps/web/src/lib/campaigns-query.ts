import type { QueryClient } from '@tanstack/react-query';
import { get, qs } from './api';

type PeriodQuery = { preset: string; since?: string; until?: string };
export const campaignsKey = (period: PeriodQuery, level = 'campaign', campaignIds = '', adsetIds = '') => ['campaigns', period, level, campaignIds, adsetIds];
export const fetchCampaigns = (period: PeriodQuery, level = 'campaign', campaignIds = '', adsetIds = '', fresh = false, signal?: AbortSignal) =>
  get<any>(`/v1/meta/campaigns${qs({ ...period, level, campaignIds, adsetIds: adsetIds || undefined, fresh: fresh ? '1' : undefined })}`, signal);
/** Mantém a lista na memória por mais tempo: voltar para Campanhas mostra na hora e atualiza por trás. */
export const CAMPAIGNS_GC_MS = 30 * 60_000;

/** Código e dados de Campanhas (hoje) adiantados enquanto a pessoa ainda está em outra tela. */
export function preloadCampaigns(qc: QueryClient) {
  void import('../pages/campaigns').catch(() => undefined);
  const p = { preset: 'today' };
  void qc.prefetchQuery({ queryKey: campaignsKey(p), queryFn: ({ signal }) => fetchCampaigns(p, undefined, undefined, undefined, false, signal), gcTime: CAMPAIGNS_GC_MS, staleTime: 60_000, retry: false });
}
