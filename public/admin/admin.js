// Painel administrativo do V+. Tudo é montado com textContent (nunca innerHTML com dados).

const app = document.getElementById('app');
const toastEl = document.getElementById('toast');

function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
        if (v === false || v == null) continue;
        if (k === 'class') el.className = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
    return el;
}

function toast(text) {
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => toastEl.classList.remove('show'), 2600);
}

class ApiError extends Error {
    constructor(status, body) { super(body?.message || 'Erro de rede'); this.status = status; this.code = body?.error; }
}

async function api(method, path, body) {
    const res = await fetch(`/api/admin/${path}`, {
        method,
        credentials: 'same-origin',
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    let data = null;
    try { data = await res.json(); } catch { /* sem corpo */ }
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
}

// Chamada de ação: mostra o erro em um aviso e devolve null; sessão expirada volta ao login.
async function act(method, path, body) {
    try { return await api(method, path, body); } catch (e) {
        if (e.status === 401) return showLogin();
        toast(e.message);
        return null;
    }
}

// ---------------------------------------------------------------------------
// Formatação
// ---------------------------------------------------------------------------
const rtf = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto' });
function ago(iso) {
    if (!iso) return 'nunca';
    const s = (new Date(iso) - Date.now()) / 1000;
    const abs = Math.abs(s);
    if (abs < 60) return 'agora há pouco';
    if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
    if (abs < 86400) return rtf.format(Math.round(s / 3600), 'hour');
    return rtf.format(Math.round(s / 86400), 'day');
}
const dateFmt = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });

function statusOf(u) {
    if (u.blocked) return ['blocked', 'Bloqueado'];
    if (u.expires_at && new Date(u.expires_at) <= new Date()) return ['expired', 'Vencido'];
    if (u.online_devices > 0) return ['online', u.online_devices > 1 ? `Online · ${u.online_devices} aparelhos` : 'Online'];
    return ['offline', 'Offline'];
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------
let timer = null;

function showLogin() {
    clearInterval(timer);
    const err = h('p', { class: 'adm-error', role: 'alert' });
    const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true, maxlength: '200' });
    const otp = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9]{6}', maxlength: '6', required: true, placeholder: '000000' });
    const btn = h('button', { class: 'adm-btn primary', type: 'submit' }, 'Entrar');
    const form = h('form', {
        class: 'adm-login',
        onsubmit: async (ev) => {
            ev.preventDefault();
            btn.disabled = true;
            err.textContent = '';
            try {
                await api('POST', 'login', { password: pass.value, otp: otp.value });
                showDashboard();
            } catch (e) {
                err.textContent = e.message;
                otp.value = '';
                btn.disabled = false;
            }
        }
    },
    h('h1', null, 'V+ · Painel'),
    h('p', null, 'Acesso restrito ao administrador.'),
    h('label', { class: 'adm-field' }, h('span', null, 'Senha'), pass),
    h('label', { class: 'adm-field' }, h('span', null, 'Código de 6 dígitos (app autenticador)'), otp),
    err, btn);
    app.replaceChildren(form);
    pass.focus();
}

// ---------------------------------------------------------------------------
// Painel
// ---------------------------------------------------------------------------
const state = { users: [], filter: '', open: new Set(), sessions: new Map(), newCode: null };
const els = {};

async function showDashboard() {
    els.stats = h('div', { class: 'stats' });
    els.code = h('div');
    els.list = h('div');

    const label = h('input', { type: 'text', maxlength: '80', required: true, placeholder: 'Ex.: Maria — plano mensal' });
    const devices = h('input', { type: 'number', min: '1', max: '20', value: '2', required: true });
    const days = h('input', { type: 'number', min: '1', max: '3650', placeholder: 'sem prazo' });
    const create = h('form', {
        class: 'new-form',
        onsubmit: async (ev) => {
            ev.preventDefault();
            const r = await act('POST', 'users', {
                label: label.value,
                maxDevices: Number(devices.value),
                expiresInDays: days.value ? Number(days.value) : null
            });
            if (!r) return;
            label.value = ''; days.value = '';
            showCode(r.code, r.user.label, 'Acesso criado');
            await refresh();
        }
    },
    h('label', { class: 'adm-field' }, h('span', null, 'Nome (só você vê)'), label),
    h('label', { class: 'adm-field narrow' }, h('span', null, 'Aparelhos'), devices),
    h('label', { class: 'adm-field narrow' }, h('span', null, 'Validade (dias)'), days),
    h('button', { class: 'adm-btn primary', type: 'submit' }, 'Gerar acesso'));

    app.replaceChildren(h('div', { class: 'adm-wrap' },
        h('div', { class: 'adm-top' },
            h('div', null, h('span', { class: 'brand' }, 'V', h('span', null, '+')), h('span', { class: 'tag' }, 'Painel')),
            h('button', { class: 'adm-btn', onclick: async () => { await api('POST', 'logout', {}).catch(() => {}); showLogin(); } }, 'Sair')),
        els.stats,
        h('section', { class: 'panel' }, h('h2', null, 'Novo acesso'), create, els.code),
        els.list));

    await refresh();
    clearInterval(timer);
    timer = setInterval(() => { if (!document.hidden) refresh(); }, 15000);
}

