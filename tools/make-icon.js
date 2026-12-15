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
const BG_TOP = [0x8f, 0x72, 0xff];
const BG_BOTTOM = [0x5a, 0x3c, 0xe0];
const V_COLOR = [0xff, 0xff, 0xff];
const PLUS_COLOR = [0xff, 0xd1, 0x66];

const V_STROKES = [
    [[0.17, 0.29], [0.39, 0.75]],
    [[0.61, 0.29], [0.39, 0.75]]
];
const V_HALF_WIDTH = 0.068;
const PLUS = { cx: 0.80, cy: 0.33, arm: 0.095, half: 0.04 };
const CORNER = 0.22;

function inRoundedRect(x, y) {
    const r = CORNER;
    const dx = Math.max(r - x, 0, x - (1 - r));
    const dy = Math.max(r - y, 0, y - (1 - r));
    return dx * dx + dy * dy <= r * r;
}

function distToSegment(px, py, [ax, ay], [bx, by]) {
    const vx = bx - ax, vy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
    return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function inV(x, y) {
    return V_STROKES.some(([a, b]) => distToSegment(x, y, a, b) <= V_HALF_WIDTH);
}

function inPlus(x, y) {
    const { cx, cy, arm, half } = PLUS;
    const h = Math.abs(x - cx) <= arm && Math.abs(y - cy) <= half;
    const v = Math.abs(y - cy) <= arm && Math.abs(x - cx) <= half;
    return h || v;
}

/**
 * RGBA com antialiasing por supersampling.
 * fullBleed: fundo ocupando o quadrado inteiro e desenho reduzido (scale), para
 * ícones "maskable" do Android e o ícone do iPhone: o sistema recorta a forma.
 */
function render(size, { fullBleed = false, scale = 1 } = {}) {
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
                    let c;
                    if (inV(du, dv)) c = V_COLOR;
                    else if (inPlus(du, dv)) c = PLUS_COLOR;
                    else c = BG_TOP.map((t, i) => t + (BG_BOTTOM[i] - t) * v);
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
module.exports = { render, toPng, inV, inPlus, BG_TOP, BG_BOTTOM, V_COLOR, PLUS_COLOR };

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
    console.log('• ícones gerados: assets/vplus.ico, public/icon-192/512.png, icon-maskable-512.png, apple-touch-icon.png');
}
