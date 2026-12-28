#!/usr/bin/env node
// Servidor de desenvolvimento: site (public/) + API de login, tudo em http://localhost:4180.
// Sem DATABASE_URL usa um PostgreSQL em memória (PGlite) — os dados somem ao fechar.
// Com DATABASE_URL usa o seu PostgreSQL de verdade.
//
//   node tools/dev-api.js

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const S = require('../api/_lib/security');

// Lê o .env.local (DATABASE_URL do banco local), se existir. Não sobrescreve o que já está no ambiente.
try {
    for (const line of fs.readFileSync(path.join(__dirname, '..', '.env.local'), 'utf8').split(/\r?\n/)) {
        const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
        if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
    }
} catch { /* sem .env.local: usa o banco em memória */ }

const PORT = Number(process.env.PORT) || 4180;
const PUBLIC = path.join(__dirname, '..', 'public');

// Segredos só de desenvolvimento (a menos que você já tenha definido os seus).
process.env.APP_SECRET ||= crypto.randomBytes(32).toString('base64url');
process.env.ADMIN_TOTP_SECRET ||= 'JBSWY3DPEHPK3PXP';
const DEV_PASSWORD = 'admin-de-desenvolvimento';
const usingDevPassword = !process.env.ADMIN_PASSWORD_HASH;
if (usingDevPassword) process.env.ADMIN_PASSWORD_HASH = S.hashPassword(DEV_PASSWORD);

async function main() {
    const db = require('../api/_lib/db');
    if (!process.env.DATABASE_URL) {
        const { PGlite } = require('@electric-sql/pglite');
        db.setDb(new PGlite());
        console.log('Banco: PostgreSQL em memória (PGlite). Defina DATABASE_URL para usar o seu.');
    } else {
        console.log('Banco: DATABASE_URL');
    }
    const api = require('../api/index');

    const MIME = {
        '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
        '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.webmanifest': 'application/manifest+json'
    };

    http.createServer((req, res) => {
        let url, p;
        try {
            url = new URL(req.url, 'http://x');
            p = decodeURIComponent(url.pathname);
        } catch { // "%" malformado (ex.: /%)
            res.statusCode = 400;
            return res.end('endereço inválido');
        }
        if (url.pathname.startsWith('/api/')) {
            // Imita o rewrite do vercel.json.
            req.url = `/api/index?r=${encodeURIComponent(url.pathname.slice(5))}`;
            if (url.pathname === '/api/admin/login') {
                console.log(`  (2FA de desenvolvimento agora: ${S.totp(process.env.ADMIN_TOTP_SECRET)})`);
            }
            return api(req, res);
        }
        if (p === '/admin') p = '/admin/';
        if (p.endsWith('/')) p += 'index.html';
        const file = path.normalize(path.join(PUBLIC, p));
        if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            res.statusCode = 404;
            return res.end('não encontrado');
        }
        res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store');
        fs.createReadStream(file).pipe(res);
    }).listen(PORT, '127.0.0.1', () => {
        console.log(`\nSite:   http://localhost:${PORT}/`);
        console.log(`Painel: http://localhost:${PORT}/admin/`);
        console.log(`  senha:  ${usingDevPassword ? DEV_PASSWORD : '(a sua, de ADMIN_PASSWORD_HASH)'}`);
        console.log(`  2FA:    chave ${process.env.ADMIN_TOTP_SECRET} (ou veja o código impresso aqui a cada login)\n`);
    });
}

main().catch((e) => { console.error(e); process.exit(1); });
