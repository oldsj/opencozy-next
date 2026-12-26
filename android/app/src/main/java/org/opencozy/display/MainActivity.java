package org.opencozy.display;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;

import java.io.File;

/**
 * The wall display: a full-screen WebView on the household's OpenCozy server, at /display. The page
 * pairs itself with a code the first time and keeps its session in the WebView's cookies; this app
 * only holds the server's address. No JavaScript bridge, no file access, no other hosts.
 */
@SuppressLint("SetJavaScriptEnabled")
public final class MainActivity extends Activity {
    private static final String PREFS = "display";
    private static final String KEY_SERVER = "server";
    private static final String KEY_ERASE = "erase";
    /** Nobody stands at a wall display to tap "Try again": it tries by itself this often. */
    private static final long RETRY_MS = 30_000;
    /** The corner to hold, and how long its question waits for an answer. */
    private static final int CORNER_DP = 96;
    private static final long QUESTION_MS = 60_000;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable retry = this::load;
    private final Runnable holdDone = this::holdDone;
    private final Runnable closeQuestion = this::closeQuestion;
    private CornerHold hold;
    private AlertDialog question;
    private WebView web;
    private View setup;
    private View problem;
    private TextView problemText;
    private EditText address;
    private TextView addressError;
    private ServerAddress server;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        eraseOldServer(); // before the layout: it makes the WebView
        setContentView(R.layout.activity_main);
        hold = new CornerHold(CORNER_DP * getResources().getDisplayMetrics().density);
        web = findViewById(R.id.web);
        setup = findViewById(R.id.setup);
        problem = findViewById(R.id.problem);
        problemText = findViewById(R.id.problem_text);
        address = findViewById(R.id.address);
        addressError = findViewById(R.id.address_error);

        Button connect = findViewById(R.id.connect);
        connect.setOnClickListener(v -> connect());
        address.setOnEditorActionListener((v, action, event) -> {
            if (action == EditorInfo.IME_ACTION_GO) {
                connect();
                return true;
            }
            return false;
        });
        findViewById(R.id.try_again).setOnClickListener(v -> load());
        findViewById(R.id.change_server).setOnClickListener(v -> forgetServer());

