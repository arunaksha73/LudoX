# LudoX Online Multiplayer — Production Deployment & APK Guide

This guide covers deploying the authoritative Node.js / TypeScript / Socket.IO backend in `server/`, configuring HTTPS Android App Links (`play.ludox.app`), and building the Android APK.

> **Important:** Offline Solo AI and Pass & Play require zero server setup and continue to work with no internet connection.

---

## 1. Environment Variables (`server/.env`)

Copy [server/.env.example](server/.env.example) to configure your production host's environment variables (never commit real secrets to Git):

| Variable | Example / Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP/WebSocket listening port (usually injected by your host) |
| `NODE_ENV` | `production` | Enables production mode |
| `PUBLIC_BASE_URL` | `https://play.ludox.app` | Base URL used by server metadata and landing pages |
| `INVITE_BASE_URL` | `https://play.ludox.app` | Domain embedded in generated `/join/<6-digit>` invite links |
| `APK_DOWNLOAD_URL` | `https://github.com/arunaksha73/LudoX/releases/latest` | Fallback APK download URL shown on `/join/:roomCode` when LudoX is not installed |
| `CORS_ORIGINS` | `https://play.ludox.app` | Comma-separated allowed browser origins (`*` only for local dev) |
| `ANDROID_PACKAGE_NAME` | `com.ludotable.game` | Must match `applicationId` in `app/build.gradle.kts` |
| `ANDROID_SHA256_CERT_FINGERPRINTS` | `AA:BB:CC:...` | Comma-separated uppercase SHA-256 signing cert fingerprints for `assetlinks.json` |
| `ROOM_TTL_MS` | `1800000` (30 min) | Idle room expiration window |
| `DISCONNECT_GRACE_MS` | `45000` (45 s) | Grace window before a disconnected player is marked departed |
| `TURN_TIMEOUT_MS` | `30000` (30 s) | Server-enforced turn timer |
| `STATE_FILE_PATH` | *(empty)* | Optional path to persist room snapshots across graceful restarts |

---

## 2. Deploy the Backend (`server/`)

The backend ships with [server/Dockerfile](server/Dockerfile) and builds with `npm run build && npm start`. It automatically terminates HTTP/WebSocket traffic behind your host's TLS reverse proxy (`https://` / `wss://`).

### Option A — Render (Docker Web Service)
1. Push this repository to GitHub.
2. Create a new **Web Service** in Render pointing to the repo with **Root Directory**: `server` and **Runtime**: `Docker` (uses `server/Dockerfile`).
3. Set all environment variables from Section 1 in **Environment**.
4. Set **Health Check Path** to `/health`.
5. Attach custom domain `play.ludox.app` (Render provisions TLS automatically).

### Option B — Railway
1. Create a new project from your GitHub repo and set **Root Directory** to `server`.
2. Railway detects `Dockerfile` automatically; configure the environment variables from Section 1.
3. Add a custom domain (`play.ludox.app`) and optionally attach a **Volume** if you set `STATE_FILE_PATH=/data/rooms.json`.

### Option C — Fly.io
1. Run `fly launch` from inside `server/` (Fly detects `server/Dockerfile`).
2. Set secrets with `fly secrets set KEY=VALUE ...` (do not put secrets in `fly.toml`).
3. Ensure `internal_port = 3000` matches `PORT=3000` and configure the `/health` HTTP check.
4. Add custom domain DNS records with `fly certs add play.ludox.app`.

### Free-Tier Limitations to Know
- **Sleeping / cold starts:** Free tiers on Render/Fly/Railway often sleep idle instances and take 10–50 seconds to wake. Sleeping drops active Socket.IO WebSocket connections and can delay initial Quick Match or invite joins. For reliable real-time matches, use an always-on tier or keep-alive plan.
- **Ephemeral disk:** Free instances wipe local disk on restart/redeploy. Without a persistent volume (for `STATE_FILE_PATH`) or Redis, in-memory rooms reset when the server restarts.
- **Single-instance scaling:** Current room state and matchmaking queues live in-process. Running multiple horizontal replicas requires adding a Redis adapter + shared store.

---

## 3. Configure Custom Domain & Health Check

1. Create a DNS record (`CNAME` or `A`/`AAAA` provided by your host) for `play.ludox.app`.
2. Wait for HTTPS certificate issuance.
3. Verify the health endpoint returns `{ "ok": true, ... }`:
   ```bash
   curl https://play.ludox.app/health
   ```
4. Verify the invite fallback HTML loads properly:
   ```bash
   curl -I https://play.ludox.app/join/123456
   ```

