'use strict';
class HttpError extends Error {
    constructor(status, code, message) {
        super(message || code);
        this.status = status;
        this.code = code;
    }
}

function send(res, status, data, headers = {}) {
    const body = data === undefined ? '' : JSON.stringify(data);
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    res.end(body);
}

async function readJson(req, limit = 16 * 1024) {
    if (req.body !== undefined && req.body !== null && req.body !== '') {
        if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
        try { return JSON.parse(String(req.body)); } catch { throw new HttpError(400, 'bad_request', 'JSON inválido.'); }
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > limit) throw new HttpError(413, 'too_large', 'Corpo grande demais.');
        chunks.push(chunk);
    }
    if (!size) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'bad_request', 'JSON inválido.'); }
}

// Em POST exigimos JSON: um <form> de outro site não consegue enviar isso sem passar pelo CORS.
function requireJson(req) {
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
        throw new HttpError(415, 'bad_request', 'Use Content-Type: application/json.');
    }
}

function clientIp(req) {
    // Na Vercel o x-forwarded-for é reescrito pela borda; o primeiro item é o cliente.
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return xff || req.socket?.remoteAddress || 'unknown';
}

// CORS só para as rotas do usuário (autenticadas por Bearer, sem cookie). O app de
// Windows abre em http://127.0.0.1:<porta>, então aceitamos localhost e o próprio site.
function applyCors(req, res) {
    const origin = req.headers.origin;
    if (!origin) return;
    const host = req.headers.host;
    const same = host && (origin === `https://${host}` || origin === `http://${host}`);
    if (same || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.setHeader('Access-Control-Max-Age', '600');
    }
}

module.exports = { HttpError, send, readJson, requireJson, clientIp, applyCors };
