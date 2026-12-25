package com.ludotable.game;

import android.content.Context;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseUser;
import com.google.firebase.database.DataSnapshot;
import com.google.firebase.database.DatabaseError;
import com.google.firebase.database.DatabaseReference;
import com.google.firebase.database.FirebaseDatabase;
import com.google.firebase.database.MutableData;
import com.google.firebase.database.ServerValue;
import com.google.firebase.database.Transaction;
import com.google.firebase.database.ValueEventListener;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Native Firebase Anonymous Auth + Realtime Database manager for Online Multiplayer.
 * Keeps WebView strictly offline (setBlockNetworkLoads = true) with zero external CDNs.
 */
public class FirebaseMultiplayerManager {

    private static final String CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    private static final List<String> SEAT_COLORS = Arrays.asList("red", "green", "yellow", "blue");
    private static final int MAX_PLAYERS = 4;
    private static final int MAX_CREATE_RETRIES = 6;
    private static final long TURN_TIMEOUT_GUARD_MS = 28500L;

    private final MainActivity activity;
    private final WebView webView;
    private final SecureRandom rng = new SecureRandom();

    private FirebaseAuth auth;
    private FirebaseDatabase database;
    private DatabaseReference roomsRef;
    private DatabaseReference connectedRef;
    private DatabaseReference offsetRef;
    private ValueEventListener connectedListener;
    private ValueEventListener offsetListener;

    private String activeRoomCode;
    private ValueEventListener roomListener;
    private boolean initialized = false;
    private boolean isConnected = false;
    private long serverTimeOffsetMs = 0L;

    public FirebaseMultiplayerManager(MainActivity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
    }

    public boolean isConfigured() {
        return !FirebaseApp.getApps(activity).isEmpty() || FirebaseConfig.isConfigured();
    }

    public long getServerTimeOffsetMs() {
        return serverTimeOffsetMs;
    }

    @Nullable
    public String getCurrentUid() {
        if (auth == null) return null;
        FirebaseUser user = auth.getCurrentUser();
        return user != null ? user.getUid() : null;
    }

    private boolean ensureInitialized() {
        if (initialized && auth != null && database != null) return true;
        try {
            Context appCtx = activity.getApplicationContext();
            FirebaseApp app;
            if (!FirebaseApp.getApps(appCtx).isEmpty()) {
                app = FirebaseApp.getInstance();
            } else if (FirebaseConfig.isConfigured()) {
                FirebaseOptions options = new FirebaseOptions.Builder()
                    .setApiKey(FirebaseConfig.API_KEY)
                    .setApplicationId(FirebaseConfig.APPLICATION_ID)
                    .setProjectId(FirebaseConfig.PROJECT_ID)
                    .setDatabaseUrl(FirebaseConfig.DATABASE_URL)
                    .build();
                app = FirebaseApp.initializeApp(appCtx, options);
            } else {
                return false;
            }
            if (app == null) return false;
            auth = FirebaseAuth.getInstance(app);
            database = FirebaseConfig.isConfigured()
                ? FirebaseDatabase.getInstance(app, FirebaseConfig.DATABASE_URL)
                : FirebaseDatabase.getInstance(app);
            roomsRef = database.getReference("rooms");
            connectedRef = database.getReference(".info/connected");
            offsetRef = database.getReference(".info/serverTimeOffset");
            attachGlobalListeners();
            initialized = true;
            return true;
        } catch (Throwable t) {
            dispatchError("init", "Firebase init failed: " + safeMsg(t));
            return false;
        }
    }

