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
`;
