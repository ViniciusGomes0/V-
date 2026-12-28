// V+ — telas e roteamento (o papel do stremio-web: só desenha o estado do store).

import { isTv } from './tv.js'; // antes de tudo: liga o modo TV (controle remoto)
import { createStore, warmBoard, availableGenres, inKind } from './store.js';
import { GENRES } from './board-layout.js';
import { streamKind, hasResource, fetchResource, supports, warmSource, CINEMETA_URL } from './addons.js';
import { esc, safeUrl, encodePayload, decodePayload, patchList, formatTime } from './util.js';
import { mountPlayer } from './player.js';
import { playable, nextVideo, pickSimilarStream, findNextEpisode } from './episodes.js';
import { t, lang, LANGS, setLang, applyStaticTranslations, formatDate } from './i18n.js';
import { displayName, requestTitles, onTitles } from './titles.js';
import { showsOnlySound } from './codecs.js';
import { requireLogin } from './auth.js';
import { chooseProfile, preloadProfiles, startLibrarySync } from './profiles.js';
import { pullAccountAddons, watchAddonChanges } from './addon-sync.js';

const store = createStore();
const view = document.getElementById('view');
const toastEl = document.getElementById('toast');

// ---------------------------------------------------------------------------
// Rotas (hash)
// ---------------------------------------------------------------------------
function parseRoute() {
    const [pathPart, queryPart = ''] = location.hash.replace(/^#/, '').split('?');
    const parts = pathPart.split('/').filter(Boolean).map(decodeURIComponent);
    const query = new URLSearchParams(queryPart);
    switch (parts[0]) {
        case 'search': return { name: 'search', query: query.get('q') || '' };
        case 'detail': return { name: 'detail', type: parts[1], id: parts[2], videoId: parts[3] };
        case 'player': return { name: 'player', payload: query.get('p') };
        case 'series': return browseRoute('series', parts[1]);
        case 'movies': return browseRoute('movie', parts[1]);
        case 'genres': return parts[1] ? browseRoute('all', parts[1]) : { name: 'board' };
        case 'library': return { name: 'library' };
        case 'addons': return { name: 'addons' };
        default: return { name: 'board' };
    }
}

/** Aba Séries/Filmes ou, com um gênero no endereço, a página dele (kind 'all' = filmes e séries juntos). */
function browseRoute(kind, genre) {
    if (GENRES.includes(genre)) return { name: 'genre', kind, genre };
    return kind === 'all' ? { name: 'board' } : { name: 'browse', kind };
}

let route = parseRoute();
let lastBoardLoad = 0;
let mounted = null; // { name, key, update(state), destroy() }

const href = {
    browse: (kind, genre) => `#/${{ series: 'series', movie: 'movies', all: 'genres' }[kind]}${genre ? '/' + encodeURIComponent(genre) : ''}`,
    detail: (type, id, videoId) => `#/detail/${encodeURIComponent(type)}/${encodeURIComponent(id)}${videoId ? '/' + encodeURIComponent(videoId) : ''}`,
    player: (payload) => `#/player?p=${encodePayload(payload)}`
};

function loadRoute() {
    const { ctx } = store.getState();
    if (!ctx.ready) return;
    if (route.name === 'board') {
        lastBoardLoad = Date.now();
        store.dispatch({ type: 'LoadBoard' });
    }
    if (route.name === 'browse') {
        lastBoardLoad = Date.now();
        store.dispatch({ type: 'LoadBrowse', kind: route.kind });
    }
    if (route.name === 'genre') store.dispatch({ type: 'LoadGenre', kind: route.kind, genre: route.genre });
    if (route.name === 'search') store.dispatch({ type: 'LoadSearch', query: route.query });
    if (route.name === 'detail') {
        const d = store.getState().detail;
        // Ao voltar do player para o mesmo título, reaproveita o que já foi carregado.
        if (!d || d.type !== route.type || d.id !== route.id) {
            store.dispatch({ type: 'LoadDetail', itemType: route.type, id: route.id, videoId: route.videoId });
        } else if (route.videoId && d.videoId !== route.videoId) {
            store.dispatch({ type: 'SelectVideo', videoId: route.videoId });
        }
    }
}

function routeKey(r) {
    if (r.name === 'browse' || r.name === 'genre') return `${r.name}:${r.kind}:${r.genre || ''}`;
    return r.name === 'player' ? `player:${r.payload}` : r.name === 'detail' ? `detail:${r.type}:${r.id}` : r.name;
}

function render() {
    const state = store.getState();
    const key = routeKey(route);
    if (!mounted || mounted.key !== key) {
        mounted?.destroy?.();
        view.innerHTML = '';
        document.body.classList.toggle('is-player', route.name === 'player');
        mounted = { key, ...screens[route.name](view, route) };
        window.scrollTo(0, 0);
    }
    mounted.update?.(state);
    const nav = route.kind ? { series: 'series', movie: 'movies', all: 'board' }[route.kind] : route.name;
    document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav));
}

window.addEventListener('hashchange', () => {
    route = parseRoute();
    render();
    loadRoute();
});

store.subscribe((state, msg, result) => {
    if (result.event === 'reload') loadRoute();
    if (result.toast) toast(result.toast);
    render();
});

function toast(text, ms = 2800) {
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => toastEl.classList.remove('show'), ms);
}

// ---------------------------------------------------------------------------
// Componentes
// ---------------------------------------------------------------------------
function posterCard(meta, library) {
    const img = safeUrl(meta.poster);
    const item = library[meta.id];
    const progress = item && item.duration && item.timeOffset ? Math.min(100, (item.timeOffset / item.duration) * 100) : 0;
    const year = meta.releaseInfo || meta.year || '';
    // Filme: clicar no pôster já começa a tocar (a melhor fonte). O nome embaixo abre os detalhes.
    const quick = meta.type === 'movie' && !isTv;
    const qp = quick ? ` data-action="quick-play" data-preview="${esc(JSON.stringify({ id: meta.id, type: meta.type, name: meta.name, poster: meta.poster }))}"` : '';
    return `
        <a class="card ${quick ? 'quick' : ''}" href="${href.detail(meta.type, meta.id)}" title="${esc(displayName(meta.id, meta.name))}"${qp}>
            <div class="poster ${meta.posterShape === 'landscape' ? 'landscape' : ''}">
                ${quick ? '<span class="play-overlay"><span class="play-circle"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></span></span>' : ''}
                ${img ? `<img loading="lazy" src="${esc(img)}" alt="">` : ''}
                <span class="poster-fallback">${esc((meta.name || '?').slice(0, 1))}</span>
                ${item?.watched ? `<span class="badge-watched" title="${esc(t('card.watched'))}">✓</span>` : ''}
                ${progress ? `<span class="progress"><i style="width:${progress}%"></i></span>` : ''}
            </div>
            <div class="card-title" data-title-id="${esc(meta.id)}" data-fallback="${esc(meta.name)}">${esc(displayName(meta.id, meta.name))}</div>
            <div class="card-sub">${esc(year)}</div>
        </a>`;
}

