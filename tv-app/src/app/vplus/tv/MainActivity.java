package app.vplus.tv;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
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
    private String home;
    private String homeHost;
    private long lastBackAt;
    private boolean showingError;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN, WindowManager.LayoutParams.FLAG_FULLSCREEN);

        home = getString(getResources().getIdentifier("site_url", "string", getPackageName()));
        homeHost = Uri.parse(home).getHost();
        // APK de teste (abre um endereço http, ex.: o PC pelo emulador): deixa inspecionar o site pelo Chrome do PC.
        if (home.startsWith("http://")) WebView.setWebContentsDebuggingEnabled(true);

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
                + "font:18px system-ui,sans-serif;text-align:center}b{font-size:44px}b span{color:#7c5cff}"
                + "button{margin-top:22px;font:inherit;padding:12px 28px;border-radius:10px;border:0;background:#7c5cff;color:#fff}"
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
                + "font:22px system-ui,sans-serif;text-align:center}div{max-width:760px;padding:30px}b{font-size:52px}b span{color:#7c5cff}"
                + "p{line-height:1.5}.m{color:#9a93ab;font-size:18px}a{display:inline-block;margin:14px 8px 0;font:inherit;padding:14px 30px;"
                + "border-radius:10px;background:#7c5cff;color:#fff;text-decoration:none}a.g{background:#221e2d}"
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
                if (imm != null) imm.showSoftInput(web, InputMethodManager.SHOW_IMPLICIT);
            });
        }

        /** "Sair do app" (aviso de atualização): fecha o app; ao abrir de novo, já carrega a versão nova. */
        @JavascriptInterface
        public void exit() {
            runOnUiThread(() -> finishAndRemoveTask());
        }

        @JavascriptInterface
        public String version() {
            return versionName();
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
