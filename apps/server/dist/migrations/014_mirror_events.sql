-- Eventos que a página dispara direto pelo fbq e que o pixel.js copia para a API de Conversões
-- (mesmo event_id = a Meta deduplica). Ligado por pixel; vazio = nenhum.
ALTER TABLE pixels ADD COLUMN IF NOT EXISTS mirror_events text[] NOT NULL DEFAULT '{}';

-- Prime Finance: "Concluir inscrição" (CompleteRegistration) só chegava pelo navegador (0% pela API de Conversões)
UPDATE pixels SET mirror_events = ARRAY['CompleteRegistration']
 WHERE meta_pixel_id = '1045859074969591' AND NOT ('CompleteRegistration' = ANY (mirror_events));
