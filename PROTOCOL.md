# Ledon protocol, v1

Ledon lets Claude drive a real web browser on an Android phone. Three parties:

```
Claude (MCP client) ──HTTPS: MCP Streamable HTTP + OAuth 2.1──▶  ledon-relay  ◀──WSS, opened by the phone──  Ledon app
```

- **ledon-relay** (`server/`) is the remote MCP server. Claude adds it as a custom connector. It holds no browser; it forwards each tool call to the phone over the phone's WebSocket and turns the phone's answer into an MCP tool result.
- **Ledon app** (`android/`) is a normal Android browser (tabs, address bar, history). While **agent mode** is on, a foreground service keeps an outbound WebSocket to the relay and executes the calls it receives in the browser's WebViews.

This file is the contract between the two. Both sides implement exactly this; change it here first.

---

## 1. Phone ⇄ relay WebSocket

| | |
|---|---|
| URL | `wss://<relay host>/device`. The app derives it from the relay URL the user enters (`https://relay.example.com`, with or without a trailing `/` or `/mcp`). `ws://` is allowed only for the phone's own loopback (`localhost`, `127.0.0.1`, `[::1]`, for `adb reverse`) or in debug builds; the emulator's `10.0.2.2` is a LAN address on a real phone and gets no exception. Release builds use TLS-only connections to non-loopback relays. `ledon://pair` links must use `https://` in every build; debug builds also accept `http://` to the phone's own loopback, and release builds refuse loopback relays in links (enter those in Settings). |
| Auth | The upgrade request carries `Authorization: Bearer <LEDON_DEVICE_TOKEN>`. Wrong or missing → the relay answers HTTP `401` and does not upgrade. Comparison is constant-time. After 20 wrong tokens from one client address within 15 minutes, that address gets `401` for the rest of the window even with the right token. |
| Frames | UTF-8 JSON text frames, one object per frame, discriminated by `type`. Unknown `type`s and unknown fields are ignored. Malformed JSON is ignored (logged). |
| One phone | A new connection replaces the current one once it has sent a valid protocol-1 `hello`: the old socket is closed with code `4001` (`replaced`) and its in-flight calls fail with `phone_disconnected`. A socket that sends no `hello` within 10 s is closed with `1002`. |
| Keepalive | The relay sends a WebSocket ping every 30 s and terminates a socket that missed 2 pongs. The phone sends pings every 25 s (OkHttp `pingInterval`) and treats a missing pong as a dead socket. |
| Size | The relay accepts frames up to 16 MiB. The phone keeps a screenshot result under 2 MiB. |

### Messages

relay → phone

```jsonc
{ "type": "welcome", "protocol": 1, "server": "ledon-relay/0.1.0" }          // right after the upgrade
{ "type": "call", "id": "c_8f3k2", "tool": "click", "args": { "ref": "e12" }, "timeoutMs": 20000 }
{ "type": "cancel", "id": "c_8f3k2" }                                          // MCP client cancelled; best effort
```

phone → relay

```jsonc
{ "type": "hello", "protocol": 1,
  "device": { "name": "Pixel 8", "manufacturer": "Google", "model": "GKWS6", "android": "15", "sdk": 35, "app": "0.1.0" } }
{ "type": "result", "id": "c_8f3k2", "ok": true, "text": "Clicked link \"Sign in\" …",
  "image": { "data": "<base64, no line breaks>", "mimeType": "image/jpeg" } }   // image only for screenshot
{ "type": "result", "id": "c_8f3k2", "ok": false,
  "error": { "code": "stale_ref", "message": "No element e12 on this page. The page changed; call read_page again." } }
```

Rules

