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

const APP_VERSION = '1.0.0';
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
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon'
};

function sendJSON(res, status, body, cacheMaxAge) {
    const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*' // CORS é obrigatório no protocolo
    };
    if (cacheMaxAge) headers['Cache-Control'] = `max-age=${cacheMaxAge}, public`;
    res.writeHead(status, headers);
    res.end(JSON.stringify(body));
}

// Addon de demonstração: arquivos estáticos em public/addon/ (gerados por tools/build-addon.js).
// Aqui só acrescentamos o CORS, obrigatório no protocolo, e o tipo JSON.
function serveAddon(urlPath, res) {
    const rel = path.normalize(decodeURIComponent(urlPath).replace(/^\/+/, ''));
    const data = rel.startsWith('addon') && !rel.includes('..') ? readPublicFile(rel) : null;
    if (!data) return sendJSON(res, 404, { err: 'not found' });
    res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=3600'
    });
    res.end(data);
}

function readPublicFile(rel) {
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

function serveStatic(urlPath, res) {
    let rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^\/+/, '');
    rel = path.normalize(rel);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
        res.writeHead(403);
        return res.end();
    }
    const data = readPublicFile(rel);
    if (!data) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('404');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(rel)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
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

function createServer() {
    return http.createServer((req, res) => {
        const urlPath = new URL(req.url, 'http://localhost').pathname;
        if (req.method === 'OPTIONS') {
            res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' });
            return res.end();
        }
        if (urlPath.startsWith(ADDON_PREFIX + '/')) return serveAddon(urlPath, res);
        if (urlPath === '/app-info.json') {
            // Parte da configuração vem de public/app-info.json (o mesmo arquivo que a Vercel serve).
            let base = {};
            try { base = JSON.parse(readPublicFile('app-info.json')); } catch { /* sem arquivo */ }
            const localInstaller = !IS_DESKTOP && fs.existsSync(DIST_EXE) ? '/download/VPlus.exe' : '';
            return sendJSON(res, 200, { ...base, version: APP_VERSION, desktop: IS_DESKTOP, installerUrl: localInstaller || base.installerUrl || '' });
        }
        if (urlPath === '/heartbeat') {
            lastHeartbeat = Date.now();
            res.writeHead(204);
            return res.end();
        }
        if (urlPath === '/download/VPlus.exe' && !IS_DESKTOP) return serveDownload(res);
        serveStatic(urlPath, res);
    });
}

// ---------------------------------------------------------------------------
// Modo app (VPlus.exe)
// ---------------------------------------------------------------------------
const INSTALL_DIR = path.join(process.env.LOCALAPPDATA || os.homedir(), 'Programs', 'VPlus');
const INSTALLED_EXE = path.join(INSTALL_DIR, 'VPlus.exe');
const LOG_FILE = path.join(INSTALL_DIR, 'vplus.log');
const IDLE_EXIT_MS = 3 * 60 * 1000;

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

/** Abre o app numa janela própria, sem barra de endereço. Resolve quando a janela fecha. */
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

async function runDesktop() {
    const runningInstalled = path.resolve(process.execPath).toLowerCase() === path.resolve(INSTALLED_EXE).toLowerCase();
    if (!runningInstalled && !process.argv.includes('--portable')) {
        try {
            install();
            spawn(INSTALLED_EXE, [], { detached: true, stdio: 'ignore', cwd: INSTALL_DIR }).unref();
            return process.exit(0);
        } catch (e) {
            // Ex.: o app instalado está aberto e o arquivo está em uso. Roda daqui mesmo.
            log('falha ao instalar, rodando sem instalar:', e.message);
        }
    }

    // Já tem um V+ aberto? Só abre outra janela para ele.
    if (await existingInstance(PORT)) {
        log('instância já em execução; abrindo janela');
        openAppWindow(`http://127.0.0.1:${PORT}/`);
        return setTimeout(() => process.exit(0), 3000);
    }

    const server = createServer();
    let port;
    try {
        port = await listen(server, PORT);
    } catch {
        port = await listen(createServer(), 0); // porta ocupada por outro programa
    }
    log('servidor em', port);

    // --no-window: só o servidor (útil para testar o .exe)
    const child = process.argv.includes('--no-window') ? null : openAppWindow(`http://127.0.0.1:${port}/`);
    if (child) {
        child.on('exit', () => { log('janela fechada'); process.exit(0); });
        child.on('error', (e) => { log('erro na janela:', e.message); });
    }
    // Rede de segurança: sem janela pingando /heartbeat por 3 min, encerra.
    setInterval(() => {
        if (Date.now() - lastHeartbeat > IDLE_EXIT_MS) { log('sem atividade, encerrando'); process.exit(0); }
    }, 30 * 1000);
}

if (IS_DESKTOP) {
    process.on('uncaughtException', (e) => { log('erro fatal:', e.stack || e.message); process.exit(1); });
    runDesktop();
} else {
    createServer().listen(PORT, () => {
        console.log(`V+ rodando em http://localhost:${PORT}`);
        console.log(`Addon demo:   http://localhost:${PORT}${ADDON_PREFIX}/manifest.json`);
        console.log(`Instalador:   http://localhost:${PORT}/download/VPlus.exe`);
    });
}
