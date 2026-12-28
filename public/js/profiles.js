// Perfis no estilo Netflix: depois do código de acesso, a pessoa escolhe "quem está assistindo".
// Na primeira vez (código sem nenhum perfil) ela cria o primeiro perfil; depois pode adicionar
// mais (até 5). Cada perfil tem a sua biblioteca e o seu "Continuar assistindo", guardados no
// banco (rotas /api/profiles* e /api/library*) e numa cópia local para abrir rápido e sem internet.

import { lang } from './i18n.js';
import { apiPost } from './auth.js';
import { bindLibrary } from './store.js';
import { esc } from './util.js';
import { AVATAR_ICONS, avatarIconSvg } from './avatars.js';

const KEY = {
    list: 'vplus.profiles',                // última lista vinda do servidor (para abrir sem internet)
    active: 'vplus.profile.active',        // sessionStorage: perfil escolhido nesta aba/abertura do app
    legacy: 'vplus.library'                // biblioteca antiga, de antes dos perfis (só é apagada)
};
const libKey = (id) => `vplus.library.p${id}`;

export const AVATAR_COLORS = [
    '#7c5cff', '#e5484d', '#f5a524', '#3ccf91', '#2fb7f5', '#ff6bb5',
    '#8bd450', '#ff8a3d', '#5b6cff', '#14b8a6', '#c084fc', '#94a3b8'
];

const TEXT = {
    'pt-BR': {
        who: 'Quem está assistindo?',
        firstTitle: 'Crie o seu perfil',
        firstSub: 'Cada pessoa pode ter o próprio perfil, com o seu "Continuar assistindo" e a sua biblioteca.',
        add: 'Adicionar perfil',
        edit: 'Editar perfil',
        manage: 'Gerenciar perfis',
        done: 'Concluído',
        name: 'Nome',
        namePh: 'Ex.: Ana',
        color: 'Cor',
        picture: 'Foto do perfil',
        initial: 'Inicial do nome',
        save: 'Salvar',
        create: 'Criar perfil',
        cancel: 'Cancelar',
        remove: 'Excluir perfil',
        confirmRemove: 'Excluir o perfil "{name}"? O histórico e a biblioteca dele serão apagados.',
        switch: 'Trocar perfil',
        bad_name: 'Dê um nome ao perfil.',
        profile_limit: 'Este acesso já tem o máximo de perfis.',
        offline: 'Sem conexão: dá para entrar, mas não para criar ou mudar perfis agora.',
        network: 'Sem conexão com o servidor. Verifique a internet.',
        retry: 'Tentar de novo',
        generic: 'Algo deu errado. Tente de novo.'
    },
    en: {
        who: "Who's watching?",
        firstTitle: 'Create your profile',
        firstSub: 'Everyone can have their own profile, with their own "Continue watching" and library.',
        add: 'Add profile',
        edit: 'Edit profile',
        manage: 'Manage profiles',
        done: 'Done',
        name: 'Name',
        namePh: 'E.g. Anna',
        color: 'Color',
        picture: 'Profile picture',
        initial: 'Name initial',
        save: 'Save',
        create: 'Create profile',
        cancel: 'Cancel',
        remove: 'Delete profile',
        confirmRemove: 'Delete the profile "{name}"? Its history and library will be erased.',
        switch: 'Switch profile',
        bad_name: 'Give the profile a name.',
        profile_limit: 'This access already has the maximum number of profiles.',
        offline: "Offline: you can sign in, but can't create or change profiles right now.",
        network: "Can't reach the server. Check your internet.",
        retry: 'Try again',
        generic: 'Something went wrong. Try again.'
    },
    es: {
        who: '¿Quién está viendo?',
        firstTitle: 'Crea tu perfil',
        firstSub: 'Cada persona puede tener su propio perfil, con su "Seguir viendo" y su biblioteca.',
        add: 'Agregar perfil',
        edit: 'Editar perfil',
        manage: 'Administrar perfiles',
        done: 'Listo',
        name: 'Nombre',
        namePh: 'Ej.: Ana',
        color: 'Color',
        picture: 'Foto del perfil',
        initial: 'Inicial del nombre',
        save: 'Guardar',
        create: 'Crear perfil',
        cancel: 'Cancelar',
        remove: 'Eliminar perfil',
        confirmRemove: '¿Eliminar el perfil "{name}"? Se borrarán su historial y su biblioteca.',
        switch: 'Cambiar perfil',
        bad_name: 'Ponle un nombre al perfil.',
        profile_limit: 'Este acceso ya tiene el máximo de perfiles.',
        offline: 'Sin conexión: puedes entrar, pero no crear ni cambiar perfiles ahora.',
        network: 'Sin conexión con el servidor. Revisa tu internet.',
        retry: 'Reintentar',
        generic: 'Algo salió mal. Inténtalo de nuevo.'
    }
};
const tr = (k, vars = {}) => ((TEXT[lang] || TEXT['pt-BR'])[k] || TEXT['pt-BR'][k]).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? '');

