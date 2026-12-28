'use strict';
// Acesso ao PostgreSQL. Em produção usa o `pg` com DATABASE_URL; os testes e o
// servidor de desenvolvimento injetam um banco em memória com setDb().
const SCHEMA = require('./schema');
const { HttpError } = require('./http');

let injected = null;
let pool = null;
let ready = null;

function setDb(db) { injected = db; pool = null; ready = null; }

function backend() {
    if (injected) return injected;
    if (pool) return pool;
    const url = process.env.DATABASE_URL;
    if (!url) throw new HttpError(503, 'not_configured', 'Banco de dados não configurado (DATABASE_URL).');
    const { Pool } = require('pg');
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
    pool = new Pool({
        connectionString: url,
        max: 3,
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 8_000,
        // Provedores como Neon/Supabase já pedem sslmode na URL; sem isso, exige TLS fora do localhost.
        ssl: local || /sslmode=/.test(url) ? undefined : { rejectUnauthorized: true }
    });
    pool.on('error', (e) => console.error('pg pool:', e.message));
    return pool;
}

async function ensure(db) {
    if (!ready) {
        ready = (db.exec ? db.exec(SCHEMA) : db.query(SCHEMA)).catch((e) => { ready = null; throw e; });
    }
    await ready;
}

async function query(text, params = []) {
    const db = backend();
    await ensure(db);
    const res = await db.query(text, params);
    return res.rows;
}

// Roda fn(q) numa transação, com todas as consultas na MESMA conexão (query() pode usar uma
// conexão do pool diferente a cada chamada, e aí nem a trava nem a transação valeriam).
async function tx(fn) {
    const db = backend();
    await ensure(db);
    const runner = (conn) => async (text, params = []) => (await conn.query(text, params)).rows;
    if (db.transaction) return db.transaction((conn) => fn(runner(conn))); // PGlite

    const client = await db.connect();
    let broken; // conexão com defeito: o pool descarta em vez de reaproveitar
    const onError = (e) => { broken = e; };
    client.on('error', onError);
    try {
        await client.query('begin');
        const out = await fn(runner(client));
        await client.query('commit');
        return out;
    } catch (e) {
        try { await client.query('rollback'); } catch (err) { broken = err; }
        throw e;
    } finally {
        client.removeListener('error', onError);
        client.release(broken);
    }
}

module.exports = { query, tx, setDb };
