// O que este aparelho consegue mostrar. Navegadores (e TV boxes) muitas vezes tocam só o som
// de HEVC/x265, 10 bits, HDR/Dolby Vision, 4K e AV1: a tela fica preta. Aqui ficam a
// detecção dessas fontes "pesadas" e a memória das fontes que já deram tela preta.

const HEAVY = /hevc|x\.?265|h\.?265|10.?bit|\bhdr|dolby.?vision|\bdv\b|2160p|\b4k\b|\buhd\b|remux|\bav1\b/i;
const NO_PIC_KEY = 'vplus.noPicture2';     // fontes que já deram tela preta (url/infoHash)
const HEAVY_BAD_KEY = 'vplus.heavyBad2';   // este aparelho já falhou com uma fonte pesada
const HEAVY_GOOD_KEY = 'vplus.heavyGood2'; // este aparelho já mostrou a imagem de uma fonte pesada
const MAX_REMEMBERED = 200;

// A primeira versão julgava cedo demais e, na BTV, marcou fontes boas como "tela preta".
// Essas marcações antigas não valem: apaga e começa do zero.
try {
    ['vplus.noPicture', 'vplus.heavyBad', 'vplus.heavyGood'].forEach((k) => localStorage.removeItem(k));
} catch { /* sem armazenamento */ }

const text = (s) => `${s.name || ''} ${s.title || ''} ${s.description || ''} ${s.behaviorHints?.filename || ''}`;
const keyOf = (s) => s?.url || s?.infoHash || '';

/** Fonte provavelmente em HEVC/10 bits/4K/AV1 (pelo nome que o addon deu). */
export const isHeavy = (s) => HEAVY.test(text(s));

/** App do Windows: o servidor do V+ converte para H.264 (rotas /play/*), então nada fica só no som. */
export const canConvert = () => document.body.classList.contains('has-transcode');

/** Este aparelho já mostrou tela preta com uma fonte pesada. */
export function heavyKnownBad() {
    try { return !!localStorage.getItem(HEAVY_BAD_KEY); } catch { return false; }
}

/** A fonte ficaria só no som aqui (e não há quem converta)? */
export const showsOnlySound = (s, serverOnline) => !canConvert() && (hadNoPicture(s) || (isHeavy(s) && !heavyOk(serverOnline)));

function readList() {
    try { return JSON.parse(localStorage.getItem(NO_PIC_KEY) || '[]'); } catch { return []; }
}

/**
 * Este aparelho mostra a imagem de fontes pesadas? Com o servidor local ligado (app do Windows)
 * sim, porque ele converte. Na TV não. No navegador, só depois de uma ter tocado com imagem aqui:
 * "MediaSource.isTypeSupported(hevc)" diz sim em muitos PCs que depois mostram tela preta
 * (MKV, 10 bits), e arquivo pesado também demora mais a começar.
 */
export function heavyOk(serverOnline) {
    if (serverOnline || canConvert()) return true;
    if (document.body.classList.contains('is-tv')) return false;
    try {
        return !localStorage.getItem(HEAVY_BAD_KEY) && !!localStorage.getItem(HEAVY_GOOD_KEY);
    } catch {
        return false;
    }
}

/** A fonte tocou com imagem: se era pesada, este aparelho dá conta das pesadas. */
export function markPicture(s) {
    if (!isHeavy(s)) return;
    try { localStorage.setItem(HEAVY_GOOD_KEY, '1'); } catch { /* sem armazenamento */ }
}

/** Esta fonte já deu tela preta neste aparelho? */
export const hadNoPicture = (s) => !!keyOf(s) && readList().includes(keyOf(s));

/** Guarda que a fonte deu tela preta (e, se era pesada, que este aparelho não mostra as pesadas). */
export function markNoPicture(s) {
    const k = keyOf(s);
    if (!k) return;
    try {
        const list = readList().filter((x) => x !== k);
        list.push(k);
        localStorage.setItem(NO_PIC_KEY, JSON.stringify(list.slice(-MAX_REMEMBERED)));
        if (isHeavy(s)) { localStorage.setItem(HEAVY_BAD_KEY, '1'); localStorage.removeItem(HEAVY_GOOD_KEY); }
    } catch { /* armazenamento cheio/bloqueado: só não lembra */ }
}
