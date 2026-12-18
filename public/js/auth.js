// Login por código. Quem administra gera o código no painel (/admin/); aqui a pessoa só cola
// o código — sem e-mail e sem senha. O app guarda um token por aparelho e manda um "sinal de
// vida" a cada minuto, que é o que alimenta o contador de usuários online do painel.

import { lang } from './i18n.js';

const KEY = {
    token: 'vplus.auth.token',
    device: 'vplus.auth.device',
    checked: 'vplus.auth.checked', // última vez que o servidor confirmou a sessão
    remember: 'vplus.auth.remember', // '1' = "Salvar login" (entra direto); '0' = sai quando o app fechar
    alive: 'vplus.auth.alive'        // sessionStorage: este app/aba já entrou (some quando o app fecha)
};
const REMOTE_API = 'https://vplus-sage.vercel.app'; // o app de Windows (localhost) fala com o site publicado
const PING_MS = 60 * 1000;
const OFFLINE_GRACE_MS = 3 * 24 * 3600 * 1000; // sem internet, o app abre por até 3 dias desde a última confirmação

const TEXT = {
    'pt-BR': {
        rememberTitle: 'Salvar login?',
        rememberSub: 'Nas próximas vezes você entra direto, sem digitar o código.',
        rememberYes: 'Sim, salvar',
        rememberNo: 'Agora não',
        title: 'Entrar no V+',
        sub: 'Digite o código de acesso que você recebeu.',
        code: 'Código de acesso',
        enter: 'Entrar',
        entering: 'Entrando…',
        noCode: 'Ainda não tem um código? Peça a quem te enviou o V+.',
        logout: 'Sair',
        logoutConfirm: 'Sair do V+ nesta TV? Para entrar de novo vai precisar do código de acesso.',
        invalid_code: 'Código inválido. Confira e tente de novo.',
        blocked: 'Este acesso está bloqueado. Fale com quem te enviou o V+.',
        expired: 'Este acesso expirou. Peça a renovação.',
        device_limit: 'Este código já está em uso no número máximo de aparelhos. Peça para liberar um deles.',
        rate_limited: 'Muitas tentativas. Aguarde alguns minutos.',
        network: 'Sem conexão com o servidor. Verifique a internet.',
        generic: 'Algo deu errado. Tente de novo.',
        ended: 'Sua sessão foi encerrada. Entre de novo.'
    },
    en: {
        rememberTitle: 'Save login?',
        rememberSub: 'Next time you go straight in, without typing the code.',
        rememberYes: 'Yes, save',
        rememberNo: 'Not now',
        title: 'Sign in to V+',
        sub: 'Enter the access code you were given.',
        code: 'Access code',
        enter: 'Sign in',
        entering: 'Signing in…',
        noCode: "Don't have a code yet? Ask whoever sent you V+.",
        logout: 'Sign out',
        logoutConfirm: 'Sign out of V+ on this TV? You will need the access code to sign in again.',
        invalid_code: 'Invalid code. Check it and try again.',
        blocked: 'This access is blocked. Contact whoever sent you V+.',
        expired: 'This access has expired. Ask for a renewal.',
        device_limit: 'This code is already in use on the maximum number of devices. Ask to free one up.',
        rate_limited: 'Too many attempts. Wait a few minutes.',
        network: "Can't reach the server. Check your internet.",
        generic: 'Something went wrong. Try again.',
        ended: 'Your session ended. Sign in again.'
    },
    es: {
        rememberTitle: '¿Guardar inicio de sesión?',
        rememberSub: 'La próxima vez entras directo, sin escribir el código.',
        rememberYes: 'Sí, guardar',
        rememberNo: 'Ahora no',
        title: 'Entrar a V+',
        sub: 'Escribe el código de acceso que recibiste.',
        code: 'Código de acceso',
        enter: 'Entrar',
        entering: 'Entrando…',
        noCode: '¿Aún no tienes un código? Pídelo a quien te envió V+.',
        logout: 'Salir',
        logoutConfirm: '¿Salir de V+ en esta TV? Para entrar de nuevo necesitarás el código de acceso.',
        invalid_code: 'Código inválido. Revísalo e inténtalo de nuevo.',
        blocked: 'Este acceso está bloqueado. Habla con quien te envió V+.',
        expired: 'Este acceso venció. Pide la renovación.',
        device_limit: 'Este código ya se usa en el máximo de dispositivos. Pide que liberen uno.',
        rate_limited: 'Demasiados intentos. Espera unos minutos.',
        network: 'Sin conexión con el servidor. Revisa tu internet.',
        generic: 'Algo salió mal. Inténtalo de nuevo.',
        ended: 'Tu sesión terminó. Entra de nuevo.'
    }
};
const tr = (k) => (TEXT[lang] || TEXT['pt-BR'])[k] || TEXT['pt-BR'][k];

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
let apiBase = '';
let desktop = false;
let fixedDeviceId = ''; // app de Windows: ID guardado no PC, que não muda se a porta mudar