        configure();
        String origin = prefs().getString(KEY_SERVER, null);
        if (origin == null) {
            showSetup();
            return;
        }
        server = ServerAddress.parse(origin);
        load();
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    private void configure() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSafeBrowsingEnabled(true);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        WebView.setWebContentsDebuggingEnabled(false);
        web.setWebViewClient(new Client());
    }

    private void showSetup() {
        handler.removeCallbacks(retry);
        web.setVisibility(View.GONE);
        problem.setVisibility(View.GONE);
        setup.setVisibility(View.VISIBLE);
        addressError.setVisibility(View.GONE);
        if (address.getText().length() == 0) {
            address.setText(BuildConfig.SUGGESTED_ORIGIN);
        }
        address.requestFocus();
    }

    private void connect() {
        try {
            server = ServerAddress.parse(address.getText().toString());
        } catch (IllegalArgumentException e) {
            addressError.setVisibility(View.VISIBLE);
            return;
        }
        // From here on, what the WebView keeps is this server's: never erase that at a later start.
        prefs().edit().putString(KEY_SERVER, server.origin()).remove(KEY_ERASE).apply();
        load();
    }

    /**
     * A different server: its session, storage and saved page go too. WebStorage leaves service
     * workers and their caches, and the WebView keeps its files open while the app runs. So the app
     * ends here; Android starts it again (stateNotNeeded in the manifest) and it erases them first.
     */
    @SuppressLint("ApplySharedPref") // written before the process ends
    private void forgetServer() {
        prefs().edit().remove(KEY_SERVER).putBoolean(KEY_ERASE, true).commit();
        CookieManager.getInstance().removeAllCookies(null);
        CookieManager.getInstance().flush();
        WebStorage.getInstance().deleteAllData();
        Process.killProcess(Process.myPid());
    }

    /** After forgetServer(): everything the WebView kept. Only before this process has a WebView. */
    private void eraseOldServer() {
        if (!prefs().getBoolean(KEY_ERASE, false)) {
            return;
        }
        boolean data = delete(new File(getDataDir(), "app_webview"));
        boolean cache = delete(getCacheDir());
        if (data && cache) {
            prefs().edit().remove(KEY_ERASE).apply();
        }
    }

    private static boolean delete(File file) {
        File[] inside = file.listFiles();
        if (inside != null) {
            for (File f : inside) {
                delete(f);
            }
        }
        return file.delete() || !file.exists();
    }

    /** Watches for the corner hold (CornerHold). The page gets every touch as before. */
    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                cancelHold();
                if (server != null && hold.down(event.getX(), event.getY(), event.getEventTime())) {
                    handler.postDelayed(holdDone, CornerHold.HOLD_MS);
                }
                break;
            case MotionEvent.ACTION_MOVE:
                hold.move(event.getX(), event.getY());
                break;
            default: // lifted, a second finger, or taken over by the system
                cancelHold();
        }
        return super.dispatchTouchEvent(event);
    }

    private void cancelHold() {
        hold.cancel();
        handler.removeCallbacks(holdDone);
    }

    private void holdDone() {
        long now = SystemClock.uptimeMillis();
        if (!hold.complete(now) || server == null || question != null) {
            return;
        }
        // The question takes over: lifting the finger must not press anything on the page.
        MotionEvent cancel = MotionEvent.obtain(now, now, MotionEvent.ACTION_CANCEL, 0, 0, 0);
        super.dispatchTouchEvent(cancel);
        cancel.recycle();
        askToChangeServer();
    }

    private void askToChangeServer() {
        question = new AlertDialog.Builder(this)
                .setTitle(R.string.change_title)
                .setMessage(getString(R.string.change_body, server.origin()))
                .setPositiveButton(R.string.cancel, null)
                .setNegativeButton(R.string.change_server, (dialog, which) -> forgetServer())
                .setOnDismissListener(dialog -> {
                    question = null;
                    handler.removeCallbacks(closeQuestion);
                })
                .show();
        handler.postDelayed(closeQuestion, QUESTION_MS);
    }

    private void closeQuestion() {
        if (question != null) {
            question.dismiss();
        }
    }

    /** Always a fresh GET of the display page, never a replay of whatever failed. */
    private void load() {
        handler.removeCallbacks(retry);
        if (server == null) {
            showSetup();
            return;
        }
        setup.setVisibility(View.GONE);
        problem.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        web.loadUrl(server.displayUrl());
    }

    private void showProblem(int message) {
        problemText.setText(message);
        web.setVisibility(View.GONE);
        problem.setVisibility(View.VISIBLE);
        handler.removeCallbacks(retry);
        handler.postDelayed(retry, RETRY_MS);
    }

    private final class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (server != null && server.allows(request.getUrl().toString())) {
                return false;
            }
            // Another site, or an app link: never opened. The display stays where it is.
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (server != null && !"about:blank".equals(url) && !server.allows(url)) {
                view.stopLoading();
                load();
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) {
                showProblem(R.string.problem_network);
            }
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame() && response.getStatusCode() >= 500) {
                showProblem(R.string.problem_server);
            }
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            showProblem(R.string.problem_tls);
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // The page's renderer crashed or was killed for memory: start over rather than exit.
            recreate();
            return true;
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
        }
    }

    @Override
    public void onConfigurationChanged(Configuration changed) {
        super.onConfigurationChanged(changed);
        cancelHold(); // the screen was turned
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onPause() {
        cancelHold();
        web.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(retry);
        cancelHold();
        closeQuestion();
        CookieManager.getInstance().flush();
        web.destroy();
        super.onDestroy();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        // Back moves within the display's pages; it doesn't close the display.
        if (web.getVisibility() == View.VISIBLE && web.canGoBack()) {
            web.goBack();
        }
    }
}
