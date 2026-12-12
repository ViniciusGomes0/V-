// Títulos de filmes e séries no idioma escolhido, a partir do Wikidata (grátis, sem chave).
// O Cinemeta só fala inglês; aqui trocamos o nome pelo título localizado, usando o id
// do IMDb (propriedade P345 do Wikidata). Os resultados ficam guardados no aparelho.
//
// Também faz a busca no idioma escolhido ("homem-aranha" → tt0145487...).

import { lang, langInfo } from './i18n.js';

const WDQS = 'https://query.wikidata.org/sparql';
const CACHE_KEY = `vplus.titles.${lang}`;
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000; // revalida depois de 14 dias
const BATCH = 60;
const ENABLED = lang !== 'en'; // o Cinemeta já entrega os nomes em inglês

// Classes do Wikidata que contam como filme/série (P31).
const WORK_CLASSES = ['Q11424', 'Q202866', 'Q506240', 'Q93204', 'Q24869', 'Q5398426', 'Q581714', 'Q1259759', 'Q63952888', 'Q117467246', 'Q15416'];
const SERIES_CLASSES = new Set(['Q5398426', 'Q581714', 'Q1259759', 'Q63952888', 'Q117467246', 'Q15416']);

// Rótulos do Wikidata às vezes trazem desambiguação: "The Dog Stars (filme)", "Dune (filme de 2021)".
const DISAMBIGUATION = /\s*\((?=[^)]*(film|filme|película|pelicula|série|serie|tv|televis|anime|miniss|minis|documentário|documental|animação|animación|\d{4}))[^)]*\)\s*$/i;
const clean = (label) => (label ? label.replace(DISAMBIGUATION, '').trim() || label : label);

let cache = {};
try { cache = JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch { cache = {}; }
const listeners = new Set();
const pending = new Set();
const inFlight = new Set();
let timer = null;
let saveTimer = null;

function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch { /* cota cheia */ }
    }, 500);
}

/** Nome no idioma escolhido (ou o original, se não houver tradução). */
export function displayName(id, fallback) {
    if (!ENABLED || !id) return fallback;
    return clean(cache[id]?.n) || fallback;
}

