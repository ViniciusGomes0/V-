// V+ — servidor de desenvolvimento (sem dependências).
// 1) Serve o cliente web em /            (pasta public/)
// 2) Serve um addon de demonstração em /addon/manifest.json, seguindo o
//    protocolo de addons do Stremio: /{resource}/{type}/{id}[/{extra}].json
//
// 3) Quando empacotado como VPlus.exe (Node Single Executable Application),
//    instala-se em %LOCALAPPDATA%\Programs\VPlus, cria atalhos e abre o app numa
//    janela própria (Edge/Chrome em modo --app). Veja build-app.js.
//
// Uso (dev): node server.js   →  http://localhost:4170

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFileSync } = require('child_process');

const APP_VERSION = '1.2.0';
const ADDON_PREFIX = '/addon';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DIST_EXE = path.join(__dirname, 'dist', 'VPlus.exe');

// Rodando como executável? Então os arquivos de public/ vêm embutidos no .exe.
let sea = null;
try {
    const mod = require('node:sea');
    if (mod.isSea()) sea = mod;
} catch { /* node antigo ou modo dev */ }
const IS_DESKTOP = !!sea;

const PORT = Number(process.env.PORT) || (IS_DESKTOP ? 4171 : 4170);

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon'
};

function sendJSON(res, status, body, cacheMaxAge, cors = false) {
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff' };
    if (cors) headers['Access-Control-Allow-Origin'] = '*'; // só para o addon (obrigatório no protocolo)
    if (cacheMaxAge) headers['Cache-Control'] = `max-age=${cacheMaxAge}, public`;
    res.writeHead(status, headers);
    res.end(JSON.stringify(body));
}

// Addon de demonstração: arquivos estáticos em public/addon/ (gerados por tools/build-addon.js).
// Aqui só acrescentamos o CORS, obrigatório no protocolo, e o tipo JSON.
function serveAddon(urlPath, res) {
    const decoded = safeDecode(urlPath);
    const rel = decoded === null ? '' : path.normalize(decoded.replace(/^\/+/, ''));
    const data = rel.startsWith('addon') && !rel.includes('..') ? readPublicFile(rel) : null;
    if (!data) return sendJSON(res, 404, { err: 'not found' }, 0, true);
    res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=3600'
    });
    res.end(data);
}

function readPublicFile(rel) {
    // App instalado com uma versão do site baixada pelo atualizador: ela tem prioridade.
    if (activeWeb) {
        const file = path.join(activeWeb.dir, rel);
        if (!file.startsWith(activeWeb.dir + path.sep)) return null;
        try {
            return fs.readFileSync(file);
        } catch {
            return null;
        }
    }
    if (sea) {
        try {
            return Buffer.from(sea.getAsset(`public/${rel.replace(/\\/g, '/')}`));
        } catch {
            return null;
        }
    }
    try {
        return fs.readFileSync(path.join(PUBLIC_DIR, rel));
    } catch {
        return null;
    }
}

/** decodeURIComponent que não derruba o servidor com "%" malformado (ex.: /%E0%A4%A). */
function safeDecode(value) {
    try {
        return decodeURIComponent(value);
    } catch {
        return null;
    }
}

function serveStatic(urlPath, res) {
    const decoded = urlPath === '/' ? 'index.html' : safeDecode(urlPath);
    if (decoded === null) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('400');
    }
    const rel = path.normalize(decoded.replace(/^\/+/, ''));
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
        res.writeHead(403);
        return res.end();
    }
    const data = readPublicFile(rel);
    if (!data) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('404');
    }
    res.writeHead(200, {
        'Content-Type': MIME[path.extname(rel)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin'
    });
    res.end(data);
}

/**
 * Envia um arquivo do disco. Abre antes de responder: se ele sumiu (a faxina apaga pedaços), chama
 * missing() em vez de derrubar o app. Erro no meio corta só esta resposta, e o arquivo é fechado
 * também quando o cliente desconecta.
 */
function sendFile(file, res, headers, missing) {
    fs.open(file, 'r', (err, fd) => {
        if (err) return missing();
        fs.fstat(fd, (statErr, stat) => {
            if (statErr || res.destroyed) {
                fs.close(fd, () => {});
                return statErr ? missing() : undefined;
            }
            res.writeHead(200, { ...headers, 'Content-Length': stat.size });
            pipeline(fs.createReadStream(file, { fd }), res).catch(() => {});
        });
    });
}

/** Download do instalador (só no servidor de desenvolvimento/site). */
function serveDownload(res) {
    sendFile(DIST_EXE, res, {
        'Content-Type': 'application/vnd.microsoft.portable-executable',
        'Content-Disposition': 'attachment; filename="VPlus.exe"'
    }, () => {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('O instalador ainda não foi gerado. Rode: node prototipo/build-app.js');
    });
}

let lastHeartbeat = Date.now();
let byeAt = 0;

// Rotas que mudam o estado do app só aceitam chamadas da própria janela (sem Origin de outro site).
// Um <img> ou link de outro site não manda Origin, mas o navegador conta de onde veio em Sec-Fetch-Site.
// Sem esse cabeçalho o pedido é aceito: o ffmpeg lê /src/{id} assim. "same-site" é outra porta do PC.
function sameOriginOnly(req) {
    if (/^(cross-site|same-site)$/i.test(req.headers['sec-fetch-site'] || '')) return false;
    const origin = req.headers.origin;
    return !origin || origin === `http://${req.headers.host}`;
}

// Proteção contra DNS rebinding: um site malicioso que aponte o próprio domínio para 127.0.0.1
// chega com outro Host. Só atendemos 127.0.0.1/localhost (a não ser que HOST libere a rede local).
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const CHECK_HOST = IS_DESKTOP || !process.env.HOST;

function createServer() {
    return http.createServer((req, res) => {
        try {
            handleRequest(req, res);
        } catch (e) {
            // Nenhuma requisição derruba o app.
            if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('500');
            if (IS_DESKTOP) log('erro na requisição:', e.message); else console.error(e);
        }
    });
}

function handleRequest(req, res) {
        if (CHECK_HOST && !LOOPBACK_HOST.test(req.headers.host || '')) {
            res.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end('421');
        }
        let urlPath;
        try {
            urlPath = new URL(req.url, 'http://localhost').pathname;
        } catch {
            res.writeHead(400);
            return res.end();
        }
        const isAddon = urlPath.startsWith(ADDON_PREFIX + '/');
        if (req.method === 'OPTIONS') {
            // Pré-requisição CORS: só o addon é público para outros sites.
            res.writeHead(204, isAddon ? { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' } : {});
            return res.end();
        }
        if (isAddon) return serveAddon(urlPath, res);
        if (urlPath === '/app-info.json') {
            // Parte da configuração vem de public/app-info.json (o mesmo arquivo que a Vercel serve).
            const base = appConfig();
            const localInstaller = !IS_DESKTOP && fs.existsSync(DIST_EXE) ? '/download/VPlus.exe' : '';
            return sendJSON(res, 200, {
                ...base,
                version: APP_VERSION,
                webVersion: activeWeb ? activeWeb.commit.slice(0, 7) : 'embutida',
                dlna: process.platform === 'win32', // envio para TV disponível neste servidor
                bridge: process.platform === 'win32', // lê a fonte uma vez só para player, conversor e TV (/src/*)
                transcode: process.platform === 'win32', // converte HEVC/10 bits/4K para tocar aqui (/play/*)
                desktop: IS_DESKTOP,
                ...(IS_DESKTOP ? { deviceId: getDesktopDeviceId() } : {}),
                installerUrl: localInstaller || base.installerUrl || ''
            });
        }
        if (urlPath === '/heartbeat') {
            if (!sameOriginOnly(req)) return sendJSON(res, 403, { err: 'forbidden' }); // outro site não mantém o app aberto
            lastHeartbeat = Date.now();
            res.writeHead(204);
            return res.end();
        }
        if (urlPath === '/bye' && req.method === 'POST') {
            if (!sameOriginOnly(req)) return sendJSON(res, 403, { err: 'forbidden' }); // outro site não fecha o app
            byeAt = Date.now();
            res.writeHead(204);
            return res.end();
        }
        if (urlPath.startsWith('/src/')) return handleSourceRoute(urlPath, req, res); // vídeo pela ponte local
        if (urlPath.startsWith('/tv/')) return handleTvRoute(urlPath, req, res); // TV por DLNA (só no PC)
        if (urlPath.startsWith('/play/')) return handlePlayRoute(urlPath, req, res); // conversão para tocar aqui
        if (IS_DESKTOP && urlPath === '/update/status') return sendJSON(res, 200, publicUpdateState());
        if (IS_DESKTOP && urlPath === '/update/apply' && req.method === 'POST') {
            if (!sameOriginOnly(req)) return sendJSON(res, 403, { err: 'forbidden' });
            return sendJSON(res, 200, applyUpdate());
        }
        if (IS_DESKTOP && urlPath === '/update/events') {
            // Server-Sent Events: a janela fica conectada e o aviso chega no mesmo instante.
            if (!sameOriginOnly(req)) return sendJSON(res, 403, { err: 'forbidden' });
            res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
            res.write(`retry: 3000\ndata: ${JSON.stringify(publicUpdateState())}\n\n`);
            updateListeners.add(res);
            req.on('close', () => updateListeners.delete(res));
            return;
        }
        if (IS_DESKTOP && urlPath === '/update/check' && req.method === 'POST') {
            if (!sameOriginOnly(req)) return sendJSON(res, 403, { err: 'forbidden' });
            const last = updates.lastCheck ? Date.parse(updates.lastCheck) : 0;
            if (Date.now() - last > MIN_CHECK_GAP_MS) checkForUpdates();
            return sendJSON(res, 202, publicUpdateState());
        }
        if (urlPath === '/download/VPlus.exe' && !IS_DESKTOP) return serveDownload(res);
        serveStatic(urlPath, res);
}

function appConfig() {
    try {
        return JSON.parse(readPublicFile('app-info.json'));
    } catch {
        return {};
    }
}

// ---------------------------------------------------------------------------
// Modo app (VPlus.exe)
// ---------------------------------------------------------------------------
const INSTALL_DIR = process.env.VPLUS_HOME || path.join(process.env.LOCALAPPDATA || os.homedir(), 'Programs', 'VPlus');
const INSTALLED_EXE = path.join(INSTALL_DIR, 'VPlus.exe');
const NEW_EXE = path.join(INSTALL_DIR, 'VPlus.new.exe');
const OLD_EXE = path.join(INSTALL_DIR, 'VPlus.old.exe');
const LOG_FILE = path.join(INSTALL_DIR, 'vplus.log');
const IDLE_EXIT_MS = 3 * 60 * 1000;
const RUNNING_INSTALLED = path.resolve(process.execPath).toLowerCase() === path.resolve(INSTALLED_EXE).toLowerCase();

let appServer = null;
let devServer = null;
let appWindow = null;

// ID fixo deste PC para o login por código. A página guarda o dela no localStorage, que é
// por endereço (porta): se o app abrir em outra porta, ela perderia o ID e o servidor de
// login contaria um aparelho novo a cada abertura. Guardado aqui, sobrevive à troca de porta.
let desktopDeviceId = null;
function getDesktopDeviceId() {
    if (desktopDeviceId) return desktopDeviceId;
    const file = path.join(INSTALL_DIR, 'device-id');
    try {
        const saved = fs.readFileSync(file, 'utf8').trim();
        if (/^[A-Za-z0-9_-]{16,64}$/.test(saved)) return (desktopDeviceId = saved);
    } catch { /* ainda não existe */ }
    const id = require('crypto').randomBytes(18).toString('base64url');
    try {
        fs.mkdirSync(INSTALL_DIR, { recursive: true });
        fs.writeFileSync(file, id);
    } catch { /* sem disco: vale só nesta execução */ }
    return (desktopDeviceId = id);
}

function log(...args) {
    const line = `[${new Date().toISOString()}] ${args.join(' ')}\n`;
    try {
        fs.mkdirSync(INSTALL_DIR, { recursive: true });
        fs.appendFileSync(LOG_FILE, line);
    } catch { /* sem log */ }
}

function powershell(script, env = {}) {
    return execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
        env: { ...process.env, ...env },
        windowsHide: true,
        stdio: 'ignore'
    });
}