function catalogRow(row, library) {
    const typeLabel = { movie: t('type.movie'), series: t('type.series'), channel: t('type.channel'), tv: t('type.tv') }[row.catalog.type] || row.catalog.type;
    let body;
    if (row.status === 'loading') body = `<div class="row-scroll">${'<div class="card skeleton"><div class="poster"></div></div>'.repeat(8)}</div>`;
    else if (row.status === 'error') body = `<p class="muted small">${esc(t('row.loadFailed', { e: row.error }))}</p>`;
    else if (!row.metas.length) body = `<p class="muted small">${esc(t('row.noResults'))}</p>`;
    else body = `<div class="row-scroll">${row.metas.slice(0, isTv ? 20 : 40).map((m) => posterCard({ type: row.catalog.type, ...m }, library)).join('')}</div>`;
    return `
        <section class="row">
            <header class="row-head">
                <h2>${esc(row.title)}${row.customTitle ? '' : ` <span class="muted">· ${esc(typeLabel)}</span>`}</h2>
                <span class="addon-chip">${esc(row.addon.manifest.name)}</span>
            </header>
            ${body}
        </section>`;
}

function continueWatchingRow(library, kind) {
    const items = Object.values(library)
        .filter((i) => (i.timeOffset > 0 || i.upNext) && i.preview && (!kind || inKind(i.preview.type, kind)))
        .sort((a, b) => b.mtime - a.mtime);
    if (!items.length) return '';
    return `
        <section class="row" data-key="continue">
            <header class="row-head"><h2>${esc(t('continue.title'))}</h2></header>
            <div class="row-scroll">
                ${items.map((i) => {
                    const pct = i.duration && !i.upNext ? Math.min(100, (i.timeOffset / i.duration) * 100) : 0;
                    const ep = i.season != null && i.episode != null ? t('ep.short', { s: i.season, e: i.episode }) : '';
                    const left = i.duration && i.timeOffset ? t('continue.left', { t: formatTime(i.duration - i.timeOffset) }) : '';
                    const sub = i.upNext ? t('continue.next', { ep }) : [ep, left].filter(Boolean).join(' · ');
                    const via = i.lastSource?.addonName;
                    const img = safeUrl(i.preview.poster);
                    const detailHref = href.detail(i.preview.type, i.id, i.preview.type === 'movie' ? '' : i.videoId);
                    return `
                    <div class="card continue-card">
                        <button class="poster resume" data-action="resume" data-id="${esc(i.id)}" aria-label="${esc(t('continue.play'))}" title="${esc(via ? t('continue.playVia', { a: via }) : t('continue.play'))}">
                            ${img ? `<img loading="lazy" src="${esc(img)}" alt="">` : ''}
                            <span class="poster-fallback">${esc((i.preview.name || '?').slice(0, 1))}</span>
                            <span class="play-overlay"><span class="play-circle"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></span></span>
                            ${i.upNext ? `<span class="badge-next">${esc(t('continue.nextBadge'))}</span>` : ''}
                            ${pct ? `<span class="progress"><i style="width:${pct}%"></i></span>` : ''}
                        </button>
                        <a href="${detailHref}" class="continue-meta" title="${esc(t('continue.details'))}">
                            <div class="card-title" data-title-id="${esc(i.id)}" data-fallback="${esc(i.preview.name)}">${esc(displayName(i.id, i.preview.name))}</div>
                            <div class="card-sub">${esc(sub || t('continue.of', { a: formatTime(i.timeOffset), b: formatTime(i.duration) }))}</div>
                            ${via ? `<div class="card-sub via">${esc(t('player.via', { a: via }))}</div>` : ''}
                        </a>
                        <div class="continue-actions">
                            <a class="link-btn small" href="${detailHref}">${esc(i.preview.type === 'movie' ? t('continue.otherSource') : t('continue.episodes'))}</a>
                            <button class="link-btn small" data-action="dismiss-continue" data-id="${esc(i.id)}">${esc(t('common.remove'))}</button>
                        </div>
                    </div>`;
                }).join('')}
            </div>
        </section>`;
}

/**
 * Play do "Continuar assistindo": toca direto na fonte que a pessoa escolheu da última vez.
 * Se o item agora é o próximo episódio, pede as fontes desse episódio ao mesmo addon
 * e escolhe a mais parecida com a anterior (mesmo nome/qualidade). Sem fonte salva → página do título.
 */
/**
 * Acha uma fonte tocável para o vídeo: primeiro no addon preferido (a parecida com a anterior),
 * depois nos outros addons instalados, na ordem de instalação.
 */
async function findStream(type, videoId, preferredUrl, prevStream, serverOnline) {
    const sources = store.getState().ctx.addons.filter((a) => supports(a.manifest, 'stream', type, videoId));
    sources.sort((a, b) => (b.transportUrl === preferredUrl) - (a.transportUrl === preferredUrl));
    const results = sources.map((a) => fetchResource(a, 'stream', type, videoId)
        .then((r) => (Array.isArray(r.streams) ? r.streams : []))
        .catch(() => []));
    const pick = (i, streams) => (prevStream && sources[i].transportUrl === preferredUrl
        ? pickSimilarStream(streams, prevStream, serverOnline)
        : streams.find((s) => playable(streamKind(s), serverOnline)));
    // Respeita a ordem de preferência, mas sem ficar preso a um addon lento:
    // passados 2,5s, aceita a primeira fonte tocável de quem já respondeu.
    const done = sources.map(() => null);
    let impatient = false;
    return new Promise((resolve) => {
        let settled = false;
        const check = () => {
            if (settled) return;
            for (let i = 0; i < sources.length; i++) {
                if (done[i] === null) { if (impatient) continue; return; }
                const stream = pick(i, done[i]);
                if (stream) { settled = true; return resolve({ stream, addon: sources[i] }); }
            }
            if (done.every((x) => x !== null)) { settled = true; resolve(null); }
        };
        setTimeout(() => { impatient = true; check(); }, 2500);
        results.forEach((p, i) => p.then((streams) => { done[i] = streams; check(); }));
        check();
    });
}

async function resumeItem(id, btn) {
    const state = store.getState();
    const item = state.ctx.library[id];
    if (!item) return;
    const type = item.preview.type;
    const videoId = item.videoId || id;
    const detailHref = href.detail(type, id, type === 'movie' ? '' : videoId);
    const src = item.lastSource;
    const serverOnline = state.server.status === 'online';
    const base = { preview: item.preview, videoId, season: item.season, episode: item.episode, videoTitle: item.videoTitle, next: item.nextVideo };

    // Mesmo vídeo de onde parou, com a fonte salva: toca direto.
    if (src?.stream && src.videoId === videoId && playable(streamKind(src.stream), serverOnline)) {
        if (type !== 'movie' && !base.next) base.next = await findNextEpisode(store.getState(), type, id, videoId).catch(() => undefined);
        location.hash = href.player({ ...base, stream: src.stream, addonName: src.addonName, transportUrl: src.transportUrl });
        return;
    }
    // Próximo episódio, fonte de torrent sem servidor ou item antigo sem fonte salva:
    // procura no addon de antes e, se não tiver, nos outros.
    btn?.classList.add('loading');
    toast(src?.addonName ? t('continue.finding', { a: src.addonName }) : t('continue.findingAny'));
    try {
        const [found, next] = await Promise.all([
            findStream(type, videoId, src?.transportUrl, src?.videoId === videoId ? null : src?.stream, serverOnline),
            type !== 'movie' && !base.next ? findNextEpisode(store.getState(), type, id, videoId).catch(() => undefined) : base.next
        ]);
        if (!found) throw new Error('none');
        location.hash = href.player({ ...base, next, stream: found.stream, addonName: found.addon.manifest.name, transportUrl: found.addon.transportUrl });
    } catch (e) {
        console.warn('continuar assistindo: sem fonte', e);
        toast(t('continue.noStreamAny'));
        location.hash = detailHref;
    } finally {
        btn?.classList.remove('loading');
    }
}

