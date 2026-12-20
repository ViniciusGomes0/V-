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

const APP_VERSION = '1.1.9';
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

/** Download do instalador (só no servidor de desenvolvimento/site). */
function serveDownload(res) {
    fs.stat(DIST_EXE, (err, stat) => {
        if (err) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end('O instalador ainda não foi gerado. Rode: node prototipo/build-app.js');
        }
        res.writeHead(200, {
            'Content-Type': 'application/vnd.microsoft.portable-executable',
            'Content-Length': stat.size,
            'Content-Disposition': 'attachment; filename="VPlus.exe"'
        });
        fs.createReadStream(DIST_EXE).pipe(res);
    });
}

let lastHeartbeat = Date.now();
let byeAt = 0;

// Rotas que mudam o estado do app só aceitam chamadas da própria janela (sem Origin de outro site).
function sameOriginOnly(req) {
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
                transcode: process.platform === 'win32', // converte HEVC/10 bits/4K para tocar aqui (/play/*)
                desktop: IS_DESKTOP,
                ...(IS_DESKTOP ? { deviceId: getDesktopDeviceId() } : {}),
                installerUrl: localInstaller || base.installerUrl || ''
            });
        }
        if (urlPath === '/heartbeat') {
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
    devices: new Map(), // id → { id, name, model, ip, location, avTransport, rendering }
    session: null, // { device, url, start, title, token, state, error, mode }
    mediaServer: null,
    mediaHost: null,
    ffmpegProc: null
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

/** Procura TVs (MediaRenderer) na rede local. */
async function discoverRenderers(timeoutMs = 3500) {
    const locations = new Map(); // location → ip de quem respondeu
    const msg = Buffer.from([
        'M-SEARCH * HTTP/1.1', `HOST: ${SSDP_ADDR}:${SSDP_PORT}`, 'MAN: "ssdp:discover"', 'MX: 2',
        'ST: urn:schemas-upnp-org:device:MediaRenderer:1', '', ''
    ].join('\r\n'));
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
            const send = () => { try { sock.send(msg, SSDP_PORT, SSDP_ADDR, () => {}); } catch { /* fechado */ } };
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
            const xml = await (await fetch(location, { signal: AbortSignal.timeout(4000) })).text();
            const base = xmlText(xml, 'URLBase') || location;
            const services = [...xml.matchAll(/<(?:\w+:)?service>([\s\S]*?)<\/(?:\w+:)?service>/gi)].map((m) => m[1]);
            const control = (kind) => {
                const svc = services.find((s) => xmlText(s, 'serviceType').includes(`:${kind}:`));
                return svc ? new URL(xmlText(svc, 'controlURL'), base).toString() : null;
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
                rendering: control('RenderingControl')
            };
            dlna.devices.set(id, device);
            found.push(device);
        } catch { /* aparelho que não respondeu direito */ }
    }));
    dlnaLog(`descoberta: ${found.length} TV(s)`, found.map((d) => `${d.name} (${d.ip})`).join(', '));
    return found;
}