/** Copia o .exe para %LOCALAPPDATA%\Programs\VPlus e cria atalhos na Área de Trabalho e no Menu Iniciar. */
function install() {
    fs.mkdirSync(INSTALL_DIR, { recursive: true });
    fs.copyFileSync(process.execPath, INSTALLED_EXE);
    powershell(`
        $shell = New-Object -ComObject WScript.Shell
        foreach ($dir in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))) {
            $lnk = $shell.CreateShortcut((Join-Path $dir 'V+.lnk'))
            $lnk.TargetPath = $env:VPLUS_EXE
            $lnk.WorkingDirectory = $env:VPLUS_DIR
            $lnk.Description = 'V+'
            $lnk.Save()
        }`, { VPLUS_EXE: INSTALLED_EXE, VPLUS_DIR: INSTALL_DIR });
    log('instalado em', INSTALL_DIR);
}

function findBrowser() {
    const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    return [
        path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')
    ].find((p) => fs.existsSync(p));
}

/** Abre o app numa janela própria, sem barra de endereço. */
function openAppWindow(url) {
    const browser = findBrowser();
    if (!browser) {
        log('nenhum Edge/Chrome encontrado; abrindo navegador padrão');
        spawn('cmd.exe', ['/c', 'start', '""', url], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
        return null;
    }
    const child = spawn(browser, [
        `--app=${url}`,
        `--user-data-dir=${path.join(INSTALL_DIR, 'profile')}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=1280,800',
        // Filme começa sozinho ao clicar em Assistir (sem o Edge/Chrome barrar vídeo com som).
        '--autoplay-policy=no-user-gesture-required'
    ], { stdio: 'ignore' });
    log('janela aberta com', browser);
    return child;
}

async function existingInstance(port) {
    try {
        const resp = await fetch(`http://127.0.0.1:${port}/app-info.json`, { signal: AbortSignal.timeout(1500) });
        const info = await resp.json();
        return info.app === 'vplus' && info.desktop;
    } catch {
        return false;
    }
}

function listen(server, port) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve(server.address().port));
    });
}

// ---------------------------------------------------------------------------
// Atualizador (estilo Claude Desktop): baixa em segundo plano, avisa
// "Reinicie para atualizar" e aplica no reinício.
//
//  • Site: a cada commit no GitHub que mude algo em public/, baixa só os
//    arquivos alterados, confere o hash git de cada um e guarda em web/<commit>.
//  • App: se o último release tiver versão maior que APP_VERSION, baixa o novo
//    VPlus.exe, confere tamanho e sha256 e troca o executável no reinício.
//
// O repositório vem de public/app-info.json ("repo" e "branch").
// GITHUB_API / GITHUB_RAW podem ser trocados por variáveis de ambiente (testes).
// ---------------------------------------------------------------------------
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const GITHUB_API = process.env.VPLUS_GITHUB_API || 'https://api.github.com';
const GITHUB_RAW = process.env.VPLUS_GITHUB_RAW || 'https://raw.githubusercontent.com';
const WEB_DIR = path.join(INSTALL_DIR, 'web');
const WEB_STATE = path.join(WEB_DIR, 'state.json');
const CHECK_INTERVAL_MS = Number(process.env.VPLUS_CHECK_INTERVAL_MS) || 10 * 60 * 1000;
const MIN_CHECK_GAP_MS = 2 * 60 * 1000; // pedidos da janela (ao voltar para ela) no máximo a cada 2 min

// Janelas abertas ouvindo /update/events: recebem o estado na hora em que muda.
const updateListeners = new Set();
function notifyUpdate() {
    const data = `data: ${JSON.stringify(publicUpdateState())}\n\n`;
    for (const res of updateListeners) { try { res.write(data); } catch { updateListeners.delete(res); } }
}
setInterval(() => { for (const res of updateListeners) { try { res.write(': ping\n\n'); } catch { updateListeners.delete(res); } } }, 25000).unref();
const FIRST_CHECK_DELAY_MS = Number(process.env.VPLUS_FIRST_CHECK_MS) || 15 * 1000;
const TEXT_EXT = new Set(['.html', '.js', '.css', '.json', '.svg', '.md', '.txt']);
const SAFE_REL = /^[A-Za-z0-9._\-/]+$/;

let activeWeb = null; // { commit, dir, files: { rel: blobSha } }
const updates = { checking: false, lastCheck: null, error: null, web: null, app: null, lastSeenCommit: null };

function publicUpdateState() {
    return {
        checking: updates.checking,
        lastCheck: updates.lastCheck,
        error: updates.error,
        ready: !!(updates.web || updates.app),
        web: updates.web ? { commit: updates.web.commit.slice(0, 7) } : null,
        app: updates.app ? { version: updates.app.version } : null,
        appVersion: APP_VERSION,
        webVersion: activeWeb ? activeWeb.commit.slice(0, 7) : 'embutida'
    };
}

/** Hash que o git usa para arquivos: sha1("blob <tamanho>\0<conteúdo>"). */
function gitBlobSha(buf) {
    return crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
}

function readState() {
    try {
        return JSON.parse(fs.readFileSync(WEB_STATE, 'utf8'));
    } catch {
        return {};
    }
}

function writeState(state) {
    fs.mkdirSync(WEB_DIR, { recursive: true });
    fs.writeFileSync(WEB_STATE, JSON.stringify(state, null, 2));
}

function validWebBuild(entry) {
    if (!entry || !/^[0-9a-f]{40}$/.test(entry.commit) || !entry.files) return null;
    const dir = path.join(WEB_DIR, entry.commit.slice(0, 12));
    const complete = Object.keys(entry.files).every((rel) => fs.existsSync(path.join(dir, rel)));
    return complete ? { commit: entry.commit, dir, files: entry.files } : null;
}

/** Na abertura do app: aplica a atualização pendente e carrega a versão ativa. */
function loadWebState() {
    const state = readState();
    // App de versão nova: o site embutido nele é o mais novo. O baixado pela versão anterior
    // ficava na frente e o app novo abria com as telas velhas.
    if (state.appVersion !== APP_VERSION) {
        delete state.active;
        delete state.pending;
        state.appVersion = APP_VERSION;
        writeState(state);
    }
    if (state.pending) {
        const pending = validWebBuild(state.pending);
        if (pending) {
            state.active = state.pending;
            log('atualização do site aplicada na abertura:', pending.commit.slice(0, 7));
        }
        delete state.pending;
        writeState(state);
    }
    activeWeb = validWebBuild(state.active);
    if (state.active && !activeWeb) {
        delete state.active;
        writeState(state);
    }
    cleanupWebDirs();
}

function cleanupWebDirs() {
    const keep = new Set([activeWeb && path.basename(activeWeb.dir), updates.web && path.basename(updates.web.dir)].filter(Boolean));
    try {
        for (const name of fs.readdirSync(WEB_DIR)) {
            if (name !== 'state.json' && !keep.has(name)) fs.rmSync(path.join(WEB_DIR, name), { recursive: true, force: true });
        }
    } catch { /* pasta ainda não existe */ }
}

/** Mapa rel → hash git dos arquivos do site em uso agora (baixado ou embutido no .exe). */
let embeddedFilesCache = null;
function currentWebFiles() {
    if (activeWeb) return activeWeb.files;
    if (!embeddedFilesCache) {
        embeddedFilesCache = {};
        let list = [];
        try { list = JSON.parse(Buffer.from(sea.getAsset('public-files.json')).toString('utf8')); } catch { /* build antigo */ }
        for (const rel of list) {
            let buf = Buffer.from(sea.getAsset(`public/${rel}`));
            // O git guarda texto com LF; o build no Windows pode ter CRLF.
            if (TEXT_EXT.has(path.extname(rel))) buf = Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
            embeddedFilesCache[rel] = gitBlobSha(buf);
        }
    }
    return embeddedFilesCache;
}

async function github(pathname, accept = 'application/vnd.github+json') {
    const resp = await fetch(`${GITHUB_API}${pathname}`, {
        headers: { Accept: accept, 'User-Agent': 'VPlus-App' },
        signal: AbortSignal.timeout(20000)
    });
    if (!resp.ok) throw new Error(`GitHub ${pathname} → HTTP ${resp.status}`);
    return resp;
}

async function checkWebUpdate(repo, branch) {
    const commit = (await (await github(`/repos/${repo}/commits/${encodeURIComponent(branch)}`, 'application/vnd.github.sha')).text()).trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('commit inválido');
    if (commit === updates.lastSeenCommit || commit === activeWeb?.commit || commit === updates.web?.commit) return;

    const tree = await (await github(`/repos/${repo}/git/trees/${commit}?recursive=1`)).json();
    if (tree.truncated) throw new Error('árvore do repositório grande demais');
    const files = {};
    for (const entry of tree.tree || []) {
        if (entry.type !== 'blob' || !entry.path.startsWith('public/')) continue;
        const rel = entry.path.slice('public/'.length);
        if (!SAFE_REL.test(rel) || rel.split('/').includes('..')) continue;
        files[rel] = entry.sha;
    }
    if (!files['index.html']) throw new Error('commit sem public/index.html');

    const current = currentWebFiles();
    const same = Object.keys(files).length === Object.keys(current).length && Object.entries(files).every(([rel, sha]) => current[rel] === sha);
    updates.lastSeenCommit = commit;
    if (same) return; // o commit não mudou nada do site

    const dir = path.join(WEB_DIR, commit.slice(0, 12));
    fs.rmSync(dir, { recursive: true, force: true });
    let downloaded = 0;
    for (const [rel, sha] of Object.entries(files)) {
        const target = path.join(dir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        let buf = current[rel] === sha ? readPublicFile(rel) : null;
        if (buf && TEXT_EXT.has(path.extname(rel)) && !activeWeb) buf = Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
        if (!buf || gitBlobSha(buf) !== sha) {
            const url = `${GITHUB_RAW}/${repo}/${commit}/public/${rel.split('/').map(encodeURIComponent).join('/')}`;
            const resp = await fetch(url, { headers: { 'User-Agent': 'VPlus-App' }, signal: AbortSignal.timeout(30000) });
            if (!resp.ok) throw new Error(`download ${rel} → HTTP ${resp.status}`);
            buf = Buffer.from(await resp.arrayBuffer());
            if (gitBlobSha(buf) !== sha) throw new Error(`hash não confere: ${rel}`);
            downloaded++;
        }
        fs.writeFileSync(target, buf);
    }
    const state = readState();
    state.pending = { commit, files };
    writeState(state);
    updates.web = { commit, dir, files };
    notifyUpdate();
    log(`atualização do site pronta: ${commit.slice(0, 7)} (${downloaded} arquivo(s) baixado(s))`);
}

function isNewerVersion(a, b) {
    const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    }
    return false;
}

