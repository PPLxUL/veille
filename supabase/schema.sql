-- ============================================================
--  Vela : schéma de la base Supabase
--  À coller dans Supabase > SQL Editor > New query > Run
--  Peut être relancé sans risque (aucune donnée n'est effacée).
-- ============================================================

-- Sociétés suivies (gérées depuis l'app)
create table if not exists companies (
  ticker          text primary key,               -- symbole Yahoo : NVDA, ENX.PA...
  name            text not null,
  status          text not null default 'covered' check (status in ('covered','peer')),
  cik             text,                           -- identifiant SEC (US)
  aliases         text[] not null default '{}',
  feeds           text[] not null default '{}',
  peers           text[] not null default '{}',
  price_alert_pct numeric not null default 5,
  active          boolean not null default true,
  created_at      timestamptz not null default now()
);

create table if not exists news (
  id          text primary key,
  ticker      text not null,
  source      text not null,
  title       text not null,
  url         text,
  published   timestamptz,
  category    text,
  importance  int not null default 1,
  created_at  timestamptz not null default now()
);
create index if not exists news_ticker_published on news (ticker, published desc);
create index if not exists news_published on news (published desc);

create table if not exists events (
  id          text primary key,
  ticker      text,                               -- null = macro
  type        text not null,                      -- EARNINGS, EX_DIVIDEND, DIVIDEND_PAY, AGM, FED, BCE, CUSTOM...
  date        date not null,
  time        text,
  title       text not null,
  confirmed   boolean not null default false,
  source      text,
  updated_at  timestamptz not null default now()
);
create index if not exists events_date on events (date);

create table if not exists prices (
  ticker      text not null,
  date        date not null,
  close       numeric,
  change_pct  numeric,
  primary key (ticker, date)
);

create table if not exists price_alerts (
  ticker      text not null,
  date        date not null,
  direction   text not null,
  change_pct  numeric,
  primary key (ticker, date, direction)
);

-- Réglages de notification, un par utilisateur
create table if not exists profiles (
  user_id           uuid primary key references auth.users on delete cascade,
  display_name      text,
  -- niveau par catégorie : 'push' (notification), 'recap' (fil + récap seulement), 'off' (masqué)
  category_levels   jsonb not null default '{"resultats":"push","guidance":"push","ma":"push","dirigeants":"push",
                       "notation":"recap","contrat":"recap","capital":"recap","juridique":"recap","restructuration":"recap","evenement":"recap","autre":"recap"}',
  official_only     boolean not null default true,   -- push seulement pour les communiqués officiels (SEC, IR)
  price_alerts      boolean not null default true,
  earnings_reminder boolean not null default true,   -- rappel la veille des résultats
  macro_reminder    boolean not null default true,   -- rappel la veille Fed / BCE
  peer_push         boolean not null default false,
  quiet_start       int not null default 22,         -- heures de silence (heure de Paris)
  quiet_end         int not null default 7,
  muted_tickers     text[] not null default '{}',
  updated_at        timestamptz not null default now()
);

create table if not exists push_subscriptions (
  endpoint    text primary key,
  user_id     uuid not null references auth.users on delete cascade,
  p256dh      text not null,
  auth        text not null,
  device      text,
  created_at  timestamptz not null default now()
);

create table if not exists notifications_log (
  user_id     uuid not null,
  key         text not null,                      -- id de la news, de l'alerte ou du rappel
  sent_at     timestamptz not null default now(),
  primary key (user_id, key)
);

-- Configuration de l'app (clé publique des notifications...) lisible par les connectés
create table if not exists app_config (
  key   text primary key,
  value text not null
);
-- Secrets générés par le moteur (clé privée des notifications). Aucune règle d'accès :
-- seule la clé service (moteur de collecte) peut les lire.
create table if not exists app_secrets (
  key   text primary key,
  value text not null
);

-- Profil créé automatiquement à l'inscription
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (user_id, display_name) values (new.id, split_part(new.email, '@', 1))
  on conflict do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ------------------------------------------------------------
--  Sécurité : seuls les utilisateurs connectés voient les données.
--  Le moteur de collecte utilise la clé service (contourne ces règles).
-- ------------------------------------------------------------
alter table companies          enable row level security;
alter table news               enable row level security;
alter table events             enable row level security;
alter table prices             enable row level security;
alter table price_alerts       enable row level security;
alter table profiles           enable row level security;
alter table push_subscriptions enable row level security;
alter table notifications_log  enable row level security;
alter table app_config         enable row level security;
alter table app_secrets        enable row level security;

drop policy if exists "lecture connectée" on companies;
create policy "lecture connectée" on companies    for select to authenticated using (true);
drop policy if exists "gestion connectée" on companies;
create policy "gestion connectée" on companies    for all    to authenticated using (true) with check (true);
drop policy if exists "lecture connectée" on news;
create policy "lecture connectée" on news         for select to authenticated using (true);
drop policy if exists "lecture connectée" on events;
create policy "lecture connectée" on events       for select to authenticated using (true);
drop policy if exists "ajout manuel" on events;
create policy "ajout manuel" on events       for all    to authenticated using (type = 'CUSTOM') with check (type = 'CUSTOM');
drop policy if exists "lecture connectée" on prices;
create policy "lecture connectée" on prices       for select to authenticated using (true);
drop policy if exists "lecture connectée" on price_alerts;
create policy "lecture connectée" on price_alerts for select to authenticated using (true);
drop policy if exists "mon profil" on profiles;
create policy "mon profil" on profiles     for all    to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "mes appareils" on push_subscriptions;
create policy "mes appareils" on push_subscriptions for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Accès API : les règles ci-dessus filtrent ensuite ligne par ligne
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to authenticated, service_role;

drop policy if exists "lecture connectée" on app_config;
create policy "lecture connectée" on app_config for select to authenticated using (true);

-- ------------------------------------------------------------
--  Sociétés de départ
-- ------------------------------------------------------------
insert into companies (ticker, name, status, cik, aliases, peers) values
  ('VST',    'Vistra',               'covered', '1692819', '{Vistra}',             '{CEG,NRG,TLN}'),
  ('NVDA',   'NVIDIA',               'covered', '1045810', '{Nvidia,NVIDIA}',      '{AMD,AVGO,TSM}'),
  ('ENX.PA', 'Euronext',             'covered', null,      '{Euronext}',           '{DB1.DE,LSEG.L}'),
  ('CEG',    'Constellation Energy', 'peer',    null,      '{"Constellation Energy"}', '{}'),
  ('NRG',    'NRG Energy',           'peer',    null,      '{"NRG Energy"}',       '{}'),
  ('TLN',    'Talen Energy',         'peer',    null,      '{"Talen Energy"}',     '{}'),
  ('AMD',    'AMD',                  'peer',    null,      '{AMD,"Advanced Micro Devices"}', '{}'),
  ('AVGO',   'Broadcom',             'peer',    null,      '{Broadcom}',           '{}'),
  ('TSM',    'TSMC',                 'peer',    null,      '{TSMC,"Taiwan Semiconductor"}', '{}'),
  ('DB1.DE', 'Deutsche Börse',       'peer',    null,      '{"Deutsche Börse","Deutsche Boerse"}', '{}'),
  ('LSEG.L', 'LSEG',                 'peer',    null,      '{LSEG,"London Stock Exchange Group"}', '{}')
on conflict (ticker) do nothing;

-- Mise à jour 002 (incluse ici pour les nouvelles installations)
alter table news add column if not exists publisher text;
alter table profiles add column if not exists sources text[] not null default '{}';
