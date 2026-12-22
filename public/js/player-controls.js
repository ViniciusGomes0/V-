// Controles próprios do player (no lugar dos controles nativos do navegador):
// play/pause, ±10 s, barra de progresso com prévia do tempo, volume, velocidade,
// tela cheia, indicador de carregamento e auto-esconder quando o mouse para.

import { formatTime, esc } from './util.js';
import { t, lang } from './i18n.js';
import { isTv, keepAwake } from './tv.js';

const VOLUME_KEY = 'vplus.volume';
const MUTED_KEY = 'vplus.muted';
const IDLE_MS = 3000;
const SKIP_S = 10;
const DBLCLICK_WAIT_MS = 300;

const ICONS = {
    play: '<path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14Z"/>',
    pause: '<path d="M7 4h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm7 0h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z"/>',
    back: '<path d="M12 5V2L7 6l5 4V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8Z"/><text x="12" y="16.2" text-anchor="middle" font-size="6.5" font-weight="700" font-family="system-ui,sans-serif">10</text>',
    forward: '<path d="M12 5V2l5 4-5 4V7a6 6 0 1 0 6 6h2a8 8 0 1 1-8-8Z"/><text x="12" y="16.2" text-anchor="middle" font-size="6.5" font-weight="700" font-family="system-ui,sans-serif">10</text>',
    next: '<path d="M5 5.14v13.72a1 1 0 0 0 1.5.86l10-6.86a1 1 0 0 0 0-1.72l-10-6.86A1 1 0 0 0 5 5.14ZM17 5h2a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z"/>',
    volume: '<path d="M4 9v6h4l5 4V5L8 9H4Zm12.5 3a4.5 4.5 0 0 0-2.5-4.03v8.05A4.5 4.5 0 0 0 16.5 12ZM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06a9 9 0 0 0 0-17.54Z"/>',
    volumeLow: '<path d="M4 9v6h4l5 4V5L8 9H4Zm12.5 3a4.5 4.5 0 0 0-2.5-4.03v8.05A4.5 4.5 0 0 0 16.5 12Z"/>',
    muted: '<path d="M4 9v6h4l5 4V5L8 9H4Zm12.6 3 2.7-2.7-1.4-1.4-2.7 2.7-2.7-2.7-1.4 1.4 2.7 2.7-2.7 2.7 1.4 1.4 2.7-2.7 2.7 2.7 1.4-1.4-2.7-2.7Z"/>',
    fullscreen: '<path d="M4 4h6v2H6v4H4V4Zm10 0h6v6h-2V6h-4V4ZM4 14h2v4h4v2H4v-6Zm14 0h2v6h-6v-2h4v-4Z"/>',
    exitFullscreen: '<path d="M8 4h2v6H4V8h4V4Zm6 0h2v4h4v2h-6V4ZM4 14h6v6H8v-4H4v-2Zm10 0h6v2h-4v4h-2v-6Z"/>',
    tv: '<path d="M21 3H3a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5v2h8v-2h5a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Zm0 14H3V5h18v12ZM10 8v6l5-3-5-3Z"/>',
    cast: '<path d="M1 18v3h3a3 3 0 0 0-3-3Zm0-4v2a5 5 0 0 1 5 5h2a7 7 0 0 0-7-7Zm0-4v2a9 9 0 0 1 9 9h2A11 11 0 0 0 1 10Zm20-7H3a2 2 0 0 0-2 2v3h2V5h18v14h-7v2h7a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Z"/>',
    casting: '<path d="M1 18v3h3a3 3 0 0 0-3-3Zm0-4v2a5 5 0 0 1 5 5h2a7 7 0 0 0-7-7Zm18-7H5v1.63A13 13 0 0 1 13.37 17H19V7ZM1 10v2a9 9 0 0 1 9 9h2A11 11 0 0 0 1 10Zm20-7H3a2 2 0 0 0-2 2v3h2V5h18v14h-7v2h7a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Z"/>'
};
const icon = (name) => `<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true">${ICONS[name]}</svg>`;