/**
 * Pôster de filme: pede as fontes a todos os addons, espera um pouco pelos que demoram
 * e toca a melhor (mesma escolha do botão Assistir). Sem fonte → abre os detalhes.
 */
let quickBusy = false;
async function quickPlay(preview, card) {
    if (quickBusy) return;
    quickBusy = true;
    card.classList.add('loading');
    toast(t('play.finding'), 26000);
    const state = store.getState();
    const id = preview.id;
    const addons = state.ctx.addons.filter((a) => supports(a.manifest, 'stream', 'movie', id));
    const groups = addons.map((a) => ({ transportUrl: a.transportUrl, addonName: a.manifest.name, status: 'loading', streams: [] }));
    const d = { type: 'movie', id, meta: { id }, streams: groups };
    const serverOnline = state.server.status === 'online';
    try {
        const saved = state.ctx.library[id]?.lastSource;
        let best = saved?.stream && playable(streamKind(saved.stream), serverOnline) ? pickBestStream(d, state) : null;
        if (!best?.stream) {
            await new Promise((resolve) => {
                let left = addons.length;
                let grace = null;
                const hardStop = setTimeout(resolve, 26000); // o próprio pedido desiste antes disso
                const finish = () => { clearTimeout(hardStop); clearTimeout(grace); resolve(); };
                if (!left) finish();
                addons.forEach((a, i) => fetchResource(a, 'stream', 'movie', id)
                    .then((r) => { groups[i].streams = Array.isArray(r.streams) ? r.streams : []; })
                    .catch(() => {})
                    .finally(() => {
                        groups[i].status = 'ready';
                        if (--left === 0) return finish();
                        // já tem algo tocável: espera só mais um pouco pelos outros addons
                        if (!grace && pickBestStream(d, store.getState()).stream) grace = setTimeout(finish, 700);
                    }));
            });
            best = pickBestStream(d, store.getState());
        }
        if (!best.stream) throw new Error('none');
        toastEl.classList.remove('show');
        location.hash = href.player({ stream: best.stream, preview, videoId: id, addonName: best.addonName, transportUrl: best.transportUrl });
    } catch {
        toast(t('continue.noStreamAny'));
        location.hash = href.detail('movie', id);
    } finally {
        card.classList.remove('loading');
        quickBusy = false;
    }
}

/** Topo das telas com catálogo: título (no Início não tem) e o botão "Gêneros". */
function browseHead(kind, genre) {
    const label = { series: t('type.series'), movie: t('type.movie') }[kind];
    const title = genre
        ? `${label ? `<a class="browse-up" href="${href.browse(kind)}">${esc(label)}</a><span class="browse-sep">›</span>` : ''}<h1>${esc(t(`genre.${genre}`))}</h1>`
        : label ? `<h1>${esc(label)}</h1>` : '';
    return `<header class="browse-head">${title}<button type="button" class="btn ghost genre-btn" data-action="open-genres" data-kind="${kind}" data-genre="${esc(genre || '')}" aria-haspopup="dialog">${esc(t('genres.title'))}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5z"/></svg></button></header>`;
}
// Sem o Cinemeta não há gêneros para escolher: o botão some.
const syncGenreButton = (root, state, kind) => { root.querySelector('.genre-btn').hidden = !availableGenres(state.ctx.addons, kind).length; };

function openGenres(kind, current) {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialog genre-dialog';
    dlg.setAttribute('aria-label', t('genres.title'));
    dlg.innerHTML = `<h2>${esc(t('genres.title'))}</h2><div class="genre-list">${availableGenres(store.getState().ctx.addons, kind)
        .map((g) => `<a href="${href.browse(kind, g)}" ${g === current ? 'class="active" aria-current="page"' : ''}>${esc(t(`genre.${g}`))}</a>`).join('')}</div>`;
    // Escolheu um gênero ou clicou fora da caixa: fecha.
    dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('a')) dlg.close(); });
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
}

// Página de gênero: ao voltar de um título, a lista continua na mesma altura.
let genreScroll = { key: '', y: 0 };
// TV box fraca: cada aperto do controle percorre todas as capas da tela, então a lista tem um limite.
const GENRE_MAX = isTv ? 45 : Infinity; // 45 = 9 linhas de 5, tudo na primeira página do catálogo

function emptyAddonsHint() {
    return `<div class="empty"><p>${esc(t('empty.noAddons'))}</p><a class="btn" href="#/addons">${esc(t('empty.install'))}</a></div>`;
}

// ---------------------------------------------------------------------------
// Telas
// ---------------------------------------------------------------------------
/** Tela de fileiras: Início (kind 'all') e abas Séries e Filmes. */
function rowsScreen(root, kind, rowsOf) {
    root.innerHTML = `<div class="page">${browseHead(kind)}<div id="continue"></div><div id="rows"></div></div>`;
    const rowsEl = root.querySelector('#rows');
    const contEl = root.querySelector('#continue');
    let lastLib;
    return {
        update(state) {
            if (!state.ctx.ready) { rowsEl.innerHTML = `<p class="muted">${esc(t('loading.addons'))}</p>`; return; }
            syncGenreButton(root, state, kind);
            if (!state.ctx.addons.length) { rowsEl.innerHTML = emptyAddonsHint(); return; }
            if (lastLib !== state.ctx.library) {
                requestTitles(Object.keys(state.ctx.library));
                contEl.innerHTML = continueWatchingRow(state.ctx.library, kind === 'all' ? null : kind);
                lastLib = state.ctx.library;
                rowsEl.innerHTML = ''; // biblioteca mudou: redesenha badges
            }
            patchList(rowsEl, rowsOf(state), (r) => r.key, (r) => catalogRow(r, state.ctx.library));
        }
    };
}

