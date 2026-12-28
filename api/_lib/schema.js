'use strict';
// Esquema do PostgreSQL. É idempotente: roda uma vez por instância da função (db.js).
module.exports = `
create table if not exists users (
    id            integer generated always as identity primary key,
    label         text        not null,                 -- nome interno (só o admin vê)
    code_hash     text        not null unique,          -- sha256 do código; o código em si nunca é guardado
    code_hint     text        not null,                 -- últimos 4 caracteres, para o admin reconhecer
    max_devices   integer     not null default 2 check (max_devices between 1 and 20),
    blocked       boolean     not null default false,
    expires_at    timestamptz,
    created_at    timestamptz not null default now(),
    last_login_at timestamptz
);

create table if not exists sessions (
    id           integer generated always as identity primary key,
    user_id      integer     not null references users(id) on delete cascade,
    token_hash   text        not null unique,           -- sha256 do token do aparelho
    device_id    text        not null,
    device_name  text        not null default '',
    created_at   timestamptz not null default now(),
    last_seen_at timestamptz not null default now(),
    revoked_at   timestamptz
);
create index if not exists sessions_user_idx on sessions (user_id);
create index if not exists sessions_seen_idx on sessions (last_seen_at);

create table if not exists attempts (
    key text        not null,
    at  timestamptz not null default now()
);
create index if not exists attempts_key_idx on attempts (key, at);
-- Identifica a tentativa reservada, para devolver a vaga quando o login dá certo.
alter table attempts add column if not exists ref text;

-- Último passo de 30 s do 2FA já usado no painel (uma linha só): cada código vale uma vez.
create table if not exists admin_totp (
    id        integer primary key check (id = 1),
    last_step bigint  not null
);

-- Cookies do painel encerrados em "Sair", guardados até a hora em que venceriam.
create table if not exists admin_revoked (
    id         text        primary key,
    expires_at timestamptz not null
);

-- Perfis (estilo Netflix): cada código de acesso tem até 5, cada um com o seu histórico.
create table if not exists profiles (
    id         integer generated always as identity primary key,
    user_id    integer     not null references users(id) on delete cascade,
    name       text        not null,
    avatar     integer     not null default 0 check (avatar between 0 and 11),
    created_at timestamptz not null default now()
);
create index if not exists profiles_user_idx on profiles (user_id);
-- Personagem da foto do perfil (public/js/avatars.js); 0 = só a inicial do nome.
alter table profiles add column if not exists icon integer not null default 0 check (icon between 0 and 63);

-- Biblioteca / "Continuar assistindo" de cada perfil (um item por filme ou série).
create table if not exists library_items (
    profile_id integer not null references profiles(id) on delete cascade,
    meta_id    text    not null,
    data       jsonb   not null,
    mtime      bigint  not null,
    primary key (profile_id, meta_id)
);

-- Data original de um aparelho com o relógio adiantado (em mtime fica a hora do servidor). Serve para
-- reconhecer o mesmo item quando esse aparelho o reenvia, sem apagar o que veio depois.
alter table library_items add column if not exists raw_mtime bigint;

-- Addons instalados, por conta (código de acesso): configurou num aparelho, vale em todos.
create table if not exists account_addons (
    user_id integer primary key references users(id) on delete cascade,
    urls    jsonb  not null,
    mtime   bigint not null
);
alter table account_addons add column if not exists raw_mtime bigint;
`;