async function soap(controlUrl, service, action, args = {}) {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
<s:Body><u:${action} xmlns:u="urn:schemas-upnp-org:service:${service}:1">${Object.entries(args).map(([k, v]) => `<${k}>${xmlEscape(v)}</${k}>`).join('')}</u:${action}></s:Body>
</s:Envelope>`;
    const resp = await fetch(controlUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: `"urn:schemas-upnp-org:service:${service}:1#${action}"` },
        body,
        signal: AbortSignal.timeout(8000)
    });
    const text = await resp.text();
    if (!resp.ok) {
        const code = xmlText(text, 'errorCode');
        throw new Error(`${action}: TV respondeu ${resp.status}${code ? ' (UPnP ' + code + ')' : ''} ${xmlText(text, 'errorDescription')}`.trim());
    }
    return text;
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

/** Descobre o codec do vídeo para decidir entre copiar ou converter. */
function probe(url) {
    return new Promise((resolve) => {
        const p = spawn(FFMPEG_EXE, [...FFMPEG_INPUT_ARGS, '-i', url], { windowsHide: true });
        let err = '';
        p.stderr.on('data', (d) => { if (err.length < 20000) err += d; });
        const timer = setTimeout(() => p.kill(), 20000);
        p.on('close', () => {
            clearTimeout(timer);
            const line = (/Stream #[^\n]*Video: [^\n]*/.exec(err) || [''])[0];
            const codec = /Video: (\w+)/.exec(line)?.[1];
            const size = /, (\d{2,5})x(\d{2,5})/.exec(line);
            const pix = /\b(yuv[0-9a-z]+|nv12|p010le)\b/.exec(line)?.[1] || '';
            const d = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(err);
            const duration = d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0;
            resolve(codec && size ? { codec, pix, width: Number(size[1]), height: Number(size[2]), duration } : null);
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
    'Content-Type': 'video/mpeg',
    'transferMode.dlna.org': 'Streaming',
    'contentFeatures.dlna.org': 'DLNA.ORG_OP=00;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=01700000000000000000000000000000',
    'Cache-Control': 'no-store',
    Connection: 'close'
};

const TV_CACHE_DIR = path.join(TOOLS_DIR, '..', 'tvcache');
// Chama a TV só com folga: a Samsung trava e mostra "Verificação de rede" quando o vídeo
// para de chegar. Com ~30 s prontos, uma fonte que oscila não chega a esvaziar a TV.
const READY_SECONDS = 30;
const READY_BYTES = 24 * 1024 * 1024; // se o ffmpeg não informar o tempo, usa o tamanho
const READY_MIN_BYTES = 2 * 1024 * 1024; // no limite de tempo, chama a TV mesmo assim se houver isto
const READY_TIMEOUT_MS = 120 * 1000;

function stopFfmpeg(session = dlna.session) {
    const proc = session?.proc || dlna.ffmpegProc;
    if (proc) {
        try { proc.kill(); } catch { /* já saiu */ }
    }
    dlna.ffmpegProc = null;
    if (session) session.proc = null;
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
    const out = fs.createWriteStream(session.file);
    const proc = spawn(FFMPEG_EXE, ffmpegArgs(session), { windowsHide: true });
    session.proc = proc;
    dlna.ffmpegProc = proc;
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
        if (!out.write(chunk)) { proc.stdout.pause(); out.once('drain', () => proc.stdout.resume()); }
        session.bytes += chunk.length;
    });
    proc.on('close', (code) => {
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
            if (session.outSec >= READY_SECONDS || (!session.outSec && session.bytes >= READY_BYTES) || (session.done && session.bytes > 0)) return resolve();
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
    req.on('close', () => { closed = true; if (fd !== null) fs.close(fd, () => {}); });
    const pump = () => {
        if (closed || session.stopped) return res.end();
        if (offset >= session.bytes) {
            if (session.done) return res.end();
            return setTimeout(pump, 200);
        }
        const len = Math.min(buf.length, session.bytes - offset);
        fs.read(fd, buf, 0, len, offset, (err, n) => {
            if (err || closed) return res.end();
            offset += n;
            if (res.write(buf.subarray(0, n))) setImmediate(pump);
            else res.once('drain', pump);
        });
    };
    fs.open(session.file, 'r', (err, opened) => {
        if (err) { res.end(); return; }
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
        res.writeHead(200, DLNA_HEADERS);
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
async function dlnaPlay({ deviceId, url, start = 0, title = 'V+', id = '' }) {
    const device = dlna.devices.get(deviceId);
    if (!device) throw new Error('TV não encontrada; procure de novo');
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('só streams http(s) podem ir para a TV');
    if (dlna.session) await dlnaStop().catch(() => {});
    // A janela do PC para de converter o mesmo filme: senão são duas cópias puxando da
    // mesma fonte e a da TV fica sem banda. Se voltar a assistir no PC, recomeça sozinha.
    if (play?.proc) { try { play.proc.kill(); } catch { /* já saiu */ } play.proc = null; }
    const session = { id: String(id).slice(0, 32), device, url: u.toString(), start: Math.max(0, Number(start) || 0), title: String(title).slice(0, 120), token: crypto.randomBytes(16).toString('hex'), state: 'preparing', error: null, mode: null, bytes: 0 };
    dlna.session = session;
    try {
        await ensureFfmpeg();
        const info = await probe(session.url);
        session.mode = info && info.codec === 'h264' && info.height <= 1080 && (!info.pix || info.pix === 'yuv420p') ? 'copy' : 'transcode';
        dlnaLog('vídeo:', info ? `${info.codec} ${info.pix} ${info.width}x${info.height}` : 'desconhecido', '→', session.mode);
        if (session.stopped) return;
        startTranscode(session);
        await ensureMediaServer(device.ip);
        await waitForBuffer(session);
        dlnaLog(`buffer pronto (${Math.round(session.outSec)} s, ${Math.round(session.bytes / 1024)} KB, ${session.speed ?? '?'}x), chamando a TV`);
        const mediaUrl = `http://${dlna.mediaHost}:${dlna.mediaServer.address().port}/tv/${session.token}/video.ts`;
        const meta = `<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"><item id="0" parentID="-1" restricted="1"><dc:title>${xmlEscape(session.title)}</dc:title><upnp:class>object.item.videoItem.movie</upnp:class><res protocolInfo="http-get:*:video/mpeg:${DLNA_HEADERS['contentFeatures.dlna.org']}">${xmlEscape(mediaUrl)}</res></item></DIDL-Lite>`;
        await soap(device.avTransport, 'AVTransport', 'Stop', { InstanceID: 0 }).catch(() => {});
        await soap(device.avTransport, 'AVTransport', 'SetAVTransportURI', { InstanceID: 0, CurrentURI: mediaUrl, CurrentURIMetaData: meta });
        await soap(device.avTransport, 'AVTransport', 'Play', { InstanceID: 0, Speed: 1 });
        if (dlna.session === session) session.state = 'playing';
        dlnaLog(`enviado para ${device.name}`);
    } catch (e) {
        if (dlna.session === session) { session.state = 'error'; session.error = e.message; stopFfmpeg(session); }
        throw e;
    }
}

