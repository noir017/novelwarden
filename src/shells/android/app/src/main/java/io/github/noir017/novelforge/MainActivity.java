package io.github.noir017.novelforge;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Message;
import android.provider.Settings;
import android.text.InputType;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsetsController;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONTokener;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * WebView 壳。页面由服务端吐出来（独立版的同一个页面），壳只决定打开哪个地址：
 * - 本机模式（缺省）：起内置服务端（{@link LocalServer}），带令牌登录后打开 http://127.0.0.1:端口；
 * - 远程模式：打开设置里填的服务器地址（比如部署在 NAS 上的 Docker 版），有令牌就替作者登录
 *   （设置里填的，或在网页登录页上输对过一次的）。
 * 服务端设置是原生对话框：页面属于服务端，远程那台的版本不一定认识这个壳。入口是返回键弹出的菜单，
 * 连不上时的提示页上也有。
 */
public class MainActivity extends Activity {
    private static final String TAG = "NovelForge";
    private static final int REQ_STORAGE = 1;
    private static final int REQ_NOTIFY = 2;

    /** 进程级：Activity 重建不重启服务端 */
    private static LocalServer server;
    private static final ExecutorService bg = Executors.newSingleThreadExecutor();

    private SharedPreferences prefs;
    private ShellWebView web;
    private LinearLayout panel;
    private TextView panelText;
    private LinearLayout panelButtons;
    /** 当前服务端的源（scheme://host:port）：同源的链接留在 WebView 里，别的交给浏览器 */
    private Uri base;
    /**
     * 主框架被服务端 3xx 带离 base（CF Access / Authelia 等前置鉴权网关）后置位，跳回 base 才清：
     * 期间主框架的 http(s) 跳转一律留在 WebView。不只记一个鉴权源，因为 SSO 常经多个域名（网关 → IdP → 网关）
     */
    private boolean inAuthFlow;
    /** 本次 boot 远程自动提交令牌只试一次，避免已存令牌失效时反复提交 */
    private boolean autoLoginTried;
    private boolean starting;
    private boolean loadFailed;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("novelforge", MODE_PRIVATE);
        if (server == null) server = new LocalServer(this, prefs);

