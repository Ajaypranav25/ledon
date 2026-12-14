# Ledon for Android

Ledon is a normal Android browser (tabs, address bar, history) with an **Agent mode** switch.
While agent mode is on, a foreground service keeps an outbound WebSocket to your own relay
(`server/`) and runs the browser actions Claude sends through it. The contract between the app
and the relay is [PROTOCOL.md](../PROTOCOL.md).

Android 8.0 (API 26) or newer. Kotlin, Views, WebView, OkHttp.

## Build

You need:

- JDK 21 or newer (Gradle runs on it; the app itself compiles to Java 17 bytecode).
- The Android SDK with **platform 37** (`compileSdk`) and current build tools. Point Gradle at
  it with `ANDROID_HOME`, or with `sdk.dir=…` in `android/local.properties`.

From `android/`:

```sh
./gradlew assembleDebug     # app/build/outputs/apk/debug/app-debug.apk
./gradlew assembleRelease   # app/build/outputs/apk/release/app-release.apk (R8-shrunk)
./gradlew testDebugUnitTest lintDebug
```

On Windows use `gradlew.bat`. The release build is signed with the debug key so it installs
as is; sign it with your own key before you give it to anyone else.

## Install

- With USB debugging on: `adb install -r app/build/outputs/apk/release/app-release.apk`
- Or copy the APK to the phone and open it (allow your file manager to install unknown apps).

Debug and release builds share the application id `dev.ledon.browser` and are both signed with
the build machine's debug key (`~/.android/debug.keystore`), so builds from the same machine
update each other in place. An APK built elsewhere (for example by CI) has a different key:
uninstall the old app first, then pair again.

## Pair with your relay

Either:

- ⋮ → **Settings** → **Relay URL** (`https://your-relay`, with or without a trailing `/` or
  `/mcp`) and **Device token** (the relay's `LEDON_DEVICE_TOKEN`), or
- open a pairing link on the phone, from another app such as a chat or notes app:
  `ledon://pair?relay=https://your-relay&token=<device token>`. Ledon shows the relay's scheme,
  host and port (and the relay it would replace) and asks before it saves anything; the Pair
  button works after a moment and ignores taps through overlays. Pairing switches agent mode
  off, so you turn it on again knowingly. Links on web pages inside Ledon never reach pairing.
  Pairing links accept only `https://` relays (debug builds also accept `http://localhost`); a
  plain-http relay elsewhere, for testing with a debug build, goes in Settings. Only pair with a relay
  you run yourself.

**Settings → Test connection** checks the URL and the token. It never takes over the relay
connection of a phone that is already connected. Plain `http://` relay URLs are accepted only for
`localhost` and `127.0.0.1` (use `adb reverse` to reach a relay on your computer), and for any
host in debug builds. The emulator host `10.0.2.2` is a LAN address on a real phone, so release
builds give it no exception; connections to other relays are TLS-only.

**Allow run_javascript** (Settings) is off by default. A script can read anything the page can,
including cookies and stored data of sites you are signed in to, so turn it on only if you want
Claude to have that. While an agent action runs, downloads a page starts are not saved; tap the
link yourself to save the file.

## Agent mode

Turn it on with ⋮ → **Agent mode** or **Settings → Agent mode**. The first time, Ledon asks for
the notification permission (Android 13+) and then, once, for the battery-optimization exemption.

While it is on:

- an ongoing notification, *Claude can control Ledon*, shows the connection state and has a
  **Turn off** action (and **Reconnect** when the connection will not come back on its own);
- a banner above the page shows the same state, Claude's last action and an off switch;
- the pages keep running when you leave Ledon, lock the phone or swipe the browser away: the
  tabs live in the app process, not in the screen, and the service keeps that process alive.

Turn it off from the banner, the notification, the menu or Settings. With **Resume after
reboot** on (the default), agent mode comes back after a restart if it was on; it also comes
back after an app update.

### What each permission is for

| Permission | Why |
|---|---|
| `INTERNET`, `ACCESS_NETWORK_STATE` | Load pages, connect to the relay, and reconnect at once when the network changes. |
| `POST_NOTIFICATIONS` (Android 13+) | Show the agent-mode notification with its Turn off action. Agent mode works without it, but you lose that control and Android is quicker to stop the app. |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_SPECIAL_USE` | Run agent mode as a foreground service (type `specialUse`), the only way to keep a connection open in the background. |
| `WAKE_LOCK` | Hold a partial wake lock and a Wi-Fi lock, only while agent mode is on, so the phone answers with the screen off. |
| `RECEIVE_BOOT_COMPLETED` | Restart agent mode after a reboot or an app update, only if it was on. |
| `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` | Ask (once) to exempt Ledon from battery optimization, so Doze and app standby do not cut it off. |

Pages never get the camera, microphone or location: Ledon denies those requests. Links to other
apps are blocked while Claude is acting, and certificate errors always stop the page.

## Staying reachable

Stock Android keeps agent mode connected through Doze with the steps above. Some makers stop
background apps anyway.

**Xiaomi, Redmi and POCO (HyperOS / MIUI).** Settings → *Background reliability* shows these
steps on these phones and opens the screens it can:

1. **Autostart: on.** App info → Autostart (or the Security app → Permissions → Autostart).
2. **Battery saver: No restrictions.** App info → Battery saver → *No restrictions*.
3. **Lock Ledon in Recents.** Open Recents, long-press Ledon's card and tap the lock.
4. Keep the agent-mode notification enabled.

**Other phones.** Turn battery optimization off for Ledon, and look for *Autostart*, *App
launch*, *Background activity* or *Never sleeping apps* in Settings and allow Ledon there.

For the most reliable sessions, leave Ledon open with **Keep screen on** (Settings). Then taps
are real touches, typing into rich editors can fall back to key events, and screenshots use
`PixelCopy`. In the background, clicks fall back to script clicks when the browser window is
gone, and screenshots are drawn in software, which can miss video and canvas content.

## Troubleshooting

| You see | What it means |
|---|---|
| *Agent mode · set the relay URL and device token in Settings* | Pairing is incomplete. |
| *Device token rejected — check Settings* | The relay answered HTTP 401: the token differs from `LEDON_DEVICE_TOKEN`. Ledon retries every 5 minutes; fix the token (it reconnects at once) or tap **Reconnect**. |
| *Reconnecting in N s* | The relay or the network is down. Retries back off from 1 s to 30 s and start at once when a network comes back. |
| *Another device took over this relay · not reconnecting* | Another phone, or another copy of Ledon, connected with the same token (close code 4001). Ledon stays off so the two do not push each other off in a loop. Tap **Reconnect** to take over again. |
| *the relay does not support this version of Ledon* | Protocol mismatch (close code 4002). Update the app or the relay. |
| *Android blocked agent mode from starting in the background* | Android 12+ refused a background start. Open Ledon and turn agent mode on again. |
| Agent mode stops after a while | Work through *Staying reachable*. On HyperOS all three settings are needed. |
| `run_javascript` fails with `js_disabled` | Settings → *Allow run_javascript*. |
| Screenshots look stale or blank | Bring Ledon to the front, or turn on *Keep screen on*. |

Logs: `adb logcat -s LedonRelay LedonAgent LedonTools LedonDownloads LedonHistory`. They never
contain the device token, page contents or typed text.

## Layout

```
app/src/main/java/dev/ledon/browser/
  agent/          relay connection, foreground service, notification, tool executor
  agent/tools/    the 18 phone tools, page-script calls, screenshots, native input
  browser/        tabs and WebViews (BrowserEngine), URL input, downloads
  history/        SQLite history
  ui/             browser screen, settings, history, pairing
app/src/main/assets/ledon-agent.js   the page script (PROTOCOL.md section 3)
app/src/test/                        JVM unit tests
```
