// Player — o papel do stremio-video: converte o Stream do addon numa URL tocável
// (direta, HLS, torrent via streaming server, YouTube) e reporta progresso.

import { fetchResource, resourceUrl, supports, streamKind, hasBridge, hasTvBridge, openBridge } from './addons.js';
import { isTv } from './tv.js';
import { esc, safeUrl, formatTime, encodePayload } from './util.js';
import { pickSimilarStream, findNextEpisode } from './episodes.js';
import { controlsMarkup, setupControls } from './player-controls.js';
import { setupTvCast } from './tv-cast.js';
import { t, lang as uiLang } from './i18n.js';
import { displayName } from './titles.js';
import { isHeavy, heavyOk, hadNoPicture, markNoPicture, markPicture, canConvert, heavyKnownBad, mustConvert } from './codecs.js';

// hls.js 1.7.5 copiado do npm (integridade sha512 conferida) para não depender de CDN externo.
const HLS_JS_URL = '/vendor/hls-1.7.5.min.js';
const PROGRESS_INTERVAL_MS = 5000;

// Vídeo que já ficou pronto na corrida entre fontes: a tela seguinte usa este mesmo elemento.
// Antes ele era jogado fora e a fonte vencedora recomeçava do zero.
let warm = null; // { url, video }
const settledFor = new Set(); // fontes instáveis já aceitas por falta de outra: não procura de novo
function takeWarm(url) {
    const w = warm;
    warm = null;
    if (!w) return null;
    if (w.url === url) return w.video;
    w.video.removeAttribute('src');
    w.video.load();
    return null;
}
const PREFERRED_LANGS = { 'pt-BR': ['pob', 'por', 'pt-br', 'pt', 'eng', 'en', 'spa', 'es'], en: ['eng', 'en', 'por', 'pob', 'pt', 'spa', 'es'], es: ['spa', 'es', 'eng', 'en', 'por', 'pob', 'pt'] }[uiLang] || ['eng', 'en'];