async function checkAppUpdate(repo) {
    if (!RUNNING_INSTALLED || updates.app) return;
    let release;
    try {
        release = await (await github(`/repos/${repo}/releases/latest`)).json();
    } catch (e) {
        if (/HTTP 404/.test(e.message)) return; // repositório ainda sem release
        throw e;
    }
    const version = String(release.tag_name || '').replace(/^v/i, '');
    if (!isNewerVersion(version, APP_VERSION)) return;
    const asset = (release.assets || []).find((a) => a.name === 'VPlus.exe');
    if (!asset) return;

    const tmp = path.join(INSTALL_DIR, 'VPlus.download.tmp');
    const resp = await fetch(asset.browser_download_url, { headers: { 'User-Agent': 'VPlus-App' }, signal: AbortSignal.timeout(15 * 60 * 1000) });
    if (!resp.ok) throw new Error(`download do app → HTTP ${resp.status}`);
    const hash = crypto.createHash('sha256');
    await pipeline(Readable.fromWeb(resp.body), async function* (source) {
        for await (const chunk of source) { hash.update(chunk); yield chunk; }
    }, fs.createWriteStream(tmp));
    const size = fs.statSync(tmp).size;
    const digest = hash.digest('hex');
    const expected = typeof asset.digest === 'string' && asset.digest.startsWith('sha256:') ? asset.digest.slice(7) : null;
    if (size !== asset.size || (expected && expected !== digest)) {
        fs.rmSync(tmp, { force: true });
        throw new Error('o VPlus.exe baixado não confere (tamanho/sha256)');
    }
    fs.rmSync(NEW_EXE, { force: true });
    fs.renameSync(tmp, NEW_EXE);
    updates.app = { version };
    notifyUpdate();
    log(`nova versão do app pronta: ${version}`);
}

async function checkForUpdates() {
    if (updates.checking) return;
    const { repo, branch = 'main' } = appConfig();
    if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return;
    updates.checking = true;
    updates.error = null;
    try {
        await checkWebUpdate(repo, branch);
        await checkAppUpdate(repo);
    } catch (e) {
        updates.error = e.message;
        log('falha ao procurar atualização:', e.message);
    } finally {
        updates.checking = false;
        updates.lastCheck = new Date().toISOString();
        notifyUpdate();
    }
}

/** "Reiniciar para atualizar". App novo → troca o .exe e reabre; só site → recarrega a janela. */
function applyUpdate() {
    if (updates.app && fs.existsSync(NEW_EXE)) {
        setTimeout(restartIntoNewExe, 300);
        return { action: 'restart' };
    }
    if (updates.web) {
        const state = readState();
        state.active = state.pending;
        delete state.pending;
        writeState(state);
        activeWeb = { commit: updates.web.commit, dir: updates.web.dir, files: updates.web.files };
        updates.web = null;
        cleanupWebDirs();
        log('atualização do site aplicada:', activeWeb.commit.slice(0, 7));
        return { action: 'reload' };
    }
    return { action: 'none' };
}

function restartIntoNewExe() {
    try {
        appServer?.close();
        fs.rmSync(OLD_EXE, { force: true });
        fs.renameSync(INSTALLED_EXE, OLD_EXE); // o Windows deixa renomear um .exe em execução
        try {
            fs.renameSync(NEW_EXE, INSTALLED_EXE);
        } catch (e) {
            fs.renameSync(OLD_EXE, INSTALLED_EXE);
            throw e;
        }
        log('app atualizado para', updates.app.version, '— reiniciando');
        const args = ['--after-update', ...process.argv.filter((a) => a === '--no-window')];
        spawn(INSTALLED_EXE, args, { detached: true, stdio: 'ignore', cwd: INSTALL_DIR, env: process.env }).unref();
        // A janela continua aberta: a página espera a versão nova subir e recarrega sozinha.
        process.exit(0);
    } catch (e) {
        log('falha ao trocar o executável:', e.message);
        updates.error = `Falha ao atualizar o app: ${e.message}`;
        updates.app = null;
    }
}

// ---------------------------------------------------------------------------
// TV por DLNA (Samsung, LG e outras smart TVs que aparecem como "Media Renderer").
//
//  1. Descoberta: pergunta na rede (SSDP, 239.255.255.250:1900) quem é MediaRenderer.
//  2. Conversão: o ffmpeg lê o stream do filme e entrega MPEG-TS com H.264 + AAC, que
//     até TVs antigas tocam. Se o vídeo já for H.264 até 1080p, só copia (quase sem CPU).
//  3. Servidor de mídia: escuta só no IP da rede local, num endereço com token secreto,
//     e serve apenas o filme que está sendo enviado.
//  4. Comandos: SetAVTransportURI + Play/Pause/Stop por SOAP (UPnP AVTransport).
//
// O ffmpeg não vem no .exe: é baixado na primeira vez (gyan.dev, compilação indicada
// em ffmpeg.org), com o hash SHA-256 fixo abaixo conferido antes de usar.
// ---------------------------------------------------------------------------
const dgram = require('dgram');

const FFMPEG_ZIP_URL = 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip';
const FFMPEG_ZIP_SHA256 = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd';
const FFMPEG_ZIP_ENTRY = 'ffmpeg-9.1-essentials_build/bin/ffmpeg.exe';
const TOOLS_DIR = path.join(IS_DESKTOP ? INSTALL_DIR : path.join(os.homedir(), '.vplus-dev'), 'tools');
const FFMPEG_EXE = process.env.VPLUS_FFMPEG || path.join(TOOLS_DIR, 'ffmpeg-9.1', 'ffmpeg.exe');
const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;

const dlna = {
    ffmpeg: { status: fs.existsSync(FFMPEG_EXE) ? 'ready' : 'missing', progress: 0, error: null },
    devices: new Map(), // id → { id, name, model, ip, location, avTransport, connection }
    session: null, // { device, url, start, title, token, state, error, mode }
    mediaServer: null,
    mediaHost: null
};

const dlnaLog = (...a) => (IS_DESKTOP ? log('[tv]', ...a) : console.log('[tv]', ...a));

function isPrivateIp(ip) {
    return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(ip);
}

const xmlText = (xml, tag) => {
    const m = new RegExp(`<(?:\\w+:)?${tag}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, 'i').exec(xml);
    return m ? m[1].trim().replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'") : '';
};
const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** Endereço dado pela TV, aceito só se for http(s) no próprio IP dela; senão null. */
function urlOnTv(value, base, ip) {
    let u;
    try { u = new URL(value, base); } catch { return null; }
    return /^https?:$/.test(u.protocol) && u.hostname === ip ? u.toString() : null;
}

// Uma descrição de TV tem poucos KB. O limite evita que um aparelho com defeito encha a memória.
const XML_MAX_BYTES = 256 * 1024;
async function readXml(resp) {
    const chunks = [];
    let size = 0;
    for await (const chunk of resp.body || []) {
        size += chunk.length;
        if (size > XML_MAX_BYTES) throw new Error('resposta da TV grande demais'); // sair do laço cancela a leitura
        chunks.push(chunk);
    }
    return new TextDecoder().decode(Buffer.concat(chunks));
}

/** Procura TVs (MediaRenderer) na rede local. */
async function discoverRenderers(timeoutMs = 3500) {
    const locations = new Map(); // location → ip de quem respondeu
    // Nem toda TV responde à mesma pergunta: algumas só se anunciam pela versão nova do
    // MediaRenderer ou pelo serviço de reprodução.
    const msgs = ['device:MediaRenderer:1', 'device:MediaRenderer:2', 'device:MediaRenderer:3', 'service:AVTransport:1'].map((st) => Buffer.from([
        'M-SEARCH * HTTP/1.1', `HOST: ${SSDP_ADDR}:${SSDP_PORT}`, 'MAN: "ssdp:discover"', 'MX: 2',
        `ST: urn:schemas-upnp-org:${st}`, '', ''
    ].join('\r\n')));
    // Um socket por placa de rede: com VPN (Radmin, Hamachi...) ou Hyper-V/WSL instalados,
    // o Windows manda o multicast só pela interface "padrão", que muitas vezes não é a
    // da rede da TV. Amarrando cada socket a um IP, a busca sai por todas.
    const ifaceIps = Object.values(os.networkInterfaces()).flat()
        .filter((a) => a && a.family === 'IPv4' && !a.internal)
        .map((a) => a.address);
    await Promise.all([null, ...ifaceIps].map((ifaceIp) => new Promise((resolve) => {
        const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        sock.on('message', (buf, rinfo) => {
            const loc = /^LOCATION:\s*(\S+)/im.exec(buf.toString());
            if (loc && isPrivateIp(rinfo.address)) locations.set(loc[1], rinfo.address);
        });
        sock.on('error', () => { try { sock.close(); } catch { /* já fechado */ } resolve(); });
        const onBound = () => {
            if (ifaceIp) { try { sock.setMulticastInterface(ifaceIp); } catch { /* ignora */ } }
            const send = () => { try { msgs.forEach((msg) => sock.send(msg, SSDP_PORT, SSDP_ADDR, () => {})); } catch { /* fechado */ } };
            send();
            setTimeout(send, 400);
            setTimeout(send, 1200);
        };
        if (ifaceIp) sock.bind(0, ifaceIp, onBound); else sock.bind(0, onBound);
        setTimeout(() => { try { sock.close(); } catch { /* já fechado */ } resolve(); }, timeoutMs);
    })));

    const found = [];
    await Promise.all([...locations].map(async ([location, ip]) => {
        try {
            const u = new URL(location);
            if (u.hostname !== ip) return; // a descrição precisa vir do mesmo aparelho que respondeu
            // redirect: 'error' — um redirecionamento também poderia levar para fora da TV.
            const xml = await readXml(await fetch(location, { redirect: 'error', signal: AbortSignal.timeout(4000) }));
            const base = urlOnTv(xmlText(xml, 'URLBase') || location, undefined, ip) || location;
            const services = [...xml.matchAll(/<(?:\w+:)?service>([\s\S]*?)<\/(?:\w+:)?service>/gi)].map((m) => m[1]);
            const control = (kind) => {
                const svc = services.find((s) => xmlText(s, 'serviceType').includes(`:${kind}:`));
                const url = svc && urlOnTv(xmlText(svc, 'controlURL'), base, ip);
                return url ? { url, type: xmlText(svc, 'serviceType') } : null;
            };
            const avTransport = control('AVTransport');
            if (!avTransport) return;
            const id = crypto.createHash('sha1').update(xmlText(xml, 'UDN') || location).digest('hex').slice(0, 12);
            const device = {
                id,
                ip,
                location,
                name: xmlText(xml, 'friendlyName') || ip,
                model: [xmlText(xml, 'manufacturer'), xmlText(xml, 'modelName')].filter(Boolean).join(' '),
                avTransport,
                connection: control('ConnectionManager')
            };
            dlna.devices.set(id, device);
            if (!found.some((d) => d.id === id)) found.push(device); // a mesma TV pode responder por dois endereços
        } catch { /* aparelho que não respondeu direito */ }
    }));
    dlnaLog(`descoberta: ${found.length} TV(s)`, found.map((d) => `${d.name} (${d.ip})`).join(', '));
    return found;
}

/** service: { url, type } como a TV descreveu (o número da versão do serviço muda entre modelos). */
async function soap(service, action, args = {}, timeoutMs = 8000) {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
<s:Body><u:${action} xmlns:u="${xmlEscape(service.type)}">${Object.entries(args).map(([k, v]) => `<${k}>${xmlEscape(v)}</${k}>`).join('')}</u:${action}></s:Body>
</s:Envelope>`;
    const resp = await fetch(service.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: `"${service.type}#${action}"` },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs)
    });
    const text = await readXml(resp);
    if (!resp.ok) {
        const code = xmlText(text, 'errorCode');
        throw new Error(`${action}: TV respondeu ${resp.status}${code ? ' (UPnP ' + code + ')' : ''} ${xmlText(text, 'errorDescription')}`.trim());
    }
    return text;
}
const avt = (device, action, args = {}, timeoutMs) => soap(device.avTransport, action, { InstanceID: 0, ...args }, timeoutMs);

