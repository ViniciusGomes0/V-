// Transporte e roteamento de addons — equivalente a stremio-core/src/addon_transport
// e às regras de "qual addon responde a qual pedido" (types + idPrefixes).

import { t } from './i18n.js';
import { safeUrl } from './util.js';

export const CINEMETA_URL = 'https://v3-cinemeta.strem.io/manifest.json';
export const DEMO_ADDON_URL = `${location.origin}/addon/manifest.json`;
export const FENIXFLIX_URL = 'https://fenixflix.fenixhub.online/qualities=4k,1080p,720p,sd%7Caudio=dublado,legendado%7Ccatalogs=populares_movie,populares_series,recentes_movie,sazonal_movie,recentes_series,episodios_novos%7Cfallback=1/manifest.json';
// Toda conta nova já começa com estes três: ninguém precisa instalar nada para assistir.
export const DEFAULT_ADDON_URLS = [CINEMETA_URL, DEMO_ADDON_URL, FENIXFLIX_URL];

/** Lista que a pessoa nunca mexeu (só addons padrão, talvez de uma versão antiga com menos deles). */
export const onlyDefaults = (urls) => urls.every((u) => DEFAULT_ADDON_URLS.includes(u));

const MANIFEST_PATH = '/manifest.json';
const REQUEST_TIMEOUT_MS = 15000;
// Fontes: na primeira busca de um título muitos addons levam 10 s ou mais. Desistir antes
// deixava "nenhuma fonte" em filme que tinha. Quem já respondeu não espera pelos outros.
const STREAM_TIMEOUT_MS = 25000;
const RETRY_AFTER_MS = 800;
// Respostas ficam guardadas por pouco tempo: o app pode ficar aberto dias (PC, TV)
// e os catálogos de lançamentos mudam todo dia.
const CACHE_TTL_MS = 20 * 60 * 1000;
const cache = new Map(); // url → { promise, at }

/** Aceita https://…/manifest.json e links stremio://…/manifest.json. */
export function normalizeTransportUrl(input) {
    let url = String(input || '').trim();
    if (url.startsWith('stremio://')) url = 'https://' + url.slice('stremio://'.length);
    const parsed = new URL(url); // lança erro se for inválida
    if (!/^https?:$/.test(parsed.protocol)) throw new Error(t('addons.urlHttp'));
    if (!parsed.pathname.endsWith(MANIFEST_PATH)) throw new Error(t('addons.urlManifest'));
    return parsed.toString();
}

async function fetchJSON(url, timeoutMs = REQUEST_TIMEOUT_MS) {
    const hit = cache.get(url);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.promise;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    const promise = fetch(url, { signal: controller.signal })
        .then((resp) => {
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            return resp.json();
        })
        // Chrome < 98 (TV box) ignora o motivo do abort() e daria "The user aborted a request."
        .catch((e) => { throw timedOut ? new Error(t('addons.timeout')) : e; })
        .finally(() => clearTimeout(timer));
    const entry = { promise, at: Date.now() };
    cache.set(url, entry);
    promise.catch(() => { if (cache.get(url) === entry) cache.delete(url); }); // erros não ficam em cache
    return promise;
}

export async function fetchManifest(transportUrl) {
    const manifest = await fetchJSON(transportUrl);
    if (!manifest || typeof manifest.id !== 'string' || typeof manifest.name !== 'string') {
        throw new Error(t('addons.invalidManifest'));
    }
    manifest.resources = Array.isArray(manifest.resources) ? manifest.resources : [];
    manifest.catalogs = Array.isArray(manifest.catalogs) ? manifest.catalogs : [];
    manifest.types = Array.isArray(manifest.types) ? manifest.types : [];
    return manifest;
}

/** extra → "search=matrix&skip=100" (mesma codificação do core). */
function encodeExtra(extra) {
    return Object.entries(extra)
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');
}