async function detectBase() {
    try {
        const info = await (await fetch('/app-info.json', { cache: 'no-store' })).json();
        desktop = Boolean(info.desktop);
        apiBase = desktop ? (info.apiBase || REMOTE_API) : '';
        if (desktop && /^[A-Za-z0-9_-]{16,64}$/.test(info.deviceId || '')) fixedDeviceId = info.deviceId;
    } catch {
        apiBase = '';
    }
}

async function post(path, body, token) {
    const res = await fetch(`${apiBase}/api/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body || {})
    });
    let data = null;
    try { data = await res.json(); } catch { /* sem corpo */ }
    return { status: res.status, data };
}

// 'ok' | 'invalid' (o servidor recusou a sessão) | 'offline' (não deu para falar com ele)
async function ping(token) {
    try {
        const { status } = await post('ping', {}, token);
        if (status === 200) { localStorage.setItem(KEY.checked, String(Date.now())); return 'ok'; }
        if (status === 401) return 'invalid';
        return 'offline';
    } catch {
        return 'offline';
    }
}

// O ID também vai num cookie: o localStorage é separado por porta, mas o cookie vale para
// 127.0.0.1 em qualquer porta. Assim o app de Windows aberto numa porta diferente continua
// sendo o mesmo aparelho (antes, cada porta nova gastava uma vaga do código).
const DEVICE_COOKIE = 'vplus_device';
const VALID_ID = /^[A-Za-z0-9_-]{16,64}$/;

function cookieDeviceId() {
    const m = document.cookie.match(/(?:^|;\s*)vplus_device=([A-Za-z0-9_-]{16,64})(?:;|$)/);
    return m ? m[1] : '';
}

function deviceId() {
    let id = fixedDeviceId || cookieDeviceId() || localStorage.getItem(KEY.device) || '';
    if (!VALID_ID.test(id)) {
        const bytes = crypto.getRandomValues(new Uint8Array(18));
        id = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    localStorage.setItem(KEY.device, id);
    if (cookieDeviceId() !== id) {
        document.cookie = `${DEVICE_COOKIE}=${id}; max-age=${10 * 365 * 24 * 3600}; path=/; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
    }
    return id;
}

function deviceName() {
    const ua = navigator.userAgent;
    const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS'
        : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Outro';
    if (desktop) return `App ${os}`;
    if (/VPlusTV/.test(ua)) return 'TV box (app V+ TV)';
    const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
        : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Navegador';
    return `${os} · ${browser}`;
}

// Chamada autenticada usada pelos perfis e pela biblioteca. Sessão recusada → volta ao login.
export async function apiPost(path, body, { keepalive = false } = {}) {
    const token = localStorage.getItem(KEY.token);
    const res = await fetch(`${apiBase}/api/${path}`, {
        method: 'POST',
        keepalive,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body || {})
    });
    let data = null;
    try { data = await res.json(); } catch { /* sem corpo */ }
    if (res.status === 401) endSession('ended');
    return { status: res.status, data };
}

function endSession(message) {
    localStorage.removeItem(KEY.token);
    localStorage.removeItem(KEY.checked);
    // Perfis ficam no servidor; neste aparelho só some a lista guardada e o perfil escolhido.
    localStorage.removeItem('vplus.profiles');
    sessionStorage.removeItem('vplus.profile.active');
    Object.keys(localStorage).filter((k) => k.startsWith('vplus.library.p')).forEach((k) => localStorage.removeItem(k));
    if (message) sessionStorage.setItem('vplus.auth.notice', message);
    location.reload();
}

// ---------------------------------------------------------------------------
// Sinal de vida
// ---------------------------------------------------------------------------
function startHeartbeat() {
    const beat = async () => {
        if (document.hidden) return;
        const token = localStorage.getItem(KEY.token);
        if (!token) return;
        if (await ping(token) === 'invalid') endSession('ended');
    };
    setInterval(beat, PING_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) beat(); });
    window.addEventListener('online', beat);
}

function wireLogout() {
    const btn = document.getElementById('logout-btn');
    if (!btn) return;
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M10 3a1 1 0 0 1 0 2H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h4a1 1 0 1 1 0 2H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h4Zm5.3 4.3a1 1 0 0 1 1.4 0l4 4a1 1 0 0 1 0 1.4l-4 4a1 1 0 0 1-1.4-1.4l2.29-2.3H9a1 1 0 1 1 0-2h8.59l-2.3-2.3a1 1 0 0 1 0-1.4Z"/></svg><span></span>';
    btn.lastChild.textContent = tr('logout');
    btn.hidden = false;
    btn.addEventListener('click', async () => {
        // Na TV é fácil apertar OK sem querer: confirma antes de sair.
        if (document.body.classList.contains('is-tv') && !confirm(tr('logoutConfirm'))) return;
        btn.disabled = true;
        const token = localStorage.getItem(KEY.token);
        try { if (token) await post('logout', {}, token); } catch { /* sem internet: sai só neste aparelho */ }
        endSession();
    });
}

// ---------------------------------------------------------------------------
// Tela de entrada
// ---------------------------------------------------------------------------
function formatCode(value) {
    let raw = value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (raw.length > 16 && raw.startsWith('VP')) raw = raw.slice(2); // "VP-" digitado ou colado junto
    return raw.slice(0, 16).match(/.{1,4}/g)?.join('-') || '';
}

