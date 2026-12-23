// Linha "Nos cinemas e já disponível": filmes que estrearam há pouco (muitos ainda
// em cartaz) e que algum addon de fontes instalado já consegue tocar. É o que se vê
// no Stremio quando um filme ainda está no cinema e já aparece com fontes.
//
// Tudo é calculado ao vivo a partir do Cinemeta, então a lista muda sozinha
// conforme os filmes estreiam e as fontes aparecem.

import { fetchResource, supports, streamsBusy } from './addons.js';

const WINDOW_DAYS = 120;      // estreou nos últimos ~4 meses
const MAX_CANDIDATES = 45;    // quantos filmes recentes conferir
const MAX_RESULTS = 30;
const CONCURRENCY = 2;       // addons como o Torrentio recusam rajadas de pedidos
const RETRY_DELAY_MS = 2000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Resultado de cada filme guardado no aparelho: abrir o app não repete dezenas de consultas.
const KNOWN_KEY = 'vplus.available';
const KNOWN_YES_MS = 3 * DAY_MS;
const KNOWN_NO_MS = DAY_MS / 4; // sem fonte hoje pode ter à noite
function readKnown() {
    try { return JSON.parse(localStorage.getItem(KNOWN_KEY)) || {}; } catch { return {}; }
}
function saveKnown(id, has) {
    const now = Date.now();
    const all = readKnown();
    all[id] = [has ? 1 : 0, now];
    Object.keys(all).forEach((k) => { if (now - all[k][1] > KNOWN_YES_MS) delete all[k]; });
    try { localStorage.setItem(KNOWN_KEY, JSON.stringify(all)); } catch { /* sem espaço: só não lembra */ }
}

/** Espera a pessoa não estar buscando fonte nem assistindo. */
async function idleAddon() {
    while (streamsBusy() || document.body.classList.contains('is-player')) await new Promise((r) => setTimeout(r, 700));
}

/** Ano mais novo que o Cinemeta oferece no catálogo "New" (vira 2027 sozinho quando ele mudar). */
function latestYear(cinemeta) {
    const catalog = cinemeta.manifest.catalogs.find((c) => c.type === 'movie' && c.id === 'year');
    const options = catalog?.extra?.find((e) => e.name === 'genre')?.options || catalog?.genres || [];
    const years = options.map(Number).filter(Number.isFinite);
    return years.length ? Math.max(...years) : new Date().getFullYear();
}

/** Filmes lançados recentemente, do mais popular para o menos. */
export async function recentMovies(cinemeta) {
    const year = latestYear(cinemeta);
    const queries = [
        ['top', {}], ['top', { skip: 50 }], ['top', { skip: 100 }],
        ['year', { genre: String(year) }], ['year', { genre: String(year), skip: 50 }],
        ['year', { genre: String(year - 1) }] // virada do ano: filmes de dezembro ainda em cartaz
    ];
    const lists = await Promise.all(queries.map(([id, extra]) =>
        fetchResource(cinemeta, 'catalog', 'movie', id, extra)
            .then((r) => (Array.isArray(r?.metas) ? r.metas : []))
            .catch(() => [])
    ));
    const now = Date.now();
    const from = now - WINDOW_DAYS * DAY_MS;
    const seen = new Set();
    const out = [];
    for (const metas of lists) {
        for (const m of metas) {
            if (!m || typeof m.id !== 'string' || seen.has(m.id)) continue;
            const released = Date.parse(m.released);
            if (!(released >= from && released <= now)) continue; // sem data ou ainda não estreou
            seen.add(m.id);
            out.push({ ...m, type: 'movie' });
        }
    }
    return out.slice(0, MAX_CANDIDATES);
}

/** true = tem fonte, false = nenhum addon tem, null = não deu para saber (addon falhou). */
async function hasStreams(addons, id) {
    const sources = addons.filter((a) => supports(a.manifest, 'stream', 'movie', id));
    if (!sources.length) return false;
    const who = sources.map((a) => a.transportUrl).join(' ').length; // mudou de addons: o que se sabia não vale
    const known = readKnown()[`${id}:${who}`];
    if (known && Date.now() - known[1] < (known[0] ? KNOWN_YES_MS : KNOWN_NO_MS)) return !!known[0];
    await idleAddon();
    let failed = false;
    const checks = sources.map((a) => fetchResource(a, 'stream', 'movie', id, undefined, { background: true })
        .catch(() => { failed = true; return null; })
        .then((r) => (Array.isArray(r?.streams) && r.streams.length ? true : Promise.reject()))
    );
    // Primeira que achar fonte responde (Promise.any feito à mão: TV box com Chrome < 85 não tem).
    return new Promise((resolve) => {
        let left = checks.length;
        const end = (v) => { if (v !== null) saveKnown(`${id}:${who}`, v); resolve(v); };
        checks.forEach((c) => c.then(() => end(true), () => { if (--left === 0) end(failed ? null : false); }));
    });
}

async function mapLimit(items, limit, fn) {
    const results = new Array(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const i = next++;
            results[i] = await fn(items[i]);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
}

/**
 * Lista da linha. Se houver addons de fontes instalados (Torrentio etc.), mostra só os
 * filmes que já têm fonte. Sem nenhum, mostra os lançamentos recentes mesmo assim.
 */
export async function loadInTheaters(cinemeta, addons) {
    const candidates = await recentMovies(cinemeta);
    const streamAddons = addons.filter((a) => a !== cinemeta && candidates.some((m) => supports(a.manifest, 'stream', 'movie', m.id)));
    if (!streamAddons.length) return candidates.slice(0, MAX_RESULTS);
    const available = await mapLimit(candidates, CONCURRENCY, (m) => hasStreams(streamAddons, m.id));
    // Os que falharam (limite de pedidos do addon) ganham mais uma chance, com calma.
    const retry = available.map((v, i) => (v === null ? i : -1)).filter((i) => i >= 0);
    if (retry.length) {
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        const again = await mapLimit(retry, 2, (i) => hasStreams(streamAddons, candidates[i].id));
        retry.forEach((i, k) => (available[i] = again[k]));
    }
    return candidates.filter((_, i) => available[i]).slice(0, MAX_RESULTS);
}