const screens = {
    board: (root) => rowsScreen(root, 'all', (state) => state.board.rows),
    browse: (root, r) => rowsScreen(root, r.kind, (state) => (state.browse.kind === r.kind ? state.browse.rows : [])),

    genre(root, r) {
        root.innerHTML = `<div class="page">${browseHead(r.kind, r.genre)}<div class="grid" id="genre-grid"></div><div id="genre-end"></div></div>`;
        const grid = root.querySelector('#genre-grid');
        const end = root.querySelector('#genre-end');
        const key = routeKey(r);
        let restore = !isTv && genreScroll.key === key ? genreScroll.y : 0; // na TV quem reposiciona é o foco (tv.js)
        let last, lastLib;
        // Chegando perto do fim, já pede a próxima página.
        const observer = new IntersectionObserver((entries) => {
            const g = store.getState().genre;
            if (entries.some((e) => e.isIntersecting) && g?.status === 'ready' && g.metas.length < GENRE_MAX) store.dispatch({ type: 'LoadMoreGenre' });
        }, { rootMargin: '900px' });
        return {
            update(state) {
                if (!state.ctx.ready) { end.innerHTML = `<p class="muted">${esc(t('loading.addons'))}</p>`; return; }
                syncGenreButton(root, state, r.kind);
                const g = state.genre;
                if (!g || g.kind !== r.kind || g.genre !== r.genre || (g === last && lastLib === state.ctx.library)) return;
                if (lastLib !== state.ctx.library) grid.innerHTML = ''; // biblioteca mudou: redesenha badges
                last = g;
                lastLib = state.ctx.library;
                patchList(grid, g.metas.slice(0, GENRE_MAX), (m) => m.id, (m) => posterCard(m, state.ctx.library));
                end.innerHTML = g.status === 'loading' ? `<div class="grid genre-loading">${'<div class="card skeleton"><div class="poster"></div></div>'.repeat(g.metas.length ? 6 : 18)}</div>`
                    : g.status === 'error' ? `<p class="muted small">${esc(t('row.loadFailed', { e: g.error }))}</p><button class="btn ghost" data-action="more-genre">${esc(t('genres.more'))}</button>`
                        : g.metas.length ? '' : `<p class="muted">${esc(t('row.noResults'))}</p>`;
                observer.unobserve(end); // observar de novo avisa mesmo se o fim nunca saiu da tela
                if (g.status === 'ready' && !g.done) observer.observe(end);
                if (restore && g.metas.length) { window.scrollTo(0, restore); const y = restore; restore = 0; requestAnimationFrame(() => window.scrollTo(0, y)); }
            },
            destroy() {
                observer.disconnect();
                genreScroll = { key, y: window.scrollY };
            }
        };
    },

    search(root, r) {
        const input = document.getElementById('search-input');
        if (input.value.trim() !== r.query) input.value = r.query; // não apaga o espaço que acabou de ser digitado
        root.innerHTML = `<div class="page"><h1 class="page-title" id="search-title"></h1><div id="rows"></div></div>`;
        const rowsEl = root.querySelector('#rows');
        return {
            update(state) {
                // A tela fica montada enquanto a pessoa digita: o título acompanha a busca.
                root.querySelector('#search-title').textContent = state.search.query ? t('search.resultsFor', { q: state.search.query }) : t('search.prompt');
                if (state.ctx.ready && !state.ctx.addons.some((a) => a.manifest.catalogs.length)) { rowsEl.innerHTML = emptyAddonsHint(); return; }
                patchList(rowsEl, state.search.rows, (row) => row.key, (row) => catalogRow(row, state.ctx.library));
            }
        };
    },

    detail(root) {
        root.innerHTML = `
            <div class="detail">
                <div class="backdrop" id="backdrop"></div>
                <div class="detail-main">
                    <div id="meta"></div>
                    <div id="episodes"></div>
                </div>
                <aside class="streams" id="streams"></aside>
            </div>`;
        const els = { meta: root.querySelector('#meta'), episodes: root.querySelector('#episodes'), streams: root.querySelector('#streams'), backdrop: root.querySelector('#backdrop') };
        const last = {};
        const detailEl = root.querySelector('.detail');
        return {
            update(state) {
                const d = state.detail;
                if (!d) return;
                const libItem = state.ctx.library[d.id];
                // Lista de fontes fechada ao abrir outro título/episódio: o botão Assistir já escolhe sozinho.
                const key = `${d.id}|${d.videoId || ''}`;
                if (last.key !== key) { detailEl.classList.remove('sources-open'); last.key = key; last.play = null; }
                if (last.meta !== d.meta || last.status !== d.metaStatus || last.lib !== libItem) {
                    els.meta.innerHTML = renderMeta(d, libItem);
                    last.play = null;
                    const bg = safeUrl(d.meta?.background);
                    els.backdrop.style.backgroundImage = bg ? `url("${bg.replace(/"/g, '%22')}")` : '';
                }
                if (last.meta !== d.meta || last.season !== d.season || last.videoId !== d.videoId || last.lib !== libItem) {
                    els.episodes.innerHTML = renderEpisodes(d, libItem);
                }
                if (last.streams !== d.streams || last.server !== state.server.status || (!d.videoId && last.meta !== d.meta)) {
                    els.streams.innerHTML = renderStreams(d, state);
                }
                const slot = els.meta.querySelector('.play-slot');
                if (slot) {
                    const html = renderPlay(d, state, libItem);
                    if (html !== last.play) {
                        slot.innerHTML = html;
                        last.play = html;
                        // Página do título aberta: a fonte do botão Assistir já vai sendo aberta.
                        clearTimeout(last.warm);
                        const best = pickBestStream(d, state);
                        if (best.stream) last.warm = setTimeout(() => { if (route.name === 'detail') warmSource(best.stream); }, best.pending ? 2500 : 500);
                    }
                }
                Object.assign(last, { meta: d.meta, status: d.metaStatus, season: d.season, videoId: d.videoId, streams: d.streams, lib: libItem, server: state.server.status });
            }
        };
    },

    player(root, r) {
        let payload;
        try {
            payload = decodePayload(r.payload || '');
        } catch {
            root.innerHTML = `<div class="page"><p>${esc(t('player.invalid'))}</p><a class="btn" href="#/">${esc(t('common.back'))}</a></div>`;
            return {};
        }
        return mountPlayer(root, payload, store);
    },

    library(root) {
        root.innerHTML = `<div class="page"><h1 class="page-title">${esc(t('library.title'))}</h1><div id="lib"></div></div>`;
        const el = root.querySelector('#lib');
        return {
            update(state) {
                const items = Object.values(state.ctx.library).filter((i) => i.inLibrary && i.preview).sort((a, b) => b.mtime - a.mtime);
                el.innerHTML = items.length
                    ? `<div class="grid">${items.map((i) => posterCard(i.preview, state.ctx.library)).join('')}</div>`
                    : `<p class="muted">${esc(t('library.empty'))}</p>`;
            }
        };
    },

    addons(root) {
        root.innerHTML = `
            <div class="page narrow">
                <h1 class="page-title">${esc(t('addons.title'))}</h1>
                <form class="install" id="install-form">
                    <input id="install-url" type="url" placeholder="https://…/manifest.json" autocomplete="off" required>
                    <button class="btn" id="install-btn">${esc(t('addons.install'))}</button>
                </form>
                <p class="error" id="install-error"></p>
                <div id="addon-list"></div>
                <h2 class="section-title">${esc(t('addons.localData'))}</h2>
                <button class="btn ghost" data-action="reset-addons">${esc(t('addons.reset'))}</button>
            </div>`;
        // O servidor de streaming (torrents) não aparece mais aqui: é configuração interna,
        // o app do Windows já usa o dele sozinho (ctx.settings.serverUrl).
        root.querySelector('#install-form').addEventListener('submit', (e) => {
            e.preventDefault();
            store.dispatch({ type: 'InstallAddon', url: root.querySelector('#install-url').value });
        });
        let lastAddons;
        return {
            update(state) {
                const { installing, error } = state.addonsPage;
                root.querySelector('#install-btn').disabled = installing;
                root.querySelector('#install-btn').textContent = installing ? t('addons.installing') : t('addons.install');
                root.querySelector('#install-error').textContent = error || '';
                if (!installing && !error && lastAddons && state.ctx.addons.length > lastAddons.length) root.querySelector('#install-url').value = '';
                if (lastAddons !== state.ctx.addons) {
                    root.querySelector('#addon-list').innerHTML = state.ctx.addons.map(renderAddon).join('') || `<p class="muted">${esc(t('empty.noAddons'))}</p>`;
                    lastAddons = state.ctx.addons;
                }
            }
        };
    }
};

