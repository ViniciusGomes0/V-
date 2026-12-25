// Runtime no estilo do stremio-core: Msg → update(state) → { state, effects }.
// Effects são funções assíncronas que, ao terminar, despacham novas Msgs
// (o equivalente a Msg::Internal no core). A UI só lê o estado.

import {
    DEFAULT_ADDON_URLS, onlyDefaults, fetchManifest, fetchResource, normalizeTransportUrl,
    supports, boardCatalogs, searchCatalogs, requiredExtraDefaults
} from './addons.js';
import { BOARD_LAYOUT, CINEMETA_ID, GENRES, LEADING_ROWS, browseLayout } from './board-layout.js';
import { t } from './i18n.js';
import { requestTitles, searchLocalized, titlesEnabled } from './titles.js';
import { loadInTheaters, recentMovies } from './releases.js';

const STORAGE = {
    addons: 'vplus.addons',
    settings: 'vplus.settings'
};
export const WATCHED_THRESHOLD = 0.7; // mesmo coeficiente do core

const load = (key, fallback) => {
    try {
        const v = JSON.parse(localStorage.getItem(key));
        return v ?? fallback;
    } catch {
        return fallback;
    }
};
const save = (key, value) => localStorage.setItem(key, JSON.stringify(value));

// A biblioteca (e o "Continuar assistindo") é de cada perfil: profiles.js define onde ela
// é guardada neste aparelho e recebe cada item alterado para mandar ao servidor.
let libraryKey = null;
let onLibraryItem = () => {};
export function bindLibrary(key, onItem) {
    libraryKey = key;
    onLibraryItem = onItem || (() => {});
}

const initialState = () => ({
    ctx: {
        addons: load(STORAGE.addons, []), // [{ transportUrl, manifest }]
        library: {}, // { [metaId]: LibraryItem } — chega com SetLibrary quando o perfil é escolhido
        settings: { serverUrl: 'http://127.0.0.1:11470', ...load(STORAGE.settings, {}) },
        ready: false
    },
    server: { status: 'unknown' }, // unknown | checking | online | offline
    board: { rows: [] },
    browse: { kind: null, rows: [] }, // abas Séries e Filmes
    genre: null, // página de um gênero: { kind, genre, metas, page, status, done }
    search: { query: '', rows: [] },
    detail: null,
    addonsPage: { installing: false, error: null }
});

let reqCounter = 0;
const nextReq = () => ++reqCounter;

// Nomes dos catálogos do Cinemeta no idioma escolhido (quando aparecem fora do layout do Início).
const CATALOG_TITLES = { Popular: 'row.popular', New: 'row.new', Featured: 'row.featured' };

function catalogRows(pairs, extra) {
    return pairs.map(({ addon, catalog, extra: own = {}, title, load }) => ({
        key: `${addon.transportUrl}|${catalog.type}|${catalog.id}|${Object.entries(own).map(([k, v]) => `${k}=${v}`).join(',')}`,
        addon,
        catalog,
        extra: { ...own, ...extra },
        customTitle: !!title,
        title: title || [CATALOG_TITLES[catalog.name] ? t(CATALOG_TITLES[catalog.name]) : catalog.name || catalog.id, ...Object.values(own)].join(' '),
        status: 'loading',
        metas: [],
        load
    }));
}

const sameIds = (a, b) => a.length === b.length && a.every((m, i) => m.id === b[i]?.id);

/** Recarregando: linhas já prontas continuam na tela enquanto a versão nova chega — nada pisca. */
function keepReady(oldRows, rows) {
    const old = new Map(oldRows.map((r) => [r.key, r]));
    return rows.map((r) => {
        const prev = old.get(r.key);
        return prev?.status === 'ready' && prev.title === r.title ? { ...r, status: 'ready', metas: prev.metas } : r;
    });
}

/** Linhas de uma lista de board-layout.js que o Cinemeta instalado consegue responder. */
function curatedPairs(cinemeta, layout) {
    return layout.flatMap((entry) => {
        const catalog = cinemeta.manifest.catalogs.find((c) => c.type === entry.type && c.id === entry.catalog);
        if (!catalog) return [];
        const defaults = requiredExtraDefaults(catalog, entry.extra);
        if (!defaults) return [];
        const extra = { ...defaults, ...entry.extra };
        const title = t(entry.title, { year: extra.genre || '' }).trim();
        return [{ addon: cinemeta, catalog, extra, title }];
    });
}