/** Nome do formato MPEG-TS que esta TV aceita (Samsung/LG: video/mpeg; Sony e outras: o nome do DLNA). */
async function tvMime(device) {
    if (device.mime) return device.mime;
    let sink = '';
    if (device.connection) sink = xmlText(await soap(device.connection, 'GetProtocolInfo', {}, 4000).catch(() => ''), 'Sink').toLowerCase();
    const known = ['video/mpeg', 'video/vnd.dlna.mpeg-tts', 'video/mp2t'];
    device.mime = known.find((m) => sink.includes(`:${m}:`)) || known[0];
    return device.mime;
}

// ---------- ffmpeg ----------
async function ensureFfmpeg() {
    if (fs.existsSync(FFMPEG_EXE)) { dlna.ffmpeg.status = 'ready'; return; }
    if (dlna.ffmpeg.status === 'downloading') return dlna.ffmpeg.promise;
    dlna.ffmpeg = { status: 'downloading', progress: 0, error: null };
    dlna.ffmpeg.promise = (async () => {
        const dir = path.dirname(FFMPEG_EXE);
        const zip = path.join(TOOLS_DIR, 'ffmpeg.zip.part');
        fs.mkdirSync(TOOLS_DIR, { recursive: true });
        try {
            dlnaLog('baixando ffmpeg', FFMPEG_ZIP_URL);
            const resp = await fetch(FFMPEG_ZIP_URL, { signal: AbortSignal.timeout(20 * 60 * 1000) });
            if (!resp.ok) throw new Error(`download do conversor: HTTP ${resp.status}`);
            const total = Number(resp.headers.get('content-length')) || 0;
            const hash = crypto.createHash('sha256');
            let got = 0;
            await pipeline(Readable.fromWeb(resp.body), async function* (src) {
                for await (const chunk of src) {
                    hash.update(chunk);
                    got += chunk.length;
                    if (total) dlna.ffmpeg.progress = Math.round((got / total) * 100);
                    yield chunk;
                }
            }, fs.createWriteStream(zip));
            if (hash.digest('hex') !== FFMPEG_ZIP_SHA256) throw new Error('o conversor baixado não confere (sha256)');
            const tmp = path.join(TOOLS_DIR, 'extract');
            fs.rmSync(tmp, { recursive: true, force: true });
            fs.mkdirSync(tmp, { recursive: true });
            // tar.exe do Windows (bsdtar) abre .zip; extrai só o ffmpeg.exe.
            const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
            execFileSync(tar, ['-xf', zip, '-C', tmp, FFMPEG_ZIP_ENTRY], { windowsHide: true, stdio: 'ignore' });
            fs.mkdirSync(dir, { recursive: true });
            fs.renameSync(path.join(tmp, ...FFMPEG_ZIP_ENTRY.split('/')), FFMPEG_EXE);
            fs.rmSync(tmp, { recursive: true, force: true });
            dlna.ffmpeg = { status: 'ready', progress: 100, error: null };
            dlnaLog('ffmpeg pronto');
        } catch (e) {
            dlna.ffmpeg = { status: 'error', progress: 0, error: e.message };
            dlnaLog('falha no ffmpeg:', e.message);
            throw e;
        } finally {
            fs.rm(zip, { force: true }, () => {});
        }
    })();
    return dlna.ffmpeg.promise;
}

const FFMPEG_INPUT_ARGS = ['-hide_banner', '-nostdin', '-protocol_whitelist', 'http,https,tcp,tls,crypto', '-user_agent', 'Mozilla/5.0 VPlus'];

/** Descobre os codecs para decidir entre tocar direto, copiar ou converter. onProc recebe o processo (para cancelar). */
function probe(url, onProc = () => {}) {
    return new Promise((resolve) => {
        const p = spawn(FFMPEG_EXE, [...FFMPEG_INPUT_ARGS, '-i', url], { windowsHide: true });
        onProc(p);
        let err = '';
        p.stderr.on('data', (d) => { if (err.length < 40000) err += d; });
        // Host lento leva ~7 s por pedido e o índice do arquivo pode exigir três: 20 s era pouco
        // e o vídeo acabava dado como "ilegível".
        const timer = setTimeout(() => p.kill(), 60000);
        p.on('close', () => {
            clearTimeout(timer);
            // Capa embutida (mjpeg/png "attached pic") não é o vídeo.
            const line = (err.match(/Stream #[^\n]*Video: [^\n]*/g) || []).find((l) => !/attached pic/.test(l)) || '';
            const codec = /Video: (\w+)/.exec(line)?.[1];
            const size = /, (\d{2,5})x(\d{2,5})/.exec(line);
            const pix = /\b(yuvj?[0-9]+p?[0-9a-z]*|nv12|p010le)\b/.exec(line)?.[1] || '';
            const audio = /Stream #[^\n]*Audio: (\w+)/.exec(err)?.[1] || '';
            const d = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(err);
            const duration = d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0;
            resolve(codec && size ? { codec, pix, audio, width: Number(size[1]), height: Number(size[2]), duration } : null);
        });
        p.on('error', () => { clearTimeout(timer); resolve(null); });
    });
}

function ffmpegArgs(session) {
    const copyVideo = session.mode === 'copy';
    return [
        ...FFMPEG_INPUT_ARGS, '-loglevel', 'error',
        ...(session.start > 1 ? ['-ss', String(Math.floor(session.start))] : []),
        '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
        ...(copyVideo ? [] : ['-hwaccel', 'auto']), // placa de vídeo decodifica HEVC/4K quando puder
        '-i', session.url,
        '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
        ...(copyVideo
            ? ['-c:v', 'copy']
            : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-maxrate', '10M', '-bufsize', '20M',
                '-profile:v', 'high', '-level', '4.1', '-pix_fmt', 'yuv420p', '-vf', "scale='min(1920,iw)':-2"]),
        '-c:a', 'aac', '-ac', '2', '-b:a', '192k',
        '-max_muxing_queue_size', '2048',
        '-nostats', '-progress', 'pipe:2', // quanto do filme já saiu e a velocidade (fonte lenta → TV trava)
        '-f', 'mpegts', '-mpegts_flags', '+resend_headers', 'pipe:1'
    ];
}

// ---------- servidor de mídia (só para a TV) ----------
function localIpFor(tvIp) {
    const prefix = tvIp.split('.').slice(0, 3).join('.') + '.';
    const addrs = Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal);
    return (addrs.find((a) => a.address.startsWith(prefix)) || addrs.find((a) => isPrivateIp(a.address)))?.address || null;
}

const DLNA_HEADERS = {
    'transferMode.dlna.org': 'Streaming',
    'contentFeatures.dlna.org': 'DLNA.ORG_OP=00;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=01700000000000000000000000000000',
    'Cache-Control': 'no-store',
    Connection: 'close'
};

const TV_CACHE_DIR = path.join(TOOLS_DIR, '..', 'tvcache');
// Chama a TV só com folga: a Samsung trava e mostra "Verificação de rede" quando o vídeo
// para de chegar. Com ~30 s prontos, uma fonte que oscila não chega a esvaziar a TV.
const READY_SECONDS = 30;
const READY_FAST_SECONDS = 12; // fonte bem mais rápida que o filme: não precisa esperar os 30 s
const READY_FAST_SPEED = 1.8;
const TV_AHEAD_BYTES = 800 * 1024 * 1024; // convertido e ainda não enviado: acima disso o conversor espera
const READY_BYTES = 24 * 1024 * 1024; // se o ffmpeg não informar o tempo, usa o tamanho
const READY_MIN_BYTES = 2 * 1024 * 1024; // no limite de tempo, chama a TV mesmo assim se houver isto
const READY_TIMEOUT_MS = 120 * 1000;

function stopFfmpeg(session = dlna.session) {
    if (!session) return;
    for (const proc of [session.proc, session.probeProc]) {
        if (proc) { try { proc.kill(); } catch { /* já saiu */ } }
    }
    session.proc = null;
    session.probeProc = null;
}

function cleanupSessionFile(session) {
    if (session?.file) fs.rm(session.file, { force: true }, () => {});
}

/**
 * Começa a converter ANTES de chamar a TV, gravando num arquivo temporário. A TV lê
 * esse arquivo enquanto ele cresce; se ela reconectar (HEAD/GET repetidos, comum na
 * Samsung), lê de novo desde o início sem reiniciar o ffmpeg.
 */
function startTranscode(session) {
    fs.mkdirSync(TV_CACHE_DIR, { recursive: true });
    session.file = path.join(TV_CACHE_DIR, `${session.token}.ts`);
    session.bytes = 0;
    session.outSec = 0; // segundos do filme já convertidos
    session.speed = null; // 1.0 = no ritmo do filme; abaixo disso a TV vai travar
    session.samples = []; // [{ t, out }] dos últimos ~30 s: velocidade atual da fonte
    session.rate = null;  // segundos de filme por segundo, medidos em >= 20 s (não a média desde o início)
    session.done = false;
    session.sent = 0; // até onde a TV já leu
    const out = fs.createWriteStream(session.file);
    const proc = spawn(FFMPEG_EXE, ffmpegArgs(session), { windowsHide: true });
    session.proc = proc;
    // Disco cheio ou sem permissão: para a conversão e avisa na janela (sem isto, o app fecharia).
    out.on('error', (e) => {
        session.writeError = true;
        session.error = `não consegui gravar o vídeo convertido: ${e.message}`;
        dlnaLog(session.error);
        proc.stdout.resume(); // esvazia a saída, senão o fim do ffmpeg nunca chega
        try { proc.kill(); } catch { /* já saiu */ }
    });
    proc.on('error', (e) => { session.error = e.message; });
    let err = '';
    let partial = '';
    proc.stderr.on('data', (d) => {
        const lines = (partial + d).split(/\r?\n/);
        partial = lines.pop();
        for (const line of lines) {
            const kv = /^(out_time_us|speed)=(.*)$/.exec(line);
            if (!kv) { if (line.trim() && err.length < 4000) err += line + '\n'; continue; }
            if (kv[1] === 'out_time_us' && Number(kv[2]) > 0) {
                session.outSec = Number(kv[2]) / 1e6;
                const now = Date.now();
                session.samples.push({ t: now, out: session.outSec });
                while (session.samples.length > 2 && now - session.samples[1].t >= 30000) session.samples.shift();
                const first = session.samples[0];
                const span = (now - first.t) / 1000;
                if (span >= 20) session.rate = Math.round(((session.outSec - first.out) / span) * 100) / 100;
            }
            if (kv[1] === 'speed' && parseFloat(kv[2]) >= 0) session.speed = parseFloat(kv[2]);
        }
    });
    proc.stdout.on('data', (chunk) => {
        if (session.writeError) return;
        session.bytes += chunk.length;
        if (!out.write(chunk)) { proc.stdout.pause(); out.once('drain', () => { if (!session.resting) proc.stdout.resume(); }); }
        // Bem à frente da TV: descansa (poupa disco e a fonte) e zera a medida de velocidade,
        // que senão acusaria "fonte lenta" sem ela ser.
        if (session.bytes - session.sent > TV_AHEAD_BYTES && !session.resting) {
            session.resting = true;
            proc.stdout.pause();
            const timer = setInterval(() => {
                session.samples = [];
                session.rate = null;
                if (!session.stopped && session.bytes - session.sent > TV_AHEAD_BYTES / 2) return;
                clearInterval(timer);
                session.resting = false;
                proc.stdout.resume();
            }, 1000);
        }
    });
    proc.on('close', (code) => {
        // O filme parou no meio (fonte caiu) não é "terminou": a janela avisa ou troca de fonte.
        if (!session.stopped && !session.writeError && session.duration && session.start + session.outSec < session.duration - 60) session.cut = true;
        out.end(() => { session.done = true; });
        if (session.proc === proc) session.proc = null;
        if (code && err && !session.stopped) { session.error = err.trim().split('\n').pop(); dlnaLog('ffmpeg:', session.error); }
        dlnaLog(`conversão terminou (${Math.round(session.bytes / 1048576)} MB, ${Math.round(session.outSec)} s do filme, ${session.speed ?? '?'}x)`);
    });
}