function renderMeta(d, libItem) {
    if (d.metaStatus === 'loading') return '<div class="meta-head"><div class="poster big skeleton"></div><div><div class="sk-line w60"></div><div class="sk-line w40"></div></div></div>';
    if (!d.meta) return `<div class="meta-head"><div><h1>${esc(d.id)}</h1><p class="muted">${esc(t('meta.none'))}</p></div></div>`;
    const m = d.meta;
    const poster = safeUrl(m.poster);
    const facts = [m.releaseInfo || m.year, m.runtime, m.imdbRating && `★ ${m.imdbRating}`].filter(Boolean);
    const genres = Array.isArray(m.genres) ? m.genres : Array.isArray(m.genre) ? m.genre : [];
    const people = (label, list) => Array.isArray(list) && list.length ? `<p class="small"><span class="muted">${label}:</span> ${esc(list.slice(0, 5).join(', '))}</p>` : '';
    const preview = { id: m.id || d.id, type: m.type || d.type, name: m.name, poster: m.poster };
    return `
        <div class="meta-head">
            <div class="poster big">${poster ? `<img src="${esc(poster)}" alt="">` : ''}<span class="poster-fallback">${esc((m.name || '?')[0])}</span></div>
            <div class="meta-info">
                <h1 data-title-id="${esc(m.id || d.id)}" data-fallback="${esc(m.name)}">${esc(displayName(m.id || d.id, m.name))}</h1>
                <p class="facts">${facts.map(esc).join(' · ')}</p>
                ${genres.length ? `<p class="genres">${genres.map((g) => `<span>${esc(g)}</span>`).join('')}</p>` : ''}
                <p class="desc">${esc(m.description || '')}</p>
                ${people(esc(t('meta.director')), m.director)}${people(esc(t('meta.cast')), m.cast)}
                <div class="actions">
                    <span class="play-slot"></span>
                    <button class="btn ghost" data-action="toggle-library" data-preview="${esc(JSON.stringify(preview))}">
                        ${esc(libItem?.inLibrary ? t('meta.inLibrary') : t('meta.addLibrary'))}
                    </button>
                    <button class="btn ghost" data-action="toggle-sources">${esc(t('play.otherSources'))}</button>
                </div>
                <p class="muted small">${esc(t('meta.source', { a: d.metaAddon || '' }))}</p>
            </div>
        </div>`;
}

function renderEpisodes(d, libItem) {
    const videos = Array.isArray(d.meta?.videos) ? d.meta.videos : [];
    if (!videos.length) return '';
    const seasons = [...new Set(videos.map((v) => v.season).filter((s) => s !== undefined))].sort((a, b) => (a || 99) - (b || 99));
    const list = videos
        .filter((v) => seasons.length === 0 || v.season === d.season)
        .sort((a, b) => (a.episode ?? 0) - (b.episode ?? 0) || String(a.released).localeCompare(String(b.released)));
    const watched = libItem?.watchedVideos || {};
    return `
        <section class="episodes">
            <header class="row-head">
                <h2>${esc(t('episodes.title'))}</h2>
                ${seasons.length > 1 ? `<select data-action="select-season">${seasons.map((s) => `<option value="${esc(s)}" ${s === d.season ? 'selected' : ''}>${esc(s === 0 ? t('episodes.specials') : t('episodes.season', { n: s }))}</option>`).join('')}</select>` : ''}
            </header>
            <ol class="ep-list">
                ${list.map((v) => {
                    const thumb = safeUrl(v.thumbnail);
                    const released = v.released ? new Date(v.released) : null;
                    const future = released && released > new Date();
                    return `
                    <li>
                        <a class="ep ${v.id === d.videoId ? 'active' : ''} ${future ? 'future' : ''}" href="${href.detail(d.type, d.id, v.id)}">
                            <div class="ep-thumb">${thumb ? `<img loading="lazy" src="${esc(thumb)}" alt="">` : ''}</div>
                            <div class="ep-text">
                                <strong>${v.episode != null ? esc(v.episode) + '. ' : ''}${esc(v.name || v.title || v.id)}</strong>
                                <span class="muted small">${released ? esc(formatDate(released)) : ''}${watched[v.id] ? esc(t('episodes.watched')) : ''}</span>
                            </div>
                        </a>
                    </li>`;
                }).join('')}
            </ol>
        </section>`;
}

// Fonte que provavelmente toca só o som aqui (HEVC/x265, 10 bits, 4K… num navegador que não
// mostra isso, ou que já deu tela preta neste aparelho).
const soundOnly = showsOnlySound;
/** Põe por último o que provavelmente fica só no som; na TV também some com o que não toca. */
function tvOrder(list, serverOnline) {
    const ok = isTv ? list.filter((s) => playable(streamKind(s), serverOnline)) : list;
    return [...ok.filter((s) => !soundOnly(s, serverOnline)), ...ok.filter((s) => soundOnly(s, serverOnline))];
}

const KIND_LABEL = { url: 'HTTP', youtube: 'YouTube', torrent: 'Torrent', magnet: 'Magnet', frame: 'Embed', external: t('kind.external'), archive: t('kind.archive'), nzb: 'Usenet', unknown: '?' };

/** Dados comuns para abrir o player num stream desta página. */
function playContext(d) {
    const meta = d.meta || {};
    const video = (meta.videos || []).find((v) => v.id === d.videoId);
    const preview = { id: meta.id || d.id, type: meta.type || d.type, name: meta.name || d.id, poster: meta.poster };
    const nv = video && nextVideo(meta.videos, video);
    const next = nv ? { videoId: nv.id, season: nv.season, episode: nv.episode, title: nv.name || nv.title } : undefined;
    const payload = (stream, addonName, transportUrl) => ({ stream, preview, videoId: d.videoId, season: video?.season, episode: video?.episode, addonName, transportUrl, videoTitle: video?.name || video?.title, next });
    return { video, preview, next, payload };
}

// --- Escolha automática da fonte (botão Assistir, estilo Netflix) ---
const streamText = (s) => `${s.name || ''} ${s.title || ''} ${s.description || ''} ${s.behaviorHints?.filename || ''}`.toLowerCase();
const audioOf = (s) => { const x = streamText(s); return /dual|multi/.test(x) ? 'dual' : /dublad|dubbed|\bdub\b|pt-?br|\bbr\b/.test(x) ? 'dub' : /legendad|subbed|\bleg\b/.test(x) ? 'leg' : ''; };
function streamScore(s, prefAudio, serverOnline) {
    const kind = streamKind(s);
    const x = streamText(s);
    let n = { url: 40, torrent: 15, youtube: 10, frame: 2, external: -50 }[kind] ?? -100; // link direto começa mais rápido
    if (!s.behaviorHints?.notWebReady) n += 10;
    // 1080p é o equilíbrio: 4K é arquivo enorme (demora a começar) e quase sempre HEVC
    n += /2160p|\b4k\b|uhd/.test(x) ? -6 : /1080p/.test(x) ? 9 : /720p/.test(x) ? 7 : /480p|\bsd\b/.test(x) ? 2 : 5;
    if (/hevc|x\.?265|h\.?265|10.?bit|\bav1\b/.test(x)) n -= 4; // mais pesado de decodificar
    if (soundOnly(s, serverOnline)) n -= 60; // tela preta: só se não houver mais nada
    const a = audioOf(s);
    if (prefAudio && a === prefAudio) n += 8;
    else if (!prefAudio && lang.startsWith('pt') && (a === 'dub' || a === 'dual')) n += 6;
    return n;
}
/**
 * Melhor fonte tocável já carregada: a da última vez neste vídeo; senão a de maior nota,
 * com o addon usado da última vez na frente. `pending` = ainda há addon respondendo.
 */
