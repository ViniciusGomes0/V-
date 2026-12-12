// Gera o addon de demonstração como ARQUIVOS ESTÁTICOS em public/addon/.
// O protocolo de addons do Stremio permite isso: basta existir um arquivo em cada
// caminho /{resource}/{type}/{id}.json. Assim o addon funciona em qualquer
// hospedagem estática (Vercel, GitHub Pages) e também dentro do VPlus.exe.
//
// Para adicionar filmes, edite a lista abaixo e rode: node prototipo/tools/build-addon.js

const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'public', 'addon');
const poster = (id) => `https://images.metahub.space/poster/medium/${id}/img`;

// Filmes de licença aberta (Creative Commons) da Blender Foundation.
// Os ids são IMDb: os METADADOS vêm do Cinemeta e os STREAMS vêm daqui.
const movies = [
    {
        id: 'tt1254207', name: 'Big Buck Bunny', releaseInfo: '2008',
        streams: [
            { name: 'V+ HLS', description: 'Adaptativo (HLS)', url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8' },
            { name: 'V+ MP4', description: '720p · archive.org', url: 'https://archive.org/download/BigBuckBunny_124/Content/big_buck_bunny_720p_surround.mp4', behaviorHints: { filename: 'big_buck_bunny_720p_surround.mp4' } },
            { name: 'YouTube', description: 'Canal oficial da Blender', ytId: 'aqz-KE-bpKQ' }
        ]
    },
    {
        id: 'tt1727587', name: 'Sintel', releaseInfo: '2010',
        streams: [
            { name: 'V+ MP4', description: 'Filme completo · archive.org', url: 'https://archive.org/download/Sintel/sintel-2048-stereo_512kb.mp4', behaviorHints: { filename: 'sintel-2048-stereo_512kb.mp4' } },
            { name: 'V+ MP4', description: 'Trailer 480p · blender.org', url: 'https://download.blender.org/durian/trailer/sintel_trailer-480p.mp4' },
            { name: 'YouTube', description: 'Canal oficial da Blender', ytId: 'eRsGyueVLvQ' }
        ]
    },
    {
        id: 'tt2285752', name: 'Tears of Steel', releaseInfo: '2012',
        streams: [
            { name: 'V+ HLS', description: 'Adaptativo (HLS)', url: 'https://test-streams.mux.dev/tos_ismc/main.m3u8' },
            { name: 'V+ MOV', description: '720p · blender.org', url: 'https://download.blender.org/demo/movies/ToS/tears_of_steel_720p.mov' }
        ]
    },
    {
        id: 'tt0807840', name: 'Elephants Dream', releaseInfo: '2006',
        streams: [
            { name: 'V+ MP4', description: 'archive.org', url: 'https://archive.org/download/ElephantsDream/ed_1024_512kb.mp4', behaviorHints: { filename: 'ed_1024_512kb.mp4' } }
        ]
    }
];

const manifest = {
    id: 'org.vplus.openmovies',
    version: '1.1.0',
    name: 'V+ Filmes Abertos',
    description: 'Addon de demonstração com filmes de licença aberta (Blender Foundation).',
    logo: 'https://images.metahub.space/poster/small/tt1727587/img',
    types: ['movie'],
    // idPrefixes com os ids exatos: o app só pede streams destes filmes. Um addon estático
    // não tem como responder "lista vazia" para ids que não conhece.
    resources: ['catalog', { name: 'stream', types: ['movie'], idPrefixes: movies.map((m) => m.id) }],
    catalogs: [{ type: 'movie', id: 'vplus-open', name: 'Filmes abertos' }],
    behaviorHints: { adult: false, configurable: false }
};

function write(rel, data) {
    const file = path.join(OUT, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
}

fs.rmSync(OUT, { recursive: true, force: true });
write('manifest.json', manifest);
write('catalog/movie/vplus-open.json', {
    metas: movies.map(({ id, name, releaseInfo }) => ({ id, type: 'movie', name, releaseInfo, poster: poster(id) }))
});
for (const m of movies) write(`stream/movie/${m.id}.json`, { streams: m.streams });
console.log(`• addon estático gerado em public/addon/ (${movies.length} filmes)`);
