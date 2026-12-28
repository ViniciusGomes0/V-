'use strict';
const crypto = require('crypto');
const { HttpError } = require('./http');
const { query, tx } = require('./db');

// ---------------------------------------------------------------------------
// Códigos de acesso: 16 caracteres de um alfabeto de 32 (sem I, O, 0, 1) = 80 bits.
// O banco guarda só o sha256; um código com 80 bits de entropia não se adivinha
// nem com o banco vazado, então não precisa de hash lento.
// ---------------------------------------------------------------------------
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LEN = 16;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function generateCode() {
    let raw = '';
    for (let i = 0; i < CODE_LEN; i++) raw += ALPHABET[crypto.randomInt(ALPHABET.length)];
    return raw;
}

const formatCode = (raw) => 'VP-' + raw.match(/.{4}/g).join('-');

// Aceita "vp-abcd efgh…", minúsculas, espaços e hífens. Devolve null se não for um código possível.
function normalizeCode(input) {
    if (typeof input !== 'string' || input.length > 64) return null;
    let s = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (s.length === CODE_LEN + 2 && s.startsWith('VP')) s = s.slice(2);
    if (s.length !== CODE_LEN) return null;
    for (const ch of s) if (!ALPHABET.includes(ch)) return null;
    return s;
}

const newToken = () => crypto.randomBytes(32).toString('base64url');

// ---------------------------------------------------------------------------
// Limite de tentativas (guardado no banco, então vale entre instâncias da função).
// ---------------------------------------------------------------------------
function ipKey(scope, ip) {
    const secret = process.env.APP_SECRET || 'dev';
    return `${scope}:` + crypto.createHmac('sha256', secret).update(ip).digest('hex').slice(0, 32);
}

// Conta e grava a tentativa ANTES de conferir a senha ou o código. A trava faz os pedidos simultâneos
// do mesmo IP passarem um de cada vez; a contagem vem numa instrução separada para enxergar o que o
// pedido anterior gravou. Quem já está bloqueado não grava nada, então o bloqueio não se prolonga.
async function reserveAttempt(key, max, minutes) {
    const ref = newToken();
    const ok = await tx(async (q) => {
        await q('select pg_advisory_xact_lock(hashtext($1))', [key]);
        const [{ n }] = await q(
            `select count(*)::int as n from attempts where key = $1 and at > now() - ($2::int * interval '1 minute')`,
            [key, minutes]
        );
        if (n >= max) return false;
        await q('insert into attempts (key, ref) values ($1, $2)', [key, ref]);
        return true;
    });
    if (!ok) throw new HttpError(429, 'rate_limited', 'Muitas tentativas. Aguarde alguns minutos.');
    return ref;
}

// Roda check() gastando uma tentativa, que só fica gasta se ele recusar a credencial (401).
// Quem chama deve responder ao cliente só depois: na Vercel a função pode parar após a resposta.
async function withAttempt(key, max, minutes, check) {
    const ref = await reserveAttempt(key, max, minutes);
    let failed = false;
    try {
        return await check();
    } catch (e) {
        failed = e instanceof HttpError && e.status === 401;
        throw e;
    } finally {
        try {
            if (!failed) await query('delete from attempts where key = $1 and ref = $2', [key, ref]);
            // Limpeza ocasional das tentativas antigas.
            else if (Math.random() < 0.05) await query(`delete from attempts where at < now() - interval '1 day'`);
        } catch (e) { console.error('attempts:', e.message); } // não troca o resultado do login
    }
}

// ---------------------------------------------------------------------------
// Sessões dos aparelhos
// ---------------------------------------------------------------------------
const SESSION_DAYS = 30;       // sem sinal por 30 dias, o aparelho deixa de valer
const ONLINE_SECONDS = 180;    // "online" = sinal nos últimos 3 minutos

function bearer(req) {
    const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.headers.authorization || '');
    if (!m) throw new HttpError(401, 'unauthorized', 'Sessão inválida.');
    return m[1];
}