1. The phone sends `hello` first. The relay routes calls only after `hello`. `hello.protocol` other than `1` → the relay closes with `4002`.
2. The phone answers every `call` with exactly one `result` carrying the same `id`. It aims to answer within `timeoutMs - 1500` ms; work that cannot finish in time is abandoned and answered with `ok:false, code:"timeout"`.
3. The phone executes calls one at a time, in arrival order.
4. The relay ignores a `result` whose `id` it no longer waits for (late or cancelled). On `cancel`, the phone may stop waiting and need not answer.
5. Close codes: `1000` normal, `1001` relay shutting down, `1002` no `hello` in time, `4001` replaced, `4002` unsupported protocol. After `4001` the phone does not reconnect on its own (two phones sharing a token would push each other off forever); the person taps Reconnect. After `4002` it retries every 30 minutes; after a `401` at the upgrade it retries slowly. Other closes reconnect with backoff (1 s doubling to 30 s, ±20%).
6. When agent mode is switched off, the phone runs no further calls and closes the socket; the relay fails anything outstanding with `phone_disconnected`.

### Error codes (`result.error.code`)

| code | meaning |
|---|---|
| `bad_args` | args missing or invalid for this tool (the message says which). |
| `no_tab` | no tab open and the tool needs one (the phone normally keeps ≥1 tab). |
| `no_such_tab` | `tabId` does not exist. |
| `stale_ref` | the `ref` is not on the current page (page navigated or element removed). |
| `not_editable` | `type_text` target (or the focused element) cannot take text. |
| `no_history` | `go_back` / `go_forward` with nothing to go to. |
| `navigation_failed` | main-frame network error (DNS, TLS, connection), with the WebView's description. |
| `timeout` | the phone could not finish in time. |
| `js_error` | a script threw; message carries the error. |
| `js_disabled` | `run_javascript` is switched off in the app's settings. |
| `unsupported` | the tool is unknown to this app version. |
| `internal` | anything else; message carries details. |

Relay-only codes (become MCP tool errors, never sent by the phone): `phone_offline`, `phone_disconnected`, `relay_timeout`.

---

## 2. Tools

The relay exposes the MCP tools below. Each maps 1:1 to a phone `call.tool` of the same name, except `phone_status`, which the relay answers itself and enriches with the phone tool `status`. The relay validates args with a schema, applies defaults, and forwards them in camelCase as listed. The phone re-validates.

### Coordinate spaces

- **Screenshot px**: pixels of the image `screenshot` returns. Its scale is deterministic, so the phone can always map without remembering the last screenshot: with the active WebView's size `W×H` in physical px,
  `s = min(1, 1568 / max(W, H), sqrt(1_100_000 / (W*H)))`, image size `round(W*s) × round(H*s)`. (Small enough that Claude never rescales it.)
- **View px** = screenshot px / `s` (WebView-local physical pixels; touch events use these).
- **Visual CSS px** = view px / `devicePixelRatio`. The page script works in visual CSS px: `(clientX - visualViewport.offsetLeft) * visualViewport.scale`, same for y.

`click` and `scroll` take `x, y` in **screenshot px**.

### Page line

Most action results end with one line describing the active tab:

```
Tab #3 · Example Domain · https://example.com/
```

`(untitled)` when the title is empty; ` · loading` appended while the main frame is still loading.

### Notes

If, during a call, the page opened a JavaScript dialog or a new tab, tried to download a file (downloads are not saved during agent calls; the person can tap the link), or a navigation failed, or (between calls) another app opened a tab, the result text ends with `Notes:` lines, e.g. `Notes: confirm("Delete item?") was dismissed (answered Cancel).`

### Load waiting

"Wait for load" means: wait until the main frame of the active tab finishes loading (`onPageFinished` for the navigation that started after the action, or `document.readyState == "complete"`), bounded by `min(timeoutMs - 3000, 30000)` ms. Hitting the bound is not an error: the result says `still loading after N s`.

### Tool list

Timeouts are the `timeoutMs` the relay sends. The relay waits `timeoutMs + 2000` before failing with `relay_timeout`. If the phone is offline when a call arrives, the relay waits up to 10 s for it to connect, then fails with `phone_offline`.

