#!/usr/bin/env node
// Gera só o ADMIN_PASSWORD_HASH para a senha que VOCÊ escolher (sem mexer no 2FA nem no APP_SECRET).
//
//   node tools/hash-password.js "minha senha forte aqui"
//
// Cole o valor impresso na variável ADMIN_PASSWORD_HASH da Vercel e faça Redeploy.
// A senha em si não é guardada em lugar nenhum: só o hash.

const S = require('../api/_lib/security');

const password = process.argv[2];
if (!password) {
    console.error('Uso: node tools/hash-password.js "sua senha com 12+ caracteres"');
    process.exit(1);
}
if (password.length < 12) {
    console.error('A senha precisa ter pelo menos 12 caracteres. Uma frase longa funciona bem (ex.: "meu gato come atum de manha").');
    process.exit(1);
}

console.log(`ADMIN_PASSWORD_HASH=${S.hashPassword(password)}`);