/** Avisa quando chegam traduções novas (a UI atualiza os nomes na tela). */
export function onTitles(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

/** Pede a tradução destes ids (só os que ainda não estão no cache). */
export function requestTitles(ids) {
    if (!ENABLED) return;
    const now = Date.now();
    for (const id of ids) {
        if (!/^tt\d+$/.test(id || '')) continue;
        const c = cache[id];
        if ((c && now - c.t < MAX_AGE_MS) || inFlight.has(id)) continue;
        pending.add(id);
    }
    if (pending.size && !timer) timer = setTimeout(flush, 120);
}

function labelPatterns(varPrefix) {
    return langInfo.wikidata.map((code, i) => `OPTIONAL { ?item rdfs:label ?${varPrefix}${i} FILTER(LANG(?${varPrefix}${i}) = "${code}") }`).join('\n');
}
const coalesce = (varPrefix) => `COALESCE(${langInfo.wikidata.map((_, i) => `?${varPrefix}${i}`).join(', ')})`;

async function sparql(query) {
    const url = `${WDQS}?format=json&query=${encodeURIComponent(query)}`;
    const resp = await fetch(url, { headers: { Accept: 'application/sparql-results+json' } });
    if (!resp.ok) throw new Error(`Wikidata HTTP ${resp.status}`);
    return (await resp.json()).results.bindings;
}

let running = 0;
async function flush() {
    timer = null;
    if (running >= 2) { timer = setTimeout(flush, 300); return; }
    const ids = [...pending].slice(0, BATCH);
    ids.forEach((id) => { pending.delete(id); inFlight.add(id); });
    if (pending.size) timer = setTimeout(flush, 50);
    running++;
    try {
        const rows = await sparql(`
            SELECT ?imdb ?label ?work WHERE {
              VALUES ?imdb { ${ids.map((id) => `"${id}"`).join(' ')} }
              ?item wdt:P345 ?imdb .
              ${labelPatterns('l')}
              BIND(${coalesce('l')} AS ?label)
              OPTIONAL { ?item wdt:P31 ?cls . VALUES ?cls { ${WORK_CLASSES.map((q) => `wd:${q}`).join(' ')} } BIND(true AS ?work) }
            }`);
        // Um id do IMDb pode estar em mais de um item; prefere o que é filme/série e tem rótulo.
        const best = {};
        for (const r of rows) {
            const id = r.imdb.value;
            const label = clean(r.label?.value) || null;
            const score = (label ? 2 : 0) + (r.work ? 1 : 0);
            if (!best[id] || score > best[id].score) best[id] = { label, score };
        }
        const now = Date.now();
        const changed = [];
        for (const id of ids) {
            const label = best[id]?.label || null;
            if (cache[id]?.n !== label) changed.push(id);
            cache[id] = { n: label, t: now };
        }
        saveSoon();
        if (changed.length) listeners.forEach((fn) => fn(changed));
    } catch {
        // Sem rede ou Wikidata fora: tenta de novo numa próxima vez.
    } finally {
        ids.forEach((id) => inFlight.delete(id));
        running--;
    }
}

/**
 * Busca títulos no idioma escolhido. Retorna metas no formato do protocolo de addons
 * ({ id, type, name, poster, releaseInfo }), com ids do IMDb.
 */
export async function searchLocalized(query) {
    // O texto vai dentro de uma string SPARQL: tira aspas, barras e caracteres de controle e limita o tamanho.
    const q = query.replace(/["\\\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
    if (!q) return [];
    const rows = await sparql(`
        SELECT ?imdb ?label ?en ?cls ?year ?ord WHERE {
          SERVICE wikibase:mwapi {
            bd:serviceParam wikibase:endpoint "www.wikidata.org"; wikibase:api "EntitySearch";
                            mwapi:search "${q}"; mwapi:language "${langInfo.search}"; mwapi:limit "40" .
            ?item wikibase:apiOutputItem mwapi:item .
            ?ord wikibase:apiOrdinal true .
          }
          ?item wdt:P345 ?imdb . FILTER(STRSTARTS(?imdb, "tt"))
          ?item wdt:P31 ?cls . VALUES ?cls { ${WORK_CLASSES.map((c) => `wd:${c}`).join(' ')} }
          ${labelPatterns('l')}
          BIND(${coalesce('l')} AS ?label)
          OPTIONAL { ?item rdfs:label ?en FILTER(LANG(?en) = "en") }
          OPTIONAL { ?item wdt:P577 ?date . BIND(YEAR(?date) AS ?year) }
        } ORDER BY ?ord`);
    const seen = new Map();
    for (const r of rows) {
        const id = r.imdb.value;
        const cls = r.cls.value.split('/').pop();
        const year = r.year ? Number(r.year.value) : null;
        const prev = seen.get(id);
        if (prev) {
            if (year && (!prev.year || year < prev.year)) prev.year = year;
            continue;
        }
        seen.set(id, { id, type: SERIES_CLASSES.has(cls) ? 'series' : 'movie', name: clean(r.label?.value) || null, original: clean(r.en?.value) || null, year });
    }
    const now = Date.now();
    const metas = [];
    for (const m of seen.values()) {
        if (!m.name && !m.original) continue;
        if (m.name) cache[m.id] = { n: m.name, t: now };
        metas.push({
            id: m.id,
            type: m.type,
            name: m.name || m.original || m.id,
            releaseInfo: m.year ? String(m.year) : '',
            poster: `https://images.metahub.space/poster/medium/${m.id}/img`
        });
    }
    saveSoon();
    return metas;
}

export const titlesEnabled = ENABLED;
