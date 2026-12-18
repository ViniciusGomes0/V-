// Desenha o ícone do V+ (sem dependências) e gera:
//   assets/vplus.ico          ícone do VPlus.exe e dos atalhos (16–256 px)
//   public/icon-192.png       favicon / ícone da janela do app
//   public/icon-512.png
//
// Uso: node prototipo/tools/make-icon.js

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');

// ---------- desenho (coordenadas normalizadas 0..1) ----------
// Logo 2026: quadrado roxo com duas faixas diagonais (uma escura no meio, roxo vivo embaixo),
// V branco-lilás com sombra roxa e o "+" em magenta → violeta no canto de cima.
const mix = (a, b, t) => a.map((c, i) => c + (b[i] - c) * t);
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const smooth = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };

const DEEP = [0x0c, 0x03, 0x26];        // faixa escura do meio
const INDIGO = [0x28, 0x08, 0x96];      // roxo do alto, à esquerda
const VIOLET = [0x6e, 0x14, 0xff];      // roxo do alto, à direita
const BRIGHT = [0x7a, 0x16, 0xff];      // faixa de baixo
const GLOW = [0xc0, 0x3c, 0xff];        // brilho nas bordas das faixas e na moldura
const V_TOP = [0xff, 0xff, 0xff];
const V_BOTTOM = [0xc9, 0xb4, 0xff];
const V_SHADOW = [0x6a, 0x1c, 0xf0];
const PLUS_TOP = [0xe4, 0x3c, 0xff];
const PLUS_BOTTOM = [0x86, 0x26, 0xff];
// Cores "chapadas" para quem só precisa de uma cor (ex.: textos do app).
const BG_TOP = INDIGO;
const BG_BOTTOM = BRIGHT;
const V_COLOR = V_TOP;
const PLUS_COLOR = PLUS_TOP;

const V_TOP_Y = 0.235;
const V_STROKES = [
    [[0.205, V_TOP_Y], [0.44, 0.70]],
    [[0.675, V_TOP_Y], [0.44, 0.70]]
];
const V_HALF_WIDTH = 0.085;
const PLUS = { cx: 0.845, cy: 0.325, arm: 0.115, half: 0.046, round: 0.02 };
const CORNER = 0.21;

/** Distância (com sinal) até a borda do quadrado arredondado: < 0 dentro. */
function roundedRectSd(x, y) {
    const r = CORNER;
    const qx = Math.abs(x - 0.5) - (0.5 - r);
    const qy = Math.abs(y - 0.5) - (0.5 - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
const inRoundedRect = (x, y) => roundedRectSd(x, y) <= 0;

function distToSegment(px, py, [ax, ay], [bx, by]) {
    const vx = bx - ax, vy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
    return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

// V com o topo reto (as duas hastes cortadas na mesma altura) e a ponta de baixo arredondada.
function inV(x, y, grow = 0) {
    if (y < V_TOP_Y - grow) return false;
    return V_STROKES.some(([a, b]) => distToSegment(x, y, a, b) <= V_HALF_WIDTH + grow);
}

function inPlus(x, y) {
    const { cx, cy, arm, half, round } = PLUS;
    const box = (hx, hy) => {
        const qx = Math.abs(x - cx) - (hx - round);
        const qy = Math.abs(y - cy) - (hy - round);
        return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - round <= 0;
    };
    return box(arm, half) || box(half, arm);
}

/** Fundo com as faixas diagonais (vale também fora do quadrado: banner da TV). */
function background(x, y) {
    const upper = 0.58 - 0.78 * x + 0.2 * x * x;   // começo da faixa escura
    const lower = 1.30 - 0.95 * x + 0.15 * x * x;  // começo da faixa roxa de baixo
    const top = mix(INDIGO, VIOLET, clamp01(x * 0.9 + (0.4 - y) * 0.6));
    const band = mix(DEEP, mix(DEEP, INDIGO, 0.35), smooth(0.25, 0, Math.abs(y - (upper + lower) / 2)));
    const bottom = mix(BRIGHT, VIOLET, clamp01((y - lower) * 2));
    let c = mix(top, band, smooth(upper - 0.03, upper + 0.05, y));
    c = mix(c, bottom, smooth(lower - 0.02, lower + 0.03, y));
    // brilho fino nas duas bordas das faixas
    const glow = Math.max(Math.exp(-(((y - upper) / 0.018) ** 2)) * 0.35, Math.exp(-(((y - lower) / 0.02) ** 2)) * 0.55);
    return mix(c, GLOW, glow);
}

/** Cor do V ou do "+" naquele ponto, ou null (fundo). */
function glyph(x, y) {
    if (inV(x, y)) return mix(V_TOP, V_BOTTOM, smooth(V_TOP_Y, 0.79, y));
    if (inV(x - 0.012, y - 0.018, 0.006)) return V_SHADOW; // sombra/borda roxa do V
    if (inPlus(x, y)) return mix(PLUS_TOP, PLUS_BOTTOM, smooth(PLUS.cy - PLUS.arm, PLUS.cy + PLUS.arm, y));
    return null;
}

function colorAt(x, y, edge = true) {
    const c = glyph(x, y) || background(x, y);
    if (!edge) return c;
    // Moldura: um fio de brilho na borda do quadrado.
    const d = -roundedRectSd(x, y);
    return mix(c, GLOW, Math.exp(-((d / 0.012) ** 2)) * 0.6);
}

/**
 * RGBA com antialiasing por supersampling.
 * fullBleed: fundo ocupando o quadrado inteiro e desenho reduzido (scale), para
 * ícones "maskable" do Android e o ícone do iPhone: o sistema recorta a forma.
 */
/** Fundo liso para o favicon: nas abas (16–32 px) as faixas viram borrão. */
const plainBackground = (x, y) => mix(mix(DEEP, INDIGO, 0.7), VIOLET, clamp01((x + y) / 2 * 0.85));
const SMALL_PLUS = [0xf2, 0x52, 0xff]; // magenta forte: o "+" não some no roxo

/**
 * small: favicon (aba do navegador). Fundo liso e o V+ ampliado ~12% em volta do seu
 * próprio centro, para ler bem em 16 px.
 */
function render(size, { fullBleed = false, scale = 1, small = false } = {}) {
    if (small) return renderSmall(size);
    const SS = size <= 32 ? 8 : 4;
    const px = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            let r = 0, g = 0, b = 0, a = 0;
            for (let sy = 0; sy < SS; sy++) {
                for (let sx = 0; sx < SS; sx++) {
                    const v = (y + (sy + 0.5) / SS) / size;
                    const u0 = (x + (sx + 0.5) / SS) / size;
                    // coordenadas do desenho (reduzido em volta do centro)
                    const du = 0.5 + (u0 - 0.5) / scale;
                    const dv = 0.5 + (v - 0.5) / scale;
                    if (!fullBleed && !inRoundedRect(u0, v)) continue;
                    const c = fullBleed ? (glyph(du, dv) || background(u0, v)) : colorAt(du, dv);
                    r += c[0]; g += c[1]; b += c[2]; a += 1;
                }
            }
            const i = (y * size + x) * 4;
            const n = SS * SS;
            if (a) {
                px[i] = Math.round(r / a);
                px[i + 1] = Math.round(g / a);
                px[i + 2] = Math.round(b / a);
            }
            px[i + 3] = Math.round((a / n) * 255);
        }
    }
    return px;
}

function renderSmall(size) {
    const SS = 8;
    const ZOOM = 1.12;
    const px = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            let r = 0, g = 0, b = 0, a = 0;
            for (let sy = 0; sy < SS; sy++) {
                for (let sx = 0; sx < SS; sx++) {
                    const v = (y + (sy + 0.5) / SS) / size;
                    const u = (x + (sx + 0.5) / SS) / size;
                    if (!inRoundedRect(u, v)) continue;
                    const gx = 0.54 + (u - 0.5) / ZOOM, gy = 0.48 + (v - 0.5) / ZOOM;
                    const c = !inV(gx, gy) && inPlus(gx, gy) ? SMALL_PLUS : glyph(gx, gy) || plainBackground(u, v);
                    r += c[0]; g += c[1]; b += c[2]; a += 1;
                }
            }
            const i = (y * size + x) * 4;
            if (a) { px[i] = Math.round(r / a); px[i + 1] = Math.round(g / a); px[i + 2] = Math.round(b / a); }
            px[i + 3] = Math.round((a / (SS * SS)) * 255);
        }
    }
    return px;
}

