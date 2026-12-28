// Service worker do V+ (app instalado no celular / PWA).
// Estratégia "rede primeiro": com internet, sempre pega a versão mais nova do site
// (então cada deploy na Vercel chega na hora). Sem internet, abre a última versão
// guardada. Vídeos, addons de outros sites e APIs externas não passam por aqui.

const CACHE = 'vplus-shell-v24';
const SHELL = [
    '/',
    '/index.html',
    '/css/style.css',
    '/js/splash.js',
    '/js/app.js',
    '/js/store.js',
    '/js/releases.js',
    '/js/addons.js',
    '/js/player.js',
    '/js/util.js',
    '/js/board-layout.js',
    '/js/player-controls.js',
    '/js/i18n.js',
    '/js/titles.js',
    '/js/tv-cast.js',
    '/js/episodes.js',
    '/js/codecs.js',
    '/js/auth.js',
    '/js/profiles.js',
    '/js/avatars.js',
    '/js/tv.js',
    '/js/addon-sync.js',
    '/icon-192.png',
    '/favicon.ico',
    '/favicon-32.png',
    '/manifest.webmanifest'
];

// Dados privados (API e painel), vídeos, downloads e rotas do app de Windows: o navegador pede direto,
// sem passar pelo cache. Senão a lista de usuários do painel continuaria no aparelho depois de sair.
const DIRECT = /^\/(api|admin|app|download|src|play|tv|update)(\/|$)/;

self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).catch(() => {}));
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
        await self.clients.claim();
    })());
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    const url = new URL(req.url);
    if (req.method !== 'GET' || url.origin !== self.location.origin) return;
    if (DIRECT.test(url.pathname)) return;
    // Arquivos grandes/streams nunca vão para o cache.
    if (req.headers.has('range')) return;

    event.respondWith((async () => {
        const cache = await caches.open(CACHE);
        try {
            const res = await fetch(req, { cache: 'no-cache' });
            const noStore = /no-store/i.test(res.headers.get('Cache-Control') || '');
            if (res.ok && res.type === 'basic' && !noStore) cache.put(req, res.clone());
            return res;
        } catch {
            const cached = await cache.match(req, { ignoreSearch: req.mode === 'navigate' });
            if (cached) return cached;
            if (req.mode === 'navigate') return (await cache.match('/index.html')) || Response.error();
            return Response.error();
        }
    })());
});