// Primeira linha: o que acabou de estrear e já tem fonte (calculada ao vivo, veja releases.js).
const inTheatersPair = (cinemeta, addons) => ({
    addon: cinemeta,
    catalog: { type: 'movie', id: 'in-theaters' },
    title: t('row.inTheaters'),
    load: () => loadInTheaters(cinemeta, addons)
});

/** O tipo pertence à aba? Anime (addons brasileiros usam esse tipo) entra em Séries. */
export const inKind = (type, kind) => type === kind || (kind === 'series' && type === 'anime');

/** Gêneros que o Cinemeta oferece para 'movie', 'series' ou 'all' (os dois), na ordem de GENRES. */
export function availableGenres(addons, kind) {
    const cinemeta = addons.find((a) => a.manifest?.id === CINEMETA_ID);
    const offered = new Set((cinemeta?.manifest.catalogs || [])
        .filter((c) => c.id === 'top' && (kind === 'all' || c.type === kind))
        .flatMap((c) => c.extra?.find((e) => e.name === 'genre')?.options || c.genres || []));
    return GENRES.filter((g) => offered.has(g));
}

/** Linhas das abas Séries e Filmes: destaques, catálogos dos outros addons e uma por gênero. */
function browsePairs(addons, kind) {
    const cinemeta = addons.find((a) => a.manifest.id === CINEMETA_ID);
    const others = boardCatalogs(addons.filter((a) => a !== cinemeta)).filter((p) => inKind(p.catalog.type, kind));
    if (!cinemeta) return others;
    const genres = availableGenres(addons, kind);
    const rows = curatedPairs(cinemeta, browseLayout(kind).filter((e) => !e.extra?.genre || genres.includes(e.extra.genre)));
    const lead = rows.filter((r) => r.catalog.id !== 'top' || !r.extra.genre);
    return [...(kind === 'movie' ? [inTheatersPair(cinemeta, addons)] : []), ...lead, ...others, ...rows.filter((r) => !lead.includes(r))];
}

const GENRE_PAGE = 50; // o Cinemeta devolve 50 títulos por vez
/** Próxima página de um gênero. "all" intercala filmes e séries. */
function genreEffect(addons, { kind, genre, page, reqId }) {
    return async (dispatch) => {
        const cinemeta = addons.find((a) => a.manifest.id === CINEMETA_ID);
        const types = kind === 'all' ? ['movie', 'series'] : [kind];
        let error = null;
        const extra = page ? { genre, skip: page * GENRE_PAGE } : { genre };
        const lists = cinemeta ? await Promise.all(types.map((type) => fetchResource(cinemeta, 'catalog', type, 'top', extra)
            .then((r) => (Array.isArray(r.metas) ? r.metas.map((m) => ({ ...m, type })) : []))
            .catch((e) => { error = e.message; return []; }))) : [];
        const metas = [];
        for (let i = 0; i < Math.max(0, ...lists.map((l) => l.length)); i++) lists.forEach((l) => { if (l[i]) metas.push(l[i]); });
        dispatch({ type: 'GenreLoaded', reqId, metas, error: metas.length ? null : error });
    };
}

/**
 * Linhas do Início. Com o Cinemeta instalado, segue BOARD_LAYOUT (lançamentos, gêneros,
 * franquias); as linhas dos outros addons entram logo depois das primeiras.
 * Sem o Cinemeta, mostra os catálogos de todos os addons na ordem do manifest.
 */
function boardPairs(addons) {
    const cinemeta = addons.find((a) => a.manifest.id === CINEMETA_ID);
    const others = boardCatalogs(addons.filter((a) => a !== cinemeta));
    if (!cinemeta) return others;
    const curated = curatedPairs(cinemeta, BOARD_LAYOUT);
    return [inTheatersPair(cinemeta, addons), ...curated.slice(0, LEADING_ROWS), ...others, ...curated.slice(LEADING_ROWS)];
}

function fetchRowsEffect(scope, rows, reqId) {
    return (dispatch) => {
        rows.forEach((row) => {
            // row.load: linha que não vem de addon (ex.: busca no idioma escolhido via Wikidata)
            (row.load ? row.load().then((metas) => ({ metas })) : fetchResource(row.addon, 'catalog', row.catalog.type, row.catalog.id, row.extra))
                .then((resp) => dispatch({ type: 'CatalogLoaded', scope, reqId, key: row.key, metas: Array.isArray(resp.metas) ? resp.metas : [] }))
                .catch((error) => dispatch({ type: 'CatalogLoaded', scope, reqId, key: row.key, error: error.message }));
        });
    };
}