function waitForBuffer(session) {
    return new Promise((resolve, reject) => {
        const t0 = Date.now();
        const tick = () => {
            if (session.stopped) return reject(new Error('cancelado'));
            if (session.writeError) return reject(new Error(session.error));
            const fast = session.outSec >= READY_FAST_SECONDS && session.speed >= READY_FAST_SPEED;
            if (fast || session.outSec >= READY_SECONDS || (!session.outSec && session.bytes >= READY_BYTES) || (session.done && session.bytes > 0)) return resolve();
            if (session.done) return reject(new Error(session.error || 'o conversor não gerou vídeo'));
            if (Date.now() - t0 > READY_TIMEOUT_MS) {
                if (session.bytes >= READY_MIN_BYTES) return resolve(); // fonte lenta: vai, mas o painel avisa
                return reject(new Error('a fonte do filme quase não está mandando vídeo; escolha outra fonte'));
            }
            setTimeout(tick, 250);
        };
        tick();
    });
}

/** Entrega o arquivo para a TV acompanhando o crescimento dele (como uma transmissão ao vivo). */
function streamGrowingFile(session, req, res) {
    let fd = null;
    let offset = 0;
    let closed = false;
    const buf = Buffer.alloc(256 * 1024);
    res.on('close', () => { closed = true; if (fd !== null) fs.close(fd, () => {}); });
    const pump = () => {
        if (closed || session.stopped) return res.end();
        if (offset >= session.bytes) {
            if (session.done) return res.end();
            return setTimeout(pump, 200);
        }
        const len = Math.min(buf.length, session.bytes - offset);
        fs.read(fd, buf, 0, len, offset, (err, n) => {
            if (err || closed) return res.end();
            if (!n) { // ainda não chegou ao disco (ou a gravação falhou, e aí não vem mais nada)
                if (session.done) return res.end();
                return setTimeout(pump, 50);
            }
            offset += n;
            session.sent = Math.max(session.sent, offset);
            if (res.write(buf.subarray(0, n))) setImmediate(pump);
            else res.once('drain', pump);
        });
    };
    fs.open(session.file, 'r', (err, opened) => {
        if (err) { res.end(); return; }
        if (closed) { fs.close(opened, () => {}); return; } // a TV saiu antes de o arquivo abrir
        fd = opened;
        pump();
    });
}

async function ensureMediaServer(tvIp) {
    const host = localIpFor(tvIp);
    if (!host) throw new Error('não achei o IP deste PC na rede da TV');
    if (dlna.mediaServer && dlna.mediaHost === host) return;
    if (dlna.mediaServer) dlna.mediaServer.close();
    const server = http.createServer((req, res) => {
        const s = dlna.session;
        dlnaLog(`pedido da TV: ${req.method} ${req.url} de ${req.socket.remoteAddress} range=${req.headers.range || '-'}`);
        const ok = s && s.file && req.url === `/tv/${s.token}/video.ts` && (req.method === 'GET' || req.method === 'HEAD');
        if (!ok || req.socket.remoteAddress?.replace('::ffff:', '') !== s.device.ip) { // só a TV escolhida
            res.writeHead(404);
            return res.end();
        }
        s.lastAskAt = Date.now();
        res.writeHead(200, { 'Content-Type': s.mime, ...DLNA_HEADERS });
        if (req.method === 'HEAD') return res.end();
        streamGrowingFile(s, req, res);
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, host, resolve);
    });
    dlna.mediaServer = server;
    dlna.mediaHost = host;
}

// ---------- ações ----------
async function dlnaPlay({ deviceId, url, start = 0, title = 'V+', id = '', key = '' }) {
    const device = dlna.devices.get(deviceId);
    if (!device) throw new Error('TV não encontrada; procure de novo');
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('só streams http(s) podem ir para a TV');
    const session = {
        id: String(id).slice(0, 32), key: String(key).slice(0, 200), device, url: u.toString(), start: Math.max(0, Number(start) || 0), title: String(title).slice(0, 120),
        token: crypto.randomBytes(16).toString('hex'), state: 'preparing', error: null, mode: null, bytes: 0, outSec: 0, duration: 0, lastPos: null, startedAt: 0
    };
    // O novo envio assume na hora. (Antes o anterior era encerrado primeiro: vários cliques
    // seguidos passavam juntos por aqui e dezenas de conversões disputavam a mesma fonte.)
    const prev = dlna.session;
    dlna.session = session;
    if (prev) {
        prev.stopped = true;
        stopFfmpeg(prev);
        setTimeout(() => cleanupSessionFile(prev), 2000);
    }
    // A janela do PC para de converter o mesmo filme. Se voltar a assistir no PC, recomeça sozinha.
    if (play?.proc) { try { play.proc.kill(); } catch { /* já saiu */ } play.proc = null; }
    const check = () => { if (session.stopped) throw new Error('cancelado'); };
    try {
        await ensureFfmpeg();
        check();
        const { source, input } = await inputFor(session.url);
        check();
        session.url = input;
        const [info, mime] = await Promise.all([sourceInfo(source), tvMime(device)]);
        check();
        if (!info) throw new Error('não consegui ler este vídeo; escolha outra fonte');
        session.mime = mime;
        session.duration = info.duration;
        session.mode = info.codec === 'h264' && info.width <= 1920 && info.height <= 1088 && (!info.pix || info.pix === 'yuv420p') ? 'copy' : 'transcode';
        dlnaLog('vídeo:', `${info.codec} ${info.pix} ${info.width}x${info.height}`, '→', session.mode, mime);
        startTranscode(session);
        await ensureMediaServer(device.ip);
        await waitForBuffer(session);
        check();
        dlnaLog(`buffer pronto (${Math.round(session.outSec)} s, ${Math.round(session.bytes / 1024)} KB, ${session.speed ?? '?'}x), chamando a TV`);
        const mediaUrl = `http://${dlna.mediaHost}:${dlna.mediaServer.address().port}/tv/${session.token}/video.ts`;
        const meta = `<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"><item id="0" parentID="-1" restricted="1"><dc:title>${xmlEscape(session.title)}</dc:title><upnp:class>object.item.videoItem.movie</upnp:class><res protocolInfo="http-get:*:${mime}:${DLNA_HEADERS['contentFeatures.dlna.org']}">${xmlEscape(mediaUrl)}</res></item></DIDL-Lite>`;
        await avt(device, 'Stop').catch(() => {});
        check();
        try {
            await avt(device, 'SetAVTransportURI', { CurrentURI: mediaUrl, CurrentURIMetaData: meta }, 15000);
        } catch (e) {
            // TV ainda saindo do vídeo anterior, ou que recusa a descrição: tenta de novo sem ela.
            dlnaLog('a TV recusou, tentando sem descrição:', e.message);
            await sleep(1500);
            check();
            await avt(device, 'SetAVTransportURI', { CurrentURI: mediaUrl, CurrentURIMetaData: '' }, 15000);
        }
        check();
        await avt(device, 'Play', { Speed: 1 }, 15000).catch(async (e) => {
            // "Transition not available": a TV ainda está abrindo o vídeo.
            dlnaLog('Play recusado, tentando de novo:', e.message);
            await sleep(2000);
            check();
            await avt(device, 'Play', { Speed: 1 }, 15000);
        });
        check();
        session.state = 'playing';
        session.startedAt = Date.now();
        dlnaLog(`enviado para ${device.name}`);
    } catch (e) {
        stopFfmpeg(session);
        if (dlna.session === session) { session.state = 'error'; session.error = e.message; }
        throw e;
    }
}

async function dlnaControl(action) {
    const s = dlna.session;
    if (!s) return;
    if (action === 'pause') { await avt(s.device, 'Pause'); s.state = 'paused'; }
    if (action === 'resume') { await avt(s.device, 'Play', { Speed: 1 }); s.state = 'playing'; }
}

async function dlnaStop() {
    const s = dlna.session;
    dlna.session = null;
    if (s) s.stopped = true;
    stopFfmpeg(s);
    if (s) {
        await avt(s.device, 'Stop').catch(() => {});
        setTimeout(() => cleanupSessionFile(s), 2000);
    }
}

// Arquivos temporários de envios anteriores (app fechado no meio).
fs.rm(TV_CACHE_DIR, { recursive: true, force: true }, () => {});

/**
 * Pergunta à TV onde o filme está e se ele ainda toca. Percebe o que acontece fora daqui:
 * pausou/parou pelo controle da TV, ou o filme acabou.
 */
async function dlnaPosition() {
    const s = dlna.session;
    if (!s || (s.state !== 'playing' && s.state !== 'paused')) return s?.lastPos ?? null;
    const [posXml, stateXml] = await Promise.all([
        avt(s.device, 'GetPositionInfo', {}, 4000).catch(() => ''),
        avt(s.device, 'GetTransportInfo', {}, 4000).catch(() => '')
    ]);
    if (dlna.session !== s || (s.state !== 'playing' && s.state !== 'paused')) return s.lastPos;
    const tv = xmlText(stateXml, 'CurrentTransportState').toUpperCase();
    const rel = xmlText(posXml, 'RelTime').split(':').map(Number);
    const at = rel.length === 3 && rel.every(isFinite) ? rel[0] * 3600 + rel[1] * 60 + rel[2] : 0;
    // Logo depois da troca, a TV ainda informa o tempo do vídeo anterior: adiantado demais para ser deste.
    if (!s.started && at > (Date.now() - s.startedAt) / 1000 + 20) return s.lastPos;
    if (at > 0 && tv !== 'STOPPED') { s.lastPos = s.start + at; s.started = true; }
    if (tv === 'PAUSED_PLAYBACK') s.state = 'paused';
    else if (tv === 'PLAYING') s.state = 'playing';
    else if ((tv === 'STOPPED' || tv === 'NO_MEDIA_PRESENT') && s.started && Date.now() - s.startedAt > 8000) {
        // Duas leituras seguidas: algumas TVs passam por "STOPPED" ao trocar de estado.
        s.stoppedReads = (s.stoppedReads || 0) + 1;
        if (s.stoppedReads >= 2) {
            const finished = s.duration > 0 && s.lastPos >= s.duration - Math.max(45, s.duration * 0.03);
            s.state = finished ? 'ended' : 'stopped';
            dlnaLog(finished ? 'o filme acabou na TV' : `a TV parou em ${Math.round(s.lastPos)} s`);
            stopFfmpeg(s);
        }
        return s.lastPos;
    }
    s.stoppedReads = 0;
    return s.lastPos;
}

