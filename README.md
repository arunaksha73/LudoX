# LudoX

An Android Ludo game with offline play against bots, pass-and-play, and online multiplayer.

**[Download the latest APK](https://github.com/arunaksha73/LudoX/releases/latest)** (Android 7.0 or newer)

## Features

- **Solo vs AI** with Easy, Medium and Hard difficulty
- **Pass & Play** on one device
- **Online multiplayer** with room codes and invite links, run by an authoritative server
- Classic rules: roll 6 to leave the yard, exact roll to finish, safe cells, captures and blockades
- Optional Quick Table mode and house rules
- Light and dark themes, sound effects, music and haptics
- Statistics and match history saved on the device
- In-app update check against GitHub Releases

Solo and Pass & Play work without an internet connection.

## Installation

1. Download the APK from the Releases page.
2. Open it on your phone.
3. If Android asks, allow installs from that source.

## Tech stack

| Part | Technology |
| --- | --- |
| Android app | Java 17, `AppCompatActivity`, WebView |
| Game UI and engine | HTML, CSS, JavaScript |
| Server | Node.js 20+, TypeScript, Express, Socket.IO |
| SDK | `minSdk` 24, `compileSdk` / `targetSdk` 36 |

## Project structure

```
app/       Android app (web assets in src/main/assets/www)
server/    Multiplayer server
tests/     Game logic checks
```

## Build the app

You need Android Studio and JDK 17.

1. Clone the repository:
   ```bash
   git clone https://github.com/arunaksha73/LudoX.git
   ```
2. Open the folder in Android Studio and let Gradle sync.
3. Choose **Build > Build APK(s)**.

For a signed release build, provide these in an untracked `keystore.properties` file or as environment variables:

| Property | Environment variable |
| --- | --- |
| `storeFile` | `LUDOX_STORE_FILE` |
| `storePassword` | `LUDOX_STORE_PASSWORD` |
| `keyAlias` | `LUDOX_KEY_ALIAS` |
| `keyPassword` | `LUDOX_KEY_PASSWORD` |

To point a debug build at another server, pass `-PLUDOX_SERVER_URL=<url>` to Gradle.

## Run the server

```bash
cd server
npm install
npm run dev     # development
npm test        # end-to-end tests
npm run build && npm start   # production
```

Copy `server/.env.example` for the configuration options. See [DEPLOYMENT.md](DEPLOYMENT.md) for hosting and Android App Links.

## Game logic tests

```bash
python tests/ludo_logic_verify.py
```

## Author

**Arunaksha Das**: [GitHub](https://github.com/arunaksha73) · [LinkedIn](https://www.linkedin.com/in/arunaksha-das-aa44b03a6) · [Instagram](https://www.instagram.com/guddu.sol/)<img width="1080" height="2951" alt="467197" src="https://github.com/user-attachments/assets/7a777396-a9c2-4030-990a-046fa9a0f0b9" />
<img width="1080" height="2206" alt="467195" src="https://github.com/user-attachments/assets/f3e5776e-7464-4beb-90db-2491a8cf8ee5" />
<img width="1080" height="2206" alt="467457" src="https://github.com/user-attachments/assets/ce394478-f22a-46d1-806b-deeced1941f8" />