/**
 * Enquanto a abertura toca (e antes de saber quem é a pessoa): já pede os manifests e as primeiras
 * linhas do Início. Nada muda no estado; as respostas ficam no cache de addons.js e, quando o app
 * faz os mesmos pedidos de verdade, elas já chegaram (ou já estão a caminho).
 */
const WARM_ROWS = 8;
export async function warmBoard() {
    const saved = load(STORAGE.addons, []);
    const urls = saved.length ? saved.map((a) => a.transportUrl) : DEFAULT_ADDON_URLS;
    const manifests = Promise.all(urls.map((transportUrl) => fetchManifest(transportUrl)
        .then((manifest) => ({ transportUrl, manifest }))
        .catch(() => null)));
    // Já abriu antes neste aparelho: usa os manifests guardados e nem espera os novos.
    const ready = saved.length && saved.every((a) => a.manifest);
    const addons = ready ? saved : (await manifests).filter(Boolean);
    const cinemeta = addons.find((a) => a.manifest.id === CINEMETA_ID);
    if (cinemeta) recentMovies(cinemeta).catch(() => {}); // primeira linha: "Nos cinemas"
    boardPairs(addons).filter((p) => !p.load).slice(0, WARM_ROWS).forEach(({ addon, catalog, extra }) => {
        fetchResource(addon, 'catalog', catalog.type, catalog.id, extra).catch(() => {});
    });
}

function streamsEffect(addons, type, videoId, reqId) {
    return (dispatch) => {
        addons.forEach((addon) => {
            fetchResource(addon, 'stream', type, videoId)
                .then((resp) => dispatch({ type: 'StreamsLoaded', reqId, transportUrl: addon.transportUrl, streams: Array.isArray(resp.streams) ? resp.streams : [] }))
                .catch((error) => dispatch({ type: 'StreamsLoaded', reqId, transportUrl: addon.transportUrl, error: error.message }));
        });
    };
}

function loadStreams(state, videoId) {
    const { type } = state.detail;
    const reqId = nextReq();
    const sources = state.ctx.addons.filter((a) => supports(a.manifest, 'stream', type, videoId));
    const detail = {
        ...state.detail,
        videoId,
        streamsReq: reqId,
        streams: sources.map((addon) => ({ transportUrl: addon.transportUrl, addonName: addon.manifest.name, status: 'loading', streams: [] }))
    };
    return { state: { ...state, detail }, effects: [streamsEffect(sources, type, videoId, reqId)] };
}

function updateLibrary(state, id, patch) {
    const prev = state.ctx.library[id] || {};
    const item = { ...prev, ...patch, id, mtime: Date.now() };
    const library = { ...state.ctx.library, [id]: item };
    if (libraryKey) save(libraryKey, library);
    onLibraryItem(item);
    return { ...state, ctx: { ...state.ctx, library } };
}

