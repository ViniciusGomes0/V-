// Sequência de episódios: qual vem depois e qual fonte usar nele.
// Usado pelo "Continuar assistindo" (app.js) e pelo "Próximo episódio" do player.

import { streamKind, fetchResource, supports } from './addons.js';
import { isHeavy, heavyOk, hadNoPicture } from './codecs.js';

export function playable(kind, serverOnline) {
    if (kind === 'url' || kind === 'youtube' || kind === 'frame' || kind === 'external') return true;
    if (kind === 'torrent') return serverOnline;
    return false;
}

/** Próximo episódio na ordem (temporada, episódio), pulando especiais e os que ainda não saíram. */
export function nextVideo(videos, current) {
    if (!Array.isArray(videos) || current.season == null) return null;
    const now = new Date();
    const list = videos
        .filter((v) => v.season > 0 && v.episode != null && !(v.released && new Date(v.released) > now))
        .sort((a, b) => a.season - b.season || a.episode - b.episode);
    const i = list.findIndex((v) => v.id === current.id);
    return i >= 0 ? list[i + 1] || null : null;
}

/** Escolhe a fonte mais parecida com a anterior (mesmo nome/qualidade). */
const QUALITY_TOKENS = /\b(2160p|4k|uhd|1080p|720p|480p|hdr|dv|dolby|web-?dl|webrip|bluray|bdrip|hdtv|x265|hevc|x264|h264|dub|dual|leg|pt-?br)\b/gi;
const tokens = (s) => new Set((String(s || '').toLowerCase().match(QUALITY_TOKENS) || []).map((x) => x.replace('-', '')));

export function pickSimilarStream(streams, prev, serverOnline) {
    const ok = streams.filter((s) => playable(streamKind(s), serverOnline));
    if (!ok.length) return null;
    const prevTok = tokens(`${prev.name} ${prev.title || prev.description}`);
    const score = (s) => {
        let n = s.name && s.name === prev.name ? 5 : 0;
        if (streamKind(s) === streamKind(prev)) n += 1;
        if (hadNoPicture(s) || (isHeavy(s) && !heavyOk(serverOnline))) n -= 50; // ficaria só no som
        tokens(`${s.name} ${s.title || s.description}`).forEach((tk) => { if (prevTok.has(tk)) n += 2; });
        return n;
    };
    return ok.map((s, i) => ({ s, i, n: score(s) })).sort((a, b) => b.n - a.n || a.i - b.i)[0].s;
}

const toNext = (nv) => (nv ? { videoId: nv.id, season: nv.season, episode: nv.episode, title: nv.name || nv.title } : undefined);

/** Descobre o episódio seguinte a `videoId` (usa a página aberta ou pede o meta aos addons). */
export async function findNextEpisode(state, type, id, videoId) {
    const d = state.detail;
    let videos = d?.id === id ? d.meta?.videos : null;
    if (!videos) {
        const addons = state.ctx.addons.filter((a) => supports(a.manifest, 'meta', type, id));
        for (const a of addons) {
            const resp = await fetchResource(a, 'meta', type, id).catch(() => null);
            if (resp?.meta?.videos) { videos = resp.meta.videos; break; }
        }
    }
    const current = videos?.find((v) => v.id === videoId);
    return toNext(current && nextVideo(videos, current));
}
