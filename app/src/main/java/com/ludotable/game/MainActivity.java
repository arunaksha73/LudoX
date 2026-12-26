package com.ludotable.game;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;

public class MainActivity extends AppCompatActivity {

    private static final String LIGHT_BG = "#FDF9F1";
    private static final String DARK_BG = "#14130F";
    private static final String START_URL = "file:///android_asset/www/index.html";

    private FrameLayout rootContainer;
    private WebView webView;
    private SocketMultiplayerManager multiplayer;
    private LiveKitVoiceManager voiceManager;
    private ActivityResultLauncher<String> notificationPermissionLauncher;
    private ActivityResultLauncher<String> micPermissionLauncher;
    private boolean currentDark = false;

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        notificationPermissionLauncher = registerForActivityResult(
            new ActivityResultContracts.RequestPermission(),
            granted -> UpdateChecker.onNotificationPermissionResult(this, Boolean.TRUE.equals(granted))
        );
        micPermissionLauncher = registerForActivityResult(
            new ActivityResultContracts.RequestPermission(),
            granted -> {
                boolean isGranted = Boolean.TRUE.equals(granted);
                boolean permanentlyDenied = !isGranted
                    && voiceManager != null
                    && voiceManager.wasMicPermissionRequested()
                    && !ActivityCompat.shouldShowRequestPermissionRationale(this, Manifest.permission.RECORD_AUDIO);
                if (voiceManager != null) {
                    voiceManager.onMicPermissionResult(isGranted, permanentlyDenied);
                }
            }
        );
        UpdateNotificationManager.ensureChannel(this);