        FrameLayout root = new FrameLayout(this);
        web = new ShellWebView(this);
        root.addView(web);
        root.addView(buildPanel());
        setContentView(root);
        // 页面没加载出来前先用上次的颜色，免得深色主题每次启动都先闪一下白条
        if (prefs.contains("bar_color")) applyBarColor(prefs.getInt("bar_color", 0));
        setupWebView();
        boot();
    }

    private View buildPanel() {
        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER);
        int pad = dp(32);
        panel.setPadding(pad, pad, pad, pad);
        TypedValue bgColor = new TypedValue();
        getTheme().resolveAttribute(android.R.attr.colorBackground, bgColor, true);
        panel.setBackgroundColor(bgColor.data);
        panelText = new TextView(this);
        panelText.setGravity(Gravity.CENTER);
        panelText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        panel.addView(panelText);
        panelButtons = new LinearLayout(this);
        panelButtons.setGravity(Gravity.CENTER);
        panelButtons.setPadding(0, dp(16), 0, 0);
        Button retry = new Button(this);
        retry.setText("重试");
        retry.setOnClickListener(v -> boot());
        Button settings = new Button(this);
        settings.setText("服务端设置");
        settings.setOnClickListener(v -> showServerSettings());
        panelButtons.addView(retry);
        panelButtons.addView(settings);
        panel.addView(panelButtons);
        return panel;
    }

    private void showPanel(String text, boolean withButtons) {
        panelText.setText(text);
        panelButtons.setVisibility(withButtons ? View.VISIBLE : View.GONE);
        panel.setVisibility(View.VISIBLE);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setupWebView() {
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        // 字号由页面自己的设置管，不跟系统字体缩放（放大了窄屏布局会挤坏）
        s.setTextZoom(100);
        web.addJavascriptInterface(new ShellBridge(), "NovelForgeShell");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (sameOrigin(u)) return false;
                // 服务端 3xx 重定向（CF Access 等前置鉴权网关）留在 WebView 内完成登录：鉴权站的 cookie 只种在
                // WebView 里，交给系统浏览器就再也回不来。认证途中经过的各个域名都放行，直到跳回 base；其余外部链接仍交系统浏览器
                if (req.isForMainFrame() && isHttpUri(u) && (req.isRedirect() || inAuthFlow)) {
                    inAuthFlow = true;
                    return false;
                }
                openExternal(u);
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                loadFailed = false;
                web.setOwnSelectionUi(false);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!loadFailed && !starting) panel.setVisibility(View.GONE);
                if (!sameOrigin(Uri.parse(url))) return;
                inAuthFlow = false;
                view.evaluateJavascript(THEME_HOOK, null);
                view.evaluateJavascript(SELECTION_HOOK, null);
                if ("remote".equals(mode())) handleRemoteAuth();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (!req.isForMainFrame()) return;
                loadFailed = true;
                showPanel("连不上 " + base + "\n" + err.getDescription(), true);
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            /** window.open（外部链接）：交给系统浏览器 */
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                WebView probe = new WebView(MainActivity.this);
                probe.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                        openExternal(req.getUrl());
                        v.destroy();
                        return true;
                    }
                });
                ((WebView.WebViewTransport) resultMsg.obj).setWebView(probe);
                resultMsg.sendToTarget();
                return true;
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.d(TAG, m.messageLevel() + " " + m.message() + " @" + m.sourceId() + ":" + m.lineNumber());
                return true;
            }
        });
    }

    /** "local" / "remote"；缺省本机，远程要在服务端设置里切 */
    private String mode() {
        return prefs.getString("mode", "local");
    }

    /** 按当前模式启停内置服务端，再打开对应的地址 */
    private void boot() {
        inAuthFlow = false;
        autoLoginTried = false;
        if ("remote".equals(mode())) {
            starting = false;
            bg.execute(server::stop);
            ServerService.stop(this);
            String url = prefs.getString("remote_url", "");
            if (url.isEmpty()) {
                showServerSettings();
                return;
            }
            base = originOf(Uri.parse(url));
            // 地址不通时 WebView 要等半分钟才报错，这期间也得能改地址
            showPanel("正在连接 " + base + "…", true);
            // 远程先开首页而非直接 POST /login：经过 CF Access 等前置鉴权网关时 POST 会被 302 拦掉；
            // 过完网关若服务端返回登录页，再由 onPageFinished 替作者提交已存令牌
            web.loadUrl(base + "/");
            return;
        }
        if (!publicStorageGranted() && !prefs.getBoolean("storage_asked", false)) {
            askStorage();
            return;
        }
        askNotificationsOnce();
        starting = true;
        showPanel("正在启动本机服务…", false);
        ServerService.start(this);
        File books = booksDir();
        bg.execute(() -> {
            LocalServer.Status st = server.start(books);
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                starting = false;
                if (!st.ok) {
                    ServerService.stop(this);
                    showPanel("本机服务没有启动：" + st.error, true);
                    return;
                }
                base = Uri.parse(st.url);
                login(st.token);
            });
        });
    }

    /** 走服务端自己的登录页：交令牌、种 cookie、跳回首页（首页再跳到最近打开的那本书） */
    private void login(String token) {
        String form = "token=" + Uri.encode(token) + "&next=%2F";
        web.postUrl(base + "/login", form.getBytes(StandardCharsets.UTF_8));
    }

    private static Uri originOf(Uri u) {
        if (u == null || u.getScheme() == null || u.getEncodedAuthority() == null) return null;
        return new Uri.Builder().scheme(u.getScheme()).encodedAuthority(u.getEncodedAuthority()).build();
    }

    private static boolean isHttpUri(Uri u) {
        if (u == null) return false;
        String s = u.getScheme();
        return "http".equals(s) || "https".equals(s);
    }

    private static boolean sameOrigin(Uri a, Uri b) {
        return a != null && b != null
                && a.getScheme() != null && a.getScheme().equals(b.getScheme())
                && a.getEncodedAuthority() != null && a.getEncodedAuthority().equals(b.getEncodedAuthority());
    }

    private boolean sameOrigin(Uri u) {
        return sameOrigin(base, u);
    }

    /**
     * 远程模式探测登录页与记住手输令牌：
     * - 落在登录页时返 "__LOGIN__"（或报错时 "__LOGIN_ERR__"），并挂一次 submit 监听把令牌暂存 sessionStorage；
     * - 下一页不再是登录页（登录成了）就从 sessionStorage 取出来交给壳，还是登录页（令牌不对）就扔掉。
     */
    private static final String LOGIN_HOOK = "(function () {"
            + "var k = 'nfShellToken', f = document.querySelector('form[action=\"/login\"]');"
            + "if (f) {"
            + "  sessionStorage.removeItem(k);"
            + "  if (!f.dataset.nfShell) {"
            + "    f.dataset.nfShell = '1';"
            + "    f.addEventListener('submit', function () {"
            + "      sessionStorage.setItem(k, f.querySelector('input[name=\"token\"]').value);"
            + "    });"
            + "  }"
            + "  return f.querySelector('.error') ? '__LOGIN_ERR__' : '__LOGIN__';"
            + "}"
            + "var t = sessionStorage.getItem(k);"
            + "sessionStorage.removeItem(k);"
            + "return t;"
            + "})()";

    /**
     * 远程模式下：落在服务端登录页且本地存有令牌时替作者提交一次；手输令牌登录成功后记下来（cookie 只管 30 天）。
     * 不用 addJavascriptInterface：那个对页面里的任何 iframe 都敞着；sessionStorage 只有服务端自己的源读写得到
     */
    private void handleRemoteAuth() {
        web.evaluateJavascript(LOGIN_HOOK, v -> {
            try {
                Object r = new JSONTokener(v).nextValue();
                if (!(r instanceof String) || ((String) r).isEmpty()) return;
                String s = (String) r;
                if ("__LOGIN__".equals(s)) {
                    String token = prefs.getString("remote_token", "");
                    if (!autoLoginTried && !token.isEmpty()) {
                        autoLoginTried = true;
                        login(token);
                    }
                    return;
                }
                if ("__LOGIN_ERR__".equals(s)) return;
                prefs.edit().putString("remote_token", s).apply();
            } catch (JSONException ignored) {
                // 页面没跑完脚本（比如已经跳走了）：这次不记
            }
        });
    }

    // ── 系统栏跟页面主题 ───────────────────────────────────────────

    /**
     * 盯住页面的 `<meta name="theme-color">`（换主题时页面改它，见 media/src/editor/shell.ts 的 syncThemeColor），
     * 一变就交给壳染系统栏。没有这个 meta 的旧版服务端：什么都不做，系统栏照旧跟系统深浅色
     */
    private static final String THEME_HOOK = "(function () {"
            + "var m = document.querySelector('meta[name=\"theme-color\"]');"
            + "if (!m || m.dataset.nfShell) return;"
            + "m.dataset.nfShell = '1';"
            + "var send = function () { NovelForgeShell.setBarColor(m.content); };"
            + "new MutationObserver(send).observe(m, { attributes: true, attributeFilter: ['content'] });"
            + "send();"
            + "})()";

    /**
     * 正文区有自己的选字浮条时页面在 window 上发 nf-selection-ui（media/src/editor/selectionBar.ts：正文区拿到焦点 own=true、
     * 失焦 false），转给 {@link ShellWebView#setOwnSelectionUi}。事件是同步派发、桥是同步调用，长按选字时正文区先拿到焦点、
     * Chromium 后弹工具条，这一声赶得上。不发这个事件的旧版服务端：系统的选字条照旧
     */
    private static final String SELECTION_HOOK = "(function () {"
            + "if (window.__nfShellSelection) return;"
            + "window.__nfShellSelection = true;"
            + "window.addEventListener('nf-selection-ui', function (e) {"
            + "NovelForgeShell.setOwnSelectionUi(!!(e.detail && e.detail.own));"
            + "});"
            + "})()";

    /**
     * 给页面开的口子，只有两样：换系统栏颜色、藏不藏系统的选字条。页面里谁调了都伤不着什么（最坏是颜色不对、选字条没了），
     * 所以不必像记令牌那样躲开 addJavascriptInterface
     */
    private class ShellBridge {
        @JavascriptInterface
        public void setOwnSelectionUi(boolean own) {
            web.setOwnSelectionUi(own);
        }

        @JavascriptInterface
        public void setBarColor(String css) {
            if (css == null) return;
            int color;
            try {
                color = Color.parseColor(css.trim());
            } catch (IllegalArgumentException e) {
                return;
            }
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                prefs.edit().putInt("bar_color", color).apply();
                applyBarColor(color);
            });
        }
    }

    /** 状态栏、导航栏染成页面标题栏 / 底栏的颜色（两者同色）；底色浅就换深色图标 */
    @SuppressWarnings("deprecation")
    private void applyBarColor(int color) {
        Window w = getWindow();
        w.setStatusBarColor(color);
        w.setNavigationBarColor(color);
        boolean light = Color.luminance(color) > 0.5f;
        View decor = w.getDecorView();
        int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        decor.setSystemUiVisibility(light ? decor.getSystemUiVisibility() | flags : decor.getSystemUiVisibility() & ~flags);
        // Android 11 起只设旧标志位不一定生效（主题里的 windowLightStatusBar 会盖回去），两样都设，与 androidx 的做法一致
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = w.getInsetsController();
            int appearance = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            if (c != null) c.setSystemBarsAppearance(light ? appearance : 0, appearance);
        }
    }

    // ── 书放在哪 ──────────────────────────────────────────────────

    private boolean publicStorageGranted() {
        if (Build.VERSION.SDK_INT >= 30) return Environment.isExternalStorageManager();
        return checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
    }

    /** 有权限放 Documents/NovelForge，没有就放 app 自己的目录（卸载时一起删） */
    private File booksDir() {
        if (publicStorageGranted()) {
            return new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS), "NovelForge");
        }
        File own = getExternalFilesDir("books");
        return own != null ? own : new File(getFilesDir(), "books");
    }

    private void askStorage() {
        new AlertDialog.Builder(this)
                .setTitle("书放在哪")
                .setMessage("建议放在「Documents/NovelForge」：文件管理器、同步盘都看得到，卸载 app 也不会删。"
                        + "这需要「所有文件访问」权限。\n\n不授权就放在 app 自己的目录，卸载 app 时会一起删掉。之后可以在「服务端设置」里改。")
                .setPositiveButton("去授权", (d, w) -> {
                    prefs.edit().putBoolean("storage_asked", true).apply();
                    requestStorage();
                })
                .setNegativeButton("放在 app 目录", (d, w) -> {
                    prefs.edit().putBoolean("storage_asked", true).apply();
                    boot();
                })
                .setCancelable(false)
                .show();
    }

    private void requestStorage() {
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                startActivityForResult(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                        Uri.parse("package:" + getPackageName())), REQ_STORAGE);
            } catch (ActivityNotFoundException e) {
                startActivityForResult(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION), REQ_STORAGE);
            }
        } else {
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
        }
    }

    /** 常驻通知要通知权限（Android 13+）；不给服务照样跑，只是看不到那条通知，所以只问一次 */
    private void askNotificationsOnce() {
        if (Build.VERSION.SDK_INT < 33 || prefs.getBoolean("notify_asked", false)) return;
        prefs.edit().putBoolean("notify_asked", true).apply();
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFY);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_STORAGE) boot();
        else super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode == REQ_STORAGE) boot();
    }

    // ── 服务端设置 ─────────────────────────────────────────────────

    private void showServerSettings() {
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(20);
        form.setPadding(pad, dp(8), pad, 0);

        RadioGroup modes = new RadioGroup(this);
        RadioButton local = new RadioButton(this);
        local.setId(View.generateViewId());
        local.setText("本机：在手机上跑内置服务");
        RadioButton remote = new RadioButton(this);
        remote.setId(View.generateViewId());
        remote.setText("远程：连接已经部署好的服务器");
        modes.addView(local);
        modes.addView(remote);
        form.addView(modes);

        TextView where = new TextView(this);
        where.setPadding(dp(32), 0, 0, dp(8));
        form.addView(where);
        Button grant = new Button(this);
        grant.setText("改放 Documents/NovelForge（授权）");
        grant.setAllCaps(false);
        grant.setOnClickListener(v -> requestStorage());
        form.addView(grant, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        EditText url = new EditText(this);
        url.setHint("地址，如 192.168.1.10:3680");
        url.setSingleLine(true);
        url.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        url.setText(prefs.getString("remote_url", ""));
        form.addView(url);
        EditText token = new EditText(this);
        token.setHint("访问令牌（空着就在网页上输，输对一次就记住）");
        // setSingleLine 会换掉遮挡字符的 TransformationMethod，必须排在设密码类型之前，不然令牌明文显示
        token.setSingleLine(true);
        token.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        token.setText(prefs.getString("remote_token", ""));
        form.addView(token);

        Runnable sync = () -> {
            boolean isLocal = modes.getCheckedRadioButtonId() == local.getId();
            where.setVisibility(isLocal ? View.VISIBLE : View.GONE);
            where.setText("书放在：" + booksDir());
            grant.setVisibility(isLocal && !publicStorageGranted() ? View.VISIBLE : View.GONE);
            url.setVisibility(isLocal ? View.GONE : View.VISIBLE);
            token.setVisibility(isLocal ? View.GONE : View.VISIBLE);
        };
        modes.check("remote".equals(mode()) ? remote.getId() : local.getId());
        modes.setOnCheckedChangeListener((g, id) -> sync.run());
        sync.run();

        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("服务端")
                .setView(form)
                .setPositiveButton("确定", null)
                .setNegativeButton("取消", null)
                .show();
        // 自己接「确定」：地址不对时不关对话框
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            boolean isLocal = modes.getCheckedRadioButtonId() == local.getId();
            SharedPreferences.Editor e = prefs.edit().putString("mode", isLocal ? "local" : "remote");
            if (!isLocal) {
                String normalized = normalizeUrl(url.getText().toString());
                if (normalized == null) {
                    url.setError("填服务器的地址，如 http://192.168.1.10:3680");
                    return;
                }
                e.putString("remote_url", normalized).putString("remote_token", token.getText().toString().trim());
            }
            e.apply();
            dialog.dismiss();
            boot();
        });
    }

    /** 补上 http://、去掉路径：服务端的页面、/ws、/login 都挂在根上 */
    static String normalizeUrl(String raw) {
        String s = raw.trim();
        if (s.isEmpty()) return null;
        if (!s.contains("://")) s = "http://" + s;
        Uri u = Uri.parse(s);
        String scheme = u.getScheme();
        if (u.getHost() == null || u.getHost().isEmpty() || !("http".equals(scheme) || "https".equals(scheme))) return null;
        return scheme + "://" + u.getEncodedAuthority();
    }

    // ── 返回键与生命周期 ───────────────────────────────────────────

    /**
     * 返回键先交给页面一层层收（菜单、弹窗、盖在侧栏上的编辑区，见 media/src/view/mobileNav.ts 的 nfBack）；
     * 页面说没什么可收了（或者页面还没加载、开着的是连不上的提示），才弹壳的菜单
     */
    @Override
    public void onBackPressed() {
        // 提示页盖着网页（启动中、连不上）：底下那一页不是作者看得见的，不去收它的层
        if (panel.getVisibility() == View.VISIBLE) {
            showShellMenu();
            return;
        }
        web.evaluateJavascript("typeof window.nfBack === 'function' && window.nfBack() === true", handled -> {
            if (!"true".equals(handled)) showShellMenu();
        });
    }

    private void showShellMenu() {
        new AlertDialog.Builder(this)
                .setItems(new CharSequence[]{"服务端设置…", "退出 Novelwarden"}, (d, which) -> {
                    if (which == 0) showServerSettings();
                    else quit();
                })
                .show();
    }

    private void quit() {
        shutdownServer();
        ServerService.stop(this);
        finishAndRemoveTask();
    }

    /** 本机服务进程意外退出了（或书的位置变了）：回到前台时重新起 */
    @Override
    protected void onResume() {
        super.onResume();
        if ("local".equals(mode()) && base != null && !starting && !server.isRunning(booksDir())) boot();
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    static void shutdownServer() {
        if (server != null) bg.execute(server::stop);
    }

    @Override
    protected void onDestroy() {
        if (isFinishing()) {
            shutdownServer();
            ServerService.stop(this);
        }
        web.destroy();
        super.onDestroy();
    }

    private void openExternal(Uri u) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, u.toString(), Toast.LENGTH_SHORT).show();
        }
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