/** https://addon/manifest.json → https://addon/{resource}/{type}/{id}[/{extra}].json */
export function resourceUrl(transportUrl, resource, type, id, extra = {}) {
    const enc = encodeURIComponent;
    const extraStr = encodeExtra(extra);
    const path = `/${enc(resource)}/${enc(type)}/${enc(id)}${extraStr ? '/' + extraStr : ''}.json`;
    const u = new URL(transportUrl);
    u.pathname = u.pathname.slice(0, -MANIFEST_PATH.length) + path;
    return u.toString(); // "&" e "=" do extra ficam literais; valores continuam codificados
}

// Pedidos de fonte que a pessoa está esperando agora. As conferências em segundo plano
// (linha "Nos cinemas") param enquanto houver algum: elas disputavam o addon com o filme clicado.
let foreground = 0;
export const streamsBusy = () => foreground > 0;

export function fetchResource(addon, resource, type, id, extra, { background = false } = {}) {
    const url = resourceUrl(addon.transportUrl, resource, type, id, extra);
    if (resource !== 'stream') return fetchJSON(url);
    if (background) return fetchJSON(url, STREAM_TIMEOUT_MS);
    foreground++;
    const t0 = Date.now();
    return fetchJSON(url, STREAM_TIMEOUT_MS)
        .catch((e) => {
            // Falhou na hora (oscilação, limite de pedidos): mais uma chance antes de dizer que não tem.
            if (Date.now() - t0 > 5000) throw e;
            return new Promise((r) => setTimeout(r, RETRY_AFTER_MS)).then(() => fetchJSON(url, STREAM_TIMEOUT_MS));
        })
        .finally(() => { foreground--; });
}

const resourceName = (r) => (typeof r === 'string' ? r : r && r.name);

/** O addon responde a este pedido? (regras do core: resource, types e idPrefixes) */
export function supports(manifest, resource, type, id) {
    if (resource === 'catalog') {
        return manifest.catalogs.some((c) => c.type === type && c.id === id);
    }
    const entry = manifest.resources.find((r) => resourceName(r) === resource);
    if (!entry) return false;
    const types = (typeof entry === 'object' && entry.types) || manifest.types;
    if (!types.includes(type)) return false;
    const prefixes = (typeof entry === 'object' && entry.idPrefixes) || manifest.idPrefixes;
    if (Array.isArray(prefixes) && prefixes.length && !prefixes.some((p) => id.startsWith(p))) return false;
    return true;
}

export function hasResource(manifest, resource) {
    return resource === 'catalog'
        ? manifest.catalogs.length > 0
        : manifest.resources.some((r) => resourceName(r) === resource);
}

const extras = (catalog) => (Array.isArray(catalog.extra) ? catalog.extra : []);

/**
 * Catálogos que aparecem no Board. Como no Stremio, um catálogo com extra obrigatório
 * entra se esse extra tiver opções: usa a primeira (ex.: "New" do Cinemeta → ano atual).
 * Os que exigem dados do usuário (sem opções, como lastVideosIds) ficam de fora.
 */
export function boardCatalogs(addons) {
    return addons.flatMap((addon) =>
        addon.manifest.catalogs.flatMap((catalog) => {
            const extra = requiredExtraDefaults(catalog);
            return extra ? [{ addon, catalog, extra }] : [];
        })
    );
}

/**
 * Valores padrão para os extras obrigatórios de um catálogo (a primeira opção de cada um),
 * ou null se algum obrigatório não tiver opções. Aceita o formato novo (extra[].isRequired)
 * e o antigo (extraRequired: ["genre"] + genres).
 */
export function requiredExtraDefaults(catalog, given = {}) {
    const names = new Set([
        ...extras(catalog).filter((e) => e.isRequired).map((e) => e.name),
        ...(Array.isArray(catalog.extraRequired) ? catalog.extraRequired : [])
    ]);
    const extra = {};
    for (const name of names) {
        if (given[name] !== undefined) continue;
        const entry = extras(catalog).find((e) => e.name === name);
        const options = entry?.options?.length ? entry.options : name === 'genre' && Array.isArray(catalog.genres) ? catalog.genres : [];
        if (!options.length) return null;
        extra[name] = options[0];
    }
    return extra;
}