        rootContainer = new FrameLayout(this);
        rootContainer.setLayoutParams(new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));

        // Respect status bar, navigation bar, and display cutout insets on Android 7 to 16
        rootContainer.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Insets bars = insets.getInsets(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()
                );
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            } else {
                //noinspection deprecation
                v.setPadding(
                    insets.getSystemWindowInsetLeft(),
                    insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(),
                    insets.getSystemWindowInsetBottom()
                );
            }
            return insets;
        });

        webView = new WebView(this);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(false);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setTextZoom(100);

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                // Voice chat uses the native LiveKit Android SDK; never grant WebView media capture.
                if (request != null) request.deny();
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request != null ? request.getUrl() : null;
                String url = uri != null ? uri.toString() : "";
                if (url.startsWith("file:///android_asset/")) {
                    return false;
                }
                if (uri != null && "https".equalsIgnoreCase(uri.getScheme())) {
                    try {
                        Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                        intent.addCategory(Intent.CATEGORY_BROWSABLE);
                        startActivity(intent);
                    } catch (ActivityNotFoundException ignored) {
                        // No handler available; stay inside WebView without navigating
                    }
                    return true;
                }
                // Block all other schemes
                return true;
            }
        });

        multiplayer = new SocketMultiplayerManager(this, webView);
        voiceManager = new LiveKitVoiceManager(this, webView, multiplayer);
        webView.addJavascriptInterface(new LudoAndroidBridge(this, multiplayer, voiceManager), "AndroidBridge");
        boolean openedFromUpdateNotif = handleUpdateNotificationIntent(getIntent());
        if (!openedFromUpdateNotif) {
            handleDeepLinkIntent(getIntent());
        }

        rootContainer.addView(webView);
        setContentView(rootContainer);

        // Apply initial theme based on saved SharedPreferences before first paint
        String savedSettings = getSharedPreferences("ludo_table_prefs", MODE_PRIVATE)
            .getString("ludo_settings", "");
        boolean startDark = savedSettings != null && savedSettings.contains("\"darkTheme\":true");
        applySystemTheme(startDark);

        if (savedInstanceState == null) {
            webView.loadUrl(START_URL);
        } else {
            webView.restoreState(savedInstanceState);
        }

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView != null) {
                    webView.evaluateJavascript(
                        "if (window.LudoApp && window.LudoApp.handleBack) { window.LudoApp.handleBack(); } else { 'exit'; }",
                        value -> {
                            if ("\"exit\"".equals(value) || "null".equals(value)) {
                                finish();
                            }
                        }
                    );
                } else {
                    finish();
                }
            }
        });

        if (!openedFromUpdateNotif) {
            UpdateChecker.checkForUpdate(this);
        }
    }

    public void requestNotificationPermissionOnce() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        if (isFinishing() || isDestroyed()) return;
        if (!UpdateNotificationManager.shouldRequestPermission(this)) return;
        UpdateNotificationManager.markPermissionRequested(this);
        notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS);
    }

    public void requestMicrophonePermission() {
        if (isFinishing() || isDestroyed() || voiceManager == null) return;
        if (voiceManager.hasMicPermission()) {
            voiceManager.onMicPermissionResult(true, false);
            return;
        }
        boolean askedBefore = voiceManager.wasMicPermissionRequested();
        boolean showRationale = ActivityCompat.shouldShowRequestPermissionRationale(this, Manifest.permission.RECORD_AUDIO);
        if (askedBefore && !showRationale) {
            voiceManager.onMicPermissionResult(false, true);
            return;
        }
        voiceManager.markMicPermissionRequested();
        micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO);
    }

    public void openAppSettings() {
        try {
            Intent intent = new Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + getPackageName())
            );
            startActivity(intent);
        } catch (Throwable ignored) {
            Toast.makeText(this, "Open Android Settings to enable microphone access.", Toast.LENGTH_SHORT).show();
        }
    }

    public boolean isDarkTheme() {
        return currentDark;
    }

    public void applySystemTheme(boolean isDark) {
        currentDark = isDark;
        int bgColor = Color.parseColor(isDark ? DARK_BG : LIGHT_BG);
        if (rootContainer != null) rootContainer.setBackgroundColor(bgColor);
        if (webView != null) webView.setBackgroundColor(bgColor);

        Window window = getWindow();
        if (window == null) return;
        window.getDecorView().setBackgroundColor(bgColor);

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            //noinspection deprecation
            window.setStatusBarColor(bgColor);
            //noinspection deprecation
            window.setNavigationBarColor(bgColor);
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(isDark ? 0 : mask, mask);
            }
        } else {
            View decor = window.getDecorView();
            //noinspection deprecation
            int flags = decor.getSystemUiVisibility();
            if (isDark) {
                //noinspection deprecation
                flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    //noinspection deprecation
                    flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                }
            } else {
                //noinspection deprecation
                flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    //noinspection deprecation
                    flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                }
            }
            //noinspection deprecation
            decor.setSystemUiVisibility(flags);
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (voiceManager != null) {
            voiceManager.onPause();
        }
        if (getWindow() != null) {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
        if (webView != null) {
            webView.evaluateJavascript("if (window.LudoApp && window.LudoApp.onPause) window.LudoApp.onPause();", null);
            webView.onPause();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (!handleUpdateNotificationIntent(intent)) {
            handleDeepLinkIntent(intent);
        }
    }

    private boolean handleUpdateNotificationIntent(Intent intent) {
        if (intent == null) return false;
        String action = intent.getStringExtra(UpdateNotificationManager.EXTRA_UPDATE_ACTION);
        if (action == null || action.isEmpty()) {
            action = intent.getAction();
        }
        boolean showDialog = UpdateNotificationManager.ACTION_SHOW_UPDATE_DIALOG.equals(action);
        boolean autoDownload = UpdateNotificationManager.ACTION_DOWNLOAD_UPDATE.equals(action);
        if (!showDialog && !autoDownload) return false;

        String tag = intent.getStringExtra(UpdateNotificationManager.EXTRA_UPDATE_TAG);
        UpdateChecker.queueNotificationAction(tag, autoDownload);
        // Clear action/extras so configuration changes do not replay the notification intent
        intent.setAction(Intent.ACTION_MAIN);
        intent.removeExtra(UpdateNotificationManager.EXTRA_UPDATE_ACTION);
        intent.removeExtra(UpdateNotificationManager.EXTRA_UPDATE_TAG);
        return true;
    }

    private void handleDeepLinkIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        Uri data = intent.getData();
        if (data == null || multiplayer == null) return;

        String scheme = data.getScheme();
        String host = data.getHost();
        String path = data.getPath();
        String rawCode = null;

        if ("https".equalsIgnoreCase(scheme)) {
            boolean validHost = host != null && (
                host.equalsIgnoreCase("ludox-server-5ey5.onrender.com")
                    || host.equalsIgnoreCase("play.ludox.app")
            );
            if (!validHost || path == null || !path.startsWith("/join/")) return;
            rawCode = path.substring("/join/".length()).trim();
        } else if ("ludox".equalsIgnoreCase(scheme) && "join".equalsIgnoreCase(host)) {
            rawCode = path == null ? "" : path.replaceFirst("^/+", "").trim();
        } else {
            return;
        }

        int slash = rawCode.indexOf('/');
        if (slash >= 0) rawCode = rawCode.substring(0, slash);

        if (rawCode.matches("\\d{6}")) {
            multiplayer.setPendingInviteCode(rawCode);
        } else {
            multiplayer.setPendingInviteCode("INVALID");
        }
        // Consume intent URI so configuration changes do not replay the same deep link
        intent.setData(null);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (multiplayer != null) {
            multiplayer.onResume();
        }
        if (voiceManager != null) {
            voiceManager.onResume();
        }
        if (webView != null) {
            webView.onResume();
            webView.evaluateJavascript("if (window.LudoApp && window.LudoApp.onResume) window.LudoApp.onResume();", null);
        }
        applySystemTheme(currentDark);
        UpdateChecker.onResume(this);
    }

    @Override
    protected void onDestroy() {
        UpdateChecker.dismissActiveDialog();
        if (voiceManager != null) {
            voiceManager.destroy();
            voiceManager = null;
        }
        if (multiplayer != null) {
            multiplayer.destroy();
            multiplayer = null;
        }
        if (webView != null) {
            webView.stopLoading();
            webView.removeJavascriptInterface("AndroidBridge");
            if (rootContainer != null) rootContainer.removeView(webView);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