async function dlnaControl(action) {
    const s = dlna.session;
    if (!s) return;
    if (action === 'pause') { await soap(s.device.avTransport, 'AVTransport', 'Pause', { InstanceID: 0 }); s.state = 'paused'; }
    if (action === 'resume') { await soap(s.device.avTransport, 'AVTransport', 'Play', { InstanceID: 0, Speed: 1 }); s.state = 'playing'; }
}

async function dlnaStop() {
    const s = dlna.session;
    dlna.session = null;
    if (s) s.stopped = true;
    stopFfmpeg(s);
    if (s) {
        await soap(s.device.avTransport, 'AVTransport', 'Stop', { InstanceID: 0 }).catch(() => {});
        setTimeout(() => cleanupSessionFile(s), 2000);
    }
}

// Arquivos temporários de envios anteriores (app fechado no meio).
fs.rm(TV_CACHE_DIR, { recursive: true, force: true }, () => {});

async function dlnaPosition() {
    const s = dlna.session;
    if (!s || s.state !== 'playing') return null;
    try {
        const xml = await soap(s.device.avTransport, 'AVTransport', 'GetPositionInfo', { InstanceID: 0 });
        const rel = xmlText(xml, 'RelTime').split(':').map(Number);
        return rel.length === 3 && rel.every(isFinite) ? s.start + rel[0] * 3600 + rel[1] * 60 + rel[2] : null;
    } catch {
        return null;
    }
}

async function dlnaStatus() {
    const s = dlna.session;
    return {
        ffmpeg: { status: dlna.ffmpeg.status, progress: dlna.ffmpeg.progress, error: dlna.ffmpeg.error },
        session: s ? { id: s.id, device: s.device.name, deviceId: s.device.id, rate: s.rate, start: s.start, state: s.state, error: s.error, mode: s.mode, convertedMB: Math.round((s.bytes || 0) / 1048576), readySec: Math.round(s.outSec || 0), needSec: READY_SECONDS, speed: s.speed, done: !!s.done, position: await dlnaPosition() } : null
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
    const info = await probe(u.toString());
    if (!info) throw new Error('não consegui ler este vídeo');
    if (!(info.duration > 0)) throw new Error('vídeo sem duração (ao vivo) não é convertido');
    stopPlay(); // um filme por vez: poupa a CPU
    const id = crypto.randomBytes(12).toString('hex');
    const dir = path.join(PLAY_DIR, id);
    fs.mkdirSync(dir, { recursive: true });
    play = { id, url: u.toString(), duration: info.duration, segs: Math.ceil(info.duration / PLAY_SEG), dir, proc: null, from: 0, lastReq: 0, lastAt: Date.now(), error: null, stopped: false };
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
        const file = segFile(p, n);
        fs.stat(file, (err, st) => {
            if (err) return sendJSON(res, 503, { err: 'pedaço indisponível' });
            res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': st.size, 'Cache-Control': 'no-store' });
            fs.createReadStream(file).pipe(res);
        });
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
    createServer().listen(PORT, process.env.HOST || '127.0.0.1', () => {
        console.log(`V+ rodando em http://localhost:${PORT}`);
        console.log(`Addon demo:   http://localhost:${PORT}${ADDON_PREFIX}/manifest.json`);
        console.log(`Instalador:   http://localhost:${PORT}/download/VPlus.exe`);
    });
}
