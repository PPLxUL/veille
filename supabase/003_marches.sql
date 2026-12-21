-- Vela, mise à jour 003 : données de marché (multiples, consensus) et historique des résultats (BPA publié vs attendu).
-- À coller dans Supabase > SQL Editor > New query > Run. Peut être relancé sans risque.
create table if not exists fundamentals (
  ticker      text primary key,
  data        jsonb not null default '{}',
  updated_at  timestamptz not null default now()
);
create table if not exists earnings_history (
  ticker        text not null,
  date          date not null,
  eps_estimate  numeric,
  eps_actual    numeric,
  surprise_pct  numeric,
  primary key (ticker, date)
);
alter table fundamentals     enable row level security;
alter table earnings_history enable row level security;
drop policy if exists "lecture connectée" on fundamentals;
create policy "lecture connectée" on fundamentals     for select to authenticated using (true);
drop policy if exists "lecture connectée" on earnings_history;
create policy "lecture connectée" on earnings_history for select to authenticated using (true);
grant select on fundamentals, earnings_history to authenticated;
grant select, insert, update, delete on fundamentals, earnings_history to service_role;