    private void attachGlobalListeners() {
        if (connectedListener == null && connectedRef != null) {
            connectedListener = new ValueEventListener() {
                @Override
                public void onDataChange(@NonNull DataSnapshot snapshot) {
                    Boolean conn = snapshot.getValue(Boolean.class);
                    isConnected = Boolean.TRUE.equals(conn);
                    dispatchJs("window.LudoMultiplayer && window.LudoMultiplayer._onConnectionChange && window.LudoMultiplayer._onConnectionChange(" + isConnected + ");");
                    if (isConnected && activeRoomCode != null) {
                        registerPresence(activeRoomCode);
                    }
                }

                @Override
                public void onCancelled(@NonNull DatabaseError error) {
                    // Ignore transient listener cancellations
                }
            };
            connectedRef.addValueEventListener(connectedListener);
        }

        if (offsetListener == null && offsetRef != null) {
            offsetListener = new ValueEventListener() {
                @Override
                public void onDataChange(@NonNull DataSnapshot snapshot) {
                    Long offset = snapshot.getValue(Long.class);
                    if (offset != null) {
                        serverTimeOffsetMs = offset;
                        dispatchJs("window.LudoMultiplayer && window.LudoMultiplayer._onServerTimeOffset && window.LudoMultiplayer._onServerTimeOffset(" + serverTimeOffsetMs + ");");
                    }
                }

                @Override
                public void onCancelled(@NonNull DatabaseError error) {}
            };
            offsetRef.addValueEventListener(offsetListener);
        }
    }

    private interface AuthCallback {
        void onReady(@NonNull String uid);
    }

    private void ensureSignedIn(String action, AuthCallback callback) {
        if (!ensureInitialized()) {
            dispatchActionResult(action, false, errorJson("Firebase is not configured yet. Paste your project keys in FirebaseConfig.java."));
            return;
        }
        FirebaseUser existing = auth.getCurrentUser();
        if (existing != null) {
            dispatchAuthReady(existing.getUid());
            callback.onReady(existing.getUid());
            return;
        }
        auth.signInAnonymously()
            .addOnSuccessListener(result -> {
                FirebaseUser user = result != null ? result.getUser() : null;
                if (user != null) {
                    dispatchAuthReady(user.getUid());
                    callback.onReady(user.getUid());
                } else {
                    dispatchActionResult(action, false, errorJson("Anonymous sign-in returned no user."));
                }
            })
            .addOnFailureListener(e ->
                dispatchActionResult(action, false, errorJson("Sign-in failed. Enable Anonymous Auth in Firebase Console."))
            );
    }

    public void signIn() {
        ensureSignedIn("auth", uid -> {
            try {
                JSONObject obj = new JSONObject();
                obj.put("uid", uid);
                dispatchActionResult("auth", true, obj.toString());
            } catch (JSONException ignored) {}
        });
    }

    public void createRoom(String rawName, String settingsJson) {
        final String playerName = sanitizeName(rawName);
        final Map<String, Object> roomSettings = parseSettingsMap(settingsJson);
        ensureSignedIn("create", uid -> attemptCreateRoom(uid, playerName, roomSettings, 0));
    }

    private void attemptCreateRoom(String uid, String playerName, Map<String, Object> roomSettings, int attempt) {
        if (attempt >= MAX_CREATE_RETRIES) {
            dispatchActionResult("create", false, errorJson("Could not generate a unique room code. Try again."));
            return;
        }
        final String code = generateRoomCode();
        final DatabaseReference ref = roomsRef.child(code);
        final String[] failReason = new String[1];

        ref.runTransaction(new Transaction.Handler() {
            @NonNull
            @Override
            public Transaction.Result doTransaction(@NonNull MutableData currentData) {
                if (currentData.getValue() != null) {
                    failReason[0] = "collision";
                    return Transaction.abort();
                }
                Map<String, Object> player = new HashMap<>();
                player.put("uid", uid);
                player.put("name", playerName);
                player.put("color", "red");
                player.put("seatIndex", 0);
                player.put("tokens", Arrays.asList(-1, -1, -1, -1));
                player.put("captures", 0);
                player.put("online", true);
                player.put("lastSeen", ServerValue.TIMESTAMP);

                Map<String, Object> players = new HashMap<>();
                players.put(uid, player);

                Map<String, Object> room = new HashMap<>();
                room.put("roomCode", code);
                room.put("status", "waiting");
                room.put("hostId", uid);
                room.put("currentTurn", uid);
                room.put("turnOrder", Collections.singletonList(uid));
                room.put("diceValue", null);
                room.put("consecutiveSixes", 0);
                room.put("phase", "ROLLING");
                room.put("turnNumber", 1);
                room.put("turnStartedAt", ServerValue.TIMESTAMP);
                room.put("winnerId", null);
                room.put("settings", roomSettings);
                room.put("players", players);
                room.put("updatedAt", ServerValue.TIMESTAMP);

                currentData.setValue(room);
                return Transaction.success(currentData);
            }

            @Override
            public void onComplete(@Nullable DatabaseError error, boolean committed, @Nullable DataSnapshot snapshot) {
                if (error != null) {
                    dispatchActionResult("create", false, errorJson(friendlyDbError(error)));
                    return;
                }
                if (!committed) {
                    if ("collision".equals(failReason[0])) {
                        attemptCreateRoom(uid, playerName, roomSettings, attempt + 1);
                    } else {
                        dispatchActionResult("create", false, errorJson("Room creation aborted. Check Database Rules."));
                    }
                    return;
                }
                subscribeToRoom(code);
                try {
                    JSONObject res = new JSONObject();
                    res.put("roomCode", code);
                    res.put("uid", uid);
                    dispatchActionResult("create", true, res.toString());
                } catch (JSONException ignored) {}
            }
        });
    }

