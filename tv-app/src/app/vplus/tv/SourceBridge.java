package app.vplus.tv;

import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.SSLException;

/**
 * Ponte com a fonte do vídeo: a mesma ideia do app do Windows (rotas /src/* do server.js).
 *
 * Muitos hosts levam 5–13 s para responder a CADA pedido, e o <video> do WebView faz três ou
 * quatro em sequência antes de começar (começo do arquivo, índice no fim, volta ao começo,
 * ponto onde a pessoa parou). Aqui o app lê o vídeo por ele: mantém a conexão aberta, busca o
 * índice adiantado, guarda os pedaços na memória, lê à frente e reconecta do ponto em que caiu.
 * O <video> lê de http://127.0.0.1:porta/src/{id}, com um id secreto por fonte.
 */
final class SourceBridge {
    interface Callback { void done(JSONObject result); }

    private static final String TAG = "VPlusFonte";
    private static final String CORS = "Access-Control-Allow-Origin: *"; // o endereço já é secreto (id da fonte)
    private static final int CHUNK = 1024 * 1024;
    private static final int NEAR = 2;          // conexão a até 2 MB do pedido: esperar é mais rápido que abrir outra
    private static final int IDLE_AHEAD = 6;    // sem ninguém lendo: só o começo, para já sair tocando
    private static final int IDLE_MIN = 2;      // …e só isto enquanto alguém precisa da internet para assistir
    private static final int COMFORT = 8;       // MB de folga: daí em diante sobra internet para o resto
    private static final int MAX_FETCHERS = 6;
    private static final int INDEX_PARTS = 4;   // conexões para o índice: há host que dá só 0,3 MB/s em cada uma
    private static final int INDEX_MAX = 32;    // MB
    private static final int INDEX_WAIT_MS = 45000;
    private static final int BOOST_MAX = 3;     // conexões para quem assiste, quando uma só não dá conta
    private static final int BOOST_STEP = 3;    // MB entre elas
    private static final int BOOST_AFTER_MS = 2500;
    private static final int MUTE_MIN_MS = 2000, MUTE_MAX_MS = 5000; // (o dobro do que o host costuma levar)
    // conexão calada: abre outra para o mesmo trecho e vale a que responder antes
    private static final int PROOF_MB = 12;     // começo do filme que precisa chegar sem queda para a fonte ser de confiança
    private static final int PROOF_MS = 2500;   // …ou este tempo sem cair (fonte lenta, mas firme)
    private static final int MAX_SOURCES = 4;
    private static final int TIMEOUT_MS = 20000;
    private static final int RETRIES = 5;
    private static final long KEEP_MS = 5 * 60 * 1000;

    private final Object lock = new Object();   // protege tudo abaixo
    private final Map<String, Source> sources = new LinkedHashMap<>();
    private final int maxChunks;                // MB na memória, somando as fontes (TV box tem pouca)
    private final int ahead;                    // MB lidos à frente de quem está assistindo
    private ServerSocket server;
    private boolean closed;

    private static final class Chunk {
        final byte[] buf;
        int have;
        int looked; // até onde checkPicture já olhou
        long at = now();
        Chunk(int len) { buf = new byte[len]; }
    }

    private static final class Reader { int n; }

    private static final class Source {
        String id, key, url, finalUrl, type = "video/mp4", error;
        final Map<String, String> headers = new LinkedHashMap<>();
        long size, lastAt = now(), errorAt;
        boolean ranged, opened, closed;
        boolean boost = true;   // o host aceita mais de uma conexão (até prova em contrário)
        boolean hls;            // lista de pedaços (m3u8): o hls.js do site toca, e nós buscamos por ele
        final Map<String, String> lists = new HashMap<>(); // listas HLS já lidas (as que não mudam)
        final Set<String> skip = new HashSet<>();          // formatos de vídeo que este WebView não mostra
        boolean unstable;       // derruba a conexão logo no começo: só serve se não houver outra
        boolean oneShot;        // o endereço final vale uma vez só: reusar é perder tempo
        long finalAt;
        long muteMs = MUTE_MAX_MS; // conexão calada por este tempo: abre outra no lugar
        long fedAt = now();     // última vez que uma conexão foi aberta para quem assiste
        volatile long received; // bytes que chegaram do host (sinal de vida para o site)
        JSONObject failure;
        final Set<String> waiting = new HashSet<>(); // pedidos do site esperando esta fonte abrir
        final Map<Integer, Chunk> chunks = new HashMap<>();
        final Set<Reader> readers = new HashSet<>();
        final Set<Fetcher> fetchers = new LinkedHashSet<>();
        volatile HttpURLConnection opening;
    }

    /** Falha definitiva (404, página no lugar do vídeo): não adianta tentar de outro jeito. */
    private static class DeadException extends IOException {
        DeadException(String m) { super(m); }
    }

    /** O arquivo está bom, mas este aparelho tocaria só o som. */
    private static final class NoPictureException extends DeadException {
        NoPictureException(String codec) { super("o vídeo está num formato que este aparelho não mostra (" + codec + ")"); }
    }

    SourceBridge() {
        int third = (int) (Runtime.getRuntime().maxMemory() / 3 / CHUNK);
        maxChunks = Math.max(24, Math.min(64, third));
        ahead = maxChunks * 6 / 10;
    }

    private static String tag(Source s) { return "[" + s.id.substring(0, 4) + "] "; }
    private static long now() { return android.os.SystemClock.elapsedRealtime(); }