export function update(state, msg) {
    switch (msg.type) {
        case 'Init': {
            const saved = state.ctx.addons;
            const savedUrls = saved.map((a) => a.transportUrl);
            // Aparelho que nunca mexeu nos addons (nem tem lista da conta) ganha os padrões novos.
            const untouched = !localStorage.getItem('vplus.addons.mtime') && onlyDefaults(savedUrls);
            const urls = saved.length && !untouched ? savedUrls : DEFAULT_ADDON_URLS;
            // Atualiza os manifests salvos (como o core faz ao sincronizar a coleção de addons).
            const effect = async (dispatch) => {
                const results = await Promise.all(urls.map(async (transportUrl) => {
                    try {
                        return { transportUrl, manifest: await fetchManifest(transportUrl) };
                    } catch {
                        // Sem internet: usa o manifest guardado (se houver; endereço vindo da conta pode não ter).
                        const old = saved.find((a) => a.transportUrl === transportUrl);
                        return old && old.manifest ? old : null;
                    }
                }));
                dispatch({ type: 'AddonsLoaded', addons: results.filter(Boolean) });
            };
            return { state, effects: [effect, (d) => d({ type: 'CheckServer' })] };
        }
        case 'AddonsLoaded': {
            save(STORAGE.addons, msg.addons);
            return { state: { ...state, ctx: { ...state.ctx, addons: msg.addons, ready: true } }, effects: [(d) => d({ type: 'Reload' })] };
        }
        case 'SetAddonUrls': {
            // Lista da conta (addon-sync.js): reaproveita os manifests já guardados; o Init busca o resto.
            const addons = msg.urls.map((u) => state.ctx.addons.find((a) => a.transportUrl === u) || { transportUrl: u, manifest: null });
            save(STORAGE.addons, addons);
            return { state: { ...state, ctx: { ...state.ctx, addons } }, effects: [] };
        }
        case 'Reload':
            // reemitido para a tela atual se recarregar (ex.: addons mudaram)
            return { state, effects: [], event: 'reload' };

        case 'InstallAddon': {
            let transportUrl;
            try {
                transportUrl = normalizeTransportUrl(msg.url);
            } catch (e) {
                return { state: { ...state, addonsPage: { installing: false, error: e.message } }, effects: [] };
            }
            if (state.ctx.addons.some((a) => a.transportUrl === transportUrl)) {
                return { state: { ...state, addonsPage: { installing: false, error: t('addons.already') } }, effects: [] };
            }
            const effect = (dispatch) => fetchManifest(transportUrl)
                .then((manifest) => dispatch({ type: 'AddonInstalled', addon: { transportUrl, manifest } }))
                .catch((e) => dispatch({ type: 'AddonInstallFailed', error: t('addons.manifestFailed', { e: e.message }) }));
            return { state: { ...state, addonsPage: { installing: true, error: null } }, effects: [effect] };
        }
        case 'AddonInstalled': {
            const addons = [...state.ctx.addons, msg.addon];
            save(STORAGE.addons, addons);
            return {
                state: { ...state, ctx: { ...state.ctx, addons }, addonsPage: { installing: false, error: null } },
                effects: [], toast: t('addons.installed', { name: msg.addon.manifest.name })
            };
        }
        case 'AddonInstallFailed':
            return { state: { ...state, addonsPage: { installing: false, error: msg.error } }, effects: [] };
        case 'UninstallAddon': {
            const addons = state.ctx.addons.filter((a) => a.transportUrl !== msg.transportUrl);
            save(STORAGE.addons, addons);
            return { state: { ...state, ctx: { ...state.ctx, addons } }, effects: [] };
        }
        case 'ResetAddons':
            return { state: { ...state, ctx: { ...state.ctx, addons: [] } }, effects: [(d) => d({ type: 'Init' })] };

        case 'LoadBoard': {
            const reqId = nextReq();
            const rows = keepReady(state.board.rows, catalogRows(boardPairs(state.ctx.addons), {}));
            return { state: { ...state, board: { rows, reqId } }, effects: [fetchRowsEffect('board', rows, reqId)] };
        }
        case 'LoadBrowse': {
            const reqId = nextReq();
            const rows = keepReady(state.browse.rows, catalogRows(browsePairs(state.ctx.addons, msg.kind), {}));
            return { state: { ...state, browse: { kind: msg.kind, rows, reqId } }, effects: [fetchRowsEffect('browse', rows, reqId)] };
        }
        case 'LoadGenre': {
            const old = state.genre;
            // Voltou do título para o mesmo gênero: continua com o que já estava carregado.
            if (old && old.kind === msg.kind && old.genre === msg.genre && old.metas.length) return { state, effects: [] };
            const genre = { kind: msg.kind, genre: msg.genre, metas: [], page: 0, status: 'loading', done: false, reqId: nextReq() };
            return { state: { ...state, genre }, effects: [genreEffect(state.ctx.addons, genre)] };
        }
        case 'LoadMoreGenre': {
            if (!state.genre || state.genre.status === 'loading' || state.genre.done) return { state, effects: [] };
            const genre = { ...state.genre, status: 'loading', reqId: nextReq() };
            return { state: { ...state, genre }, effects: [genreEffect(state.ctx.addons, genre)] };
        }
        case 'GenreLoaded': {
            if (!state.genre || state.genre.reqId !== msg.reqId) return { state, effects: [] };
            if (msg.error) return { state: { ...state, genre: { ...state.genre, status: 'error', error: msg.error } }, effects: [] };
            const seen = new Set(state.genre.metas.map((m) => m.id));
            const fresh = msg.metas.filter((m) => m && typeof m.id === 'string' && !seen.has(m.id) && seen.add(m.id));
            requestTitles(fresh.map((m) => m.id));
            // Página sem nada de novo: o catálogo acabou.
            const genre = { ...state.genre, status: 'ready', metas: [...state.genre.metas, ...fresh], page: state.genre.page + 1, done: !fresh.length };
            return { state: { ...state, genre }, effects: [] };
        }
        case 'LoadSearch': {
            const query = msg.query.trim();
            if (!query) return { state: { ...state, search: { query: '', rows: [] } }, effects: [] };
            const reqId = nextReq();
            // Digitando, os resultados anteriores ficam na tela até os novos chegarem (nada pisca).
            const old = new Map(state.search.rows.map((r) => [r.key, r]));
            const rows = catalogRows(searchCatalogs(state.ctx.addons), { search: query }).map((r) => {
                const prev = old.get(r.key);
                return prev?.status === 'ready' ? { ...r, status: 'ready', metas: prev.metas, stale: true } : r;
            });
            if (titlesEnabled) {
                // Última linha: títulos no idioma escolhido (Wikidata), ex.: "homem-aranha".
                // Fica no fim porque com a palavra pela metade ela traz resultados soltos.
                rows.push({
                    key: `wikidata|${query}`,
                    addon: { transportUrl: 'wikidata', manifest: { name: 'Wikidata' } },
                    catalog: { type: 'movie', id: 'wikidata-search' },
                    extra: {},
                    customTitle: true,
                    title: t('search.localized'),
                    status: 'loading',
                    metas: [],
                    load: () => searchLocalized(query)
                });
            }
            return { state: { ...state, search: { query, rows, reqId } }, effects: [fetchRowsEffect('search', rows, reqId)] };
        }
        case 'CatalogLoaded': {
            const section = state[msg.scope];
            if (section.reqId !== msg.reqId) return { state, effects: [] }; // resposta atrasada
            if (msg.metas) requestTitles(msg.metas.slice(0, 40).map((m) => m.id));
            const rows = section.rows.map((row) => {
                if (row.key !== msg.key) return row;
                const hadData = row.status === 'ready' && row.metas.length && !row.stale; // stale = da busca anterior
                if (msg.error) return hadData ? row : { ...row, status: 'error', error: msg.error }; // falha na atualização: mantém a lista anterior
                if (row.status === 'ready' && sameIds(row.metas, msg.metas)) return row; // nada mudou: não redesenha
                return { ...row, status: 'ready', metas: msg.metas, stale: false };
            });
            return { state: { ...state, [msg.scope]: { ...section, rows } }, effects: [] };
        }

        case 'LoadDetail': {
            const { itemType: type, id } = msg;
            const reqId = nextReq();
            const sources = state.ctx.addons.filter((a) => supports(a.manifest, 'meta', type, id));
            const effect = async (dispatch) => {
                for (const addon of sources) { // primeiro addon que responder vence (ordem de instalação)
                    try {
                        const resp = await fetchResource(addon, 'meta', type, id);
                        if (resp && resp.meta) return dispatch({ type: 'MetaLoaded', reqId, meta: resp.meta, addonName: addon.manifest.name });
                    } catch { /* tenta o próximo */ }
                }
                dispatch({ type: 'MetaLoaded', reqId, meta: null });
            };
            const detail = { type, id, reqId, metaStatus: 'loading', meta: null, videoId: null, streams: [], season: null };
            const next = { ...state, detail };
            if (msg.videoId) {
                const r = loadStreams(next, msg.videoId);
                return { state: r.state, effects: [effect, ...r.effects] };
            }
            return { state: next, effects: [effect] };
        }
        case 'MetaLoaded': {
            if (!state.detail || state.detail.reqId !== msg.reqId) return { state, effects: [] };
            requestTitles([state.detail.id]);
            const meta = msg.meta || state.ctx.library[state.detail.id]?.preview || null;
            const videos = Array.isArray(meta?.videos) ? meta.videos : [];
            const seasons = [...new Set(videos.map((v) => v.season).filter((s) => s !== undefined))].sort((a, b) => (a || 99) - (b || 99));
            const libItem = state.ctx.library[state.detail.id];
            const season = state.detail.season ?? (libItem?.season ?? seasons.find((s) => s > 0) ?? seasons[0] ?? null);
            let next = { ...state, detail: { ...state.detail, meta, metaAddon: msg.addonName, metaStatus: meta ? 'ready' : 'error', season } };
            // Filme (ou meta sem lista de vídeos): o id do vídeo é o próprio id.
            if (meta && !state.detail.videoId && videos.length === 0) {
                const videoId = meta.behaviorHints?.defaultVideoId || meta.id || state.detail.id;
                return loadStreams(next, videoId);
            }
            if (!meta && !state.detail.videoId) return loadStreams(next, state.detail.id);
            return { state: next, effects: [] };
        }
        case 'SelectSeason':
            return { state: { ...state, detail: { ...state.detail, season: msg.season } }, effects: [] };
        case 'SelectVideo':
            return loadStreams(state, msg.videoId);
        case 'StreamsLoaded': {
            if (!state.detail || state.detail.streamsReq !== msg.reqId) return { state, effects: [] };
            const streams = state.detail.streams.map((g) => g.transportUrl !== msg.transportUrl ? g
                : msg.error ? { ...g, status: 'error', error: msg.error }
                    : { ...g, status: 'ready', streams: msg.streams });
            return { state: { ...state, detail: { ...state.detail, streams } }, effects: [] };
        }

        case 'SetLibrary':
            return { state: { ...state, ctx: { ...state.ctx, library: msg.library } }, effects: [] };

        case 'ToggleLibrary': {
            const { preview } = msg;
            const prev = state.ctx.library[preview.id];
            return { state: updateLibrary(state, preview.id, { preview, type: preview.type, inLibrary: !(prev && prev.inLibrary) }), effects: [] };
        }
        case 'UpdateProgress': {
            const { preview, videoId, time, duration, season, episode, source, next } = msg;
            const watched = duration > 0 && time / duration >= WATCHED_THRESHOLD;
            const prev = state.ctx.library[preview.id] || {};
            const watchedVideos = { ...(prev.watchedVideos || {}) };
            if (watched) watchedVideos[videoId] = true;
            // Fonte escolhida (stream + addon): o "Continuar assistindo" toca direto nela.
            const lastSource = source ? { ...source, videoId } : prev.lastSource;
            // Episódio terminou e há um próximo: ele vira o item do "Continuar assistindo".
            if (watched && next?.videoId && preview.type !== 'movie') {
                return {
                    state: updateLibrary(state, preview.id, {
                        preview, type: preview.type, videoId: next.videoId, season: next.season, episode: next.episode,
                        videoTitle: next.title, timeOffset: 0, duration: 0, upNext: true, watchedVideos, lastSource, nextVideo: undefined
                    }),
                    effects: [], silent: true
                };
            }
            return {
                state: updateLibrary(state, preview.id, {
                    preview, type: preview.type, videoId, season, episode, videoTitle: msg.videoTitle,
                    timeOffset: watched ? 0 : time, duration, watchedVideos, upNext: false, lastSource, nextVideo: next,
                    watched: preview.type === 'movie' ? watched || !!prev.watched : !!prev.watched
                }),
                effects: [], silent: true // não re-renderiza durante o play
            };
        }
        case 'DismissContinue':
            return { state: updateLibrary(state, msg.id, { timeOffset: 0, upNext: false }), effects: [] };

        case 'SetServerUrl': {
            const settings = { ...state.ctx.settings, serverUrl: msg.url.trim().replace(/\/+$/, '') };
            save(STORAGE.settings, settings);
            return { state: { ...state, ctx: { ...state.ctx, settings } }, effects: [(d) => d({ type: 'CheckServer' })] };
        }
        case 'CheckServer': {
            const url = state.ctx.settings.serverUrl;
            const effect = async (dispatch) => {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), 2000);
                try {
                    const resp = await fetch(`${url}/settings`, { signal: controller.signal });
                    const body = resp.ok ? await resp.json() : null;
                    dispatch({ type: 'ServerStatus', status: resp.ok ? 'online' : 'offline', version: body?.values?.serverVersion });
                } catch {
                    dispatch({ type: 'ServerStatus', status: 'offline' });
                } finally {
                    clearTimeout(timer);
                }
            };
            return { state: { ...state, server: { status: 'checking' } }, effects: [effect] };
        }
        case 'ServerStatus':
            return { state: { ...state, server: { status: msg.status, version: msg.version } }, effects: [] };

        default:
            console.warn('Msg desconhecida', msg);
            return { state, effects: [] };
    }
}

export function createStore() {
    let state = initialState();
    const listeners = new Set();
    const dispatch = (msg) => {
        const result = update(state, msg);
        state = result.state;
        if (!result.silent) listeners.forEach((l) => l(state, msg, result));
        result.effects.forEach((effect) => {
            Promise.resolve().then(() => effect(dispatch)).catch((e) => console.error('effect falhou', e));
        });
    };
    return {
        getState: () => state,
        dispatch,
        subscribe: (l) => (listeners.add(l), () => listeners.delete(l))
    };
}