/** Barra de controles (HTML). O seletor de legendas (#subs) é preenchido pelo player. */
export function controlsMarkup() {
    return `
        <div class="pc" id="pc">
            <div class="pc-progress">
                <div class="pc-track"><div class="pc-buffered"></div><div class="pc-played"></div></div>
                <input class="pc-seek" type="range" min="0" max="1000" step="1" value="0" aria-label="${esc(t('pc.seek'))}">
                <div class="pc-tooltip" hidden>0:00</div>
            </div>
            <div class="pc-row">
                <button class="pc-btn" data-pc="play" aria-label="${esc(t('pc.play'))}">${icon('play')}</button>
                <button class="pc-btn" data-pc="back" aria-label="${esc(t('pc.back10'))}">${icon('back')}</button>
                <button class="pc-btn" data-pc="forward" aria-label="${esc(t('pc.fwd10'))}">${icon('forward')}</button>
                <button class="pc-btn" data-pc="next" aria-label="${esc(t('next.label'))}" title="${esc(t('next.label'))}" hidden>${icon('next')}</button>
                <div class="pc-volume">
                    <button class="pc-btn" data-pc="mute" aria-label="${esc(t('pc.mute'))}">${icon('volume')}</button>
                    <input class="pc-vol" type="range" min="0" max="1" step="0.05" value="1" aria-label="${esc(t('pc.volume'))}">
                </div>
                <span class="pc-time"><span data-pc="current">0:00</span> / <span data-pc="duration">0:00</span></span>
                <span class="pc-spacer"></span>
                <label class="pc-select subs-picker" hidden title="${esc(t('pc.subtitles'))}">
                    <span class="pc-label">CC</span>
                    <select id="subs"><option value="">${esc(t('pc.subsOff'))}</option></select>
                </label>
                <label class="pc-select" title="${esc(t('pc.speed'))}">
                    <span class="pc-label">⏱</span>
                    <select data-pc="speed">
                        ${[0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => `<option value="${v}" ${v === 1 ? 'selected' : ''}>${v.toLocaleString(lang)}×</option>`).join('')}
                    </select>
                </label>
                <button class="pc-btn" data-pc="tv" aria-label="${esc(t('tv.button'))}" title="${esc(t('tv.button'))}" hidden>${icon('tv')}</button>
                <button class="pc-btn" data-pc="cast" aria-label="${esc(t('pc.cast'))}" title="${esc(t('pc.cast'))}" hidden>${icon('cast')}</button>
                <button class="pc-btn" data-pc="fullscreen" aria-label="${esc(t('pc.fullscreen'))}">${icon('fullscreen')}</button>
            </div>
        </div>
        <div class="pc-center" aria-hidden="true"><span class="pc-big">${icon('play')}</span><span class="pc-spinner"></span></div>`;
}

/**
 * Liga os controles ao <video>. Retorna uma função de limpeza.
 * onBack: chamado com Esc fora da tela cheia.
 */
