// Modo TV (TV box BTV, Android TV, Fire TV…): navegar só com o controle remoto.
//
// • Setas movem o foco para o item mais próximo naquela direção (capas, botões, episódios…).
// • OK (Enter) abre o item; num campo de texto, abre o teclado.
// • Voltar sobe um nível: player → título → lista → Início → sair do app.
// • O foco é reposto sozinho quando a tela é redesenhada ou quando se volta para ela.
//
// Liga sozinho dentro do app V+ TV (APK) e em navegadores de TV. Para testar no PC:
// abra o site com ?tv=1 (e ?tv=0 para desligar).

import { t } from './i18n.js';

// Navegador antigo (Chrome < 84, ex.: TV box com WebView 83) não entende "gap" em flex:
// marca o <html> e o CSS usa margens no lugar (veja .no-flex-gap no style.css).
(function detectFlexGap() {
    const box = document.createElement('div');
    box.style.cssText = 'display:flex;flex-direction:column;row-gap:1px;position:absolute;visibility:hidden';
    box.append(document.createElement('div'), document.createElement('div'));
    document.documentElement.append(box);
    const ok = box.scrollHeight === 1;
    box.remove();
    if (!ok) document.documentElement.classList.add('no-flex-gap');
})();

const params = new URLSearchParams(location.search);
if (params.has('tv')) localStorage.setItem('vplus.tv', params.get('tv') === '0' ? '0' : '1');
const forced = localStorage.getItem('vplus.tv');
const ua = navigator.userAgent;

/** Dentro do APK do V+ TV (ele acrescenta "VPlusTV" ao user agent). */
export const isTvApp = /VPlusTV/.test(ua);
export const isTv = forced === '1' || (forced !== '0' && (isTvApp || /Android TV|\bAFT[A-Z]|BRAVIA|SmartTV|SMART-TV|GoogleTV|Tizen|Web0S|HbbTV/i.test(ua)));

/** Ponte com o APK (keepAwake, showKeyboard). No navegador não existe. */
const bridge = isTvApp ? window.VPlusTV : null;

/** Mantém a tela da TV acesa enquanto o vídeo toca. */
export function keepAwake(on) {
    try { bridge?.keepAwake?.(!!on); } catch { /* app antigo */ }
}

if (isTv) setup();
if (isTvApp) watchUpdates();