const load = (store, key, fallback) => {
    try { return JSON.parse(store.getItem(key)) ?? fallback; } catch { return fallback; }
};

export function avatarHtml(profile, cls = '') {
    const color = AVATAR_COLORS[profile.avatar] || AVATAR_COLORS[0];
    const art = avatarIconSvg(profile.icon);
    if (art) return `<span class="avatar has-art ${cls}" style="--av:${color}" aria-hidden="true">${art}</span>`;
    const letter = (profile.name || '?').trim().charAt(0).toUpperCase() || '?';
    return `<span class="avatar ${cls}" style="--av:${color}" aria-hidden="true">${esc(letter)}</span>`;
}

// ---------------------------------------------------------------------------
// Lista de perfis (servidor, com a última cópia local como reserva sem internet)
// ---------------------------------------------------------------------------
async function fetchProfiles() {
    try {
        const { status, data } = await apiPost('profiles', {});
        if (status === 200 && Array.isArray(data?.profiles)) {
            localStorage.setItem(KEY.list, JSON.stringify(data));
            return { profiles: data.profiles, max: data.max || 5, online: true };
        }
    } catch { /* sem internet */ }
    const cached = load(localStorage, KEY.list, null);
    return cached ? { profiles: cached.profiles, max: cached.max || 5, online: false } : null;
}