| MCP tool | phone `tool` | args (defaults) | timeoutMs | read-only |
|---|---|---|---|---|
| `phone_status` | `status` | – | 8000 | yes |
| `navigate` | `navigate` | `url` string (required), `newTab` bool (false) | 35000 | no |
| `go_back` | `go_back` | – | 35000 | no |
| `go_forward` | `go_forward` | – | 35000 | no |
| `reload` | `reload` | – | 35000 | no |
| `read_page` | `read_page` | `mode` `"full"`\|`"interactive"` ("full"), `offset` int ≥0 (0), `maxChars` int 1000–50000 (12000) | 20000 | yes |
| `screenshot` | `screenshot` | – | 20000 | yes |
| `click` | `click` | `ref` string, or `x` & `y` numbers (screenshot px). Exactly one form. | 20000 | no |
| `type_text` | `type_text` | `text` string (required, may be ""), `ref` string (optional; else the focused element), `clear` bool (false), `submit` bool (false) | 20000 | no |
| `press_key` | `press_key` | `key` one of `Enter Tab Escape Backspace Delete ArrowUp ArrowDown ArrowLeft ArrowRight PageUp PageDown Home End Space` | 20000 | no |
| `select_option` | `select_option` | `ref` string (required), `value` string or `label` string (exactly one) | 20000 | no |
| `scroll` | `scroll` | `direction` `up`\|`down`\|`left`\|`right` ("down"), `amount` number 0.1–10 (0.8, in viewport heights/widths), optional `x` & `y` (screenshot px: scroll the scrollable element under that point), or `ref` (scroll that element into view; ignores direction/amount) | 20000 | no |
| `wait_for` | `wait_for` | `text` string, `selector` string (CSS), `gone` bool (false), `timeoutS` number 0.5–30 (10). With neither text nor selector: just waits `timeoutS` (max 10). | `timeoutS*1000 + 5000` | yes |
| `list_tabs` | `list_tabs` | – | 10000 | yes |
| `new_tab` | `new_tab` | `url` string (optional) | 35000 | no |
| `switch_tab` | `switch_tab` | `tabId` int (required) | 10000 | no |
| `close_tab` | `close_tab` | `tabId` int (default: active tab) | 10000 | no |
| `run_javascript` | `run_javascript` | `script` string (required): the body of an async function; `return` a JSON-serializable value | 30000 | no |

### Phone behaviour and result text, per tool

- **status** → lines: `Agent mode: on`, `App: foreground|background · screen on|off`, `Tabs: N (active #id)`, the page line, `Viewport: 412×915 CSS px · DPR 2.63 · screenshot 757×1519 px`.
- **navigate** → input normalisation (same as the address bar): has a scheme → used as is if `http`/`https`/`about:blank`, any other scheme (`javascript:`, `file:`, `content:`, `intent:`, `data:`…) → `bad_args`; no scheme and looks like a host (`example.com`, `localhost:8080`, an IP, contains a dot and no spaces) → `https://` prefixed (`http://` for `localhost`, `10.0.2.2` and private IPv4); otherwise → search URL of the configured search engine. `newTab` → opens and activates a new tab. Waits for load. Text: `Loaded <final url>` (or `Still loading after N s`), `Title: …`, `HTTP <status>` only when the main frame got an HTTP error (≥400), then the page line. A main-frame network error → `ok:false, navigation_failed`.
- **go_back / go_forward** → `no_history` if impossible; else like navigate. **reload** → like navigate.
- **read_page** → the page script's snapshot (section 3) with a header:

  ```
  Page: <title> — <url>
  Viewport: 412×915 CSS px · scroll y 0 of 2380 · 37 refs
  ---
  <snapshot body, sliced to [offset, offset+maxChars)>
  ```

  If the body was cut: final line `…[truncated: showed chars <offset>–<end> of <total>; call read_page with offset=<end> for more]`.