    public void joinRoom(String rawCode, String rawName) {
        final String code = sanitizeCode(rawCode);
        if (code == null) {
            dispatchActionResult("join", false, errorJson("Enter a valid 6-character room code."));
            return;
        }
        final String playerName = sanitizeName(rawName);

        ensureSignedIn("join", uid -> {
            final DatabaseReference ref = roomsRef.child(code);
            final String[] rejectMsg = new String[1];

            ref.runTransaction(new Transaction.Handler() {
                @NonNull
                @Override
                public Transaction.Result doTransaction(@NonNull MutableData currentData) {
                    if (currentData.getValue() == null) {
                        rejectMsg[0] = "Room not found. Check the code and try again.";
                        return Transaction.abort();
                    }
                    String status = stringVal(currentData.child("status").getValue(), "waiting");
                    MutableData playersNode = currentData.child("players");
                    boolean alreadyMember = playersNode.hasChild(uid);

                    if (alreadyMember) {
                        // Clean reconnect into waiting or active match
                        MutableData me = playersNode.child(uid);
                        me.child("online").setValue(true);
                        me.child("lastSeen").setValue(ServerValue.TIMESTAMP);
                        if ("waiting".equals(status)) {
                            me.child("name").setValue(playerName);
                        }
                        currentData.child("updatedAt").setValue(ServerValue.TIMESTAMP);
                        return Transaction.success(currentData);
                    }

                    if (!"waiting".equals(status)) {
                        rejectMsg[0] = "That match has already started.";
                        return Transaction.abort();
                    }

                    Set<String> usedColors = new HashSet<>();
                    Set<Integer> usedSeats = new HashSet<>();
                    int count = 0;
                    for (MutableData p : playersNode.getChildren()) {
                        count++;
                        Object c = p.child("color").getValue();
                        if (c != null) usedColors.add(c.toString());
                        Long s = longVal(p.child("seatIndex").getValue());
                        if (s != null) usedSeats.add(s.intValue());
                    }

                    if (count >= MAX_PLAYERS) {
                        rejectMsg[0] = "Room is full (4/4 players).";
                        return Transaction.abort();
                    }

                    String assignedColor = "blue";
                    int assignedSeat = count;
                    for (int i = 0; i < SEAT_COLORS.size(); i++) {
                        if (!usedColors.contains(SEAT_COLORS.get(i))) {
                            assignedColor = SEAT_COLORS.get(i);
                            assignedSeat = i;
                            break;
                        }
                    }
                    if (usedSeats.contains(assignedSeat)) {
                        for (int i = 0; i < MAX_PLAYERS; i++) {
                            if (!usedSeats.contains(i)) {
                                assignedSeat = i;
                                break;
                            }
                        }
                    }

                    Map<String, Object> player = new HashMap<>();
                    player.put("uid", uid);
                    player.put("name", playerName);
                    player.put("color", assignedColor);
                    player.put("seatIndex", assignedSeat);
                    player.put("tokens", Arrays.asList(-1, -1, -1, -1));
                    player.put("captures", 0);
                    player.put("online", true);
                    player.put("lastSeen", ServerValue.TIMESTAMP);

                    playersNode.child(uid).setValue(player);

                    List<String> turnOrder = readStringList(currentData.child("turnOrder").getValue());
                    if (!turnOrder.contains(uid)) {
                        turnOrder.add(uid);
                    }
                    currentData.child("turnOrder").setValue(turnOrder);
                    currentData.child("updatedAt").setValue(ServerValue.TIMESTAMP);
                    return Transaction.success(currentData);
                }

                @Override
                public void onComplete(@Nullable DatabaseError error, boolean committed, @Nullable DataSnapshot snapshot) {
                    if (error != null) {
                        dispatchActionResult("join", false, errorJson(friendlyDbError(error)));
                        return;
                    }
                    if (!committed) {
                        dispatchActionResult("join", false, errorJson(
                            rejectMsg[0] != null ? rejectMsg[0] : "Unable to join room."
                        ));
                        return;
                    }
                    subscribeToRoom(code);
                    try {
                        JSONObject res = new JSONObject();
                        res.put("roomCode", code);
                        res.put("uid", uid);
                        dispatchActionResult("join", true, res.toString());
                    } catch (JSONException ignored) {}
                }
            });
        });
    }

