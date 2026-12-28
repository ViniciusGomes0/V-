#!/usr/bin/env node
// Teste do servidor local (server.js), sem dependências, internet, TV nem ffmpeg de verdade.
//   node tools/test-server.js
// Sobe o server.js numa porta livre, com as pastas do usuário apontando para um lugar temporário.

const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');
const dgram = require('dgram');
const vm = require('vm');
const childProcess = require('child_process');
const { EventEmitter } = require('events');
const { PassThrough, Writable } = require('stream');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vplus-test-'));
Object.assign(process.env, { USERPROFILE: TMP, HOME: TMP, LOCALAPPDATA: TMP, VPLUS_HOME: path.join(TMP, 'app'), VPLUS_FFMPEG: process.execPath });
delete process.env.HOST;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 5000) {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(20)) { const v = await fn(); if (v) return v; }
    throw new Error('não aconteceu a tempo: ' + what);
}

// No VPlus.exe um erro sem tratamento encerra o app. Aqui ele reprova o teste em que aconteceu.
const crashes = [];
process.on('uncaughtException', (e) => crashes.push(e));
process.on('unhandledRejection', (e) => crashes.push(e));

const results = [];
let passed = 0;
async function test(name, fn) {
    crashes.length = 0;
    try {
        await fn();
        await sleep(30);
        if (crashes.length) throw new Error('o app teria fechado: ' + crashes[0].message);
        passed++; results.push(`  ok   ${name}`);
    } catch (e) { results.push(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); process.exitCode = 1; }
}

// ---------- ffmpeg de mentira ----------
const SEGMENT = Buffer.alloc(8 * 1024 * 1024, 7);
childProcess.spawn = (exe, args) => {
    const p = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), killed: false });
    const close = (code) => { if (!p.closed) { p.closed = true; p.stdout.end(); p.stdout.resume(); p.stderr.end(); setImmediate(() => p.emit('close', code)); } };
    p.kill = () => { p.killed = true; close(null); };
    if (args.includes('hls')) { // conversão para a janela: grava os pedaços
        const file = args[args.indexOf('-hls_segment_filename') + 1];
        for (let n = 0; n < 3; n++) fs.writeFileSync(file.replace('%d', n), SEGMENT);
    } else if (args.includes('mpegts')) { // conversão para a TV: manda vídeo até ser encerrado
        p.stderr.write('out_time_us=40000000\nspeed=5.0x\n');
        const timer = setInterval(() => { if (p.closed) clearInterval(timer); else p.stdout.write(Buffer.alloc(64 * 1024)); }, 5);
    } else { // só leitura dos codecs
        p.stderr.write('Duration: 00:01:00.00\nStream #0:0: Video: h264, yuv420p, 1920x1080\n');
        setTimeout(() => close(1), 5);
    }
    return p;
};

// ---------- rede de mentira: aparelhos em 192.168.77.x ----------
const lan = new Map();  // endereço → (opções) => Response
const asked = [];       // endereços de fora do computador que o server.js acessou
let ssdp = [];          // [{ ip, location }] de quem responde à busca
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => realSetTimeout(fn, ms === 3500 ? 60 : ms, ...a); // a busca de TVs espera 3,5 s
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
    const u = new URL(url);
    if (u.hostname === '127.0.0.1') return realFetch(url, options);
    asked.push(u.href);
    const handler = lan.get(u.href);
    if (!handler) throw new TypeError('fetch failed');
    return handler(options);
};
dgram.createSocket = () => {
    const sock = Object.assign(new EventEmitter(), {
        bind(...args) { setImmediate(args.pop()); }, setMulticastInterface() {}, send() {}, close() {}
    });
    setTimeout(() => ssdp.forEach(({ ip, location }) => sock.emit('message', Buffer.from(`HTTP/1.1 200 OK\r\nLOCATION: ${location}\r\n\r\n`), { address: ip })), 5);
    return sock;
};
os.networkInterfaces = () => ({ rede: [{ address: '192.168.77.10', family: 'IPv4', internal: false }] });
const realListen = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, host, ...rest) {
    if (host !== '192.168.77.10') return realListen.call(this, port, host, ...rest);
    // Servidor de mídia da TV: atende em 127.0.0.1 e vê o pedido chegando do IP dela.
    this.prependListener('connection', (s) => Object.defineProperty(s, 'remoteAddress', { value: '192.168.77.20' }));
    return realListen.call(this, port, '127.0.0.1', ...rest);
};