async function dlnaStatus() {
    const position = await dlnaPosition(); // antes de ler o resto: ela atualiza o estado
    const s = dlna.session;
    return {
        ffmpeg: { status: dlna.ffmpeg.status, progress: dlna.ffmpeg.progress, error: dlna.ffmpeg.error },
        session: s ? { id: s.id, key: s.key, title: s.title, duration: s.duration, cut: !!s.cut, device: s.device.name, deviceId: s.device.id, rate: s.rate, start: s.start, state: s.state, error: s.error, mode: s.mode, convertedMB: Math.round((s.bytes || 0) / 1048576), readySec: Math.round(s.outSec || 0), needSec: READY_SECONDS, speed: s.speed, done: !!s.done, position } : null
    };
}

function readJsonBody(req, limit = 16 * 1024) {
    return new Promise((resolve, reject) => {
        let data = '';
        req.on('data', (c) => { data += c; if (data.length > limit) { reject(new Error('corpo grande demais')); req.destroy(); } });
        req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { reject(new Error('JSON inválido')); } });
        req.on('error', reject);
    });
}

/** Rotas /tv/* do servidor local (só a janela do app pode chamar). */
function handleTvRoute(urlPath, req, res) {
    if (!sameOriginOnly(req)) return sendJSON(res, 403, { err: 'forbidden' });
    const done = (p) => p.then((body) => sendJSON(res, 200, body ?? { ok: true })).catch((e) => sendJSON(res, 400, { err: e.message }));
    if (urlPath === '/tv/devices' && req.method === 'GET') {
        return done(discoverRenderers().then((list) => list.map(({ id, name, model }) => ({ id, name, model }))));
    }
    if (urlPath === '/tv/status' && req.method === 'GET') return done(dlnaStatus());
    if (req.method !== 'POST') return sendJSON(res, 405, { err: 'method' });
    if (urlPath === '/tv/play') {
        return done(readJsonBody(req).then((b) => {
            if (!dlna.devices.has(b.deviceId)) throw new Error('TV não encontrada; procure de novo');
            let u;
            try { u = new URL(b.url); } catch { throw new Error('endereço do vídeo inválido'); }
            if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('só streams http(s) podem ir para a TV');
            // Não espera a conversão/baixa terminar: a janela acompanha por /tv/status.
            // O id diz à janela qual envio é o dela (a troca automática de fonte só olha o seu).
            const id = crypto.randomBytes(6).toString('hex');
            dlnaPlay({ ...b, id }).catch((e) => dlnaLog('falha ao enviar:', e.message));
            return { ok: true, id };
        }));
    }
    if (urlPath === '/tv/pause') return done(dlnaControl('pause'));
    if (urlPath === '/tv/resume') return done(dlnaControl('resume'));
    if (urlPath === '/tv/stop') return done(dlnaStop());
    return sendJSON(res, 404, { err: 'not found' });
}

// ---------------------------------------------------------------------------
// Ponte com a fonte do vídeo (/src/*).
//
// Muitos hosts levam 4–7 s para responder a CADA pedido e dividem a banda entre conexões.
// Antes o player, o conversor e a TV abriam cada um as suas (mais as da "corrida" entre
// fontes): o filme demorava a começar, travava ou ficava trocando de fonte sem parar.
// Agora todos leem daqui: uma conexão só com o host, com os pedaços guardados na memória,
// leitura adiantada e reconexão automática no ponto exato em que caiu.
// ---------------------------------------------------------------------------
const SRC_CHUNK = 1024 * 1024;
const SRC_AHEAD = 80;               // MB lidos à frente de quem está assistindo
const SRC_IDLE_AHEAD = 8;           // sem ninguém lendo: só o começo, para já sair tocando
const SRC_IDLE_MIN = 2;            // …e só isto enquanto alguém precisa da internet para assistir
const SRC_COMFORT = 16;             // MB de folga: daí em diante sobra internet para o resto
const SRC_MAX_CHUNKS = 192;         // MB na memória por fonte
const SRC_NEAR = 6;                 // conexão a até 6 MB do pedido: esperar é mais rápido que abrir outra
const SRC_MAX_FETCHERS = 3;
const SRC_MAX = 4;                  // fontes abertas ao mesmo tempo
const SRC_OPEN_TIMEOUT_MS = 20 * 1000;
const SRC_STALL_MS = 15 * 1000;     // conexão muda: abre outra
const SRC_RETRIES = 5;
const SRC_KEEP_MS = 5 * 60 * 1000;
const sources = new Map(); // id → fonte
const sourcesByKey = new Map(); // url + cabeçalhos → fonte

const srcLog = (...a) => (IS_DESKTOP ? log('[fonte]', ...a) : console.log('[fonte]', ...a));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Erro definitivo (404, página no lugar do vídeo…): não adianta tentar de outro jeito. */
const deadError = (message) => Object.assign(new Error(message), { dead: true });

function cleanHeaders(input) {
    const out = {};
    for (const [k, v] of Object.entries(input && typeof input === 'object' ? input : {})) {
        if (!/^[A-Za-z0-9-]{1,60}$/.test(k) || typeof v !== 'string' || v.length > 4096 || /[\r\n]/.test(v)) continue;
        if (/^(host|range|connection|content-length|transfer-encoding|accept-encoding)$/i.test(k)) continue;
        out[k.toLowerCase()] = v;
    }
    return out;
}

/** GET com Range. Usa o endereço final já conhecido (pula o redirecionamento, que também demora). */
async function fetchRange(s, start, ctrl) {
    const get = async (url) => {
        const timer = setTimeout(() => ctrl.abort(new Error('a fonte não respondeu')), SRC_OPEN_TIMEOUT_MS);
        try {
            return await fetch(url, { headers: { ...s.headers, range: `bytes=${start}-`, 'accept-encoding': 'identity' }, signal: ctrl.signal });
        } finally {
            clearTimeout(timer);
        }
    };
    if (s.finalUrl && s.finalUrl !== s.url) {
        const resp = await get(s.finalUrl).catch((e) => { if (ctrl.signal.aborted) throw e; return null; });
        if (resp?.status === 206) return resp;
        resp?.body?.cancel().catch(() => {});
        s.finalUrl = null; // endereço temporário venceu: volta ao original
    }
    const resp = await get(s.url);
    if (resp.ok) s.finalUrl = resp.url;
    return resp;
}

function wakeSource(s) {
    const list = s.waiters;
    s.waiters = [];
    list.forEach((fn) => fn());
}
const sourceChange = (s, ms = 1000) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    s.waiters.push(() => { clearTimeout(timer); resolve(); });
});

const chunkLen = (s, n) => Math.min(SRC_CHUNK, s.size - n * SRC_CHUNK);
const chunkFull = (s, n) => { const c = s.chunks.get(n); return !!c && c.have >= chunkLen(s, n); };

function evictChunks(s) {
    if (s.chunks.size <= SRC_MAX_CHUNKS) return;
    const inUse = (n) => [...s.readers].some((r) => n >= r.n - 2 && n <= r.n + SRC_AHEAD) || [...s.fetchers].some((f) => f.n === n);
    const old = [...s.chunks].filter(([n]) => !inUse(n)).sort((a, b) => a[1].at - b[1].at);
    while (s.chunks.size > SRC_MAX_CHUNKS && old.length) s.chunks.delete(old.shift()[0]);
}

/** Alguém assistindo (aqui ou na TV) com pouca folga: a internet é toda dele. */
function someoneHungry() {
    for (const s of sources.values()) {
        for (const r of s.readers) {
            let n = r.n;
            while (n - r.n < SRC_COMFORT && n * SRC_CHUNK < s.size && chunkFull(s, n)) n++;
            if (n - r.n < SRC_COMFORT && n * SRC_CHUNK < s.size) return true;
        }
    }
    return false;
}

/** A conexão deve continuar baixando? Só até SRC_AHEAD à frente de alguém. */
function fetcherWanted(s, f) {
    const behind = [...s.readers].filter((r) => r.n <= f.n);
    if (behind.length) return behind.some((r) => f.n - r.n < SRC_AHEAD);
    const got = f.n - f.first;
    return got < SRC_IDLE_MIN || (got < SRC_IDLE_AHEAD && !someoneHungry());
}

function startFetcher(s, n, resp = null, ctrl = new AbortController()) {
    // Conexões demais: fecha a que ninguém está esperando (ou a mais antiga).
    if (s.fetchers.size >= SRC_MAX_FETCHERS) {
        const all = [...s.fetchers];
        const drop = all.find((f) => ![...s.readers].some((r) => r.n <= f.n && f.n - r.n <= SRC_AHEAD)) || all[0];
        drop.stop = true;
        drop.ctrl.abort();
        s.fetchers.delete(drop);
    }
    const f = { n, first: n, ctrl, stop: false };
    s.fetchers.add(f);
    runFetcher(s, f, resp).catch((e) => srcLog('erro na leitura:', e.message)).finally(() => { s.fetchers.delete(f); wakeSource(s); });
    return f;
}

async function runFetcher(s, f, resp) {
    let attempts = 0;
    while (!f.stop && !s.closed && f.n * SRC_CHUNK < s.size && !chunkFull(s, f.n)) {
        let stall = null;
        try {
            const start = f.n * SRC_CHUNK + (s.chunks.get(f.n)?.have || 0);
            if (!resp) resp = await fetchRange(s, start, f.ctrl);
            if (resp.status !== 206) { resp.body?.cancel().catch(() => {}); throw new Error(`HTTP ${resp.status}`); }
            const reader = resp.body.getReader();
            const kick = () => { clearTimeout(stall); stall = setTimeout(() => f.ctrl.abort(new Error('a fonte parou de mandar dados')), SRC_STALL_MS); };
            for (;;) {
                kick();
                const { done, value } = await reader.read();
                clearTimeout(stall);
                if (done) break;
                attempts = 0;
                let off = 0;
                while (off < value.length && f.n * SRC_CHUNK < s.size) {
                    let c = s.chunks.get(f.n);
                    if (!c) { c = { buf: Buffer.allocUnsafe(chunkLen(s, f.n)), have: 0, at: Date.now() }; s.chunks.set(f.n, c); }
                    const len = Math.min(value.length - off, c.buf.length - c.have);
                    c.buf.set(value.subarray(off, off + len), c.have);
                    c.have += len;
                    off += len;
                    if (c.have < c.buf.length) continue;
                    c.at = Date.now();
                    f.n++;
                    if (chunkFull(s, f.n)) { f.stop = true; break; } // daqui em diante já está na memória
                }
                s.error = null;
                wakeSource(s);
                evictChunks(s);
                const idleSince = Date.now();
                while (!f.stop && !s.closed && !fetcherWanted(s, f)) {
                    if (Date.now() - idleSince > (f.n - f.first < SRC_IDLE_AHEAD ? 60000 : 20000)) f.stop = true;
                    else await sourceChange(s);
                }
                if (f.stop || s.closed) { reader.cancel().catch(() => {}); return; }
            }
        } catch (e) {
            if (f.stop || s.closed) return;
            attempts++;
            if (attempts >= SRC_RETRIES) { s.error = e.message; s.errorAt = Date.now(); srcLog('fonte caiu:', e.message); return; }
            await sleep(300 * attempts);
        } finally {
            clearTimeout(stall);
        }
        resp = null;
        f.ctrl = new AbortController();
        if (f.stop) return;
    }
}

