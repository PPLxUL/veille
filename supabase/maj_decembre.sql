-- Vela : mise à jour de décembre (contient 003 + 004). Coller tout ce fichier dans Supabase > SQL Editor > New query, puis Run.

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

-- Vela, mise à jour 004 : suivi au quotidien (news lues, épinglées, à traiter ; carnet partagé par société).
-- À coller dans Supabase > SQL Editor > New query > Run, APRÈS 003. Peut être relancé sans risque.

-- Repères de lecture par personne : {"NVDA": "2026-12-21T17:00:00Z", ...}
alter table profiles add column if not exists read_marks jsonb not null default '{}';

-- Annotations partagées sur une news (épinglée, à traiter par quelqu'un)
create table if not exists news_flags (
  news_id     text primary key references news on delete cascade,
  ticker      text,
  pinned      boolean not null default false,
  assignee    text,                 -- prénom de la personne qui doit traiter
  done        boolean not null default false,
  comment     text,
  updated_by  text,
  updated_at  timestamptz not null default now()
);

-- Carnet partagé par société
create table if not exists company_notes (
  ticker      text primary key,
  thesis      text,
  watch       text,                 -- points à surveiller
  catalysts   text,
  questions   text,                 -- questions pour les prochains résultats
  checklist   jsonb not null default '[]',   -- [{"t": "Lire le communiqué", "ok": false}, ...]
  updated_by  text,
  updated_at  timestamptz not null default now()
);

-- Journal de suivi : notes datées par société
create table if not exists company_journal (
  id          uuid primary key default gen_random_uuid(),
  ticker      text not null,
  author      text,
  body        text not null,
  created_at  timestamptz not null default now()
);
create index if not exists company_journal_ticker on company_journal (ticker, created_at desc);

alter table news_flags      enable row level security;
alter table company_notes   enable row level security;
alter table company_journal enable row level security;
drop policy if exists "équipe" on news_flags;
create policy "équipe" on news_flags      for all to authenticated using (true) with check (true);
drop policy if exists "équipe" on company_notes;
create policy "équipe" on company_notes   for all to authenticated using (true) with check (true);
drop policy if exists "équipe" on company_journal;
create policy "équipe" on company_journal for all to authenticated using (true) with check (true);
grant select, insert, update, delete on news_flags, company_notes, company_journal to authenticated, service_role;