const service = (kind, url) => `<service><serviceType>urn:schemas-upnp-org:service:${kind}:1</serviceType><controlURL>${url}</controlURL></service>`;
/** Uma TV que responde em location; urlBase e control como a TV os descreveria. */
function fakeTv({ ip, name, control = '/avt', connection = '/cm', urlBase = '', padding = '' }) {
    const location = `http://${ip}:9197/desc.xml`;
    ssdp.push({ ip, location });
    lan.set(location, () => new Response(`<root>${urlBase ? `<URLBase>${urlBase}</URLBase>` : ''}<device><friendlyName>${name}</friendlyName><UDN>uuid:${name}</UDN>${padding}<serviceList>${service('AVTransport', control)}${service('ConnectionManager', connection)}</serviceList></device></root>`));
    for (const p of ['/avt', '/cm']) lan.set(`http://${ip}:9197${p}`, () => new Response('<ok/>'));
}

(async () => {
    const free = net.createServer();
    await new Promise((r) => free.listen(0, '127.0.0.1', r));
    const port = free.address().port;
    await new Promise((r) => free.close(r));
    process.env.PORT = String(port);
    const log = console.log;
    console.log = () => {}; // mensagens do servidor
    require('../server.js');

    // http.request deixa mandar Host, Origin e Sec-Fetch-Site, que o fetch não permite.
    const request = (method, url, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method, path: url, headers, agent: false }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('error', reject);
            res.on('end', () => {
                const raw = Buffer.concat(chunks);
                let json = null;
                try { json = JSON.parse(raw.toString()); } catch { /* não é JSON */ }
                resolve({ status: res.statusCode, headers: res.headers, raw, json });
            });
        });
        req.on('error', reject);
        req.end(body === undefined ? undefined : JSON.stringify(body));
    });
    await until(() => request('GET', '/app-info.json').then(() => true, () => false), 'o servidor abrir');

    const media = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'video/mp4' }); res.end('video'); });
    await new Promise((r) => media.listen(0, '127.0.0.1', r));
    const movie = `http://127.0.0.1:${media.address().port}/filme.mp4`;

    // ---------- site e endereços ----------
    await test('site: abre com os cabeçalhos de proteção', async () => {
        const r = await request('GET', '/');
        assert.equal(r.status, 200); assert.match(r.headers['content-type'], /text\/html/);
        assert.ok(r.raw.equals(fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'))));
        assert.equal(r.headers['x-frame-options'], 'DENY'); assert.equal(r.headers['x-content-type-options'], 'nosniff');
        assert.equal(r.headers['access-control-allow-origin'], undefined); // CORS é só do addon
        assert.equal((await request('GET', '/js/app.js')).status, 200);
        assert.equal((await request('GET', '/nao-existe.js')).status, 404);
    });
    await test('site: Host que não é deste computador → 421', async () => {
        for (const Host of ['evil.example', `evil.example:${port}`, '127.0.0.1.evil.example', 'localhost.evil.example', '192.168.77.10']) {
            for (const url of ['/', '/addon/manifest.json', '/tv/status']) assert.equal((await request('GET', url, { headers: { Host } })).status, 421, Host + url);
        }
        for (const Host of ['127.0.0.1', `localhost:${port}`, `[::1]:${port}`]) assert.equal((await request('GET', '/', { headers: { Host } })).status, 200, Host);
    });
    await test('site: caminho com .. não sai da pasta pública', async () => {
        const inside = ['/../server.js', '/%2e%2e/server.js', '/js/../../server.js', '/..%2fserver.js', '/..%5cserver.js', '/js/..%2f..%2fserver.js', '/js%5c..%5c..%5cpackage.json',
            '/' + encodeURIComponent(path.join(__dirname, '..', 'server.js')), '/addon/..%2f..%2fpackage.json', '/addon/%2e%2e/%2e%2e/package.json'];
        for (const url of inside) {
            const r = await request('GET', url);
            assert.ok([400, 403, 404].includes(r.status), `${url} → ${r.status}`); assert.ok(r.raw.length < 100, url);
        }
    });
    await test('site: % malformado → 400, e o app continua', async () => {
        for (const url of ['/%', '/%E0%A4%A', '/js/%zz.js']) assert.equal((await request('GET', url)).status, 400, url);
        const addon = await request('GET', '/addon/%E0%A4%A');
        assert.ok(addon.status >= 400 && addon.status < 500, 'addon → ' + addon.status);
        assert.equal((await request('GET', '/')).status, 200);
    });

    // ---------- quem pode chamar as rotas locais ----------
    const LOCAL = [['GET', '/tv/status'], ['GET', '/tv/devices'], ['POST', '/tv/stop'], ['POST', '/src/open'], ['GET', '/src/' + 'a'.repeat(32)],
        ['POST', '/play/start'], ['GET', '/play/' + 'a'.repeat(24) + '/stop'], ['GET', '/heartbeat'], ['POST', '/bye']];
    await test('origem: outro site não aciona as rotas locais, nem por <img> (sem Origin)', async () => {
        for (const [method, url] of LOCAL) {
            for (const headers of [{ 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { Origin: 'https://evil.example' }, { Origin: 'null' }]) {
                assert.equal((await request(method, url, { headers })).status, 403, `${method} ${url} ${JSON.stringify(headers)}`);
            }
        }
    });
    await test('origem: a janela do app e o ffmpeg (sem esses cabeçalhos) continuam entrando', async () => {
        const own = { Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin' };
        for (const [method, url] of LOCAL) {
            for (const headers of [{}, own, { 'Sec-Fetch-Site': 'same-origin' }, { 'Sec-Fetch-Site': 'none' }]) {
                assert.notEqual((await request(method, url, { headers })).status, 403, `${method} ${url} ${JSON.stringify(headers)}`);
            }
        }
        assert.equal((await request('GET', '/heartbeat')).status, 204);
    });
    await test('origem: o addon continua público e o site abre vindo de um link', async () => {
        const headers = { Origin: 'https://outro.example', 'Sec-Fetch-Site': 'cross-site' };
        const r = await request('GET', '/addon/manifest.json', { headers });
        assert.equal(r.status, 200); assert.equal(r.headers['access-control-allow-origin'], '*'); assert.ok(r.json.id);
        assert.equal((await request('GET', '/', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 200);
    });

    // ---------- arquivos de vídeo ----------
    const startPlay = async () => (await request('POST', '/play/start', { body: { url: movie } })).json;
    await test('play: entrega o pedaço convertido inteiro', async () => {
        const { id } = await startPlay();
        const r = await request('GET', `/play/${id}/0.ts`);
        assert.equal(r.status, 200); assert.equal(r.headers['content-type'], 'video/mp2t');
        assert.equal(Number(r.headers['content-length']), SEGMENT.length); assert.ok(r.raw.equals(SEGMENT));
    });
    await test('play: pedaço apagado na hora de abrir → 503, e o app continua', async () => {
        const { id } = await startPlay();
        assert.equal((await request('GET', `/play/${id}/0.ts`)).status, 200);
        const { stat, open } = fs;
        // A faxina apaga o arquivo no pior momento: depois do stat e antes da abertura.
        fs.stat = (file, ...rest) => { const cb = rest.pop(); stat(file, ...rest, (...r) => { if (/1\.ts$/.test(file)) fs.rmSync(file, { force: true }); cb(...r); }); };
        fs.open = (file, ...rest) => { if (/1\.ts$/.test(file)) fs.rmSync(file, { force: true }); return open(file, ...rest); };
        let r;
        try { r = await Promise.race([request('GET', `/play/${id}/1.ts`), sleep(1500)]); } finally { Object.assign(fs, { stat, open }); }
        assert.equal(r?.status, 503);
        assert.equal((await request('GET', `/play/${id}/2.ts`)).status, 200);
    });
    await test('play: erro de leitura no meio derruba só aquela resposta', async () => {
        const { id } = await startPlay();
        const { read } = fs;
        let reads = 0;
        fs.read = (...args) => (++reads > 3 ? setImmediate(args[args.length - 1], new Error('disco falhou (simulado)')) : read(...args));
        let failed;
        try { failed = await Promise.race([request('GET', `/play/${id}/0.ts`).then(() => false, () => true), sleep(1500)]); } finally { fs.read = read; }
        assert.equal(failed, true, 'a resposta cortada precisa parecer cortada');
        assert.equal((await request('GET', `/play/${id}/0.ts`)).status, 200);
    });

    /** Pede url, larga no meio e confere que todo arquivo aberto (com o nome dado) foi fechado. */
    async function dropsAndCloses(name, send) {
        const { open, close } = fs;
        const fds = new Set();
        let opened = 0;
        fs.open = (file, ...rest) => { const cb = rest.pop(); return open(file, ...rest, (err, fd) => { if (!err && name.test(String(file))) { fds.add(fd); opened++; } cb(err, fd); }); };
        fs.close = (fd, ...rest) => { fds.delete(fd); return close(fd, ...rest); };
        try {
            await new Promise((resolve, reject) => {
                const req = send((res) => res.once('data', () => { req.destroy(); resolve(); }));
                req.on('error', () => {});
                setTimeout(() => reject(new Error('sem resposta')), 3000).unref();
            });
            await until(() => opened && !fds.size, 'fechar o arquivo depois que o cliente saiu', 1500);
        } finally { Object.assign(fs, { open, close }); }
    }
    await test('play: cliente que desconecta no meio não deixa o arquivo aberto', async () => {
        const { id } = await startPlay();
        await dropsAndCloses(/0\.ts$/, (cb) => http.get({ host: '127.0.0.1', port, path: `/play/${id}/0.ts`, agent: false }, cb));
        await request('POST', `/play/${id}/stop`);
    });

    // ---------- envio para a TV ----------
    fakeTv({ ip: '192.168.77.20', name: 'TV da sala' });
    const devices = async () => (await request('GET', '/tv/devices')).json;
    const session = async () => (await request('GET', '/tv/status')).json.session;
    const cast = async (name) => {
        const { id } = (await devices()).find((d) => d.name === name);
        assert.equal((await request('POST', '/tv/play', { body: { deviceId: id, url: movie } })).status, 200);
    };
    await test('tv: desconectar no meio do filme fecha o arquivo; reconectar funciona', async () => {
        let uri = null;
        lan.set('http://192.168.77.20:9197/avt', (o) => { uri = /<CurrentURI>(.*?)</.exec(o.body)?.[1] || uri; return new Response('<ok/>'); });
        await cast('TV da sala');
        await until(async () => (await session())?.state === 'playing', 'a TV começar a tocar');
        const u = new URL(uri);
        for (let i = 0; i < 2; i++) await dropsAndCloses(/tvcache/, (cb) => http.get({ host: '127.0.0.1', port: u.port, path: u.pathname, agent: false }, cb));
        await request('POST', '/tv/stop');
    });
    await test('tv: disco cheio durante a conversão vira aviso, não fecha o app', async () => {
        const { createWriteStream } = fs;
        fs.createWriteStream = () => new Writable({ write(c, e, cb) { cb(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })); } });
        try {
            await cast('TV da sala');
            const s = await until(async () => { const x = await session(); return x?.state === 'error' && x; }, 'o envio terminar com erro');
            assert.match(s.error, /ENOSPC/);
        } finally { fs.createWriteStream = createWriteStream; }
        await request('POST', '/tv/stop');
    });

    // ---------- endereço de controle da TV ----------
    const found = async () => (await devices()).map((d) => d.name).sort();
    const only = (...tvs) => { ssdp = []; lan.clear(); asked.length = 0; tvs.forEach(fakeTv); };
    const foreign = () => asked.filter((u) => !u.startsWith('http://192.168.77.'));
    await test('tv: endereço de controle em outro lugar é recusado', async () => {
        only({ ip: '192.168.77.20', name: 'boa' },
            { ip: '192.168.77.21', name: 'roteador', control: 'http://192.168.77.1/reboot' },
            { ip: '192.168.77.22', name: 'pc', control: 'http://127.0.0.1:9/x' },
            { ip: '192.168.77.23', name: 'arquivo', control: 'file:///C:/x' },
            { ip: '192.168.77.24', name: 'internet', control: '//evil.example/avt' });
        assert.deepEqual(await found(), ['boa']);
    });
    await test('tv: serviço secundário em outro lugar é ignorado, sem descartar a TV', async () => {
        only({ ip: '192.168.77.20', name: 'mista', connection: 'http://evil.example/cm' });
        await cast('mista');
        await until(async () => (await session())?.state === 'playing', 'a TV começar a tocar');
        await request('POST', '/tv/stop');
        assert.deepEqual(foreign(), []);
    });
    await test('tv: URLBase de outro host usa o endereço da descrição; do mesmo host continua valendo', async () => {
        only({ ip: '192.168.77.20', name: 'base errada', urlBase: 'http://10.0.0.5:80/' });
        for (const [name, port2] of [['base errada', 9197], ['outra porta', 7676], ['base inválida', 9197]]) {
            if (name === 'outra porta') only({ ip: '192.168.77.20', name, urlBase: 'http://192.168.77.20:7676/' });
            if (name === 'base inválida') only({ ip: '192.168.77.20', name, urlBase: 'nada disso' });
            let used = 0;
            lan.set(`http://192.168.77.20:${port2}/avt`, () => { used++; return new Response('<ok/>'); });
            await cast(name);
            await until(async () => (await session())?.state === 'playing', name + ' tocar');
            await request('POST', '/tv/stop');
            assert.ok(used > 0, name);
        }
    });
    await test('tv: descrição sem fim é cortada; redirecionamento não é seguido', async () => {
        only({ ip: '192.168.77.20', name: 'boa' }, { ip: '192.168.77.21', name: 'enorme', padding: ' '.repeat(2 * 1024 * 1024) });
        let sent = 0;
        ssdp.push({ ip: '192.168.77.22', location: 'http://192.168.77.22/sem-fim' });
        lan.set('http://192.168.77.22/sem-fim', () => new Response(new ReadableStream({
            pull(c) { if (sent > 20e6) return c.close(); sent += 65536; c.enqueue(Buffer.alloc(65536, 32)); }
        })));
        const modes = [];
        const desc = lan.get('http://192.168.77.20:9197/desc.xml');
        lan.set('http://192.168.77.20:9197/desc.xml', (o) => { modes.push(o.redirect); return desc(o); });
        lan.set('http://192.168.77.20:9197/avt', (o) => { modes.push(o.redirect); return new Response('<ok/>'); });
        assert.deepEqual(await found(), ['boa']);
        assert.ok(sent < 1e6, `leu ${sent} bytes`);
        await cast('boa');
        await until(async () => (await session())?.state === 'playing', 'a TV começar a tocar');
        await request('POST', '/tv/stop');
        assert.ok(modes.length > 2 && modes.every((m) => m === 'error'), modes.join());
    });

    // ---------- service worker (public/sw.js), com cache e rede simulados ----------
    const PUBLIC = path.join(__dirname, '..', 'public');
    function loadSw() {
        const stores = new Map([['vplus-shell-v23', new Map()]]); // cache da versão anterior
        const on = {};
        const net = { offline: false, headers: {}, hits: 0 };
        const key = (r) => new URL(typeof r === 'string' ? r : r.url, 'https://v.example').href;
        const open = async (name) => {
            if (!stores.has(name)) stores.set(name, new Map());
            const m = stores.get(name);
            return {
                addAll: async (list) => list.forEach((u) => m.set(key(u), new Response('shell ' + u))),
                put: async (r, res) => { m.set(key(r), res); },
                match: async (r, o = {}) => (m.get(key(r)) || (o.ignoreSearch ? m.get(key(r).split('?')[0]) : undefined))?.clone()
            };
        };
        vm.runInNewContext(fs.readFileSync(path.join(PUBLIC, 'sw.js'), 'utf8'), {
            URL, Response,
            self: { addEventListener: (type, fn) => { on[type] = fn; }, skipWaiting() {}, clients: { claim() {} }, location: { origin: 'https://v.example' } },
            caches: { open, keys: async () => [...stores.keys()], delete: async (k) => stores.delete(k) },
            fetch: async () => {
                net.hits++;
                if (net.offline) throw new TypeError('sem internet');
                const res = new Response('rede', { headers: net.headers });
                Object.defineProperty(res, 'type', { value: 'basic' });
                return res;
            }
        });
        const life = async (type) => { let p; on[type]({ waitUntil: (x) => { p = x; } }); await p; };
        /** Resposta que o service worker deu, ou null se deixou o navegador cuidar do pedido. */
        const get = async (url, { mode = 'cors', method = 'GET', headers = {} } = {}) => {
            let p = null;
            on.fetch({ request: { url: new URL(url, 'https://v.example').href, method, mode, headers: new Headers(headers) }, respondWith: (x) => { p = x; } });
            const res = await p;
            await sleep(0);
            return res;
        };
        const cached = () => [...stores].flatMap(([, m]) => [...m.keys()].map((u) => u.replace('https://v.example', '')));
        return { net, get, cached, stores, install: () => life('install'), activate: () => life('activate') };
    }
    await test('sw: API, painel, vídeo e downloads passam direto, sem cache', async () => {
        const sw = loadSw();
        for (const url of ['/api/admin/users', '/api/admin/stats', '/api/ping?x=1', '/admin', '/admin/', '/admin/admin.js', '/app/VPlusTV.apk',
            '/download/VPlus.exe', '/src/' + 'a'.repeat(32), '/play/x/index.m3u8', '/tv', '/tv/status', '/update/status', '/update/events']) {
            assert.equal(await sw.get(url), null, url);
            assert.equal(await sw.get(url, { mode: 'navigate' }), null, url + ' (navegação)');
        }
        assert.deepEqual(sw.cached(), []);
    });
    await test('sw: resposta com no-store não é guardada; as outras do site são', async () => {
        const sw = loadSw();
        sw.net.headers = { 'Cache-Control': 'private, No-Store' };
        assert.equal(await (await sw.get('/js/app.js')).text(), 'rede');
        assert.deepEqual(sw.cached(), []);
        sw.net.headers = { 'Cache-Control': 'no-cache' };
        for (const url of ['/js/app.js', '/app-info.json', '/addon/manifest.json', '/vendor/hls-1.7.5.min.js']) await sw.get(url); // nomes parecidos com os excluídos
        assert.deepEqual(sw.cached(), ['/js/app.js', '/app-info.json', '/addon/manifest.json', '/vendor/hls-1.7.5.min.js']);
    });
    await test('sw: versão nova apaga o cache antigo e abre sem internet', async () => {
        const sw = loadSw();
        sw.stores.get('vplus-shell-v23').set('https://v.example/api/admin/users', new Response('privado'));
        await sw.install(); await sw.activate();
        assert.ok(!sw.stores.has('vplus-shell-v23') && sw.stores.size === 1, [...sw.stores.keys()].join());
        assert.ok(!sw.cached().some((u) => u.startsWith('/api')));
        sw.net.offline = true;
        assert.equal(await (await sw.get('/?tv=1', { mode: 'navigate' })).text(), 'shell /');
        assert.equal(await (await sw.get('/qualquer', { mode: 'navigate' })).text(), 'shell /index.html');
        assert.equal(await (await sw.get('/js/app.js')).text(), 'shell /js/app.js');
    });
    await test('sw: a lista guardada na instalação tem tudo o que a abertura precisa', async () => {
        const sw = loadSw();
        await sw.install();
        const have = new Set(sw.cached());
        for (const url of have) assert.ok(fs.existsSync(path.join(PUBLIC, url === '/' ? 'index.html' : url)), 'não existe: ' + url);
        const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
        const need = [...html.matchAll(/<(?:script|link rel="stylesheet")[^>]*(?:src|href)="(\/?[^":]+)"/g)].map((m) => '/' + m[1].replace(/^\//, ''));
        for (const url of need) { // segue os import dos módulos
            assert.ok(have.has(url), 'falta na lista: ' + url);
            if (!url.endsWith('.js')) continue;
            const code = fs.readFileSync(path.join(PUBLIC, url), 'utf8');
            for (const m of code.matchAll(/^(?:import|export)[^'"]*?['"](\.\/[^'"]+)['"]/gm)) { const u = '/js/' + m[1].slice(2); if (!need.includes(u)) need.push(u); }
        }
        assert.ok(need.length > 10, 'módulos encontrados: ' + need.length);
    });

    fs.rmSync(TMP, { recursive: true, force: true });
    log(results.join('\n'));
    log(`\n${passed}/${results.length} testes passaram`);
    process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
