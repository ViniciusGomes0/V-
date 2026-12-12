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

const APP_VERSION = '1.0.2';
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
                desktop: IS_DESKTOP,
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
        if (IS_DESKTOP && urlPath === '/update/status') return sendJSON(res, 200, publicUpdateState());
        if (IS_DESKTOP && urlPath === '/update/apply' && req.method === 'POST') {
            if (!sameOriginOnly(req)) return sendJSON(res, 403, { err: 'forbidden' });
            return sendJSON(res, 200, applyUpdate());
        }
        if (IS_DESKTOP && urlPath === '/update/check' && req.method === 'POST') {
            if (!sameOriginOnly(req)) return sendJSON(res, 403, { err: 'forbidden' });
            checkForUpdates();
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
        '--window-size=1280,800'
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
const CHECK_INTERVAL_MS = Number(process.env.VPLUS_CHECK_INTERVAL_MS) || 30 * 60 * 1000;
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
    let port;
    try {
        port = await listen(appServer, PORT);
    } catch {
        appServer = createServer();
        port = await listen(appServer, 0); // porta ocupada por outro programa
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
