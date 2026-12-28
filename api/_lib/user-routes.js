'use strict';
// Rotas usadas pelo site e pelo app: entrar com o código, sinal de vida e sair.
const { HttpError, send, readJson, requireJson, clientIp } = require('./http');
const { query, tx } = require('./db');
const S = require('./security');

const DEVICE_ID = /^[A-Za-z0-9_-]{16,64}$/;

// Mesma condição em todo lugar: sessão não revogada, vista nos últimos 30 dias, usuário liberado.
const VALID_SESSION = `
    s.revoked_at is null
    and s.last_seen_at > now() - interval '${S.SESSION_DAYS} days'
    and not u.blocked
    and (u.expires_at is null or u.expires_at > now())`;

function cleanName(v) {
    return String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 60);
}

async function login(req, res) {
    requireJson(req);
    const body = await readJson(req);
    const ip = clientIp(req);
    // 10 erros por IP a cada 15 min
    const session = await S.withAttempt(S.ipKey('login', ip), 10, 15, () => openSession(body));
    send(res, 200, session);
}

async function openSession(body) {
    const raw = S.normalizeCode(body.code);
    const deviceId = String(body.deviceId || '');
    if (!DEVICE_ID.test(deviceId)) throw new HttpError(400, 'bad_request', 'Aparelho inválido.');

    if (!raw) throw new HttpError(401, 'invalid_code', 'Código inválido.');
    const token = S.newToken();
    const { user, ok } = await tx((q) => addSession(q, S.sha256(raw), S.sha256(token), deviceId, cleanName(body.deviceName)));
    // Fora da transação de propósito: a sessão antiga deste aparelho sai mesmo quando não há vaga.
    if (!ok) throw new HttpError(403, 'device_limit', `Limite de ${user.max_devices} aparelho(s) atingido para este código.`);
    return { token, user: { label: user.label, expiresAt: user.expires_at } };
}

async function addSession(q, codeHash, tokenHash, deviceId, deviceName) {
    // Trava o usuário até o fim da transação: dois aparelhos entrando juntos são contados um de cada vez.
    const [user] = await q(
        'select id, label, max_devices, blocked, expires_at from users where code_hash = $1 for no key update',
        [codeHash]
    );
    if (!user) throw new HttpError(401, 'invalid_code', 'Código inválido.');
    if (user.blocked) throw new HttpError(403, 'blocked', 'Este acesso está bloqueado.');
    if (user.expires_at && new Date(user.expires_at) <= new Date()) throw new HttpError(403, 'expired', 'Este acesso expirou.');

    // Entrar de novo no mesmo aparelho substitui a sessão antiga em vez de gastar uma vaga.
    await q('update sessions set revoked_at = now() where user_id = $1 and device_id = $2 and revoked_at is null', [user.id, deviceId]);

    const inserted = await q(
        `insert into sessions (user_id, token_hash, device_id, device_name)
         select $1, $2, $3, $4
         where (select count(*) from sessions
                where user_id = $1 and revoked_at is null
                  and last_seen_at > now() - interval '${S.SESSION_DAYS} days') < $5
         returning id`,
        [user.id, tokenHash, deviceId, deviceName, user.max_devices]
    );
    if (inserted.length) await q('update users set last_login_at = now() where id = $1', [user.id]);
    return { user, ok: inserted.length > 0 };
}

// Sinal de vida (a cada ~1 min) e também a verificação "minha sessão ainda vale?".
async function ping(req, res) {
    requireJson(req);
    const token = S.bearer(req);
    const rows = await query(
        `update sessions s set last_seen_at = now()
         from users u
         where u.id = s.user_id and s.token_hash = $1 and ${VALID_SESSION}
         returning u.label, u.expires_at`,
        [S.sha256(token)]
    );
    if (!rows.length) throw new HttpError(401, 'unauthorized', 'Sessão encerrada.');
    send(res, 200, { ok: true, user: { label: rows[0].label, expiresAt: rows[0].expires_at } });
}

async function logout(req, res) {
    requireJson(req);
    const token = S.bearer(req);
    await query('update sessions set revoked_at = now() where token_hash = $1 and revoked_at is null', [S.sha256(token)]);
    send(res, 200, { ok: true });
}

module.exports = { login, ping, logout };
