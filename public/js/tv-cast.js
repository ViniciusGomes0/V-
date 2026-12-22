// Enviar o filme para uma smart TV (Samsung, LG...) por DLNA. Só existe no app do
// Windows: quem acha a TV, converte o vídeo e manda é o servidor local (server.js).
// Aqui fica o painel: procurar TVs, enviar e controlar (pausar, continuar, parar).

import { esc } from './util.js';
import { t } from './i18n.js';

const post = (path, body) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

/**
 * player: elemento .player; video: <video>; getUrl(): URL do stream que está tocando;
 * title: nome do filme; flash(texto): aviso rápido no player.
 */
/**
 * onSlow(deviceId, posição): a fonte não acompanha o filme; o player tenta outra (1080p,
 * x264) e a manda para a mesma TV. Devolve false se não houver outra fonte.
 * mediaKey: id do filme/episódio. O envio só conta como "deste player" se for do mesmo vídeo.
 * onPosition({ position, duration, playing, deviceId }): onde o filme está na TV.
 * onEnded(deviceId): acabou na TV; devolve true se o player vai mandar o próximo episódio.
 */
export function setupTvCast({ player, video, getUrl, title, flash, onCast = () => {}, onCastEnd = () => {}, onSlow = async () => false, canSwitch = true, mediaKey = '', onPosition = () => {}, onEnded = () => false }) {
    if (!document.body.classList.contains('has-dlna')) return { destroy() {}, send() {}, active: () => false };
    const btn = player.querySelector('[data-pc="tv"]');
    btn.hidden = false;

    const panel = document.createElement('div');
    panel.className = 'tv-panel';
    panel.hidden = true;
    player.appendChild(panel);

    let poll = null;
    let devices = [];
    let slowHandled = false; // troca de fonte automática: uma vez por player (a nova fonte tem o seu)
    let switchingSource = false;
    let noAlt = !canSwitch; // já trocou de fonte vezes demais seguidas: daqui em diante só avisa
    let hidden = false; // "Esconder painel": só volta quando a pessoa pedir
    let active = false; // este vídeo está na TV
    let myId = null; // envio feito por este player: só a velocidade dele conta para trocar de fonte

    function render(html) { panel.innerHTML = html; }
    function close() { panel.hidden = true; }

    async function search() {
        panel.hidden = false;
        render(`<h3>${esc(t('tv.title'))}</h3><p class="muted small">${esc(t('tv.searching'))}</p><div class="pc-spinner tv-spin"></div>`);
        try {
            const resp = await fetch('/tv/devices', { cache: 'no-store' });
            devices = await resp.json();
            if (!resp.ok) throw new Error(devices.err);
        } catch (e) {
            render(`<h3>${esc(t('tv.title'))}</h3><p class="muted small">${esc(t('tv.error', { e: e.message }))}</p><div class="tv-actions"><button class="btn small" data-tv="search">${esc(t('tv.searchAgain'))}</button><button class="btn ghost small" data-tv="close">${esc(t('tv.close'))}</button></div>`);
            return;
        }
        if (!devices.length) {
            render(`<h3>${esc(t('tv.title'))}</h3><p class="small">${esc(t('tv.none'))}</p><p class="muted small">${esc(t('tv.noneHelp'))}</p><div class="tv-actions"><button class="btn small" data-tv="search">${esc(t('tv.searchAgain'))}</button><button class="btn ghost small" data-tv="close">${esc(t('tv.close'))}</button></div>`);
            return;
        }
        render(`<h3>${esc(t('tv.title'))}</h3><p class="muted small">${esc(t('tv.pick'))}</p>
            <ul class="tv-list">${devices.map((d) => `<li><button class="tv-device" data-tv="send" data-id="${esc(d.id)}"><strong>${esc(d.name)}</strong><span class="muted small">${esc(d.model || '')}</span></button></li>`).join('')}</ul>
            <div class="tv-actions"><button class="btn ghost small" data-tv="search">${esc(t('tv.searchAgain'))}</button><button class="btn ghost small" data-tv="close">${esc(t('tv.close'))}</button></div>`);
    }

    async function send(id, start = video.currentTime || 0) {
        const url = getUrl();
        if (!url) { flash(t('tv.noStream')); return; }
        video.pause();
        onCast(); // a janela para de baixar/converter: a banda fica toda para a TV
        // Resposta na hora: sem isso a lista de TVs ficava na tela e cada clique a mais recomeçava o envio.
        panel.hidden = false;
        render(`<h3>${esc(t('tv.title'))}</h3><p class="tv-state">${esc(t('tv.preparing'))}</p><div class="pc-spinner tv-spin"></div>`);
        hidden = false;
        active = true;
        const resp = await post('/tv/play', { deviceId: id, url, start, title, key: mediaKey }).catch(() => null);
        const body = resp ? await resp.json().catch(() => ({})) : {};
        if (!resp?.ok) {
            // A TV sumiu da lista (app reiniciado, TV trocou de IP): procura de novo.
            active = false;
            flash(t('tv.error', { e: body.err || '' }));
            return search();
        }
        myId = body.id || null;
        slowHandled = false;
        startPolling();
    }

    function finish() {
        clearInterval(poll);
        active = false;
        player.classList.remove('is-on-tv');
        onCastEnd();
    }

    function startPolling() {
        clearInterval(poll);
        const tick = async () => {
            let s;
            try { s = await (await fetch('/tv/status', { cache: 'no-store' })).json(); } catch { return; }
            const ses = s.session;
            if (switchingSource) return; // o player já está indo para a outra fonte
            if (!ses) { finish(); return; }
            player.classList.add('is-on-tv');
            const mine = ses.key === mediaKey && (!myId || ses.id === myId);
            if (mine) {
                active = ses.state !== 'error';
                if (ses.position != null) onPosition({ position: ses.position, duration: ses.duration, playing: ses.state === 'playing', deviceId: ses.deviceId });
                if (ses.state === 'ended' || ses.state === 'stopped') {
                    clearInterval(poll);
                    if (ses.state === 'ended' && onEnded(ses.deviceId)) return; // o próximo episódio assume a TV
                    await post('/tv/stop').catch(() => {});
                    finish();
                    close();
                    flash(t(ses.state === 'ended' ? 'tv.ended' : ses.cut ? 'tv.cut' : 'tv.stoppedOnTv'), 4000);
                    return;
                }
            }
            let line;
            if (s.ffmpeg.status === 'downloading') line = t('tv.downloading', { p: s.ffmpeg.progress });
            else if (ses.state === 'preparing') line = ses.readySec ? t('tv.preparingSec', { s: Math.min(ses.readySec, ses.needSec), n: ses.needSec }) : ses.convertedMB ? t('tv.preparingMB', { mb: ses.convertedMB }) : t('tv.preparing');
            else if (ses.state === 'error') line = t('tv.error', { e: ses.error });
            else line = t(ses.state === 'paused' ? 'tv.paused' : 'tv.playing', { tv: ses.device });
            const modeLine = ses.mode === 'transcode' ? t('tv.modeTranscode') : ses.mode === 'copy' ? t('tv.modeCopy') : '';
            // Fonte mais lenta que o filme (medida nos últimos ~20 s): a TV vai parar para carregar.
            // Troca sozinho para outra fonte (1080p/x264); sem outra, só avisa.
            const slow = !ses.done && ses.rate != null && ses.rate < 0.9 && ses.state !== 'error';
            // Só o envio deste player: o painel recém-aberto ainda vê a sessão antiga (lenta)
            // até o novo envio começar, e trocar por ela gerava uma troca atrás da outra.
            if (slow && !slowHandled && !noAlt && myId && ses.id === myId) {
                slowHandled = true;
                switchingSource = true;
                render(`<h3>${esc(t('tv.title'))}</h3><p class="tv-state">${esc(t('tv.switching', { x: ses.rate.toFixed(1) }))}</p><div class="pc-spinner tv-spin"></div>`);
                panel.hidden = false;
                const pos = ses.position ?? ses.start ?? video.currentTime ?? 0;
                const ok = await onSlow(ses.deviceId, pos).catch(() => false);
                if (ok) { setTimeout(() => { switchingSource = false; }, 8000); return; } // o player troca de tela; o próximo painel continua dali
                switchingSource = false;
                noAlt = true;
            }
            const warnText = ses.error && ses.state !== 'error' ? ses.error : slow ? t(noAlt ? 'tv.slowNoAlt' : 'tv.slow', { x: ses.rate.toFixed(1) }) : '';
            const warn = warnText ? `<p class="small tv-warn">${esc(warnText)}</p>` : '';
            panel.hidden = hidden;
            render(`<h3>${esc(t('tv.title'))}</h3>
                <p class="tv-state">${esc(line)}</p>
                ${modeLine ? `<p class="muted small">${esc(modeLine)}</p>` : ''}${warn}
                <p class="muted small">${esc(t('tv.firewall'))}</p>
                <div class="tv-actions">
                    ${ses.state === 'playing' ? `<button class="btn small" data-tv="pause">${esc(t('tv.pause'))}</button>` : ''}
                    ${ses.state === 'paused' ? `<button class="btn small" data-tv="resume">${esc(t('tv.resume'))}</button>` : ''}
                    <button class="btn ghost small" data-tv="stop">${esc(t('tv.stop'))}</button>
                    <button class="btn ghost small" data-tv="hide">${esc(t('tv.hide'))}</button>
                </div>`);
        };
        tick();
        poll = setInterval(tick, 2000);
    }

    const onPanelClick = async (e) => {
        const el = e.target.closest('[data-tv]');
        if (!el) return;
        e.stopPropagation();
        const action = el.dataset.tv;
        if (action === 'search') search();
        if (action === 'close' || action === 'hide') { hidden = action === 'hide'; close(); }
        if (action === 'send') send(el.dataset.id);
        if (action === 'pause') await post('/tv/pause');
        if (action === 'resume') await post('/tv/resume');
        if (action === 'stop') {
            await post('/tv/stop');
            finish();
            close();
            flash(t('tv.stopped'));
        }
    };
    panel.addEventListener('click', onPanelClick);
    const onBtn = () => { hidden = false; if (player.classList.contains('is-on-tv')) startPolling(); else search(); };
    btn.addEventListener('click', onBtn);

    // Se já havia algo tocando na TV (ex.: voltou para esta tela), mostra o controle.
    fetch('/tv/status', { cache: 'no-store' }).then((r) => r.json()).then((s) => { if (s.session) startPolling(); }).catch(() => {});

    return {
        destroy() {
            clearInterval(poll);
            btn.removeEventListener('click', onBtn);
            panel.remove();
        },
        send,
        active: () => active
    };
}