// ---------- PNG ----------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
function crc32(buf) {
    let c = 0xffffffff;
    for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
}
function toPng(size, rgba, height = size) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bits por canal
    ihdr[9] = 6; // RGBA
    const raw = Buffer.alloc(height * (size * 4 + 1));
    for (let y = 0; y < height; y++) {
        raw[y * (size * 4 + 1)] = 0; // filtro "none"
        rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
    }
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
        chunk('IEND', Buffer.alloc(0))
    ]);
}

// ---------- ICO (entradas PNG, suportadas desde o Windows Vista) ----------
function toIco(pngs) {
    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2); // tipo ícone
    header.writeUInt16LE(pngs.length, 4);
    const entries = [];
    let offset = 6 + 16 * pngs.length;
    for (const { size, data } of pngs) {
        const e = Buffer.alloc(16);
        e[0] = size >= 256 ? 0 : size;
        e[1] = size >= 256 ? 0 : size;
        e.writeUInt16LE(1, 4); // planos
        e.writeUInt16LE(32, 6); // bits por pixel
        e.writeUInt32LE(data.length, 8);
        e.writeUInt32LE(offset, 12);
        offset += data.length;
        entries.push(e);
    }
    return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

// O desenho também é usado por tools/build-tv.js (ícone e banner do app de TV).
module.exports = { render, toPng, inV, inPlus, glyph, background, colorAt, BG_TOP, BG_BOTTOM, V_COLOR, PLUS_COLOR };

if (require.main === module) {
    const icoSizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
    const pngs = icoSizes.map((size) => ({ size, data: toPng(size, render(size)) }));
    fs.mkdirSync(path.join(ROOT, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'assets', 'vplus.ico'), toIco(pngs));
    for (const size of [192, 512]) {
        fs.writeFileSync(path.join(ROOT, 'public', `icon-${size}.png`), toPng(size, render(size)));
    }
    // Celular: Android "maskable" (desenho dentro da zona segura de 80%) e iPhone (o iOS arredonda sozinho).
    fs.writeFileSync(path.join(ROOT, 'public', 'icon-maskable-512.png'), toPng(512, render(512, { fullBleed: true, scale: 0.78 })));
    fs.writeFileSync(path.join(ROOT, 'public', 'apple-touch-icon.png'), toPng(180, render(180, { fullBleed: true, scale: 0.9 })));
    // Favicon (aba do navegador): versão simplificada, legível em 16–48 px.
    fs.writeFileSync(path.join(ROOT, 'public', 'favicon.ico'), toIco([16, 32, 48].map((size) => ({ size, data: toPng(size, render(size, { small: true })) }))));
    fs.writeFileSync(path.join(ROOT, 'public', 'favicon-32.png'), toPng(32, render(32, { small: true })));
    console.log('• ícones gerados: assets/vplus.ico, public/icon-192/512.png, icon-maskable-512.png, apple-touch-icon.png, favicon.ico, favicon-32.png');
}