function pickBestStream(d, state) {
    const serverOnline = state.server.status === 'online';
    const lastSrc = state.ctx.library[d.meta?.id || d.id]?.lastSource;
    const pending = d.streams.some((g) => g.status === 'loading');
    if (lastSrc?.stream && (d.type === 'movie' || lastSrc.videoId === d.videoId) && playable(streamKind(lastSrc.stream), serverOnline) && !soundOnly(lastSrc.stream, serverOnline)) {
        return { stream: lastSrc.stream, addonName: lastSrc.addonName, transportUrl: lastSrc.transportUrl, pending: false };
    }
    const prefAudio = lastSrc?.stream ? audioOf(lastSrc.stream) : '';
    let best = null;
    d.streams.forEach((g, gi) => {
        if (g.status !== 'ready' && !Array.isArray(g.streams)) return;
        (g.streams || []).forEach((s, i) => {
            if (!playable(streamKind(s), serverOnline) || streamKind(s) === 'external') return;
            // ordem do addon também conta um pouco (addons já mandam as melhores primeiro)
            const n = streamScore(s, prefAudio, serverOnline) + (g.transportUrl === lastSrc?.transportUrl ? 12 : 0) - Math.min(i, 10) * 0.3 - gi * 0.5;
            if (!best || n > best.n) best = { n, stream: s, addonName: g.addonName, transportUrl: g.transportUrl };
        });
    });
    return best ? { ...best, pending } : { pending };
}

function renderPlay(d, state, libItem) {
    if (!d.meta || !d.videoId) return '';
    const best = pickBestStream(d, state);
    if (!best.stream) {
        return best.pending
            ? `<button class="btn play-main" disabled><span class="spinner"></span>${esc(t('play.finding'))}</button>`
            : d.streams.some((g) => g.status === 'error') // o addon falhou: não é "não tem", dá para tentar de novo
                ? `<button class="btn play-main" data-action="retry-streams">${esc(t('play.retry'))}</button>`
                : `<button class="btn play-main" disabled>${esc(t('play.none'))}</button>`;
    }
    const { payload } = playContext(d);
    const resumeAt = libItem && (d.type === 'movie' || libItem.videoId === d.videoId) && libItem.timeOffset > 30 && libItem.duration - libItem.timeOffset > 60 ? libItem.timeOffset : 0;
    const label = resumeAt ? t('play.resume', { t: formatTime(resumeAt) }) : t('play.watch');
    return `<a class="btn play-main" href="${href.player(payload(best.stream, best.addonName, best.transportUrl))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>${esc(label)}</a>`;
}

function renderStreams(d, state) {
    if (!d.videoId) {
        return `<h2>${esc(t('streams.title'))}</h2><p class="muted small">${esc(d.meta?.videos?.length ? t('streams.pickEpisode') : t('common.loading'))}</p>`;
    }
    if (!d.streams.length) return `<h2>${esc(t('streams.title'))}</h2><p class="muted small">${esc(t('streams.none'))}</p>`;
    const serverOnline = state.server.status === 'online';
    const meta = d.meta || {};
    const video = (meta.videos || []).find((v) => v.id === d.videoId);
    const preview = { id: meta.id || d.id, type: meta.type || d.type, name: meta.name || d.id, poster: meta.poster };
    const nv = video && nextVideo(meta.videos, video);
    const next = nv ? { videoId: nv.id, season: nv.season, episode: nv.episode, title: nv.name || nv.title } : undefined;
    // Addon usado da última vez neste título vem primeiro.
    const lastSrc = state.ctx.library[preview.id]?.lastSource;
    const lastUrl = lastSrc?.transportUrl;
    const saved = ''; // a fonte de antes agora é o próprio botão Assistir
    const ordered = lastUrl ? [...d.streams].sort((a, b) => (b.transportUrl === lastUrl) - (a.transportUrl === lastUrl)) : d.streams;
    const groups = ordered.map((g) => {
        let body;
        if (g.status === 'loading') body = '<div class="sk-line w80"></div><div class="sk-line w60"></div>';
        else if (g.status === 'error') body = `<p class="muted small">${esc(t('streams.error', { e: g.error }))}</p>`;
        else if (!tvOrder(g.streams, serverOnline).length) body = `<p class="muted small">${esc(t('streams.empty'))}</p>`;
        else body = tvOrder(g.streams, serverOnline).map((s) => {
            const kind = streamKind(s);
            const ok = playable(kind, serverOnline);
            const title = s.title || s.description || '';
            const payload = { stream: s, preview, videoId: d.videoId, season: video?.season, episode: video?.episode, addonName: g.addonName, transportUrl: g.transportUrl, videoTitle: video?.name || video?.title, next };
            const tag = ok ? 'a' : 'div';
            const attrs = ok ? `href="${href.player(payload)}"` : `title="${esc(kind === 'torrent' ? t('streams.needsServer') : t('streams.unsupported'))}"`;
            return `
                <${tag} class="stream ${ok ? '' : 'disabled'}" ${attrs}>
                    <span class="stream-name">${esc(s.name || g.addonName)}</span>
                    <span class="stream-desc">${esc(title).replace(/\n/g, '<br>')}</span>
                    <span class="kind kind-${kind}">${KIND_LABEL[kind]}</span>${soundOnly(s, serverOnline) ? `<span class="tv-heavy">${esc(t('streams.tvHeavy'))}</span>` : ''}
                </${tag}>`;
        }).join('');
        const last = g.transportUrl === lastUrl ? ` <span class="last-used">${esc(t('streams.lastUsed'))}</span>` : '';
        return `<div class="stream-group"><h3>${esc(g.addonName)}${last}</h3>${body}</div>`;
    }).join('');
    return `<h2>${esc(t('streams.title'))}${video ? ` <span class="muted">· ${esc(t('ep.tiny', { s: video.season, e: video.episode }))}</span>` : ''}</h2>${saved}${groups}`;
}

function renderAddon(addon) {
    const m = addon.manifest;
    const logo = safeUrl(m.logo);
    const resources = m.resources.map((r) => (typeof r === 'string' ? r : r.name));
    if (m.catalogs.length && !resources.includes('catalog')) resources.unshift('catalog');
    const isCore = addon.transportUrl === CINEMETA_URL;
    return `
        <article class="addon">
            <div class="addon-logo">${logo ? `<img src="${esc(logo)}" alt="">` : ''}<span>${esc(m.name[0])}</span></div>
            <div class="addon-info">
                <h3>${esc(m.name)} <span class="muted small">v${esc(m.version)}</span></h3>
                <p class="small">${esc(m.description || '')}</p>
                <p class="tags">${m.types.map((t) => `<span>${esc(t)}</span>`).join('')}${resources.map((r) => `<span class="res">${esc(r)}</span>`).join('')}</p>
                <code class="small">${esc(addon.transportUrl)}</code>
            </div>
            <button class="btn ghost small" data-action="uninstall" data-url="${esc(addon.transportUrl)}" ${isCore ? `title="${esc(t('addons.cinemetaWarn'))}"` : ''}>${esc(t('common.remove'))}</button>
        </article>`;
}

