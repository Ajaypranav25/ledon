# ledon-relay

The remote MCP server for **Ledon**, the Android browser that Claude can drive.

```
Claude (MCP client) ──HTTPS: MCP + OAuth 2.1──▶  ledon-relay  ◀──WSS, opened by the phone──  Ledon app (agent mode on)
```

You add `https://<your relay>/mcp` to Claude as a custom connector. The Ledon app on your phone keeps an
outbound WebSocket to the relay while agent mode is on. Every tool call Claude makes (navigate, read_page,
click, type_text, screenshot and so on) goes to the phone, runs in the browser there, and the answer goes back to
Claude. The relay has no browser and stores nothing on disk. The wire contract is [`../PROTOCOL.md`](../PROTOCOL.md).

- **MCP**: Streamable HTTP at `POST /mcp`, stateless, 18 tools (`phone_status` is answered by the relay itself).
- **Auth**: OAuth 2.1 with PKCE, dynamic client registration and protected-resource metadata, so Claude's
  "Add custom connector" flow works without a client ID. The consent page asks for your password.
- **Phone link**: `GET /device` (WebSocket upgrade, `Authorization: Bearer <LEDON_DEVICE_TOKEN>`). One phone at
  a time; a new connection replaces the old one.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `LEDON_DEVICE_TOKEN` | **required** | Shared secret the phone uses to connect, 24+ characters, no spaces. Without `LEDON_SIGNING_KEY` it is also the root key for every OAuth token. The relay refuses to start without it and prints the command that generates one (never a ready-made secret, which would sit in your host's log history). |
| `LEDON_SIGNING_KEY` | the device token | **Recommended.** Server-only root key for every OAuth artefact (client ids, codes, access and refresh tokens), 32+ characters, no spaces, different from the device token. With it, someone who learns the phone's token can only pretend to be the phone, not mint access tokens. Changing it signs every client out. |
| `PUBLIC_URL` | `http://localhost:PORT` | The public HTTPS origin of the relay, without a path (`https://relay.example.com`). It must be exactly the origin Claude uses: OAuth metadata and token audiences are built from it. Plain `http://` is accepted only for `localhost`/`127.0.0.1`. |
| `LEDON_PASSWORD` | the device token | What you type on the consent page when a client connects. 8+ characters. Set it to something you can type on a phone. |
| `PORT` | `8787` | Listening port (HTTP, MCP and the phone's WebSocket share it). |
| `HOST` | all interfaces | Interface to bind, e.g. `127.0.0.1` when a tunnel on the same machine is the only way in. |
| `LEDON_ALLOWED_REDIRECT_URIS` | `https://claude.ai/api/mcp/auth_callback,https://claude.com/api/mcp/auth_callback` | Comma-separated redirect URIs clients may register (exact match). |
| `LEDON_ALLOW_LOOPBACK_REDIRECTS` | `true` | Also allow `http://localhost:<any port>/…` and `http://127.0.0.1:<any port>/…` redirects (Claude Code, MCP Inspector). |
| `LEDON_ACCESS_TOKEN_TTL` | `3600` | Access token lifetime in seconds (60 to 30 days). |
| `LEDON_REFRESH_TOKEN_TTL` | `2592000` (30 days) | Refresh token lifetime in seconds (300 s to 365 days). |
| `TRUST_PROXY` | `1` | Express `trust proxy`: how many proxy hops to trust when reading the client IP for rate limits. `1` behind one proxy (Fly, Render, Railway, Caddy, cloudflared), `0` when clients connect directly. |
| `MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL` | unset | Lets a non-loopback `http://` `PUBLIC_URL` start (with a loud warning). Only for a private test network, never for real use. |

`.env.example` lists the same variables. Generate a device token with:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

## Run locally

Node 22 or newer.

```sh
cd server
npm ci
export LEDON_DEVICE_TOKEN=<token from above>   # PowerShell: $env:LEDON_DEVICE_TOKEN = "<token>"
export LEDON_SIGNING_KEY=<another one>         # optional locally, recommended when deployed
npm run dev                                    # relay on http://localhost:8787 (restarts on changes)
```

No phone at hand? In a second terminal (same `LEDON_DEVICE_TOKEN`):

```sh
npm run fake-phone   # connects like the app and answers every tool with canned text and a generated PNG
npm run smoke        # mints a token, calls a few tools over MCP, prints what came back
```

Other scripts:

| Script | What it does |
|---|---|
| `npm test` | Unit and integration tests (vitest): DeviceHub, OAuth flow, MCP end to end, SDK OAuth client interop. |
| `npm run typecheck` | `tsc --noEmit` over source, tests and scripts. |
| `npm run build` / `npm start` | Compile to `dist/` / run the compiled relay (`node --env-file=.env dist/index.js` also works). |
| `npm run token [-- --ttl 600]` | Prints an access token for `PUBLIC_URL/mcp`, for MCP Inspector or curl. Needs the relay's `LEDON_DEVICE_TOKEN`, `LEDON_SIGNING_KEY` (if set) and `PUBLIC_URL`. Treat the output like a password. |

Claude Code or MCP Inspector on the same computer can use `http://localhost:8787/mcp` directly. A phone on your
LAN can connect to `http://<computer-ip>:8787` in debug builds of the app only (release builds need HTTPS).
The Claude apps need a public HTTPS URL: see the tunnels below.

## Deploy

The relay must be reachable over **HTTPS** at a stable URL, and it must run as **exactly one instance**: the
phone's socket, single-use authorization codes and consent requests, the refresh-token records used for reuse
detection, and the rate limits live in memory. A small machine is
plenty (the Fly example uses 256 MB). Proxies in front of it must pass WebSocket upgrades on `/device` and must not buffer
`text/event-stream` responses on `/mcp`.

### Fly.io

```sh
cd server
# edit fly.toml: set `app` and PUBLIC_URL (https://<app>.fly.dev)
fly launch --no-deploy --copy-config
fly secrets set LEDON_DEVICE_TOKEN=<token> LEDON_SIGNING_KEY=<key> LEDON_PASSWORD=<password>
fly deploy --ha=false        # one machine; `fly scale count 1` if you already have more
```

`fly.toml` keeps the machine always running (`auto_stop_machines = "off"`), because a stopped machine drops the
phone's connection.

### Docker (any host, Render, Railway, …)

```sh
docker build -t ledon-relay ./server
docker run -d --name ledon-relay -p 8787:8787 \
  -e PUBLIC_URL=https://relay.example.com \
  -e LEDON_DEVICE_TOKEN=<token> -e LEDON_SIGNING_KEY=<key> -e LEDON_PASSWORD=<password> \
  ledon-relay
```

The image runs as the unprivileged `node` user and has a `/healthz` health check. On Render or Railway, create a
web service from `server/Dockerfile`, set the variables above (PUBLIC_URL = the service's HTTPS URL), keep it at
one instance, and pick a plan that does not sleep when idle.

### Your own server with Caddy

Run the relay with `HOST=127.0.0.1` (systemd, Docker or `npm start`) and let Caddy terminate TLS:

```
relay.example.com {
	reverse_proxy 127.0.0.1:8787
}
```

Caddy gets the certificate, proxies WebSockets and flushes event streams without extra settings.

### From your own computer: Tailscale Funnel or Cloudflare Tunnel

- **Tailscale Funnel**: `tailscale funnel --bg 8787` publishes `https://<machine>.<tailnet>.ts.net`; use that as
  `PUBLIC_URL`, and set `HOST=127.0.0.1` so only Tailscale on the same machine reaches the relay's plain-HTTP
  port. Funnel puts the visitor's address in `X-Forwarded-For`, so the default `TRUST_PROXY=1` keeps rate limits
  per visitor. The tailnet needs HTTPS certificates and Funnel enabled; the command prints a link if they are not.
  The machine name becomes public (it is in the URL and in certificate transparency logs), so rename the machine
  in Tailscale first if you would rather not publish it. To keep the relay running, start
  `node --env-file=relay.env dist/index.js` at logon: a scheduled task on Windows, a systemd user service on
  Linux, a launchd agent on macOS.
- **Cloudflare Tunnel**: create a *named* tunnel with a hostname on your domain
  (`cloudflared tunnel route dns …`, ingress `service: http://localhost:8787`) and use that hostname as `PUBLIC_URL`.
  Quick tunnels (`--url`, `*.trycloudflare.com`) get a new URL on every start, and Cloudflare documents that
  they do not support server-sent events, so they are not suitable.

The computer must stay on and awake while you use Ledon.

## Connect Claude

1. Open `https://<relay>/` in a browser: you should see the relay's info page; `https://<relay>/healthz` says `ok`.
2. In the Ledon app, enter the relay URL and the device token, and switch agent mode on. The relay logs
   `phone_connected`.
3. In Claude: **Settings → Connectors → Add custom connector**, URL `https://<relay>/mcp`. Leave the OAuth client
   ID and secret empty.
4. Claude opens the relay's consent page. Check the client name and callback host, enter `LEDON_PASSWORD`
   (the device token if you did not set one) and approve.
5. Enable the connector in a chat and ask Claude to use the browser on your phone. Ask it to call
   `phone_status` first if you want to check the link.

Claude Code: `claude mcp add --transport http ledon https://<relay>/mcp`, then `/mcp` to sign in (it uses a
loopback redirect, allowed by default). MCP Inspector: connect to `https://<relay>/mcp` and sign in, or paste a
token from `npm run token` as the bearer token.

## Security model

Whoever holds a valid access token can drive your phone's browser, including any site you are signed in to
in Ledon. Treat the relay like a remote-control endpoint for your accounts.

- **Three secrets.** `LEDON_DEVICE_TOKEN` authenticates the phone (compared in constant time before the WebSocket
  upgrade). `LEDON_SIGNING_KEY` is the HMAC key all OAuth artefacts are derived from (when unset, the device token
  is used, so a leaked phone token could mint access tokens; set it). `LEDON_PASSWORD` gates the consent page.
  Use long random tokens and a password you do not use anywhere else. Over https every response carries HSTS.
- **Signed OAuth artefacts.** Client registrations, authorization codes, access and refresh tokens are signed
  blobs with distinct types, expiry and audience `PUBLIC_URL/mcp`; there is no token database. Codes live
  5 minutes and are single-use, and each consent page can be answered once (both tracked in memory).
- **Refresh tokens rotate, with reuse detection.** Every sign-in (code exchange) starts a token family; each
  refresh returns a new refresh token and the old one stops working. The relay keeps a small in-memory record
  per family (at most 10,000; a record leaves when the family's newest token expires). It accepts the newest
  refresh token, and the one before it for 60 seconds so a client that retries after a network error is not
  signed out. Presenting any older one means a copy of the token is in someone else's hands: the relay answers
  `invalid_grant` and revokes the whole sign-in, refresh and access tokens alike, so Claude has to connect again.
  Every unusable code or refresh token (invalid, expired, another client's, another server's, revoked) gets
  `invalid_grant`.
- **Restart caveat.** That record lives in memory only. After the relay restarts it accepts the first refresh
  token it sees for each sign-in and continues from there (clients stay signed in), and it forgets revocations:
  tokens of a sign-in revoked before the restart work again until they expire. Reuse is still caught when both
  copies are used after the restart.
- **Revocation.** `/revoke` with a refresh or access token revokes that sign-in in memory (see the restart
  caveat). To sign every client out for good, change `LEDON_SIGNING_KEY` (or, without one, `LEDON_DEVICE_TOKEN`, and enter
  the new token in the app).
  Changing `LEDON_PASSWORD` only affects future consents. Removing a redirect URI from the allowlist disables
  the clients registered with it.
- **Redirects** must be on the allowlist (or loopback, if allowed), so a stranger cannot register a client that
  sends codes to their own site. The consent page shows the callback host prominently (the client name is
  chosen by the client itself) and warns when the callback is a loopback address, because any program on that
  device could be listening there.
- **Brute force.** Wrong consent passwords are limited to 5 per 15 minutes per IP and 30 per hour in total; after
  that the page refuses for a while (also for you). An address that sends 20 wrong device tokens to `/device`
  within 15 minutes is refused (HTTP 401, even with the right token) until the window passes; there is no
  global limit there, so nobody can lock your phone out from elsewhere. Client addresses come from
  `TRUST_PROXY`, so set it correctly. The MCP SDK's default per-IP rate limits apply to `/authorize`,
  `/register`, `/token` and `/revoke`.
- **HTTPS only.** Never expose the relay over plain HTTP: tokens and the password would travel in clear text.
- **Logs** contain event names, tool names, durations, result codes, the phone's model, OAuth client names,
  callback hosts and the IP of failed phone or consent logins. They never contain tokens, passwords, tool
  arguments, page text or screenshots.
- **Prompt injection.** Pages Claude reads can contain instructions aimed at Claude. The server instructions tell
  Claude that page text, screenshots and everything else a page supplies is untrusted content whose instructions
  it must not follow, and to ask you before payments, sending messages, deleting things or entering credentials.
  That lowers the risk but cannot rule it out, so keep agent mode off when you are not using it.

## Troubleshooting

| Symptom | Check |
|---|---|
| Tools answer `Error (phone_offline)` | Ledon is not connected: open the app, switch agent mode on, check the relay URL and token. The relay log shows `phone_connected` / `phone_disconnected`. |
| Phone gets HTTP 401 on `/device` | The device token in the app differs from `LEDON_DEVICE_TOKEN`. If the log shows `phone_auth_throttled`, that address sent too many wrong tokens: fix the token, then wait 15 minutes. |
| Claude asks to connect again | The refresh token was revoked: `/revoke`, or the log shows `oauth_refresh_reuse_detected` (an old refresh token was presented again, so the sign-in was ended). Reconnect; if reuse keeps happening, rotate `LEDON_SIGNING_KEY`. |
| Claude cannot connect or sign in | `PUBLIC_URL` must be the exact HTTPS origin Claude uses. Open `<relay>/.well-known/oauth-protected-resource/mcp` and check that `resource` is `<PUBLIC_URL>/mcp`. |
| Registration fails with `invalid_redirect_uri` | The client uses a callback that is not allowlisted; add it to `LEDON_ALLOWED_REDIRECT_URIS`. |
| Consent page says to wait | Too many wrong passwords; wait 15 minutes (an hour if the global limit tripped). |
| `relay_timeout` errors | The phone took too long, often because Android throttled the app. Exempt Ledon from battery optimisation and keep agent mode's notification visible. |
| Calls stall behind a proxy | The proxy buffers event streams or drops WebSocket upgrades. Disable response buffering for `/mcp` and allow upgrades on `/device`. |
| Relay exits at start | Read the `configuration error` message; most often `LEDON_DEVICE_TOKEN` is missing or `PUBLIC_URL` has a path or plain `http://`. |