// "Salvar login?" no meio da tela, logo depois do código certo (como Netflix, HBO…).
function askRemember(overlay) {
    return new Promise((resolve) => {
        overlay.innerHTML = `
            <div class="auth-card remember-card" role="dialog" aria-modal="true">
                <div class="auth-brand">V<span>+</span></div>
                <h1></h1>
                <p class="muted auth-sub"></p>
                <div class="remember-actions">
                    <button class="btn ghost" type="button" data-r="no"></button>
                    <button class="btn" type="button" data-r="yes"></button>
                </div>
            </div>`;
        overlay.querySelector('h1').textContent = tr('rememberTitle');
        overlay.querySelector('.auth-sub').textContent = tr('rememberSub');
        const yes = overlay.querySelector('[data-r="yes"]');
        const no = overlay.querySelector('[data-r="no"]');
        yes.textContent = tr('rememberYes');
        no.textContent = tr('rememberNo');
        yes.addEventListener('click', () => resolve(true));
        no.addEventListener('click', () => resolve(false));
        yes.focus();
    });
}

function showLogin() {
    return new Promise((resolve) => {
        const notice = sessionStorage.getItem('vplus.auth.notice');
        sessionStorage.removeItem('vplus.auth.notice');

        const overlay = document.createElement('div');
        overlay.className = 'auth-overlay';
        overlay.innerHTML = `
            <form class="auth-card" autocomplete="off" novalidate>
                <div class="auth-brand">V<span>+</span></div>
                <h1></h1>
                <p class="muted auth-sub"></p>
                <label class="auth-label"><span></span>
                    <input class="auth-input" type="text" inputmode="text" autocapitalize="characters"
                           autocomplete="off" autocorrect="off" spellcheck="false" maxlength="24"
                           placeholder="XXXX-XXXX-XXXX-XXXX" aria-describedby="auth-error">
                </label>
                <p class="error" id="auth-error" role="alert"></p>
                <button class="btn auth-submit" type="submit"></button>
                <p class="muted small auth-help"></p>
            </form>`;
        const $ = (s) => overlay.querySelector(s);
        $('h1').textContent = tr('title');
        $('.auth-sub').textContent = tr('sub');
        $('.auth-label span').textContent = tr('code');
        $('.auth-submit').textContent = tr('enter');
        $('.auth-help').textContent = tr('noCode');
        const input = $('.auth-input');
        const errorEl = $('#auth-error');
        const submit = $('.auth-submit');
        if (notice) errorEl.textContent = tr(notice);

        input.addEventListener('input', () => { input.value = formatCode(input.value); errorEl.textContent = ''; });

        $('form').addEventListener('submit', async (ev) => {
            ev.preventDefault();
            if (input.value.replace(/-/g, '').length < 16) { errorEl.textContent = tr('invalid_code'); return; }
            submit.disabled = true;
            submit.textContent = tr('entering');
            errorEl.textContent = '';
            try {
                const { status, data } = await post('login', { code: input.value, deviceId: deviceId(), deviceName: deviceName() });
                if (status === 200 && data?.token) {
                    localStorage.setItem(KEY.token, data.token);
                    localStorage.setItem(KEY.checked, String(Date.now()));
                    const remember = await askRemember(overlay);
                    localStorage.setItem(KEY.remember, remember ? '1' : '0');
                    sessionStorage.setItem(KEY.alive, '1');
                    overlay.remove();
                    return resolve();
                }
                errorEl.textContent = tr(data?.error && TEXT['pt-BR'][data.error] ? data.error : 'generic');
            } catch {
                errorEl.textContent = tr('network');
            }
            submit.disabled = false;
            submit.textContent = tr('enter');
            input.focus();
        });

        document.body.append(overlay);
        input.focus();
    });
}

// ---------------------------------------------------------------------------
// Entrada principal: só devolve quando a pessoa está autenticada.
// ---------------------------------------------------------------------------
export async function requireLogin() {
    await detectBase();
    // Não salvou o login e o app foi fechado: sai da conta (libera a vaga do aparelho) e pede o código.
    const saved = localStorage.getItem(KEY.token);
    if (saved && localStorage.getItem(KEY.remember) === '0' && !sessionStorage.getItem(KEY.alive)) {
        post('logout', {}, saved).catch(() => {});
        localStorage.removeItem(KEY.token);
    }
    const token = localStorage.getItem(KEY.token);
    let ok = false;
    if (token) {
        const state = await ping(token);
        if (state === 'ok') ok = true;
        else if (state === 'offline') ok = Date.now() - Number(localStorage.getItem(KEY.checked) || 0) < OFFLINE_GRACE_MS;
        else {
            // O servidor recusou: bloqueado, vencido ou desconectado pelo admin.
            localStorage.removeItem(KEY.token);
            sessionStorage.setItem('vplus.auth.notice', 'ended');
        }
    }
    if (!ok) await showLogin();
    sessionStorage.setItem(KEY.alive, '1');
    wireLogout();
    startHeartbeat();
}
