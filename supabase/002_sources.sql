-- Vela, mise à jour 002 : source de chaque news (Reuters, Les Echos...) et choix des sources par personne.
-- À coller dans Supabase > SQL Editor > New query > Run. Peut être relancé sans risque.
alter table news add column if not exists publisher text;
alter table profiles add column if not exists sources text[] not null default '{}';  -- vide = toutes les sources reconnues