// ---------------------------------------------------------------------------
// Atualizações no app da TV (a mesma regra do app do Windows: aviso "Reiniciar para atualizar").
//  - Site novo na Vercel: os arquivos do site mudaram → aviso; OK recarrega com a versão nova.
//  - APK novo (só quando muda o código Android): aviso com o caminho no Downloader.
// Nunca aparece no meio de um filme: espera a pessoa sair do player.
// ---------------------------------------------------------------------------
function watchUpdates() {
    const CHECK_MS = 5 * 60 * 1000;
    const banner = document.getElementById('update-banner');
    if (!banner) return;
    const text = banner.querySelector('.update-text');
    const go = banner.querySelector('button:not(.update-later)');
    const later = banner.querySelector('.update-later');
    const known = new Map();      // arquivo do site → etiqueta (ETag) da versão aberta agora
    let pending = null;           // 'site' | { apk: versão }
    let dismissed = '';
    let before = null;            // item que tinha o foco antes do aviso (volta para ele ao fechar)
    const close = () => {
        dismissed = banner.dataset.key;
        banner.hidden = true;
        if (before?.isConnected) before.focus({ preventScroll: true });
        before = null;
    };

    // Arquivos do próprio site que esta tela carregou (index, css, js).
    const siteFiles = () => {
        const list = new Set(['/']);
        for (const e of performance.getEntriesByType('resource')) {
            try {
                const u = new URL(e.name);
                if (u.origin === location.origin && /\.(js|css)$/.test(u.pathname)) list.add(u.pathname);
            } catch { /* endereço estranho */ }
        }
        return [...list];
    };
    const tagOf = async (path) => {
        const r = await fetch(path, { method: 'HEAD', cache: 'no-store' });
        if (!r.ok) throw new Error(String(r.status));
        const tag = r.headers.get('etag') || r.headers.get('last-modified');
        if (tag) return tag;
        // Servidor sem ETag (ex.: o de desenvolvimento): compara o próprio conteúdo.
        const body = await (await fetch(path, { cache: 'no-store' })).text();
        let h = 5381;
        for (let i = 0; i < body.length; i++) h = ((h * 33) ^ body.charCodeAt(i)) >>> 0;
        return `${body.length}:${h}`;
    };
    const newer = (a, b) => {
        const pa = String(a).split('.').map(Number);
        const pb = String(b).split('.').map(Number);
        for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
        return false;
    };

    async function check() {
        if (document.hidden || !navigator.onLine) return;
        try {
            // APK
            const info = await (await fetch('/app-info.json', { cache: 'no-store' })).json();
            const mine = bridge?.version?.();
            if (info.tvVersion && mine && newer(info.tvVersion, mine)) pending = { apk: info.tvVersion };
            // Site
            if (!pending) {
                for (const path of siteFiles()) {
                    const tag = await tagOf(path);
                    if (!known.has(path)) known.set(path, tag);
                    else if (known.get(path) !== tag) { pending = 'site'; break; }
                }
            }
        } catch { /* sem internet ou servidor no meio de um deploy: tenta de novo depois */ }
        show();
    }

    // TV (controle remoto): aviso no meio da tela, com dois botões (o roxo já selecionado).
    function centerModal({ title, sub, leftLabel, rightLabel, onLeft, onRight, key }) {
        if (document.querySelector('.tv-update')) return null;
        const d = document.createElement('dialog');
        d.className = 'tv-update';
        d.innerHTML = '<div class="auth-brand">V<span>+</span></div><h2></h2><p class="muted"></p>'
            + '<div class="tv-update-bar" hidden><i></i></div>'
            + '<div class="tv-update-actions"><button class="btn ghost" type="button" data-u="left"></button>'
            + '<button class="btn" type="button" data-u="right"></button></div>';
        d.querySelector('h2').textContent = title;
        d.querySelector('p').textContent = sub;
        const left = d.querySelector('[data-u="left"]');
        const right = d.querySelector('[data-u="right"]');
        left.textContent = leftLabel;
        right.textContent = rightLabel;
        left.addEventListener('click', () => onLeft(d));
        right.addEventListener('click', () => onRight(d, right));
        // Fechou sem seguir (Voltar, "Agora não"): não insiste até a próxima versão.
        d.addEventListener('close', () => {
            dismissed = key;
            d.remove();
            if (before?.isConnected) before.focus({ preventScroll: true });
        });
        before = document.activeElement !== document.body ? document.activeElement : null;
        document.body.append(d);
        d.showModal();
        right.focus({ preventScroll: true });
        return d;
    }

    // Site novo: "Clique em Reiniciar para atualizar" · Sair do app | Reiniciar
    function siteModal() {
        centerModal({
            key: 'site',
            title: t('update.tvModal'),
            sub: t('update.tvModalSub'),
            leftLabel: t('update.exitApp'),
            rightLabel: t('update.restartShort'),
            onLeft: (d) => { if (bridge?.exit) bridge.exit(); else d.close(); },
            onRight: (d, btn) => { btn.disabled = true; btn.textContent = t('update.restarting'); location.reload(); }
        });
    }

    // App novo (APK): o próprio app baixa e abre o instalador; a pessoa só confirma "Instalar".
    function apkModal(version) {
        const d = centerModal({
            key: `apk:${version}`,
            title: t('update.apkTitle'),
            sub: t('update.apkSub', { v: version }),
            leftLabel: t('update.later'),
            rightLabel: t('update.apkGo'),
            onLeft: (dlg) => dlg.close(),
            onRight: (dlg, btn) => {
                btn.disabled = true;
                btn.textContent = t('update.apkDownloading', { p: 0 });
                dlg.querySelector('.tv-update-bar').hidden = false;
                bridge.installUpdate();
            }
        });
        if (!d) return;
        const sub = d.querySelector('p');
        const btn = d.querySelector('[data-u="right"]');
        const bar = d.querySelector('.tv-update-bar i');
        // Chamado pelo app (MainActivity.status) com o andamento.
        window.vplusUpdateStatus = (state, pct) => {
            if (state === 'downloading') { btn.textContent = t('update.apkDownloading', { p: pct }); bar.style.width = `${pct}%`; }
            if (state === 'permission') { sub.textContent = t('update.apkPermission'); btn.textContent = t('update.apkWaiting'); }
            if (state === 'installing') { sub.textContent = t('update.apkInstalling'); btn.textContent = t('update.apkWaiting'); bar.style.width = '100%'; }
            if (state === 'cancelled') { sub.textContent = t('update.apkSub', { v: version }); btn.disabled = false; btn.textContent = t('update.apkGo'); bar.style.width = '0%'; btn.focus(); }
            if (state === 'error') { sub.textContent = t('update.apkError'); btn.disabled = false; btn.textContent = t('update.apkGo'); btn.focus(); }
        };
    }

    function show() {
        if (!pending || document.body.classList.contains('is-player')) return;
        // Tela de código/perfil aberta: espera a pessoa entrar (o aviso não pode cobrir o login).
        if (document.querySelector('.auth-overlay')) { clearTimeout(show.retry); show.retry = setTimeout(show, 2000); return; }
        const key = pending === 'site' ? 'site' : `apk:${pending.apk}`;
        if (key === dismissed || !banner.hidden) return;
        if (pending === 'site') return siteModal();
        if (bridge?.installUpdate) return apkModal(pending.apk); // app 1.0.4+: atualiza sozinho
        if (pending === 'site') {
            text.textContent = t('update.ready');
            go.textContent = t('update.restart');
        } else {
            text.textContent = t('update.tvApp', { v: pending.apk });
            go.textContent = t('dialog.ok');
        }
        banner.dataset.key = key;
        banner.hidden = false;
        before = document.activeElement !== document.body ? document.activeElement : null;
        go.focus({ preventScroll: true }); // um OK no controle e pronto
    }

    go.addEventListener('click', () => {
        if (banner.dataset.key === 'site') {
            go.disabled = true;
            go.textContent = t('update.restarting');
            location.reload();
        } else close();
    });
    later.addEventListener('click', close);

    // Primeira leitura depois que a tela carregou; depois a cada 5 min, ao voltar para o app e ao sair de um filme.
    setTimeout(check, 4000);
    setInterval(check, CHECK_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    window.addEventListener('hashchange', () => setTimeout(show, 300));
}

function setup() {
    // No app de TV o site é desenhado sempre com 960 px de largura e o app amplia para a tela toda:
    // fica do mesmo tamanho (grande, legível do sofá) em qualquer TV box, 720p, 1080p ou 4K.
    if (isTvApp) document.querySelector('meta[name="viewport"]')?.setAttribute('content', 'width=960, user-scalable=no');
    document.documentElement.classList.add('is-tv');
    document.body.classList.add('is-tv');

    const FOCUSABLE = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]';
    const DIRS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
    const BACK_KEYS = new Set(['Escape', 'GoBack', 'BrowserBack', 'Backspace']);
    const TEXT_TYPES = new Set(['text', 'search', 'url', 'email', 'password', 'number', 'tel', '']);

    const isTextField = (el) => el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && TEXT_TYPES.has(el.type)));
    const view = document.getElementById('view');
    let editing = null;          // campo de texto com o teclado aberto
    let lastFocused = null;      // último elemento com foco (para repor se ele sumir)
    let lastRect = null;
    let autoFocused = null;      // foco que nós pusemos ao abrir a tela (pode ser trocado pelo lembrado)
    let wanted = null;           // { key, until }: item a focar quando a tela terminar de carregar

    // ---------- o que pode receber foco ----------
    // Opção escondida dentro de um rótulo (ex.: cores do perfil): quem aparece na tela é o rótulo.
    const boxOf = (el) => (el.tagName === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox') && el.closest('label')) || el;

    function usable(el) {
        if (el.disabled || el.tabIndex < 0 || el.closest('[hidden], [inert]')) return false;
        const box = boxOf(el);
        const r = box.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        const s = getComputedStyle(box);
        return s.visibility !== 'hidden' && s.pointerEvents !== 'none';
    }

    // Diálogo aberto ou tela de login: o foco não sai de dentro dela.
    function scope() {
        return [...document.querySelectorAll('dialog[open]')].pop() || document.querySelector('.auth-overlay') || document.body;
    }

    const candidates = (root = scope()) => [...root.querySelectorAll(FOCUSABLE)].filter(usable);
    // Sem filtrar: o filtro (estilo de cada item) só roda em quem pode ganhar. TV box fraca agradece.
    const all = (root = scope()) => root.querySelectorAll(FOCUSABLE);
    const firstUsable = (root) => { for (const el of all(root)) if (usable(el)) return el; return null; };

    function keyOf(el) {
        if (!el) return null;
        if (el.dataset.action && el.dataset.id) return `[data-action="${el.dataset.action}"][data-id="${CSS.escape(el.dataset.id)}"]`;
        if (el.dataset.pc) return `[data-pc="${el.dataset.pc}"]`;
        if (el.id) return `#${CSS.escape(el.id)}`;
        const href = el.getAttribute('href');
        if (href && href !== '#') return `${el.tagName.toLowerCase()}[href="${CSS.escape(href)}"]`;
        return null;
    }

    // ---------- mover o foco ----------
    function focusEl(el, { center = true } = {}) {
        if (isTextField(el) && el !== editing && !el.readOnly) {
            // Só abre o teclado quando a pessoa aperta OK, não ao passar pelo campo.
            el.readOnly = true;
            el.dataset.tvLock = '1';
        }
        el.focus({ preventScroll: true });
        // Rolagem sem animação: na TV box a animação atrasa o contorno branco e trava.
        if (el.closest('.topbar')) window.scrollTo(0, 0);
        else if (el.closest('.streams')) scrollInside(el.closest('.streams'), el); // coluna fixa: rola só ela, não a página
        else if (!el.closest('.player')) el.scrollIntoView({ block: center && !el.closest('.genre-dialog') ? 'center' : 'nearest', inline: 'nearest' });
        remember(el);
    }

    // Rola só a caixa (sem mexer na página): scrollIntoView em navegador antigo rola tudo.
    function scrollInside(box, el) {
        const b = box.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        if (r.bottom > b.bottom - 16) box.scrollTop += r.bottom - b.bottom + 16;
        else if (r.top < b.top + 60) box.scrollTop -= b.top + 60 - r.top;
    }

    function remember(el) {
        lastFocused = el;
        lastRect = boxOf(el).getBoundingClientRect();
        // Última capa de cada fileira (veja preferRemembered).
        const rk = rowKeyOf(el);
        const k = rk && keyOf(el);
        if (k) rowMemory.set(rk, k);
    }

    const rectOf = (el) => {
        const r = boxOf(el).getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    };

    function best(from, dir, list, skip = null) {
        let winner = null;
        let bestScore = Infinity;
        for (const el of list) {
            if (el === skip) continue;
            const r = rectOf(el);
            if (r.right - r.left < 2) continue; // escondido (sem tamanho)
            let main, gap, offset;
            if (dir === 'right' || dir === 'left') {
                main = dir === 'right' ? r.left - from.right : from.left - r.right;
                if (main < -6 || (dir === 'right' ? r.cx <= from.cx : r.cx >= from.cx)) continue;
                gap = Math.max(0, r.top - from.bottom, from.top - r.bottom);
                offset = Math.abs(r.cy - from.cy);
            } else {
                main = dir === 'down' ? r.top - from.bottom : from.top - r.bottom;
                if (main < -6 || (dir === 'down' ? r.cy <= from.cy : r.cy >= from.cy)) continue;
                gap = Math.max(0, r.left - from.right, from.left - r.right);
                offset = Math.abs(r.cx - from.cx);
            }
            const score = Math.max(0, main) + gap * 4 + offset * 0.15;
            if (score < bestScore && el !== skip && usable(el)) { bestScore = score; winner = el; }
        }
        return winner;
    }

    function firstIn(root) {
        const vh = window.innerHeight;
        let first = null;
        for (const el of all(root)) {
            const r = el.getBoundingClientRect();
            if (r.bottom < 0 || r.width < 2) continue;
            if (r.top > vh && first) break;
            if (!usable(el)) continue;
            if (r.top >= 0 && r.bottom <= vh) return el;
            first = first || el;
        }
        return first;
    }

    // ---------- memória de navegação (ideias de apps de TV de código aberto) ----------
    // • Voltar pelo mesmo caminho (js-spatial-navigation, "rememberSource"): andou numa direção e
    //   apertou a contrária logo em seguida → volta exatamente para onde estava, sem zigue-zague.
    // • Cada fileira lembra a última capa (Norigin "lastFocusedChild" / "enterTo: last-focused",
    //   como a Netflix): ao subir/descer para uma fileira, o foco volta para a capa em que se estava
    //   nela, não para a capa que por acaso ficou mais perto na tela.
    const OPPOSITE = { up: 'down', down: 'up', left: 'right', right: 'left' };
    let lastMove = null;               // { from, to, dir }
    const rowMemory = new Map();       // data-key da fileira → chave da última capa focada nela
    const rowKeyOf = (el) => {
        const k = el?.closest?.('.row-scroll') && el.closest('[data-key]')?.dataset.key;
        return k ? `${routeName(location.hash)}|${k}` : null; // cada tela tem a sua memória
    };

    function inViewX(el) {
        // Pelo menos metade da capa à vista (o foco rola a fileira para mostrar o resto).
        const r = boxOf(el).getBoundingClientRect();
        const seen = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
        return seen >= (r.right - r.left) / 2;
    }

    // Destino na vertical: se ele cai numa outra fileira que já foi visitada, usa a capa lembrada
    // (quando ela ainda está à vista; se a fileira rolou e ela saiu da tela, fica o mais próximo).
    function preferRemembered(el, act) {
        const rk = rowKeyOf(el);
        if (!rk || rk === rowKeyOf(act) || !rowMemory.has(rk)) return el;
        const row = el.closest('.row-scroll');
        for (const c of row.querySelectorAll(rowMemory.get(rk))) {
            if (usable(c) && inViewX(c)) return c;
        }
        return el;
    }

    function go(act, el, dir, opts) {
        focusEl(el, opts);
        lastMove = { from: act, to: el, dir };
    }

    function move(dir) {
        const act = document.activeElement;
        const root = scope();
        if (!act || act === document.body || !root.contains(act) || !usable(act)) {
            const el = (lastRect && best(lastRect, dir, all(root))) || (root === document.body ? firstIn(view) : null) || firstIn(root);
            if (el) focusEl(el);
            lastMove = null;
            return !!el;
        }
        // Mesmo caminho de volta.
        const back = lastMove;
        if (back && back.to === act && OPPOSITE[back.dir] === dir && back.from.isConnected && root.contains(back.from) && usable(back.from)) {
            go(act, back.from, dir, { center: !(dir === 'left' || dir === 'right') || !act.closest('.row-scroll') });
            return true;
        }
        const from = rectOf(act);
        // Dentro de uma fileira de capas, esquerda/direita não pula para outra fileira.
        const row = act.closest('.row-scroll');
        if (row && (dir === 'left' || dir === 'right')) {
            const el = best(from, dir, all(row), act);
            if (el) go(act, el, dir, { center: false });
            return true;
        }
        const list = all(root);
        // O topo fica grudado na tela: só vira destino quando não há mais nada acima.
        if (dir === 'up' && !act.closest('.topbar')) {
            const content = [...list].filter((el) => !el.closest('.topbar'));
            const el = best(from, dir, content, act);
            if (el) { go(act, preferRemembered(el, act), dir); return true; }
        }
        let el = best(from, dir, list, act);
        if (el && (dir === 'up' || dir === 'down')) el = preferRemembered(el, act);
        if (el) go(act, el, dir);
        return !!el;
    }

    // ---------- teclado na tela ----------
    function startEditing(el) {
        if (el.dataset.tvLock) { el.readOnly = false; delete el.dataset.tvLock; }
        openKeyboard(el);
    }

    // Teclado do próprio V+ (igual Netflix): o teclado do Android em TV box abre e fecha
    // sozinho na WebView, então não dependemos dele. Setas escolhem a tecla, OK digita.
    const KB_ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl-', 'zxcvbnm.@:'];
    function openKeyboard(el) {
        const dlg = document.createElement('dialog');
        const isSearch = !!el.closest('form.search, #search-form');
        // Na busca o teclado fica no canto, para os filmes aparecerem ao lado enquanto se digita.
        dlg.className = isSearch ? 'tv-kbd tv-kbd-side' : 'tv-kbd';
        const upper = el.type !== 'search' && el.type !== 'url' && el.type !== 'email' && /c[oó]digo|code|XXXX/i.test(el.placeholder || el.getAttribute('aria-label') || '');
        const label = el.getAttribute('aria-label') || el.placeholder || '';
        dlg.innerHTML = `<div class="tv-kbd-box">
            <div class="tv-kbd-label"></div>
            <div class="tv-kbd-text"><span></span><i></i></div>
            <div class="tv-kbd-keys">${KB_ROWS.map((r) => `<div class="tv-kbd-row">${[...r].map((c) => `<button type="button" data-k="${c}">${upper ? c.toUpperCase() : c}</button>`).join('')}</div>`).join('')}
                <div class="tv-kbd-row tv-kbd-wide">
                    <button type="button" data-k=" " class="tv-kbd-space">${esc(t('kbd.space'))}</button>
                    <button type="button" data-k="del">⌫ ${esc(t('kbd.del'))}</button>
                    <button type="button" data-k="clear">${esc(t('kbd.clear'))}</button>
                    <button type="button" data-k="ok" class="tv-kbd-ok">${esc(isSearch ? t('kbd.search') : t('kbd.ok'))}</button>
                </div>
            </div></div>`;
        dlg.querySelector('.tv-kbd-label').textContent = label;
        const shown = dlg.querySelector('.tv-kbd-text span');
        const sync = () => { shown.textContent = el.value; };
        sync();
        const set = (v) => {
            el.value = v;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            sync();
        };
        dlg.addEventListener('click', (e) => {
            const b = e.target.closest('button[data-k]');
            if (!b) return;
            const k = b.dataset.k;
            if (k === 'del') set(el.value.slice(0, -1));
            else if (k === 'clear') set('');
            else if (k === 'ok') {
                dlg.close();
                const form = el.form;
                if (form) { if (form.requestSubmit) form.requestSubmit(); else form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })); }
            } else set(el.value + (upper ? k.toUpperCase() : k));
        });
        dlg.addEventListener('close', () => {
            dlg.remove();
            editing = null;
            if (el.isConnected) focusEl(el);
        });
        document.body.appendChild(dlg);
        dlg.showModal();
        editing = null;
        dlg.querySelector('button[data-k="q"], button[data-k="a"]').focus({ preventScroll: true });
    }
    const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

    document.addEventListener('focusin', (e) => {
        const el = e.target;
        if (el instanceof Element && el.matches(FOCUSABLE)) remember(el);
    });
    document.addEventListener('focusout', (e) => {
        const el = e.target;
        if (el === editing) editing = null;
        if (el.dataset?.tvLock) { el.readOnly = false; delete el.dataset.tvLock; }
    });
    // Digitou alguma coisa (teclado do sistema já aberto): está editando.
    document.addEventListener('input', (e) => { if (isTextField(e.target)) editing = e.target; });

    // ---------- Voltar ----------
    // Última lista visitada (Início, busca, biblioteca, addons): é para lá que "Voltar" leva a partir de um título.
    let listHash = '#/';
    let inBack = false; // o Escape que o próprio vplusBack dispara não volta para cá
    const routeName = (hash) => (hash.replace(/^#\/?/, '').split(/[/?]/)[0] || 'board');

    /** Chamado pelo APK quando a pessoa aperta Voltar. 'handled' ou 'exit'. */
    window.vplusBack = function vplusBack() {
        const dialog = [...document.querySelectorAll('dialog[open]')].pop();
        if (dialog) { dialog.close(); return 'handled'; }
        if (document.querySelector('.auth-overlay')) return 'exit';
        const act = document.activeElement;
        if (isTextField(act) && act === editing) { act.blur(); focusEl(act); return 'handled'; }
        // O player decide sozinho (esconder os controles ou sair do vídeo).
        const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        inBack = true;
        try { (act && act !== document.body ? act : document.body).dispatchEvent(ev); } finally { inBack = false; }
        if (ev.defaultPrevented) return 'handled';
        const name = routeName(location.hash);
        if (name === 'player') {
            // YouTube/embed (sem os controles do V+): Voltar sai do vídeo pelo botão ← do topo.
            const back = document.querySelector('.player-top a.icon-btn');
            if (back) location.hash = back.getAttribute('href');
            else act?.blur?.();
            return 'handled';
        }
        if (name === 'detail') { location.hash = listHash; return 'handled'; }
        // Gênero dentro de Séries/Filmes: volta para a aba.
        if (/^#\/(series|movies)\/./.test(location.hash)) { location.hash = `#/${name}`; return 'handled'; }
        if (name !== 'board') { location.hash = '#/'; return 'handled'; }
        // No Início: primeiro sobe para o menu; aí sim sai.
        const home = document.querySelector('.topbar nav a[data-nav="board"]');
        if (home && act !== home) { focusEl(home); return 'handled'; }
        return 'exit';
    };

    // ---------- teclas ----------
    // Controle que manda a tecla sem nome (e.key vazio/"Unidentified", comum em TV box e WebView
    // antigo): descobre pelo número (keyCode), como o Jellyfin faz, e reenvia com o nome certo.
    // Roda antes de todo mundo (captura na window), então o player e esta tela só veem nomes padrão.
    const KEY_CODES = {
        8: 'Backspace', 13: 'Enter', 19: 'MediaPause', 27: 'Escape', 32: ' ', 33: 'PageUp', 34: 'PageDown',
        37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown', 93: 'ContextMenu',
        166: 'BrowserBack', 170: 'BrowserSearch', 176: 'MediaTrackNext', 177: 'MediaTrackPrevious', 178: 'MediaStop', 179: 'MediaPlayPause',
        227: 'MediaFastForward', 228: 'MediaRewind',
        412: 'MediaRewind', 413: 'MediaStop', 415: 'MediaPlay', 417: 'MediaFastForward', 427: 'ChannelUp', 428: 'ChannelDown',
        457: 'Info', 460: 'Subtitle', 461: 'GoBack', 10009: 'GoBack', 10232: 'MediaTrackPrevious', 10233: 'MediaTrackNext', 10252: 'MediaPlayPause'
    };
    for (let d = 0; d <= 9; d++) { KEY_CODES[48 + d] = String(d); KEY_CODES[96 + d] = String(d); }
    const normalizeKey = (e) => {
        if (e.key && e.key !== 'Unidentified') return; // a cópia reenviada já tem nome: não entra em loop
        const key = KEY_CODES[e.keyCode];
        if (!key) return;
        e.stopImmediatePropagation();
        e.preventDefault();
        const copy = new KeyboardEvent(e.type, { key, repeat: e.repeat, bubbles: true, cancelable: true });
        e.target.dispatchEvent(copy);
        // Tecla sintética não "aperta" botão/link sozinha: o OK faz isso aqui.
        if (e.type === 'keydown' && key === 'Enter' && !copy.defaultPrevented && e.target.matches?.('a[href], button, summary')) e.target.click();
    };
    window.addEventListener('keydown', normalizeKey, true);
    window.addEventListener('keyup', normalizeKey, true);

    // Teclas que o APK (1.0.6+) recebe do controle e o WebView não entrega (mídia, canal, menu…):
    // viram um keydown normal no item com foco, então o player e esta tela tratam igual a qualquer tecla.
    window.vplusKey = function vplusKey(key, repeat) {
        const target = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body;
        target.dispatchEvent(new KeyboardEvent('keydown', { key, repeat: !!repeat, bubbles: true, cancelable: true }));
    };

    // Segurar a seta: a TV box manda ~20 repetições por segundo e, se cada uma andar, as que
    // ficam na fila fazem o foco "continuar correndo" depois de soltar. Repetição só anda quando a
    // anterior já foi desenhada e no máximo a cada REPEAT_MS (rápido o bastante para varrer a fileira).
    const REPEAT_MS = 110;
    let gateUntil = 0;
    let drawing = false;
    function repeatBlocked(e) {
        const now = Date.now();
        if (e.repeat && (drawing || now < gateUntil)) return true;
        gateUntil = now + REPEAT_MS;
        drawing = true;
        requestAnimationFrame(() => { drawing = false; });
        return false;
    }

    let editOnRelease = null;
    window.addEventListener('keyup', (e) => {
        if ((e.key === 'Enter' || e.key === 'Select') && editOnRelease) {
            const el = editOnRelease;
            editOnRelease = null;
            if (document.activeElement === el) { e.preventDefault(); startEditing(el); }
        }
    });
    // Fica na window (fase de bolha): o player recebe as teclas antes e marca as que já tratou.
    window.addEventListener('keydown', (e) => {
        if (e.defaultPrevented || inBack) return;
        const act = document.activeElement;
        const dir = DIRS[e.key];
        if (dir) {
            if (editing && act === editing && (dir === 'left' || dir === 'right')) return; // mexe o cursor do texto
            if (repeatBlocked(e)) { e.preventDefault(); return; }
            if (move(dir) || act?.tagName === 'SELECT' || act?.type === 'range') e.preventDefault();
            return;
        }
        // Canal +/− e Page Up/Down: pula várias fileiras de uma vez (fora do player).
        const page = { ChannelUp: 'up', PageUp: 'up', ChannelDown: 'down', PageDown: 'down' }[e.key];
        if (page) {
            e.preventDefault();
            if (repeatBlocked(e)) return;
            for (let i = 0; i < 3 && move(page); i++) { /* anda até 3 vezes */ }
            return;
        }
        // Botão de busca (lupa / microfone) do controle: vai direto para o teclado da busca.
        if (e.key === 'BrowserSearch') {
            e.preventDefault();
            if (scope() !== document.body) return;
            const input = document.getElementById('search-input');
            if (input && usable(input)) { focusEl(input); startEditing(input); }
            return;
        }
        if (e.key === 'Enter' || e.key === 'Select') {
            // O teclado abre só quando o OK é solto: senão o "soltar" cai no teclado e digita uma letra.
            if (isTextField(act) && act !== editing) { e.preventDefault(); editOnRelease = act; return; }
            if (act?.tagName === 'SELECT' && typeof act.showPicker === 'function') {
                e.preventDefault();
                try { act.showPicker(); } catch { /* versão antiga: o próprio OK abre a lista */ }
                return;
            }
            if (act?.type === 'radio' || act?.type === 'checkbox') { e.preventDefault(); act.click(); return; }
            if (act?.tagName === 'LABEL' || (act?.matches?.('[tabindex]') && !act.matches('a, button'))) { e.preventDefault(); act.click(); }
            return;
        }
        if (BACK_KEYS.has(e.key)) {
            if (e.key === 'Backspace' && isTextField(act)) return; // apagar texto
            e.preventDefault();
            window.vplusBack();
        }
    });

    // ---------- foco ao trocar de tela ----------
    const memory = new Map(); // hash → { key, y }: item que estava focado e sua altura na página

    // O mesmo filme pode estar em várias fileiras: fica com o que está mais perto de onde era.
    function findSame(key, y, root) {
        let winner = null;
        let bestD = Infinity;
        for (const el of root.querySelectorAll(key)) {
            if (!usable(el)) continue;
            const d = Math.abs(boxOf(el).getBoundingClientRect().top + window.scrollY - y);
            if (d < bestD) { bestD = d; winner = el; }
        }
        return winner;
    }
    const docY = (el) => boxOf(el).getBoundingClientRect().top + window.scrollY;
    let currentHash = location.hash || '#/';

    // Título + episódio: trocar de episódio não é trocar de tela (o foco fica onde está).
    const screenOf = (hash) => (routeName(hash) === 'detail' ? hash.split('/').slice(0, 4).join('/') : hash);

    // Onde o foco começa em cada tela (como na Netflix: direto no que se quer apertar).
    //  - filme ou episódio escolhido: a primeira fonte para assistir (assim que carregar);
    //  - série: o episódio atual (ou o primeiro);
    //  - listas: o primeiro item.
    function wantFor(hash, saved) {
        const parts = hash.replace(/^#\/?/, '').split(/[/?]/);
        let keys = [];
        if (parts[0] === 'detail') keys = parts[1] === 'movie' || parts[3] ? ['#streams a.stream'] : ['a.ep.active', 'a.ep'];
        if (saved?.key) keys.unshift(saved.key);
        return { keys, y: saved?.y || 0, until: Date.now() + 8000 };
    }

    window.addEventListener('hashchange', () => {
        const prevHash = currentHash;
        currentHash = location.hash || '#/';
        // Cada letra digitada na busca muda o endereço, mas a tela é a mesma.
        if (routeName(prevHash) === 'search' && routeName(currentHash) === 'search') { listHash = currentHash; return; }
        if (screenOf(prevHash) === screenOf(currentHash)) {
            // Escolheu um episódio: o foco vai para as fontes dele quando chegarem.
            if (routeName(currentHash) === 'detail' && currentHash.split('/')[4]) {
                autoFocused = document.activeElement;
                wanted = { keys: ['#streams a.stream'], y: 0, only: true, back: keyOf(autoFocused), until: Date.now() + 10000 };
            }
            return;
        }
        if (lastFocused?.isConnected && view.contains(lastFocused)) memory.set(prevHash, { key: keyOf(lastFocused), y: docY(lastFocused), rows: shownRows });
        const name = routeName(currentHash);
        if (['board', 'series', 'movies', 'genres', 'search', 'library', 'addons'].includes(name)) listHash = currentHash;
        lastFocused = null;
        lastRect = null;
        // Este listener roda antes de a tela nova ser desenhada: o foco ainda está na tela antiga.
        autoFocused = document.activeElement;
        showRows(memory.get(currentHash)?.rows || FIRST_ROWS, true);
        wanted = name === 'player' ? null : wantFor(currentHash, memory.get(currentHash));
        if (wanted) setTimeout(placeFocus, 0); // depois de o app desenhar a tela nova
    });

    // OK na busca: o foco vai direto para o primeiro resultado.
    document.getElementById('search-form')?.addEventListener('submit', () => {
        autoFocused = document.getElementById('search-input');
        wanted = { keys: [], y: 0, until: Date.now() + 8000 };
        setTimeout(placeFocus, 0); // depois de o teclado fechar
    });

    // Coloca o foco na tela nova; se o item desejado ainda não carregou, tenta de novo a cada mudança.
    function placeFocus() {
        if (!wanted || scope() !== document.body) return;
        const act = document.activeElement;
        const lost = !act || act === document.body || !act.isConnected;
        const userMoved = !lost && act !== autoFocused && view.contains(act);
        if (userMoved || Date.now() > wanted.until) { wanted = null; if (lost) recoverFocus(); return; }
        for (const key of wanted.keys) {
            const el = findSame(key, wanted.y, view);
            if (el) {
                focusEl(el);
                wanted = null;
                return;
            }
        }
        if (wanted.only) {
            // Esperando as fontes: se a lista de episódios foi redesenhada, o foco fica no mesmo episódio.
            if (lost && wanted.back) {
                const same = findSame(wanted.back, lastRect ? lastRect.top + window.scrollY : 0, view);
                if (same) { same.focus({ preventScroll: true }); autoFocused = same; }
            }
            return;
        }
        // Fileiras carregam fora de ordem: enquanto a pessoa não mexer, o foco fica no primeiro item da tela.
        // O botão "Gêneros" fica acima das capas, mas o foco começa na primeira capa.
        let first = null;
        for (const el of all(view)) if (!el.closest('.browse-head') && usable(el)) { first = el; break; }
        first = first || firstUsable(view);
        if (first && first !== autoFocused) {
            focusEl(first);
            autoFocused = first;
        }
    }

    // A tela foi redesenhada e o item com foco sumiu: põe o foco no mesmo item (ou no mais próximo).
    function recoverFocus() {
        const act = document.activeElement;
        if (act && act !== document.body && act.isConnected) return;
        if (!lastFocused || lastFocused.isConnected) return;
        const key = keyOf(lastFocused);
        const same = key && lastRect && findSame(key, lastRect.top + window.scrollY, scope());
        if (same) { same.focus({ preventScroll: true }); remember(same); return; }
        if (lastRect) {
            const list = candidates();
            let el = null;
            let bestD = Infinity;
            for (const c of list) {
                const r = c.getBoundingClientRect();
                const d = Math.hypot(r.left + r.width / 2 - (lastRect.left + lastRect.width / 2), r.top + r.height / 2 - (lastRect.top + lastRect.height / 2));
                if (d < bestD) { bestD = d; el = c; }
            }
            if (el) { el.focus({ preventScroll: true }); remember(el); }
        }
    }

    let scheduled = false;
    let hadOverlay = false;
    new MutationObserver(() => {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => {
            scheduled = false;
            // Fechou a tela de código/perfis: o foco começa de novo na tela que está por baixo.
            // (A lista de gêneros não conta: ao fechar, o foco volta sozinho para o botão.)
            const overlay = scope() !== document.body && !document.querySelector('.genre-dialog[open]');
            if (hadOverlay && !overlay && routeName(currentHash) !== 'player') {
                autoFocused = document.activeElement;
                wanted = wantFor(currentHash, null);
            }
            hadOverlay = overlay;
            if (wanted) placeFocus(); // tela nova ainda montando
            else recoverFocus();
        });
    }).observe(document.body, { childList: true, subtree: true });

    // ---------- fileiras aos poucos (como a Netflix) ----------
    // O Início tem dezenas de fileiras (centenas de capas). Com todas na tela, cada aperto faz a
    // TV box recalcular a página inteira (~4x mais lento). Ficam visíveis só as primeiras; ao
    // descer, aparecem mais, sempre com algumas de folga abaixo do foco.
    const FIRST_ROWS = 6;
    const AHEAD = 3;
    const rowStyle = document.createElement('style');
    document.head.append(rowStyle);
    let shownRows = 0;
    function showRows(n, reset = false) {
        if (!reset && n <= shownRows) return;
        shownRows = n;
        rowStyle.textContent = `.is-tv #rows > :nth-child(n+${n + 1}) { display: none; }`;
    }
    showRows(FIRST_ROWS, true);
    document.addEventListener('focusin', (e) => {
        const row = e.target.closest && e.target.closest('#rows > *');
        if (!row) return;
        const idx = Array.prototype.indexOf.call(row.parentNode.children, row);
        if (idx + AHEAD >= shownRows) showRows(idx + AHEAD + 4);
    });

    // Primeira tela.
    wanted = routeName(currentHash) === 'player' ? null : wantFor(currentHash, null);
}