- **screenshot** → JPEG (quality ≈70) of the active WebView's visible area at scale `s`. When the browser is on screen use `PixelCopy` of the window region of the WebView (captures video/canvas too); otherwise software-draw the WebView into a bitmap. Text: `Screenshot 757×1519 px (viewport 412×915 CSS px; 1.84 screenshot px per CSS px). click/scroll x,y use these pixels.` then the page line; if the app is not on screen, add `Notes: Ledon is in the background; the image may be stale.` The CSS px here are unzoomed device-independent pixels (view px ÷ devicePixelRatio), so the viewport is the WebView size ÷ DPR and the ratio is `s × DPR`, also on pinch-zoomed or desktop-overview pages. (read_page's scroll values stay in the page's layout px.)
- **click** → with `ref`: locate it (scrolling it to the viewport centre if needed); `stale_ref` if gone. Tap at its centre (or at `x,y`) with a real touch sequence (`ACTION_DOWN` then `ACTION_UP` ~50 ms later, source touchscreen) when the WebView is laid out; if that is impossible, fall back to the page script's JS click. Then wait ~400 ms; if a main-frame navigation started, wait for load (≤ 8 s). Text: `Clicked <element description>` (+ ` (JS fallback)`), `Navigated to <url>` if the URL changed, notes, page line. For `x,y` the description comes from the element at that point.
- **type_text** → with `ref`: focus it (tap it if focusing by script fails); else use the focused element; `not_editable` if the target cannot take text. `clear` empties it first. Inserts the text the way an IME commit would (page script `type`). `submit` then presses Enter natively (section 2, press_key). Text: `Typed 14 characters into textbox "Search"` (never echo text typed into a password field), `Pressed Enter` if submitted, `Navigated to …` if that navigated, page line.
- **press_key** → a native `KeyEvent` down/up pair dispatched to the WebView (Space = `KEYCODE_SPACE`, Delete = `KEYCODE_FORWARD_DEL`, Escape = `KEYCODE_ESCAPE`, …); page script `key` as fallback when there is no window focus. Waits like click if it navigated. Text: `Pressed Enter`, page line.
- **select_option** → page script `selectOption`; text: `Selected "India" in combobox "Country"`, page line.
- **scroll** → page script `scroll` / `locate`. Text: `Scrolled down 732 px; now at y 732 of 2380 (viewport 915)` or `Scrolled e12 into view`, page line. Say `Already at the bottom` (etc.) when nothing moved.
- **wait_for** → polls the page script `check` every 250 ms (re-evaluating each poll, never relying on page timers). Text: `Found "Order confirmed" after 2.3 s` / `"Loading…" gone after 1.1 s` / `Waited 3 s`. Timing out is `ok:false, timeout` with what was looked for.
- **list_tabs** → one line per tab: `* #3 · Example Domain · https://example.com/` (`*` marks the active tab, two spaces otherwise).
- **new_tab** → opens and activates; loads `url` if given (normalised like navigate) and waits; else the start page. Text: `Opened tab #4`, page line.
- **switch_tab** → text: `Switched to tab #2`, page line.
- **close_tab** → closes (the active tab by default); if it was the last tab, opens a fresh start-page tab. Text: `Closed tab #4`, page line.
- **run_javascript** → `js_disabled` unless the person turned on Settings → Allow run_javascript (default **off**: a script can read anything the page can, including cookies and storage of signed-in sites, so a prompt-injected agent should not get it by default; the error message tells Claude to use the other tools or ask the person). Runs `(async () => { <script> })()` in the page's main frame; awaits it (polling a randomly named holder, since `evaluateJavascript` does not await promises); returns `JSON.stringify(value)` truncated to 20 000 chars, `undefined` if nothing was returned. A throw or rejection → `js_error` with the message.

JavaScript dialogs: while a call is running or within 5 s after one, `alert` is dismissed, `confirm` and `prompt` are answered Cancel, `beforeunload` lets the page leave; each is reported in `Notes:`. Otherwise dialogs are shown to the user normally.

---

## 3. Page script (`android/app/src/main/assets/ledon-agent.js`)

All DOM work happens in one script, `ledon-agent.js`. The app never uses `addJavascriptInterface`.

**Calling convention.** The file defines `var LEDON = (function () { … })();`. To call method `m` with argument object `a`, the app evaluates, in the active tab:

```js
(function () {
  <contents of ledon-agent.js>
  try { return JSON.stringify({ ok: true, value: LEDON.m(<a as JSON>) }); }
  catch (e) { return JSON.stringify({ ok: false, error: String((e && e.message) || e) }); }
})()
```

`evaluateJavascript` hands back a JSON string literal, so the app decodes twice (`JSONTokener(raw).nextValue() as String`, then `JSONObject`). A `null` raw result means the frame was not ready: retry once after 300 ms, then fail with `internal`. The script is re-sent with every call (pages cannot replace it); state that must survive between calls (the ref registry) lives on a non-enumerable `window` property named `__ledon_v1`.

**Refs.** Interactive elements get refs `e1`, `e2`, … The same element keeps its ref across snapshots of the same document (a `WeakMap` element → ref and a `Map` ref → `WeakRef`); a new document starts again at `e1`. Same-origin iframes and open shadow roots are traversed; their elements get refs in the same sequence.

**Methods.** Coordinates are visual CSS px (section 2). `description` is the short form used in result texts, e.g. `link "Sign in"`, `textbox "Email"`, `button "Submit"`.

| method | argument | returns |
|---|---|---|
| `snapshot` | `{ mode: "full" \| "interactive" }` | `{ text, refCount, url, title }` |
| `pageInfo` | `{}` | `{ url, title, readyState, scrollX, scrollY, scrollWidth, scrollHeight, innerWidth, innerHeight, vvWidth, vvHeight, vvScale, vvOffsetLeft, vvOffsetTop, dpr, focused: description \| null }` |
| `locate` | `{ ref, scroll: bool }` | `{ found, x, y, rect: {left, top, width, height}, inViewport, description, editable, obscuredBy: description \| null }`. `found:false` when the ref is unknown or detached. With `scroll`, an element outside the viewport is scrolled to the centre first. `x,y` = centre of the element's visible part. |
| `describeAt` | `{ x, y }` | `{ description, ref, editable }` (assigns a ref if the element has none; `description` is `"nothing"` off-page) |
| `click` | `{ ref }` or `{ x, y }` | `{ description }`. JS fallback click: pointer/mouse down-up events then `click()`. |
| `focus` | `{ ref }` | `{ description, editable }`; puts the caret at the end of text fields. |
| `type` | `{ text, clear }` | `{ description, length }` into the focused element; throws `not_editable: …` when it cannot take text, and `insert_failed: …` when a rich editor ignored the scripted insert. Uses `document.execCommand("insertText")`, falling back to the native value setter plus `input`/`change` events (works with React-style controlled inputs). |
| `selectOption` | `{ ref, value?, label? }` | `{ description, label, value }`; throws `bad_args: …` when the element is not a native select, the option is disabled, or no option matches (label match: exact, then case-insensitive, then contains). Fires `input` and `change`. |
| `scroll` | `{ dx, dy, x?, y? }` (CSS px) | `{ target: "page" \| description, moved: bool, scrollX, scrollY, scrollWidth, scrollHeight, clientWidth, clientHeight }`. With `x,y`, scrolls the nearest scrollable ancestor of the element there. |
| `check` | `{ text?, selector?, gone }` | `{ matched }`. `text` matches visible text, case-insensitive, whitespace-collapsed; `gone` inverts. |
| `key` | `{ key }` | `{ description }`. Synthetic `keydown`/`keypress`/`keyup` on the focused element; for `Enter` in a form field also `form.requestSubmit()`. |

**Snapshot body format.** Document order; each block (paragraph, heading, list item, table row, block-level element) is one line; interactive elements appear **inline** where they are, as `[<ref> <role> "<name>" → <link target> (<states>)]`. Invisible content is skipped (`display:none`, `visibility:hidden` text, `aria-hidden="true"`, `inert`, `hidden`, closed `<details>`). Off-screen but rendered content is included.