/** MP4 com o índice (moov) no fim do arquivo: já busca o índice, sem esperar o player pedir. */
async function prefetchMp4Index(s) {
    const head = s.chunks.get(0);
    let pos = 0;
    for (let i = 0; i < 8 && pos + 16 <= head.have; i++) {
        const type = head.buf.toString('latin1', pos + 4, pos + 8);
        let size = head.buf.readUInt32BE(pos);
        if (size === 1) size = Number(head.buf.readBigUInt64BE(pos + 8));
        if (type === 'moov' || size < 8) return;
        pos += size;
        if (type === 'mdat') break;
    }
    const n = Math.floor(pos / SRC_CHUNK);
    if (pos > head.have && pos < s.size && n > SRC_NEAR && !s.chunks.has(n)) startFetcher(s, n);
}

function closeSource(s) {
    s.closed = true;
    s.fetchers.forEach((f) => { f.stop = true; f.ctrl.abort(); });
    s.chunks.clear();
    sources.delete(s.id);
    if (sourcesByKey.get(s.key) === s) sourcesByKey.delete(s.key);
    wakeSource(s);
}

/** Abre (ou reaproveita) uma fonte. ranged = false: o host não aceita saltos ou é HLS; usa-se o endereço direto. */
function openSource(url, headers = {}) {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('só streams http(s)');
    const key = `${u}\n${JSON.stringify(headers)}`;
    const old = sourcesByKey.get(key);
    if (old && !old.closed) { old.lastAt = Date.now(); return old; }
    const s = {
        id: crypto.randomBytes(16).toString('hex'), key, url: u.toString(), finalUrl: null, headers: { 'user-agent': 'Mozilla/5.0 VPlus', ...headers },
        size: 0, type: '', ranged: false, chunks: new Map(), readers: new Set(), fetchers: new Set(), waiters: [],
        lastAt: Date.now(), error: null, errorAt: 0, closed: false, info: null, ready: null, openCtrl: new AbortController()
    };
    sources.set(s.id, s);
    sourcesByKey.set(key, s);
    const t0 = Date.now();
    s.ready = (async () => {
        const resp = await fetchRange(s, 0, s.openCtrl);
        const type = (resp.headers.get('content-type') || '').toLowerCase();
        if (!resp.ok) { resp.body?.cancel().catch(() => {}); throw deadError(`a fonte respondeu HTTP ${resp.status}`); }
        if (/text\/html|application\/json/.test(type)) { resp.body?.cancel().catch(() => {}); throw deadError('a fonte devolveu uma página, não um vídeo'); }
        const total = Number(/\/(\d+)\s*$/.exec(resp.headers.get('content-range') || '')?.[1]) || 0;
        if (resp.status !== 206 || !total || /mpegurl/.test(type) || /\.m3u8$/i.test(u.pathname)) {
            resp.body?.cancel().catch(() => {});
            srcLog(`aberta em ${Date.now() - t0} ms (direta)`);
            return s;
        }
        s.ranged = true;
        s.size = total;
        startFetcher(s, 0, resp, s.openCtrl);
        const min = Math.min(64 * 1024, total);
        while ((s.chunks.get(0)?.have || 0) < min) {
            if (s.closed) throw new Error('cancelado');
            if (s.error) throw deadError(s.error);
            if (Date.now() - t0 > SRC_OPEN_TIMEOUT_MS) throw deadError('a fonte não está mandando o vídeo');
            await sourceChange(s);
        }
        const buf = s.chunks.get(0).buf;
        if (buf.toString('latin1', 0, 7) === '#EXTM3U') { s.ranged = false; return s; }
        const isMp4 = buf.toString('latin1', 4, 8) === 'ftyp';
        s.type = isMp4 ? 'video/mp4' : buf.readUInt32BE(0) === 0x1a45dfa3 ? 'video/x-matroska' : type.startsWith('video/') ? type : 'application/octet-stream';
        if (isMp4) prefetchMp4Index(s);
        srcLog(`aberta em ${Date.now() - t0} ms (${Math.round(total / 1048576)} MB, ${s.type})`);
        return s;
    })();
    s.ready.catch((e) => { if (!s.closed) srcLog(`não abriu (${Date.now() - t0} ms):`, e.message); closeSource(s); });
    // Muitas fontes abertas: fecha as mais antigas que ninguém está lendo.
    const idle = [...sources.values()].filter((x) => x !== s && !x.readers.size && !x.opening).sort((a, b) => a.lastAt - b.lastAt);
    while (sources.size > SRC_MAX && idle.length) closeSource(idle.shift());
    return s;
}

setInterval(() => {
    for (const s of [...sources.values()]) if (!s.readers.size && Date.now() - s.lastAt > SRC_KEEP_MS) closeSource(s);
}, 30000).unref();

/** Espera o pedaço n ter mais de `from` bytes. */
async function needChunk(s, n, from, reader) {
    for (;;) {
        if (reader.closed || s.closed) throw new Error('fechado');
        const c = s.chunks.get(n);
        if (c && c.have > from) { c.at = Date.now(); return c; }
        if (s.error && Date.now() - s.errorAt < 3000) throw new Error(s.error);
        if (![...s.fetchers].some((f) => !f.stop && f.n <= n && n - f.n <= SRC_NEAR)) startFetcher(s, n);
        await sourceChange(s);
    }
}

async function serveSource(s, req, res) {
    s.lastAt = Date.now();
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    let start = 0;
    let end = s.size - 1;
    if (m && (m[1] || m[2])) {
        if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); } else start = Math.max(0, s.size - Number(m[2]));
    }
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${s.size}` }); return res.end(); }
    res.writeHead(m ? 206 : 200, {
        'Content-Type': s.type, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'no-store',
        ...(m ? { 'Content-Range': `bytes ${start}-${end}/${s.size}` } : {})
    });
    if (req.method === 'HEAD') return res.end();
    const reader = { n: Math.floor(start / SRC_CHUNK), closed: false };
    s.readers.add(reader);
    let drained = null;
    res.on('close', () => { reader.closed = true; drained?.(); wakeSource(s); });
    res.on('drain', () => drained?.());
    try {
        let pos = start;
        while (pos <= end) {
            const n = Math.floor(pos / SRC_CHUNK);
            if (reader.n !== n) { reader.n = n; wakeSource(s); }
            const from = pos - n * SRC_CHUNK;
            const c = await needChunk(s, n, from, reader);
            const part = c.buf.subarray(from, Math.min(c.have, from + (end - pos + 1)));
            pos += part.length;
            if (!res.write(part)) {
                await new Promise((r) => { drained = r; if (reader.closed) r(); });
                drained = null;
                if (reader.closed) return;
            }
        }
        res.end();
    } catch {
        res.destroy(); // o player vê a queda e reage (não finge que o vídeo acabou)
    } finally {
        s.readers.delete(reader);
        s.lastAt = Date.now();
    }
}

const localPort = () => (appServer || devServer)?.address()?.port;
const localSourceUrl = (s) => `http://127.0.0.1:${localPort()}/src/${s.id}`;

/** Endereço que o ffmpeg deve ler: a ponte (se a fonte aceitar) ou o original. */
async function inputFor(url, headers) {
    const u = new URL(url);
    const mine = /^(127\.0\.0\.1|localhost)$/.test(u.hostname) && /^\/src\/([0-9a-f]{32})$/.exec(u.pathname);
    const s = mine && sources.get(mine[1]) || (mine ? null : openSource(url, headers));
    if (!s) throw new Error('a fonte já foi fechada; abra o vídeo de novo');
    await s.ready;
    s.lastAt = Date.now();
    return { source: s, input: s.ranged ? localSourceUrl(s) : s.url };
}

/** Codec, tamanho e duração (lidos uma vez por fonte; quem pedir junto espera o mesmo resultado). */
function sourceInfo(s) {
    if (!s.info) {
        s.info = probe(s.ranged ? localSourceUrl(s) : s.url);
        s.info.then((r) => { if (!r) s.info = null; });
    }
    return s.info;
}

/** Rotas /src/*: open, {id} (o vídeo) e {id}/info. Só a janela do app. */
function handleSourceRoute(urlPath, req, res) {
    if (!sameOriginOnly(req)) return sendJSON(res, 403, { err: 'forbidden' });
    if (urlPath === '/src/open' && req.method === 'POST') {
        let s = null;
        return readJsonBody(req, 64 * 1024).then(async (b) => {
            s = openSource(b.url, { 'user-agent': String(req.headers['user-agent'] || ''), ...cleanHeaders(b.headers) });
            s.opening = (s.opening || 0) + 1;
            // A janela desistiu desta (outra fonte respondeu antes): libera a conexão.
            res.on('close', () => { s.opening--; if (!res.writableFinished && !s.opening && !s.ranged) { s.openCtrl.abort(); closeSource(s); } });
            await s.ready;
            sendJSON(res, 200, { id: s.id, path: s.ranged ? `/src/${s.id}` : null, size: s.size });
        }).catch((e) => { if (!res.headersSent && !res.destroyed) sendJSON(res, 502, { err: e.message, dead: !!e.dead }); });
    }
    const m = /^\/src\/([0-9a-f]{32})(\/info)?$/.exec(urlPath);
    const s = m && sources.get(m[1]);
    if (!s || !s.ranged || (req.method !== 'GET' && req.method !== 'HEAD')) return sendJSON(res, 404, { err: 'not found' });
    if (!m[2]) return serveSource(s, req, res);
    if (dlna.ffmpeg.status !== 'ready') return sendJSON(res, 200, { info: null });
    return sourceInfo(s).then((info) => sendJSON(res, 200, { info })).catch(() => sendJSON(res, 200, { info: null }));
}

// ---------------------------------------------------------------------------
// Conversão para tocar NA PRÓPRIA JANELA (HEVC/x265, 10 bits, 4K, AV1 → H.264 + AAC).
//
// O Edge/Chrome toca o som desses arquivos mas a imagem fica preta. Em vez de depender do
// servidor do Stremio (porta 11470), o próprio V+ converte com o mesmo ffmpeg da TV e entrega
// um HLS "VOD": a lista já tem o filme inteiro (duração real, barra de progresso e saltos
// funcionam) e cada pedaço de 6 s é convertido sob demanda. Pulou para longe? O ffmpeg
// recomeça daquele ponto. Pedaços só existem no disco depois de prontos (-hls_flags temp_file).
// ---------------------------------------------------------------------------
const PLAY_SEG = 6;
const PLAY_DIR = path.join(TOOLS_DIR, '..', 'playcache');
const PLAY_AHEAD = 50;                // converte até ~5 min à frente do que o player pediu
const PLAY_KEEP_BEHIND = 60;          // apaga pedaços mais antigos que isso (disco)
const PLAY_IDLE_MS = 90 * 1000;       // player fechado/sumiu: para tudo
const PLAY_SEG_WAIT_MS = 90 * 1000;
let play = null; // { id, url, duration, segs, dir, proc, from, lastReq, lastAt, error, stopped }

const playLog = (...a) => (IS_DESKTOP ? log('[play]', ...a) : console.log('[play]', ...a));
const segFile = (p, n) => path.join(p.dir, `${n}.ts`);

function stopPlay(p = play) {
    if (!p) return;
    p.stopped = true;
    if (p.proc) { try { p.proc.kill(); } catch { /* já saiu */ } p.proc = null; }
    if (play === p) play = null;
    setTimeout(() => fs.rm(p.dir, { recursive: true, force: true }, () => {}), 1500);
}

