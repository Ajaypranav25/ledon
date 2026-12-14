# Ledon

Let Claude drive the web browser on your Android phone.

Add Ledon to Claude as a custom connector. Claude can then open pages on your phone, read them, click, type, scroll, go back and take screenshots, in a real browser you can watch and stop at any time.

```
Claude ──── MCP over HTTPS + OAuth ────▶  ledon-relay  ◀──── WebSocket, opened by the phone ────  Ledon app
(claude.ai, desktop, mobile)            (server/, Node)                                          (android/, Kotlin)
```

- **Ledon app** (`android/`): a normal Android browser with tabs, an address bar, history, and an **Agent mode** switch. While agent mode is on, a foreground service keeps an outbound connection to your relay and runs the browser actions it receives. A banner and a notification show that Claude has control; either one turns it off.
- **ledon-relay** (`server/`): the remote MCP server you add to Claude. It owns no browser. It forwards each tool call to your phone and returns the phone's answer. Signed tokens replace a database, so restarts don't break the connection.
- **PROTOCOL.md**: the contract between the two: WebSocket messages, the 18 tools, coordinate spaces, and the in-page script API.

## Set it up

You need somewhere to run the relay with HTTPS, the app on your phone, and Claude (any plan with custom connectors).

1. **Pick secrets.** A device token (shared by relay and phone), a signing key (relay only; it signs Claude's OAuth tokens) and a password (typed once when Claude connects). Run this once for each:

   ```sh
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```

2. **Run the relay** with `PUBLIC_URL`, `LEDON_DEVICE_TOKEN`, `LEDON_SIGNING_KEY` and `LEDON_PASSWORD` set. Any host that keeps a process running and allows WebSockets works: Fly.io, Railway, Render (paid instance), a VPS behind Caddy, or your own PC through Tailscale Funnel or a Cloudflare tunnel. See [server/README.md](server/README.md) for each.

3. **Install the app.** Build it (`cd android && ./gradlew assembleRelease`) or take the APK from CI. Install it with `adb install -r app-release.apk`, or copy it to the phone and open it. See [android/README.md](android/README.md).

4. **Pair the phone.** In Ledon: ⋮ → Settings → Relay URL (`https://your-relay`) and Device token. Or open `ledon://pair?relay=https://your-relay&token=<device token>` on the phone (from a chat or notes app; links inside Ledon itself never pair). Ledon shows the relay's address and asks you to confirm, and agent mode stays off until you turn it on.

5. **Turn on Agent mode** (⋮ → Agent mode). Allow notifications and the battery-optimization exemption when asked. On Xiaomi/Redmi/POCO (HyperOS/MIUI), also follow the in-app *Background reliability* checklist: Autostart on, battery saver set to *No restrictions*, and Ledon locked in Recents.

6. **Connect Claude.** In Claude: Settings → Connectors → *Add custom connector*, URL `https://your-relay/mcp`. Claude opens the relay's consent page. Enter your `LEDON_PASSWORD` and approve.

7. **Try it:** *"On my phone, open news.ycombinator.com and tell me the top three stories."*

## What Claude can do

| Tool | What it does |
|---|---|
| `phone_status` | Is the phone online? Agent mode, tabs, current page, viewport. |
| `navigate` | Open a URL (or search terms) in the current or a new tab, waiting for the load to finish. |
| `go_back`, `go_forward`, `reload` | History navigation. |
| `read_page` | The page as text, with `[e12 link "Sign in" → /login]` style refs on every interactive element. Paged for long pages. |
| `screenshot` | A JPEG of what the browser shows, sized so Claude never rescales it. |
| `click` | Tap an element by ref, or a point in screenshot pixels. Real touch events, with a script fallback. |
| `type_text` | Type into a field (optionally clearing it first and pressing Enter). |
| `press_key` | Enter, Tab, Escape, Backspace, arrows, Page Up/Down, Home, End, Space. |
| `select_option` | Choose an option in a dropdown. |
| `scroll` | Scroll the page or an inner scroll area, or bring an element into view. |
| `wait_for` | Wait until text or a CSS selector appears or goes away. |
| `list_tabs`, `new_tab`, `switch_tab`, `close_tab` | Tabs. |
| `run_javascript` | Run a script in the page and return its result. Off by default; turn on *Settings → Allow run_javascript* if you want it. |

## Security model

- **Only you can connect Claude.** The relay is an OAuth 2.1 server with PKCE. Claude registers itself, and you approve it on a consent page that requires your password. Only Claude's own callback URLs (and loopback, for local tools) can register. Failed password attempts are rate limited.
- **Only your phone can answer.** The phone authenticates with the device token over TLS. A second phone replaces the first instead of sharing control.
- **Separate keys.** The device token only lets a phone connect; `LEDON_SIGNING_KEY` signs Claude's OAuth tokens. Without a signing key the device token signs them too, so anyone who learned the phone's token could also mint access tokens: set one.
- **Revoking access:** rotate `LEDON_SIGNING_KEY` and restart the relay to sign Claude out everywhere. Rotate `LEDON_DEVICE_TOKEN` (and re-pair) if the phone's token leaked. Refresh tokens are single-use: reusing an old one revokes that sign-in. Revocations are kept in memory, so rotate the key for a permanent sign-out.
- **Pages can't take over.** A web page cannot open Ledon's pairing flow, launch other apps without a real tap, or save downloads during agent actions, and read_page's URL comes from the browser, never from the page. `run_javascript` (which could read a signed-in site's cookies) is off unless you turn it on.
- **You stay in control.** Agent mode is off until you turn it on. While it's on, a banner shows the last action and a notification offers *Turn off*. Ledon keeps its own cookies, separate from Chrome, so Claude only sees sites you have signed in to *inside Ledon*.
- **Prompt injection is real.** A web page can contain text that tries to steer Claude. Keep sensitive accounts signed out of Ledon unless you need them, and watch what Claude does. Claude's instructions from the relay tell it to ask before payments, messages, deletions or entering credentials.
- The relay never logs tool arguments or results, so text typed through it (which may include passwords) doesn't end up in logs.