    public void subscribeToRoom(String rawCode) {
        final String code = sanitizeCode(rawCode);
        if (code == null) return;
        if (!ensureInitialized()) return;

        unsubscribeInternal();
        activeRoomCode = code;

        final DatabaseReference ref = roomsRef.child(code);
        roomListener = new ValueEventListener() {
            @Override
            public void onDataChange(@NonNull DataSnapshot snapshot) {
                if (!code.equals(activeRoomCode)) return;
                if (!snapshot.exists() || snapshot.getValue() == null) {
                    dispatchJs("window.LudoMultiplayer && window.LudoMultiplayer._onRoomUpdate && window.LudoMultiplayer._onRoomUpdate(null);");
                    return;
                }
                Object serialized = toJsonCompatible(snapshot.getValue());
                if (serialized instanceof JSONObject) {
                    String json = serialized.toString();
                    dispatchJs("window.LudoMultiplayer && window.LudoMultiplayer._onRoomUpdate && window.LudoMultiplayer._onRoomUpdate(" + JSONObject.quote(json) + ");");
                }
            }

            @Override
            public void onCancelled(@NonNull DatabaseError error) {
                dispatchError("subscribe", friendlyDbError(error));
            }
        };
        ref.addValueEventListener(roomListener);

        if (isConnected) {
            registerPresence(code);
        }
    }

    public void unsubscribeFromRoom() {
        unsubscribeInternal();
        activeRoomCode = null;
    }

    private void unsubscribeInternal() {
        if (activeRoomCode != null && roomListener != null && roomsRef != null) {
            roomsRef.child(activeRoomCode).removeEventListener(roomListener);
        }
        roomListener = null;
    }

    private void registerPresence(String code) {
        String uid = getCurrentUid();
        if (uid == null || roomsRef == null || code == null) return;
        DatabaseReference playerRef = roomsRef.child(code).child("players").child(uid);
        playerRef.child("online").onDisconnect().setValue(false);
        playerRef.child("lastSeen").onDisconnect().setValue(ServerValue.TIMESTAMP);
        playerRef.child("online").setValue(true);
        playerRef.child("lastSeen").setValue(ServerValue.TIMESTAMP);
    }

    private void cancelPresence(String code) {
        String uid = getCurrentUid();
        if (uid == null || roomsRef == null || code == null) return;
        DatabaseReference playerRef = roomsRef.child(code).child("players").child(uid);
        playerRef.child("online").onDisconnect().cancel();
        playerRef.child("lastSeen").onDisconnect().cancel();
    }

