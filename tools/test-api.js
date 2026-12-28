#!/usr/bin/env node
// Teste de ponta a ponta da API de login (banco PostgreSQL em memória via PGlite).
//   node tools/test-api.js

const http = require('http');
const assert = require('assert/strict');
const crypto = require('crypto');
const path = require('path');
const { spawn } = require('child_process');

process.env.APP_SECRET = crypto.randomBytes(32).toString('base64url');
process.env.ADMIN_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';
const S = require('../api/_lib/security');
const ADMIN_PASSWORD = 'senha-de-teste-123';
process.env.ADMIN_PASSWORD_HASH = S.hashPassword(ADMIN_PASSWORD);

let passed = 0;
const results = [];
async function test(name, fn) {
    try { await fn(); passed++; results.push(`  ok   ${name}`); }
    catch (e) { results.push(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); process.exitCode = 1; }
}

(async () => {
    const db = require('../api/_lib/db');
    const { PGlite } = require('@electric-sql/pglite');
    const pg = new PGlite();
    // O banco em memória responde na hora e atende um pedido por vez. Com latency > 0 cada consulta
    // demora como num banco pela rede, e os pedidos simultâneos se misturam de verdade.
    let latency = 0;
    const wait = () => (latency ? new Promise((r) => setTimeout(r, latency)) : null);
    const memoryDb = {
        exec: (sql) => pg.exec(sql),
        query: async (text, params) => { await wait(); return pg.query(text, params); },
        transaction: async (fn) => { await wait(); return pg.transaction(fn); }
    };
    db.setDb(memoryDb);
    const slowly = async (fn) => { latency = 20; try { return await fn(); } finally { latency = 0; } };
    const api = require('../api/index');

    const server = http.createServer(async (req, res) => {
        const u = new URL(req.url, 'http://x');
        // Imita a Vercel: ela já leu o corpo, e req.body o interpreta só quando é acessado.
        if (req.headers['x-test-vercel']) {
            const chunks = [];
            for await (const c of req) chunks.push(c);
            const text = Buffer.concat(chunks).toString('utf8');
            if (req.headers['x-test-vercel'] === 'sem-tamanho') delete req.headers['content-length'];
            Object.defineProperty(req, 'body', { get() {
                if (!text) return undefined;
                try { return JSON.parse(text); } catch { throw Object.assign(new Error('Invalid JSON'), { statusCode: 400 }); }
            } });
        }
        req.url = `/api/index?r=${encodeURIComponent(u.pathname.replace(/^\/api\//, ''))}`;
        api(req, res);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;

    async function call(method, path, { body, token, cookie, headers = {}, raw } = {}) {
        const h = { ...headers };
        if (body !== undefined || raw !== undefined) h['Content-Type'] ??= 'application/json';
        if (token) h.Authorization = `Bearer ${token}`;
        if (cookie) h.Cookie = cookie;
        const r = await fetch(base + path, { method, headers: h, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
        const text = await r.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* sem corpo */ }
        return { status: r.status, json, headers: r.headers };
    }
    const dev = () => crypto.randomBytes(18).toString('base64url');
    const otp = () => S.totp(process.env.ADMIN_TOTP_SECRET);
    // Cada código 2FA é de um passo de 30 s: adianta o relógio do teste para o próximo.
    const realNow = Date.now;
    let clock = 35_000 - (realNow() % 30_000); // começa no início de um passo, para ele não virar no meio de um teste
    Date.now = () => realNow() + clock;
    const nextOtp = () => { clock += 30_000; return otp(); };
    const from = (ip) => ({ 'X-Forwarded-For': ip }); // cada teste de limite usa o seu IP
    const statuses = (rs) => rs.reduce((n, r) => ({ ...n, [r.status]: (n[r.status] || 0) + 1 }), {});

    // ---------- admin ----------
    let cookie;
    await test('admin: rotas protegidas recusam quem não entrou', async () => {
        assert.equal((await call('GET', '/api/admin/stats')).status, 401);
        assert.equal((await call('GET', '/api/admin/users')).status, 401);
        assert.equal((await call('POST', '/api/admin/users', { body: { label: 'x' } })).status, 401);
    });
    await test('admin: senha errada e 2FA errado são recusados', async () => {
        assert.equal((await call('POST', '/api/admin/login', { body: { password: 'errada', otp: otp() } })).status, 401);
        assert.equal((await call('POST', '/api/admin/login', { body: { password: ADMIN_PASSWORD, otp: '000000' } })).status, 401);
    });
    await test('admin: senha + 2FA corretos geram cookie HttpOnly/SameSite=Strict', async () => {
        const r = await call('POST', '/api/admin/login', { body: { password: ADMIN_PASSWORD, otp: otp() } });
        assert.equal(r.status, 200);
        const sc = r.headers.get('set-cookie');
        assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/); assert.match(sc, /Path=\/api\/admin/);
        cookie = sc.split(';')[0];
    });
    await test('admin: cookie adulterado é recusado', async () => {
        const bad = cookie.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
        assert.equal((await call('GET', '/api/admin/stats', { cookie: bad })).status, 401);
    });
    await test('admin: POST que não é JSON (formulário de outro site) é recusado', async () => {
        const r = await call('POST', '/api/admin/users', { cookie, raw: 'label=x', headers: { 'Content-Type': 'text/plain' } });
        assert.equal(r.status, 415);
    });
    await test('admin: rotas do painel não liberam CORS', async () => {
        const r = await call('GET', '/api/admin/stats', { cookie, headers: { Origin: 'https://evil.example' } });
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('access-control-allow-origin'), null);
    });

    // ---------- criação ----------
    let u1, code1;
    await test('admin: cria usuário e devolve o código uma única vez', async () => {
        const r = await call('POST', '/api/admin/users', { cookie, body: { label: 'João (teste)', maxDevices: 2 } });
        assert.equal(r.status, 201);
        assert.match(r.json.code, /^VP-[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/);
        u1 = r.json.user; code1 = r.json.code;
        assert.equal(u1.codeHint, code1.slice(-4));
        const list = await call('GET', '/api/admin/users', { cookie });
        assert.ok(!JSON.stringify(list.json).includes(code1.replace(/-/g, '').slice(2, 14)), 'listagem não pode expor o código');
    });
    await test('banco: o código não é guardado em texto puro', async () => {
        const { rows } = await pg.query('select code_hash from users where id = $1', [u1.id]);
        assert.equal(rows[0].code_hash, S.sha256(S.normalizeCode(code1)));
        assert.ok(!rows[0].code_hash.includes(code1.slice(3, 7)));
    });
    await test('admin: valida entradas (nome vazio, limite fora da faixa)', async () => {
        assert.equal((await call('POST', '/api/admin/users', { cookie, body: { label: '  ' } })).status, 400);
        assert.equal((await call('POST', '/api/admin/users', { cookie, body: { label: 'a', maxDevices: 99 } })).status, 400);
    });

    // ---------- login do usuário ----------
    const devA = dev(), devB = dev(), devC = dev();
    let tokenA, tokenB;
    await test('login: código inexistente → 401 genérico', async () => {
        const r = await call('POST', '/api/login', { body: { code: 'VP-AAAA-AAAA-AAAA-AAAA', deviceId: devA } });
        assert.equal(r.status, 401); assert.equal(r.json.error, 'invalid_code');
    });
    await test('login: aceita minúsculas, espaços e sem hífens', async () => {
        const messy = code1.toLowerCase().replace(/-/g, ' ');
        const r = await call('POST', '/api/login', { body: { code: messy, deviceId: devA, deviceName: 'Windows · Chrome' } });
        assert.equal(r.status, 200); assert.equal(r.json.user.label, 'João (teste)');
        tokenA = r.json.token;
        assert.ok(tokenA.length >= 40);
    });
    await test('ping: sessão válida responde e some do offline', async () => {
        const r = await call('POST', '/api/ping', { token: tokenA, body: {} });
        assert.equal(r.status, 200); assert.equal(r.json.ok, true);
    });
    await test('ping: token falso → 401', async () => {
        assert.equal((await call('POST', '/api/ping', { token: 'x'.repeat(43), body: {} })).status, 401);
        assert.equal((await call('POST', '/api/ping', { body: {} })).status, 401);
    });
    await test('painel: contadores mostram 1 aparelho / 1 usuário online', async () => {
        const s = (await call('GET', '/api/admin/stats', { cookie })).json;
        assert.equal(s.online_devices, 1); assert.equal(s.online_users, 1); assert.equal(s.total_users, 1);
    });
    await test('login: segundo aparelho entra; terceiro bate no limite de 2', async () => {
        const b = await call('POST', '/api/login', { body: { code: code1, deviceId: devB } });
        assert.equal(b.status, 200); tokenB = b.json.token;
        const c = await call('POST', '/api/login', { body: { code: code1, deviceId: devC } });
        assert.equal(c.status, 403); assert.equal(c.json.error, 'device_limit');
    });
    await test('login: entrar de novo no MESMO aparelho não gasta vaga e invalida o token antigo', async () => {
        const again = await call('POST', '/api/login', { body: { code: code1, deviceId: devA } });
        assert.equal(again.status, 200);
        assert.equal((await call('POST', '/api/ping', { token: tokenA, body: {} })).status, 401);
        tokenA = again.json.token;
        assert.equal((await call('POST', '/api/ping', { token: tokenA, body: {} })).status, 200);
    });
    await test('painel: lista os aparelhos e permite desconectar um', async () => {
        const sessions = (await call('GET', `/api/admin/users/${u1.id}/sessions`, { cookie })).json.sessions;
        assert.equal(sessions.length, 2);
        const target = sessions.find((s) => s.device_name === '') || sessions[0];
        assert.equal((await call('POST', `/api/admin/sessions/${target.id}/revoke`, { cookie, body: {} })).status, 200);
        const after = (await call('GET', `/api/admin/users/${u1.id}/sessions`, { cookie })).json.sessions;
        assert.equal(after.length, 1);
        // Reconecta o que foi derrubado para os próximos testes.
        const r = await call('POST', '/api/login', { body: { code: code1, deviceId: devB } });
        assert.equal(r.status, 200); tokenB = r.json.token;
    });
    await test('CORS: app em localhost pode chamar a API; site qualquer não', async () => {
        const ok = await call('POST', '/api/ping', { token: tokenA, body: {}, headers: { Origin: 'http://127.0.0.1:4171' } });
        assert.equal(ok.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4171');
        const no = await call('POST', '/api/ping', { token: tokenA, body: {}, headers: { Origin: 'https://evil.example' } });
        assert.equal(no.headers.get('access-control-allow-origin'), null);
        const pre = await call('OPTIONS', '/api/login', { headers: { Origin: 'http://localhost:4170' } });
        assert.equal(pre.status, 204);
    });

    // ---------- bloqueio / validade / novo código ----------
    await test('bloquear: derruba as sessões e impede novo login; desbloquear volta', async () => {
        assert.equal((await call('POST', `/api/admin/users/${u1.id}/update`, { cookie, body: { blocked: true } })).status, 200);
        assert.equal((await call('POST', '/api/ping', { token: tokenA, body: {} })).status, 401);
        const r = await call('POST', '/api/login', { body: { code: code1, deviceId: devA } });
        assert.equal(r.status, 403); assert.equal(r.json.error, 'blocked');
        const s = (await call('GET', '/api/admin/stats', { cookie })).json;
        assert.equal(s.online_devices, 0); assert.equal(s.blocked_users, 1);
        await call('POST', `/api/admin/users/${u1.id}/update`, { cookie, body: { blocked: false } });
        const back = await call('POST', '/api/login', { body: { code: code1, deviceId: devA } });
        assert.equal(back.status, 200); tokenA = back.json.token;
    });
    await test('validade: vencido não entra; renovar +30 dias libera', async () => {
        const c = (await call('POST', '/api/admin/users', { cookie, body: { label: 'Vencido', expiresInDays: 5 } })).json;
        await pg.query(`update users set expires_at = now() - interval '1 day' where id = $1`, [c.user.id]);
        const r = await call('POST', '/api/login', { body: { code: c.code, deviceId: dev() } });
        assert.equal(r.status, 403); assert.equal(r.json.error, 'expired');
        const upd = await call('POST', `/api/admin/users/${c.user.id}/update`, { cookie, body: { extendDays: 30 } });
        assert.equal(upd.status, 200);
        const days = (new Date(upd.json.user.expires_at) - Date.now()) / 86400000;
        assert.ok(days > 29 && days < 31, `renovou ${days} dias`);
        assert.equal((await call('POST', '/api/login', { body: { code: c.code, deviceId: dev() } })).status, 200);
    });
    await test('validade: sessão ativa cai quando o acesso vence', async () => {
        const c = (await call('POST', '/api/admin/users', { cookie, body: { label: 'Vai vencer', expiresInDays: 5 } })).json;
        const t = (await call('POST', '/api/login', { body: { code: c.code, deviceId: dev() } })).json.token;
        assert.equal((await call('POST', '/api/ping', { token: t, body: {} })).status, 200);
        await pg.query(`update users set expires_at = now() - interval '1 minute' where id = $1`, [c.user.id]);
        assert.equal((await call('POST', '/api/ping', { token: t, body: {} })).status, 401);
    });
    await test('sessão sem sinal por 30 dias deixa de valer e libera a vaga', async () => {
        const c = (await call('POST', '/api/admin/users', { cookie, body: { label: 'Parado', maxDevices: 1 } })).json;
        const t = (await call('POST', '/api/login', { body: { code: c.code, deviceId: dev() } })).json.token;
        assert.equal((await call('POST', '/api/login', { body: { code: c.code, deviceId: dev() } })).status, 403);
        await pg.query(`update sessions set last_seen_at = now() - interval '31 days' where user_id = $1`, [c.user.id]);
        assert.equal((await call('POST', '/api/ping', { token: t, body: {} })).status, 401);
        assert.equal((await call('POST', '/api/login', { body: { code: c.code, deviceId: dev() } })).status, 200);
    });
    await test('"online" considera só quem mandou sinal nos últimos 3 minutos', async () => {
        const mine = (await pg.query('select count(*)::int n from sessions where user_id=$1 and revoked_at is null', [u1.id])).rows[0].n;
        assert.ok(mine >= 1);
        const before = (await call('GET', '/api/admin/stats', { cookie })).json.online_devices;
        await pg.query(`update sessions set last_seen_at = now() - interval '10 minutes' where user_id = $1`, [u1.id]);
        const after = (await call('GET', '/api/admin/stats', { cookie })).json.online_devices;
        assert.equal(before - after, mine);
        const tp = await call('POST', '/api/ping', { token: tokenA, body: {} }); // volta a ficar online
        assert.equal(tp.status, 200);
    });
    await test('novo código: o antigo morre e todos os aparelhos saem', async () => {
        const r = await call('POST', `/api/admin/users/${u1.id}/regenerate`, { cookie, body: {} });
        assert.equal(r.status, 200); assert.notEqual(r.json.code, code1);
        assert.equal((await call('POST', '/api/ping', { token: tokenA, body: {} })).status, 401);
        assert.equal((await call('POST', '/api/login', { body: { code: code1, deviceId: devA } })).status, 401);
        const ok = await call('POST', '/api/login', { body: { code: r.json.code, deviceId: devA } });
        assert.equal(ok.status, 200); tokenA = ok.json.token; code1 = r.json.code;
    });
    await test('sair: encerra só a sessão do aparelho', async () => {
        assert.equal((await call('POST', '/api/logout', { token: tokenA, body: {} })).status, 200);
        assert.equal((await call('POST', '/api/ping', { token: tokenA, body: {} })).status, 401);
    });
    await test('desconectar todos os aparelhos pelo painel', async () => {
        const t1 = (await call('POST', '/api/login', { body: { code: code1, deviceId: devA } })).json.token;
        const t2 = (await call('POST', '/api/login', { body: { code: code1, deviceId: devB } })).json.token;
        assert.equal((await call('POST', `/api/admin/users/${u1.id}/logout-all`, { cookie, body: {} })).status, 200);
        assert.equal((await call('POST', '/api/ping', { token: t1, body: {} })).status, 401);
        assert.equal((await call('POST', '/api/ping', { token: t2, body: {} })).status, 401);
    });
    await test('excluir usuário apaga as sessões em cascata', async () => {
        const c = (await call('POST', '/api/admin/users', { cookie, body: { label: 'Apagar' } })).json;
        const t = (await call('POST', '/api/login', { body: { code: c.code, deviceId: dev() } })).json.token;
        assert.equal((await call('POST', `/api/admin/users/${c.user.id}/delete`, { cookie, body: {} })).status, 200);
        assert.equal((await call('POST', '/api/ping', { token: t, body: {} })).status, 401);
        const { rows } = await pg.query('select count(*)::int n from sessions where user_id = $1', [c.user.id]);
        assert.equal(rows[0].n, 0);
        assert.equal((await call('POST', `/api/admin/users/${c.user.id}/delete`, { cookie, body: {} })).status, 404);
    });
    // ---------- perfis ----------
    let pt1, pt2, pA, pB;
    await test('perfis: código novo começa sem perfis; cria até 5', async () => {
        const c1 = (await call('POST', '/api/admin/users', { cookie, body: { label: 'Família 1' } })).json;
        const c2 = (await call('POST', '/api/admin/users', { cookie, body: { label: 'Família 2' } })).json;
        pt1 = (await call('POST', '/api/login', { body: { code: c1.code, deviceId: dev() } })).json.token;
        pt2 = (await call('POST', '/api/login', { body: { code: c2.code, deviceId: dev() } })).json.token;
        assert.deepEqual((await call('POST', '/api/profiles', { token: pt1, body: {} })).json.profiles, []);
        const a = await call('POST', '/api/profiles/create', { token: pt1, body: { name: '  Ana  ', avatar: 3 } });
        assert.equal(a.status, 201); pA = a.json.profile;
        assert.equal(pA.name, 'Ana'); assert.equal(pA.avatar, 3);
        pB = (await call('POST', '/api/profiles/create', { token: pt1, body: { name: 'Beto' } })).json.profile;
        for (let i = 0; i < 3; i++) assert.equal((await call('POST', '/api/profiles/create', { token: pt1, body: { name: 'P' + i } })).status, 201);
        assert.equal((await call('POST', '/api/profiles/create', { token: pt1, body: { name: 'Sexto' } })).status, 403);
        assert.equal((await call('POST', '/api/profiles/create', { token: pt1, body: { name: '   ' } })).status, 400);
        assert.equal((await call('POST', '/api/profiles', { token: pt1, body: {} })).json.profiles.length, 5);
    });
    await test('perfis: sem sessão não entra; outro código não vê nem mexe', async () => {
        assert.equal((await call('POST', '/api/profiles', { body: {} })).status, 401);
        assert.deepEqual((await call('POST', '/api/profiles', { token: pt2, body: {} })).json.profiles, []);
        assert.equal((await call('POST', '/api/profiles/update', { token: pt2, body: { id: pA.id, name: 'X' } })).status, 404);
        assert.equal((await call('POST', '/api/profiles/delete', { token: pt2, body: { id: pA.id } })).status, 404);
        assert.equal((await call('POST', '/api/library', { token: pt2, body: { profileId: pA.id } })).status, 404);
        assert.equal((await call('POST', '/api/library/put', { token: pt2, body: { profileId: pA.id, items: [{ id: 'tt1', mtime: 1 }] } })).status, 404);
    });
    await test('biblioteca: cada perfil tem a sua; item mais antigo não sobrescreve', async () => {
        const T = Date.now();
        const film = { id: 'tt0111161', type: 'movie', mtime: T, timeOffset: 50 };
        const show = { id: 'tt0903747', type: 'series', mtime: T, timeOffset: 10 };
        assert.equal((await call('POST', '/api/library/put', { token: pt1, body: { profileId: pA.id, items: [film] } })).json.saved, 1);
        await call('POST', '/api/library/put', { token: pt1, body: { profileId: pB.id, items: [show] } });
        const a = (await call('POST', '/api/library', { token: pt1, body: { profileId: pA.id } })).json.items;
        const b = (await call('POST', '/api/library', { token: pt1, body: { profileId: pB.id } })).json.items;
        assert.deepEqual(a.map((i) => i.id), ['tt0111161']);
        assert.deepEqual(b.map((i) => i.id), ['tt0903747']);
        const old = await call('POST', '/api/library/put', { token: pt1, body: { profileId: pA.id, items: [{ ...film, mtime: T - 500, timeOffset: 1 }] } });
        assert.equal(old.json.saved, 0);
        await call('POST', '/api/library/put', { token: pt1, body: { profileId: pA.id, items: [{ ...film, mtime: T + 1000, timeOffset: 99 }] } });
        const a2 = (await call('POST', '/api/library', { token: pt1, body: { profileId: pA.id } })).json.items;
        assert.equal(a2[0].timeOffset, 99);
    });
    await test('histórico de antes do perfil existir não entra (nem de outra conta/aparelho)', async () => {
        const p = (await call('POST', '/api/profiles', { token: pt1, body: {} })).json.profiles.find((x) => x.id === pA.id);
        assert.ok(p.createdAt > 0, 'perfil informa quando foi criado');
        const antigo = { id: 'tt0099785', type: 'movie', mtime: p.createdAt - 24 * 3600 * 1000, timeOffset: 30 };
        assert.equal((await call('POST', '/api/library/put', { token: pt1, body: { profileId: pA.id, items: [antigo] } })).json.saved, 0);
        // Item antigo que já estava no banco (migração errada de antes) é apagado ao ler.
        await pg.query('insert into library_items (profile_id, meta_id, data, mtime) values ($1, $2, $3::jsonb, $4)', [pA.id, antigo.id, JSON.stringify(antigo), antigo.mtime]);
        const a = (await call('POST', '/api/library', { token: pt1, body: { profileId: pA.id } })).json.items;
        assert.ok(!a.some((i) => i.id === antigo.id));
        assert.ok(a.some((i) => i.id === 'tt0111161'), 'o que o perfil assistiu continua');
    });
    await test('perfis: renomear e excluir (leva a biblioteca junto)', async () => {
        const r = await call('POST', '/api/profiles/update', { token: pt1, body: { id: pB.id, name: 'Roberto', avatar: 5 } });
        assert.equal(r.json.profile.name, 'Roberto');
        assert.equal((await call('POST', '/api/profiles/delete', { token: pt1, body: { id: pB.id } })).status, 200);
        const { rows } = await pg.query('select count(*)::int n from library_items where profile_id = $1', [pB.id]);
        assert.equal(rows[0].n, 0);
    });

    await test('entradas malucas não derrubam a API', async () => {
        assert.equal((await call('POST', '/api/login', { raw: '{nao-e-json' })).status, 400);
        assert.equal((await call('POST', '/api/login', { body: { code: code1, deviceId: 'curto' } })).status, 400);
        assert.equal((await call('POST', '/api/login', { body: { code: { a: 1 }, deviceId: dev() } })).status, 401);
        assert.equal((await call('GET', '/api/nada')).status, 404);
        assert.equal((await call('POST', '/api/admin/users/abc/update', { cookie, body: {} })).status, 404);
        assert.equal((await call('POST', `/api/admin/users/${u1.id}/update`, { cookie, body: {} })).status, 400);
    });
    await test('SQL injection no código/nome não passa', async () => {
        const r = await call('POST', '/api/login', { body: { code: "' OR 1=1 --", deviceId: dev() } });
        assert.equal(r.status, 401);
        const c = await call('POST', '/api/admin/users', { cookie, body: { label: "Robert'); drop table users;--" } });
        assert.equal(c.status, 201);
        assert.equal((await call('GET', '/api/admin/users', { cookie })).status, 200);
    });

    // ---------- limite de tentativas com pedidos simultâneos ----------
    await test('limite: 40 logins errados ao mesmo tempo no painel → só 5 são avaliados', async () => {
        const rs = await slowly(() => Promise.all(Array.from({ length: 40 }, (_, i) => call('POST', '/api/admin/login', { headers: from('10.1.0.1'), body: { password: 'errada' + i, otp: '123456' } }))));
        assert.deepEqual(statuses(rs), { 401: 5, 429: 35 });
    });
    await test('limite: 40 códigos errados ao mesmo tempo → só 10 são avaliados', async () => {
        const rs = await slowly(() => Promise.all(Array.from({ length: 40 }, () => call('POST', '/api/login', { headers: from('10.1.0.2'), body: { code: 'VP-ZZZZ-ZZZZ-ZZZZ-ZZZZ', deviceId: dev() } }))));
        assert.deepEqual(statuses(rs), { 401: 10, 429: 30 });
    });
    await test('limite: login certo (ou recusado por outro motivo) não gasta tentativa', async () => {
        const c = (await call('POST', '/api/admin/users', { cookie, body: { label: 'Limite', maxDevices: 1 } })).json;
        const headers = from('10.1.0.3');
        const deviceId = dev();
        const login = (code, d) => call('POST', '/api/login', { headers, body: { code, deviceId: d } });
        for (let i = 0; i < 9; i++) assert.equal((await login('VP-ZZZZ-ZZZZ-ZZZZ-ZZZZ', dev())).status, 401);
        for (let i = 0; i < 3; i++) assert.equal((await login(c.code, deviceId)).status, 200);
        assert.equal((await login(c.code, dev())).json.error, 'device_limit');
        assert.equal((await login(c.code, 'curto')).status, 400);
        assert.equal((await login('VP-ZZZZ-ZZZZ-ZZZZ-ZZZZ', dev())).status, 401); // a 10ª
        assert.equal((await login(c.code, deviceId)).status, 429);

        const admin = (password, code) => call('POST', '/api/admin/login', { headers: from('10.1.0.4'), body: { password, otp: code } });
        for (let i = 0; i < 4; i++) assert.equal((await admin('errada', '123456')).status, 401);
        assert.equal((await admin(ADMIN_PASSWORD, nextOtp())).status, 200);
        assert.equal((await admin('errada', '123456')).status, 401); // a 5ª
        assert.equal((await admin(ADMIN_PASSWORD, nextOtp())).status, 429);
    });
    await test('limite: insistir enquanto está bloqueado não prolonga o bloqueio', async () => {
        const count = async () => (await pg.query('select count(*)::int n from attempts where key = $1', [S.ipKey('login', '10.1.0.2')])).rows[0].n;
        assert.equal(await count(), 10);
        for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/api/login', { headers: from('10.1.0.2'), body: { code: code1, deviceId: dev() } })).status, 429);
        assert.equal(await count(), 10);
        await pg.query(`update attempts set at = at - interval '16 minutes' where key = $1`, [S.ipKey('login', '10.1.0.2')]);
        assert.equal((await call('POST', '/api/login', { headers: from('10.1.0.2'), body: { code: code1, deviceId: dev() } })).status, 200);
    });

    // ---------- 2FA de uso único ----------
    const adminLogin = (code, { password = ADMIN_PASSWORD, ip = '10.2.0.1' } = {}) =>
        call('POST', '/api/admin/login', { headers: from(ip), body: { password, otp: code } });
    await test('2FA: o mesmo código não entra duas vezes, nem um anterior', async () => {
        const previous = nextOtp();
        const code = nextOtp();
        assert.equal((await adminLogin(code)).status, 200);
        const again = await adminLogin(code);
        assert.equal(again.status, 401); assert.equal(again.json.error, 'invalid_credentials');
        assert.equal((await adminLogin(previous)).status, 401); // ainda na tolerância de 30 s, mas já passou
        assert.equal((await adminLogin(nextOtp())).status, 200);
    });
    await test('2FA: dois logins simultâneos com o mesmo código → só um entra', async () => {
        const code = nextOtp();
        const rs = await slowly(() => Promise.all([1, 2, 3, 4].map(() => adminLogin(code, { ip: '10.2.0.2' }))));
        assert.deepEqual(statuses(rs), { 200: 1, 401: 3 });
    });
    await test('2FA: senha errada não consome o código; tolerância de ±30 s continua', async () => {
        const code = nextOtp();
        assert.equal((await adminLogin(code, { password: 'errada', ip: '10.2.0.3' })).status, 401);
        assert.equal((await adminLogin(code, { ip: '10.2.0.3' })).status, 200);
        clock += 60_000;
        const at = (ms) => S.totp(process.env.ADMIN_TOTP_SECRET, Date.now() + ms);
        assert.equal((await adminLogin(at(-60_000), { ip: '10.2.0.3' })).status, 401);
        assert.equal((await adminLogin(at(-30_000), { ip: '10.2.0.3' })).status, 200);
        assert.equal((await adminLogin(at(30_000), { ip: '10.2.0.3' })).status, 200);
        clock += 60_000;
    });

    // ---------- sair do painel ----------
    await test('admin: sair invalida o cookie no servidor, só o dele', async () => {
        const enter = async () => (await adminLogin(nextOtp(), { ip: '10.3.0.1' })).headers.get('set-cookie').split(';')[0];
        const mine = await enter();
        const other = await enter();
        assert.notEqual(mine, other);
        assert.equal((await call('GET', '/api/admin/stats', { cookie: mine })).status, 200);
        assert.equal((await call('POST', '/api/admin/logout', { cookie: mine, raw: '', headers: { 'Content-Type': 'text/plain' } })).status, 415);
        assert.equal((await call('GET', '/api/admin/stats', { cookie: mine })).status, 200);
        const out = await call('POST', '/api/admin/logout', { cookie: mine, body: {} });
        assert.equal(out.status, 200); assert.match(out.headers.get('set-cookie'), /vp_admin=;.*Max-Age=0/);
        assert.equal((await call('GET', '/api/admin/stats', { cookie: mine })).status, 401);
        assert.equal((await call('POST', '/api/admin/users', { cookie: mine, body: { label: 'x' } })).status, 401);
        assert.equal((await call('GET', '/api/admin/stats', { cookie: other })).status, 200);
        // Repetir, ou sair sem cookie, com cookie falso ou no formato antigo, não dá erro nem grava nada.
        const revoked = async () => (await pg.query('select count(*)::int n from admin_revoked')).rows[0].n;
        assert.equal(await revoked(), 1);
        for (const c of [mine, undefined, 'vp_admin=lixo', 'vp_admin=9999999999999.abc.def']) assert.equal((await call('POST', '/api/admin/logout', { cookie: c, body: {} })).status, 200);
        assert.equal(await revoked(), 1);
    });
    await test('admin: cookie do formato antigo (sem identificador) não vale mais', async () => {
        const exp = String(Date.now() + 3600_000);
        const key = crypto.createHmac('sha256', process.env.APP_SECRET).update('admin-cookie').digest();
        const mac = crypto.createHmac('sha256', key).update(exp).digest('base64url');
        assert.equal((await call('GET', '/api/admin/stats', { cookie: `vp_admin=${exp}.${mac}` })).status, 401);
    });

    // ---------- tamanho do corpo (a Vercel entrega req.body já lido) ----------
    await test('corpo: o limite vale também quando a Vercel já leu o corpo, em bytes', async () => {
        for (const mode of ['com-tamanho', 'sem-tamanho']) {
            const send = (body) => call('POST', '/api/login', { headers: { ...from('10.4.0.1'), 'X-Test-Vercel': mode }, body });
            assert.equal((await send({ code: code1, deviceId: dev(), lixo: 'x'.repeat(200 * 1024) })).status, 413, mode);
            assert.equal((await send({ code: code1, deviceId: dev(), lixo: 'é'.repeat(10 * 1024) })).status, 413, mode); // 10 mil letras, 20 KB
            assert.equal((await send({ code: code1, deviceId: 'curto', lixo: 'x'.repeat(10 * 1024) })).status, 400, mode);
        }
    });
    await test('corpo: JSON inválido na Vercel → 400', async () => {
        const r = await call('POST', '/api/login', { headers: { 'X-Test-Vercel': '1' }, raw: '{nao-e-json' });
        assert.equal(r.status, 400); assert.equal(r.json.error, 'bad_request');
    });
    await test('corpo: 50 itens de quase 24 KB cabem numa sincronização', async () => {
        const items = Array.from({ length: 50 }, (_, i) => ({ id: 'grande' + i, mtime: Date.now(), t: 'x'.repeat(24 * 1024 - 100) }));
        for (const headers of [{}, { 'X-Test-Vercel': '1' }]) {
            const p = (await call('POST', '/api/profiles/create', { token: pt2, body: { name: 'Grande' } })).json.profile;
            const r = await call('POST', '/api/library/put', { token: pt2, headers, body: { profileId: p.id, items } });
            assert.equal(r.status, 200); assert.equal(r.json.saved, 50);
            assert.equal((await call('POST', '/api/profiles/delete', { token: pt2, body: { id: p.id } })).status, 200);
        }
    });

    // ---------- itens ruins não travam a sincronização ----------
    const newProfile = async (name) => (await call('POST', '/api/profiles/create', { token: pt2, body: { name } })).json.profile;
    const put = (p, items) => call('POST', '/api/library/put', { token: pt2, body: { profileId: p.id, items } });
    const library = async (p) => Object.fromEntries((await call('POST', '/api/library', { token: pt2, body: { profileId: p.id } })).json.items.map((i) => [i.id, i]));
    await test('biblioteca: item ruim é ignorado ou limpo e os outros são salvos', async () => {
        const p = await newProfile('Ruins');
        const mtime = Date.now();
        const deep = '['.repeat(9000) + ']'.repeat(9000); // vai como texto: nem o JSON.stringify do teste aguenta
        const items = [
            { id: 'nulo', mtime, preview: { name: 'A\u0000B', tags: ['x\u0000'], ['k\u0000']: 1 }, barra: '\\u0000' },
            { id: 'emoji', mtime, name: 'corta \ud83d', ok: '😀' },
            { id: 'gigante', mtime: 1e300 },
            { id: 'sem-data' }, null, 7, { id: 'id ruim', mtime },
            { id: 'fundo', mtime, deep: 'FUNDO' },
            { id: 'bom', mtime, timeOffset: 42 }
        ];
        const r = await call('POST', '/api/library/put', { token: pt2, raw: JSON.stringify({ profileId: p.id, items }).replace('"FUNDO"', deep) });
        assert.equal(r.status, 200);
        const lib = await library(p);
        assert.equal(lib.bom.timeOffset, 42);
        assert.deepEqual(lib.nulo.preview, { name: 'AB', tags: ['x'], k: 1 });
        assert.equal(lib.nulo.barra, '\\u0000'); // barra + "u0000" escritos de verdade continuam
        assert.equal(lib.emoji.name, 'corta \ufffd'); assert.equal(lib.emoji.ok, '😀');
        for (const id of ['gigante', 'sem-data', 'id ruim']) assert.ok(!lib[id], id);
        await call('POST', '/api/profiles/delete', { token: pt2, body: { id: p.id } });
    });
    await test('nomes e addons: \\u0000 e emoji cortado não dão 500', async () => {
        const p = (await call('POST', '/api/profiles/create', { token: pt2, body: { name: 'N\u0000il' } })).json.profile;
        assert.equal(p.name, 'Nil');
        const upd = await call('POST', '/api/profiles/update', { token: pt2, body: { id: p.id, name: 'a'.repeat(19) + '😀' } });
        assert.equal(upd.status, 200);
        await call('POST', '/api/profiles/delete', { token: pt2, body: { id: p.id } });
        const addons = (urls, mtime = Date.now()) => call('POST', '/api/addons/put', { token: pt2, body: { urls, mtime } });
        const r = await addons(['https://a.example/x\u0000y/manifest.json', 'https://a.example/\ud83d/manifest.json']);
        assert.equal(r.status, 200);
        assert.deepEqual(r.json.urls, ['https://a.example/xy/manifest.json', 'https://a.example/\ufffd/manifest.json']);
        assert.equal((await addons([], 1e300)).status, 400);
    });

    // ---------- relógio do aparelho adiantado ----------
    const DAY = 24 * 3600_000;
    const nearNow = (ms) => ms > Date.now() - 60_000 && ms <= Date.now() + 10 * 60_000;
    await test('relógio adiantado: a data é limitada e não congela o item', async () => {
        const p = await newProfile('Futuro');
        const tv = Date.now() + 30 * DAY;
        assert.equal((await put(p, [{ id: 'tt1', mtime: tv, timeOffset: 10 }])).json.saved, 1);
        const [row] = (await pg.query('select mtime, data from library_items where profile_id = $1', [p.id])).rows;
        assert.ok(nearNow(Number(row.mtime)), 'coluna'); assert.ok(nearNow(row.data.mtime), 'dentro do data');
        clock += 1000;
        assert.equal((await put(p, [{ id: 'tt1', mtime: tv + 1000, timeOffset: 20 }])).json.saved, 1); // a TV continua gravando
        clock += 1000;
        assert.equal((await put(p, [{ id: 'tt1', mtime: Date.now(), timeOffset: 30 }])).json.saved, 1); // o PC vence logo
        // Ao abrir, a TV reenvia a cópia velha dela (data maior que a do servidor): não pode apagar o que o PC viu.
        clock += 1000;
        const again = await put(p, [{ id: 'tt1', mtime: tv + 1000, timeOffset: 20 }]);
        assert.equal(again.status, 200); assert.equal(again.json.saved, 0);
        clock += 31 * DAY; // nem quando aquela data deixa de ser futura
        await pg.query('update sessions set last_seen_at = now()'); // o banco em memória usa o mesmo relógio
        assert.equal((await put(p, [{ id: 'tt1', mtime: tv + 1000, timeOffset: 20 }])).json.saved, 0);
        clock -= 31 * DAY;
        await pg.query('update sessions set last_seen_at = now()');
        const r = (await call('POST', '/api/library', { token: pt2, body: { profileId: p.id } })).json;
        assert.equal(r.items[0].timeOffset, 30);
        assert.deepEqual(r.clientMtimes, { tt1: tv + 1000 }); // o site novo usa isto para trocar a cópia velha
        await call('POST', '/api/profiles/delete', { token: pt2, body: { id: p.id } });
    });
    await test('relógio adiantado: folga de 10 minutos é respeitada', async () => {
        const p = await newProfile('Folga');
        const mtime = Date.now() + 5 * 60_000;
        await put(p, [{ id: 'tt1', mtime }]);
        assert.equal((await library(p)).tt1.mtime, mtime);
        await call('POST', '/api/profiles/delete', { token: pt2, body: { id: p.id } });
    });
    await test('relógio adiantado: o que já estava gravado no futuro destrava (gravando ou lendo)', async () => {
        const p = await newProfile('Legado');
        const frozen = Date.now() + 90 * DAY;
        for (const id of ['tt1', 'tt2']) await pg.query('insert into library_items (profile_id, meta_id, data, mtime) values ($1, $2, $3::jsonb, $4)', [p.id, id, JSON.stringify({ id, mtime: frozen, timeOffset: 1 }), frozen]);
        assert.equal((await put(p, [{ id: 'tt1', mtime: frozen, timeOffset: 1 }])).json.saved, 0); // o mesmo item de sempre
        assert.equal((await put(p, [{ id: 'tt1', mtime: Date.now(), timeOffset: 2 }])).json.saved, 1);
        assert.equal((await put(p, [{ id: 'tt1', mtime: frozen, timeOffset: 1 }])).json.saved, 0); // cópia em outro aparelho
        const lib = await library(p);
        assert.equal(lib.tt1.timeOffset, 2);
        assert.equal(lib.tt2.timeOffset, 1); assert.ok(nearNow(lib.tt2.mtime));
        clock += 1000;
        assert.equal((await put(p, [{ id: 'tt2', mtime: Date.now(), timeOffset: 3 }])).json.saved, 1);
        await call('POST', '/api/profiles/delete', { token: pt2, body: { id: p.id } });
    });
    await test('relógio adiantado: lista de addons não congela nem volta atrás', async () => {
        await pg.query('delete from account_addons');
        const addons = async (name, mtime) => (await call('POST', '/api/addons/put', { token: pt2, body: { urls: [`https://${name}.example/manifest.json`], mtime } })).json;
        const get = async () => (await call('POST', '/api/addons', { token: pt2, body: {} })).json;
        const tv = Date.now() + 30 * DAY;
        const first = await addons('tv', tv);
        assert.match(first.urls[0], /tv/); assert.ok(nearNow(first.mtime));
        clock += 1000;
        assert.match((await addons('pc', Date.now())).urls[0], /pc/);
        assert.match((await addons('tv', tv)).urls[0], /pc/); // a TV reenviando a lista velha ao abrir
        assert.equal((await get()).clientMtime, tv);
        clock += 1000;
        assert.match((await addons('tv2', tv + 5000)).urls[0], /tv2/); // mudança nova feita na TV
        // Já gravado no futuro antes desta correção.
        const frozen = Date.now() + 90 * DAY;
        const freeze = () => pg.query('update account_addons set mtime = $1, raw_mtime = null', [frozen]);
        await freeze();
        assert.match((await addons('pc2', Date.now())).urls[0], /pc2/);
        await freeze();
        const healed = await get();
        assert.ok(nearNow(healed.mtime)); assert.equal(healed.clientMtime, frozen); assert.match(healed.urls[0], /pc2/);
    });

    await test('perfis: id grande demais → 400, igual a qualquer id inválido', async () => {
        for (const id of [99999999999, 2147483648, 1e300, -1, 0, 1.5, 'x']) {
            for (const [path, body] of [['library', { profileId: id }], ['library/put', { profileId: id, items: [] }], ['profiles/update', { id, name: 'X' }], ['profiles/delete', { id }]]) {
                const r = await call('POST', '/api/' + path, { token: pt2, body });
                assert.equal(r.status, 400, `${path} ${id}`); assert.equal(r.json.error, 'bad_request');
            }
        }
        assert.equal((await call('POST', '/api/library', { token: pt2, body: { profileId: 2147483647 } })).status, 404);
    });

    await test('biblioteca: teto de 5.000 itens por perfil; os que já existem continuam atualizando', async () => {
        const p = await newProfile('Cheio');
        const T = Date.now();
        await pg.query(`insert into library_items (profile_id, meta_id, data, mtime)
            select $1, 'x' || n, jsonb_build_object('id', 'x' || n, 'mtime', $2::bigint), $2::bigint from generate_series(1, 4998) n`, [p.id, T]);
        const count = async () => (await pg.query('select count(*)::int n from library_items where profile_id = $1', [p.id])).rows[0].n;
        const mtime = T + 1000;
        const r = await put(p, [{ id: 'novo1', mtime }, { id: 'x1', mtime, timeOffset: 5 }, { id: 'novo2', mtime }, { id: 'novo3', mtime }, { id: 'x2', mtime, timeOffset: 6 }]);
        assert.equal(r.status, 200); assert.equal(r.json.saved, 4); // só o novo3 fica de fora
        assert.equal(await count(), 5000);
        const full = await put(p, [{ id: 'novo4', mtime }, { id: 'novo1', mtime: mtime + 1, timeOffset: 7 }]);
        assert.equal(full.status, 200); assert.equal(full.json.saved, 1);
        assert.equal(await count(), 5000);
        const lib = await library(p);
        assert.equal(lib.x1.timeOffset, 5); assert.equal(lib.x2.timeOffset, 6); assert.equal(lib.novo1.timeOffset, 7);
        assert.ok(lib.novo2 && !lib.novo3 && !lib.novo4);
        await call('POST', '/api/profiles/delete', { token: pt2, body: { id: p.id } });
    });

    // ---------- trava por usuário ----------
    // O PGlite tem uma conexão só, então a disputa entre dois pedidos de verdade NÃO é testada aqui.
    // O que se confere, imitando o pool do `pg`: tudo na mesma conexão, dentro de uma transação, com o
    // usuário travado antes da contagem, e a conexão sempre devolvida.
    await test('aparelhos e perfis: contagem e gravação na mesma conexão, com o usuário travado', async () => {
        const c = (await call('POST', '/api/admin/users', { cookie, body: { label: 'Trava', maxDevices: 1 } })).json;
        const clients = [];
        let failOn = null;
        db.setDb({
            exec: memoryDb.exec,
            query: memoryDb.query,
            connect: async () => {
                const client = { sql: [], released: 0, broken: undefined, on() {}, removeListener() {} };
                client.query = async (text, params) => {
                    client.sql.push(text);
                    if (failOn && failOn.test(text)) throw new Error('conexão caiu (simulado)');
                    return pg.query(text, params);
                };
                client.release = (e) => { client.released++; client.broken = e; };
                clients.push(client);
                return client;
            }
        });
        const inOrder = (what) => {
            const { sql } = clients.find((x) => x.sql.some((s) => what.test(s))) || assert.fail('fora de transação: ' + what);
            const at = [/^begin$/, /from users .*for no key update/s, what, /^commit$/].map((re) => sql.findIndex((s) => re.test(s)));
            assert.ok(at.every((n, i) => n >= 0 && (!i || n > at[i - 1])), 'ordem: ' + at);
        };
        const error = console.error;
        try {
            const headers = from('10.9.0.1');
            const ok = await call('POST', '/api/login', { headers, body: { code: c.code, deviceId: dev() } });
            assert.equal(ok.status, 200);
            inOrder(/insert into sessions/);
            assert.equal((await call('POST', '/api/login', { headers, body: { code: c.code, deviceId: dev() } })).json.error, 'device_limit');
            assert.equal((await call('POST', '/api/profiles/create', { token: ok.json.token, body: { name: 'Um' } })).status, 201);
            inOrder(/insert into profiles/);
            // Erro no meio: desfaz tudo e devolve a conexão.
            console.error = () => {};
            failOn = /insert into profiles/;
            assert.equal((await call('POST', '/api/profiles/create', { token: ok.json.token, body: { name: 'Dois' } })).status, 500);
            assert.equal(clients[clients.length - 1].sql.pop(), 'rollback');
            failOn = null;
            assert.equal((await call('POST', '/api/profiles', { token: ok.json.token, body: {} })).json.profiles.length, 1);
            assert.ok(clients.every((x) => x.released === 1), 'conexão devolvida uma vez');
        } finally { console.error = error; db.setDb(memoryDb); }
    });
    await test('aparelhos: limite reduzido no painel → quem tenta voltar libera a própria vaga', async () => {
        const c = (await call('POST', '/api/admin/users', { cookie, body: { label: 'Reduzido', maxDevices: 2 } })).json;
        const a = dev(), b = dev();
        const login = (d) => call('POST', '/api/login', { headers: from('10.9.0.2'), body: { code: c.code, deviceId: d } });
        await login(a); await login(b);
        await call('POST', `/api/admin/users/${c.user.id}/update`, { cookie, body: { maxDevices: 1 } });
        assert.equal((await login(a)).status, 403);
        assert.equal((await login(b)).status, 200);
    });

    // ---------- servidor de desenvolvimento ----------
    await test('dev-api: endereço malformado devolve 400 e o servidor continua', async () => {
        const probe = http.createServer();
        await new Promise((r) => probe.listen(0, '127.0.0.1', r));
        const port = probe.address().port;
        await new Promise((r) => probe.close(r));
        // Vazias, para o .env.local não mandar usar o banco de verdade nem os segredos de lá.
        const env = { ...process.env, PORT: String(port), DATABASE_URL: '', ADMIN_PASSWORD_HASH: '' };
        const child = spawn(process.execPath, [path.join(__dirname, 'dev-api.js')], { env });
        let out = '';
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { out += d; });
        const get = (url) => new Promise((resolve, reject) => {
            http.get({ host: '127.0.0.1', port, path: url, agent: false }, (res) => { res.resume(); resolve([res.statusCode, res.headers['content-type']]); }).on('error', reject);
        });
        try {
            for (let i = 0; i < 100 && !out.includes('Site:') && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 100));
            assert.match(out, /PGlite/, 'tem que usar o banco em memória');
            for (const url of ['/%', '/%E0%A4%A', '//']) assert.equal((await get(url))[0], 400, url);
            assert.equal((await get('/'))[0], 200);
            assert.match((await get('/api/nada'))[1], /json/); // a API continua respondendo
        } finally { child.kill(); }
    });

    // ---------- limite de tentativas (por último: bloqueia o IP de teste) ----------
    await test('limite: 10 códigos errados seguidos bloqueiam o IP (429), até o código certo', async () => {
        let last;
        for (let i = 0; i < 12; i++) last = await call('POST', '/api/login', { body: { code: 'VP-ZZZZ-ZZZZ-ZZZZ-ZZZ' + (i % 9 + 2), deviceId: dev() } });
        assert.equal(last.status, 429);
        assert.equal((await call('POST', '/api/login', { body: { code: code1, deviceId: dev() } })).status, 429);
    });
    await test('limite: 5 tentativas erradas no admin bloqueiam o login do painel', async () => {
        let last;
        for (let i = 0; i < 7; i++) last = await call('POST', '/api/admin/login', { body: { password: 'errada' + i, otp: '123456' } });
        assert.equal(last.status, 429);
        assert.equal((await call('POST', '/api/admin/login', { body: { password: ADMIN_PASSWORD, otp: otp() } })).status, 429);
    });

    server.close();
    console.log(results.join('\n'));
    console.log(`\n${passed}/${results.length} testes passaram`);
    process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
