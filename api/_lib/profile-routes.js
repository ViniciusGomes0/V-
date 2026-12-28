'use strict';
// Perfis (estilo Netflix) e a biblioteca de cada perfil. Tudo autenticado pelo mesmo token
// de aparelho do login por código: um código só enxerga os próprios perfis.
const { HttpError, send, readJson, requireJson } = require('./http');
const { query, tx } = require('./db');
const S = require('./security');

const MAX_PROFILES = 5;
const MAX_ITEMS_PER_PUT = 50;
const MAX_ITEM_BYTES = 24 * 1024;
const MAX_LIBRARY_ITEMS = 5000; // por perfil; bem acima de qualquer uso real
// O site manda até 50 itens por vez: o corpo precisa comportar todos no tamanho máximo.
const MAX_PUT_BYTES = 1536 * 1024;
const META_ID = /^[\w:.\-]{1,200}$/;
// Um perfil não pode ter assistido algo antes de existir. Itens mais velhos que o perfil
// vieram de outro lugar (ex.: histórico antigo do aparelho) e são recusados/apagados.
// A folga cobre relógio de aparelho um pouco atrasado.
const CLOCK_SLACK_MS = 10 * 60 * 1000;

// TV box com o relógio adiantado é comum. Passando da folga, vale a hora do servidor: senão a data no
// futuro venceria tudo o que os outros aparelhos gravassem depois.
//   mtime = data que vale; raw = a que o aparelho mandou; future = raw, só se estava adiantada;
//   max = acima disto, uma data já gravada é de antes desta regra e perde para qualquer gravação nova.
function serverClock(raw) {
    const now = Date.now();
    const max = now + CLOCK_SLACK_MS;
    return raw > max ? { mtime: now, raw, future: raw, max } : { mtime: raw, raw, future: null, max };
}

const MAX_DATE = 8.64e15; // maior data que o JavaScript representa

// O PostgreSQL recusa em jsonb o caractere nulo e metade de um emoji (texto cortado no meio).
// Limpar no JSON pronto pega textos e chaves em qualquer nível; "\\" sai inteiro para não confundir.
const cleanJson = (json) => json.replace(/\\(u0000|ud[89a-f][0-9a-f]{2}|.)/g, (m, c) => (c === 'u0000' ? '' : c.length > 1 ? '\ufffd' : m));

// Erros do PostgreSQL causados pelo próprio dado (classe 22) ou por ele ser complexo demais (54).
const isBadData = (e) => e instanceof RangeError || /^(22|54)/.test(e.code || '');

// Mesma regra do ping: sessão não revogada, vista nos últimos 30 dias, usuário liberado.
async function sessionUserId(req) {
    const token = S.bearer(req);
    const rows = await query(
        `select u.id from sessions s join users u on u.id = s.user_id
         where s.token_hash = $1 and s.revoked_at is null
           and s.last_seen_at > now() - interval '${S.SESSION_DAYS} days'
           and not u.blocked and (u.expires_at is null or u.expires_at > now())`,
        [S.sha256(token)]
    );
    if (!rows.length) throw new HttpError(401, 'unauthorized', 'Sessão encerrada.');
    return rows[0].id;
}

function cleanName(v) {
    const name = String(v || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
    if (!name) throw new HttpError(400, 'bad_name', 'Dê um nome ao perfil.');
    return name;
}

function cleanAvatar(v) {
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 11 ? n : 0;
}

// Personagem da foto (public/js/avatars.js): 0 = só a inicial. Folga para novos personagens.
const MAX_ICON = 63;
function cleanIcon(v) {
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= MAX_ICON ? n : 0;
}

const MAX_ID = 2147483647; // maior integer do PostgreSQL
function profileId(v) {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0 || n > MAX_ID) throw new HttpError(400, 'bad_request', 'Perfil inválido.');
    return n;
}

async function ownProfile(userId, id) {
    const [p] = await query('select id, created_at from profiles where id = $1 and user_id = $2', [id, userId]);
    if (!p) throw new HttpError(404, 'not_found', 'Perfil não encontrado.');
    return { id: p.id, minMtime: new Date(p.created_at).getTime() - CLOCK_SLACK_MS };
}

const publicProfile = (p) => ({ id: p.id, name: p.name, avatar: p.avatar, icon: p.icon || 0, createdAt: new Date(p.created_at).getTime() });

async function list(req, res) {
    requireJson(req);
    const userId = await sessionUserId(req);
    const rows = await query('select id, name, avatar, icon, created_at from profiles where user_id = $1 order by id', [userId]);
    send(res, 200, { profiles: rows.map(publicProfile), max: MAX_PROFILES });
}