// ---------------------------------------------------------------------------
// Tela "Quem está assistindo?"
// ---------------------------------------------------------------------------
function showPicker(initial) {
    return new Promise((resolve) => {
        let { profiles, max, online } = initial;
        let mode = profiles.length ? 'pick' : 'edit'; // pick | manage | edit
        let editing = null;                            // perfil sendo editado (null = novo)
        let error = '';

        const overlay = document.createElement('div');
        overlay.className = 'auth-overlay profiles-overlay';
        document.body.append(overlay);

        const saveList = () => localStorage.setItem(KEY.list, JSON.stringify({ profiles, max }));

        function render() {
            if (mode === 'edit') return renderForm();
            const managing = mode === 'manage';
            const canAdd = online && profiles.length < max;
            overlay.innerHTML = `
                <div class="profiles-screen">
                    <div class="auth-brand">V<span>+</span></div>
                    <h1>${esc(managing ? tr('manage') : tr('who'))}</h1>
                    <div class="profile-grid">
                        ${profiles.map((p) => `
                            <button class="profile-tile ${managing ? 'managing' : ''}" type="button" data-id="${p.id}">
                                ${avatarHtml(p, 'avatar-lg')}
                                ${managing ? '<span class="profile-pencil" aria-hidden="true">✎</span>' : ''}
                                <span class="profile-name">${esc(p.name)}</span>
                            </button>`).join('')}
                        ${canAdd && !managing ? `
                            <button class="profile-tile add" type="button" data-add>
                                <span class="avatar avatar-lg avatar-add" aria-hidden="true">+</span>
                                <span class="profile-name">${esc(tr('add'))}</span>
                            </button>` : ''}
                    </div>
                    ${online ? `<button class="btn ghost profiles-manage" type="button" data-manage>${esc(managing ? tr('done') : tr('manage'))}</button>`
                             : `<p class="muted small">${esc(tr('offline'))}</p>`}
                </div>`;
            overlay.querySelector('.profile-tile')?.focus();
        }

        function renderForm() {
            const first = profiles.length === 0;
            const used = new Set(profiles.map((x) => x.avatar));
            const p = editing || { name: '', avatar: Math.max(0, AVATAR_COLORS.findIndex((_, i) => !used.has(i))), icon: 0 };
            const icon = Number(p.icon) || 0;
            const color = AVATAR_COLORS[p.avatar] || AVATAR_COLORS[0];
            const initial = (p.name || '?').trim().charAt(0).toUpperCase() || '?';
            const iconName = (it) => it.name[lang] || it.name['pt-BR'];
            overlay.innerHTML = `
                <form class="auth-card profile-form" autocomplete="off" novalidate>
                    <div class="auth-brand">V<span>+</span></div>
                    <h1>${esc(first ? tr('firstTitle') : editing ? tr('edit') : tr('add'))}</h1>
                    ${first ? `<p class="muted auth-sub">${esc(tr('firstSub'))}</p>` : ''}
                    <div class="profile-preview">${avatarHtml(p, 'avatar-lg')}</div>
                    <label class="auth-label"><span>${esc(tr('name'))}</span>
                        <input class="auth-input profile-input" name="name" maxlength="20" placeholder="${esc(tr('namePh'))}" value="${esc(p.name)}">
                    </label>
                    <fieldset class="icon-picker" style="--av:${color}">
                        <legend>${esc(tr('picture'))}</legend>
                        <div class="icon-grid">
                            <label class="icon-opt" title="${esc(tr('initial'))}">
                                <input type="radio" name="icon" value="0" ${icon === 0 ? 'checked' : ''} aria-label="${esc(tr('initial'))}">
                                <span class="avatar"><b class="icon-initial">${esc(initial)}</b></span>
                            </label>
                            ${AVATAR_ICONS.map((it, i) => `
                                <label class="icon-opt" title="${esc(iconName(it))}">
                                    <input type="radio" name="icon" value="${i + 1}" ${icon === i + 1 ? 'checked' : ''} aria-label="${esc(iconName(it))}">
                                    <span class="avatar has-art">${avatarIconSvg(i + 1)}</span>
                                </label>`).join('')}
                        </div>
                    </fieldset>
                    <fieldset class="avatar-picker">
                        <legend>${esc(tr('color'))}</legend>
                        ${AVATAR_COLORS.map((c, i) => `
                            <label class="swatch" style="--av:${c}">
                                <input type="radio" name="avatar" value="${i}" ${i === p.avatar ? 'checked' : ''}>
                                <span></span>
                            </label>`).join('')}
                    </fieldset>
                    <p class="error" role="alert">${esc(error)}</p>
                    <button class="btn auth-submit" type="submit">${esc(editing ? tr('save') : tr('create'))}</button>
                    ${first ? '' : `<button class="link-btn profile-cancel" type="button" data-cancel>${esc(tr('cancel'))}</button>`}
                    ${editing ? `<button class="link-btn profile-remove" type="button" data-remove>${esc(tr('remove'))}</button>` : ''}
                </form>`;
            const form = overlay.querySelector('form');
            const input = form.querySelector('.profile-input');
            const preview = form.querySelector('.profile-preview');
            const iconPicker = form.querySelector('.icon-picker');
            const refresh = () => {
                const avatar = Number(form.avatar.value);
                preview.innerHTML = avatarHtml({ name: input.value || '?', avatar, icon: Number(form.icon.value) }, 'avatar-lg');
                iconPicker.style.setProperty('--av', AVATAR_COLORS[avatar] || AVATAR_COLORS[0]);
                const letter = (input.value || '?').trim().charAt(0).toUpperCase() || '?';
                iconPicker.querySelector('.icon-initial').textContent = letter;
            };
            input.addEventListener('input', refresh);
            form.addEventListener('change', refresh);
            form.addEventListener('submit', (ev) => { ev.preventDefault(); submit(form); });
            input.focus();
        }

        async function submit(form) {
            const btn = form.querySelector('.auth-submit');
            const name = form.name.value.trim();
            if (!name) { error = tr('bad_name'); return renderForm(); }
            btn.disabled = true;
            const body = { name, avatar: Number(form.avatar.value), icon: Number(form.icon.value) };
            try {
                const { status, data } = editing
                    ? await apiPost('profiles/update', { ...body, id: editing.id })
                    : await apiPost('profiles/create', body);
                if ((status === 200 || status === 201) && data?.profile) {
                    if (editing) profiles = profiles.map((x) => (x.id === data.profile.id ? data.profile : x));
                    else profiles = [...profiles, data.profile];
                    saveList();
                    error = '';
                    editing = null;
                    mode = 'pick';
                    return render();
                }
                error = tr(data?.error && TEXT['pt-BR'][data.error] ? data.error : 'generic');
            } catch {
                error = tr('network');
            }
            renderForm();
        }

        async function removeProfile() {
            if (!editing || !confirm(tr('confirmRemove', { name: editing.name }))) return;
            try {
                const { status } = await apiPost('profiles/delete', { id: editing.id });
                if (status === 200) {
                    localStorage.removeItem(libKey(editing.id));
                    profiles = profiles.filter((x) => x.id !== editing.id);
                    saveList();
                    editing = null;
                    error = '';
                    mode = profiles.length ? 'manage' : 'edit';
                    return render();
                }
                error = tr('generic');
            } catch {
                error = tr('network');
            }
            renderForm();
        }

        overlay.addEventListener('click', (ev) => {
            const el = ev.target.closest('button');
            if (!el) return;
            if (el.dataset.add !== undefined) { editing = null; error = ''; mode = 'edit'; return render(); }
            if (el.dataset.manage !== undefined) { mode = mode === 'manage' ? 'pick' : 'manage'; return render(); }
            if (el.dataset.cancel !== undefined) { editing = null; error = ''; mode = 'pick'; return render(); }
            if (el.dataset.remove !== undefined) return removeProfile();
            if (el.dataset.id) {
                const p = profiles.find((x) => String(x.id) === el.dataset.id);
                if (!p) return;
                if (mode === 'manage') { editing = p; error = ''; mode = 'edit'; return render(); }
                overlay.remove();
                resolve(p);
            }
        });

        render();
    });
}