function showCode(code, name, title) {
    state.newCode = { code, name, title };
    renderCode();
}

function renderCode() {
    if (!state.newCode) return els.code.replaceChildren();
    const { code, name, title } = state.newCode;
    els.code.replaceChildren(h('div', { class: 'code-box' },
        h('strong', null, `${title}: ${name}`),
        h('div', { class: 'code' }, code),
        h('p', { class: 'warn' }, 'Copie e envie agora. Por segurança o código não fica salvo em lugar nenhum — se perder, gere um novo.'),
        h('div', { class: 'row' },
            h('button', { class: 'adm-btn primary', onclick: async () => { await navigator.clipboard.writeText(code); toast('Código copiado'); } }, 'Copiar código'),
            h('button', { class: 'adm-btn', onclick: () => { state.newCode = null; renderCode(); } }, 'Já copiei'))));
}

async function refresh() {
    try {
        const [s, l] = await Promise.all([api('GET', 'stats'), api('GET', 'users')]);
        state.users = l.users;
        renderStats(s);
        renderList();
        for (const id of state.open) loadSessions(id);
    } catch (e) {
        if (e.status === 401) return showLogin();
        toast(e.message);
    }
}

function stat(n, label, sub, cls) {
    return h('div', { class: `stat ${cls || ''}` }, h('div', { class: 'n' }, String(n)), h('div', { class: 'l' }, label), sub ? h('div', { class: 'sub' }, sub) : null);
}

function renderStats(s) {
    els.stats.replaceChildren(
        stat(s.online_users, 'Online agora', `${s.online_devices} aparelho(s) conectado(s)`, 'live'),
        stat(s.active_24h, 'Ativos nas últimas 24 h'),
        stat(s.total_users, 'Acessos criados', `${s.blocked_users} bloqueado(s) · ${s.expired_users} vencido(s)`));
}

function renderList() {
    const q = state.filter.trim().toLowerCase();
    const users = state.users.filter((u) => !q || u.label.toLowerCase().includes(q) || u.code_hint.toLowerCase().includes(q.replace(/[^a-z0-9]/g, '')));

    // O campo de busca é criado uma vez só, para não perder o foco a cada letra.
    state.search ||= h('input', {
        type: 'search', placeholder: 'Buscar por nome',
        oninput: (e) => { state.filter = e.target.value; renderList(); }
    });
    const body = users.length ? h('table', { class: 'users' },
        h('thead', null, h('tr', null, ...['Nome', 'Código', 'Status', 'Aparelhos', 'Último acesso', 'Vence', ''].map((t) => h('th', null, t)))),
        h('tbody', null, users.flatMap(userRows)))
        : h('div', { class: 'empty' }, state.users.length ? 'Nenhum resultado.' : 'Nenhum acesso criado ainda. Gere o primeiro acima.');

    els.list.replaceChildren(
        h('div', { class: 'list-head' }, h('h2', null, `Acessos (${state.users.length})`), state.search),
        h('div', { class: 'table-wrap' }, body));
}