function playArgs(p, from) {
    const start = from * PLAY_SEG;
    return [
        ...FFMPEG_INPUT_ARGS, '-loglevel', 'error',
        ...(start > 0 ? ['-ss', String(start)] : []),
        '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
        '-hwaccel', 'auto', // placa de vídeo decodifica HEVC/4K quando puder
        '-i', p.url,
        '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
        '-c:v', 'libx264', '-preset', 'superfast', '-crf', '21', '-maxrate', '12M', '-bufsize', '24M',
        '-profile:v', 'high', '-level', '4.1', '-pix_fmt', 'yuv420p', '-vf', "scale='min(1920,iw)':-2",
        // um quadro-chave a cada 6 s: cada pedaço começa exatamente onde a lista diz
        '-force_key_frames', `expr:gte(t,n_forced*${PLAY_SEG})`, '-sc_threshold', '0',
        '-c:a', 'aac', '-ac', '2', '-b:a', '192k',
        '-max_muxing_queue_size', '4096',
        '-output_ts_offset', String(start), // tempos do pedaço = posição no filme
        '-f', 'hls', '-hls_time', String(PLAY_SEG), '-hls_list_size', '0', '-hls_segment_type', 'mpegts',
        '-start_number', String(from), '-hls_flags', 'temp_file+independent_segments',
        '-hls_segment_filename', path.join(p.dir, '%d.ts'), path.join(p.dir, `ff-${from}.m3u8`)
    ];
}

function startPlayProc(p, from) {
    if (p.proc) { try { p.proc.kill(); } catch { /* já saiu */ } }
    p.from = from;
    p.error = null;
    const proc = spawn(FFMPEG_EXE, playArgs(p, from), { windowsHide: true });
    p.proc = proc;
    let err = '';
    proc.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    proc.on('error', (e) => { if (p.proc === proc) { p.proc = null; p.error = e.message; } });
    proc.on('close', (code) => {
        if (p.proc !== proc) return; // substituído por outro (salto)
        p.proc = null;
        if (code && !p.stopped && err.trim()) { p.error = err.trim().split('\n').pop(); playLog('ffmpeg:', p.error); }
    });
    playLog(`convertendo a partir de ${from * PLAY_SEG}s`);
}

/** Último pedaço pronto em sequência a partir de "from" (-1 se nenhum). */
function lastReady(p) {
    let n = p.from - 1;
    while (n + 1 < p.segs && fs.existsSync(segFile(p, n + 1))) n++;
    return n;
}

async function waitSegment(p, n) {
    if (n < 0 || n >= p.segs) throw new Error('pedaço inexistente');
    p.lastReq = n;
    p.lastAt = Date.now();
    if (fs.existsSync(segFile(p, n))) return;
    // O ffmpeg atual chega nele logo? Espera. Senão (salto ou parado), recomeça dali.
    const reach = p.proc ? lastReady(p) : -2;
    if (!p.proc || n < p.from || n > reach + 4) startPlayProc(p, n);
    const t0 = Date.now();
    while (!fs.existsSync(segFile(p, n))) {
        if (p.stopped) throw new Error('parado');
        if (!p.proc) {
            if (fs.existsSync(segFile(p, n))) return;
            throw new Error(p.error || 'o conversor parou');
        }
        if (Date.now() - t0 > PLAY_SEG_WAIT_MS) throw new Error('conversão lenta demais neste PC');
        await new Promise((r) => setTimeout(r, 150));
    }
}

// Faxina: player sumiu → para; ffmpeg muito à frente → para (recomeça quando pedirem);
// pedaços já vistos há muito tempo → apaga.
setInterval(() => {
    const p = play;
    if (!p) return;
    if (dlna.session) p.lastAt = Date.now(); // filme na TV: a janela está só esperando
    if (Date.now() - p.lastAt > PLAY_IDLE_MS) { playLog('player parado, encerrando conversão'); return stopPlay(p); }
    if (p.proc && lastReady(p) - p.lastReq > PLAY_AHEAD) { try { p.proc.kill(); } catch { /* já saiu */ } p.proc = null; }
    fs.readdir(p.dir, (err, files) => {
        if (err) return;
        for (const f of files) {
            const n = /^(\d+)\.ts$/.exec(f)?.[1];
            if (n && (Number(n) < p.lastReq - PLAY_KEEP_BEHIND || Number(n) > p.lastReq + PLAY_AHEAD * 3)) fs.rm(path.join(p.dir, f), { force: true }, () => {});
        }
    });
}, 5000).unref();

fs.rm(PLAY_DIR, { recursive: true, force: true }, () => {}); // sobras de quando o app fechou no meio

async function startPlay(url) {
    let u;
    try { u = new URL(url); } catch { throw new Error('endereço do vídeo inválido'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('só streams http(s) podem ser convertidos');
    await ensureFfmpeg();
    const { source, input } = await inputFor(u.toString());
    const info = await sourceInfo(source);
    if (!info) throw new Error('não consegui ler este vídeo');
    if (!(info.duration > 0)) throw new Error('vídeo sem duração (ao vivo) não é convertido');
    stopPlay(); // um filme por vez: poupa a CPU
    const id = crypto.randomBytes(12).toString('hex');
    const dir = path.join(PLAY_DIR, id);
    fs.mkdirSync(dir, { recursive: true });
    play = { id, url: input, duration: info.duration, segs: Math.ceil(info.duration / PLAY_SEG), dir, proc: null, from: 0, lastReq: 0, lastAt: Date.now(), error: null, stopped: false };
    playLog('vídeo:', `${info.codec} ${info.pix} ${info.width}x${info.height} ${Math.round(info.duration)}s`, '→ h264');
    return { id, playlist: `/play/${id}/index.m3u8`, codec: info.codec };
}

function playlistText(p) {
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${PLAY_SEG}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-INDEPENDENT-SEGMENTS'];
    for (let n = 0; n < p.segs; n++) {
        const len = Math.min(PLAY_SEG, p.duration - n * PLAY_SEG);
        lines.push(`#EXTINF:${len.toFixed(3)},`, `${n}.ts`);
    }
    lines.push('#EXT-X-ENDLIST', '');
    return lines.join('\n');
}

/** Rotas /play/* (só a janela do app): start, index.m3u8, N.ts, stop. */
function handlePlayRoute(urlPath, req, res) {
    if (!sameOriginOnly(req)) return sendJSON(res, 403, { err: 'forbidden' });
    if (urlPath === '/play/start' && req.method === 'POST') {
        return readJsonBody(req).then((b) => startPlay(b.url))
            .then((body) => sendJSON(res, 200, body))
            .catch((e) => sendJSON(res, 400, { err: e.message }));
    }
    const m = /^\/play\/([0-9a-f]{24})\/(index\.m3u8|(\d+)\.ts|stop)$/.exec(urlPath);
    const p = play;
    if (!m || !p || p.id !== m[1]) return sendJSON(res, 404, { err: 'not found' });
    if (m[2] === 'stop') { stopPlay(p); return sendJSON(res, 200, { ok: true }); }
    if (m[2] === 'index.m3u8') {
        p.lastAt = Date.now();
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' });
        return res.end(playlistText(p));
    }
    const n = Number(m[3]);
    waitSegment(p, n).then(() => {
        sendFile(segFile(p, n), res, { 'Content-Type': 'video/mp2t', 'Cache-Control': 'no-store' },
            () => sendJSON(res, 503, { err: 'pedaço indisponível' }));
    }).catch((e) => { if (!res.headersSent) sendJSON(res, 503, { err: e.message }); });
}

process.on('exit', () => { stopFfmpeg(); stopPlay(); });

async function runDesktop() {
    if (!RUNNING_INSTALLED && !process.argv.includes('--portable')) {
        try {
            install();
            spawn(INSTALLED_EXE, [], { detached: true, stdio: 'ignore', cwd: INSTALL_DIR }).unref();
            return process.exit(0);
        } catch (e) {
            // Ex.: o app instalado está aberto e o arquivo está em uso. Roda daqui mesmo.
            log('falha ao instalar, rodando sem instalar:', e.message);
        }
    }

    if (process.argv.includes('--after-update')) {
        await new Promise((r) => setTimeout(r, 1500)); // deixa a versão antiga terminar de fechar
    }
    setTimeout(() => fs.rm(OLD_EXE, { force: true }, () => {}), 5000);
    fs.rm(path.join(INSTALL_DIR, 'VPlus.download.tmp'), { force: true }, () => {});
    loadWebState();

    // Já tem um V+ aberto? Só abre outra janela para ele.
    if (await existingInstance(PORT)) {
        log('instância já em execução; abrindo janela');
        openAppWindow(`http://127.0.0.1:${PORT}/`);
        return setTimeout(() => process.exit(0), 3000);
    }

    appServer = createServer();
    // Porta ocupada por outro programa: tenta portas fixas antes de uma aleatória, para o
    // endereço (e com ele o login salvo no localStorage) se repetir entre aberturas.
    let port;
    // (longe de 4170–4182, que são do servidor de desenvolvimento e das ferramentas)
    for (const p of [PORT, PORT + 100, PORT + 200, PORT + 300, 0]) {
        try {
            port = await listen(appServer, p);
            break;
        } catch {
            appServer = createServer();
        }
    }
    log('servidor em', port, '| site:', activeWeb ? activeWeb.commit.slice(0, 7) : 'embutido', '| app:', APP_VERSION);

    // Depois de uma atualização a janela antiga continua aberta e reconecta sozinha;
    // só abre outra se nenhuma der sinal de vida em alguns segundos.
    lastHeartbeat = 0;
    const startedAt = Date.now();
    if (process.argv.includes('--after-update')) {
        await new Promise((r) => setTimeout(r, 12000));
    }
    // --no-window: só o servidor (útil para testar o .exe)
    if (!process.argv.includes('--no-window') && lastHeartbeat < startedAt) {
        appWindow = openAppWindow(`http://127.0.0.1:${port}/`);
        // Não dá para usar a saída desse processo como "janela fechada": o Edge/Chrome
        // costuma repassar a janela para outro processo dele e sair na hora.
        appWindow?.on('error', (e) => { log('erro na janela:', e.message); });
    }
    if (lastHeartbeat < startedAt) lastHeartbeat = Date.now(); // prazo para a janela carregar
    // Encerra quando a janela fecha: a página avisa em /bye ao sair (se ela não voltar a
    // dar sinal em 10 s, não foi só um recarregamento) ou para de mandar /heartbeat por 3 min.
    setInterval(() => {
        const now = Date.now();
        if (byeAt && lastHeartbeat < byeAt && now - byeAt > 10 * 1000) { log('janela fechada, encerrando'); process.exit(0); }
        if (now - lastHeartbeat > IDLE_EXIT_MS) { log('sem atividade, encerrando'); process.exit(0); }
    }, 5 * 1000);

    setTimeout(checkForUpdates, FIRST_CHECK_DELAY_MS);
    setInterval(checkForUpdates, CHECK_INTERVAL_MS);
}

if (IS_DESKTOP) {
    process.on('uncaughtException', (e) => { log('erro fatal:', e.stack || e.message); process.exit(1); });
    runDesktop();
} else {
    devServer = createServer().listen(PORT, process.env.HOST || '127.0.0.1', () => {
        console.log(`V+ rodando em http://localhost:${PORT}`);
        console.log(`Addon demo:   http://localhost:${PORT}${ADDON_PREFIX}/manifest.json`);
        console.log(`Instalador:   http://localhost:${PORT}/download/VPlus.exe`);
    });
}