function showOffline() {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'auth-overlay';
        overlay.innerHTML = `
            <div class="auth-card">
                <div class="auth-brand">V<span>+</span></div>
                <p class="error">${esc(tr('network'))}</p>
                <button class="btn auth-submit" type="button">${esc(tr('retry'))}</button>
            </div>`;
        overlay.querySelector('button').addEventListener('click', () => { overlay.remove(); resolve(); });
        document.body.append(overlay);
    });
}

// Lista pedida antes da hora (junto com os addons da conta), para a tela de perfis abrir sem espera.
let early = null;
export function preloadProfiles() {
    early = fetchProfiles();
}

// Devolve o perfil escolhido. Ao abrir o app a pessoa escolhe; recarregar a página mantém o perfil.
export async function chooseProfile() {
    let info = await (early || fetchProfiles());
    early = null;
    while (!info) {
        await showOffline();
        info = await fetchProfiles();
    }
    const activeId = sessionStorage.getItem(KEY.active);
    let profile = info.profiles.find((p) => String(p.id) === activeId);
    if (!profile) profile = await showPicker(info);
    sessionStorage.setItem(KEY.active, String(profile.id));
    wireProfileButton(profile);
    return profile;
}

function wireProfileButton(profile) {
    const btn = document.getElementById('profile-btn');
    if (!btn) return;
    btn.innerHTML = `${avatarHtml(profile, 'avatar-sm')}<span class="profile-btn-name">${esc(profile.name)}</span>`;
    btn.title = `${profile.name} · ${tr('switch')}`;
    btn.setAttribute('aria-label', btn.title);
    btn.hidden = false;
    btn.addEventListener('click', async () => {
        await flushLibrary();
        sessionStorage.removeItem(KEY.active);
        location.hash = '#/';
        location.reload();
    });
}