function userRows(u) {
    const [cls, text] = statusOf(u);
    const open = state.open.has(u.id);
    const rows = [h('tr', null,
        h('td', { class: 'name' }, u.label),
        h('td', { class: 'hint' }, `VP-····-····-····-${u.code_hint}`),
        h('td', null, h('span', { class: `badge ${cls}` }, text)),
        h('td', { class: 'num' }, h('div', { class: 'stepper' },
            h('button', { class: 'step', type: 'button', title: 'Diminuir limite de aparelhos', disabled: u.max_devices <= 1, onclick: () => setMax(u, u.max_devices - 1) }, '−'),
            h('span', null, `${u.devices} / ${u.max_devices}`),
            h('button', { class: 'step', type: 'button', title: 'Aumentar limite de aparelhos', disabled: u.max_devices >= 20, onclick: () => setMax(u, u.max_devices + 1) }, '+'))),
        h('td', { class: 'num' }, ago(u.last_seen_at || u.last_login_at)),
        h('td', { class: 'num' }, u.expires_at ? dateFmt.format(new Date(u.expires_at)) : '—'),
        h('td', null, h('div', { class: 'actions' },
            btn(open ? 'Ocultar aparelhos' : 'Aparelhos', () => toggleDevices(u.id)),
            btn(u.blocked ? 'Liberar' : 'Bloquear', async () => {
                if (!u.blocked && !confirm(`Bloquear "${u.label}"? Os aparelhos conectados saem na hora.`)) return;
                if (await act('POST', `users/${u.id}/update`, { blocked: !u.blocked })) { toast(u.blocked ? 'Liberado' : 'Bloqueado'); refresh(); }
            }),
            btn('+30 dias', async () => { if (await act('POST', `users/${u.id}/update`, { extendDays: 30 })) { toast('Renovado por 30 dias'); refresh(); } }),
            btn('+1 ano', async () => { if (await act('POST', `users/${u.id}/update`, { extendDays: 365 })) { toast('Renovado por 1 ano'); refresh(); } }),
            btn('Novo código', async () => {
                if (!confirm(`Gerar um novo código para "${u.label}"? O código antigo para de funcionar e todos os aparelhos saem.`)) return;
                const r = await act('POST', `users/${u.id}/regenerate`, {});
                if (r) { showCode(r.code, u.label, 'Novo código'); window.scrollTo({ top: 0, behavior: 'smooth' }); refresh(); }
            }),
            btn('Editar', () => edit(u)),
            btn('Excluir', async () => {
                if (!confirm(`Excluir "${u.label}" de vez? Isso não pode ser desfeito.`)) return;
                if (await act('POST', `users/${u.id}/delete`, {})) { toast('Excluído'); state.open.delete(u.id); refresh(); }
            }, 'danger'))))];
    if (open) {
        const box = h('td', { colspan: '7', 'data-sessions': u.id }, 'Carregando…');
        rows.push(h('tr', { class: 'devices-row' }, box));
        paintSessions(u.id, box);
    }
    return rows;
}

const btn = (text, onclick, cls) => h('button', { class: `adm-btn ${cls || ''}`, type: 'button', onclick }, text);

// Muda o limite de aparelhos. Baixar abaixo dos conectados não derruba ninguém: só impede novas entradas.
async function setMax(u, max) {
    if (max < u.devices && !confirm(`"${u.label}" tem ${u.devices} aparelho(s) conectado(s). Com limite ${max}, ninguém sai agora, mas novos aparelhos não entram até liberar vaga. Continuar?`)) return;
    if (await act('POST', `users/${u.id}/update`, { maxDevices: max })) { toast(`Limite: ${max} aparelho(s)`); refresh(); }
}

async function edit(u) {
    const label = prompt('Nome do acesso:', u.label);
    if (label === null) return;
    const max = prompt('Máximo de aparelhos (1 a 20):', String(u.max_devices));
    if (max === null) return;
    if (await act('POST', `users/${u.id}/update`, { label, maxDevices: Number(max) })) { toast('Salvo'); refresh(); }
}

async function toggleDevices(id) {
    if (state.open.has(id)) state.open.delete(id); else state.open.add(id);
    renderList();
    if (state.open.has(id)) loadSessions(id);
}

async function loadSessions(id) {
    try {
        const r = await api('GET', `users/${id}/sessions`);
        state.sessions.set(id, r.sessions);
        const box = els.list.querySelector(`[data-sessions="${id}"]`);
        if (box) paintSessions(id, box);
    } catch (e) { if (e.status === 401) showLogin(); }
}

function paintSessions(id, box) {
    const list = state.sessions.get(id);
    if (!list) return;
    box.replaceChildren(...(list.length ? list.map((s) => h('div', { class: 'dev' },
        h('div', null,
            h('span', { class: `badge ${s.online ? 'online' : 'offline'}` }, s.online ? 'online' : 'offline'),
            h('span', { class: 'muted' }, s.device_name || 'Aparelho sem nome'),
            h('span', { class: 'muted' }, `· entrou ${ago(s.created_at)} · visto ${ago(s.last_seen_at)}`)),
        btn('Desconectar', async () => { if (await act('POST', `sessions/${s.id}/revoke`, {})) { toast('Aparelho desconectado'); refresh(); } }, 'danger')))
        : [h('span', { class: 'muted' }, 'Nenhum aparelho conectado.')]));
}

// ---------------------------------------------------------------------------
// Início: se o cookie ainda vale, vai direto ao painel.
// ---------------------------------------------------------------------------
api('GET', 'stats').then(showDashboard, () => showLogin());