async function create(req, res) {
    requireJson(req);
    const userId = await sessionUserId(req);
    const body = await readJson(req);
    const name = cleanName(body.name);
    // Trava o usuário antes de contar: dois pedidos simultâneos não passam do limite.
    const rows = await tx(async (q) => {
        await q('select id from users where id = $1 for no key update', [userId]);
        return q(
            `insert into profiles (user_id, name, avatar, icon)
             select $1, $2, $3, $5
             where (select count(*) from profiles where user_id = $1) < $4
             returning id, name, avatar, icon, created_at`,
            [userId, name, cleanAvatar(body.avatar), MAX_PROFILES, cleanIcon(body.icon)]
        );
    });
    if (!rows.length) throw new HttpError(403, 'profile_limit', `Limite de ${MAX_PROFILES} perfis.`);
    send(res, 201, { profile: publicProfile(rows[0]) });
}

async function update(req, res) {
    requireJson(req);
    const userId = await sessionUserId(req);
    const body = await readJson(req);
    const rows = await query(
        // App antigo (sem "icon" no pedido) não apaga o personagem escolhido em outro aparelho.
        `update profiles set name = $3, avatar = $4, icon = coalesce($5, icon) where id = $1 and user_id = $2
         returning id, name, avatar, icon, created_at`,
        [profileId(body.id), userId, cleanName(body.name), cleanAvatar(body.avatar), body.icon === undefined ? null : cleanIcon(body.icon)]
    );
    if (!rows.length) throw new HttpError(404, 'not_found', 'Perfil não encontrado.');
    send(res, 200, { profile: publicProfile(rows[0]) });
}

async function remove(req, res) {
    requireJson(req);
    const userId = await sessionUserId(req);
    const body = await readJson(req);
    const rows = await query('delete from profiles where id = $1 and user_id = $2 returning id', [profileId(body.id), userId]);
    if (!rows.length) throw new HttpError(404, 'not_found', 'Perfil não encontrado.');
    send(res, 200, { ok: true });
}

// Biblioteca inteira de um perfil (o app junta com a cópia local, item mais recente vence).
async function libraryGet(req, res) {
    requireJson(req);
    const userId = await sessionUserId(req);
    const body = await readJson(req);
    const { id, minMtime } = await ownProfile(userId, profileId(body.profileId));
    await query('delete from library_items where profile_id = $1 and mtime < $2', [id, minMtime]);
    // Itens gravados no futuro antes de a data ser limitada: passam a valer a hora de agora.
    const { mtime: now, max } = serverClock(Date.now());
    await query(
        `update library_items set raw_mtime = mtime, mtime = $2, data = jsonb_set(data, '{mtime}', to_jsonb($2::bigint))
         where profile_id = $1 and mtime > $3`,
        [id, now, max]
    );
    const rows = await query('select meta_id, data, raw_mtime from library_items where profile_id = $1', [id]);
    send(res, 200, {
        items: rows.map((r) => (typeof r.data === 'string' ? JSON.parse(r.data) : r.data)),
        // Cópia do aparelho com esta data exata é a que o servidor já recebeu: a do servidor vale.
        clientMtimes: Object.fromEntries(rows.filter((r) => r.raw_mtime !== null).map((r) => [r.meta_id, Number(r.raw_mtime)]))
    });
}

// Grava itens alterados. Só substitui o que está no banco se o item enviado for mais novo.
async function libraryPut(req, res) {
    requireJson(req);
    const userId = await sessionUserId(req);
    const body = await readJson(req, MAX_PUT_BYTES);
    const { id, minMtime } = await ownProfile(userId, profileId(body.profileId));
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length > MAX_ITEMS_PER_PUT) throw new HttpError(413, 'too_large', 'Itens demais de uma vez.');
    // Biblioteca cheia: item novo é ignorado sem erro (o app insistiria), e os que já existem seguem atualizando.
    const [{ n }] = await query('select count(*)::int as n from library_items where profile_id = $1', [id]);
    let room = MAX_LIBRARY_ITEMS - n;
    let saved = 0;
    for (const item of items) {
        try {
            const r = await saveItem(id, item, minMtime, room > 0);
            if (r) saved++;
            if (r && r.is_new) room--;
        } catch (e) {
            // O app reenvia o lote inteiro quando dá erro: um item impossível não pode travar os outros.
            if (!isBadData(e)) throw e;
        }
    }
    send(res, 200, { ok: true, saved });
}

