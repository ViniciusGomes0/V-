// Player — o papel do stremio-video: converte o Stream do addon numa URL tocável
// (direta, HLS, torrent via streaming server, YouTube) e reporta progresso.

import { fetchResource, resourceUrl, supports, streamKind } from './addons.js';
import { esc, safeUrl, formatTime } from './util.js';

const HLS_JS_URL = 'https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js';
const PROGRESS_INTERVAL_MS = 5000;
const PREFERRED_LANGS = ['por', 'pob', 'pt', 'pt-br', 'eng', 'en', 'spa', 'es'];

let hlsLoader = null;
function loadHlsJs() {
    if (window.Hls) return Promise.resolve(window.Hls);
    hlsLoader ??= new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = HLS_JS_URL;
        s.onload = () => resolve(window.Hls);
        s.onerror = () => { hlsLoader = null; reject(new Error('Falha ao carregar hls.js')); };
        document.head.appendChild(s);
    });
    return hlsLoader;
}

const isHlsUrl = (u) => /\.m3u8$/i.test(new URL(u).pathname);

// --- Streaming server (mesmas chamadas que stremio-video/withStreamingServer faz) ---

async function createTorrent(serverUrl, stream, seriesInfo) {
    const { infoHash } = stream;
    const sources = Array.isArray(stream.sources) ? stream.sources : Array.isArray(stream.announce) ? stream.announce : [];
    let fileIdx = Number.isFinite(stream.fileIdx) ? stream.fileIdx : null;
    const body = { torrent: { infoHash } };
    if (sources.length) {
        body.peerSearch = {
            sources: [...new Set([`dht:${infoHash}`, ...sources.map((s) => (s.startsWith('tracker:') || s.startsWith('dht:') ? s : `tracker:${s}`))])],
            min: 40,
            max: 200
        };
    }
    body.guessFileIdx = fileIdx === null ? { ...(seriesInfo.season != null && { season: seriesInfo.season }), ...(seriesInfo.episode != null && { episode: seriesInfo.episode }) } : false;
    const resp = await fetch(`${serverUrl}/${encodeURIComponent(infoHash)}/create`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
    });
    if (!resp.ok) throw new Error(`streaming server respondeu ${resp.status}`);
    const json = await resp.json();
    if (fileIdx === null) fileIdx = json.guessedFileIdx ?? 0;
    return `${serverUrl}/${encodeURIComponent(infoHash)}/${encodeURIComponent(fileIdx)}`;
}

function hlsTranscodeUrl(serverUrl, mediaURL) {
    const q = new URLSearchParams([['mediaURL', mediaURL]]);
    ['h264'].forEach((c) => q.append('videoCodecs', c));
    ['aac', 'mp3', 'opus'].forEach((c) => q.append('audioCodecs', c));
    q.set('maxAudioChannels', '2');
    const id = Math.random().toString(36).slice(2, 12);
    return `${serverUrl}/hlsv2/${id}/master.m3u8?${q}`;
}

/** Navegador não envia headers customizados no <video>: o servidor local faz o proxy. */
function proxiedUrl(serverUrl, url, proxyHeaders) {
    const u = new URL(url);
    const q = new URLSearchParams([['d', u.origin]]);
    Object.entries(proxyHeaders.request || {}).forEach(([k, v]) => q.append('h', `${k}:${v}`));
    Object.entries(proxyHeaders.response || {}).forEach(([k, v]) => q.append('r', `${k}:${v}`));
    return `${serverUrl}/proxy/${q}/${u.pathname.replace(/^\//, '')}${u.search}`;
}

// --- Legendas ---

function srtToVtt(text) {
    return 'WEBVTT\n\n' + text
        .replace(/^﻿/, '')
        .replace(/\r+/g, '')
        .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
        .replace(/^\d+\n(?=\d{2}:\d{2}:\d{2}\.\d{3} -->)/gm, '');
}

