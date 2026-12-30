-- Permissão que faltava na tabela dos treinos: sem ela o app mostra "Sem conexão".
-- As políticas de RLS continuam limitando cada pessoa às próprias linhas.
grant select, insert, update on public.sessoes to authenticated;