    // ---------- abrir ----------
    /** Abre (ou reaproveita) uma fonte e responde {url} | {direct:true} | {err}. */
    void open(final String request, final String json, final Callback cb) {
        new Thread(() -> {
            JSONObject out = new JSONObject();
            try {
                Source s = source(new JSONObject(json));
                synchronized (lock) {
                    if (!s.opened) s.waiting.add(request);
                    while (!s.opened && !s.closed) lock.wait(1000);
                    s.waiting.remove(request);
                    s.lastAt = now();
                    if (s.failure != null) out = s.failure;
                    else if (s.closed) out.put("err", "cancelado");
                    else if (s.hls) out.put("url", "http://127.0.0.1:" + ensureServer() + "/hls/" + s.id + ".m3u8").put("hls", true);
                    else if (!s.ranged) out.put("direct", true); // HLS ou host sem saltos: endereço original
                    else out.put("url", "http://127.0.0.1:" + ensureServer() + "/src/" + s.id).put("size", s.size).put("unstable", s.unstable);
                }
            } catch (Exception e) {
                // Problema aqui dentro, não na fonte: o site usa o endereço original.
                try { out.put("direct", true); } catch (Exception ignored) { /* nunca */ }
            }
            cb.done(out);
        }, "fonte-abrir").start();
    }

    /** O site desistiu deste pedido (outra fonte ficou pronta antes): libera as conexões na hora. */
    void cancel(final String request) {
        synchronized (lock) {
            for (Source s : new ArrayList<>(sources.values())) {
                if (s.waiting.remove(request) && s.waiting.isEmpty() && !s.opened && s.readers.isEmpty()) close(s);
            }
        }
    }

    private Source source(JSONObject req) throws Exception {
        String url = req.getString("url");
        if (!url.startsWith("http://") && !url.startsWith("https://")) throw new IOException("só http(s)");
        Map<String, String> headers = new LinkedHashMap<>();
        JSONObject h = req.optJSONObject("headers");
        if (h != null) {
            for (Iterator<String> it = h.keys(); it.hasNext(); ) {
                String k = it.next();
                String v = h.optString(k);
                if (!k.matches("[A-Za-z0-9-]{1,60}") || v.length() > 4096 || v.indexOf('\n') >= 0 || v.indexOf('\r') >= 0) continue;
                if (k.matches("(?i)host|range|connection|content-length|transfer-encoding|accept-encoding")) continue;
                headers.put(k, v);
            }
        }
        String key = url + "\n" + headers;
        final Source s;
        synchronized (lock) {
            if (closed) throw new IOException("fechado");
            for (Source old : sources.values()) if (old.key.equals(key) && !old.closed) return old;
            s = new Source();
            s.key = key;
            s.url = url;
            s.headers.putAll(headers);
            org.json.JSONArray skip = req.optJSONArray("skip");
            for (int i = 0; skip != null && i < skip.length(); i++) s.skip.add(skip.optString(i));
            byte[] rnd = new byte[16];
            new SecureRandom().nextBytes(rnd);
            StringBuilder id = new StringBuilder();
            for (byte b : rnd) id.append(String.format(Locale.US, "%02x", b));
            s.id = id.toString();
            sources.put(s.id, s);
            // Fontes demais (ou esquecidas): fecha as que ninguém está lendo, da mais antiga para a mais nova.
            for (Source old : new ArrayList<>(sources.values())) {
                if (old == s || !old.opened || !old.readers.isEmpty()) continue;
                if (old.hls && now() - old.lastAt < KEEP_MS) continue; // não ocupa memória e pode estar tocando
                if (sources.size() > MAX_SOURCES || now() - old.lastAt > KEEP_MS) close(old);
            }
        }
        new Thread(() -> prepare(s), "fonte-inicio").start();
        return s;
    }

