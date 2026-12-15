#!/usr/bin/env node
// Testa uma DATABASE_URL (Neon, Railway…) antes de cadastrar na Vercel: conecta, cria as tabelas
// do V+ (se faltarem) e lista o que existe. Não grava a URL em lugar nenhum.
//
//   node tools/check-db.js "postgresql://usuario:senha@host/banco?sslmode=require"
//   (ou defina DATABASE_URL no ambiente)

const url = process.argv[2] || process.env.DATABASE_URL;
if (!url || !/^postgres(ql)?:\/\//.test(url)) {
    console.error('Passe a connection string: node tools/check-db.js "postgresql://..."');
    process.exit(1);
}
process.env.DATABASE_URL = url;

const { query } = require('../api/_lib/db');
const host = url.replace(/^[a-z]+:\/\/[^@]*@/, '').replace(/[/?].*$/, '');

(async () => {
    const [v] = await query('select version() as v, current_database() as db');
    console.log(`Conectou em ${host} (banco ${v.db})`);
    console.log(v.v.split(',')[0]);
    const tables = await query(`select table_name from information_schema.tables where table_schema = 'public' order by 1`);
    console.log('Tabelas:', tables.map((t) => t.table_name).join(', ') || '(nenhuma)');
    const [n] = await query('select (select count(*) from users)::int as users, (select count(*) from sessions)::int as sessions');
    console.log(`Acessos: ${n.users} · Sessões: ${n.sessions}`);
    console.log('\nOK: esta URL serve para a DATABASE_URL da Vercel.');
    process.exit(0);
})().catch((e) => {
    console.error('\nFalhou:', e.message);
    if (/password authentication|SASL/i.test(e.message)) console.error('Dica: confira usuário e senha da connection string.');
    if (/ENOTFOUND|ECONNREFUSED|timeout/i.test(e.message)) console.error('Dica: confira o host e a internet.');
    process.exit(1);
});