    public void leaveRoom(String rawCode) {
        final String code = sanitizeCode(rawCode != null && !rawCode.isEmpty() ? rawCode : activeRoomCode);
        if (code == null) {
            unsubscribeFromRoom();
            dispatchActionResult("leave", true, "{}");
            return;
        }
        cancelPresence(code);
        unsubscribeInternal();
        if (code.equals(activeRoomCode)) {
            activeRoomCode = null;
        }
        if (!ensureInitialized()) {
            dispatchActionResult("leave", true, "{}");
            return;
        }
        final String uid = getCurrentUid();
        if (uid == null) {
            dispatchActionResult("leave", true, "{}");
            return;
        }

        roomsRef.child(code).runTransaction(new Transaction.Handler() {
            @NonNull
            @Override
            public Transaction.Result doTransaction(@NonNull MutableData currentData) {
                if (currentData.getValue() == null) {
                    return Transaction.success(currentData);
                }
                String status = stringVal(currentData.child("status").getValue(), "waiting");
                MutableData playersNode = currentData.child("players");
                if (!playersNode.hasChild(uid)) {
                    return Transaction.success(currentData);
                }

                if ("waiting".equals(status)) {
                    playersNode.child(uid).setValue(null);
                    List<String> remaining = new ArrayList<>();
                    for (MutableData p : playersNode.getChildren()) {
                        if (p.getKey() != null && !p.getKey().equals(uid)) {
                            remaining.add(p.getKey());
                        }
                    }
                    if (remaining.isEmpty()) {
                        currentData.setValue(null);
                        return Transaction.success(currentData);
                    }
                    List<String> order = readStringList(currentData.child("turnOrder").getValue());
                    order.remove(uid);
                    if (order.isEmpty()) order.addAll(remaining);
                    currentData.child("turnOrder").setValue(order);

                    String hostId = stringVal(currentData.child("hostId").getValue(), "");
                    if (uid.equals(hostId)) {
                        String nextHost = order.get(0);
                        currentData.child("hostId").setValue(nextHost);
                        currentData.child("currentTurn").setValue(nextHost);
                    }
                } else {
                    // During active/finished match, preserve player tokens for clean reconnect & auto-skip
                    playersNode.child(uid).child("online").setValue(false);
                    playersNode.child(uid).child("lastSeen").setValue(ServerValue.TIMESTAMP);
                }
                currentData.child("updatedAt").setValue(ServerValue.TIMESTAMP);
                return Transaction.success(currentData);
            }

            @Override
            public void onComplete(@Nullable DatabaseError error, boolean committed, @Nullable DataSnapshot snapshot) {
                dispatchActionResult("leave", error == null, "{}");
            }
        });
    }

    public void startGame(String rawCode) {
        final String code = sanitizeCode(rawCode);
        if (code == null) {
            dispatchActionResult("start", false, errorJson("Invalid room code."));
            return;
        }
        ensureSignedIn("start", uid -> {
            final String[] rejectMsg = new String[1];
            roomsRef.child(code).runTransaction(new Transaction.Handler() {
                @NonNull
                @Override
                public Transaction.Result doTransaction(@NonNull MutableData currentData) {
                    if (currentData.getValue() == null) {
                        rejectMsg[0] = "Room no longer exists.";
                        return Transaction.abort();
                    }
                    String status = stringVal(currentData.child("status").getValue(), "waiting");
                    String hostId = stringVal(currentData.child("hostId").getValue(), "");
                    if (!uid.equals(hostId)) {
                        rejectMsg[0] = "Only the host can start the game.";
                        return Transaction.abort();
                    }
                    if (!"waiting".equals(status)) {
                        rejectMsg[0] = "Match already started.";
                        return Transaction.abort();
                    }

                    List<Map.Entry<Integer, String>> seated = new ArrayList<>();
                    for (MutableData p : currentData.child("players").getChildren()) {
                        String pid = p.getKey();
                        if (pid == null) continue;
                        Long s = longVal(p.child("seatIndex").getValue());
                        seated.add(new java.util.AbstractMap.SimpleEntry<>(s != null ? s.intValue() : 99, pid));
                    }
                    if (seated.size() < 2) {
                        rejectMsg[0] = "Need at least 2 players to start.";
                        return Transaction.abort();
                    }
                    seated.sort((a, b) -> Integer.compare(a.getKey(), b.getKey()));
                    List<String> order = new ArrayList<>();
                    for (Map.Entry<Integer, String> entry : seated) {
                        order.add(entry.getValue());
                    }

                    currentData.child("turnOrder").setValue(order);
                    currentData.child("status").setValue("playing");
                    currentData.child("phase").setValue("ROLLING");
                    currentData.child("currentTurn").setValue(order.get(0));
                    currentData.child("turnNumber").setValue(1);
                    currentData.child("diceValue").setValue(null);
                    currentData.child("consecutiveSixes").setValue(0);
                    currentData.child("winnerId").setValue(null);
                    currentData.child("turnStartedAt").setValue(ServerValue.TIMESTAMP);
                    currentData.child("updatedAt").setValue(ServerValue.TIMESTAMP);
                    return Transaction.success(currentData);
                }

                @Override
                public void onComplete(@Nullable DatabaseError error, boolean committed, @Nullable DataSnapshot snapshot) {
                    if (error != null) {
                        dispatchActionResult("start", false, errorJson(friendlyDbError(error)));
                    } else if (!committed) {
                        dispatchActionResult("start", false, errorJson(
                            rejectMsg[0] != null ? rejectMsg[0] : "Unable to start match."
                        ));
                    } else {
                        dispatchActionResult("start", true, "{}");
                    }
                }
            });
        });
    }

