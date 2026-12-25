# Ludo Table — Offline Android Project

Complete offline Android Studio project built directly from your **Ludo Table** Stitch UI design (`ludo_table_design_system.md` + all 7 screens).

## What's Included
- **All 7 Stitch Screens (Light & Dark Themes):** Home Menu, Mode Lobby (`Pass & Play` / `Solo vs Bots`), Solo vs AI Setup, Active Match Board (15x15), Match Results & Rewards, Settings & House Rules, and Statistics & Match History.
- **Classic Indian Ludo Engine (`engine.js`):** 52-cell clockwise outer track + 5-cell home stretches, roll 6 to exit yard, exact roll to finish, safe colored starts + safe star cells, single-pawn captures, 2-pawn same-color defensive blockades, Quick Table mode, Consecutive-6 Penalty, Capture Bonus Turn, and Finish Bonus Turn.
- **3-Tier AI (`Easy`, `Medium`, `Hard`):** Evaluates captures, threat avoidance, blockades, safe stars, yard exits, and exact home finishes.
- **Offline Assets & Audio:** No `INTERNET` permission, no external CDN/font requests (inline SVG icons + bundled CSS + Web Audio API SFX & ambient music loop).
- **Native Android Shell:** Java 17 + `AppCompatActivity`, `SharedPreferences` persistence via `LudoAndroidBridge`, `VibrationEffect` haptics, Android 7–16 inset handling, and hardware back-button handling.

## Project Configuration
- **Android Gradle Plugin:** `8.13.2`
- **Gradle Wrapper Target:** `8.13`
- **Compile / Target SDK:** `36` (`minSdk = 24`, Android 7.0+)
- **JDK:** `17`
- **Dependency:** `androidx.appcompat:appcompat:1.7.1`

## How to Build the Installable APK

### Step 1: Open in Android Studio (First Sync)
1. Extract `LudoTableAndroid.zip` (e.g., `C:\Projects\LudoTableAndroid`).
2. Open **Android Studio** -> **Open** -> select the `LudoTableAndroid` folder.
3. Let Gradle Sync finish (Android Studio downloads Gradle `8.13` and generates `gradlew.bat` / `gradle-wrapper.jar` if you want CLI builds).
4. Set **File -> Settings -> Build, Execution, Deployment -> Build Tools -> Gradle -> Gradle JDK** to **JDK 17** (`jbr-17`).
5. Click **Build -> Build Bundle(s) / APK(s) -> Build APK(s)**.
6. Install the APK from `app\build\outputs\apk\debug\app-debug.apk`.

### Step 2: Optional PowerShell Build (after Android Studio creates `gradlew.bat`)
```powershell
$env:JAVA_HOME = "C:\Users\dasam\.jdks\jbr-17.0.14"
$env:Path = "$env:JAVA_HOME\bin;$env:Path"
cd path\to\LudoTableAndroid
.\gradlew.bat assembleDebug
Copy-Item app\build\outputs\apk\debug\app-debug.apk "$HOME\Downloads\LudoTable-v1.0.0.apk"
```

## Run Standalone Logic Tests
```bash
python tests/ludo_logic_verify.py
```
