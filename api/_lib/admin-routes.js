'use strict';
// Rotas do painel administrativo. Tudo (menos o login) exige o cookie assinado do admin.
const { HttpError, send, readJson, requireJson, clientIp } = require('./http');
const { query } = require('./db');
const S = require('./security');

async function login(req, res) {
    requireJson(req);
    const hash = process.env.ADMIN_PASSWORD_HASH;
    const totpSecret = process.env.ADMIN_TOTP_SECRET;
    if (!hash || !totpSecret) {
        throw new HttpError(503, 'not_configured', 'Painel não configurado: defina ADMIN_PASSWORD_HASH e ADMIN_TOTP_SECRET (veja tools/admin-setup.js).');
    }
    const key = S.ipKey('admin', clientIp(req));
    const body = await readJson(req);
    await S.withAttempt(key, 5, 15, async () => { // 5 erros por IP a cada 15 min
        const passOk = S.verifyPassword(String(body.password || ''), hash);
        const step = S.verifyTotp(totpSecret, body.otp);
        // O código só é consumido quando a senha também está certa.
        if (!passOk || !step || !(await S.consumeTotpStep(step))) throw new HttpError(401, 'invalid_credentials', 'Senha ou código de 6 dígitos incorretos.');
    });
    send(res, 200, { ok: true }, { 'Set-Cookie': S.adminCookie(req, S.signAdmin(), S.ADMIN_TTL_MS / 1000) });
}

async function logout(req, res) {
    requireJson(req);
    res.setHeader('Set-Cookie', S.adminCookie(req, '', 0)); // sai deste navegador mesmo se o banco falhar
    await S.revokeAdmin(req);
    send(res, 200, { ok: true });
}

async function stats(req, res) {
    const online = `s.revoked_at is null and s.last_seen_at > now() - interval '${S.ONLINE_SECONDS} seconds'`;
    const [row] = await query(
        `select
            (select count(*) from sessions s join users u on u.id = s.user_id
              where ${online} and not u.blocked)::int as online_devices,
            (select count(distinct s.user_id) from sessions s join users u on u.id = s.user_id
              where ${online} and not u.blocked)::int as online_users,
            (select count(distinct user_id) from sessions
              where revoked_at is null and last_seen_at > now() - interval '24 hours')::int as active_24h,
            (select count(*) from users)::int as total_users,
            (select count(*) from users where blocked)::int as blocked_users,
            (select count(*) from users where expires_at is not null and expires_at <= now())::int as expired_users`
    );
    send(res, 200, { ...row, onlineWindowSeconds: S.ONLINE_SECONDS });
}

const USER_COLS = `
    u.id, u.label, u.code_hint, u.max_devices, u.blocked, u.expires_at, u.created_at, u.last_login_at,
    (select count(*) from sessions s where s.user_id = u.id and s.revoked_at is null
        and s.last_seen_at > now() - interval '${S.SESSION_DAYS} days')::int as devices,
    (select count(*) from sessions s where s.user_id = u.id and s.revoked_at is null
        and s.last_seen_at > now() - interval '${S.ONLINE_SECONDS} seconds')::int as online_devices,
    (select max(s.last_seen_at) from sessions s where s.user_id = u.id) as last_seen_at`;

async function listUsers(req, res) {
    const rows = await query(`select ${USER_COLS} from users u order by u.id desc limit 1000`);
    send(res, 200, { users: rows.map(shape) });
}

const shape = (u) => ({ ...u, codeHint: u.code_hint });

function intIn(v, min, max, name) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, 'bad_request', `${name} inválido.`);
    return n;
}

function labelOf(v) {
    const s = String(v || '').replace(/[\u0000-\u001f]/g, '').trim();
    if (!s || s.length > 80) throw new HttpError(400, 'bad_request', 'Informe um nome de 1 a 80 caracteres.');
    return s;
}

// O código em si só existe nesta resposta: depois fica só o hash.
async function insertUserWithCode(label, maxDevices, expiresInDays) {
    for (let tries = 0; tries < 5; tries++) {
        const raw = S.generateCode();
        try {
            const rows = await query(
                `insert into users (label, code_hash, code_hint, max_devices, expires_at)
                 values ($1, $2, $3, $4, case when $5::int is null then null else now() + ($5::int * interval '1 day') end)
                 returning id`,
                [label, S.sha256(raw), raw.slice(-4), maxDevices, expiresInDays]
            );
            return { id: rows[0].id, code: S.formatCode(raw) };
        } catch (e) {
            if (e.code !== '23505') throw e; // colisão de código (praticamente impossível): sorteia outro
        }
    }
    throw new HttpError(500, 'server_error', 'Não foi possível gerar um código único.');
}

