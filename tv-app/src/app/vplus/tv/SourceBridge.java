package app.vplus.tv;

import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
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
    private static final int CHUNK = 1024 * 1024;
    private static final int NEAR = 6;          // conexão a até 6 MB do pedido: esperar é mais rápido que abrir outra
    private static final int IDLE_AHEAD = 6;    // sem ninguém lendo: só o começo, para já sair tocando
    private static final int IDLE_MIN = 2;      // …e só isto enquanto alguém precisa da internet para assistir
    private static final int COMFORT = 8;       // MB de folga: daí em diante sobra internet para o resto
    private static final int MAX_FETCHERS = 3;
    private static final int MAX_SOURCES = 3;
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
        long at = now();
        Chunk(int len) { buf = new byte[len]; }
    }

    private static final class Reader { int n; }

    private static final class Source {
        String id, key, url, finalUrl, type = "video/mp4", error;
        final Map<String, String> headers = new LinkedHashMap<>();
        long size, lastAt = now(), errorAt;
        boolean ranged, opened, closed;
        JSONObject failure;
        final Map<Integer, Chunk> chunks = new HashMap<>();
        final Set<Reader> readers = new HashSet<>();
        final Set<Fetcher> fetchers = new LinkedHashSet<>();
        volatile HttpURLConnection opening;
    }

    /** Falha definitiva (404, página no lugar do vídeo): não adianta tentar de outro jeito. */
    private static final class DeadException extends IOException {
        DeadException(String m) { super(m); }
    }

    SourceBridge() {
        int third = (int) (Runtime.getRuntime().maxMemory() / 3 / CHUNK);
        maxChunks = Math.max(24, Math.min(64, third));
        ahead = maxChunks * 6 / 10;
    }

    private static long now() { return android.os.SystemClock.elapsedRealtime(); }

    // ---------- abrir ----------
    /** Abre (ou reaproveita) uma fonte e responde {url} | {direct:true} | {err}. */
    void open(final String json, final Callback cb) {
        new Thread(() -> {
            JSONObject out = new JSONObject();
            try {
                Source s = source(new JSONObject(json));
                synchronized (lock) {
                    while (!s.opened && !s.closed) lock.wait(1000);
                    s.lastAt = now();
                    if (s.failure != null) out = s.failure;
                    else if (s.closed) out.put("err", "cancelado");
                    else if (!s.ranged) out.put("direct", true); // HLS ou host sem saltos: endereço original
                    else out.put("url", "http://127.0.0.1:" + ensureServer() + "/src/" + s.id).put("size", s.size);
                }
            } catch (Exception e) {
                // Problema aqui dentro, não na fonte: o site usa o endereço original.
                try { out.put("direct", true); } catch (Exception ignored) { /* nunca */ }
            }
            cb.done(out);
        }, "fonte-abrir").start();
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
            byte[] rnd = new byte[16];
            new SecureRandom().nextBytes(rnd);
            StringBuilder id = new StringBuilder();
            for (byte b : rnd) id.append(String.format(Locale.US, "%02x", b));
            s.id = id.toString();
            sources.put(s.id, s);
            // Fontes demais (ou esquecidas): fecha as que ninguém está lendo, da mais antiga para a mais nova.
            for (Source old : new ArrayList<>(sources.values())) {
                if (old == s || !old.opened || !old.readers.isEmpty()) continue;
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
            String type = String.valueOf(c.getContentType()).toLowerCase(Locale.US);
            if (code < 200 || code > 299) { c.disconnect(); throw new DeadException("a fonte respondeu HTTP " + code); }
            if (type.contains("text/html") || type.contains("application/json")) { c.disconnect(); throw new DeadException("a fonte devolveu uma página, não um vídeo"); }
            Matcher m = Pattern.compile("/(\\d+)\\s*$").matcher(String.valueOf(c.getHeaderField("Content-Range")));
            long total = m.find() ? Long.parseLong(m.group(1)) : 0;
            if (code != 206 || total <= 0 || type.contains("mpegurl")) {
                c.disconnect();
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
                        long index = mp4 ? mp4Index(b, s.chunks.get(0).have) : mkv ? mkvCues(b, s.chunks.get(0).have) : -1;
                        int n = (int) (index / CHUNK);
                        // Índice longe do começo: já busca, sem esperar o player pedir.
                        if (index > 0 && index < total && n > NEAR && !s.chunks.containsKey(n)) startFetcher(s, n, null);
                    } else {
                        f.halt();
                    }
                }
            }
            Log.i(TAG, "aberta em " + (now() - t0) + " ms, " + (total / CHUNK) + " MB, ranged=" + s.ranged + " " + s.type);
        } catch (Throwable e) {
            Log.i(TAG, "não abriu em " + (now() - t0) + " ms: " + e.getClass().getSimpleName());
            fail = new JSONObject();
            try {
                // Certificado que o Java recusa mas o WebView talvez aceite: deixa o <video> tentar direto.
                if (e instanceof SSLException || e instanceof OutOfMemoryError) fail.put("direct", true);
                else fail.put("err", e instanceof DeadException ? e.getMessage() : "a fonte não respondeu");
            } catch (Exception ignored) { /* nunca */ }
        }
        synchronized (lock) {
            s.failure = fail;
            s.opened = true;
            if (fail != null || !s.ranged) {
                stopFetchers(s);
                sources.remove(s.id); // a próxima tentativa abre de novo
            }
            lock.notifyAll();
        }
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
            } catch (IOException e) {
                if (s.closed || (f != null && f.stop)) throw e;
            }
            s.finalUrl = null; // endereço temporário venceu: volta ao original
        }
        HttpURLConnection c = follow(s, s.url, start, f);
        if (c.getResponseCode() / 100 == 2) s.finalUrl = c.getURL().toString();
        return c;
    }

    /** Segue redirecionamentos à mão: o HttpURLConnection não passa de http para https. */
    private HttpURLConnection follow(Source s, String url, long start, Fetcher f) throws IOException {
        URL u = new URL(url);
        String host = u.getHost();
        for (int i = 0; i < 8; i++) {
            HttpURLConnection c = (HttpURLConnection) u.openConnection();
            if (f != null) f.conn = c; else s.opening = c;
            if (s.closed || (f != null && f.stop)) throw new IOException("cancelado");
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(10000);
            c.setReadTimeout(TIMEOUT_MS);
            c.setUseCaches(false);
            for (Map.Entry<String, String> h : s.headers.entrySet()) {
                boolean secret = h.getKey().equalsIgnoreCase("authorization") || h.getKey().equalsIgnoreCase("cookie");
                if (!secret || host.equalsIgnoreCase(u.getHost())) c.setRequestProperty(h.getKey(), h.getValue());
            }
            c.setRequestProperty("Range", "bytes=" + start + "-");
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
        volatile boolean stop;
        volatile HttpURLConnection conn;

        Fetcher(Source s, int n, HttpURLConnection c) {
            super("fonte-" + n);
            this.s = s;
            this.n = first = n;
            conn = c;
            ready = c != null;
        }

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
                synchronized (lock) { s.fetchers.remove(this); lock.notifyAll(); }
                HttpURLConnection c = conn;
                if (c != null) c.disconnect();
            }
        }

        private boolean wanted() { // com o lock
            boolean behind = false;
            for (Reader r : s.readers) {
                if (r.n > n) continue;
                behind = true;
                if (n - r.n < ahead) return true;
            }
            if (behind) return false;
            int got = n - first;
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
                    if (!ready) conn = request(s, start, this);
                    ready = false;
                    if (conn.getResponseCode() != 206) throw new IOException("HTTP " + conn.getResponseCode());
                    InputStream in = conn.getInputStream();
                    int got;
                    while ((got = in.read(buf)) > 0) {
                        attempts = 0;
                        synchronized (lock) {
                            if (stop || s.closed) return;
                            store(buf, got, start);
                            start += got;
                            s.error = null;
                            evict();
                            lock.notifyAll();
                            long idle = now();
                            while (!stop && !s.closed && !wanted()) {
                                if (now() - idle > 60000) stop = true;
                                else lock.wait(1000);
                            }
                            if (stop || s.closed) return;
                        }
                    }
                } catch (IOException | RuntimeException e) {
                    if (stop || s.closed) return;
                    Log.i(TAG, "reconectando no MB " + n + ": " + e);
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
                if (full(s, n)) { stop = true; return; } // daqui em diante já está na memória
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
            // O player fechou esta conexão (salto, troca de fonte): normal.
        } finally {
            synchronized (lock) {
                if (s != null && reader != null) { s.readers.remove(reader); s.lastAt = now(); lock.notifyAll(); }
            }
            try { sock.close(); } catch (IOException ignored) { /* já fechado */ }
        }
    }

    /**
     * Garante uma conexão buscando o primeiro pedaço que falta à frente de quem assiste. Também
     * depois de uma pausa longa: reabre com folga, em vez de só quando o filme já parou. (com o lock)
     */
    private void keepFed(Source s, Reader r) {
        int n = r.n;
        while (exists(s, n) && full(s, n) && n - r.n < ahead) n++;
        if (!exists(s, n) || n - r.n > ahead / 2) return;
        if (n == r.n && s.error != null && now() - s.errorAt < 3000) return;
        for (Fetcher f : s.fetchers) if (!f.stop && f.n <= n && n - f.n <= NEAR) return;
        startFetcher(s, n, null);
    }

    private static void head(OutputStream out, String status, String... headers) throws IOException {
        StringBuilder b = new StringBuilder("HTTP/1.1 ").append(status).append("\r\n");
        for (String h : headers) b.append(h).append("\r\n");
        out.write(b.append("Connection: close\r\n\r\n").toString().getBytes("ISO-8859-1"));
        out.flush();
    }
}