// ---------------------------------------------------------------------------
// Eventos globais (delegação)
// ---------------------------------------------------------------------------
// Passou o mouse no pôster de filme: já pede as fontes (ficam em cache), então o clique
// costuma achar tudo pronto em vez de esperar os addons.
let prefetchTimer = null;
document.addEventListener('pointerover', (e) => {
    const el = e.target.closest?.('[data-action="quick-play"]');
    if (!el || el.dataset.prefetched) return;
    clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(() => {
        el.dataset.prefetched = '1';
        try {
            const { id } = JSON.parse(el.dataset.preview);
            const addons = store.getState().ctx.addons.filter((a) => supports(a.manifest, 'stream', 'movie', id));
            const groups = addons.map((a) => ({ transportUrl: a.transportUrl, addonName: a.manifest.name, status: 'loading', streams: [] }));
            Promise.all(addons.map((a, i) => fetchResource(a, 'stream', 'movie', id)
                .then((r) => { groups[i] = { ...groups[i], status: 'ready', streams: Array.isArray(r.streams) ? r.streams : [] }; })
                .catch(() => {})))
                // Continua com o mouse no pôster: também já abre a fonte (a mesma que o clique escolheria).
                .then(() => { if (el.matches(':hover')) warmSource(pickBestStream({ type: 'movie', id, meta: { id }, streams: groups }, store.getState()).stream); });
        } catch { /* ignora */ }
    }, 250);
});
document.addEventListener('pointerout', (e) => {
    const el = e.target.closest?.('[data-action="quick-play"]');
    if (el && !el.contains(e.relatedTarget)) clearTimeout(prefetchTimer);
});

document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el || el.tagName === 'SELECT') return;
    const action = el.dataset.action;
    // Só o pôster toca; o nome/ano embaixo (e Ctrl/clique do meio) continuam abrindo os detalhes.
    if (action === 'quick-play') {
        if (!e.target.closest('.poster') || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        quickPlay(JSON.parse(el.dataset.preview), el);
        return;
    }
    if (action === 'toggle-library') store.dispatch({ type: 'ToggleLibrary', preview: JSON.parse(el.dataset.preview) });
    if (action === 'uninstall') {
        const addon = store.getState().ctx.addons.find((a) => a.transportUrl === el.dataset.url);
        if (addon && confirm(t('addons.confirmRemove', { name: addon.manifest.name }))) store.dispatch({ type: 'UninstallAddon', transportUrl: el.dataset.url });
    }
    if (action === 'reset-addons' && confirm(t('addons.confirmReset'))) store.dispatch({ type: 'ResetAddons' });
    if (action === 'open-genres') openGenres(el.dataset.kind, el.dataset.genre);
    if (action === 'more-genre') store.dispatch({ type: 'LoadMoreGenre' });
    if (action === 'retry-streams') {
        const d = store.getState().detail;
        if (d?.videoId) store.dispatch({ type: 'SelectVideo', videoId: d.videoId });
    }
    if (action === 'dismiss-continue') store.dispatch({ type: 'DismissContinue', id: el.dataset.id });
    if (action === 'resume' && !el.classList.contains('loading')) resumeItem(el.dataset.id, el);
    if (action === 'toggle-sources') {
        const detail = el.closest('.detail');
        const open = detail?.classList.toggle('sources-open');
        el.textContent = t(open ? 'play.hideSources' : 'play.otherSources');
        if (open) detail.querySelector('#streams')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
});

// Imagem que não carregou (capa, logo, miniatura): some e deixa a letra de fundo aparecer.
// Fica aqui, e não em onerror="..." no HTML, para a Content-Security-Policy poder bloquear scripts inline.
document.addEventListener('error', (e) => {
    if (e.target instanceof HTMLImageElement) e.target.remove();
}, true);

document.addEventListener('change', (e) => {
    if (e.target.dataset.action === 'select-season') store.dispatch({ type: 'SelectSeason', season: Number(e.target.value) });
});

// Busca enquanto digita (vale também para o teclado da TV): os resultados aparecem sem dar Enter.
const searchInput = document.getElementById('search-input');
let searchTimer = null;
function goSearch() {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    const onSearch = route.name === 'search';
    // Com 1 letra ainda não busca; campo apagado só limpa a tela de resultados.
    if (q.length < 2 && !(onSearch && !q)) return;
    const hash = `#/search?q=${encodeURIComponent(q)}`;
    // Cada letra troca o endereço no lugar: "Voltar" sai da busca de uma vez.
    if (onSearch) location.replace(hash);
    else location.hash = hash;
}
searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(goSearch, 350);
});
// Saiu da tela antes de a espera acabar (clicou num filme): não puxa a pessoa de volta.
window.addEventListener('hashchange', () => clearTimeout(searchTimer));
document.getElementById('search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    goSearch();
});

// ---------------------------------------------------------------------------
// "Instale nosso app" — escolhe o que fazer em cada aparelho:
//   • dentro do VPlus.exe ou do app já instalado no celular: botão some
//   • Windows (navegador): baixa o VPlus.exe
//   • Android/Chrome e outros: instalação nativa do PWA (beforeinstallprompt)
//   • iPhone/iPad: instruções "Compartilhar → Adicionar à Tela de Início"
// ---------------------------------------------------------------------------
const ua = navigator.userAgent;
const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(ua);
const isMobile = isIOS || isAndroid || /Mobi/.test(ua);
const isWindowsDesktop = /Windows/.test(ua) && !isMobile;
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// O Chrome dispara este evento cedo: guardamos para usar quando a pessoa clicar.
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
});
window.addEventListener('appinstalled', () => {
    deferredInstall = null;
    document.getElementById('install-app').hidden = true;
    toast(t('install.done'));
});

function showInstallHelp(kind) {
    const dialog = document.getElementById('install-dialog');
    dialog.querySelectorAll('[data-install]').forEach((s) => (s.hidden = s.dataset.install !== kind));
    dialog.showModal();
}