/** Catálogos pesquisáveis: declaram o extra "search". */
export function searchCatalogs(addons) {
    return addons.flatMap((addon) =>
        addon.manifest.catalogs
            .filter((c) => extras(c).some((e) => e.name === 'search') || (c.extraSupported || []).includes('search'))
            .filter((c) => !extras(c).some((e) => e.isRequired && e.name !== 'search'))
            .map((catalog) => ({ addon, catalog }))
    );
}

// ---------------------------------------------------------------------------
// Ponte com a fonte: alguém lê o vídeo por nós, com uma conexão só e cache. No app do Windows é
// o servidor local (veja /src/* no server.js); na TV box é o próprio app (SourceBridge.java, 1.0.8+).
// ---------------------------------------------------------------------------
export const hasTvBridge = () => typeof window.VPlusTV?.openSource === 'function';
export const hasBridge = () => hasTvBridge() || document.body.classList.contains('has-bridge');

// Formatos que este WebView não mostra: a ponte descarta a fonte já nos primeiros bytes do arquivo.
let tvSkip = null;
const cantShow = () => (tvSkip = tvSkip ?? Object.entries({
    hvc1: 'hvc1.1.6.L120.90', hev1: 'hev1.1.6.L120.90', dvh1: 'dvh1.05.06', dvhe: 'dvhe.05.06', av01: 'av01.0.08M.08', mp4v: 'mp4v.20.9'
}).filter(([, codec]) => !document.createElement('video').canPlayType(`video/mp4; codecs="${codec}"`)).map(([name]) => name));

const tvRequests = new Map(); // pedido → resolve
let tvRequestId = 0;
function openTvBridge(direct, headers, signal) {
    window.vplusSource = window.vplusSource || ((id, result) => {
        const done = tvRequests.get(id);
        tvRequests.delete(id);
        if (done) done(result);
    });
    return new Promise((resolve, reject) => {
        const id = String(++tvRequestId);
        if (signal) signal.addEventListener('abort', () => {
            if (!tvRequests.delete(id)) return; // já respondeu
            window.VPlusTV.cancelSource?.(id);
            reject(new Error('cancelado'));
        });
        tvRequests.set(id, (r) => {
            if (r.err) reject(Object.assign(new Error(r.err), { noPicture: !!r.noPicture }));
            else resolve(r.url ? { url: r.url, id: null, unstable: !!r.unstable } : { url: direct, id: null, unverified: true }); // HLS ou host sem saltos: a ponte não confere
        });
        window.VPlusTV.openSource(id, JSON.stringify({ url: direct, skip: cantShow(), headers: { 'User-Agent': navigator.userAgent, ...headers } }));
    });
}

/** Abre a fonte no servidor local. Devolve o endereço que o <video> usa. */
export async function openBridge(stream, signal) {
    const direct = safeUrl(stream.url);
    if (hasTvBridge()) return openTvBridge(direct, stream.behaviorHints?.proxyHeaders?.request, signal);
    const resp = await fetch('/src/open', {
        method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: direct, headers: stream.behaviorHints?.proxyHeaders?.request })
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(body.err || `HTTP ${resp.status}`);
    return body.path ? { url: location.origin + body.path, id: body.id } : { url: direct, id: null }; // HLS ou host sem saltos
}

/** Já deixa a fonte aberta (a pessoa provavelmente vai assistir): o clique começa quase na hora. */
let warmedUrl = '';
export function warmSource(stream) {
    if (!hasBridge() || !stream || streamKind(stream) !== 'url' || !safeUrl(stream.url) || stream.url === warmedUrl) return;
    warmedUrl = stream.url;
    openBridge(stream).catch(() => { warmedUrl = ''; });
}

/** Tipo de fonte de um stream (StreamSource do core, que é "untagged"). */
export function streamKind(stream) {
    if (stream.ytId) return 'youtube';
    if (stream.infoHash) return 'torrent';
    if (stream.url) return stream.url.startsWith('magnet:') ? 'magnet' : 'url';
    if (stream.playerFrameUrl) return 'frame';
    if (stream.externalUrl || stream.androidTvUrl) return 'external';
    if (stream.rarUrls || stream.zipUrls || stream['7zipUrls'] || stream.tgzUrls || stream.tarUrls) return 'archive';
    if (stream.nzbUrl || stream.nzbUrls) return 'nzb';
    return 'unknown';
}
