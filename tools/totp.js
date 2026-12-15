#!/usr/bin/env node
// Gera no computador o código de 6 dígitos do painel (no lugar do app autenticador).
// Lê a chave de .local/vercel-variaveis.txt (ADMIN_TOTP_SECRET) ou de um argumento.
//
//   node tools/totp.js            -> mostra o código atual
//   node tools/totp.js --watch    -> fica atualizando a cada segundo (Ctrl+C para sair)
//   node tools/totp.js CHAVE      -> usa uma chave informada
//
// Atenção: com a chave e a senha no mesmo PC, o 2FA protege contra quem não tem acesso a este
// computador, mas é mais fraco do que um app no celular. Use o celular assim que puder.

const fs = require('fs');
const path = require('path');
const S = require('../api/_lib/security');

const args = process.argv.slice(2);
const watch = args.includes('--watch');
let secret = args.find((a) => !a.startsWith('--'));

if (!secret) {
    try {
        const txt = fs.readFileSync(path.join(__dirname, '..', '.local', 'vercel-variaveis.txt'), 'utf8');
        secret = (/^ADMIN_TOTP_SECRET=(\S+)/m.exec(txt) || [])[1];
    } catch { /* sem arquivo */ }
}
if (!secret) {
    console.error('Não achei a chave. Passe como argumento: node tools/totp.js CHAVE');
    process.exit(1);
}

// O relógio do PC pode estar adiantado/atrasado (o painel só tolera 30 s). Usamos a hora do próprio
// servidor, lida do cabeçalho Date da resposta, para o código sempre bater.
const SITE = process.env.VPLUS_URL || 'https://vplus-sage.vercel.app/';
let offset = 0;
let synced = false;

async function sync() {
    try {
        const t0 = Date.now();
        const r = await fetch(SITE, { method: 'HEAD', signal: AbortSignal.timeout(8000) });
        const d = new Date(r.headers.get('date'));
        if (!isNaN(d)) { offset = d.getTime() - (t0 + (Date.now() - t0) / 2); synced = true; }
    } catch { /* sem internet: usa o relógio do PC */ }
}

function show() {
    const now = Date.now() + offset;
    const code = S.totp(secret, now);
    const left = 30 - (Math.floor(now / 1000) % 30);
    const clock = synced ? `hora do servidor (PC ${offset > 0 ? 'atrasado' : 'adiantado'} ${Math.abs(Math.round(offset / 1000))}s)` : 'hora do PC (sem internet)';
    return `Código do painel: ${code.slice(0, 3)} ${code.slice(3)}   (muda em ${String(left).padStart(2, ' ')}s)  [${clock}]`;
}

(async () => {
    await sync();
    if (!watch) return console.log(show());
    console.log('Código do painel V+ (Ctrl+C para sair)\n');
    const tick = () => process.stdout.write('\r' + show() + '          ');
    tick();
    setInterval(tick, 1000);
    setInterval(sync, 60_000);
})();