// ---------------------------------------------------------------------------
// Biblioteca do perfil: cópia local + servidor. Cada item tem mtime; o mais novo vence.
// ---------------------------------------------------------------------------
const PUSH_DELAY_MS = 4000;
const CLOCK_SLACK_MS = 10 * 60 * 1000; // mesma folga do servidor (profile-routes.js)
const RETRY_MS = 30000;
const BATCH = 50;
let current = null;          // perfil ativo
const pending = new Map();   // itens alterados ainda não enviados
let timer = null;

function schedule(delay = PUSH_DELAY_MS) {
    clearTimeout(timer);
    timer = setTimeout(() => { flushLibrary().catch(() => {}); }, delay);
}

export async function flushLibrary({ keepalive = false } = {}) {
    clearTimeout(timer);
    if (!current || !pending.size) return;
    const items = [...pending.values()];
    pending.clear();
    for (let i = 0; i < items.length; i += BATCH) {
        const chunk = items.slice(i, i + BATCH);
        try {
            const { status } = await apiPost('library/put', { profileId: current.id, items: chunk }, { keepalive });
            if (status !== 200 && status < 500 && status !== 429) continue; // recusado de vez: não insiste
            if (status !== 200) throw new Error(String(status));
        } catch {
            // Sem internet: devolve para a fila sem atropelar o que mudou nesse meio-tempo.
            for (const item of items.slice(i)) if (!pending.has(item.id)) pending.set(item.id, item);
            schedule(RETRY_MS);
            return;
        }
    }
}

export async function startLibrarySync(profile, store) {
    current = profile;
    const key = libKey(profile.id);
    const local = load(localStorage, key, {});

    // A biblioteca de antes dos perfis não tem dono (era do aparelho, não da conta): não vai
    // para perfil nenhum. Antes ela ia para o primeiro perfil escolhido aqui, de qualquer conta.
    localStorage.removeItem(KEY.legacy);
    // Um perfil não assistiu nada antes de existir: o que for mais velho veio dessa migração antiga.
    if (profile.createdAt) {
        const minMtime = profile.createdAt - CLOCK_SLACK_MS;
        for (const [id, item] of Object.entries(local)) if (!((item?.mtime || 0) >= minMtime)) delete local[id];
    }

    localStorage.setItem(key, JSON.stringify(local));
    bindLibrary(key, (item) => { pending.set(item.id, item); schedule(); });
    store.dispatch({ type: 'SetLibrary', library: local });

    window.addEventListener('pagehide', () => { flushLibrary({ keepalive: true }); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushLibrary({ keepalive: true }); });
    window.addEventListener('online', () => schedule(500));

    // Busca a cópia do servidor sem travar a abertura do app.
    try {
        const { status, data } = await apiPost('library', { profileId: profile.id });
        if (status !== 200 || !Array.isArray(data?.items)) return;
        const library = { ...store.getState().ctx.library }; // pode ter mudado enquanto buscava
        const remote = {};
        for (const item of data.items) {
            if (!item?.id) continue;
            remote[item.id] = item;
            const mine = library[item.id];
            // Aparelho com o relógio adiantado: o servidor já recebeu esta cópia, então a dele vale.
            const known = mine && data.clientMtimes && data.clientMtimes[item.id] === mine.mtime;
            if (!mine || known || (mine.mtime || 0) < (item.mtime || 0)) library[item.id] = item;
        }
        for (const [id, item] of Object.entries(library)) {
            if (!remote[id] || (remote[id].mtime || 0) < (item.mtime || 0)) pending.set(id, item);
        }
        localStorage.setItem(key, JSON.stringify(library));
        store.dispatch({ type: 'SetLibrary', library });
        if (pending.size) schedule(500);
    } catch {
        if (pending.size) schedule(RETRY_MS);
    }
}
