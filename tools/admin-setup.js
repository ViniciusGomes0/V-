#!/usr/bin/env node
// Gera os segredos do painel administrativo. Rode UMA vez e cole os valores nas
// variáveis de ambiente da Vercel (Settings → Environment Variables).
//
//   node tools/admin-setup.js                -> sorteia uma senha forte e mostra uma vez
//   node tools/admin-setup.js "minha senha"  -> usa a senha informada (mín. 12 caracteres)
//
// Nada é salvo em arquivo: copie a saída agora.

const crypto = require('crypto');
const S = require('../api/_lib/security');

let password = process.argv[2];
let generated = false;
if (!password) {
    password = crypto.randomBytes(18).toString('base64url');
    generated = true;
}
if (password.length < 12) {
    console.error('A senha precisa ter pelo menos 12 caracteres.');
    process.exit(1);
}

const totpSecret = S.base32Encode(crypto.randomBytes(20));
const appSecret = crypto.randomBytes(32).toString('base64url');
const otpauth = `otpauth://totp/V%2B%20Admin?secret=${totpSecret}&issuer=V%2B&period=30&digits=6`;

console.log(`
=== Variáveis para a Vercel (Settings → Environment Variables) ===

APP_SECRET=${appSecret}
ADMIN_PASSWORD_HASH=${S.hashPassword(password)}
ADMIN_TOTP_SECRET=${totpSecret}
DATABASE_URL=<a connection string do seu PostgreSQL (Neon, Supabase…)>

=== Sua senha do painel${generated ? ' (sorteada — anote agora, não será mostrada de novo)' : ''} ===

${generated ? password : '(a que você informou)'}

=== 2FA: cadastre no Google Authenticator / Authy / 1Password ===

Chave manual (tipo "baseado em tempo"): ${totpSecret}
Ou abra este endereço no celular: ${otpauth}

Depois do deploy, entre em https://SEU-SITE/admin/ com a senha + o código de 6 dígitos do app.
`);