let hlsLoader = null;
function loadHlsJs() {
    if (window.Hls) return Promise.resolve(window.Hls);
    hlsLoader = hlsLoader ?? new Promise((resolve, reject) => {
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
        return new Intl.DisplayNames([uiLang], { type: 'language' }).of(code.length === 3 ? ({ por: 'pt', pob: 'pt-BR', eng: 'en', spa: 'es', fre: 'fr', ger: 'de', ita: 'it', jpn: 'ja' }[code] || code) : code) || code;
    } catch {
        return code;
    }
}

// --- Montagem ---

export function mountPlayer(root, payload, store) {
    const { stream, preview, videoId, season, episode, addonName, videoTitle, transportUrl, next } = payload;
    const state0 = store.getState();
    const serverUrl = state0.ctx.settings.serverUrl;
    const kind = streamKind(stream);
    const backHref = `#/detail/${encodeURIComponent(preview.type)}/${encodeURIComponent(preview.id)}${preview.type !== 'movie' && videoId ? '/' + encodeURIComponent(videoId) : ''}`;
    const subtitle = [season != null && episode != null ? t('ep.tiny', { s: season, e: episode }) : '', videoTitle, addonName && t('player.via', { a: addonName })].filter(Boolean).join(' · ');

    root.innerHTML = `
        <div class="player no-video">
            <div class="player-top">
                <a class="icon-btn" href="${esc(backHref)}" aria-label="${esc(t('common.back'))}">←</a>
                <div class="player-title">
                    <strong>${esc(displayName(preview.id, preview.name))}</strong>
                    <span class="muted small">${esc(subtitle)}</span>
                </div>
            </div>
            <div class="player-stage" id="stage"><div class="player-msg">${esc(t('player.preparing'))}</div></div>
        </div>`;
    const playerEl = root.querySelector('.player');
    const stage = root.querySelector('#stage');
    let subsPicker = null;
    let subsSelect = null;
    const cleanups = [];
    let destroyed = false;

    const showMessage = (html) => {
        playerEl.classList.add('no-video'); // esconde a barra de controles enquanto não há vídeo
        stage.innerHTML = `<div class="player-msg">${html}</div>`;
        // TV: o botão da mensagem ("Escolher outra fonte") já fica selecionado para o OK do controle.
        if (document.body.classList.contains('is-tv')) stage.querySelector('.player-msg .btn')?.focus({ preventScroll: true });
    };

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
            ? `<p>${esc(t('player.external'))}</p><a class="btn" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(t('player.openExternal'))}</a>`
            : `<p>${esc(t('player.externalUnsupported'))}</p>`);
        return { destroy() {} };
    }

    // ---------- vídeo HTML5 ----------
    const warmVideo = kind === 'url' && !payload.castTo ? takeWarm(stream.url) : null;
    const video = warmVideo || document.createElement('video');
    video.autoplay = true;
    video.playsInline = true; // sem crossOrigin: muitos hosts de vídeo não mandam CORS
    // Controles próprios (play, ±10 s, progresso, volume, legendas, velocidade, tela cheia).
    playerEl.insertAdjacentHTML('beforeend', controlsMarkup());
    subsPicker = playerEl.querySelector('.subs-picker');
    subsSelect = playerEl.querySelector('#subs');
    cleanups.push(setupControls({ player: playerEl, video, flash, onBack: () => { location.hash = backHref; } }));
    // App do Windows: enviar para smart TV por DLNA (o servidor local converte o vídeo).
    const MAX_TV_SWITCHES = 2; // trocas automáticas seguidas por fonte lenta na TV
    // payload.castTo: veio de uma troca automática de fonte enquanto a TV tocava; a nova
    // fonte vai direto para a TV, sem tocar na janela.
    const tvCast = setupTvCast({
        player: playerEl, video, getUrl: () => mediaUrl, title: displayName(preview.id, preview.name), flash,
        mediaKey: videoId || preview.id,
        onCast: () => { stopRace(); hls?.stopLoad(); },
        onPosition: (p) => onTvPosition(p),
        onEnded: (deviceId) => !!upNext && upNext.tvEnded(deviceId),
        onCastEnd: () => {
            tvPos = null;
            if (destroyed) return;
            if (hls) hls.startLoad(video.currentTime);
            else if (payload.castTo && mediaUrl && !video.src) startHere(payload.startAt || 0); // TV parada: assiste aqui
        },
        onSlow: (deviceId, at) => switchForTv(deviceId, at),
        canSwitch: (payload.tvSwitches || 0) < MAX_TV_SWITCHES
    });
    cleanups.push(tvCast.destroy);
    let hls = null;
    let upNext = null;
    let tvPos = null; // { position, duration, playing, deviceId } enquanto o filme está na TV
    let sourceInfo = null; // codecs reais do arquivo (app do Windows)
    let triedTranscode = false;
    let mediaUrl = null;
    let bridgeBytes = 0;
    let viaTvBridge = false; // o vídeo está vindo pela ponte do app da TV
    const BRIDGE_OK_KEY = 'vplus.tvBridgeOk';
    const bridgeWorks = () => { try { return !!localStorage.getItem(BRIDGE_OK_KEY); } catch { return false; } };

    async function attach(url, startAt = 0) {
        hls?.destroy();
        hls = null;
        stage.innerHTML = '';
        stage.appendChild(video);
        playerEl.classList.remove('no-video');
        attachedAt = lastSign = Date.now();
        if (video === warmVideo && !warmUsed) { // já carregado e no ponto certo
            warmUsed = true;
            video.muted = localStorage.getItem('vplus.muted') === '1';
            autoStart();
            return;
        }
        playerEl.classList.add('is-loading');
        // Na TV box o HLS nativo fica na menor qualidade; pela ponte dá para usar o hls.js.
        if (isHlsUrl(url) && (viaTvBridge || !video.canPlayType('application/vnd.apple.mpegurl'))) {
            const Hls = await loadHlsJs();
            if (destroyed) return;
            if (!Hls.isSupported()) throw new Error('HLS não suportado neste navegador.');
            // Convertendo aqui: um pedaço pode levar mais que os 10 s padrão para ficar pronto.
            const patient = convertId ? { fragLoadPolicy: { default: { maxTimeToFirstByteMs: 60000, maxLoadTimeMs: 120000, timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 8000 } } } } : {};
            // TV box: pouca memória, e já começa na qualidade boa em vez de subir aos poucos.
            const tvBox = viaTvBridge ? { backBufferLength: 20, maxBufferLength: 40, maxMaxBufferLength: 60, maxBufferSize: 40e6, abrEwmaDefaultEstimate: 5e6 } : {};
            hls = new Hls({ ...patient, ...tvBox, ...(startAt > 0 ? { startPosition: startAt } : {}) });
            let mediaFixes = 0;
            hls.on(Hls.Events.FRAG_LOADED, () => { lastSign = Date.now(); });
            hls.on(Hls.Events.ERROR, (_, data) => {
                if (!data.fatal || destroyed) return;
                if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaFixes++ < 2) { hls.recoverMediaError(); return; }
                onFatal(new Error(`HLS: ${data.details}`));
            });
            hls.loadSource(url);
            hls.attachMedia(video);
        } else {
            if (startAt > 0) video.addEventListener('loadedmetadata', () => { video.currentTime = startAt; }, { once: true });
            video.src = url;
        }
        autoStart();
    }

    // ---------- começar sozinho ----------
    // O atributo autoplay não basta: Edge/Chrome às vezes bloqueiam vídeo com som que começa
    // sozinho (o vídeo fica parado em 0:00 até apertar Enter). Então mandamos tocar; se o
    // navegador recusar, começa sem som (sempre permitido) e o som volta no primeiro toque/tecla.
    let warmUsed = false;
    let autoStarted = false;
    function autoStart() {
        if (destroyed) return;
        const p = video.play();
        if (!p || !p.catch) return;
        p.catch((err) => {
            if (destroyed || err?.name !== 'NotAllowedError') return; // fonte ainda carregando etc.: o canplay tenta de novo
            video.muted = true;
            video.play().then(() => {
                flash(t('player.mutedAutoplay'), 5000);
                const unmute = () => {
                    video.muted = false;
                    ['keydown', 'pointerdown'].forEach((ev) => document.removeEventListener(ev, unmute, true));
                };
                ['keydown', 'pointerdown'].forEach((ev) => document.addEventListener(ev, unmute, true));
                cleanups.push(unmute);
            }).catch(() => {});
        });
    }
    // A fonte demorou a ficar pronta: assim que der para tocar, toca (só antes do 1º play).
    video.addEventListener('canplay', () => {
        if (autoStarted || everPlayed || !video.paused || destroyed) return;
        autoStarted = true;
        autoStart();
    });

    function onFatal(error) {
        if (gaveUp || tvCast.active()) return;
        // Formato que o navegador não decodifica (MKV/HEVC/AC3…): pede conversão ao servidor.
        if (tryConvert(0, error)) return;
        const fail = () => failMessage(error.message || error);
        // Antes de mostrar o erro, tenta sozinho a próxima fonte do mesmo addon (a pessoa não precisa escolher).
        if (!switching && !destroyed) { switchSource('dead', fail); return; }
        fail();
    }

    // ---------- recuperação de travamento ----------
    // Hosts de vídeo HTTP costumam segurar/derrubar a conexão no meio do filme; o Chromium
    // então fica em "waiting" para sempre. Se o tempo não andar por STALL_MS com o vídeo
    // tocando, pula buracos no buffer ou reabre a fonte na mesma posição.
    const STALL_MS = hasBridge() ? 20000 : 8000; // com a ponte, quem reconecta com a fonte é o servidor local
    const MAX_RECOVERIES = 6;
    let lastTime = -1;
    let lastMove = Date.now();
    let recoveries = 0;
    let lastBufEnd = 0;
    const bufferedEnd = () => {
        for (let i = 0; i < video.buffered.length; i++) {
            if (video.buffered.start(i) <= video.currentTime + 0.5 && video.buffered.end(i) >= video.currentTime) return video.buffered.end(i);
        }
        return video.currentTime;
    };
    const stallTimer = setInterval(() => {
        if (destroyed || converting || !mediaUrl || video.paused || video.ended || video.seeking) return;
        // Antes do primeiro play quem cuida é o slowCheck (corrida + troca). Recarregar aqui
        // reiniciava a conexão a cada 8 s, renovava o lastSign e a troca de fonte nunca vinha;
        // com HLS o ciclo era infinito.
        if (!everPlayed) return;
        if (video.currentTime !== lastTime) {
            lastTime = video.currentTime;
            lastMove = Date.now();
            lastBufEnd = bufferedEnd();
            if (video.readyState >= 3) recoveries = 0;
            return;
        }
        if (video.readyState >= 3 || Date.now() - lastMove < STALL_MS) return;
        lastMove = Date.now();
        // 1) buraco pequeno no buffer: pula para o próximo trecho já baixado
        for (let i = 0; i < video.buffered.length; i++) {
            const start = video.buffered.start(i);
            if (start > video.currentTime && start - video.currentTime < 2) {
                video.currentTime = start + 0.05;
                return;
            }
        }
        // 2) ainda está chegando dados (fonte só lenta): não derruba o que já baixou, só espera.
        //    Recarregar aqui deixava a tela preta e voltava ao zero do buffer a cada 8 s.
        const bufEnd = bufferedEnd();
        const arriving = bufEnd > lastBufEnd + 0.5;
        lastBufEnd = bufEnd;
        if (arriving) return;
        if (recoveries >= MAX_RECOVERIES) {
            switchSource('dead');
            return;
        }
        recoveries++;
        recoverStream();
    }, 1000);
    cleanups.push(() => clearInterval(stallTimer));

    // ---------- fonte lenta ----------
    // Muitos hosts levam 5–7 s só para responder. Trocar cedo demais piora: cada troca paga essa
    // espera de novo, e abrir várias fontes juntas divide a banda (na TV box, também o único
    // decodificador de vídeo). Por isso: paciência com a atual, no máximo UMA alternativa em
    // paralelo e um limite de trocas, para nunca ficar procurando sem fim.
    const RACE_AFTER_MS = 10000;
    // Na TV sem a ponte o navegador faz 3 ou 4 pedidos em sequência (começo, índice no fim, volta,
    // ponto onde parou), cada um paga a demora do host, e não avisa nada até terminar. Trocar aos
    // 25 s derrubava a fonte que estava quase começando, e a próxima recomeçava tudo do zero.
    const HARD_SWITCH_MS = isTv && !hasBridge() ? 55000 : 25000; // sem nenhum sinal por este tempo: troca
    const MAX_START_MS = 75000;      // chegando dados, mas sem começar
    const MAX_START_TRIES = 4;       // fontes testadas até o filme começar
    const OPEN_RACE_MS = hasTvBridge() ? 4000 : RACE_AFTER_MS; // na TV a ponte só responde com o filme pronto para tocar
    const OPEN_AT_ONCE = hasTvBridge() ? 3 : 2; // fontes disputando ao mesmo tempo
    const RESERVE_MS = 10000;        // com uma fonte instável na mão, quanto espera por uma melhor
    const MAX_OPEN_TRIES = 10;       // com a ponte, fontes que ela pode tentar abrir numa rodada
    const GIVE_UP_MS = 75000;        // tempo total procurando, somando as trocas
    const MAX_SLOW_SWITCHES = 2;     // trocas por lentidão no meio do mesmo filme
    const searchAt = payload.searchAt || Date.now();
    const startTries = payload.startTries || 1;
    const keyOf = (s) => s.url || s.infoHash || '';
    const tried = new Set([...(payload.tried || []), keyOf(stream)].filter(Boolean));
    const isOnline = () => store.getState().server.status === 'online';
    const QUALITY_RANK = (s) => {
        const txt = `${s.name || ''} ${s.title || s.description || ''} ${s.behaviorHints?.filename || ''}`.toLowerCase();
        if (/2160p|4k|uhd/.test(txt)) return 4;
        if (/1080p/.test(txt)) return 3;
        if (/720p/.test(txt)) return 2;
        if (/480p|sd\b/.test(txt)) return 1;
        return 2.5;
    };
    const AUDIO = (s) => {
        const txt = `${s.name || ''} ${s.title || s.description || ''}`.toLowerCase();
        return /dual|multi/.test(txt) ? 'dual' : /dublad|dubbed|\bdub\b/.test(txt) ? 'dub' : /legendad|subbed|\bleg\b/.test(txt) ? 'leg' : '';
    };
    let altsPromise = null;
    const getAlts = () => (altsPromise = altsPromise ?? (async () => {
        const addon = store.getState().ctx.addons.find((a) => a.transportUrl === transportUrl);
        if (!addon) return [];
        const resp = await fetchResource(addon, 'stream', preview.type, videoId).catch(() => null);
        const cur = QUALITY_RANK(stream);
        const audio = AUDIO(stream);
        const online = isOnline();
        const soundOnly = (s) => hadNoPicture(s) || (isHeavy(s) && !heavyOk(online));
        return (Array.isArray(resp?.streams) ? resp.streams : [])
            .filter((s) => s && keyOf(s) && keyOf(s) !== keyOf(stream) && ['url', 'torrent'].includes(streamKind(s)))
            .map((s, i) => {
                const r = QUALITY_RANK(s);
                // mesmo áudio (dublado/legendado) primeiro; depois as que tocam direto; depois
                // qualidade igual ou um pouco menor (mais leve), e só por último maior
                // fontes que ficam só no som (HEVC/4K num navegador que não mostra) vão para o fim
                const score = (soundOnly(s) ? 1000 : 0) + (AUDIO(s) !== audio ? 100 : 0) + (s.behaviorHints?.notWebReady ? 10 : 0) + (r <= cur ? cur - r : 5 + r - cur);
                return { s, i, score };
            })
            .sort((x, y) => x.score - y.score || x.i - y.i)
            .map((x) => x.s);
    })());
    if (transportUrl) getAlts();
    const freshAlts = async () => (await getAlts()).filter((s) => !tried.has(keyOf(s)) && (streamKind(s) !== 'torrent' || isOnline()));

    let attachedAt = Date.now();
    let stalls = [];          // [{ at, ms }]
    let waitingSince = 0;
    let everPlayed = false;
    let switching = false;
    let lastSign = Date.now();
    ['progress', 'loadedmetadata', 'loadeddata', 'canplay', 'seeked'].forEach((ev) => video.addEventListener(ev, () => { lastSign = Date.now(); }));
    video.addEventListener('waiting', () => { if (everPlayed && !video.seeking) waitingSince = Date.now(); });
    video.addEventListener('playing', () => {
        everPlayed = true;
        if (viaTvBridge) { try { localStorage.setItem(BRIDGE_OK_KEY, '1'); } catch { /* sem armazenamento */ } }
        stopRace();
        playerEl.classList.remove('is-loading');
        if (!waitingSince) return;
        const ms = Date.now() - waitingSince;
        waitingSince = 0;
        if (ms < 1500) return;
        const now = Date.now();
        stalls = [...stalls.filter((x) => now - x.at < 120000), { at: now, ms }];
        const total = stalls.reduce((n, x) => n + x.ms, 0);
        if (stalls.length >= 4 || total >= 25000) slowSwitch();
    });

    // ---------- só som, tela preta ----------
    // O navegador (ou a TV box) toca o áudio mas não decodifica a imagem (HEVC/x265, 10 bits,
    // 4K…): o tempo anda e a largura do vídeo fica 0 (ou nenhum quadro é decodificado).
    // Troca sozinho para outra fonte; só sem alternativa avisa e oferece o player da TV.
    // TV box fraca (BTV) demora a ligar o decodificador de imagem: nos primeiros segundos a
    // largura/contagem de quadros ainda vem 0 mesmo com o vídeo aparecendo. Por isso só julga
    // depois de 4s tocando e só se continuar sem imagem numa segunda leitura, 2s depois.
    // Conta o tempo tocado desde que este vídeo começou (ou desde o último salto), não a posição
    // do filme: ao "Continuar de 58 min" o currentTime já começa alto.
    let picChecked = false;
    let suspectAt = 0;
    let suspectFrames = 0;
    let playedFrom = -1;
    video.addEventListener('seeking', () => { playedFrom = -1; suspectAt = 0; });
    const picCheck = setInterval(() => {
        if (destroyed || picChecked || switching || converting || !mediaUrl || video.paused) return;
        if (playedFrom < 0) { playedFrom = video.currentTime; return; }
        if (video.currentTime - playedFrom < 4) return;
        const frames = video.webkitDecodedFrameCount;
        // No HLS nativo do Android os contadores ficam sempre em 0, até o do som: aí vale só a largura.
        const counting = frames > 0 || !(video.webkitAudioDecodedByteCount === 0);
        const hasPicture = video.videoWidth > 0 && !(typeof frames === 'number' && frames === 0 && counting);
        if (hasPicture) {
            picChecked = true;
            clearInterval(picCheck);
            if (!triedTranscode) markPicture(stream);
            return;
        }
        if (!suspectAt) { suspectAt = video.currentTime; suspectFrames = frames || 0; return; }
        if (video.currentTime - suspectAt < 2) return;
        // Quadros chegando (mesmo com a largura ainda 0): tem imagem.
        if (typeof frames === 'number' && frames > suspectFrames) { suspectAt = 0; return; }
        picChecked = true;
        clearInterval(picCheck);
        noPicture();
    }, 1000);
    cleanups.push(() => clearInterval(picCheck));

    function noPicture() {
        markNoPicture(stream, isHeavy(stream) || (!!sourceInfo && sourceInfo.codec === 'hevc')); // da próxima vez já começa convertendo (ou nem escolhe esta fonte)
        // App do Windows/servidor ligado: converte o vídeo para um formato que aparece.
        if (tryConvert(video.currentTime)) return;
        noPictureFallback();
    }

    // ---------- conversão (HEVC/x265, 10 bits, 4K → H.264) ----------
    let convertId = null;
    let converting = false;
    function tryConvert(at, cause) {
        if (triedTranscode || !mediaUrl || isHlsUrl(mediaUrl) || destroyed) return false;
        if (tvCast.active()) return false;
        // 1) o próprio V+ (app do Windows); 2) o servidor do Stremio, se estiver ligado.
        if (!canConvert() || !/^https?:/.test(mediaUrl)) {
            if (store.getState().server.status !== 'online') return false;
            triedTranscode = true;
            attach(hlsTranscodeUrl(serverUrl, mediaUrl)).then(() => { if (at > 0) video.currentTime = at; }).catch(onFatal);
            return true;
        }
        triedTranscode = true;
        converting = true;
        stopRace();
        video.pause();
        video.removeAttribute('src');
        video.load();
        showMessage(`<p>${esc(t('player.converting'))}</p><p class="muted small">${esc(t('player.convertingSub'))}</p><div class="pc-spinner"></div>`);
        (async () => {
            const resp = await fetch('/play/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: mediaUrl }) });
            const body = await resp.json().catch(() => ({}));
            if (!resp.ok || !body.playlist) throw new Error(body.err || `HTTP ${resp.status}`);
            if (destroyed) { fetch(`/play/${body.id}/stop`, { method: 'POST' }).catch(() => {}); return; }
            convertId = body.id;
            lastSign = Date.now();
            if (tvCast.active()) return; // mandou para a TV nesse meio-tempo
            await attach(new URL(body.playlist, location.href).href, at > 1 ? at : 0);
        })().then(() => { converting = false; }).catch((e) => {
            converting = false;
            if (destroyed) return;
            // Não deu para converter: segue o caminho antigo (outra fonte ou aviso).
            if (cause) onFatal(cause);
            else noPictureFallback(e);
        });
        return true;
    }
    cleanups.push(() => { if (convertId) fetch(`/play/${convertId}/stop`, { method: 'POST', keepalive: true }).catch(() => {}); });

    function noPictureFallback() {
        video.pause();
        // Outra fonte do mesmo addon que mostre imagem: troca sem perguntar.
        if (!switching && !destroyed) {
            switching = true;
            freshAlts().catch(() => []).then((alts) => {
                if (destroyed) return;
                switching = false;
                const alt = alts.find((s) => !hadNoPicture(s) && (!isHeavy(s) || heavyOk(isOnline())));
                if (alt) goTo(alt, 'nopic', video.currentTime > 1 ? video.currentTime : targetTime());
                else noPictureMessage();
            });
            return;
        }
        noPictureMessage();
    }

    function noPictureMessage() {
        const tv = window.VPlusTV;
        const canExternal = !!(tv && typeof tv.openVideo === 'function' && /^https?:/.test(mediaUrl));
        saveProgress(true);
        showMessage(`<p>${esc(t('player.noPicture'))}</p><p class="muted small">${esc(t('player.noPictureSub'))}</p>
            <div class="player-msg-actions">
                ${canExternal ? `<button class="btn" type="button" data-pm="external">${esc(t('player.openTvPlayer'))}</button>` : ''}
                <a class="btn ${canExternal ? 'ghost' : ''}" href="${esc(backHref)}">${esc(t('player.otherStream'))}</a>
            </div>`);
        stage.querySelector('[data-pm="external"]')?.addEventListener('click', () => {
            const ok = tv.openVideo(mediaUrl, displayName(preview.id, preview.name));
            if (!ok) flash(t('player.noTvPlayer'));
        });
    }

    /** Ponto onde o vídeo deve continuar (posição atual, ou onde parou da última vez). */
    const targetTime = () => {
        if (everPlayed || video.currentTime > 1) return video.currentTime;
        if (payload.startAt > 0) return payload.startAt;
        const item = store.getState().ctx.library[preview.id];
        return item && item.videoId === videoId && item.timeOffset > 5 ? item.timeOffset : 0;
    };

    let racers = [];
    let racing = false;
    function stopRace() {
        racing = false;
        racers.forEach(({ v }) => { v.removeAttribute('src'); v.load(); });
        racers = [];
    }
    cleanups.push(stopRace);
    async function startRace() {
        // Com a ponte, quem testa outra fonte é o openFirst; na TV box só há um decodificador.
        if (racing || switching || destroyed || isTv || hasBridge() || triesLeft() <= 0) return;
        racing = true;
        const alts = (await freshAlts())
            .filter((s) => streamKind(s) === 'url' && !s.behaviorHints?.notWebReady && safeUrl(s.url) && !isHlsUrl(s.url) && !hadNoPicture(s) && (!isHeavy(s) || heavyOk(isOnline())))
            .slice(0, 1);
        if (!racing || destroyed || switching) return;
        if (!alts.length) return; // nada para testar: os prazos normais continuam valendo
        const at = targetTime();
        racers = alts.map((s) => {
            const v = document.createElement('video');
            v.muted = true;
            v.preload = 'auto';
            const direct = safeUrl(s.url);
            let positioned = !(at > 0);
            v.addEventListener('loadedmetadata', () => {
                if (at > 0 && at < v.duration - 10) v.currentTime = at; else positioned = true;
            }, { once: true });
            const check = () => {
                if (v.seeking) return;
                if (!positioned && Math.abs(v.currentTime - at) < 2) positioned = true;
                if (racing && positioned && v.readyState >= 3) {
                    racers = racers.filter((r) => r.v !== v); // este continua carregado para a próxima tela
                    if (v.src === direct) warm = { url: s.url, video: v };
                    stopRace();
                    goTo(s, 'slow', at);
                }
            };
            ['canplay', 'seeked', 'progress'].forEach((ev) => v.addEventListener(ev, check));
            v.src = s.behaviorHints?.proxyHeaders && isOnline() ? proxiedUrl(serverUrl, direct, s.behaviorHints.proxyHeaders) : direct;
            return { v, s };
        });
    }

    const triesLeft = () => (Date.now() - searchAt > GIVE_UP_MS ? 0 : MAX_START_TRIES - startTries);

    // Nunca começou e não há mais o que tentar: diz isso e oferece saída, em vez de carregar para sempre.
    let gaveUp = false;
    function giveUp(error) {
        if (gaveUp || everPlayed || destroyed) return;
        gaveUp = true;
        clearInterval(slowCheck);
        stopRace();
        video.removeAttribute('src');
        video.load();
        hls?.destroy();
        hls = null;
        failMessage(error?.message || t('player.gaveUp'));
    }
    function failMessage(detail) {
        showMessage(`<p>${esc(t('player.failed'))}</p><p class="muted small">${esc(detail)}</p>
            <div class="player-msg-actions">
                <button class="btn" type="button" data-pm="retry">${esc(t('player.retry'))}</button>
                <a class="btn ghost" href="${esc(backHref)}">${esc(t('player.otherStream'))}</a>
            </div>`);
        stage.querySelector('[data-pm="retry"]').addEventListener('click', () => {
            const at = targetTime();
            // "n" só muda o endereço, para a tela ser montada de novo.
            location.replace(`#/player?p=${encodePayload({ ...payload, startAt: at > 0 ? at : undefined, tried: undefined, searchAt: undefined, startTries: undefined, slowSwitches: undefined, castTo: undefined, n: Date.now() })}`);
        });
    }

    const slowCheck = setInterval(() => {
        if (destroyed || switching || converting || !mediaUrl || tvCast.active()) return;
        if (payload.castTo && !video.src && !hls) return; // fonte só na TV: nada tocando aqui para julgar
        const ready = video.readyState >= 3;
        if (!everPlayed) {
            if (ready || video.paused && video.currentTime > 0) { stopRace(); return; }
            // antes de começar (torrent precisa de tempo para achar peers: aí não corre)
            if (kind !== 'url') return;
            const now = Date.now();
            // Ponte da TV: o <video> não avisa nada até ter o índice inteiro, mas ela sabe se está chegando.
            const got = viaTvBridge ? window.VPlusTV.sourceBytes?.(mediaUrl) : 0;
            if (got > bridgeBytes) { bridgeBytes = got; lastSign = now; }
            if (now - attachedAt > RACE_AFTER_MS) startRace();
            // Convertendo: o primeiro pedaço demora mais, e trocar de fonte recomeçaria tudo.
            if (now - lastSign > (triedTranscode ? 75000 : HARD_SWITCH_MS)
                || (!triedTranscode && now - attachedAt > MAX_START_MS)) switchSource('slow', giveUp);
        } else if (waitingSince && !video.paused) {
            const ms = Date.now() - waitingSince;
            if (ms > RACE_AFTER_MS && slowLeft()) startRace();
            if (ms > (triedTranscode ? 75000 : 30000)) slowSwitch();
        } else if (racing) {
            stopRace();
        }
    }, 1000);
    cleanups.push(() => clearInterval(slowCheck));

    const slowLeft = () => (payload.slowSwitches || 0) < MAX_SLOW_SWITCHES;
    /** A fonte não acompanha o filme: outra, de preferência mais leve. Depois de 2 trocas, só espera. */
    function slowSwitch() {
        if (slowLeft()) { switchSource('slow'); return; }
        stalls = [];
        if (waitingSince) waitingSince = Date.now();
    }

    function goTo(alt, reason, at = targetTime()) {
        if (switching || destroyed) return;
        switching = true;
        stopRace();
        // Escolhida antes de o filme começar: para quem assiste, é só o filme abrindo.
        if (reason !== 'opened') flash(t(reason === 'nopic' ? 'player.noPictureSwitch' : reason === 'dead' && !everPlayed ? 'player.autoSwitch' : 'player.slowSwitch', { s: alt.name || addonName || '' }));
        const castTo = reason === 'tvslow' ? payload.castTo : undefined; // só a troca da TV continua na TV
        const tvSwitches = reason === 'tvslow' ? payload.tvSwitches : undefined;
        if (reason !== 'nopic') saveProgress(true); // não grava a fonte sem imagem como "última usada"
        const started = everPlayed || reason === 'tvslow';
        const nextPayload = {
            ...payload,
            searchAt: started ? undefined : searchAt,
            startTries: started ? undefined : startTries + 1,
            slowSwitches: (payload.slowSwitches || 0) + (started && reason === 'slow' ? 1 : 0),
            stream: alt, startAt: at > 0 ? at : undefined, tried: [...tried, keyOf(alt)].filter(Boolean), castTo, tvSwitches
        };
        setTimeout(() => { if (!destroyed) location.replace(`#/player?p=${encodePayload(nextPayload)}`); }, reason === 'opened' ? 0 : 300);
    }

    // TV: a fonte não acompanha o filme. Outra do mesmo addon, preferindo o que a TV toca sem
    // converter e baixa mais leve: 1080p/720p em H.264/x264 antes de 4K e HEVC/x265.
    async function switchForTv(deviceId, at) {
        if (switching || destroyed || !deviceId) return false;
        const alts = await freshAlts().catch(() => []);
        if (destroyed) return false;
        const audio = AUDIO(stream);
        const tvScore = (s) => (AUDIO(s) !== audio ? 100 : 0) + (isHeavy(s) ? 10 : 0) + (QUALITY_RANK(s) >= 4 ? 5 : 0) + (QUALITY_RANK(s) < 2 ? 3 : 0);
        const alt = alts.map((s, i) => ({ s, i })).sort((x, y) => tvScore(x.s) - tvScore(y.s) || x.i - y.i)[0]?.s;
        if (!alt) return false;
        payload.castTo = deviceId;
        payload.tvSwitches = (payload.tvSwitches || 0) + 1;
        goTo(alt, 'tvslow', at);
        return true;
    }

    async function switchSource(reason, onNoAlt) {
        if (switching || destroyed) return;
        switching = true;
        let alts = !everPlayed && triesLeft() <= 0 ? [] : await freshAlts().catch(() => []);
        if (destroyed) return;
        switching = false;
        if (reason === 'slow' && everPlayed) {
            // Lenta para esta qualidade: a mais leve primeiro (1080p → 720p), não outra igual.
            const cur = QUALITY_RANK(stream);
            const lighter = alts.filter((s) => QUALITY_RANK(s) < cur);
            alts = [...lighter, ...alts.filter((s) => !lighter.includes(s))];
        }
        if (!alts[0]) {
            stalls = [];
            lastSign = Date.now();
            if (waitingSince) waitingSince = Date.now();
            if (onNoAlt) onNoAlt();
            else flash(t(reason === 'dead' ? 'player.errNetwork' : 'player.slowNoAlt'));
            return;
        }
        goTo(alts[0], reason);
    }

    function recoverStream() {
        const at = video.currentTime;
        if (hls) {
            // hls.js: tenta recarregar os fragmentos e, se for erro de mídia, reconstrói o buffer
            if (recoveries % 2) hls.startLoad(at); else hls.recoverMediaError();
            return;
        }
        const resume = () => {
            if (at > 0) video.currentTime = at;
            video.play().catch(() => {});
        };
        video.addEventListener('loadedmetadata', resume, { once: true });
        video.src = video.currentSrc || mediaUrl; // nova conexão com o servidor do vídeo
        video.load();
    }

    video.addEventListener('error', () => {
        // Alguns WebViews de TV box disparam "error" sem erro nenhum (video.error vazio) e o vídeo
        // continua tocando normalmente. Só um erro de verdade derruba o player.
        if (!video.error || converting || tvCast.active()) return;
        // Erro de rede no meio do vídeo: reconecta antes de desistir.
        if (video.error?.code === 2 && video.currentTime > 0 && recoveries < MAX_RECOVERIES && !hls) {
            recoveries++;
            recoverStream();
            return;
        }
        const code = video.error?.code;
        // Navegador da TV que não deixa ler da ponte (nunca funcionou neste aparelho): usa o endereço original.
        if (viaTvBridge && !everPlayed && !bridgeWorks()) {
            viaTvBridge = false;
            mediaUrl = safeUrl(stream.url);
            attach(mediaUrl).catch(onFatal);
            return;
        }
        const err = new Error({ 2: t('player.errNetwork'), 3: t('player.errDecode'), 4: t('player.errFormat') }[code] || t('player.errUnknown'));
        if (code === 2 && !switching) { switchSource('dead', () => onFatal(err)); return; }
        onFatal(err);
    });

    // Progresso → biblioteca (como o core atualiza LibraryItem.state durante o play)
    let lastSaved = 0;
    const saveProgress = (force) => {
        if (!video.duration || !isFinite(video.duration) || tvCast.active() || !everPlayed) return;
        const now = Date.now();
        if (!force && now - lastSaved < PROGRESS_INTERVAL_MS) return;
        lastSaved = now;
        store.dispatch({ type: 'UpdateProgress', preview, videoId, season, episode, videoTitle, next, source: { stream, addonName, transportUrl }, time: video.currentTime, duration: video.duration });
    };
    // Enquanto passa na TV, o "Continuar assistindo" acompanha a posição de lá.
    function onTvPosition(p) {
        tvPos = p;
        if (p.duration > 0 && p.position > 0 && Date.now() - lastSaved >= PROGRESS_INTERVAL_MS) {
            lastSaved = Date.now();
            store.dispatch({ type: 'UpdateProgress', preview, videoId, season, episode, videoTitle, next, source: { stream, addonName, transportUrl }, time: p.position, duration: p.duration });
            // Parou na TV: continua aqui do mesmo ponto.
            if (video.duration && Math.abs(video.currentTime - p.position) > 15) video.currentTime = Math.min(p.position, video.duration - 1);
        }
        upNext?.onTime();
    }
    video.addEventListener('timeupdate', () => saveProgress(false));
    video.addEventListener('pause', () => saveProgress(true));

    // ---------- próximo episódio ----------
    // Nos últimos segundos aparece "Próximo episódio": clicar vai na hora; senão a barra
    // enche e troca sozinho. A fonte é buscada antes, no mesmo addon, a mais parecida com a atual.
    if (preview.type !== 'movie' && season != null) { upNext = setupUpNext(); cleanups.push(upNext.destroy); }

    function setupUpNext() {
        const SHOW_BEFORE_S = 30;   // aparece quando faltam 30 s
        const PREFETCH_BEFORE_S = 90;
        const COUNTDOWN_MS = 10000; // barra de 10 s até trocar sozinho
        playerEl.insertAdjacentHTML('beforeend', `
            <div class="up-next" hidden>
                <div class="up-next-info">
                    <span class="up-next-label">${esc(t('next.label'))}</span>
                    <strong class="up-next-title"></strong>
                </div>
                <button class="up-next-go" type="button"><i class="up-next-bar"></i><span class="up-next-text">▶ ${esc(t('next.label'))}</span></button>
                <button class="up-next-close" type="button" aria-label="${esc(t('next.close'))}" title="${esc(t('next.close'))}">✕</button>
            </div>`);
        const card = playerEl.querySelector('.up-next');
        const titleEl = card.querySelector('.up-next-title');
        const labelEl = card.querySelector('.up-next-label');
        const bar = card.querySelector('.up-next-bar');
        const goBtn = card.querySelector('.up-next-go');
        const goText = card.querySelector('.up-next-text');
        // Botão ⏭ fixo na barra de controles: só aparece se a série tiver um próximo episódio.
        const barBtn = playerEl.querySelector('[data-pc="next"]');
        let target = null;    // Promise<{ next, payload|null }>
        let shown = false;
        let dismissed = false;
        let going = false;
        let elapsed = 0;
        let lastTick = 0;
        let noNext = false;

        const resolveNext = () => (target = target ?? (async () => {
            const state = store.getState();
            const nx = next?.videoId ? next : await findNextEpisode(state, preview.type, preview.id, videoId).catch(() => undefined);
            if (!nx) return { next: null, payload: null };
            const serverOnline = state.server.status === 'online';
            const addons = state.ctx.addons.filter((a) => supports(a.manifest, 'stream', preview.type, nx.videoId));
            // mesmo addon primeiro, depois os outros
            addons.sort((a, b) => (b.transportUrl === transportUrl) - (a.transportUrl === transportUrl));
            let found = null;
            for (const a of addons) {
                const resp = await fetchResource(a, 'stream', preview.type, nx.videoId).catch(() => null);
                const s = pickSimilarStream(Array.isArray(resp?.streams) ? resp.streams : [], stream, serverOnline);
                if (s) { found = { stream: s, addon: a }; break; }
            }
            if (!found) return { next: nx, payload: null };
            const after = await findNextEpisode(store.getState(), preview.type, preview.id, nx.videoId).catch(() => undefined);
            return {
                next: nx,
                payload: {
                    stream: found.stream, preview, videoId: nx.videoId, season: nx.season, episode: nx.episode,
                    addonName: found.addon.manifest.name, transportUrl: found.addon.transportUrl, videoTitle: nx.title, next: after
                }
            };
        })());

        const label = (nx) => [t('ep.tiny', { s: nx.season, e: nx.episode }), nx.title].filter(Boolean).join(' · ');
        const setBarBtn = (nx) => {
            if (!barBtn) return;
            barBtn.hidden = !nx;
            if (nx) { barBtn.title = `${t('next.label')}: ${label(nx)}`; barBtn.setAttribute('aria-label', barBtn.title); }
        };
        if (next?.videoId) { titleEl.textContent = label(next); setBarBtn(next); }
        else {
            findNextEpisode(store.getState(), preview.type, preview.id, videoId)
                .then((nx) => { if (!destroyed) setBarBtn(nx); })
                .catch(() => {});
        }

        function show() {
            if (shown || noNext) return;
            shown = true;
            elapsed = 0;
            lastTick = performance.now();
            bar.style.width = '0%';
            card.hidden = false;
            // TV: o OK do controle já vai para o próximo episódio.
            if (document.body.classList.contains('is-tv') && !playerEl.contains(document.activeElement)) goBtn.focus({ preventScroll: true });
            resolveNext().then((r) => {
                if (!r.next) { noNext = true; hide(); return; } // último episódio: nada a mostrar
                titleEl.textContent = label(r.next);
            });
        }
        function hide() {
            shown = false;
            card.hidden = true;
        }

        async function go(tvDevice = tvPos?.deviceId) {
            if (going) return;
            going = true;
            goBtn.disabled = true;
            if (barBtn) barBtn.disabled = true;
            bar.style.width = '100%';
            goText.textContent = t('next.finding');
            if (!shown) flash(t('next.finding'), 15000);
            const r = await resolveNext();
            if (destroyed) return;
            if (r.payload) {
                // Estava na TV: o próximo episódio também vai para ela.
                location.hash = `#/player?p=${encodePayload(tvDevice ? { ...r.payload, castTo: tvDevice } : r.payload)}`;
            } else if (r.next) {
                flash(t('next.none'));
                location.hash = `#/detail/${encodeURIComponent(preview.type)}/${encodeURIComponent(preview.id)}/${encodeURIComponent(r.next.videoId)}`;
            } else {
                going = false;
                goBtn.disabled = false;
                setBarBtn(null);
                hide();
            }
        }

        // App do Windows: já abre a fonte do próximo episódio, para ele começar na hora.
        let warmed = false;
        function warmUpNext(r) {
            const url = r.payload && streamKind(r.payload.stream) === 'url' && safeUrl(r.payload.stream.url);
            if (warmed || destroyed || !url || !hasBridge()) return;
            warmed = true;
            openBridge(r.payload.stream).catch(() => {});
        }

        const onTime = () => {
            const duration = tvPos ? tvPos.duration : video.duration;
            if (!duration || !isFinite(duration) || duration < 120) return;
            const remaining = duration - (tvPos ? tvPos.position : video.currentTime);
            if (remaining <= PREFETCH_BEFORE_S) resolveNext().then(warmUpNext);
            if (remaining <= SHOW_BEFORE_S) { if (!dismissed) show(); }
            else if (shown || dismissed) { dismissed = false; hide(); } // voltou o vídeo para antes dos créditos
        };
        const onEnded = () => { if (tvPos) return; dismissed = false; show(); };
        video.addEventListener('timeupdate', onTime);
        video.addEventListener('ended', onEnded);
        goBtn.addEventListener('click', (e) => { e.stopPropagation(); go(); });
        card.addEventListener('dblclick', (e) => e.stopPropagation());
        barBtn?.addEventListener('click', (e) => { e.stopPropagation(); go(); });
        card.querySelector('.up-next-close').addEventListener('click', (e) => { e.stopPropagation(); dismissed = true; hide(); });
        card.addEventListener('pointerdown', (e) => e.stopPropagation());

        // barra: só anda com o vídeo tocando (ou já terminado)
        const timer = setInterval(() => {
            const now = performance.now();
            const dt = now - lastTick;
            lastTick = now;
            if (!shown || going || (tvPos ? !tvPos.playing : video.paused && !video.ended)) return;
            elapsed += dt;
            bar.style.width = `${Math.min(100, (elapsed / COUNTDOWN_MS) * 100)}%`;
            labelEl.textContent = t('next.in', { s: Math.max(1, Math.ceil((COUNTDOWN_MS - elapsed) / 1000)) });
            if (elapsed >= COUNTDOWN_MS) go();
        }, 100);

        return {
            onTime,
            /** O episódio acabou na TV: manda o próximo para ela. */
            tvEnded(deviceId) {
                if (noNext || dismissed) return false;
                resolveNext().then((r) => { if (!r.next && !destroyed) { noNext = true; location.hash = backHref; } });
                go(deviceId);
                return true;
            },
            destroy() {
                clearInterval(timer);
                video.removeEventListener('timeupdate', onTime);
                video.removeEventListener('ended', onEnded);
            }
        };
    }

    // Retomar de onde parou
    video.addEventListener('loadedmetadata', () => {
        const item = store.getState().ctx.library[preview.id];
        const at = payload.startAt > 0 ? payload.startAt : item && item.videoId === videoId ? item.timeOffset : 0;
        if (at > 5 && at < video.duration - 10) {
            video.currentTime = at;
            flash(t('player.resuming', { t: formatTime(at) }));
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

    // (atalhos de teclado ficam em player-controls.js)

    function flash(text, ms = 1800) {
        playerEl.querySelectorAll('.player-flash').forEach((old) => old.remove());
        const el = document.createElement('div');
        el.className = 'player-flash';
        el.textContent = text;
        playerEl.appendChild(el);
        setTimeout(() => el.remove(), ms);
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
        subsSelect.innerHTML = `<option value="">${esc(t('pc.subsOff'))}</option>` + langs.map((lang) =>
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
            flash(t('player.subFailed', { e: e.message }));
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
    /**
     * Abre esta fonte e, se ela demorar (ou falhar), outra em paralelo; vale a primeira que responder.
     * A que perde é cancelada. Se todas falharem, o erro sobe com o motivo da primeira.
     */
    function openFirst() {
        return new Promise((resolve, reject) => {
            const running = new Map(); // fonte → AbortController
            let done = false;
            let firstError = null;
            let queue = null;
            let timer = null;
            let reserve = null; // abriu, mas derruba a conexão toda hora (ou nem deu para conferir): só se nenhuma outra servir
            let count = startTries;
            const finish = (fn, value) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                running.forEach((c) => c.abort());
                fn(value);
            };
            const settle = () => { settledFor.add(reserve.stream.url); finish(resolve, reserve); };
            const start = (s) => {
                const ctrl = new AbortController();
                running.set(s, ctrl);
                openBridge(s, ctrl.signal).then((r) => {
                    running.delete(s);
                    // Outro idioma (legendado no lugar do dublado) também só entra se não houver do mesmo.
                    const a = AUDIO(s), b = AUDIO(stream);
                    const doubtful = r.unstable || (a !== b && a !== 'dual' && b !== 'dual') || (r.unverified && s !== stream);
                    if (!doubtful || settledFor.has(s.url)) { finish(resolve, { ...r, stream: s }); return; }
                    if (done) return;
                    if (!reserve) {
                        reserve = { ...r, stream: s };
                        const wait = setTimeout(settle, RESERVE_MS);
                        cleanups.push(() => clearTimeout(wait));
                    }
                    more(OPEN_AT_ONCE);
                }, (e) => {
                    running.delete(s);
                    if (s === stream) firstError = e;
                    if (e.noPicture) markNoPicture(s); // da próxima vez nem começa por ela
                    if (!done) more(OPEN_AT_ONCE); // falhou: testa várias de uma vez e fica com a mais rápida
                });
            };
            async function more(want) {
                clearTimeout(timer);
                if (queue === null) queue = (await freshAlts().catch(() => [])).filter((s) => streamKind(s) === 'url' && safeUrl(s.url));
                if (done || destroyed) return;
                // Fonte morta responde em 1 s: não gasta as tentativas das que são só lentas.
                while (running.size < Math.min(OPEN_AT_ONCE, want) && count < MAX_OPEN_TRIES && Date.now() - searchAt < GIVE_UP_MS && queue.length) {
                    const s = queue.shift();
                    count++;
                    tried.add(keyOf(s));
                    start(s);
                }
                if (!running.size && reserve) { settle(); return; }
                if (!running.size) { finish(reject, firstError || new Error(t('player.gaveUp'))); return; }
                if (running.size > 1) connecting(t('player.connectingSlow'));
                clearTimeout(timer);
                timer = setTimeout(() => more(OPEN_AT_ONCE), OPEN_RACE_MS);
            }
            timer = setTimeout(() => more(OPEN_AT_ONCE), OPEN_RACE_MS);
            cleanups.push(() => finish(() => {}));
            start(stream);
        });
    }
    function connecting(text) {
        showMessage(`<p>${esc(text)}</p><div class="pc-spinner"></div><a class="btn ghost" href="${esc(backHref)}">${esc(t('player.otherStream'))}</a>`);
    }

    /** Lê os codecs em paralelo com a reprodução: se este PC não toca, converte já. */
    async function checkCodecs(id) {
        const { info } = await fetch(`/src/${id}/info`).then((r) => r.json()).catch(() => ({}));
        if (destroyed || !info) return;
        sourceInfo = info;
        if (!triedTranscode && !switching && mustConvert(info)) tryConvert(targetTime());
    }

    (async () => {
        try {
            const s = store.getState();
            const online = s.server.status === 'online';
            if (kind === 'url') {
                const direct = safeUrl(stream.url);
                if (!direct) throw new Error(t('player.httpOnly'));
                if (warmVideo) mediaUrl = direct;
                else if (hasBridge()) {
                    connecting(t('player.connecting'));
                    // As alternativas já foram testadas aqui dentro: falhou tudo, avisa (não recomeça a rodada).
                    const opened = await openFirst().catch((e) => { if (e.noPicture && !destroyed) { mediaUrl = direct; noPictureMessage(); } else giveUp(e); return null; });
                    if (destroyed || !opened) return;
                    if (opened.stream !== stream) { goTo(opened.stream, 'opened'); return; } // já aberta: começa na hora
                    mediaUrl = opened.url;
                    viaTvBridge = hasTvBridge() && mediaUrl !== direct;
                    if (opened.id) checkCodecs(opened.id);
                } else mediaUrl = stream.behaviorHints?.proxyHeaders && online ? proxiedUrl(serverUrl, direct, stream.behaviorHints.proxyHeaders) : direct;
            } else if (kind === 'torrent') {
                if (!online) throw new Error(t('player.torrentNeedsServer'));
                connecting(t('player.peers'));
                mediaUrl = await createTorrent(serverUrl, stream, { season, episode });
            } else {
                throw new Error(t('player.kindUnsupported', { k: kind }));
            }
            if (destroyed) return;
            loadAddonSubtitles();
            if (payload.castTo) {
                showMessage(`<p>${esc(t('tv.sendingNew'))}</p><div class="pc-spinner"></div>`);
                await tvCast.send(payload.castTo, payload.startAt || 0);
                return;
            }
            await startHere(targetTime());
        } catch (e) {
            if (!destroyed) onFatal(e);
        }
    })();

    async function startHere(at) {
        // Já deu tela preta aqui (ou é HEVC/4K num PC que não mostra): converte direto,
        // sem os segundos de som com tela preta.
        if (kind === 'url' && (hadNoPicture(stream) || (isHeavy(stream) && heavyKnownBad())) && tryConvert(at)) return;
        if (triedTranscode || destroyed) return; // os codecs já mandaram converter
        await attach(mediaUrl); // a posição (startAt/biblioteca) é aplicada no loadedmetadata
    }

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
