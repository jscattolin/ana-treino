-- Limite diário de fotos por pessoa. Rodar uma vez no SQL Editor do Supabase.
create table if not exists public.foto_uso (
  user_id uuid not null references auth.users (id) on delete cascade,
  dia date not null,
  n int not null default 1,
  primary key (user_id, dia)
);
alter table public.foto_uso enable row level security;  -- sem políticas: só a função abaixo mexe aqui
revoke all on public.foto_uso from anon, authenticated;

-- Conta uma foto de quem está logado. Devolve o total do dia, ou null se passou do limite.
create or replace function public.usar_foto() returns int
language plpgsql security definer set search_path = '' as $$
declare
  limite constant int := 12;
  total int;
begin
  if auth.uid() is null then raise exception 'sem login'; end if;
  insert into public.foto_uso as f (user_id, dia, n)
  values (auth.uid(), (now() at time zone 'America/Sao_Paulo')::date, 1)
  on conflict (user_id, dia) do update set n = f.n + 1 where f.n < limite
  returning f.n into total;
  return total;
end $$;
revoke execute on function public.usar_foto() from public, anon;
grant execute on function public.usar_foto() to authenticated;