    public void submitTurn(String rawCode, int expectedTurnNumber, String expectedPhase, String patchJson) {
        final String code = sanitizeCode(rawCode);
        if (code == null || patchJson == null || patchJson.isEmpty()) {
            dispatchActionResult("turn", false, errorJson("Invalid turn payload."));
            return;
        }
        final JSONObject patch;
        try {
            patch = new JSONObject(patchJson);
        } catch (JSONException e) {
            dispatchActionResult("turn", false, errorJson("Malformed turn payload."));
            return;
        }

        ensureSignedIn("turn", uid -> {
            final String[] rejectMsg = new String[1];
            roomsRef.child(code).runTransaction(new Transaction.Handler() {
                @NonNull
                @Override
                public Transaction.Result doTransaction(@NonNull MutableData currentData) {
                    if (currentData.getValue() == null) {
                        rejectMsg[0] = "Room closed.";
                        return Transaction.abort();
                    }
                    String status = stringVal(currentData.child("status").getValue(), "");
                    if (!"playing".equals(status)) {
                        rejectMsg[0] = "Match is not active.";
                        return Transaction.abort();
                    }
                    Long curTurnNum = longVal(currentData.child("turnNumber").getValue());
                    String curPhase = stringVal(currentData.child("phase").getValue(), "");
                    String curTurnUid = stringVal(currentData.child("currentTurn").getValue(), "");

                    if (curTurnNum == null || curTurnNum.intValue() != expectedTurnNumber || !curPhase.equals(expectedPhase)) {
                        rejectMsg[0] = "stale";
                        return Transaction.abort();
                    }

                    boolean isOwner = uid.equals(curTurnUid);
                    boolean allowTakeover = patch.optBoolean("allowTimeoutTakeover", false);
                    if (!isOwner) {
                        if (!allowTakeover) {
                            rejectMsg[0] = "Not your turn.";
                            return Transaction.abort();
                        }
                        Boolean activeOnline = currentData.child("players").child(curTurnUid).child("online").getValue(Boolean.class);
                        Long startedAt = longVal(currentData.child("turnStartedAt").getValue());
                        long nowServer = System.currentTimeMillis() + serverTimeOffsetMs;
                        boolean activeOffline = Boolean.FALSE.equals(activeOnline);
                        boolean timedOut = startedAt != null && (nowServer - startedAt) >= TURN_TIMEOUT_GUARD_MS;
                        if (!activeOffline && !timedOut) {
                            rejectMsg[0] = "stale";
                            return Transaction.abort();
                        }
                    }

                    // Apply authoritative state patch
                    if (patch.has("nextCurrentTurn") && !patch.isNull("nextCurrentTurn")) {
                        currentData.child("currentTurn").setValue(patch.optString("nextCurrentTurn"));
                    }
                    if (patch.has("nextPhase") && !patch.isNull("nextPhase")) {
                        currentData.child("phase").setValue(patch.optString("nextPhase"));
                    }
                    if (patch.has("nextTurnNumber")) {
                        currentData.child("turnNumber").setValue(patch.optInt("nextTurnNumber", expectedTurnNumber));
                    }
                    if (patch.has("diceValue")) {
                        currentData.child("diceValue").setValue(
                            patch.isNull("diceValue") ? null : patch.optInt("diceValue")
                        );
                    }
                    if (patch.has("consecutiveSixes")) {
                        currentData.child("consecutiveSixes").setValue(patch.optInt("consecutiveSixes", 0));
                    }
                    if (patch.has("nextStatus") && !patch.isNull("nextStatus")) {
                        currentData.child("status").setValue(patch.optString("nextStatus"));
                    }
                    if (patch.has("winnerId")) {
                        currentData.child("winnerId").setValue(
                            patch.isNull("winnerId") ? null : patch.optString("winnerId")
                        );
                    }
                    if (patch.optBoolean("resetTurnTimer", true)) {
                        currentData.child("turnStartedAt").setValue(ServerValue.TIMESTAMP);
                    }

                    JSONObject lastDice = patch.optJSONObject("lastDiceRoll");
                    if (lastDice != null) {
                        Map<String, Object> diceMap = jsonObjectToMap(lastDice);
                        diceMap.put("ts", ServerValue.TIMESTAMP);
                        currentData.child("lastDiceRoll").setValue(diceMap);
                    }
                    JSONObject lastAction = patch.optJSONObject("lastAction");
                    if (lastAction != null) {
                        Map<String, Object> actionMap = jsonObjectToMap(lastAction);
                        actionMap.put("ts", ServerValue.TIMESTAMP);
                        currentData.child("lastAction").setValue(actionMap);
                    }

                    JSONObject playerUpdates = patch.optJSONObject("playerUpdates");
                    if (playerUpdates != null) {
                        Iterator<String> keys = playerUpdates.keys();
                        while (keys.hasNext()) {
                            String pid = keys.next();
                            JSONObject pUp = playerUpdates.optJSONObject(pid);
                            if (pUp == null) continue;
                            MutableData pNode = currentData.child("players").child(pid);
                            if (pUp.has("tokens")) {
                                pNode.child("tokens").setValue(jsonToJava(pUp.opt("tokens")));
                            }
                            if (pUp.has("captures")) {
                                pNode.child("captures").setValue(pUp.optInt("captures", 0));
                            }
                        }
                    }

                    currentData.child("updatedAt").setValue(ServerValue.TIMESTAMP);
                    return Transaction.success(currentData);
                }

                @Override
                public void onComplete(@Nullable DatabaseError error, boolean committed, @Nullable DataSnapshot snapshot) {
                    if (error != null) {
                        dispatchActionResult("turn", false, errorJson(friendlyDbError(error)));
                    } else if (!committed) {
                        if (!"stale".equals(rejectMsg[0])) {
                            dispatchActionResult("turn", false, errorJson(
                                rejectMsg[0] != null ? rejectMsg[0] : "Turn update conflicted."
                            ));
                        }
                    } else {
                        dispatchActionResult("turn", true, "{}");
                    }
                }
            });
        });
    }

