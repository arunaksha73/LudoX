package com.ludotable.game

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioManager
import android.util.Log
import android.webkit.WebView
import androidx.core.content.ContextCompat
import io.livekit.android.AudioOptions
import io.livekit.android.ConnectOptions
import io.livekit.android.LiveKit
import io.livekit.android.LiveKitOverrides
import io.livekit.android.RoomOptions
import io.livekit.android.audio.AudioSwitchHandler
import io.livekit.android.events.DisconnectReason
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.room.Room
import io.livekit.android.room.RoomException
import io.livekit.android.room.participant.Participant
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.URI
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import javax.net.ssl.SSLException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

/**
 * Native LiveKit Cloud voice chat manager bridged into the offline-hardened WebView.
 *
 * - Keeps WebView setBlockNetworkLoads(true) intact by fetching LiveKit tokens natively.
 * - Defaults microphone to OFF; requests RECORD_AUDIO only on explicit user tap.
 * - Maps each 6-digit LudoX room code deterministically via backend-issued room-scoped tokens.
 * - Never logs tokens, API keys, or reconnect credentials.
 * - Stops microphone capture on background pause and releases all resources on room leave/destroy.
 */
class LiveKitVoiceManager(
    private val activity: MainActivity,
    private val webView: WebView,
    private val multiplayer: SocketMultiplayerManager,
) {
    companion object {
        private const val TAG = "LudoXVoice"
        private const val PREFS_NAME = "ludo_table_prefs"
        private const val PREF_MIC_PERM_REQUESTED = "voice_mic_perm_requested"
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private val JWT_REGEX = Regex("eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]*")
        private val SECRET_PARAM_REGEX = Regex(
            "(?i)(access_token|join_request|reconnectToken|reconnect_token|token|api_?secret)=[^&\\s\"']+"
        )
        private val AUTH_HEADER_REGEX = Regex(
            "(?i)(authorization\\s*[:=]\\s*(?:bearer\\s+)?)[^\\s,;\"']+"
        )
        private val WHITESPACE_REGEX = Regex("\\s+")
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .build()

    @Volatile private var destroyed = false
    @Volatile private var activeRoomCode: String = ""
    @Volatile private var pendingMicRoomCode: String? = null
    @Volatile private var voiceState: String = "off" // off | connecting | on | muted | error | permission_denied | permission_permanently_denied
    @Volatile private var lastError: String = ""
    @Volatile private var localMuted: Boolean = true
    @Volatile private var userWantsVoice: Boolean = false
    @Volatile private var activeSpeakers: Set<String> = emptySet()

    private var room: Room? = null
    private var eventsJob: Job? = null
    private var connectJob: Job? = null
    private var audioHandler: AudioSwitchHandler? = null

    fun hasMicPermission(): Boolean =
        ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED

    fun wasMicPermissionRequested(): Boolean =
        activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(PREF_MIC_PERM_REQUESTED, false)

    fun markMicPermissionRequested() {
        activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(PREF_MIC_PERM_REQUESTED, true)
            .apply()
    }

    /**
     * Prepares voice state for an online room without requesting mic permission or connecting.
     */
    fun prepareRoom(roomCode: String?) {
        if (destroyed) return
        val clean = roomCode?.trim().orEmpty()
        if (!clean.matches(Regex("\\d{6}"))) return
        if (activeRoomCode.isNotEmpty() && activeRoomCode != clean) {
            leaveRoomInternal(emitOff = false)
        }
        activeRoomCode = clean
        if (room == null) {
            localMuted = true
            userWantsVoice = false
            voiceState = "off"
            lastError = ""
            activeSpeakers = emptySet()
        }
        emitState()
    }

    fun toggleMic(roomCode: String?) {
        if (destroyed) return
        val target = resolveRoomCode(roomCode)
        if (target.isEmpty()) {
            setErrorState("Join an online room to use voice chat.")
            return
        }
        if (activeRoomCode != target) {
            prepareRoom(target)
        }

        when (voiceState) {
            "connecting" -> return
            "on" -> setMuted(true)
            "muted" -> {
                if (!hasMicPermission()) {
                    requestMicPermissionForRoom(target)
                    return
                }
                if (room == null) {
                    connectAndConfigureMic(target, startUnmuted = true)
                } else {
                    setMuted(false)
                }
            }
            "permission_permanently_denied" -> {
                if (hasMicPermission()) {
                    connectAndConfigureMic(target, startUnmuted = true)
                } else {
                    lastError = "Microphone permission is blocked. Open App Settings to allow it."
                    emitState()
                }
            }
            else -> enableMic(target)
        }
    }

    private fun enableMic(roomCode: String) {
        if (!hasMicPermission()) {
            requestMicPermissionForRoom(roomCode)
            return
        }
        connectAndConfigureMic(roomCode, startUnmuted = true)
    }

    private fun requestMicPermissionForRoom(roomCode: String) {
        pendingMicRoomCode = roomCode
        activity.runOnUiThread {
            if (!destroyed && !activity.isFinishing && !activity.isDestroyed) {
                activity.requestMicrophonePermission()
            }
        }
    }

    fun onMicPermissionResult(granted: Boolean, permanentlyDenied: Boolean) {
        val target = pendingMicRoomCode ?: activeRoomCode
        pendingMicRoomCode = null
        if (destroyed) return

        if (granted) {
            lastError = ""
            if (target.matches(Regex("\\d{6}")) && target == activeRoomCode) {
                connectAndConfigureMic(target, startUnmuted = true)
            } else {
                voiceState = "off"
                emitState()
            }
            return
        }

        userWantsVoice = false
        localMuted = true
        if (permanentlyDenied) {
            voiceState = "permission_permanently_denied"
            lastError = "Microphone access is blocked. Tap Mic to open Settings and enable it."
        } else {
            voiceState = "permission_denied"
            lastError = "Microphone permission denied. Allow mic access to talk with players."
        }
        emitState()
    }

    fun setMuted(muted: Boolean) {
        if (destroyed) return
        val currentRoom = room
        if (currentRoom == null) {
            localMuted = muted
            if (muted && voiceState == "on") {
                voiceState = "muted"
            }
            emitState()
            return
        }
        if (!muted && !hasMicPermission()) {
            val target = activeRoomCode
            if (target.isNotEmpty()) requestMicPermissionForRoom(target)
            return
        }

        val previousMuted = localMuted
        val previousState = voiceState
        localMuted = muted
        voiceState = if (muted) "muted" else "on"
        lastError = ""
        emitState()

        scope.launch {
            try {
                currentRoom.localParticipant.setMicrophoneEnabled(!muted)
                val actuallyEnabled = currentRoom.localParticipant.isMicrophoneEnabled
                if (muted == actuallyEnabled) {
                    // Track state did not match requested mute state — resync honestly
                    localMuted = !actuallyEnabled
                    voiceState = if (localMuted) "muted" else "on"
                }
                emitState()
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                Log.e(
                    TAG,
                    "setMicrophoneEnabled($muted) failed: type=${t.javaClass.simpleName}, msg=${sanitizeForLog(t.message)}",
                )
                localMuted = previousMuted
                voiceState = if (previousState == "on" || previousState == "muted") previousState else "error"
                lastError = if (muted) {
                    "Could not mute microphone."
                } else {
                    "Could not publish microphone audio. Check connection and try again."
                }
                emitState()
            }
        }
    }

    private fun connectAndConfigureMic(roomCode: String, startUnmuted: Boolean) {
        if (destroyed || !roomCode.matches(Regex("\\d{6}"))) return
        if (connectJob?.isActive == true) return

        userWantsVoice = true
        voiceState = "connecting"
        lastError = ""
        localMuted = !startUnmuted
        emitState()

        Log.i(
            TAG,
            "connectAndConfigureMic start: room=$roomCode, startUnmuted=$startUnmuted, hasMicPerm=${hasMicPermission()}",
        )

        connectJob = scope.launch {
            try {
                val (serverUrl, token) = fetchLiveKitToken(roomCode)
                if (destroyed || activeRoomCode != roomCode || !userWantsVoice) {
                    Log.i(TAG, "connect aborted after token fetch: destroyed=$destroyed, roomChanged=${activeRoomCode != roomCode}, userWantsVoice=$userWantsVoice")
                    return@launch
                }

                // Tear down any previous room cleanly before opening the new one
                releaseRoomInstance()

                val handler = AudioSwitchHandler(activity.applicationContext).apply {
                    audioMode = AudioManager.MODE_IN_COMMUNICATION
                }
                audioHandler = handler

                val newRoom = LiveKit.create(
                    appContext = activity.applicationContext,
                    options = RoomOptions(adaptiveStream = false, dynacast = false),
                    overrides = LiveKitOverrides(audioOptions = AudioOptions(audioHandler = handler)),
                )
                room = newRoom
                observeRoomEvents(newRoom, roomCode)

                Log.i(TAG, "LiveKit Room.connect starting: room=$roomCode, url=${safeUrlForLog(serverUrl)}")
                newRoom.connect(
                    url = serverUrl,
                    token = token,
                    options = ConnectOptions(autoSubscribe = true),
                )
                Log.i(TAG, "LiveKit Room.connect succeeded: room=$roomCode")

                if (destroyed || activeRoomCode != roomCode || !userWantsVoice) {
                    releaseRoomInstance()
                    return@launch
                }

                val shouldUnmute = startUnmuted && hasMicPermission()
                localMuted = !shouldUnmute
                if (shouldUnmute) {
                    newRoom.localParticipant.setMicrophoneEnabled(true)
                    val enabled = newRoom.localParticipant.isMicrophoneEnabled
                    localMuted = !enabled
                    voiceState = if (enabled) "on" else "muted"
                    Log.i(TAG, "Mic enable after connect: enabled=$enabled")
                } else {
                    newRoom.localParticipant.setMicrophoneEnabled(false)
                    voiceState = "muted"
                }
                lastError = ""
                emitState()
            } catch (ce: CancellationException) {
                Log.i(TAG, "connect cancelled: room=$roomCode")
                releaseRoomInstance()
                throw ce
            } catch (t: Throwable) {
                val formatted = formatConnectError(t)
                Log.e(TAG, "LiveKit connect exception: room=$roomCode, ${describeThrowableForLog(t)}")
                releaseRoomInstance()
                if (!destroyed && activeRoomCode == roomCode) {
                    voiceState = "error"
                    localMuted = true
                    lastError = formatted
                    emitState()
                }
            } finally {
                connectJob = null
            }
        }
    }

    private fun observeRoomEvents(targetRoom: Room, roomCode: String) {
        eventsJob?.cancel()
        eventsJob = scope.launch {
            targetRoom.events.collect { event ->
                if (destroyed || room !== targetRoom || activeRoomCode != roomCode) return@collect
                when (event) {
                    is RoomEvent.ActiveSpeakersChanged -> {
                        activeSpeakers = event.speakers
                            .mapNotNull { it.identity?.value }
                            .toSet()
                        emitState()
                    }
                    is RoomEvent.ParticipantConnected,
                    is RoomEvent.ParticipantDisconnected,
                    is RoomEvent.TrackPublished,
                    is RoomEvent.TrackUnpublished,
                    is RoomEvent.TrackMuted,
                    is RoomEvent.TrackUnmuted -> {
                        syncLocalMicState(targetRoom)
                        emitState()
                    }
                    is RoomEvent.Reconnecting -> {
                        Log.i(TAG, "RoomEvent.Reconnecting: room=$roomCode")
                        voiceState = "connecting"
                        emitState()
                    }
                    is RoomEvent.Reconnected -> {
                        Log.i(TAG, "RoomEvent.Reconnected: room=$roomCode")
                        syncLocalMicState(targetRoom)
                        lastError = ""
                        emitState()
                    }
                    is RoomEvent.Disconnected -> {
                        activeSpeakers = emptySet()
                        Log.w(
                            TAG,
                            "RoomEvent.Disconnected: room=$roomCode, reason=${event.reason}, error=${event.error?.let(::describeThrowableForLog) ?: "none"}",
                        )
                        // Do not overwrite an active connect failure with a generic disconnect message.
                        if (event.reason == DisconnectReason.JOIN_FAILURE && (connectJob?.isActive == true || voiceState == "error")) {
                            return@collect
                        }
                        if (userWantsVoice && activeRoomCode == roomCode && !destroyed) {
                            voiceState = "error"
                            lastError = "Voice chat disconnected. Tap Mic to reconnect."
                        } else {
                            voiceState = "off"
                        }
                        emitState()
                    }
                    is RoomEvent.FailedToConnect -> {
                        val formatted = formatConnectError(event.error)
                        Log.e(
                            TAG,
                            "RoomEvent.FailedToConnect: room=$roomCode, ${describeThrowableForLog(event.error)}",
                        )
                        voiceState = "error"
                        localMuted = true
                        lastError = formatted
                        emitState()
                    }
                    else -> Unit
                }
            }
        }
    }

    private fun syncLocalMicState(targetRoom: Room) {
        val enabled = targetRoom.localParticipant.isMicrophoneEnabled
        localMuted = !enabled
        if (voiceState == "on" || voiceState == "muted" || voiceState == "connecting") {
            voiceState = if (enabled) "on" else "muted"
        }
    }

    private suspend fun fetchLiveKitToken(roomCode: String): Pair<String, String> =
        withContext(Dispatchers.IO) {
            val playerId = multiplayer.playerId.orEmpty().trim()
            val reconnectToken = multiplayer.reconnectToken.orEmpty().trim()
            val baseUrl = OnlineConfig.SERVER_URL.trimEnd('/')
            Log.i(
                TAG,
                "Token request start: room=$roomCode, endpoint=${safeUrlForLog(baseUrl)}/api/livekit/token, hasPlayerId=${playerId.isNotEmpty()}, hasReconnectToken=${reconnectToken.isNotEmpty()}",
            )
            if (playerId.isEmpty() || reconnectToken.isEmpty()) {
                Log.w(TAG, "Token request aborted: missing player credentials")
                throw IOException("Connect to the online room before enabling voice chat.")
            }

            val bodyJson = JSONObject()
                .put("roomCode", roomCode)
                .put("playerId", playerId)
                .put("reconnectToken", reconnectToken)
                .toString()

            val req = Request.Builder()
                .url("$baseUrl/api/livekit/token")
                .post(bodyJson.toRequestBody(JSON_MEDIA_TYPE))
                .build()

            httpClient.newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    val serverMsg = runCatching {
                        JSONObject(raw).optString("error", "")
                    }.getOrDefault("").trim()
                    val safeServerMsg = sanitizeForLog(serverMsg, 140)
                    Log.e(TAG, "Token request failed: http=${resp.code}, serverError=$safeServerMsg")
                    val fallback = when (resp.code) {
                        401 -> "Online session expired. Please reconnect."
                        403 -> "Voice chat is not available for this room."
                        404 -> "Room not found or expired."
                        429 -> "Too many voice requests. Wait a moment and retry."
                        503 -> "Voice chat is not configured on the server yet."
                        else -> "Unable to join voice chat (HTTP ${resp.code})."
                    }
                    throw IOException(safeServerMsg.ifEmpty { fallback })
                }

                val json = JSONObject(raw)
                val rawServerUrl = json.optString("serverUrl", "").trim()
                val token = json.optString("token", "").trim()
                val normalizedUrl = sanitizeLiveKitServerUrl(rawServerUrl)
                val tokenLooksJwt = token.split('.').size == 3
                Log.i(
                    TAG,
                    "Token response ok: http=${resp.code}, url=${safeUrlForLog(normalizedUrl.ifEmpty { rawServerUrl })}, normalized=${normalizedUrl.isNotEmpty()}, hasToken=${token.isNotEmpty()}, jwtFormat=$tokenLooksJwt",
                )
                if (normalizedUrl.isEmpty() || token.isEmpty() || !tokenLooksJwt) {
                    throw IOException("Invalid voice chat token response from server.")
                }
                normalizedUrl to token
            }
        }

    fun leaveRoom() {
        leaveRoomInternal(emitOff = true)
    }

    private fun leaveRoomInternal(emitOff: Boolean) {
        connectJob?.cancel()
        connectJob = null
        userWantsVoice = false
        pendingMicRoomCode = null
        activeRoomCode = ""
        localMuted = true
        activeSpeakers = emptySet()
        voiceState = "off"
        lastError = ""
        releaseRoomInstance()
        if (emitOff) emitState()
    }

    private fun releaseRoomInstance() {
        eventsJob?.cancel()
        eventsJob = null
        val oldRoom = room
        room = null
        if (oldRoom != null) {
            try {
                oldRoom.disconnect()
            } catch (_: Throwable) {}
            try {
                oldRoom.release()
            } catch (_: Throwable) {}
        }
        val oldHandler = audioHandler
        audioHandler = null
        if (oldHandler != null) {
            try {
                oldHandler.stop()
            } catch (_: Throwable) {}
        }
    }

    fun onPause() {
        if (destroyed) return
        // Prevent background microphone capture: mute local mic whenever app leaves foreground
        if (voiceState == "on" && room != null) {
            setMuted(true)
        }
    }

    fun onResume() {
        if (destroyed) return
        val code = activeRoomCode
        if (userWantsVoice && code.matches(Regex("\\d{6}")) && room == null && hasMicPermission()) {
            // Reconnect cleanly without auto-unmuting a muted microphone
            connectAndConfigureMic(code, startUnmuted = !localMuted)
        } else if (room != null) {
            emitState()
        }
    }

    fun destroy() {
        destroyed = true
        leaveRoomInternal(emitOff = false)
        scope.cancel()
    }

    fun getStateJson(): String {
        val participantsObj = JSONObject()
        val currentRoom = room
        if (currentRoom != null) {
            putParticipantSnapshot(participantsObj, currentRoom.localParticipant)
            currentRoom.remoteParticipants.values.forEach { remote ->
                putParticipantSnapshot(participantsObj, remote)
            }
        }
        return JSONObject()
            .put("roomCode", activeRoomCode)
            .put("state", voiceState)
            .put("micEnabled", voiceState == "on")
            .put("muted", localMuted)
            .put("error", lastError)
            .put("participants", participantsObj)
            .toString()
    }

    private fun putParticipantSnapshot(target: JSONObject, p: Participant) {
        val id = p.identity?.value ?: return
        val audioPubs = p.audioTrackPublications
        val micPublished = audioPubs.isNotEmpty()
        val muted = !p.isMicrophoneEnabled
        val speaking = activeSpeakers.contains(id) && !muted
        target.put(
            id,
            JSONObject()
                .put("micPublished", micPublished)
                .put("muted", muted)
                .put("speaking", speaking),
        )
    }

    private fun sanitizeLiveKitServerUrl(raw: String): String {
        var cleaned = raw.trim()
        if (cleaned.length >= 2 &&
            ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
                (cleaned.startsWith('\'') && cleaned.endsWith('\'')))
        ) {
            cleaned = cleaned.substring(1, cleaned.length - 1).trim()
        }
        if (cleaned.isEmpty()) return ""
        val uri = runCatching { URI(cleaned) }.getOrNull() ?: return ""
        val normalizedScheme = when (uri.scheme?.lowercase()) {
            "https", "wss" -> "wss"
            "http", "ws" -> "ws"
            else -> return ""
        }
        val host = uri.host?.takeIf { it.isNotBlank() } ?: return ""
        val authority = if (uri.port > 0) "$host:${uri.port}" else host
        val segments = uri.rawPath.orEmpty()
            .split('/')
            .filter { it.isNotEmpty() }
            .toMutableList()
        while (segments.isNotEmpty()) {
            val last = segments.last().lowercase()
            if (last == "validate") {
                segments.removeAt(segments.lastIndex)
                continue
            }
            if (last == "v1" && segments.size >= 2 && segments[segments.size - 2].lowercase() == "rtc") {
                segments.removeAt(segments.lastIndex)
                segments.removeAt(segments.lastIndex)
                continue
            }
            if (last == "rtc") {
                segments.removeAt(segments.lastIndex)
                continue
            }
            break
        }
        val pathPart = if (segments.isNotEmpty()) "/" + segments.joinToString("/") else ""
        return "$normalizedScheme://$authority$pathPart"
    }

    private fun safeUrlForLog(raw: String): String {
        val uri = runCatching { URI(raw.trim()) }.getOrNull() ?: return "<invalid-url>"
        val scheme = uri.scheme?.lowercase()?.takeIf { it.isNotBlank() } ?: return "<invalid-url>"
        val host = uri.host?.takeIf { it.isNotBlank() } ?: return "<invalid-url>"
        val portPart = if (uri.port > 0) ":${uri.port}" else ""
        val pathPart = uri.rawPath.orEmpty().trimEnd('/')
        return "$scheme://$host$portPart$pathPart"
    }

    private fun sanitizeForLog(raw: String?, maxLen: Int = 240): String {
        if (raw.isNullOrBlank()) return ""
        var out = raw
        out = JWT_REGEX.replace(out, "<redacted-token>")
        out = SECRET_PARAM_REGEX.replace(out) { "${it.groupValues[1]}=<redacted>" }
        out = AUTH_HEADER_REGEX.replace(out) { "${it.groupValues[1]}<redacted>" }
        out = WHITESPACE_REGEX.replace(out, " ").trim()
        return if (out.length > maxLen) out.substring(0, maxLen) + "…" else out
    }

    private fun describeThrowableForLog(t: Throwable): String {
        val status = (t as? RoomException.ConnectException)?.statusCode
        val msg = sanitizeForLog(t.message, 220)
        val cause = t.cause
        val causeDesc = if (cause != null && cause !== t) {
            ", cause=${cause.javaClass.simpleName}(${sanitizeForLog(cause.message, 160)})"
        } else {
            ""
        }
        val statusDesc = if (status != null) ", status=$status" else ""
        return "type=${t.javaClass.simpleName}$statusDesc, msg=$msg$causeDesc"
    }

    private fun formatConnectError(error: Throwable): String {
        val status = (error as? RoomException.ConnectException)?.statusCode
        val detail = sanitizeForLog(error.message, 120)
        val rootCause = error.cause ?: error
        val combined = "$detail ${sanitizeForLog(rootCause.message, 120)}".lowercase()

        return when {
            status == 401 || status == 403 ->
                "Voice auth rejected (HTTP $status). Check server LiveKit API key/secret."
            status == 404 ->
                "Voice endpoint not found (HTTP 404). Check server LiveKit URL."
            status == 200 || combined.contains("expected http 101") ->
                "Voice handshake rejected (HTTP 200). Check server LiveKit URL."
            error is UnknownHostException || rootCause is UnknownHostException ->
                "Cannot reach voice server (DNS lookup failed)."
            error is SocketTimeoutException || rootCause is SocketTimeoutException ||
                error is TimeoutException || rootCause is TimeoutException ->
                "Voice server connection timed out. Tap Mic to retry."
            error is SSLException || rootCause is SSLException ->
                "Secure voice connection failed (TLS/SSL error)."
            combined.contains("cleartext") || combined.contains("not permitted") ->
                "Voice server must use wss:// (secure connection)."
            status != null && detail.isNotBlank() ->
                "Voice connection failed (HTTP $status): $detail"
            status != null ->
                "Voice connection failed (HTTP $status)."
            detail.isNotBlank() ->
                if (detail.length > 140) detail.substring(0, 140) + "…" else detail
            else ->
                "Failed to connect to voice chat (${error.javaClass.simpleName})."
        }
    }

    private fun resolveRoomCode(raw: String?): String {
        val candidate = raw?.trim().orEmpty()
        if (candidate.matches(Regex("\\d{6}"))) return candidate
        return activeRoomCode
    }

    private fun setErrorState(message: String) {
        voiceState = "error"
        lastError = message
        emitState()
    }

    private fun emitState() {
        if (destroyed) return
        val json = getStateJson()
        val script = "window.LudoMultiplayer && window.LudoMultiplayer._onVoiceEvent && " +
            "window.LudoMultiplayer._onVoiceEvent('state', " + JSONObject.quote(json) + ");"
        activity.runOnUiThread {
            if (!destroyed && !activity.isFinishing && !activity.isDestroyed) {
                webView.evaluateJavascript(script, null)
            }
        }
    }
}
