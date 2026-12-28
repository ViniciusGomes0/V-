// Addons da CONTA (código de acesso), não do aparelho: instalou no PC, aparece na TV do pai,
// no celular e em qualquer perfil. O servidor guarda só a lista de endereços (manifest.json);
// cada aparelho baixa os manifests sozinho.
//
// Regras:
//  - Ao entrar: se a conta já tem lista, ela vale (a mais nova ganha, pelo horário da mudança).
//  - Conta sem lista ainda: este aparelho manda a dele, mas só se alguém já mexeu nela
//    (um aparelho recém-instalado, com os addons padrão, nunca apaga a escolha de outro).
//  - Instalou/removeu/restaurou um addon: grava na conta na hora.

import { apiPost } from './auth.js';
import { DEFAULT_ADDON_URLS, onlyDefaults } from './addons.js';

const MTIME_KEY = 'vplus.addons.mtime';
const urlsOf = (state) => state.ctx.addons.map((a) => a.transportUrl);
const same = (a, b) => a.length === b.length && a.every((u, i) => u === b[i]);
// Aparelho com a lista padrão (mesmo a antiga, sem o FenixFlix) não manda nada para a conta.
const isDefault = onlyDefaults;

let pendingPush = null;

async function push(urls, mtime) {
    pendingPush = { urls, mtime };
    try {
        const { status } = await apiPost('addons/put', { urls, mtime });
        if (status === 200) pendingPush = null;
    } catch { /* sem internet: tenta de novo quando a conexão voltar */ }
}

/** Antes do primeiro Init: traz a lista da conta (ou manda a deste aparelho, se for a primeira vez). */
export async function pullAccountAddons(store) {
    const local = urlsOf(store.getState());
    const localMtime = Number(localStorage.getItem(MTIME_KEY) || 0);
    let server = null;
    try {
        const { status, data } = await apiPost('addons', {});
        if (status === 200) server = data;
    } catch { /* sem internet: fica com a lista deste aparelho */ }
    if (!server) return false;
    // clientMtime: a conta já recebeu esta lista, de um aparelho com o relógio adiantado.
    if (Array.isArray(server.urls) && (server.mtime >= localMtime || server.clientMtime === localMtime)) {
        localStorage.setItem(MTIME_KEY, String(server.mtime));
        if (!same(server.urls, local)) {
            store.dispatch({ type: 'SetAddonUrls', urls: server.urls });
            return true; // mudou
        }
    } else if (localMtime > (server.mtime || 0) || (local.length && !isDefault(local))) {
        const mtime = localMtime || Date.now();
        localStorage.setItem(MTIME_KEY, String(mtime));
        await push(local, mtime);
    }
    return false;
}

/** Depois do login: cada mudança feita pela pessoa na tela de Addons vai para a conta. */
export function watchAddonChanges(store) {
    let resetting = false;
    store.subscribe((state, msg) => {
        if (msg.type === 'ResetAddons') { resetting = true; return; }
        const userChange = msg.type === 'AddonInstalled' || msg.type === 'UninstallAddon' || (resetting && msg.type === 'AddonsLoaded');
        if (!userChange) return;
        resetting = false;
        const mtime = Date.now();
        localStorage.setItem(MTIME_KEY, String(mtime));
        push(urlsOf(state), mtime);
    });
    window.addEventListener('online', () => { if (pendingPush) push(pendingPush.urls, pendingPush.mtime); });
    // App que fica aberto dias (TV): ao voltar para ele, confere se a lista da conta mudou em outro aparelho.
    let lastCheck = Date.now();
    document.addEventListener('visibilitychange', async () => {
        if (document.hidden || pendingPush || Date.now() - lastCheck < 60 * 1000) return;
        lastCheck = Date.now();
        if (await pullAccountAddons(store)) store.dispatch({ type: 'Init' });
    });
}
