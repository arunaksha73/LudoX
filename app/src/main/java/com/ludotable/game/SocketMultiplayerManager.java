package com.ludotable.game;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import io.socket.client.Ack;
import io.socket.client.IO;
import io.socket.client.Socket;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.List;
import javax.net.ssl.SSLException;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Native Socket.IO multiplayer client bridged into the offline-hardened WebView.
 * Persists playerId and secure reconnectToken in SharedPreferences (never relies on socket.id).
 * Queues outbound actions while connecting/authenticating so taps never fail prematurely.
 */
public class SocketMultiplayerManager {

    private static final String PREFS_NAME = "ludo_table_prefs";
    private static final String KEY_PLAYER_ID = "mp_player_id";
    private static final String KEY_RECONNECT_TOKEN = "mp_reconnect_token";
    private static final String KEY_ACTIVE_ROOM = "mp_active_room_code";
    private static final long CONNECT_TIMEOUT_MS = 45_000L;
    private static final long WAKE_UP_HINT_MS = 4_500L;

    private final MainActivity activity;
    private final WebView webView;
    private final SharedPreferences prefs;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final List<PendingEmit> pendingEmits = new ArrayList<>();

    private Socket socket;
    private volatile boolean isConnected = false;
    private volatile boolean isAuthenticated = false;
    private volatile boolean isConnecting = false;
    private volatile boolean isNetworkAvailable = true;
    private volatile boolean destroyed = false;
    private volatile String lastConnState = "idle"; // idle | connecting | connected | error | no-net
    private volatile String lastConnError = "";
    private volatile String latestName = "Player";
    private volatile String latestAvatar = "crown";
    private volatile String pendingInviteCode = null;
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;

    private final Runnable wakeUpHintTask = () -> {
        synchronized (SocketMultiplayerManager.this) {
            if (!isAuthenticated && isConnecting) {
                try {
                    String payload = new JSONObject()
                        .put("serverUrl", OnlineConfig.SERVER_URL)
                        .put("message", "Waking up LudoX server… this can take up to 45s on first load.")
                        .toString();
                    dispatchEvent("connecting", payload);
                } catch (JSONException ignored) {}
            }
        }
    };

    private final Runnable connectTimeoutTask = () -> {
        synchronized (SocketMultiplayerManager.this) {
            if (!isAuthenticated && isConnecting) {
                isConnecting = false;
                String msg = "Timed out reaching " + OnlineConfig.SERVER_URL
                    + ". The server may still be waking up — tap Retry in a moment.";
                lastConnState = "error";
                lastConnError = msg;
                failPendingEmits(msg);
                dispatchConnection(false);
                dispatchEvent("connect_error", errorJson(msg));
            }
        }
    };

    private static final class PendingEmit {
        final String event;
        final String actionKey;
        final PayloadSupplier supplier;
        @Nullable final ResultHook hook;
        Runnable timeoutTask;

        PendingEmit(String event, String actionKey, PayloadSupplier supplier, @Nullable ResultHook hook) {
            this.event = event;
            this.actionKey = actionKey;
            this.supplier = supplier;
            this.hook = hook;
        }
    }

    public SocketMultiplayerManager(MainActivity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
        this.prefs = activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        registerNetworkMonitor();
    }

    public String getPlayerId() {
        return prefs.getString(KEY_PLAYER_ID, "");
    }

    // Package-private: used only by LiveKitVoiceManager to authenticate POST /api/livekit/token natively.
    String getReconnectToken() {
        return prefs.getString(KEY_RECONNECT_TOKEN, "");
    }

    public String getActiveRoomCode() {
        return prefs.getString(KEY_ACTIVE_ROOM, "");
    }

    public boolean isConnected() {
        return isConnected && isAuthenticated;
    }

    public boolean isNetworkAvailable() {
        return isNetworkAvailable;
    }

    public String getConnectionState() {
        if (!isNetworkAvailable) return "no-net";
        if (isConnected && isAuthenticated) return "connected";
        if (isConnecting) return "connecting";
        return lastConnState;
    }