async function fetchSubtitleVtt(url, serverUrl, serverOnline) {
    const attempts = [url];
    if (serverOnline) attempts.push(`${serverUrl}/subtitles.vtt?from=${encodeURIComponent(url)}`);
    let lastError;
    for (const u of attempts) {
        try {
            const resp = await fetch(u);
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const text = await resp.text();
            const vtt = text.trimStart().startsWith('WEBVTT') ? text : srtToVtt(text);
            return URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
        } catch (e) {
            lastError = e;
        }
    }
    throw lastError;
}

function langLabel(code) {
    try {
        return new Intl.DisplayNames(['pt-BR'], { type: 'language' }).of(code.length === 3 ? ({ por: 'pt', pob: 'pt-BR', eng: 'en', spa: 'es', fre: 'fr', ger: 'de', ita: 'it', jpn: 'ja' }[code] || code) : code) || code;
    } catch {
        return code;
    }
}

// --- Montagem ---

export function mountPlayer(root, payload, store) {
    const { stream, preview, videoId, season, episode, addonName, videoTitle } = payload;
    const state0 = store.getState();
    const serverUrl = state0.ctx.settings.serverUrl;
    const kind = streamKind(stream);
    const backHref = `#/detail/${encodeURIComponent(preview.type)}/${encodeURIComponent(preview.id)}${preview.type !== 'movie' && videoId ? '/' + encodeURIComponent(videoId) : ''}`;
    const subtitle = [season != null && episode != null ? `T${season} E${episode}` : '', videoTitle, addonName && `via ${addonName}`].filter(Boolean).join(' · ');

    root.innerHTML = `
        <div class="player">
            <div class="player-top">
                <a class="icon-btn" href="${esc(backHref)}" aria-label="Voltar">←</a>
                <div class="player-title">
                    <strong>${esc(preview.name)}</strong>
                    <span class="muted small">${esc(subtitle)}</span>
                </div>
                <label class="subs-picker" hidden>
                    <span class="small muted">Legendas</span>
                    <select id="subs"><option value="">Desligadas</option></select>
                </label>
            </div>
            <div class="player-stage" id="stage"><div class="player-msg">Preparando stream…</div></div>
        </div>`;
    const stage = root.querySelector('#stage');
    const subsPicker = root.querySelector('.subs-picker');
    const subsSelect = root.querySelector('#subs');
    const cleanups = [];
    let destroyed = false;

    const showMessage = (html) => { stage.innerHTML = `<div class="player-msg">${html}</div>`; };

    // ---------- iframes / externos ----------
    if (kind === 'youtube') {
        const id = encodeURIComponent(stream.ytId);
        stage.innerHTML = `<iframe class="player-frame" src="https://www.youtube-nocookie.com/embed/${id}?autoplay=1" allow="autoplay; fullscreen; encrypted-media" allowfullscreen></iframe>`;
        return { destroy() {} };
    }
    if (kind === 'frame') {
        const src = safeUrl(stream.playerFrameUrl);
        stage.innerHTML = src ? `<iframe class="player-frame" src="${esc(src)}" allow="autoplay; fullscreen" allowfullscreen sandbox="allow-scripts allow-same-origin allow-presentation"></iframe>` : '';
        return { destroy() {} };
    }
    if (kind === 'external') {
        const link = safeUrl(stream.externalUrl);
        showMessage(link
            ? `<p>Este stream abre fora do app.</p><a class="btn" href="${esc(link)}" target="_blank" rel="noopener noreferrer">Abrir link externo</a>`
            : '<p>Link externo não suportado neste dispositivo.</p>');
        return { destroy() {} };
    }

    // ---------- vídeo HTML5 ----------
    const video = document.createElement('video');
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true; // sem crossOrigin: muitos hosts de vídeo não mandam CORS
    let hls = null;
    let triedTranscode = false;
    let mediaUrl = null;

    async function attach(url) {
        hls?.destroy();
        hls = null;
        stage.innerHTML = '';
        stage.appendChild(video);
        if (isHlsUrl(url) && !video.canPlayType('application/vnd.apple.mpegurl')) {
            const Hls = await loadHlsJs();
            if (destroyed) return;
            if (!Hls.isSupported()) throw new Error('HLS não suportado neste navegador.');
            hls = new Hls();
            hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) onFatal(new Error(`HLS: ${data.details}`)); });
            hls.loadSource(url);
            hls.attachMedia(video);
        } else {
            video.src = url;
        }
    }

    function onFatal(error) {
        const s = store.getState();
        // Formato que o navegador não decodifica (MKV/HEVC/AC3…): pede transcodificação ao servidor.
        if (!triedTranscode && mediaUrl && s.server.status === 'online' && !isHlsUrl(mediaUrl)) {
            triedTranscode = true;
            attach(hlsTranscodeUrl(serverUrl, mediaUrl)).catch(onFatal);
            return;
        }
        showMessage(`<p>Não foi possível reproduzir.</p><p class="muted small">${esc(error.message || error)}</p><a class="btn ghost" href="${esc(backHref)}">Escolher outro stream</a>`);
    }

    video.addEventListener('error', () => {
        const code = video.error?.code;
        onFatal(new Error({ 2: 'erro de rede', 3: 'erro de decodificação', 4: 'formato não suportado' }[code] || 'erro desconhecido'));
    });

    // Progresso → biblioteca (como o core atualiza LibraryItem.state durante o play)
    let lastSaved = 0;
    const saveProgress = (force) => {
        if (!video.duration || !isFinite(video.duration)) return;
        const now = Date.now();
        if (!force && now - lastSaved < PROGRESS_INTERVAL_MS) return;
        lastSaved = now;
        store.dispatch({ type: 'UpdateProgress', preview, videoId, season, episode, time: video.currentTime, duration: video.duration });
    };
    video.addEventListener('timeupdate', () => saveProgress(false));
    video.addEventListener('pause', () => saveProgress(true));

    // Retomar de onde parou
    video.addEventListener('loadedmetadata', () => {
        const item = store.getState().ctx.library[preview.id];
        if (item && item.videoId === videoId && item.timeOffset > 5 && item.timeOffset < video.duration - 10) {
            video.currentTime = item.timeOffset;
            flash(`Retomando de ${formatTime(item.timeOffset)}`);
        }
    }, { once: true });

    // Eventos "player" para addons que os declaram (ex.: scrobblers)
    const playerAddons = store.getState().ctx.addons.filter((a) => supports(a.manifest, 'player', preview.type, videoId));
    const sendPlayerEvent = (action) => {
        if (!playerAddons.length || !video.duration) return;
        const extra = { action, currentTime: Math.round(video.currentTime * 1000), duration: Math.round(video.duration * 1000) };
        playerAddons.forEach((a) => fetch(resourceUrl(a.transportUrl, 'player', preview.type, videoId, extra), { keepalive: true }).catch(() => {}));
    };
    video.addEventListener('play', () => sendPlayerEvent('start'));
    video.addEventListener('pause', () => { if (!video.ended) sendPlayerEvent('pause'); });
    video.addEventListener('seeked', () => sendPlayerEvent(video.paused ? 'pause' : 'start'));

    // Atalhos de teclado
    const onKey = (e) => {
        if (e.target.closest('input, select, textarea')) return;
        if (e.key === ' ' || e.key === 'k') { e.preventDefault(); video.paused ? video.play() : video.pause(); }
        else if (e.key === 'ArrowRight') video.currentTime += 10;
        else if (e.key === 'ArrowLeft') video.currentTime -= 10;
        else if (e.key === 'f') document.fullscreenElement ? document.exitFullscreen() : root.querySelector('.player').requestFullscreen();
        else if (e.key === 'Escape' && !document.fullscreenElement) location.hash = backHref;
    };
    document.addEventListener('keydown', onKey);
    cleanups.push(() => document.removeEventListener('keydown', onKey));

    function flash(text) {
        const el = document.createElement('div');
        el.className = 'player-flash';
        el.textContent = text;
        root.querySelector('.player').appendChild(el);
        setTimeout(() => el.remove(), 2500);
    }

    // ---------- legendas ----------
    let subtitleList = [];
    let currentBlob = null;
    function addSubtitles(list, origin) {
        const fresh = list.filter((s) => s && safeUrl(s.url) && !subtitleList.some((x) => x.url === s.url)).map((s) => ({ ...s, origin }));
        if (!fresh.length) return;
        subtitleList = [...subtitleList, ...fresh];
        // agrupa por idioma, idiomas preferidos primeiro, até 3 opções por idioma
        const byLang = new Map();
        subtitleList.forEach((s) => {
            const lang = (s.lang || 'und').toLowerCase();
            if (!byLang.has(lang)) byLang.set(lang, []);
            if (byLang.get(lang).length < 3) byLang.get(lang).push(s);
        });
        const rank = (l) => { const i = PREFERRED_LANGS.indexOf(l); return i === -1 ? 99 : i; };
        const langs = [...byLang.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
        const selected = subsSelect.value;
        subsSelect.innerHTML = '<option value="">Desligadas</option>' + langs.map((lang) =>
            `<optgroup label="${esc(langLabel(lang))}">${byLang.get(lang).map((s, i) =>
                `<option value="${esc(s.url)}" data-lang="${esc(lang)}">${esc(langLabel(lang))} ${i + 1} · ${esc(s.origin)}</option>`).join('')}</optgroup>`).join('');
        subsSelect.value = selected;
        subsPicker.hidden = false;
    }

    subsSelect.addEventListener('change', async () => {
        [...video.querySelectorAll('track')].forEach((t) => t.remove());
        if (currentBlob) URL.revokeObjectURL(currentBlob);
        currentBlob = null;
        const url = subsSelect.value;
        if (!url) return;
        const lang = subsSelect.selectedOptions[0]?.dataset.lang || 'und';
        try {
            const s = store.getState();
            currentBlob = await fetchSubtitleVtt(url, serverUrl, s.server.status === 'online');
            const track = document.createElement('track');
            Object.assign(track, { kind: 'subtitles', src: currentBlob, srclang: lang.slice(0, 2), label: langLabel(lang), default: true });
            video.appendChild(track);
            track.track.mode = 'showing';
        } catch (e) {
            flash(`Não foi possível carregar a legenda (${e.message})`);
        }
    });

    function loadAddonSubtitles() {
        if (Array.isArray(stream.subtitles)) addSubtitles(stream.subtitles, addonName || 'stream');
        const hints = stream.behaviorHints || {};
        const extra = {};
        if (hints.videoHash) extra.videoHash = hints.videoHash;
        if (hints.videoSize) extra.videoSize = hints.videoSize;
        if (hints.filename) extra.filename = hints.filename;
        store.getState().ctx.addons
            .filter((a) => supports(a.manifest, 'subtitles', preview.type, videoId))
            .forEach((a) => fetchResource(a, 'subtitles', preview.type, videoId, extra)
                .then((resp) => addSubtitles(Array.isArray(resp.subtitles) ? resp.subtitles : [], a.manifest.name))
                .catch(() => {}));
    }

    // ---------- resolve a fonte ----------
    (async () => {
        try {
            const s = store.getState();
            const online = s.server.status === 'online';
            if (kind === 'url') {
                const direct = safeUrl(stream.url);
                if (!direct) throw new Error('Só URLs http(s) são suportadas no navegador.');
                mediaUrl = stream.behaviorHints?.proxyHeaders && online ? proxiedUrl(serverUrl, direct, stream.behaviorHints.proxyHeaders) : direct;
            } else if (kind === 'torrent') {
                if (!online) throw new Error('Streams de torrent precisam do streaming server online (veja a página Addons).');
                showMessage('Conectando aos peers…');
                mediaUrl = await createTorrent(serverUrl, stream, { season, episode });
            } else {
                throw new Error(`Tipo de stream "${kind}" ainda não suportado no protótipo.`);
            }
            if (destroyed) return;
            await attach(mediaUrl);
            loadAddonSubtitles();
        } catch (e) {
            if (!destroyed) onFatal(e);
        }
    })();

    return {
        destroy() {
            destroyed = true;
            saveProgress(true);
            sendPlayerEvent('stop');
            cleanups.forEach((fn) => fn());
            hls?.destroy();
            video.removeAttribute('src');
            video.load();
            if (currentBlob) URL.revokeObjectURL(currentBlob);
        }
    };
}
