-- Corrige automaticamente agentes antigos presos em OpenRouter sem chave
-- ou em modelos descontinuados/lentos para Gemini 3.5 Flash-Lite gratuito
-- quando o workspace possui chave do Google Gemini configurada.
update public.agents a
   set model = 'google:gemini-3.5-flash-lite',
       updated_at = now()
 where (a.model like 'openrouter:%' or a.model like 'google:gemini-2.5-%')
   and exists (
     select 1 from public.credentials c
      where c.organization_id = a.organization_id
        and c.provider = 'google'
   )
   and (
     a.model like 'google:gemini-2.5-%'
     or not exists (
       select 1 from public.credentials c
        where c.organization_id = a.organization_id
          and c.provider = 'openrouter'
     )
   );