---

## 4. Android App Links (`assetlinks.json`)

The manifest registers an auto-verified App Link for `https://play.ludox.app/join/`.

### Get Your Signing Certificate SHA-256 Fingerprint
- **Debug APK (local testing):**
  ```powershell
  keytool -list -v -keystore "$env:USERPROFILE\.android\debug.keystore" -alias androiddebugkey -storepass android -keypass android
  ```
- **Release APK (production):**
  ```powershell
  keytool -list -v -keystore "path\to\your-release-key.jks" -alias your-key-alias
  ```
  (If you use Google Play App Signing, copy the SHA-256 fingerprint from **Play Console → Setup → App signing**.)

Set `ANDROID_SHA256_CERT_FINGERPRINTS` on the server (comma-separated if listing both debug and release certs during testing) and restart/redeploy.

### Verify App Links Serve Correctly
1. Confirm HTTP 200 and `application/json`:
   ```bash
   curl https://play.ludox.app/.well-known/assetlinks.json
   ```
   Expected shape:
   ```json
   [
     {
       "relation": ["delegate_permission/common.handle_all_urls"],
       "target": {
         "namespace": "android_app",
         "package_name": "com.ludotable.game",
         "sha256_cert_fingerprints": ["AA:BB:CC:..."]
       }
     }
   ]
   ```
2. On a connected Android device with LudoX installed, verify Android Domain Verification:
   ```powershell
   adb shell pm verify-app-links --re-verify com.ludotable.game
   adb shell pm get-app-links com.ludotable.game
   ```
   Confirm `play.ludox.app: verified`.
3. Test opening an invite link directly:
   ```powershell
   adb shell am start -a android.intent.action.VIEW -d "https://play.ludox.app/join/123456"
   ```

### Note on Deferred Deep Linking
If a player taps an invite link on a phone that does **not** have LudoX installed, `/join/:roomCode` serves a responsive HTML fallback page showing the 6-digit room code and the APK download link. After installing LudoX, automatic deferred deep linking is **not** performed automatically—the player simply opens LudoX, goes to **Online Multiplayer**, and enters the 6-digit room code shown on the invite page (or taps the WhatsApp invite link again).

---

## 5. Placeholders to Update Before Release

1. [app/src/main/java/com/ludotable/game/OnlineConfig.java](app/src/main/java/com/ludotable/game/OnlineConfig.java)
   - `SERVER_URL`: keep `https://play.ludox.app` (or replace with your production HTTPS domain; never use `localhost` in release builds).
   - `INVITE_BASE_URL`: match your invite domain (`https://play.ludox.app`). Also update `android:host` in [app/src/main/AndroidManifest.xml](app/src/main/AndroidManifest.xml) if you change domains.
   - `APK_DOWNLOAD_URL`: defaults to `https://github.com/arunaksha73/LudoX/releases/latest` (update if you host APKs elsewhere).
2. [app/src/main/java/com/ludotable/game/UpdateChecker.java](app/src/main/java/com/ludotable/game/UpdateChecker.java)
   - Already configured for `arunaksha73/LudoX` (change `GITHUB_USER` / `GITHUB_REPO` only if the repository moves).
3. Server environment variables (Section 1):
   - Set `APK_DOWNLOAD_URL` and `ANDROID_SHA256_CERT_FINGERPRINTS`.

---

## 6. Local Backend Testing & Android APK Build

### Run Backend Locally
```powershell
cd server
npm install
npm run build
npm test
npm start
```
To test against the local server from the Android Emulator, temporarily set `OnlineConfig.SERVER_URL` to `http://10.0.2.2:3000` (and note `usesCleartextTraffic="false"` in `AndroidManifest.xml` blocks HTTP unless you temporarily permit cleartext in a debug config—restore HTTPS and `usesCleartextTraffic="false"` before releasing).

### Build the Android APK
> Note: This repository currently does not include `gradlew.bat` (only `gradle/wrapper/gradle-wrapper.properties`), so build using Android Studio.

1. Open the project in Android Studio.
2. Run **File → Sync Project with Gradle Files** if prompted.
3. **Debug APK:** **Build → Build Bundle(s) / APK(s) → Build APK(s)** (outputs `app/build/outputs/apk/debug/app-debug.apk`).
4. **Signed Release APK:** **Build → Generate Signed Bundle / APK → APK**, select your `.jks` keystore, then add its SHA-256 fingerprint to `ANDROID_SHA256_CERT_FINGERPRINTS`.
