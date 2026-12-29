# ana-treino
Dieta &amp; Treino

## Calorias por foto

O botão "Calcular por foto" chama a função `supabase/functions/foto-calorias` no Supabase, que analisa as fotos com o Claude. Para ativar:

1. Rodar `supabase/foto.sql` no SQL Editor (limite de 12 fotos por dia para cada pessoa).
2. Criar a Edge Function `foto-calorias` com o conteúdo de `index.ts` e desligar a verificação de JWT dela (o login é conferido no código).
3. Cadastrar os segredos `ANTHROPIC_API_KEY` e `FOTO_EMAILS` (e-mails autorizados, separados por vírgula).

A chave da API nunca entra neste repositório.