    public void onResume() {
        if (initialized && isConnected && activeRoomCode != null) {
            registerPresence(activeRoomCode);
        }
    }

    public void destroy() {
        if (activeRoomCode != null) {
            cancelPresence(activeRoomCode);
            unsubscribeInternal();
            activeRoomCode = null;
        }
        if (connectedRef != null && connectedListener != null) {
            connectedRef.removeEventListener(connectedListener);
            connectedListener = null;
        }
        if (offsetRef != null && offsetListener != null) {
            offsetRef.removeEventListener(offsetListener);
            offsetListener = null;
        }
    }

    // ---------- Helpers ----------
    private String generateRoomCode() {
        StringBuilder sb = new StringBuilder(6);
        for (int i = 0; i < 6; i++) {
            sb.append(CODE_CHARS.charAt(rng.nextInt(CODE_CHARS.length())));
        }
        return sb.toString();
    }

    private static String sanitizeCode(@Nullable String raw) {
        if (raw == null) return null;
        String clean = raw.trim().toUpperCase(Locale.ROOT);
        if (clean.length() != 6) return null;
        for (int i = 0; i < clean.length(); i++) {
            char c = clean.charAt(i);
            if (!((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'))) return null;
        }
        return clean;
    }

    private static String sanitizeName(@Nullable String raw) {
        if (raw == null) return "Player";
        String clean = raw.trim();
        if (clean.isEmpty()) return "Player";
        return clean.length() > 16 ? clean.substring(0, 16) : clean;
    }

    private static Map<String, Object> parseSettingsMap(@Nullable String json) {
        Map<String, Object> map = new HashMap<>();
        map.put("consecutiveSixPenalty", true);
        map.put("captureBonusTurn", true);
        map.put("safeStarCells", true);
        if (json == null || json.isEmpty()) return map;
        try {
            JSONObject obj = new JSONObject(json);
            if (obj.has("consecutiveSixPenalty")) map.put("consecutiveSixPenalty", obj.optBoolean("consecutiveSixPenalty", true));
            if (obj.has("captureBonusTurn")) map.put("captureBonusTurn", obj.optBoolean("captureBonusTurn", true));
            if (obj.has("safeStarCells")) map.put("safeStarCells", obj.optBoolean("safeStarCells", true));
        } catch (JSONException ignored) {}
        return map;
    }

    private static String stringVal(@Nullable Object o, String fallback) {
        return o != null ? o.toString() : fallback;
    }

    @Nullable
    private static Long longVal(@Nullable Object o) {
        if (o instanceof Long) return (Long) o;
        if (o instanceof Number) return ((Number) o).longValue();
        return null;
    }

    private static List<String> readStringList(@Nullable Object o) {
        List<String> list = new ArrayList<>();
        if (o instanceof List<?>) {
            for (Object item : (List<?>) o) {
                if (item != null) list.add(item.toString());
            }
        }
        return list;
    }

    private static Map<String, Object> jsonObjectToMap(JSONObject obj) {
        Map<String, Object> map = new HashMap<>();
        Iterator<String> keys = obj.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            map.put(k, jsonToJava(obj.opt(k)));
        }
        return map;
    }

    private static Object jsonToJava(@Nullable Object val) {
        if (val == null || val == JSONObject.NULL) return null;
        if (val instanceof JSONObject) return jsonObjectToMap((JSONObject) val);
        if (val instanceof JSONArray) {
            JSONArray arr = (JSONArray) val;
            List<Object> list = new ArrayList<>(arr.length());
            for (int i = 0; i < arr.length(); i++) {
                list.add(jsonToJava(arr.opt(i)));
            }
            return list;
        }
        return val;
    }

    private static Object toJsonCompatible(@Nullable Object val) {
        if (val == null) return JSONObject.NULL;
        if (val instanceof Map<?, ?>) {
            JSONObject obj = new JSONObject();
            for (Map.Entry<?, ?> entry : ((Map<?, ?>) val).entrySet()) {
                if (entry.getKey() == null) continue;
                try {
                    obj.put(entry.getKey().toString(), toJsonCompatible(entry.getValue()));
                } catch (JSONException ignored) {}
            }
            return obj;
        }
        if (val instanceof List<?>) {
            JSONArray arr = new JSONArray();
            for (Object item : (List<?>) val) {
                arr.put(toJsonCompatible(item));
            }
            return arr;
        }
        return val;
    }

    private static String friendlyDbError(DatabaseError error) {
        int code = error.getCode();
        if (code == DatabaseError.PERMISSION_DENIED) {
            return "Database permission denied. Check database.rules.json and Anonymous Auth.";
        }
        if (code == DatabaseError.DISCONNECTED || code == DatabaseError.NETWORK_ERROR) {
            return "Network unavailable. Check your connection and try again.";
        }
        return error.getMessage() != null && !error.getMessage().isEmpty()
            ? error.getMessage()
            : "Database error.";
    }

    private static String safeMsg(Throwable t) {
        return t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName();
    }

    private static String errorJson(String msg) {
        try {
            return new JSONObject().put("error", msg).toString();
        } catch (JSONException e) {
            return "{\"error\":\"Unknown error\"}";
        }
    }

    private void dispatchAuthReady(String uid) {
        dispatchJs("window.LudoMultiplayer && window.LudoMultiplayer._onAuthReady && window.LudoMultiplayer._onAuthReady(" + JSONObject.quote(uid) + ");");
    }

    private void dispatchActionResult(String action, boolean ok, String jsonPayload) {
        String safeJson = jsonPayload != null ? jsonPayload : "{}";
        dispatchJs(
            "window.LudoMultiplayer && window.LudoMultiplayer._onActionResult && window.LudoMultiplayer._onActionResult("
                + JSONObject.quote(action) + "," + ok + "," + JSONObject.quote(safeJson) + ");"
        );
    }

    private void dispatchError(String scope, String message) {
        dispatchJs(
            "window.LudoMultiplayer && window.LudoMultiplayer._onRoomError && window.LudoMultiplayer._onRoomError("
                + JSONObject.quote(scope) + "," + JSONObject.quote(message) + ");"
        );
    }

    private void dispatchJs(String script) {
        activity.runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(script, null);
            }
        });
    }
}