// ---------------------------------------------------------------------------
// Admin: senha (scrypt) + código TOTP de 6 dígitos + cookie assinado.
// ---------------------------------------------------------------------------
function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const N = 16384, r = 8, p = 1;
    const hash = crypto.scryptSync(password, salt, 32, { N, r, p });
    return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifyPassword(password, stored) {
    const parts = String(stored || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [, N, r, p, salt, hash] = parts;
    const expected = Buffer.from(hash, 'base64');
    const got = crypto.scryptSync(password, Buffer.from(salt, 'base64'), expected.length, { N: +N, r: +r, p: +p });
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Decode(s) {
    let bits = '';
    for (const ch of s.toUpperCase().replace(/[^A-Z2-7]/g, '')) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
    const bytes = [];
    for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
    return Buffer.from(bytes);
}
function base32Encode(buf) {
    let bits = '';
    for (const b of buf) bits += b.toString(2).padStart(8, '0');
    let out = '';
    for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
    return out;
}

function totp(secret, atMs = Date.now()) {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(atMs / 30000)));
    const h = crypto.createHmac('sha1', base32Decode(secret)).update(counter).digest();
    const o = h[h.length - 1] & 15;
    const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
    return String(n % 1_000_000).padStart(6, '0');
}

// Devolve o passo de 30 s a que o código pertence, ou 0 se ele não vale.
function verifyTotp(secret, code) {
    if (!/^\d{6}$/.test(String(code || ''))) return 0;
    const now = Date.now();
    let step = 0;
    for (const drift of [-30000, 0, 30000]) { // tolera 30 s de diferença de relógio
        const a = Buffer.from(totp(secret, now + drift));
        if (crypto.timingSafeEqual(a, Buffer.from(String(code)))) step = Math.floor((now + drift) / 30000);
    }
    return step;
}

// Marca o passo como usado. Numa instrução só: de dois pedidos com o mesmo código, só um passa.
async function consumeTotpStep(step) {
    const rows = await query(
        `insert into admin_totp (id, last_step) values (1, $1)
         on conflict (id) do update set last_step = excluded.last_step
         where admin_totp.last_step < excluded.last_step
         returning last_step`,
        [step]
    );
    return rows.length > 0;
}

const ADMIN_COOKIE = 'vp_admin';
const ADMIN_TTL_MS = 8 * 3600 * 1000;

function cookieKey() {
    const secret = process.env.APP_SECRET;
    if (!secret || secret.length < 32) throw new HttpError(503, 'not_configured', 'APP_SECRET ausente ou curto (mínimo 32 caracteres).');
    return crypto.createHmac('sha256', secret).update('admin-cookie').digest();
}

const adminMac = (exp, id) => crypto.createHmac('sha256', cookieKey()).update(`${exp}.${id}`).digest('base64url');

// vencimento.identificador.assinatura — o identificador permite encerrar este cookie em "Sair".
function signAdmin() {
    const exp = String(Date.now() + ADMIN_TTL_MS);
    const id = crypto.randomBytes(16).toString('base64url');
    return `${exp}.${id}.${adminMac(exp, id)}`;
}

function adminCookie(req, value, maxAgeSec) {
    const secure = /^https/i.test(req.headers['x-forwarded-proto'] || '') ? '; Secure' : '';
    return `${ADMIN_COOKIE}=${value}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure}`;
}

// Cookie com assinatura válida e dentro do prazo → { id, exp }; senão null. Não olha os encerrados.
function readAdminCookie(req) {
    const m = new RegExp(`(?:^|;\\s*)${ADMIN_COOKIE}=([^;]+)`).exec(req.headers.cookie || '');
    if (!m) return null;
    const [exp, id, mac] = m[1].split('.');
    if (!exp || !id || !mac || !(Number(exp) > Date.now())) return null;
    const a = Buffer.from(mac), b = Buffer.from(adminMac(exp, id));
    return a.length === b.length && crypto.timingSafeEqual(a, b) ? { id, exp: Number(exp) } : null;
}

async function requireAdmin(req) {
    const cookie = readAdminCookie(req);
    if (!cookie || (await query('select 1 from admin_revoked where id = $1', [cookie.id])).length) {
        throw new HttpError(401, 'unauthorized', 'Entre no painel.');
    }
}

async function revokeAdmin(req) {
    const cookie = readAdminCookie(req);
    if (!cookie) return;
    await query('insert into admin_revoked (id, expires_at) values ($1, $2) on conflict (id) do nothing', [cookie.id, new Date(cookie.exp)]);
    // Folga de 1 dia: um relógio diferente entre a função e o banco não pode ressuscitar um cookie.
    await query(`delete from admin_revoked where expires_at < now() - interval '1 day'`);
}

module.exports = {
    sha256, generateCode, formatCode, normalizeCode, newToken,
    ipKey, withAttempt,
    SESSION_DAYS, ONLINE_SECONDS, bearer,
    hashPassword, verifyPassword, totp, verifyTotp, consumeTotpStep, base32Encode,
    signAdmin, adminCookie, requireAdmin, revokeAdmin, ADMIN_TTL_MS
};