```
# Example Domain [e1 link "home" → #top]                  ← h1–h6 as #…######, refs inline
Paris is the capital of [e2 link "France" → /wiki/France] and [e3 link "elsewhere" → https://example.org/x?y=1] .
Line one                                                  ← <br> starts a new line
- List item                                               ← nested lists indent two spaces
  - Nested item
Name | Qty                                                ← table rows, cells joined by " | "
[image: Company logo]                                     ← img with alt (full mode only)
[e4 textbox "Email" (type=email, required, value="")]
[e5 textbox "Password" (type=password, value=•••)]        ← password values are never revealed
[e6 checkbox "Remember me" (checked)]
[e7 combobox "Country" (value="India", 195 options)]
[e8 textbox "Message" (multiline, value="")]
[e9 textbox "Notes" (rich, value="")]                     ← contenteditable
[e10 clickable "Settings"]                                ← non-semantic element with click affordance
[e11 button "More" (collapsed)]                           ← <summary>
[iframe: cross-origin http://ads.example (not readable)]
```

- Link targets: same-origin → path + query + hash; other origins → full URL; `javascript:` omitted; ≤ 100 chars.
- Roles: `link`, `button`, `textbox`, `searchbox`, `checkbox`, `radio`, `switch`, `combobox` (single select, ARIA combobox), `listbox` (multi-select), `slider`, `tab`, `menuitem`, `option`, `treeitem`, `clickable` (has `onclick`, `tabindex ≥ 0`, or its own `cursor: pointer`, and contains no real control). Explicit ARIA `role` wins over the tag.
- Name: `aria-label` → `aria-labelledby` → `<label>` (without the control's own text) → button value → `alt` → for buttons/links/clickables: visible text, then an inner `img[alt]` / `[aria-label]` / svg `title` → `placeholder` → `title`. ≤ 80 chars.
- States in parentheses when present: `type=` (inputs other than text/search), `multiline`, `rich`, `checked`, `mixed`, `selected`, `pressed`, `current`, `disabled`, `readonly`, `required`, `expanded`/`collapsed`, `value="…"` (≤ 80 chars), `N options`.
- `interactive` mode: only ref items (one per line) and headings.
- An interactive element's inner text is its name and is not repeated.

**Trust.** The page script runs inside the page, so a hostile page can forge anything it returns (refs, text, coordinates). The app therefore never takes security-relevant facts from it: the URL and title in read_page's header and every page line come from the WebView itself.

**Errors.** Script errors that map to a protocol error code start with that code and a colon: `stale_ref: …`, `not_editable: …`, `bad_args: …`. `insert_failed: …` means a rich editor ignored scripted input; the app then types the text with native key events (`KeyCharacterMap.getEvents`) when it can, else fails with `not_editable`. Any other script error is `js_error` (or `internal` when the wrapper itself failed).

---

## 4. Relay HTTP surface (for reference)

| path | |
|---|---|
| `POST /mcp` | MCP Streamable HTTP endpoint (stateless). Requires `Authorization: Bearer <access token>`; `401` carries `WWW-Authenticate: Bearer resource_metadata="<PUBLIC_URL>/.well-known/oauth-protected-resource/mcp"`. `GET`/`DELETE` → `405`. |
| `GET /device` | phone WebSocket (section 1). |
| `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server` | OAuth metadata (RFC 9728, RFC 8414). |
| `/register`, `/authorize`, `/token`, `/revoke` | OAuth 2.1 with PKCE (S256) and dynamic client registration. `/authorize` shows a consent page that names the callback host (with a warning for loopback callbacks) and asks for the owner password; each consent page can be answered once. Codes are single-use (5 min). Refresh tokens rotate: each sign-in is a token family; the newest refresh token is accepted, and the previous one for 60 s (retry safety); any older one counts as reuse → `invalid_grant` and the whole sign-in is revoked. `/revoke` ends the sign-in. Every unusable code or refresh token gets `invalid_grant`. The family records live in memory, so a relay restart forgets revocations; rotating `LEDON_SIGNING_KEY` (or `LEDON_DEVICE_TOKEN` when no signing key is set) signs everyone out. |
| `GET /healthz` | `200 ok`. |
| `GET /` | a plain page saying what this is; no phone or account details. |