    private void prepare(Source s) {
        long t0 = now();
        JSONObject fail = null;
        try {
            HttpURLConnection c = request(s, 0, null);
            int code = c.getResponseCode();
            s.muteMs = Math.max(MUTE_MIN_MS, Math.min(MUTE_MAX_MS, 2 * (now() - t0)));
            String type = String.valueOf(c.getContentType()).toLowerCase(Locale.US);
            if (code < 200 || code > 299) { c.disconnect(); throw new DeadException("a fonte respondeu HTTP " + code); }
            if (type.contains("text/html") || type.contains("application/json")) { c.disconnect(); throw new DeadException("a fonte devolveu uma página, não um vídeo"); }
            Matcher m = Pattern.compile("/(\\d+)\\s*$").matcher(String.valueOf(c.getHeaderField("Content-Range")));
            long total = m.find() ? Long.parseLong(m.group(1)) : 0;
            boolean list = type.contains("mpegurl") || c.getURL().getPath().toLowerCase(Locale.US).endsWith(".m3u8");
            if (list) {
                checkHls(s, c);
            } else if (code != 206 || total <= 0) {
                c.disconnect();
                if (type.contains("mp2t")) throw new NoPictureException("MPEG-TS");
            } else {
                Fetcher f;
                synchronized (lock) {
                    s.size = total;
                    f = startFetcher(s, 0, c);
                    long min = Math.min(64 * 1024, total);
                    while (!s.closed && (s.chunks.get(0) == null || s.chunks.get(0).have < min)) {
                        if (s.error != null) throw new DeadException(s.error);
                        if (now() - t0 > 2 * TIMEOUT_MS) throw new DeadException("a fonte não está mandando o vídeo");
                        lock.wait(1000);
                    }
                    if (s.closed) return;
                    byte[] b = s.chunks.get(0).buf;
                    if (!new String(b, 0, 7, "ISO-8859-1").equals("#EXTM3U")) {
                        s.ranged = true;
                        boolean mp4 = new String(b, 4, 4, "ISO-8859-1").equals("ftyp");
                        boolean mkv = u32(b, 0) == 0x1a45dfa3L;
                        s.type = mp4 ? "video/mp4" : mkv ? "video/x-matroska" : type.startsWith("video/") ? type : "application/octet-stream";
                        checkPicture(s, 0, 0);
                        long index = mp4 ? mp4Index(b, s.chunks.get(0).have) : mkv ? mkvCues(b, s.chunks.get(0).have) : -1;
                        int n = (int) (index / CHUNK);
                        // Índice longe do começo: já busca, sem esperar o player pedir.
                        // Em partes ao mesmo tempo: num filme longo são ~8 MB, e o vídeo só começa com ele inteiro.
                        if (index > 0 && index < total && n > NEAR) {
                            int count = Math.min(INDEX_MAX, (int) ((total - 1) / CHUNK) - n + 1);
                            int step = (count + INDEX_PARTS - 1) / INDEX_PARTS;
                            for (int p = n; p < n + count; p += step) startFetcher(s, p, null).last = Math.min(p + step, n + count) - 1;
                            // Só conta como aberta com o índice aqui: na corrida entre fontes, ganha a que toca
                            // antes, e não a que respondeu antes e depois se arrasta.
                            for (int p = n; p < n + count && !s.closed && now() - t0 < INDEX_WAIT_MS; ) {
                                if (p == n) checkPicture(s, n, (int) (index % CHUNK)); // antes de baixar o índice todo
                                if (full(s, p)) { if (p > n) checkPicture(s, p, 0); p++; continue; }
                                if (s.error != null) throw new DeadException(s.error);
                                if (s.fetchers.isEmpty()) startFetcher(s, p, null).last = n + count - 1;
                                hedge(s);
                                lock.wait(500);
                            }
                            if (s.closed) return;
                        }
                        // Há host que responde na hora e corta toda conexão em 1–2 s: tocaria aos soluços.
                        long proof = now();
                        while (!s.closed && s.boost && !full(s, PROOF_MB - 1) && exists(s, PROOF_MB) && now() - proof < PROOF_MS) {
                            for (int i = 0; i < 4 && index < 0; i++) checkPicture(s, i, 0);
                            lock.wait(250);
                        }
                        if (s.closed) return;
                        s.unstable = !s.boost;
                    } else {
                        f.halt();
                    }
                }
            }
            Log.i(TAG, tag(s) + "aberta em " + (now() - t0) + " ms, " + (total / CHUNK) + " MB, ranged=" + s.ranged + " " + s.type + (s.unstable ? " INSTÁVEL" : ""));
        } catch (Throwable e) {
            Log.i(TAG, tag(s) + "não abriu em " + (now() - t0) + " ms: " + (e instanceof DeadException ? e.getMessage() : e.getClass().getSimpleName()));
            fail = new JSONObject();
            try {
                // Certificado que o Java recusa mas o WebView talvez aceite: deixa o <video> tentar direto.
                if (e instanceof SSLException || e instanceof OutOfMemoryError) fail.put("direct", true);
                else fail.put("noPicture", e instanceof NoPictureException).put("err", e instanceof DeadException ? e.getMessage() : "a fonte não respondeu");
            } catch (Exception ignored) { /* nunca */ }
        }
        synchronized (lock) {
            s.failure = fail;
            s.opened = true;
            s.fedAt = now();
            if (fail != null || !(s.ranged || s.hls)) {
                stopFetchers(s);
                sources.remove(s.id); // a próxima tentativa abre de novo
            }
            lock.notifyAll();
        }
    }

    /**
     * Formato da imagem, lido do pedaço n a partir de "from". HEVC tocaria só o som neste WebView, e
     * sem isto só dava para saber depois de baixar o índice e esperar o filme andar. (com o lock)
     */
    private void checkPicture(Source s, int n, int from) throws NoPictureException {
        Chunk c = s.chunks.get(n);
        if (c == null || s.skip.isEmpty()) return;
        int first = Math.min(from + 64 * 1024, c.buf.length);
        int to = c.have >= c.buf.length ? c.have : c.have >= first ? first : 0;
        if (to <= c.looked) return; // cada pedaço é olhado duas vezes: o começo e, depois, inteiro
        c.looked = to;
        String codec = videoCodec(c.buf, from, to);
        if (codec != null && s.skip.contains(codec)) throw new NoPictureException(codec.matches("hvc1|hev1") ? "HEVC" : codec);
    }

    private static String videoCodec(byte[] b, int from, int to) {
        for (int p = from; p + 20 < to; p++) {
            if (b[p] == 's' && b[p + 1] == 't' && b[p + 2] == 's' && b[p + 3] == 'd' && u32(b, p + 4) == 0) { // MP4
                String t = new String(b, p + 16, 4, StandardCharsets.ISO_8859_1);
                if (t.matches("avc[13]|hvc1|hev1|dvh1|dvhe|av01|vp09|mp4v")) return t;
            } else if (b[p] == 'V' && b[p + 1] == '_' && b[p + 2] >= 'A' && b[p + 2] <= 'Z') { // MKV
                String t = new String(b, p, 16, StandardCharsets.ISO_8859_1);
                if (t.startsWith("V_MPEGH/ISO/HEVC")) return "hvc1";
                if (t.startsWith("V_MPEG4/ISO/AVC")) return "avc1";
                if (t.startsWith("V_MPEG4/ISO/A")) return "mp4v";
                if (t.startsWith("V_AV1")) return "av01";
            }
        }
        return null;
    }