async function createUser(req, res) {
    requireJson(req);
    const b = await readJson(req);
    const label = labelOf(b.label);
    const maxDevices = b.maxDevices == null ? 2 : intIn(b.maxDevices, 1, 20, 'Limite de aparelhos');
    const days = b.expiresInDays == null || b.expiresInDays === '' ? null : intIn(b.expiresInDays, 1, 3650, 'Validade');
    const { id, code } = await insertUserWithCode(label, maxDevices, days);
    const [user] = await query(`select ${USER_COLS} from users u where u.id = $1`, [id]);
    send(res, 201, { user: shape(user), code });
}

async function updateUser(req, res, id) {
    requireJson(req);
    const b = await readJson(req);
    const sets = [];
    const vals = [id];
    const add = (sql, v) => { vals.push(v); sets.push(sql.replace('?', `$${vals.length}`)); };
    if (b.label !== undefined) add('label = ?', labelOf(b.label));
    if (b.maxDevices !== undefined) add('max_devices = ?', intIn(b.maxDevices, 1, 20, 'Limite de aparelhos'));
    if (b.blocked !== undefined) add('blocked = ?', Boolean(b.blocked));
    if (b.extendDays !== undefined) {
        // Renova a partir da data atual de vencimento (ou de hoje, se já venceu / não tinha).
        add(`expires_at = greatest(coalesce(expires_at, now()), now()) + (?::int * interval '1 day')`, intIn(b.extendDays, 1, 3650, 'Dias'));
    }
    if (b.noExpiry === true) sets.push('expires_at = null');
    if (!sets.length) throw new HttpError(400, 'bad_request', 'Nada para alterar.');
    const rows = await query(`update users set ${sets.join(', ')} where id = $1 returning id`, vals);
    if (!rows.length) throw new HttpError(404, 'not_found', 'Usuário não encontrado.');
    const [user] = await query(`select ${USER_COLS} from users u where u.id = $1`, [id]);
    send(res, 200, { user: shape(user) });
}

// Novo código: o antigo deixa de funcionar e todos os aparelhos saem.
async function regenerate(req, res, id) {
    requireJson(req);
    const exists = await query('select 1 from users where id = $1', [id]);
    if (!exists.length) throw new HttpError(404, 'not_found', 'Usuário não encontrado.');
    let code;
    for (let tries = 0; tries < 5 && !code; tries++) {
        const raw = S.generateCode();
        try {
            await query('update users set code_hash = $2, code_hint = $3 where id = $1', [id, S.sha256(raw), raw.slice(-4)]);
            code = S.formatCode(raw);
        } catch (e) {
            if (e.code !== '23505') throw e;
        }
    }
    if (!code) throw new HttpError(500, 'server_error', 'Não foi possível gerar um código único.');
    await query('update sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [id]);
    const [user] = await query(`select ${USER_COLS} from users u where u.id = $1`, [id]);
    send(res, 200, { user: shape(user), code });
}

async function logoutAll(req, res, id) {
    requireJson(req);
    await query('update sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [id]);
    send(res, 200, { ok: true });
}

async function removeUser(req, res, id) {
    requireJson(req);
    const rows = await query('delete from users where id = $1 returning id', [id]); // sessões saem em cascata
    if (!rows.length) throw new HttpError(404, 'not_found', 'Usuário não encontrado.');
    send(res, 200, { ok: true });
}

async function userSessions(req, res, id) {
    const rows = await query(
        `select id, device_name, created_at, last_seen_at,
                (last_seen_at > now() - interval '${S.ONLINE_SECONDS} seconds') as online
         from sessions
         where user_id = $1 and revoked_at is null and last_seen_at > now() - interval '${S.SESSION_DAYS} days'
         order by last_seen_at desc`,
        [id]
    );
    send(res, 200, { sessions: rows });
}

async function revokeSession(req, res, id) {
    requireJson(req);
    await query('update sessions set revoked_at = now() where id = $1 and revoked_at is null', [id]);
    send(res, 200, { ok: true });
}

module.exports = {
    login, logout, stats, listUsers, createUser, updateUser, regenerate, logoutAll, removeUser, userSessions, revokeSession
};
