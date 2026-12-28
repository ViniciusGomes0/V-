'use strict';
// Ponto de entrada único da API (uma só função na Vercel, que no plano grátis limita o número delas).
// O vercel.json reescreve /api/<caminho> para /api/index?r=<caminho>.
const { HttpError, send, applyCors } = require('./_lib/http');
const S = require('./_lib/security');
const user = require('./_lib/user-routes');
const admin = require('./_lib/admin-routes');
const profiles = require('./_lib/profile-routes');

function routePath(req) {
    const url = new URL(req.url, 'http://x');
    let r = url.searchParams.get('r');
    if (r === null) r = url.pathname.replace(/^\/api\/?/, '');
    return r.replace(/^\/+|\/+$/g, '');
}

async function route(req, res) {
    const path = routePath(req);
    const method = req.method;

    // --- usuário (Bearer; CORS liberado para o site e para o app em localhost) ---
    if (!path.startsWith('admin')) {
        applyCors(req, res);
        if (method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
        if (method === 'POST' && path === 'login') return user.login(req, res);
        if (method === 'POST' && path === 'ping') return user.ping(req, res);
        if (method === 'POST' && path === 'logout') return user.logout(req, res);
        if (method === 'POST' && path === 'profiles') return profiles.list(req, res);
        if (method === 'POST' && path === 'profiles/create') return profiles.create(req, res);
        if (method === 'POST' && path === 'profiles/update') return profiles.update(req, res);
        if (method === 'POST' && path === 'profiles/delete') return profiles.remove(req, res);
        if (method === 'POST' && path === 'library') return profiles.libraryGet(req, res);
        if (method === 'POST' && path === 'library/put') return profiles.libraryPut(req, res);
        if (method === 'POST' && path === 'addons') return profiles.addonsGet(req, res);
        if (method === 'POST' && path === 'addons/put') return profiles.addonsPut(req, res);
        throw new HttpError(404, 'not_found', 'Rota não encontrada.');
    }

    // --- admin (cookie; sem CORS: só o próprio painel conversa com estas rotas) ---
    if (method === 'POST' && path === 'admin/login') return admin.login(req, res);
    if (method === 'POST' && path === 'admin/logout') return admin.logout(req, res);

    await S.requireAdmin(req);
    if (method === 'GET' && path === 'admin/stats') return admin.stats(req, res);
    if (method === 'GET' && path === 'admin/users') return admin.listUsers(req, res);
    if (method === 'POST' && path === 'admin/users') return admin.createUser(req, res);

    let m = /^admin\/users\/(\d{1,9})\/(update|regenerate|logout-all|delete|sessions)$/.exec(path);
    if (m) {
        const id = Number(m[1]);
        const action = m[2];
        if (action === 'sessions' && method === 'GET') return admin.userSessions(req, res, id);
        if (method === 'POST') {
            if (action === 'update') return admin.updateUser(req, res, id);
            if (action === 'regenerate') return admin.regenerate(req, res, id);
            if (action === 'logout-all') return admin.logoutAll(req, res, id);
            if (action === 'delete') return admin.removeUser(req, res, id);
        }
    }
    m = /^admin\/sessions\/(\d{1,9})\/revoke$/.exec(path);
    if (m && method === 'POST') return admin.revokeSession(req, res, Number(m[1]));

    throw new HttpError(404, 'not_found', 'Rota não encontrada.');
}

module.exports = async (req, res) => {
    try {
        await route(req, res);
    } catch (e) {
        if (e instanceof HttpError) return send(res, e.status, { error: e.code, message: e.message });
        console.error('api error:', e);
        send(res, 500, { error: 'server_error', message: 'Erro interno.' });
    }
};