    // ---------- HLS (m3u8) ----------
    private static String text(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16 * 1024];
        for (int got; (got = in.read(buf)) > 0; ) {
            out.write(buf, 0, got);
            if (out.size() > 8 * CHUNK) throw new IOException("lista grande demais");
        }
        return out.toString("UTF-8");
    }

    /** Lê a lista (e a da maior qualidade, se houver várias): só abre se tiver mesmo pedaços de vídeo. */
    private void checkHls(Source s, HttpURLConnection c) throws IOException {
        String base = c.getURL().toString();
        String body = text(c.getInputStream());
        c.disconnect();
        if (!body.trim().startsWith("#EXTM3U")) throw new DeadException("a fonte devolveu uma lista vazia");
        s.lists.put(s.url, rewrite(s, body, base));
        String best = null;
        long rate = -1;
        String[] lines = body.split("\\r?\\n");
        for (int i = 0; i < lines.length; i++) {
            if (!lines[i].startsWith("#EXT-X-STREAM-INF")) continue;
            Matcher m = Pattern.compile("[:,]BANDWIDTH=(\\d+)").matcher(lines[i]);
            long r = m.find() ? Long.parseLong(m.group(1)) : 0;
            int u = i + 1;
            while (u < lines.length && (lines[u].isEmpty() || lines[u].startsWith("#"))) u++;
            if (u < lines.length && r > rate) { rate = r; best = new URL(new URL(base), lines[u].trim()).toString(); }
        }
        if (best != null) {
            HttpURLConnection v = follow(s, best, -1, null);
            if (v.getResponseCode() / 100 != 2) { v.disconnect(); throw new DeadException("a fonte respondeu HTTP " + v.getResponseCode()); }
            String from = v.getURL().toString();
            body = text(v.getInputStream());
            v.disconnect();
            if (body.contains("#EXT-X-ENDLIST")) s.lists.put(best, rewrite(s, body, from));
        }
        if (!body.contains("#EXTINF")) throw new DeadException("a fonte devolveu uma lista vazia");
        s.hls = true;
        s.type = "HLS";
    }

    /** Endereços da lista passam a apontar para cá (o host não deixa outro site ler direto). */
    private String rewrite(Source s, String body, String base) throws IOException {
        URL from = new URL(base);
        StringBuilder out = new StringBuilder(body.length() * 2);
        Pattern attr = Pattern.compile("URI=\"([^\"]+)\"");
        for (String l : body.split("\\r?\\n")) {
            if (l.startsWith("#")) {
                Matcher m = attr.matcher(l);
                if (m.find() && !m.group(1).startsWith("data:")) l = l.substring(0, m.start(1)) + local(s, new URL(from, m.group(1))) + l.substring(m.end(1));
            } else if (!l.trim().isEmpty()) l = local(s, new URL(from, l.trim()));
            out.append(l).append('\n');
        }
        return out.toString();
    }

    private static String local(Source s, URL u) throws IOException {
        return "/hls/" + s.id + "?u=" + URLEncoder.encode(u.toString(), "UTF-8");
    }

    /** Pedido do hls.js: uma lista (reescrita) ou um pedaço do vídeo (repassado enquanto chega). */
    private void serveHls(OutputStream out, String path, String range) throws IOException {
        Matcher m = Pattern.compile("/hls/([0-9a-f]{32})(?:\\.m3u8|\\?u=(.+))").matcher(path);
        Source s;
        synchronized (lock) {
            s = m.matches() ? sources.get(m.group(1)) : null;
            if (s != null) s.lastAt = now();
        }
        if (s == null || !s.hls) { head(out, "404 Not Found", "Content-Length: 0", CORS); return; }
        String url = m.group(2) == null ? s.url : URLDecoder.decode(m.group(2), "UTF-8");
        String list;
        synchronized (lock) { list = s.lists.get(url); }
        if (list == null) {
            HttpURLConnection c = null;
            try {
                for (int i = 0; ; i++) {
                    try {
                        c = follow(s, url, -1, null, range);
                        if (c.getResponseCode() < 500 || i > 0) break;
                    } catch (IOException e) {
                        if (i > 0) { head(out, "502 Bad Gateway", "Content-Length: 0", CORS); return; }
                    }
                    if (c != null) c.disconnect();
                }
                int code = c.getResponseCode();
                if (code / 100 != 2) { head(out, code + " Erro", "Content-Length: 0", CORS); return; }
                String type = String.valueOf(c.getContentType()).toLowerCase(Locale.US);
                if (type.contains("mpegurl") || c.getURL().getPath().toLowerCase(Locale.US).endsWith(".m3u8")) {
                    String body = text(c.getInputStream());
                    list = rewrite(s, body, c.getURL().toString());
                    if (body.contains("#EXT-X-ENDLIST")) synchronized (lock) { s.lists.put(url, list); }
                } else {
                    String len = c.getHeaderField("Content-Length");
                    String part = c.getHeaderField("Content-Range");
                    head(out, code == 206 ? "206 Partial Content" : "200 OK", "Content-Type: video/mp2t", CORS, "Cache-Control: no-store",
                            len == null ? "X-VPlus: 1" : "Content-Length: " + len, part == null ? "X-VPlus: 1" : "Content-Range: " + part);
                    InputStream in = c.getInputStream();
                    byte[] buf = new byte[32 * 1024];
                    for (int got; (got = in.read(buf)) > 0; ) {
                        out.write(buf, 0, got);
                        s.received += got;
                    }
                    out.flush();
                    return;
                }
            } finally {
                if (c != null) c.disconnect();
            }
        }
        byte[] b = list.getBytes(StandardCharsets.UTF_8);
        s.received += b.length;
        head(out, "200 OK", "Content-Type: application/vnd.apple.mpegurl", CORS, "Cache-Control: no-store", "Content-Length: " + b.length);
        out.write(b);
        out.flush();
    }

    private static long u32(byte[] b, int p) {
        return ((b[p] & 0xffL) << 24) | ((b[p + 1] & 0xffL) << 16) | ((b[p + 2] & 0xffL) << 8) | (b[p + 3] & 0xffL);
    }

    /** MP4 com o índice (moov) depois do vídeo: onde ele começa, ou -1 se já está no começo. */
    private static long mp4Index(byte[] b, int have) {
        long pos = 0;
        for (int i = 0; i < 8 && pos + 16 <= have; i++) {
            int p = (int) pos;
            long size = u32(b, p);
            if (size == 1) size = (u32(b, p + 8) << 32) | u32(b, p + 12);
            if (b[p + 4] == 'm' && b[p + 5] == 'o' && b[p + 6] == 'o' && b[p + 7] == 'v') return -1;
            if (size < 8) return -1;
            pos += size;
            if (b[p + 4] == 'm' && b[p + 5] == 'd' && b[p + 6] == 'a' && b[p + 7] == 't') return pos;
        }
        return -1;
    }

    /** MKV: posição do índice (Cues), lida do SeekHead no começo do arquivo; -1 se não achar. */
    private static long mkvCues(byte[] b, int have) {
        int end = Math.min(have, 64 * 1024) - 16;
        int segment = -1;
        for (int p = 0; p < end; p++) {
            if (segment < 0) {
                if (u32(b, p) == 0x18538067L) { // Segment: as posições contam a partir do conteúdo dele
                    int len = Integer.numberOfLeadingZeros(b[p + 4] & 0xff) - 24 + 1;
                    segment = p + 4 + len;
                }
                continue;
            }
            // SeekID (53AB 84) = Cues (1C53BB6B), seguido de SeekPosition (53AC, tamanho 1–8)
            if ((b[p] & 0xff) == 0x53 && (b[p + 1] & 0xff) == 0xab && (b[p + 2] & 0xff) == 0x84 && u32(b, p + 3) == 0x1c53bb6bL
                    && (b[p + 7] & 0xff) == 0x53 && (b[p + 8] & 0xff) == 0xac) {
                int len = b[p + 9] & 0x7f;
                if (len < 1 || len > 8 || p + 10 + len > have) return -1;
                long v = 0;
                for (int i = 0; i < len; i++) v = (v << 8) | (b[p + 10 + i] & 0xff);
                return segment + v;
            }
        }
        return -1;
    }

    // ---------- ler do host ----------
    /** GET com Range. Usa o endereço final já conhecido (pula o redirecionamento, que também demora). */
    private HttpURLConnection request(Source s, long start, Fetcher f) throws IOException {
        String known = s.finalUrl;
        if (known != null && !known.equals(s.url)) {
            try {
                HttpURLConnection c = follow(s, known, start, f);
                if (c.getResponseCode() == 206) return c;
                c.disconnect();
                if (now() - s.finalAt < 60000) s.oneShot = true;
            } catch (IOException e) {
                Log.i(TAG, tag(s) + "endereço final falhou: " + e);
                if (s.closed || (f != null && f.stop)) throw e;
            }
            s.finalUrl = null; // endereço temporário venceu: volta ao original
        }
        HttpURLConnection c = follow(s, s.url, start, f);
        if (c.getResponseCode() / 100 == 2 && !s.oneShot) { s.finalUrl = c.getURL().toString(); s.finalAt = now(); }
        return c;
    }

    /** Segue redirecionamentos à mão: o HttpURLConnection não passa de http para https. */
    private HttpURLConnection follow(Source s, String url, long start, Fetcher f) throws IOException {
        return follow(s, url, start, f, "");
    }

    /** start < 0: sem Range (ou com o que o player pediu). */
    private HttpURLConnection follow(Source s, String url, long start, Fetcher f, String range) throws IOException {
        URL u = new URL(url);
        String host = u.getHost();
        for (int i = 0; i < 8; i++) {
            HttpURLConnection c = (HttpURLConnection) u.openConnection();
            if (f != null) f.conn = c; else if (!s.opened) s.opening = c;
            if (s.closed || (f != null && f.stop)) throw new IOException("cancelado");
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(10000);
            c.setReadTimeout(TIMEOUT_MS);
            c.setUseCaches(false);
            for (Map.Entry<String, String> h : s.headers.entrySet()) {
                boolean secret = h.getKey().equalsIgnoreCase("authorization") || h.getKey().equalsIgnoreCase("cookie");
                if (!secret || host.equalsIgnoreCase(u.getHost())) c.setRequestProperty(h.getKey(), h.getValue());
            }
            if (start >= 0) range = "bytes=" + start + "-";
            if (!range.isEmpty()) c.setRequestProperty("Range", range);
            c.setRequestProperty("Accept-Encoding", "identity");
            int code = c.getResponseCode();
            String to = c.getHeaderField("Location");
            if (code < 300 || code > 399 || to == null) return c;
            c.disconnect();
            u = new URL(u, to);
            if (!u.getProtocol().equals("http") && !u.getProtocol().equals("https")) throw new DeadException("redirecionamento inválido");
        }
        throw new DeadException("redirecionamentos demais");
    }

    private static int chunkLen(Source s, int n) { return (int) Math.min(CHUNK, s.size - (long) n * CHUNK); }
    private static boolean exists(Source s, int n) { return (long) n * CHUNK < s.size; }
    private static boolean full(Source s, int n) {
        Chunk c = s.chunks.get(n);
        return c != null && c.have >= chunkLen(s, n);
    }

    private final class Fetcher extends Thread {
        final Source s;
        final int first;
        int n;
        int last = Integer.MAX_VALUE; // parte do índice: vai até aqui, com ou sem alguém lendo
        boolean doubled;      // já tem outra conexão no lugar desta
        long aliveAt = now(); // último sinal desta conexão
        volatile boolean stop;
        volatile HttpURLConnection conn;

        Fetcher(Source s, int n, HttpURLConnection c) {
            super("fonte-" + n);
            this.s = s;
            this.n = first = n;
            conn = c;
            ready = ready0 = c != null;
        }

        private boolean ready0;
        private boolean ready; // a primeira conexão já veio aberta de prepare()

        void halt() {
            stop = true;
            final HttpURLConnection c = conn;
            // Fechar conexão TLS mexe na rede: nunca na thread de quem chamou.
            if (c != null) new Thread(() -> { try { c.disconnect(); } catch (RuntimeException ignored) { /* já fechada */ } }).start();
        }

        @Override
        public void run() {
            try {
                loop();
            } catch (Throwable e) { // inclusive falta de memória: a leitura para, o app não cai
                synchronized (lock) { s.error = "erro na leitura"; s.errorAt = now(); }
            } finally {
                synchronized (lock) { s.fetchers.remove(this); lock.notifyAll(); Log.i(TAG, tag(s) + "conexão fechada: MB " + first + " a " + n); }
                HttpURLConnection c = conn;
                if (c != null) c.disconnect();
            }
        }

        private boolean wanted() { // com o lock
            if (last != Integer.MAX_VALUE) return true;
            boolean behind = false;
            for (Reader r : s.readers) {
                if (r.n - n > NEAR) continue; // logo atrás do pedido também vale: keepFed conta com ela
                behind = true;
                if (n - r.n < ahead) return true;
            }
            if (behind) return false;
            int got = n - first;
            if (!s.opened) return got < PROOF_MB; // ainda conferindo se a fonte é firme
            return got < IDLE_MIN || (got < IDLE_AHEAD && !someoneHungry());
        }

        private void loop() throws InterruptedException {
            int attempts = 0;
            byte[] buf = new byte[64 * 1024];
            while (true) {
                long start;
                synchronized (lock) {
                    if (stop || s.closed || !exists(s, n) || full(s, n)) return;
                    Chunk c = s.chunks.get(n);
                    start = (long) n * CHUNK + (c == null ? 0 : c.have);
                }
                try {
                    long t0 = now();
                    if (!ready) conn = request(s, start, this);
                    ready = false;
                    if (conn.getResponseCode() != 206) throw new IOException("HTTP " + conn.getResponseCode());
                    if (!ready0) Log.i(TAG, tag(s) + "conexão no MB " + n + " respondeu em " + (now() - t0) + " ms");
                    ready0 = false;
                    InputStream in = conn.getInputStream();
                    int got;
                    while ((got = in.read(buf)) > 0) {
                        attempts = 0;
                        synchronized (lock) {
                            if (stop || s.closed) return;
                            store(buf, got, start);
                            start += got;
                            s.received += got;
                            aliveAt = now();
                            s.error = null;
                            evict();
                            lock.notifyAll();
                            long idle = now();
                            while (!stop && !s.closed && !wanted()) {
                                // Ninguém lendo: não segura a conexão (há host que derruba quem abre muitas).
                                if (now() - idle > (s.readers.isEmpty() ? 3000 : 60000)) stop = true;
                                else lock.wait(1000);
                            }
                            aliveAt = now();
                            if (stop || s.closed) return;
                        }
                    }
                } catch (IOException | RuntimeException e) {
                    if (stop || s.closed) return;
                    s.boost = false; // pode ser o host recusando conexões a mais
                    Log.i(TAG, tag(s) + "caiu no MB " + n + " (começou no " + first + "): " + e);
                    if (++attempts >= RETRIES) {
                        synchronized (lock) { s.error = "a fonte parou de responder"; s.errorAt = now(); }
                        Log.i(TAG, "fonte caiu: " + e.getClass().getSimpleName());
                        return;
                    }
                    Thread.sleep(300L * attempts);
                }
                HttpURLConnection old = conn;
                if (old != null) old.disconnect();
            }
        }

        private void store(byte[] buf, int len, long at) { // com o lock
            int off = 0;
            while (off < len && exists(s, n)) {
                Chunk c = s.chunks.get(n);
                if (c == null) s.chunks.put(n, c = new Chunk(chunkLen(s, n)));
                // Outra conexão já passou por aqui: esta não tem mais o que fazer (gravar embaralharia o vídeo).
                if ((long) n * CHUNK + c.have != at + off) { stop = true; return; }
                int part = Math.min(len - off, c.buf.length - c.have);
                System.arraycopy(buf, off, c.buf, c.have, part);
                c.have += part;
                off += part;
                if (c.have < c.buf.length) continue;
                c.at = now();
                n++;
                if (n > last || full(s, n)) { stop = true; return; } // daqui em diante já está na memória
            }
        }
    }

    private Fetcher startFetcher(Source s, int n, HttpURLConnection c) { // com o lock
        if (s.fetchers.size() >= MAX_FETCHERS) {
            // Conexões demais: fecha a que ninguém está esperando (ou a mais antiga).
            Fetcher drop = null;
            for (Fetcher f : s.fetchers) {
                boolean used = false;
                for (Reader r : s.readers) if (r.n <= f.n && f.n - r.n <= ahead) used = true;
                if (!used) { drop = f; break; }
            }
            if (drop == null) drop = s.fetchers.iterator().next();
            s.fetchers.remove(drop);
            drop.halt();
        }
        Fetcher f = new Fetcher(s, n, c);
        s.fetchers.add(f);
        f.start();
        return f;
    }

    /** Alguém assistindo com pouca folga: a internet é toda dele. (com o lock) */
    private boolean someoneHungry() {
        for (Source s : sources.values()) {
            for (Reader r : s.readers) {
                int n = r.n;
                while (n - r.n < COMFORT && exists(s, n) && full(s, n)) n++;
                if (n - r.n < COMFORT && exists(s, n)) return true;
            }
        }
        return false;
    }

    /** Memória no limite: descarta os pedaços mais antigos que ninguém está usando. (com o lock) */
    private void evict() {
        int total = 0;
        for (Source s : sources.values()) total += s.chunks.size();
        while (total > maxChunks) {
            Source from = null;
            int which = -1;
            long oldest = Long.MAX_VALUE;
            for (Source s : sources.values()) {
                for (Map.Entry<Integer, Chunk> e : s.chunks.entrySet()) {
                    if (e.getValue().at >= oldest || inUse(s, e.getKey())) continue;
                    oldest = e.getValue().at;
                    from = s;
                    which = e.getKey();
                }
            }
            if (from == null) return;
            from.chunks.remove(which);
            total--;
        }
    }

    private boolean inUse(Source s, int n) {
        for (Reader r : s.readers) if (n >= r.n - 1 && n <= r.n + ahead) return true;
        for (Fetcher f : s.fetchers) if (f.n == n) return true;
        return false;
    }

    private void stopFetchers(Source s) { // com o lock
        for (Fetcher f : new ArrayList<>(s.fetchers)) f.halt();
        s.fetchers.clear();
    }

    private void close(Source s) { // com o lock
        s.closed = true;
        stopFetchers(s);
        s.chunks.clear();
        sources.remove(s.id);
        final HttpURLConnection c = s.opening;
        if (!s.opened && c != null) new Thread(() -> { try { c.disconnect(); } catch (RuntimeException ignored) { /* já fechada */ } }).start();
        lock.notifyAll();
    }

    /** App fechando. */
    void shutdown() {
        synchronized (lock) {
            closed = true;
            List<Source> all = new ArrayList<>(sources.values());
            for (Source s : all) close(s);
            try { if (server != null) server.close(); } catch (IOException ignored) { /* já fechado */ }
        }
    }

    // ---------- entregar ao <video> ----------
    private int ensureServer() throws IOException { // com o lock
        if (server == null || server.isClosed()) {
            final ServerSocket ss = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
            server = ss;
            new Thread(() -> {
                try {
                    while (true) {
                        final Socket c = ss.accept();
                        new Thread(() -> serve(c), "fonte-player").start();
                    }
                } catch (IOException e) {
                    try { ss.close(); } catch (IOException ignored) { /* já fechado */ }
                }
            }, "fonte-servidor").start();
        }
        return server.getLocalPort();
    }

    private static String line(InputStream in) throws IOException {
        StringBuilder b = new StringBuilder();
        for (int ch; (ch = in.read()) >= 0 && ch != '\n'; ) {
            if (ch != '\r') b.append((char) ch);
            if (b.length() > 8192) throw new IOException("pedido grande demais");
        }
        return b.toString();
    }

    private void serve(Socket sock) {
        Source s = null;
        Reader reader = null;
        try {
            sock.setSoTimeout(10000);
            InputStream in = sock.getInputStream();
            String[] req = line(in).split(" ");
            String range = "";
            for (String h; !(h = line(in)).isEmpty(); ) {
                if (h.regionMatches(true, 0, "range:", 0, 6)) range = h.substring(6).trim();
            }
            OutputStream out = new BufferedOutputStream(sock.getOutputStream(), 64 * 1024);
            if (req.length > 1 && req[0].equals("GET") && req[1].startsWith("/hls/")) {
                sock.setTcpNoDelay(true);
                serveHls(out, req[1], range);
                return;
            }
            boolean ok = req.length > 1 && (req[0].equals("GET") || req[0].equals("HEAD")) && req[1].startsWith("/src/");
            synchronized (lock) {
                s = ok ? sources.get(req[1].substring(5)) : null;
                if (s != null) s.lastAt = now();
            }
            if (s == null || !s.ranged) {
                head(out, "404 Not Found", "Content-Length: 0");
                return;
            }
            long start = 0;
            long end = s.size - 1;
            Matcher m = Pattern.compile("bytes=(\\d*)-(\\d*)").matcher(range);
            boolean partial = m.matches() && range.length() > 7;
            if (partial) {
                if (m.group(1).isEmpty()) start = Math.max(0, s.size - Long.parseLong(m.group(2)));
                else {
                    start = Long.parseLong(m.group(1));
                    if (!m.group(2).isEmpty()) end = Math.min(end, Long.parseLong(m.group(2)));
                }
            }
            if (start > end) {
                head(out, "416 Range Not Satisfiable", "Content-Length: 0", "Content-Range: bytes */" + s.size);
                return;
            }
            head(out, partial ? "206 Partial Content" : "200 OK", "Content-Type: " + s.type, "Accept-Ranges: bytes",
                    "Content-Length: " + (end - start + 1), "Cache-Control: no-store",
                    partial ? "Content-Range: bytes " + start + "-" + end + "/" + s.size : "X-VPlus: 1");
            Log.i(TAG, tag(s) + "player pede do MB " + start / CHUNK + (end < s.size - 1 ? " ao " + end / CHUNK : ""));
            if (req[0].equals("HEAD")) return;

            sock.setSoTimeout(1); // daqui em diante só serve para perceber que o player fechou
            reader = new Reader();
            reader.n = (int) (start / CHUNK);
            synchronized (lock) { s.readers.add(reader); lock.notifyAll(); }
            long pos = start;
            long checkedAt = now();
            while (pos <= end) {
                int n = (int) (pos / CHUNK);
                int from = (int) (pos - (long) n * CHUNK);
                Chunk c;
                int have = 0;
                synchronized (lock) {
                    if (s.closed) return;
                    if (reader.n != n) { reader.n = n; lock.notifyAll(); }
                    keepFed(s, reader);
                    c = s.chunks.get(n);
                    if (c != null) have = c.have;
                    if (have <= from) {
                        if (s.error != null && now() - s.errorAt < 3000) return; // o player vê a queda e reage
                        lock.wait(500);
                    } else c.at = now();
                }
                if (have <= from) {
                    out.flush();
                    if (now() - checkedAt > 500) {
                        checkedAt = now();
                        try { if (in.read() < 0) return; } catch (SocketTimeoutException alive) { /* continua aberto */ }
                    }
                    continue;
                }
                int len = (int) Math.min(have - from, end - pos + 1);
                out.write(c.buf, from, len);
                pos += len;
            }
            out.flush();
        } catch (Exception e) {
            if (s != null && reader != null) Log.i(TAG, tag(s) + "player largou no MB " + reader.n);
        } finally {
            synchronized (lock) {
                if (s != null && reader != null) { s.readers.remove(reader); s.lastAt = now(); lock.notifyAll(); }
            }
            try { sock.close(); } catch (IOException ignored) { /* já fechado */ }
        }
    }

    /** Parte do índice com a conexão calada: abre outra no mesmo ponto, vale a que responder antes. (com o lock) */
    private void hedge(Source s) {
        for (Fetcher f : new ArrayList<>(s.fetchers)) {
            if (f.last == Integer.MAX_VALUE || f.stop || f.doubled || now() - f.aliveAt < s.muteMs || full(s, f.n)) continue;
            f.doubled = true;
            startFetcher(s, f.n, null).last = f.last;
        }
    }

    /**
     * Garante uma conexão buscando o primeiro pedaço que falta à frente de quem assiste. Também
     * depois de uma pausa longa: reabre com folga, em vez de só quando o filme já parou. (com o lock)
     */
    private void keepFed(Source s, Reader r) {
        hedge(s);
        int n = r.n;
        while (exists(s, n) && full(s, n) && n - r.n < ahead) n++;
        if (!exists(s, n) || n - r.n > ahead / 2) return;
        if (n == r.n && s.error != null && now() - s.errorAt < 3000) return;
        boolean covered = false;
        int active = 0;
        int far = n;
        int last = Integer.MAX_VALUE;
        for (Fetcher f : s.fetchers) {
            if (f.stop || f.n > r.n + ahead || f.n < n - NEAR) continue;
            active++;
            far = Math.max(far, f.n);
            if (f.n > n) continue;
            if (f.last != Integer.MAX_VALUE) last = f.last;
            if (now() - f.aliveAt < s.muteMs) covered = true;
        }
        if (!covered) {
            s.fedAt = now();
            startFetcher(s, n, null).last = last;
            return;
        }
        if (last != Integer.MAX_VALUE) return; // lendo o índice: já está em partes
        // Pouca folga e a conexão não dá conta: mais uma, uns MB adiante. As duas se encontram sozinhas.
        if (!s.boost || active >= BOOST_MAX || n - r.n >= COMFORT || now() - s.fedAt < BOOST_AFTER_MS) return;
        int p = far + BOOST_STEP;
        while (exists(s, p) && s.chunks.containsKey(p)) p++;
        if (!exists(s, p) || p > r.n + ahead) return;
        s.fedAt = now();
        startFetcher(s, p, null);
    }

    /** Bytes já recebidos do host pela fonte com este endereço local (-1 se não for daqui). */
    long received(String url) {
        String id = url == null ? "" : url.substring(url.lastIndexOf('/') + 1).replace(".m3u8", "");
        synchronized (lock) {
            Source s = sources.get(id);
            return s == null ? -1 : s.received;
        }
    }

    private static void head(OutputStream out, String status, String... headers) throws IOException {
        StringBuilder b = new StringBuilder("HTTP/1.1 ").append(status).append("\r\n");
        for (String h : headers) b.append(h).append("\r\n");
        out.write(b.append("Connection: close\r\n\r\n").toString().getBytes("ISO-8859-1"));
        out.flush();
    }
}