## Staying reachable

Android limits background apps. Agent mode runs a foreground service (type `specialUse`) with a visible notification, holds a partial wake lock while agent mode is on, and reconnects with backoff when the network returns. That keeps network access through Doze: on an Android 16 emulator with the screen off, Doze forced into deep idle and no battery exemption, the relay connection stayed up and every tool kept working, pages from the internet included. Phone makers' own power savers can still be stricter, which is what the HyperOS settings above are for. The relay and phone ping each other every 25–30 s, so dead connections are noticed quickly. Opting out of battery optimization (the app asks) lets the service restart after the system kills it. OEM layers such as HyperOS need the extra settings above. While Ledon is in the background, page actions keep working. Screenshots are best effort until you bring Ledon to the front; keeping it open with *Keep screen on* is the most reliable setup.

## Repository

```
PROTOCOL.md            contract between relay and app
server/                ledon-relay: MCP server (TypeScript, Node 22), Dockerfile, deploy notes
android/               Ledon browser app (Kotlin, Views, WebView, OkHttp)
  app/src/main/assets/ledon-agent.js   page script: snapshot, refs, typing, scrolling
tests/page-script/     page script tests in real headless Chrome with phone emulation
tests/e2e/             end-to-end: OAuth like Claude, then every tool against a phone or emulator
.github/workflows/     CI: relay tests, page script tests, Android build + unit tests + lint
```

## Development

```sh
# relay
cd server && npm ci && npm test && npm run dev

# page script (needs Chrome installed)
cd tests/page-script && npm ci && npm test

# app
cd android && ./gradlew testDebugUnitTest assembleDebug lintDebug

# end-to-end against a running relay and a paired phone or emulator
# (agent mode on, and Settings → Allow run_javascript on: the checks use it)
cd tests/e2e && npm ci && LEDON_RELAY=http://localhost:8787 LEDON_PASSWORD=... node run.mjs
```

For an emulator, `adb reverse tcp:8787 tcp:8787` and `adb reverse tcp:8788 tcp:8788` let it reach a relay and the e2e test site on your machine at `http://localhost`. Release builds accept `ws://` only for `localhost`/`127.0.0.1` (that is what `adb reverse` gives you); debug builds accept any host.
