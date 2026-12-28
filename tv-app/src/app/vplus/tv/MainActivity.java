package app.vplus.tv;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.HashSet;

/**
 * V+ TV: o site do V+ em tela cheia, feito para o controle remoto da TV box.
 *
 * O site é quem desenha tudo (e se atualiza sozinho a cada deploy). Aqui ficam só
 * as coisas que um navegador não faz numa TV:
 *  - "VPlusTV" no user agent: o site liga o modo TV (js/tv.js);
 *  - botão Voltar do controle: pergunta ao site o que fazer (window.vplusBack);
 *  - tela sempre acesa enquanto o vídeo toca; teclado na tela ao apertar OK num campo;
 *  - vídeos http dentro do site https (muitos addons usam http);
 *  - links de outros sites abrem fora do app.
 */
public class MainActivity extends Activity {
    private static final String EXIT_HINT = "Aperte Voltar de novo para sair";
    /** O site funciona a partir do Chrome 80 (testado num Chromium 80; a BTV vem com o 83 e não atualiza). */
    private static final int MIN_CHROME = 80;

    private WebView web;
    private final SourceBridge sources = new SourceBridge();
    private String home;
    private String homeHost;
    private long lastBackAt;
    private boolean showingError;
    // Ficou esperando a permissão de instalar apps. Guardado em disco: ao ligar essa permissão o
    // Android fecha o app, e a instalação tem que continuar quando ele for aberto de novo.
    private static final String PREFS = "vplus";
    private static final String PENDING_INSTALL = "pendingInstall";
    private volatile boolean downloading;
    private boolean installerOpen; // instalador do Android na frente; se voltar para cá, foi cancelado

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN, WindowManager.LayoutParams.FLAG_FULLSCREEN);

        home = getString(getResources().getIdentifier("site_url", "string", getPackageName()));
        homeHost = Uri.parse(home).getHost();
        // APK de teste (abre um endereço http, ex.: o PC pelo emulador): deixa inspecionar o site pelo Chrome do PC.
        boolean inspect = (getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0; // build-tv.js --inspect
        if (inspect || home.startsWith("http://")) WebView.setWebContentsDebuggingEnabled(true);

        web = new WebView(this);
        web.setBackgroundColor(0xFF0E0C14);
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        // Mesmo tamanho em qualquer TV box: o site se desenha com 960 px de largura (js/tv.js)
        // e o WebView amplia para ocupar a tela inteira, seja ela 720p, 1080p ou 4K.
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setTextZoom(100); // fonte grande nas configurações da TV não desmonta o layout
        String ua = s.getUserAgentString();
        s.setUserAgentString(ua + " VPlusTV/" + versionName());

        web.addJavascriptInterface(new Bridge(), "VPlusTV");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new WebChromeClient() {
            // Sem o ícone cinza de "play" que o WebView mostra antes do vídeo começar.
            @Override
            public Bitmap getDefaultVideoPoster() {
                return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
            }

            // Perguntas do site (ex.: "Sair do V+ nesta TV?") num quadro do V+, com "Cancelar" já
            // selecionado: apertar OK duas vezes sem querer não faz nada de irreversível.
            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                AlertDialog d = new AlertDialog.Builder(MainActivity.this, AlertDialog.THEME_DEVICE_DEFAULT_DARK)
                        .setTitle("V+")
                        .setMessage(message)
                        .setPositiveButton("Sim", (x, w) -> result.confirm())
                        .setNegativeButton("Cancelar", (x, w) -> result.cancel())
                        .setOnCancelListener((x) -> result.cancel())
                        .create();
                d.show();
                Button no = d.getButton(AlertDialog.BUTTON_NEGATIVE);
                if (no != null) no.requestFocus();
                return true;
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this, AlertDialog.THEME_DEVICE_DEFAULT_DARK)
                        .setTitle("V+")
                        .setMessage(message)
                        .setPositiveButton("OK", (x, w) -> result.confirm())
                        .setOnCancelListener((x) -> result.cancel())
                        .show();
                return true;
            }
        });

        if (chromeVersion(ua) < MIN_CHROME) showOldWebView(chromeVersion(ua));
        else if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) web.loadUrl(home);
        web.requestFocus();
        hideSystemBars();
    }

    private String versionName() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "1";
        }
    }

    // ---------- links ----------
    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            return openOutside(url);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return request.isForMainFrame() && openOutside(request.getUrl().toString());
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (!url.startsWith("data:")) showingError = false;
        }

        // Android 5: só a página principal chega aqui.
        @Override
        @SuppressWarnings("deprecation")
        public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
            showOffline();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) showOffline();
        }
    }

    /** true = abriu fora (outro app); false = carrega aqui dentro. */
    private boolean openOutside(String url) {
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme() == null ? "" : uri.getScheme();
        if (scheme.equals("about") || scheme.equals("data") || scheme.equals("blob") || scheme.equals("javascript")) return false;
        if ((scheme.equals("https") || scheme.equals("http")) && homeHost != null && homeHost.equalsIgnoreCase(uri.getHost())) return false;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "Nenhum app desta TV abre este link", Toast.LENGTH_LONG).show();
        }
        return true;
    }

    private void showOffline() {
        if (showingError) return;
        showingError = true;
        String html = "<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>body{margin:0;height:100vh;display:grid;place-items:center;background:#0e0c14;color:#ece9f3;"
                + "font:18px system-ui,sans-serif;text-align:center}b{font-size:44px}b span{color:#d43cff}"
                + "button{margin-top:22px;font:inherit;padding:12px 28px;border-radius:10px;border:0;background:#7a16ff;color:#fff}"
                + "button:focus{outline:3px solid #fff;outline-offset:3px}</style></head><body><div>"
                + "<b>V<span>+</span></b><p>Sem conexão com a internet.</p>"
                + "<button id='r' autofocus onclick=\"location.href='" + home + "'\">Tentar de novo</button>"
                + "</div><script>document.getElementById('r').focus()</script></body></html>";
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    private static int chromeVersion(String ua) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("Chrome/(\\d+)").matcher(ua == null ? "" : ua);
        return m.find() ? Integer.parseInt(m.group(1)) : 0;
    }

    /** O navegador interno da TV é velho demais: explica como atualizar (em vez de uma tela preta). */
    private void showOldWebView(int version) {
        showingError = true;
        String html = "<!DOCTYPE html><html><head><meta name='viewport' content='width=960'>"
                + "<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e0c14;color:#ece9f3;"
                + "font:22px system-ui,sans-serif;text-align:center}div{max-width:760px;padding:30px}b{font-size:52px}b span{color:#d43cff}"
                + "p{line-height:1.5}.m{color:#9a93ab;font-size:18px}a{display:inline-block;margin:14px 8px 0;font:inherit;padding:14px 30px;"
                + "border-radius:10px;background:#7a16ff;color:#fff;text-decoration:none}a.g{background:#221e2d}"
                + "a:focus{outline:4px solid #fff;outline-offset:3px}</style></head><body><div>"
                + "<b>V<span>+</span></b>"
                + "<p>Esta TV precisa atualizar o <strong>Android System WebView</strong> para o V+ funcionar.</p>"
                + "<p class='m'>Abra a Play Store, procure por <strong>Android System WebView</strong> (ou <strong>Google Chrome</strong>) e toque em Atualizar."
                + " Depois abra o V+ de novo. (Versão atual: " + version + "; precisa da " + MIN_CHROME + " ou mais nova.)</p>"
                + "<a id='u' href='market://details?id=com.google.android.webview'>Abrir na Play Store</a>"
                + "<a class='g' href='" + home + "'>Tentar mesmo assim</a>"
                + "</div><script>document.getElementById('u').focus()</script></body></html>";
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    // ---------- controle remoto ----------
    // Camada de teclas (como nos apps de TV grandes): cada TV box/controle manda códigos
    // diferentes, e o WebView antigo (BTV: Chrome 83) não entrega ao site as teclas de mídia,
    // canal, menu etc. Aqui elas viram um nome padrão e vão para window.vplusKey(nome, repetida).
    // Setas, OK, números e Voltar seguem o caminho normal (o WebView já os entrega bem).
    private static String remoteKey(int code) {
        switch (code) {
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_HEADSETHOOK: return "MediaPlayPause";
            case KeyEvent.KEYCODE_MEDIA_PLAY: return "MediaPlay";
            case KeyEvent.KEYCODE_MEDIA_PAUSE: return "MediaPause";
            case KeyEvent.KEYCODE_MEDIA_STOP: return "MediaStop";
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD: return "MediaFastForward";
            case KeyEvent.KEYCODE_MEDIA_REWIND: return "MediaRewind";
            case KeyEvent.KEYCODE_MEDIA_NEXT: return "MediaTrackNext";
            case KeyEvent.KEYCODE_MEDIA_PREVIOUS: return "MediaTrackPrevious";
            case KeyEvent.KEYCODE_CHANNEL_UP: return "ChannelUp";
            case KeyEvent.KEYCODE_CHANNEL_DOWN: return "ChannelDown";
            case KeyEvent.KEYCODE_PAGE_UP: return "PageUp";
            case KeyEvent.KEYCODE_PAGE_DOWN: return "PageDown";
            case KeyEvent.KEYCODE_MENU: return "ContextMenu";
            case KeyEvent.KEYCODE_INFO: return "Info";
            case KeyEvent.KEYCODE_GUIDE: return "Guide";
            case KeyEvent.KEYCODE_CAPTIONS: return "Subtitle";
            case KeyEvent.KEYCODE_SEARCH: return "BrowserSearch";
            default: return null;
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int code = e.getKeyCode();
        // Depois de um aviso nativo/Toast o WebView às vezes perde o foco e as setas "somem".
        if (web != null && !web.hasFocus() && !isVolume(code)) web.requestFocus();
        if (web == null || showingError) return super.dispatchKeyEvent(e);

        // Controle tipo gamepad / air mouse: A = OK, B = Voltar.
        if (code == KeyEvent.KEYCODE_BUTTON_A || code == KeyEvent.KEYCODE_NUMPAD_ENTER) {
            return super.dispatchKeyEvent(new KeyEvent(e.getDownTime(), e.getEventTime(), e.getAction(),
                    KeyEvent.KEYCODE_DPAD_CENTER, e.getRepeatCount(), e.getMetaState(), e.getDeviceId(),
                    e.getScanCode(), e.getFlags(), e.getSource()));
        }
        if (code == KeyEvent.KEYCODE_BUTTON_B) {
            if (e.getAction() == KeyEvent.ACTION_UP && !e.isCanceled()) onBackPressed();
            return true;
        }

        String key = remoteKey(code);
        if (key == null) return super.dispatchKeyEvent(e);
        if (e.getAction() == KeyEvent.ACTION_DOWN) {
            web.evaluateJavascript("window.vplusKey&&window.vplusKey('" + key + "'," + (e.getRepeatCount() > 0) + ")", null);
        }
        return true; // a tecla é do V+ (não vai para o sistema nem rola a página sozinha)
    }

    private static boolean isVolume(int code) {
        return code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN || code == KeyEvent.KEYCODE_VOLUME_MUTE;
    }

    // ---------- botão Voltar ----------
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (showingError) {
            finish();
            return;
        }
        web.evaluateJavascript(
                "(function(){try{return window.vplusBack?window.vplusBack():'native'}catch(e){return 'native'}})()",
                value -> {
                    String r = value == null ? "" : value.replace("\"", "");
                    if (r.equals("handled")) return;
                    if (r.equals("native") && web.canGoBack()) {
                        web.goBack();
                        return;
                    }
                    long now = SystemClock.uptimeMillis();
                    if (now - lastBackAt < 2000) {
                        finish();
                    } else {
                        lastBackAt = now;
                        Toast.makeText(this, EXIT_HINT, Toast.LENGTH_SHORT).show();
                    }
                });
    }

    // ---------- ponte com o site (window.VPlusTV) ----------
    private class Bridge {
        @JavascriptInterface
        public void keepAwake(final boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public void showKeyboard() {
            runOnUiThread(() -> {
                web.requestFocus();
                InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
                // 0 (pedido explícito) em vez de SHOW_IMPLICIT: alguns teclados de TV box
                // ignoram o pedido "implícito" ou o fecham logo em seguida.
                if (imm != null && !imm.showSoftInput(web, 0)) {
                    web.postDelayed(() -> imm.showSoftInput(web, 0), 250);
                }
            });
        }

        /**
         * Vídeo que a WebView não mostra (só som, tela preta: HEVC/x265, 10 bits, 4K…):
         * abre no player da própria TV box, que usa o decodificador de hardware.
         */
        @JavascriptInterface
        public boolean openVideo(final String url, final String title) {
            if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) return false;
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(Uri.parse(url), "video/*");
            if (title != null) {
                i.putExtra("title", title);
                i.putExtra(Intent.EXTRA_TITLE, title);
            }
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                startActivity(i);
                return true;
            } catch (ActivityNotFoundException e) {
                return false;
            }
        }

        /** "Sair do app" (aviso de atualização): fecha o app; ao abrir de novo, já carrega a versão nova. */
        @JavascriptInterface
        public void exit() {
            runOnUiThread(() -> finishAndRemoveTask());
        }

        /**
         * Atualiza o próprio app, sem Downloader: baixa o APK novo do site (sempre do mesmo
         * endereço do V+, nunca de outro lugar) e abre o instalador do Android, onde a pessoa
         * só confirma "Instalar". Andamento vai para window.vplusUpdateStatus(estado, %).
         */
        @JavascriptInterface
        public void installUpdate() {
            if (downloading) return;
            downloading = true;
            new Thread(() -> {
                File out = ApkProvider.download(MainActivity.this);
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL(home + "app/VPlusTV.apk").openConnection();
                    c.setConnectTimeout(15000);
                    c.setReadTimeout(30000);
                    c.setUseCaches(false);
                    int total = c.getContentLength();
                    try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(out)) {
                        byte[] buf = new byte[16 * 1024];
                        int n, got = 0, lastPct = -1;
                        while ((n = in.read(buf)) > 0) {
                            os.write(buf, 0, n);
                            got += n;
                            int pct = total > 0 ? got * 100 / total : 0;
                            if (pct != lastPct) { lastPct = pct; status("downloading", pct); }
                        }
                    }
                    if (c.getResponseCode() != 200 || out.length() < 1024) throw new Exception("download");
                    // O instalador nunca vê um arquivo que ainda não foi conferido.
                    if (!isOurUpdate(out) || !out.renameTo(ApkProvider.file(MainActivity.this))) throw new Exception("apk");
                    runOnUiThread(MainActivity.this::openInstaller);
                } catch (Exception e) {
                    out.delete();
                    status("error", 0);
                } finally {
                    downloading = false;
                }
            }).start();
        }

        /**
         * Abre a fonte do vídeo pela ponte (SourceBridge): uma conexão só com o host, índice e
         * leitura adiantados. A resposta vai para window.vplusSource(pedido, resultado).
         */
        @JavascriptInterface
        public void openSource(final String request, final String json) {
            sources.open(request, json, result -> runOnUiThread(() -> {
                if (isDestroyed()) return;
                web.evaluateJavascript("window.vplusSource&&window.vplusSource("
                        + org.json.JSONObject.quote(request) + "," + result + ")", null);
            }));
        }

        @JavascriptInterface
        public void cancelSource(String request) {
            sources.cancel(request);
        }

        /** Quanto já chegou da fonte: o site não desiste dela enquanto isto estiver subindo. */
        @JavascriptInterface
        public double sourceBytes(String url) {
            return sources.received(url);
        }

        @JavascriptInterface
        public String version() {
            return versionName();
        }
    }

    private void setPendingInstall(boolean on) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(PENDING_INSTALL, on).apply();
    }

    private void status(String state, int pct) {
        runOnUiThread(() -> web.evaluateJavascript(
                "window.vplusUpdateStatus && window.vplusUpdateStatus('" + state + "'," + pct + ")", null));
    }

    /**
     * O arquivo é mesmo uma versão do V+ TV? O Android já recusa atualizar o app com outra assinatura,
     * mas instalaria como app novo um pacote com outro nome. GET_SIGNATURES é antigo, mas é o único que
     * funciona num arquivo do Android 5 ao atual (o substituto volta vazio no Android 9).
     */
    @SuppressWarnings("deprecation")
    private boolean isOurUpdate(File apk) {
        try {
            PackageManager pm = getPackageManager();
            PackageInfo mine = pm.getPackageInfo(getPackageName(), PackageManager.GET_SIGNATURES);
            PackageInfo next = pm.getPackageArchiveInfo(apk.getPath(), PackageManager.GET_SIGNATURES);
            return next != null && getPackageName().equals(next.packageName)
                    && next.versionCode >= mine.versionCode
                    && next.signatures != null && next.signatures.length > 0
                    && new HashSet<>(Arrays.asList(next.signatures)).equals(new HashSet<>(Arrays.asList(mine.signatures)));
        } catch (Exception e) {
            return false;
        }
    }

    /** Abre o instalador do Android com o APK baixado. Sem permissão ainda: leva às configurações (só na 1ª vez). */
    @SuppressWarnings("deprecation")
    private void openInstaller() {
        // Confere também aqui: ao voltar das configurações, o arquivo pode ter vindo de uma versão antiga do app.
        if (!isOurUpdate(ApkProvider.file(this))) {
            ApkProvider.file(this).delete();
            setPendingInstall(false);
            status("error", 0);
            return;
        }
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            setPendingInstall(true);
            status("permission", 0);
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
            } catch (ActivityNotFoundException e) {
                startActivity(new Intent(Settings.ACTION_SECURITY_SETTINGS));
            }
            return;
        }
        Uri uri;
        if (Build.VERSION.SDK_INT >= 24) {
            uri = ApkProvider.uri();
        } else {
            // Android 5/6: o instalador lê arquivo direto (precisa estar legível por ele).
            File f = ApkProvider.file(this);
            f.setReadable(true, false);
            f.getParentFile().setExecutable(true, false);
            getCacheDir().setExecutable(true, false);
            uri = Uri.fromFile(f);
        }
        setPendingInstall(false);
        Intent i = new Intent(Intent.ACTION_INSTALL_PACKAGE, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(i);
            installerOpen = true;
            status("installing", 100);
        } catch (ActivityNotFoundException e) {
            status("error", 0);
        }
    }

    // ---------- ciclo de vida ----------
    @Override
    protected void onPause() {
        // Saiu do app (botão Home, outra entrada da TV): pausa o filme.
        web.evaluateJavascript("document.querySelectorAll('video').forEach(function(v){v.pause()})", null);
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        hideSystemBars();
        // Instalou: o Android fecha este app, então não chega aqui. Chegou: a pessoa cancelou.
        if (installerOpen) {
            installerOpen = false;
            status("cancelled", 0);
        }
        // Voltou das configurações (ou abriu o app de novo, porque o Android o fecha ao dar a
        // permissão): se já pode instalar e o APK baixado está aqui, segue direto para o instalador.
        if (getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(PENDING_INSTALL, false)
                && (Build.VERSION.SDK_INT < 26 || getPackageManager().canRequestPackageInstalls())) {
            if (ApkProvider.file(this).length() > 1024) openInstaller();
            else setPendingInstall(false);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    protected void onDestroy() {
        sources.shutdown();
        web.destroy();
        super.onDestroy();
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }
}