export function setupControls({ player, video, flash, onBack }) {
    const $ = (sel) => player.querySelector(sel);
    const btnPlay = $('[data-pc="play"]');
    const btnMute = $('[data-pc="mute"]');
    const btnFull = $('[data-pc="fullscreen"]');
    const seek = $('.pc-seek');
    const played = $('.pc-played');
    const buffered = $('.pc-buffered');
    const tooltip = $('.pc-tooltip');
    const vol = $('.pc-vol');
    const cur = $('[data-pc="current"]');
    const dur = $('[data-pc="duration"]');
    const speed = $('[data-pc="speed"]');
    const center = $('.pc-center');
    const cleanups = [];
    const on = (target, ev, fn, opts) => { target.addEventListener(ev, fn, opts); cleanups.push(() => target.removeEventListener(ev, fn, opts)); };

    video.controls = false;
    player.classList.add('has-controls');

    // ---------- reprodução ----------
    const toggle = () => (video.paused || video.ended ? video.play().catch(() => {}) : video.pause());
    const skip = (s) => {
        if (!isFinite(video.duration)) return;
        video.currentTime = Math.max(0, Math.min(video.duration - 0.5, video.currentTime + s));
        flash(`${s > 0 ? '+' : '−'}${Math.abs(s)} s`);
    };
    const syncPlay = () => {
        const paused = video.paused || video.ended;
        btnPlay.innerHTML = icon(paused ? 'play' : 'pause');
        btnPlay.setAttribute('aria-label', paused ? t('pc.play') : t('pc.pause'));
        player.classList.toggle('is-paused', paused);
        wake();
    };
    on(btnPlay, 'click', toggle);
    on($('[data-pc="back"]'), 'click', () => skip(-SKIP_S));
    on($('[data-pc="forward"]'), 'click', () => skip(SKIP_S));
    on(video, 'play', syncPlay);
    on(video, 'pause', syncPlay);
    on(video, 'ended', syncPlay);
    // TV: a tela não apaga enquanto o vídeo toca.
    on(video, 'playing', () => keepAwake(true));
    ['pause', 'ended', 'emptied'].forEach((ev) => on(video, ev, () => keepAwake(false)));
    cleanups.push(() => keepAwake(false));
    ['waiting', 'loadstart'].forEach((ev) => on(video, ev, () => player.classList.add('is-loading')));
    ['playing', 'canplay', 'seeked', 'pause'].forEach((ev) => on(video, ev, () => player.classList.remove('is-loading')));

    // Clique no vídeo: play/pause. Duplo clique: tela cheia (sem pausar no meio).
    // Com os controles escondidos, o primeiro clique só faz eles aparecerem.
    let clickTimer = null;
    let toggledByFirstClick = false;
    let idleAtPress = false;
    // Fase de captura: registra se estava escondido ANTES do pointerdown acordar os controles.
    on(player, 'pointerdown', () => { idleAtPress = player.classList.contains('idle'); }, { capture: true });
    on(video, 'click', (e) => {
        if (idleAtPress && e.detail < 2) { idleAtPress = false; wake(); return; }
        if (e.detail >= 2) {
            // segundo clique de um duplo clique: cancela a pausa pendente (ou desfaz, se já pausou)
            clearTimeout(clickTimer);
            if (toggledByFirstClick) toggle();
            toggledByFirstClick = false;
            return;
        }
        clearTimeout(clickTimer);
        toggledByFirstClick = false;
        clickTimer = setTimeout(() => { toggledByFirstClick = true; toggle(); }, DBLCLICK_WAIT_MS);
    });
    on(video, 'dblclick', () => { clearTimeout(clickTimer); toggleFullscreen(); });
    on(center, 'click', toggle);

    // ---------- progresso ----------
    let dragging = false;
    const setBar = (frac) => {
        played.style.width = `${frac * 100}%`;
        seek.value = Math.round(frac * 1000);
    };
    const syncTime = () => {
        const d = video.duration;
        dur.textContent = isFinite(d) ? formatTime(d) : d === Infinity ? t('pc.live') : '--:--'; // NaN = ainda carregando, não é ao vivo
        if (dragging) return;
        cur.textContent = formatTime(video.currentTime);
        setBar(isFinite(d) && d > 0 ? video.currentTime / d : 0);
    };
    const syncBuffered = () => {
        const d = video.duration;
        if (!isFinite(d) || !video.buffered.length) return;
        let end = 0;
        for (let i = 0; i < video.buffered.length; i++) {
            if (video.buffered.start(i) <= video.currentTime + 1) end = Math.max(end, video.buffered.end(i));
        }
        buffered.style.width = `${(end / d) * 100}%`;
    };
    on(video, 'timeupdate', syncTime);
    on(video, 'durationchange', syncTime);
    on(video, 'loadedmetadata', syncTime);
    on(video, 'progress', syncBuffered);
    on(video, 'timeupdate', syncBuffered);
    on(seek, 'pointerdown', () => { dragging = true; });
    on(seek, 'input', () => {
        dragging = true;
        const frac = seek.value / 1000;
        played.style.width = `${frac * 100}%`;
        if (isFinite(video.duration)) cur.textContent = formatTime(frac * video.duration);
    });
    on(seek, 'change', () => {
        if (isFinite(video.duration)) video.currentTime = (seek.value / 1000) * video.duration;
        dragging = false;
    });
    on(seek, 'pointerup', () => { dragging = false; });
    on(seek, 'mousemove', (e) => {
        if (!isFinite(video.duration)) return;
        const rect = seek.getBoundingClientRect();
        const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        tooltip.textContent = formatTime(frac * video.duration);
        tooltip.style.left = `${frac * 100}%`;
        tooltip.hidden = false;
    });
    on(seek, 'mouseleave', () => { tooltip.hidden = true; });

    // ---------- volume (lembrado entre filmes) ----------
    const savedVol = parseFloat(localStorage.getItem(VOLUME_KEY));
    video.volume = isFinite(savedVol) ? Math.max(0, Math.min(1, savedVol)) : 1;
    video.muted = localStorage.getItem(MUTED_KEY) === '1';
    const syncVolume = () => {
        const v = video.muted ? 0 : video.volume;
        vol.value = v;
        vol.style.setProperty('--p', `${v * 100}%`);
        btnMute.innerHTML = icon(v === 0 ? 'muted' : v < 0.5 ? 'volumeLow' : 'volume');
        localStorage.setItem(VOLUME_KEY, String(video.volume));
        localStorage.setItem(MUTED_KEY, video.muted ? '1' : '0');
    };
    const setVolume = (v) => {
        video.volume = Math.max(0, Math.min(1, v));
        video.muted = video.volume === 0;
    };
    on(vol, 'input', () => setVolume(parseFloat(vol.value)));
    on(btnMute, 'click', () => {
        if (video.muted || video.volume === 0) { video.muted = false; if (video.volume === 0) video.volume = 0.5; } else video.muted = true;
    });
    on(video, 'volumechange', syncVolume);
    syncVolume();

    // ---------- velocidade ----------
    on(speed, 'change', () => { video.playbackRate = parseFloat(speed.value); flash(t('pc.speedFlash', { x: speed.selectedOptions[0].textContent })); });

    // ---------- tela cheia ----------
    // Quem fica em tela cheia é a página, não o player: ao passar para o próximo episódio (ou
    // trocar de fonte) o player é refeito, e a tela cheia ia embora junto.
    function toggleFullscreen() {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else (document.documentElement.requestFullscreen?.() || video.webkitEnterFullscreen?.())?.catch?.(() => {});
    }
    const syncFullscreen = () => {
        const fs = !!document.fullscreenElement;
        btnFull.innerHTML = icon(fs ? 'exitFullscreen' : 'fullscreen');
        btnFull.setAttribute('aria-label', fs ? t('pc.exitFullscreen') : t('pc.fullscreen'));
    };
    on(btnFull, 'click', toggleFullscreen);

    // ---------- transmitir para a TV ----------
    // Chrome/Edge: Remote Playback API (Chromecast e TVs com Google Cast embutido).
    // Safari (iPhone/iPad/Mac): AirPlay. Nenhum SDK externo: é o próprio navegador.
    const btnCast = $('[data-pc="cast"]');
    const setCasting = (on) => {
        btnCast.innerHTML = icon(on ? 'casting' : 'cast');
        btnCast.classList.toggle('is-on', on);
        player.classList.toggle('is-casting', on);
    };
    if (video.remote && typeof video.remote.prompt === 'function') {
        video.remote.watchAvailability((available) => { btnCast.hidden = !available; })
            .catch(() => { btnCast.hidden = false; }); // sem aviso de disponibilidade: mostra e tenta ao clicar
        on(btnCast, 'click', () => {
            video.remote.prompt().catch((e) => {
                if (e.name !== 'NotAllowedError' && e.name !== 'AbortError') flash(t('pc.castFailed')); // fechar a lista não é erro
            });
        });
        on(video.remote, 'connecting', () => flash(t('pc.castConnecting')));
        on(video.remote, 'connect', () => { setCasting(true); flash(t('pc.casting')); });
        on(video.remote, 'disconnect', () => { setCasting(false); flash(t('pc.castEnded')); });
    } else if (window.WebKitPlaybackTargetAvailabilityEvent) {
        on(video, 'webkitplaybacktargetavailabilitychanged', (e) => { btnCast.hidden = e.availability !== 'available'; });
        on(btnCast, 'click', () => video.webkitShowPlaybackTargetPicker());
        on(video, 'webkitcurrentplaybacktargetiswirelesschanged', () => setCasting(!!video.webkitCurrentPlaybackTargetIsWireless));
    }
    on(document, 'fullscreenchange', syncFullscreen);

    // ---------- auto-esconder ----------
    // Esconde após 3 s sem mexer o mouse, exceto: pausado, arrastando a barra, com um menu
    // aberto ou com o mouse em cima da barra de controles / do topo.
    let idleTimer = null;
    let overControls = false;
    const canHide = () => !video.paused && !video.ended && !dragging && !overControls && !player.querySelector('.pc select:focus');
    function wake() {
        player.classList.remove('idle');
        clearTimeout(idleTimer);
        idleTimer = setTimeout(function hide() {
            if (canHide()) player.classList.add('idle');
            else idleTimer = setTimeout(hide, IDLE_MS);
        }, IDLE_MS);
    }
    ['pointermove', 'pointerdown', 'wheel'].forEach((ev) => on(player, ev, wake, { passive: true }));
    for (const area of player.querySelectorAll('.pc, .player-top')) {
        on(area, 'pointerenter', () => { overControls = true; wake(); });
        on(area, 'pointerleave', () => { overControls = false; wake(); });
    }
    // Saiu da janela/área do vídeo: esconde logo (menos com um menu aberto).
    on(player, 'mouseleave', () => {
        overControls = false;
        if (!video.paused && !player.querySelector('.pc select:focus')) player.classList.add('idle');
    });
    // Depois de escolher legenda/velocidade, devolve o foco para o atalho de teclado funcionar.
    // Na TV o foco fica no seletor: é o controle remoto que anda pelos botões.
    if (!isTv) player.querySelectorAll('.pc select').forEach((sel) => on(sel, 'change', () => setTimeout(() => sel.blur(), 0)));

    // ---------- controle remoto (modo TV) ----------
    // Controles escondidos: ←/→ voltam/avançam 10 s, OK pausa, ↑/↓ mostram a barra.
    // Controles visíveis: as setas andam pelos botões (tv.js) e OK aperta o botão.
    // Voltar: primeiro esconde os controles; de novo, sai do vídeo.
    const hideNow = () => {
        clearTimeout(idleTimer);
        player.classList.add('idle');
        if (player.contains(document.activeElement)) document.activeElement.blur();
    };
    function tvKey(e) {
        const k = e.key;
        const idle = player.classList.contains('idle');
        if (idle && player.querySelector('.pc, .player-top')?.contains(document.activeElement)) document.activeElement.blur();
        const act = document.activeElement;
        const focused = act && act !== document.body && player.contains(act) && getComputedStyle(act).pointerEvents !== 'none';
        if (k === 'MediaPlayPause' || k === ' ') { toggle(); wake(); return true; }
        if (k === 'MediaPlay') { video.play().catch(() => {}); return true; }
        if (k === 'MediaPause') { video.pause(); return true; }
        // Próximo (⏭) do controle: vai para o próximo episódio quando a série tem um.
        if (k === 'MediaTrackNext' && !$('[data-pc="next"]').hidden) { $('[data-pc="next"]').click(); return true; }
        if (k === 'MediaFastForward' || k === 'MediaTrackNext') { skip(SKIP_S * 3); wake(); return true; }
        if (k === 'MediaRewind' || k === 'MediaTrackPrevious') { skip(-SKIP_S * 3); wake(); return true; }
        if (k === 'MediaStop') { onBack(); return true; }
        if (k === 'ChannelUp' || k === 'PageUp') { skip(SKIP_S * 6); wake(); return true; }
        if (k === 'ChannelDown' || k === 'PageDown') { skip(-SKIP_S * 6); wake(); return true; }
        // Números do controle: 0 = início, 1…9 = 10%…90% do vídeo.
        if (/^[0-9]$/.test(k) && !focused) {
            if (isFinite(video.duration)) {
                video.currentTime = Math.min(video.duration - 0.5, video.duration * Number(k) / 10);
                flash(`${Number(k) * 10}%`);
            }
            wake();
            return true;
        }
        // Info / Menu / Guia: mostra a barra com o foco no tempo.
        if (k === 'Info' || k === 'ContextMenu' || k === 'Guide') { wake(); seek.focus({ preventScroll: true }); return true; }
        // Legenda (CC): abre a escolha de legenda, se o vídeo tiver.
        if (k === 'Subtitle') {
            const subs = player.querySelector('.subs-picker:not([hidden]) select');
            wake();
            if (subs) { subs.focus({ preventScroll: true }); try { subs.showPicker?.(); } catch { /* antigo */ } }
            return true;
        }
        if (k === 'Escape' || k === 'GoBack' || k === 'BrowserBack' || k === 'Backspace') {
            // Cartão "Próximo episódio" aberto: Voltar só fecha o cartão e continua nos créditos.
            const card = player.querySelector('.up-next:not([hidden])');
            if (card) { card.querySelector('.up-next-close').click(); return true; }
            if (!idle && !video.paused && !video.ended && video.currentSrc) { hideNow(); return true; }
            onBack();
            return true;
        }
        if (act === seek && !idle) {
            if (k === 'ArrowLeft' || k === 'ArrowRight') { skip(k === 'ArrowRight' ? SKIP_S : -SKIP_S); wake(); return true; }
            if (k === 'Enter') { toggle(); wake(); return true; }
            wake();
            return false; // ↑/↓: tv.js leva para os botões
        }
        if (focused) { wake(); return false; }
        if (player.classList.contains('no-video')) return false; // mensagem de erro, YouTube…: só navegar
        if (k === 'ArrowLeft' || k === 'ArrowRight') { skip(k === 'ArrowRight' ? SKIP_S : -SKIP_S); wake(); return true; }
        if (k === 'Enter') { toggle(); wake(); btnPlay.focus({ preventScroll: true }); return true; }
        if (k === 'ArrowUp' || k === 'ArrowDown') { wake(); seek.focus({ preventScroll: true }); return true; }
        return false;
    }

    // ---------- teclado ----------
    on(document, 'keydown', (e) => {
        if (e.target.closest('input[type="text"], input[type="search"], textarea, select')) return;
        if (isTv) { if (tvKey(e)) e.preventDefault(); return; }
        const k = e.key;
        if (k === ' ' || k === 'k' || k === 'K') { e.preventDefault(); toggle(); }
        else if (k === 'ArrowRight' || k === 'l' || k === 'L') { e.preventDefault(); skip(SKIP_S); }
        else if (k === 'ArrowLeft' || k === 'j' || k === 'J') { e.preventDefault(); skip(-SKIP_S); }
        else if (k === 'ArrowUp') { e.preventDefault(); setVolume(video.volume + 0.05); flash(t('pc.volumeFlash', { n: Math.round(video.volume * 100) })); }
        else if (k === 'ArrowDown') { e.preventDefault(); setVolume(video.volume - 0.05); flash(t('pc.volumeFlash', { n: Math.round(video.volume * 100) })); }
        else if (k === 'm' || k === 'M') { video.muted = !video.muted; flash(video.muted ? t('pc.muted') : t('pc.unmuted')); }
        else if (k === 'f' || k === 'F') toggleFullscreen();
        else if (k === 'Escape' && !document.fullscreenElement) onBack();
        else return;
        wake();
    });

    syncPlay();
    syncTime();
    syncFullscreen();
    return () => {
        clearTimeout(idleTimer);
        clearTimeout(clickTimer);
        cleanups.forEach((fn) => fn());
        setTimeout(() => {
            if (document.fullscreenElement && !document.body.classList.contains('is-player')) document.exitFullscreen().catch(() => {});
        }, 0);
    };
}