    public String getConnectionError() {
        return lastConnError;
    }

    public void setPendingInviteCode(@Nullable String roomCode) {
        if (roomCode == null) return;
        String clean = roomCode.trim();
        if (clean.matches("\\d{6}") || "INVALID".equals(clean)) {
            pendingInviteCode = clean;
            dispatchJs("window.LudoMultiplayer && window.LudoMultiplayer._onDeepLink && window.LudoMultiplayer._onDeepLink(" + JSONObject.quote(clean) + ");");
        }
    }

    @Nullable
    public String consumePendingInviteCode() {
        String code = pendingInviteCode;
        pendingInviteCode = null;
        return code;
    }

    private void registerNetworkMonitor() {
        try {
            connectivityManager = (ConnectivityManager) activity.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (connectivityManager == null) return;
            refreshNetworkFlag();

            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(@NonNull Network network) {
                    if (destroyed) return;
                    isNetworkAvailable = true;
                    dispatchEvent("network", "{\"online\":true}");
                    Socket current;
                    synchronized (SocketMultiplayerManager.this) {
                        if (destroyed) return;
                        current = socket;
                    }
                    if (current != null && !current.connected()) {
                        connect(latestName, latestAvatar, true);
                    }
                }

                @Override
                public void onLost(@NonNull Network network) {
                    if (destroyed) return;
                    // Re-check active network so Wi-Fi <-> mobile handoffs do not falsely show No Net
                    refreshNetworkFlag();
                    if (!isNetworkAvailable) {
                        synchronized (SocketMultiplayerManager.this) {
                            if (destroyed) return;
                            isConnected = false;
                            isAuthenticated = false;
                            isConnecting = false;
                            lastConnState = "no-net";
                            lastConnError = "No internet connection.";
                            mainHandler.removeCallbacks(wakeUpHintTask);
                            mainHandler.removeCallbacks(connectTimeoutTask);
                            failPendingEmits("No internet connection.");
                        }
                        dispatchEvent("network", "{\"online\":false}");
                        dispatchConnection(false);
                    }
                }
            };
            NetworkRequest req = new NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .build();
            connectivityManager.registerNetworkCallback(req, networkCallback);
        } catch (Throwable ignored) {
            // Gracefully continue without callback if restricted by OEM
        }
    }

    private void refreshNetworkFlag() {
        if (connectivityManager == null) return;
        try {
            Network active = connectivityManager.getActiveNetwork();
            NetworkCapabilities caps = active != null ? connectivityManager.getNetworkCapabilities(active) : null;
            isNetworkAvailable = caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Throwable ignored) {
            isNetworkAvailable = true;
        }
    }

    public synchronized void connect(String playerName, String avatar) {
        connect(playerName, avatar, false);
    }

    public synchronized void connect(String playerName, String avatar, boolean forceRetry) {
        if (destroyed) return;
        if (playerName != null && !playerName.trim().isEmpty()) {
            latestName = playerName.trim();
        }
        if (avatar != null && !avatar.trim().isEmpty()) {
            latestAvatar = avatar.trim();
        }
        refreshNetworkFlag();
        if (!isNetworkAvailable) {
            isConnecting = false;
            lastConnState = "no-net";
            lastConnError = "No internet connection. Please check your network.";
            dispatchEvent("network", "{\"online\":false}");
            dispatchEvent("error", errorJson(lastConnError));
            return;
        }
        try {
            if (socket == null) {
                URI serverUri = URI.create(OnlineConfig.SERVER_URL);
                IO.Options opts = IO.Options.builder()
                    .setForceNew(false)
                    .setReconnection(true)
                    .setReconnectionAttempts(Integer.MAX_VALUE)
                    .setReconnectionDelay(1000)
                    .setReconnectionDelayMax(5000)
                    .setTimeout(25000)
                    // Start with HTTPS polling handshake then upgrade cleanly to WSS (Socket.IO v4 standard)
                    .setTransports(new String[]{"polling", "websocket"})
                    .build();
                socket = IO.socket(serverUri, opts);
                attachListeners(socket);
            }

            if (isConnected && isAuthenticated && !forceRetry) {
                dispatchConnection(true);
                return;
            }

            if (forceRetry && !socket.connected()) {
                socket.disconnect();
            }

            if (!socket.connected()) {
                isConnecting = true;
                lastConnState = "connecting";
                lastConnError = "";
                mainHandler.removeCallbacks(wakeUpHintTask);
                mainHandler.removeCallbacks(connectTimeoutTask);
                mainHandler.postDelayed(wakeUpHintTask, WAKE_UP_HINT_MS);
                mainHandler.postDelayed(connectTimeoutTask, CONNECT_TIMEOUT_MS);
                dispatchEvent("connecting", "{\"serverUrl\":" + JSONObject.quote(OnlineConfig.SERVER_URL) + "}");
                socket.connect();
            } else if (!isAuthenticated) {
                isConnecting = true;
                lastConnState = "connecting";
                authenticateSession(latestName, latestAvatar);
            }
        } catch (Throwable t) {
            isConnecting = false;
            String msg = "Cannot reach " + OnlineConfig.SERVER_URL + ": " + safeMsg(t);
            lastConnState = "error";
            lastConnError = msg;
            failPendingEmits(msg);
            dispatchEvent("connect_error", errorJson(msg));
        }
    }

    private void attachListeners(Socket s) {
        s.on(Socket.EVENT_CONNECT, args -> {
            synchronized (SocketMultiplayerManager.this) {
                isConnected = true;
                lastConnError = "";
            }
            authenticateSession(latestName, latestAvatar);
        });

        s.on(Socket.EVENT_DISCONNECT, args -> {
            synchronized (SocketMultiplayerManager.this) {
                isConnected = false;
                isAuthenticated = false;
                isConnecting = false;
                lastConnState = isNetworkAvailable ? "connecting" : "no-net";
            }
            dispatchConnection(false);
        });

        s.on(Socket.EVENT_CONNECT_ERROR, args -> {
            String msg = formatConnectError(args);
            synchronized (SocketMultiplayerManager.this) {
                isConnected = false;
                isAuthenticated = false;
                isConnecting = false;
                lastConnState = isNetworkAvailable ? "error" : "no-net";
                lastConnError = msg;
                mainHandler.removeCallbacks(wakeUpHintTask);
                mainHandler.removeCallbacks(connectTimeoutTask);
                failPendingEmits(msg);
            }
            dispatchConnection(false);
            dispatchEvent("connect_error", errorJson(msg));
        });

        s.on("room:state", args -> forwardJsonEvent("room:state", args));
        s.on("room:reaction", args -> forwardJsonEvent("room:reaction", args));
        s.on("chat:message", args -> forwardJsonEvent("chat:message", args));
        s.on("chat:history", args -> forwardJsonEvent("chat:history", args));
        s.on("chat:error", args -> forwardJsonEvent("chat:error", args));
        s.on("room:expired", args -> {
            prefs.edit().remove(KEY_ACTIVE_ROOM).apply();
            forwardJsonEvent("room:expired", args);
        });
        s.on("game:started", args -> forwardJsonEvent("game:started", args));
        s.on("game:rolled", args -> forwardJsonEvent("game:rolled", args));
        s.on("game:moved", args -> forwardJsonEvent("game:moved", args));
        s.on("game:finished", args -> {
            prefs.edit().remove(KEY_ACTIVE_ROOM).apply();
            forwardJsonEvent("game:finished", args);
        });
        s.on("turn:skipped", args -> forwardJsonEvent("turn:skipped", args));
        s.on("player:disconnected", args -> forwardJsonEvent("player:disconnected", args));
        s.on("player:reconnected", args -> forwardJsonEvent("player:reconnected", args));
        s.on("matchmaking:matched", args -> {
            if (args.length > 0 && args[0] instanceof JSONObject) {
                JSONObject room = ((JSONObject) args[0]).optJSONObject("room");
                if (room != null) {
                    String code = room.optString("roomCode", "");
                    if (!code.isEmpty()) prefs.edit().putString(KEY_ACTIVE_ROOM, code).apply();
                }
            }
            forwardJsonEvent("matchmaking:matched", args);
        });
        s.on("matchmaking:queue", args -> forwardJsonEvent("matchmaking:queue", args));
    }

    private void authenticateSession(String name, String avatar) {
        Socket current;
        synchronized (this) {
            if (destroyed) return;
            current = socket;
        }
        if (current == null || !current.connected()) return;
        try {
            JSONObject payload = new JSONObject();
            String savedId = prefs.getString(KEY_PLAYER_ID, "");
            String savedToken = prefs.getString(KEY_RECONNECT_TOKEN, "");
            if (!savedId.isEmpty() && !savedToken.isEmpty()) {
                payload.put("playerId", savedId);
                payload.put("reconnectToken", savedToken);
            }
            payload.put("name", name != null && !name.trim().isEmpty() ? name.trim() : "Player");
            payload.put("avatar", avatar != null && !avatar.trim().isEmpty() ? avatar.trim() : "crown");

            current.emit("session:auth", payload, (Ack) ackArgs -> {
                JSONObject res = firstJson(ackArgs);
                if (res != null && res.optBoolean("ok", false)) {
                    String pid = res.optString("playerId", "");
                    String tok = res.optString("reconnectToken", "");
                    String activeRoom = res.isNull("activeRoomCode") ? "" : res.optString("activeRoomCode", "");
                    SharedPreferences.Editor ed = prefs.edit();
                    if (!pid.isEmpty()) ed.putString(KEY_PLAYER_ID, pid);
                    if (!tok.isEmpty()) ed.putString(KEY_RECONNECT_TOKEN, tok);
                    if (!activeRoom.isEmpty()) ed.putString(KEY_ACTIVE_ROOM, activeRoom);
                    else ed.remove(KEY_ACTIVE_ROOM);
                    ed.apply();

                    synchronized (SocketMultiplayerManager.this) {
                        isAuthenticated = true;
                        isConnecting = false;
                        lastConnState = "connected";
                        lastConnError = "";
                        mainHandler.removeCallbacks(wakeUpHintTask);
                        mainHandler.removeCallbacks(connectTimeoutTask);
                    }
                    dispatchConnection(true);
                    dispatchEvent("auth:ready", res.toString());
                    flushPendingEmits();

                    if (!activeRoom.isEmpty()) {
                        reconnectRoom(activeRoom);
                    }
                } else {
                    String msg = res != null && res.has("error")
                        ? res.optString("error", "Session authentication failed.")
                        : "Session authentication failed.";
                    synchronized (SocketMultiplayerManager.this) {
                        isAuthenticated = false;
                        isConnecting = false;
                        lastConnState = "error";
                        lastConnError = msg;
                        mainHandler.removeCallbacks(wakeUpHintTask);
                        mainHandler.removeCallbacks(connectTimeoutTask);
                        failPendingEmits(msg);
                    }
                    dispatchEvent("auth:error", res != null ? res.toString() : errorJson(msg));
                }
            });
        } catch (JSONException e) {
            synchronized (SocketMultiplayerManager.this) {
                isConnecting = false;
                lastConnState = "error";
                lastConnError = "Failed to build auth payload.";
            }
            dispatchEvent("auth:error", errorJson("Failed to build auth payload."));
        }
    }

    public void createRoom(String name, String avatar, int maxPlayers, String rulesJson) {
        if (name != null && !name.trim().isEmpty()) latestName = name.trim();
        if (avatar != null && !avatar.trim().isEmpty()) latestAvatar = avatar.trim();
        emitWithEnsureAuth("room:create", "create", () -> {
            JSONObject payload = new JSONObject();
            payload.put("name", name);
            payload.put("avatar", avatar);
            payload.put("maxPlayers", maxPlayers);
            if (rulesJson != null && !rulesJson.isEmpty()) {
                payload.put("rules", new JSONObject(rulesJson));
            }
            return payload;
        }, res -> {
            if (res.optBoolean("ok", false)) {
                String code = res.optString("roomCode", "");
                if (!code.isEmpty()) prefs.edit().putString(KEY_ACTIVE_ROOM, code).apply();
            }
        });
    }

    public void joinRoom(String roomCode, String name, String avatar) {
        if (name != null && !name.trim().isEmpty()) latestName = name.trim();
        if (avatar != null && !avatar.trim().isEmpty()) latestAvatar = avatar.trim();
        emitWithEnsureAuth("room:join", "join", () -> {
            JSONObject payload = new JSONObject();
            payload.put("roomCode", roomCode == null ? "" : roomCode.trim());
            payload.put("name", name);
            payload.put("avatar", avatar);
            return payload;
        }, res -> {
            if (res.optBoolean("ok", false)) {
                JSONObject room = res.optJSONObject("room");
                if (room != null) {
                    String code = room.optString("roomCode", "");
                    if (!code.isEmpty()) prefs.edit().putString(KEY_ACTIVE_ROOM, code).apply();
                }
            }
        });
    }

    public void reconnectRoom(String roomCode) {
        String pid = prefs.getString(KEY_PLAYER_ID, "");
        String tok = prefs.getString(KEY_RECONNECT_TOKEN, "");
        if (pid.isEmpty() || tok.isEmpty()) {
            dispatchAction("reconnect", false, errorJson("No saved session found."));
            return;
        }
        emitWithEnsureAuth("room:reconnect", "reconnect", () -> {
            JSONObject payload = new JSONObject();
            payload.put("roomCode", roomCode == null ? "" : roomCode.trim());
            payload.put("playerId", pid);
            payload.put("reconnectToken", tok);
            return payload;
        }, res -> {
            if (!res.optBoolean("ok", false)) {
                prefs.edit().remove(KEY_ACTIVE_ROOM).apply();
            }
        });
    }

    public void setReady(boolean ready) {
        emitSimple("room:ready", "ready", () -> new JSONObject().put("ready", ready));
    }

    public void leaveRoom() {
        prefs.edit().remove(KEY_ACTIVE_ROOM).apply();
        Socket current;
        synchronized (this) {
            current = destroyed ? null : socket;
        }
        if (current == null || !current.connected()) {
            dispatchAction("leave", true, "{\"ok\":true}");
            return;
        }
        current.emit("room:leave", new JSONObject(), (Ack) ackArgs -> {
            JSONObject res = firstJson(ackArgs);
            dispatchAction("leave", res == null || res.optBoolean("ok", true), res != null ? res.toString() : "{\"ok\":true}");
        });
    }

    public void startGame() {
        emitSimple("room:start", "start", JSONObject::new);
    }

    public void rollDice(String actionId) {
        emitSimple("game:roll", "roll", () -> new JSONObject().put("actionId", actionId));
    }

    public void movePawn(int pawnIdx, String actionId) {
        emitSimple("game:move", "move", () -> {
            JSONObject o = new JSONObject();
            o.put("pawnIdx", pawnIdx);
            o.put("actionId", actionId);
            return o;
        });
    }

    public void sendReaction(String reactionId) {
        emitSimple("room:reaction", "reaction", () -> new JSONObject().put("reactionId", reactionId));
    }

    public void sendChatMessage(String text) {
        emitSimple("chat:send", "chat_send", () -> new JSONObject().put("text", text == null ? "" : text));
    }

    public void requestChatHistory() {
        emitSimple("chat:history:request", "chat_history", JSONObject::new);
    }

    public void joinMatchmaking(String name, String avatar, int targetPlayers, String rulesJson) {
        if (name != null && !name.trim().isEmpty()) latestName = name.trim();
        if (avatar != null && !avatar.trim().isEmpty()) latestAvatar = avatar.trim();
        emitWithEnsureAuth("matchmaking:join", "mm_join", () -> {
            JSONObject payload = new JSONObject();
            payload.put("name", name);
            payload.put("avatar", avatar);
            payload.put("targetPlayers", targetPlayers);
            if (rulesJson != null && !rulesJson.isEmpty()) {
                payload.put("rules", new JSONObject(rulesJson));
            }
            return payload;
        }, res -> {
            if (res.optBoolean("ok", false) && "matched".equals(res.optString("status"))) {
                JSONObject room = res.optJSONObject("room");
                if (room != null) {
                    String code = room.optString("roomCode", "");
                    if (!code.isEmpty()) prefs.edit().putString(KEY_ACTIVE_ROOM, code).apply();
                }
            }
        });
    }

    public void cancelMatchmaking() {
        Socket current;
        synchronized (this) {
            current = destroyed ? null : socket;
        }
        if (current == null || !current.connected()) {
            dispatchAction("mm_cancel", true, "{\"ok\":true}");
            return;
        }
        current.emit("matchmaking:cancel", new JSONObject(), (Ack) ackArgs ->
            dispatchAction("mm_cancel", true, "{\"ok\":true}")
        );
    }

    public void onResume() {
        if (destroyed) return;
        refreshNetworkFlag();
        Socket current;
        synchronized (this) {
            if (destroyed) return;
            current = socket;
        }
        if (current != null && isNetworkAvailable && !current.connected()) {
            connect(latestName, latestAvatar, false);
        }
    }

    public synchronized void destroy() {
        destroyed = true;
        mainHandler.removeCallbacksAndMessages(null);
        pendingEmits.clear();
        if (connectivityManager != null && networkCallback != null) {
            try {
                connectivityManager.unregisterNetworkCallback(networkCallback);
            } catch (Throwable ignored) {}
            networkCallback = null;
        }
        if (socket != null) {
            socket.off();
            socket.disconnect();
            socket.close();
            socket = null;
        }
        isConnected = false;
        isAuthenticated = false;
        isConnecting = false;
    }

    // ---------- Helpers ----------
    private interface PayloadSupplier {
        JSONObject build() throws JSONException;
    }

    private interface ResultHook {
        void onResult(JSONObject res);
    }

    private void emitWithEnsureAuth(
        String event,
        String actionKey,
        PayloadSupplier supplier,
        @Nullable ResultHook hook
    ) {
        refreshNetworkFlag();
        if (!isNetworkAvailable) {
            dispatchAction(actionKey, false, errorJson("No internet connection."));
            return;
        }

        boolean readyNow;
        synchronized (this) {
            readyNow = socket != null && socket.connected() && isAuthenticated;
            if (!readyNow) {
                PendingEmit item = new PendingEmit(event, actionKey, supplier, hook);
                item.timeoutTask = () -> {
                    boolean removed;
                    synchronized (SocketMultiplayerManager.this) {
                        removed = pendingEmits.remove(item);
                    }
                    if (removed) {
                        String msg = lastConnError.isEmpty()
                            ? "Server unavailable (" + OnlineConfig.SERVER_URL + "). Please try again."
                            : lastConnError;
                        dispatchAction(item.actionKey, false, errorJson(msg));
                    }
                };
                pendingEmits.add(item);
                mainHandler.postDelayed(item.timeoutTask, CONNECT_TIMEOUT_MS);
            }
        }

        if (!readyNow) {
            connect(latestName, latestAvatar, false);
            return;
        }

        sendEmitNow(new PendingEmit(event, actionKey, supplier, hook));
    }

    private void flushPendingEmits() {
        List<PendingEmit> copy;
        synchronized (this) {
            if (pendingEmits.isEmpty()) return;
            copy = new ArrayList<>(pendingEmits);
            pendingEmits.clear();
        }
        for (PendingEmit item : copy) {
            if (item.timeoutTask != null) mainHandler.removeCallbacks(item.timeoutTask);
            sendEmitNow(item);
        }
    }

    private void failPendingEmits(String errorMsg) {
        List<PendingEmit> copy;
        synchronized (this) {
            if (pendingEmits.isEmpty()) return;
            copy = new ArrayList<>(pendingEmits);
            pendingEmits.clear();
        }
        for (PendingEmit item : copy) {
            if (item.timeoutTask != null) mainHandler.removeCallbacks(item.timeoutTask);
            dispatchAction(item.actionKey, false, errorJson(errorMsg));
        }
    }

    private void sendEmitNow(PendingEmit item) {
        Socket current;
        synchronized (this) {
            current = destroyed ? null : socket;
        }
        if (current == null || !current.connected()) {
            dispatchAction(item.actionKey, false, errorJson("Not connected to LudoX server."));
            return;
        }
        try {
            JSONObject payload = item.supplier.build();
            current.emit(item.event, payload, (Ack) ackArgs -> {
                JSONObject res = firstJson(ackArgs);
                boolean ok = res != null && res.optBoolean("ok", false);
                if (res != null && item.hook != null) item.hook.onResult(res);
                dispatchAction(item.actionKey, ok, res != null ? res.toString() : errorJson("No response from LudoX server."));
            });
        } catch (JSONException e) {
            dispatchAction(item.actionKey, false, errorJson("Invalid request data."));
        }
    }

    private void emitSimple(String event, String actionKey, PayloadSupplier supplier) {
        emitWithEnsureAuth(event, actionKey, supplier, null);
    }

    private String formatConnectError(Object[] args) {
        Throwable cause = null;
        if (args != null && args.length > 0 && args[0] instanceof Throwable) {
            cause = (Throwable) args[0];
        }
        Throwable root = cause;
        while (root != null && root.getCause() != null) {
            root = root.getCause();
        }
        if (root instanceof UnknownHostException) {
            return "Server address not found (" + OnlineConfig.SERVER_URL + "). Backend may not be deployed yet.";
        }
        if (root instanceof ConnectException) {
            return "Could not connect to LudoX server (" + OnlineConfig.SERVER_URL + ").";
        }
        if (root instanceof SocketTimeoutException) {
            return "Connection timed out while reaching " + OnlineConfig.SERVER_URL + ".";
        }
        if (root instanceof SSLException) {
            return "Secure SSL connection failed for " + OnlineConfig.SERVER_URL + ".";
        }
        if (cause != null) {
            return "Unable to reach LudoX server: " + safeMsg(cause);
        }
        return "Unable to connect to LudoX server (" + OnlineConfig.SERVER_URL + ").";
    }

    @Nullable
    private static JSONObject firstJson(Object[] args) {
        if (args != null && args.length > 0 && args[0] instanceof JSONObject) {
            return (JSONObject) args[0];
        }
        return null;
    }

    private void forwardJsonEvent(String eventName, Object[] args) {
        String json = "{}";
        if (args != null && args.length > 0 && args[0] != null) {
            json = args[0].toString();
        }
        dispatchEvent(eventName, json);
    }

    private void dispatchConnection(boolean connected) {
        dispatchJs("window.LudoMultiplayer && window.LudoMultiplayer._onConnectionChange && window.LudoMultiplayer._onConnectionChange(" + connected + ");");
    }

    private void dispatchEvent(String eventName, String jsonPayload) {
        dispatchJs(
            "window.LudoMultiplayer && window.LudoMultiplayer._onEvent && window.LudoMultiplayer._onEvent("
                + JSONObject.quote(eventName) + "," + JSONObject.quote(jsonPayload != null ? jsonPayload : "{}") + ");"
        );
    }

    private void dispatchAction(String action, boolean ok, String jsonPayload) {
        dispatchJs(
            "window.LudoMultiplayer && window.LudoMultiplayer._onActionResult && window.LudoMultiplayer._onActionResult("
                + JSONObject.quote(action) + "," + ok + "," + JSONObject.quote(jsonPayload != null ? jsonPayload : "{}") + ");"
        );
    }

    private void dispatchJs(String script) {
        if (destroyed) return;
        activity.runOnUiThread(() -> {
            if (!destroyed && !activity.isFinishing() && !activity.isDestroyed() && webView != null) {
                webView.evaluateJavascript(script, null);
            }
        });
    }

    private static String safeMsg(Throwable t) {
        return t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName();
    }

    private static String errorJson(String msg) {
        try {
            return new JSONObject().put("ok", false).put("error", msg).toString();
        } catch (JSONException e) {
            return "{\"ok\":false,\"error\":\"Unknown error\"}";
        }
    }
}