// Data adiantada que a linha já gravada (l) recebeu; max é o parâmetro com o max de serverClock.
const lastRaw = (max) => `(case when l.mtime > ${max} then l.mtime else l.raw_mtime end)`;

// Devolve { is_new } se gravou e null se o item foi ignorado.
async function saveItem(id, item, minMtime, canAdd) {
    if (!item || typeof item !== 'object' || !META_ID.test(String(item.id || ''))) return null;
    const sent = Number(item.mtime);
    if (!(sent >= minMtime && sent <= MAX_DATE)) return null; // mais velho que o perfil, ou nem é uma data
    const { mtime, raw, future, max } = serverClock(Math.floor(sent));
    const json = cleanJson(JSON.stringify(future ? { ...item, mtime } : item));
    if (json.length > MAX_ITEM_BYTES) return null;
    const [row] = await query(
        `insert into library_items as l (profile_id, meta_id, data, mtime, raw_mtime)
         select $1::int, $2::text, $3::jsonb, $4::bigint, $5::bigint
         where $8::boolean or exists (select 1 from library_items where profile_id = $1::int and meta_id = $2::text)
         on conflict (profile_id, meta_id) do update set data = excluded.data, mtime = excluded.mtime,
            raw_mtime = coalesce(excluded.raw_mtime, ${lastRaw('$6')})
         where (l.mtime < excluded.mtime or l.mtime > $6) and ${lastRaw('$6')} is distinct from $7::bigint
         returning (xmax = 0) as is_new`, // xmax = 0: linha criada agora, não atualizada
        [id, String(item.id), json, mtime, future, max, raw, canAdd]
    );
    return row || null;
}

// ---------------------------------------------------------------------------
// Addons da conta: a lista de endereços (manifest.json) vale para todos os aparelhos e perfis.
// Quem gravou por último ganha (mtime do aparelho que mudou a lista).
// ---------------------------------------------------------------------------
const MAX_ADDONS = 30;
const MAX_ADDON_URL = 4096;

function cleanAddonUrls(v) {
    if (!Array.isArray(v) || v.length > MAX_ADDONS) throw new HttpError(400, 'bad_addons', 'Lista de addons inválida.');
    const out = [];
    for (const raw of v) {
        const s = JSON.parse(cleanJson(JSON.stringify(String(raw || ''))));
        let u;
        try { u = new URL(s); } catch { throw new HttpError(400, 'bad_addons', 'Endereço de addon inválido.'); }
        if (!/^https?:$/.test(u.protocol) || s.length > MAX_ADDON_URL) throw new HttpError(400, 'bad_addons', 'Endereço de addon inválido.');
        if (!out.includes(s)) out.push(s);
    }
    return out;
}

async function addonsGet(req, res) {
    requireJson(req);
    const userId = await sessionUserId(req);
    const { mtime: now, max } = serverClock(Date.now());
    await query('update account_addons set raw_mtime = mtime, mtime = $2 where user_id = $1 and mtime > $3', [userId, now, max]);
    send(res, 200, await accountAddons(userId));
}

async function accountAddons(userId) {
    const [row] = await query('select urls, mtime, raw_mtime from account_addons where user_id = $1', [userId]);
    if (!row) return { urls: null, mtime: 0 };
    return {
        urls: typeof row.urls === 'string' ? JSON.parse(row.urls) : row.urls,
        mtime: Number(row.mtime),
        ...(row.raw_mtime === null ? {} : { clientMtime: Number(row.raw_mtime) }) // mesmo papel de clientMtimes
    };
}

async function addonsPut(req, res) {
    requireJson(req);
    const userId = await sessionUserId(req);
    const body = await readJson(req, 160 * 1024);
    const urls = cleanAddonUrls(body.urls);
    const sent = Math.floor(Number(body.mtime));
    if (!(sent > 0 && sent <= MAX_DATE)) throw new HttpError(400, 'bad_request', 'Data inválida.');
    const { mtime, raw, future, max } = serverClock(sent);
    await query(
        `insert into account_addons as l (user_id, urls, mtime, raw_mtime) values ($1, $2::jsonb, $3, $4)
         on conflict (user_id) do update set urls = excluded.urls, mtime = excluded.mtime,
            raw_mtime = coalesce(excluded.raw_mtime, ${lastRaw('$5')})
         where (l.mtime <= excluded.mtime or l.mtime > $5) and ${lastRaw('$5')} is distinct from $6::bigint`,
        [userId, JSON.stringify(urls), mtime, future, max, raw]
    );
    send(res, 200, await accountAddons(userId));
}

module.exports = { list, create, update, remove, libraryGet, libraryPut, addonsGet, addonsPut, MAX_PROFILES };