(async function setupInstallButton() {
    const btn = document.getElementById('install-app');
    let info = null;
    try {
        info = await (await fetch('/app-info.json', { cache: 'no-store' })).json();
    } catch { /* servidor sem essa rota */ }
    if (info?.dlna) document.body.classList.add('has-dlna'); // servidor local pode enviar para TV
    if (info?.bridge) document.body.classList.add('has-bridge'); // servidor local lê a fonte por nós (/src/*)
    if (info?.transcode) document.body.classList.add('has-transcode'); // servidor local converte HEVC/4K para tocar aqui
    if (info?.desktop) {
        document.body.classList.add('is-desktop');
        const beat = () => fetch('/heartbeat', { cache: 'no-store' }).catch(() => {});
        beat();
        setInterval(beat, 20000);
        // Avisa o app que a janela está saindo (fechada ou recarregando).
        window.addEventListener('pagehide', () => navigator.sendBeacon('/bye'));
        watchForUpdates();
        return;
    }

    // Site (e PWA): service worker para poder instalar e abrir mesmo sem internet.
    // Não roda dentro do VPlus.exe, que tem o próprio atualizador.
    if ('serviceWorker' in navigator && window.isSecureContext) {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
    if (isStandalone() || isTv) return; // já está aberto como app instalado (ou numa TV)

    btn.hidden = false;
    // installerUrl vem de app-info.json: "/download/VPlus.exe" no servidor local ou o link do GitHub Releases.
    const installerUrl = info?.installerUrl ? safeUrl(new URL(info.installerUrl, location.href)) : '';
    if (isWindowsDesktop && installerUrl) btn.href = installerUrl;
    else btn.setAttribute('href', '#');

    btn.addEventListener('click', async (e) => {
        if (isWindowsDesktop) {
            if (!installerUrl) {
                e.preventDefault();
                toast(t('install.unavailable'));
                return;
            }
            showInstallHelp('windows'); // o download segue pelo link
            return;
        }
        e.preventDefault();
        if (deferredInstall) {
            deferredInstall.prompt();
            const { outcome } = await deferredInstall.userChoice;
            deferredInstall = null;
            if (outcome === 'accepted') btn.hidden = true;
            return;
        }
        showInstallHelp(isIOS ? 'ios' : 'android');
    });
})();

// ---------------------------------------------------------------------------
// App instalado: o processo baixa atualizações em segundo plano; aqui só
// mostramos o aviso "Reinicie para atualizar" quando estiver tudo pronto.
// ---------------------------------------------------------------------------
function watchForUpdates() {
    const banner = document.getElementById('update-banner');
    const text = banner.querySelector('.update-text');
    const button = banner.querySelector('button');
    let dismissedFor = null;

    function show(s) {
            const key = `${s.app?.version || ''}|${s.web?.commit || ''}`;
            if (!s.ready || key === dismissedFor) return;
            text.textContent = s.app ? t('update.appReady', { v: s.app.version }) : t('update.ready');
            banner.dataset.key = key;
            banner.hidden = false;
    }

    async function poll() {
        try {
            show(await (await fetch('/update/status', { cache: 'no-store' })).json());
        } catch { /* servidor reiniciando */ }
    }

    // Aviso na hora: o app empurra o estado assim que uma atualização fica pronta.
    if ('EventSource' in window) {
        const events = new EventSource('/update/events');
        events.onmessage = (e) => { try { show(JSON.parse(e.data)); } catch { /* mensagem incompleta */ } };
    }
    // Ao voltar para a janela, pede para o app procurar novidades (ele limita a cada 2 min).
    const recheck = () => {
        if (document.visibilityState !== 'visible') return;
        fetch('/update/check', { method: 'POST' }).catch(() => {});
        poll();
    };
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);

    button.addEventListener('click', async () => {
        button.disabled = true;
        button.textContent = t('update.restarting');
        try {
            const r = await (await fetch('/update/apply', { method: 'POST' })).json();
            if (r.action === 'reload') location.reload();
            if (r.action === 'restart') {
                // O processo troca o .exe e reabre; esta janela espera a versão nova responder.
                await new Promise((res) => setTimeout(res, 2500));
                for (let i = 0; i < 60; i++) {
                    try {
                        const info = await (await fetch('/app-info.json', { cache: 'no-store' })).json();
                        if (info.desktop) return location.reload();
                    } catch { /* ainda reiniciando */ }
                    await new Promise((res) => setTimeout(res, 1000));
                }
                toast(t('update.notBack'));
            }
        } catch {
            button.disabled = false;
            button.textContent = t('update.restart');
            toast(t('update.failed'));
        }
    });
    banner.querySelector('.update-later').addEventListener('click', () => {
        dismissedFor = banner.dataset.key;
        banner.hidden = true;
    });

    poll();
    setInterval(poll, 60 * 1000);
}

// ---------------------------------------------------------------------------
// Idioma: seletor no topo e nomes traduzidos que chegam do Wikidata.
// ---------------------------------------------------------------------------
applyStaticTranslations();
const langSelect = document.getElementById('lang-select');
langSelect.innerHTML = LANGS.map((l) => `<option value="${l.code}" ${l.code === lang ? 'selected' : ''}>${esc(l.short)} · ${esc(l.label)}</option>`).join('');
langSelect.addEventListener('change', () => setLang(langSelect.value));

// Quando chegam traduções, troca os nomes já na tela sem redesenhar (mantém a rolagem).
onTitles((ids) => {
    const set = new Set(ids);
    document.querySelectorAll('[data-title-id]').forEach((el) => {
        if (set.has(el.dataset.titleId)) {
            const name = displayName(el.dataset.titleId, el.dataset.fallback);
            el.textContent = name;
            el.closest('.card')?.setAttribute('title', name);
        }
    });
});

// Exposto para depuração no console (como getDebugState do core-web).
window.vplus = { store, hasResource };

// Nada do app roda antes de a pessoa entrar com o código de acesso (veja auth.js).
// Função async em vez de "await" solto no módulo: TV box com navegador antigo (Chrome < 89) não entende o solto.
(async () => {
    const splashDone = window.vplusSplash ? window.vplusSplash.done : Promise.resolve();
    warmBoard().catch(() => {}); // a abertura está tocando: os addons já vão respondendo
    await requireLogin();
    preloadProfiles();
    // Addons são da conta: o que foi configurado em outro aparelho já vale aqui (veja addon-sync.js).
    await pullAccountAddons(store);
    watchAddonChanges(store);
    // Depois do código, "Quem está assistindo?": cada perfil tem a sua biblioteca (veja profiles.js).
    const choosing = chooseProfile();
    // O Início já se monta por baixo da tela de perfis (só depois da abertura, para a animação não
    // engasgar na TV box). Outras telas esperam o perfil: um filme não pode começar a tocar escondido.
    let started = false;
    const startApp = () => {
        if (started) return;
        started = true;
        store.dispatch({ type: 'Init' });
    };
    splashDone.then(() => { if (route.name === 'board') startApp(); });
    const profile = await choosing;
    startLibrarySync(profile, store);

    render();
    startApp();
    document.documentElement.classList.add('app-ready'); // libera a abertura, se ainda estiver na tela
    startAutoRefresh();
})();

// ---------------------------------------------------------------------------
// Atualização automática: o app pode ficar aberto dias (PC, TV, celular em segundo
// plano). De tempos em tempos o Início busca de novo os catálogos (lançamentos,
// "nos cinemas", em alta) e os manifests dos addons — sem a pessoa fazer nada.
// ---------------------------------------------------------------------------
function startAutoRefresh() {
    const BOARD_EVERY_MS = 30 * 60 * 1000;      // linhas do Início
    const ADDONS_EVERY_MS = 6 * 60 * 60 * 1000; // manifests (ex.: o Cinemeta passar a oferecer o ano novo)
    let lastAddonsLoad = Date.now();
    const tick = () => {
        if (document.visibilityState !== 'visible' || !store.getState().ctx.ready) return;
        if (Date.now() - lastAddonsLoad > ADDONS_EVERY_MS) {
            lastAddonsLoad = Date.now();
            store.dispatch({ type: 'Init' }); // termina em Reload → recarrega a tela atual
            return;
        }
        if ((route.name === 'board' || route.name === 'browse') && Date.now() - lastBoardLoad > BOARD_EVERY_MS) loadRoute();
    };
    setInterval(tick, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', tick); // voltou para o app depois de um tempo
}
