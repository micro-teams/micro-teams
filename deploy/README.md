# MicroTeams — deployment bundle

This is a self-contained deployment: stock Docker images (nginx, a JRE, postgres, alpine) and the
cheese-auth image, with this project's build artifacts **bind-mounted** into them. There are no
custom images to build, and every image is pinned by digest so a deploy is reproducible.

This file is the whole manual: installing, what the proxy in front must do, how a request's origin
and client address reach the backend, lines, operator access, and upgrading. The comments in
`docker-compose.yml` and `nginx.conf` say the same things where they are configured.

## What's in here

```
docker-compose.yml     the five services (nginx, multipath, backend, cheese-auth, postgres)
nginx.conf             the domain-independent gateway (SPA + /api + /mt + /multipath/v3/): :80 for
                       the proxy in front, :81/:82 for the multipath server (see "Origin and client")
gen-env.sh             generates .env with fresh random secrets, and a first multipath/lines.json
init/                  postgres first-init SQL (creates the "microteams" schema)
CREATE.sql             the full table structure this build expects (reference only — see Upgrading)
backend/backend.jar    the backend
multipath/             multipath-server (shipped, linux/amd64), the far end of every line: clients
                       bring up one session over every line at once and it splices each stream
                       back into nginx, so a request that arrived over a line lands exactly where
                       the same request over plain HTTP lands. Also lines.json, the deployment's
                       own line list (NOT shipped: gen-env.sh writes a first one; see "Lines")
frontend/dist/         the marketing site at /, the built web client under /app/ (static,
                       domain-independent), /version, and the installable clients under /downloads/
applets/               one script per agent driver (cli, claude, codex, pi, agy, dsh), mounted into
                       the backend and swappable without touching the jar
connector/             the CLI distribution served to fresh machines: per-target dirs each
                       holding the `microteams` binary, the `multipath-client` it runs, and a
                       static `tmux` (Linux only — see below)
app_data/              NOT shipped — gen-env.sh creates it; all persistent state lives here (see below)
```

## Fresh-machine install (`curl … | sh`)

A machine with nothing installed joins in two commands:

```bash
curl -fsSL https://<your-domain>/install.sh | sh   # drops the microteams binary + a private tmux
microteams enable                                  # enroll (approve in the browser) + boot service
```

> **Run as a normal user, not root.** `| sh` installs to your `~/.local/bin`, and
> `microteams enable` registers a boot service that runs *as you* (`User=<you>`),
> so the connector — and every agent it launches — runs under your account. This matters:
> Claude Code refuses `--dangerously-skip-permissions` as root, so an agent started by a
> **root** connector hangs. `| sudo sh` works for the install too (binary → `/usr/local/bin`,
> config stays in your home, and the service still runs as the invoking user) — just don't
> install from a root login shell, which would run the connector as root and break agents.
>
> Agents also run `git` on the machine to work a team's document tree, so install git there
> (`apt/dnf/brew install git`); `install.sh` warns if it's missing. The connector itself
> installs and enrolls fine without git.

`install.sh` is served by the backend at the origin root (nginx routes `/install.sh` and
`/connector/…` straight to it, no `/mt` prefix), with the connector base and API base baked in from
your `X-Forwarded-*` origin — so the same bundle works behind any domain with nothing configured.
The binaries it downloads (`GET /connector/latest/<os>-<arch>/{microteams,tmux}`) come from the
top-level `connector/` directory, which CI populates in the bundle:

```
connector/linux-amd64/{microteams,multipath-client,tmux}
connector/linux-arm64/{microteams,multipath-client,tmux}
connector/darwin-amd64/{microteams,multipath-client}   # macOS static tmux is not published —
connector/darwin-arm64/{microteams,multipath-client}   # install.sh copies the machine's own tmux
```

It is bind-mounted read-only into the backend at `/app/connector` (the default
`application.connector-binaries-dir`). It lives at the top level, **not** under `app_data/`, because
it is a shipped build artifact, not state — `app_data/` holds only what you back up. Replacing the
binaries here (no restart needed) changes what fresh machines install and what an update fetches.
**Machines already connected do not update themselves:** each keeps its connector until somebody
runs `microteams update` on it, or pushes it an update from the operator port (see "Operator
access"). An old connector works with a newer backend.

## Deploy

```bash
MULTIPATH_ORIGIN=https://<your-domain> bash gen-env.sh
                        # once: writes .env (random secrets, config placeholders, MULTIPATH_TARGET
                        # from the origin's scheme), app_data/ and multipath/lines.json (one line:
                        # your public origin; see "Lines")
# --> now edit .env: fill in the EMAIL_SMTP_* values (see "Email" below)
chmod +x multipath/multipath-server   # a downloaded bundle zip does not keep the executable bit
docker compose up -d
docker compose ps       # wait until every service shows "healthy"
```

That's it. When all five services are healthy the stack is up, listening on **port 80** (or
`NGINX_HTTP_PORT` from `.env`).

Nothing else is required to run this. If you also want to be able to see which machines are out
there and what build each is running — and to push one of them an update — see
[Operator access](#operator-access-off-by-default) below; it is off unless you switch it on.

### Email (SMTP) — required, or nobody can register

Registration emails a verification code through **cheese-auth**, so **without working SMTP the
sign-up flow is dead** (the account is created but never verified). `gen-env.sh` writes blank
placeholders into `.env`; fill them before first real use:

| `.env` var | Meaning |
|------------|---------|
| `EMAIL_SMTP_HOST` | your relay's hostname (provider, SES, Postmark, a company mail server…) |
| `EMAIL_SMTP_PORT` | `587`/`25` for STARTTLS/plain, `465` for implicit TLS |
| `EMAIL_SMTP_USERNAME` / `EMAIL_SMTP_PASSWORD` | relay credentials |
| `EMAIL_SMTP_SSL_ENABLE` | `true` only for implicit TLS (465); `false` otherwise |
| `EMAIL_DEFAULT_FROM` | the From header, e.g. `MicroTeams <no-reply@your-domain>` |

**No domain to configure.** cheese-auth builds its verification-email links from the request's own
`X-Forwarded-*` origin, and the backend derives its CORS origin the same way — so this deployment is
domain-agnostic: one instance can sit behind several domains, with nothing about the domain baked in.
(Optional: set `APP_NAME` to rebrand the emails; default `MicroTeams`.)

Put your own reverse proxy (Caddy, nginx, a cloud LB — whatever terminates TLS) in front of port
80 and point your domain at it. Nothing here bakes in a domain: the frontend uses same-origin
relative paths and the backend learns the public origin of every request from what your proxy
forwards (see "Origin and client" below), so the **same bundle works behind any domain**. Your
proxy must:

- **Say what the browser asked for.** Pass the public host on in `Host` (or in `X-Forwarded-Host`),
  port included when it is not the scheme's own, and set `X-Forwarded-Proto: https` when it
  terminates TLS. The backend compares a browser's `Origin` with this, for CORS and for every
  WebSocket handshake: get it wrong and every POST is refused, every terminal and update socket that
  is not carried by MultiPath is refused with 403, and machines are handed the wrong address to
  enroll at and download from.
- **Upgrade WebSocket connections.** Two live channels ride WS: the machine control link
  (`/mt/machine/...`) and the terminal stream that renders an agent's screen in the browser. A proxy
  that doesn't pass `Upgrade`/`Connection` headers gives you a working UI where terminals never load
  and machines never connect.
- **Not buffer the terminal stream.** The screen is streamed; a proxy that response-buffers makes it
  update in laggy bursts. (nginx: `proxy_buffering off` for that route — the bundled nginx already
  does this internally; it matters for *your* outer proxy.)
- **Cache `/app/_expo/static/` if it caches at all.** Every file there is named by its content and
  answered with `Cache-Control: public, max-age=31536000, immutable`; every other name under `/app/`
  is `no-cache`. A CDN that respects the origin's headers caches the first and revalidates the
  rest. Cloudflare does so only when no rule of the zone bypasses its cache for these paths; a
  Cache Rule "URI Path starts with `/app/_expo/static/`: eligible for cache, edge and browser TTL
  from the origin" makes it explicit.

**Cloudflare Tunnel** works with no extra config: `cloudflared` sets the forwarded headers and
handles WebSocket automatically. Just point a tunnel at `http://<host>:80`. Cloudflare proxying to
an origin of yours (Full TLS) works the same: it sends `X-Forwarded-Proto: https`, the client in
`X-Forwarded-For` and `CF-Connecting-IP`, and the public `Host`.

## Origin and client: what the backend is told about a request

Every request reaches the backend through the bundle's nginx, by one of two ways in:

| nginx port | Who connects | Scheme the backend is told | Client address the backend is told |
|---|---|---|---|
| `:80` (published) | your proxy, or a browser when there is none | `X-Forwarded-Proto` from the proxy, else `http` | the last public address in `X-Forwarded-For` (the proxy's chain plus the address nginx saw) |
| `:81` / `:82` (not published) | the multipath server, one connection per stream | `https` on `:81`, `http` on `:82` | the session's client, from the PROXY protocol header |

The host is the request's own on both (`X-Forwarded-Host` if your proxy sends one, else `Host`, port
included), and nginx passes the port on in `X-Forwarded-Port`. The backend runs with
`server.forward-headers-strategy=native`: Tomcat takes these headers as the request's scheme, host,
port and client address whenever the request comes from a private address — the bundle's nginx
always does. Without them the backend would see nginx's plain-HTTP hop, and a browser's
`https://...` Origin would fail the same-origin check Spring makes on every WebSocket handshake.

**MultiPath and the PROXY protocol.** A client of MultiPath brings up one session over every line
at once; the multipath server opens a fresh connection to nginx for each stream of it and starts
that connection with a PROXY protocol v2 header (`-proxy-protocol`): a few bytes, before the
request, saying who the client is. The client of a session is the address of its first link, as
the proxy in front of that line reported it (`CF-Connecting-IP`, else the first `X-Forwarded-For`
entry, else the connection's peer). nginx takes the header only on `:81`/`:82`, which only the
multipath server can reach, and refuses a connection there without one. The stream carries the
request exactly as the client made it to the origin, `Host` included, so every location answers it
as it answers the same request on `:80`.

The port the multipath server hands streams to is `MULTIPATH_TARGET` in `.env`: `nginx:81` when the
public origin is https (the default when unset), `nginx:82` when it is plain http. `gen-env.sh`
writes it from `MULTIPATH_ORIGIN`; a deployment moving between http and https changes it with the
origin (`docker compose up -d multipath`).

**What to trust these for.** Scheme and host are safe to use for same-origin decisions and absolute
URLs: a web page cannot set `X-Forwarded-*` headers on a browser's request, so a hostile page cannot
make its own origin look like yours. The client address is for logs and display only: nginx passes
on whatever arrives on `:80`, so anyone who can reach `:80` (or the origin behind your CDN) without
going through your proxy can write their own `X-Forwarded-For`, and a session's first link through
a tunnel (frp, for example) reports the tunnel's address unless the tunnel itself passes the
client's on. Never authorize anything on it.

## Operator access (off by default)

There is a second, deliberately separate HTTP surface for whoever runs this deployment: enough to
answer "which machines are out there, what build is each running" and to push one machine an update,
**without opening a database client and without any user account gaining that power**.

It does not exist unless you turn it on. That is not a policy — with no management port configured,
the code that serves these endpoints is never constructed, and a request for `/ops/...` on the normal
port is an ordinary 404. There is no privileged role on the public API, so nothing you can do to a
user account grants any of this.

### Turning it on

Three settings, all three required. In `docker-compose.yml`, add to the backend's
`SPRING_APPLICATION_JSON` (mind the comma on the line above):

```json
        "management.server.port":9090,
        "application.ops.token":"${OPS_TOKEN}"
```

publish that port **to the host's loopback only**, and point the healthcheck at its new home:

```yaml
    ports:
      - "127.0.0.1:9090:9090"
    healthcheck:
      test: ["CMD-SHELL", "curl -fsS http://localhost:9090/actuator/health/readiness || exit 1"]
```

then put a long random secret in `.env`:

```bash
echo "OPS_TOKEN=$(openssl rand -hex 32)" >> .env
docker compose up -d
```

**Two things here bite if you skip them.**

*The healthcheck.* Actuator moves with the management port. Add the port without moving the
healthcheck and the backend never reports healthy — nothing is wrong with it, compose is just asking
the old address.

*The bind address.* Inside a container, do **not** set `management.server.address=127.0.0.1`: that
binds to the *container's* loopback, and your published port then reaches nothing. The loopback
restriction belongs on the host side, which is what `127.0.0.1:9090:9090` above does — the port is
reachable from that host and from nowhere else.

With `application.ops.token` unset the endpoints answer 404 even with the port open. A blank token
does not mean "no authentication"; it means the surface is closed. That is on purpose: the common
mistake is forgetting to set a secret, and forgetting must fail closed.

### Reaching it

It is not on the internet, and should not be put there. From your laptop:

```bash
ssh -N -L 9090:127.0.0.1:9090 you@your-server
```

Everything below then runs against `http://127.0.0.1:9090` through that tunnel. Even if the token
leaks, it is not something anyone can use from outside the host.

### What's out there

```bash
curl -s -H "X-Ops-Token: $OPS_TOKEN" http://127.0.0.1:9090/ops/machines | jq
```

```json
[
  {
    "id": "dev7f3c91a2b4e8",
    "name": "eu-build-01",
    "online": true,
    "build": "0.1.14",
    "connectedAt": "2026-08-20T04:11:52.331Z",
    "screens": 3,
    "updateRequestedAt": null,
    "buildWhenRequested": null
  }
]
```

`build` is what the machine itself reported. **`null` means it has not told us — not that it is
old**: a machine that has not reconnected since the backend started has not been asked yet. Treat
null as "unknown" and go and look.

`connectedAt` is when the machine last attached *to this backend process*, so it resets when you
restart the backend. That is exactly what you want when checking whether a machine came back.

### Pushing one machine an update

```bash
curl -s -X POST -H "X-Ops-Token: $OPS_TOKEN" \
     http://127.0.0.1:9090/ops/machines/dev7f3c91a2b4e8/update | jq
```

```json
{
  "outcome": "requested",
  "machineId": "dev7f3c91a2b4e8",
  "buildBefore": "0.1.13",
  "requestedAt": "2026-08-20T09:02:44.118Z",
  "note": "The machine was asked to update. Whether it did is only knowable by looking: watch it drop, reconnect, and report a build. GET /ops/machines."
}
```

**It says `requested`, and it will never say `updated`.** The machine downloads a new binary and
replaces its own running process; the moment it does, this connection is gone. Nothing on this side
can honestly report the outcome. You establish that by looking: within a few seconds `online` goes
false, then true again, and `build` is the new version. Its agents survive — the update re-execs and
keeps the tmux sessions, so nobody's session dies.

If it does **not** come back, that machine is now down and needs a hand on the box. Which is the
whole reason for the next part.

### Do one, watch it, then do the rest

There is no batch endpoint, on purpose. The way a forced update goes wrong is a binary that does not
start, and a batch is how one of those takes out every machine at once.

```bash
# 1. one machine you can afford to lose, ideally one you can reach another way
curl -s -X POST -H "X-Ops-Token: $OPS_TOKEN" http://127.0.0.1:9090/ops/machines/$ID/update

# 2. watch it leave and come back on the new build
while sleep 2; do
  curl -s -H "X-Ops-Token: $OPS_TOKEN" http://127.0.0.1:9090/ops/machines \
    | jq -r --arg id "$ID" '.[] | select(.id==$id) | "\(.online) \(.build)"'
done

# 3. only then the others, one at a time, checking between each
```

Refusals you should expect, all of them deliberate:

| Response | Meaning |
|---|---|
| `409` + `"machine is offline"` | Nothing was sent. Offline updates are **not** queued: one firing days later, long after you stopped watching, is worse than a failure you can see. |
| `429` | You already asked for this machine inside the last two minutes. A double-click must not mean two re-execs. |
| `404` (with a valid token) | No machine with that id. |
| `401` | Bad or missing `X-Ops-Token`. |
| `404` on **every** ops path | The surface is off — no token configured, or you are talking to the public port. |

### After a backend start

Version reporting is answered by the connector when it attaches, so right after the backend starts
the `build` column is `null` until each machine reconnects, which it does within seconds.

## State (all under `app_data/`, plain host directories — no docker volumes)

| Path | What |
|------|------|
| `app_data/postgresql/` | the database |
| `app_data/git/` | every team's document tree (a bare git repo per team) |
| `app_data/cheese-auth-uploads/` | avatars / uploaded files |

Back up `app_data/` and `.env` together — `.env` holds the secrets that decrypt nothing but
authorize everything, and losing the JWT secret logs everyone out.

## Lines (MultiPath)

A line is one network path from clients to this host: the public origin through its CDN, a direct
DNS name, a tunnel. Clients (the web app, its service worker, the Android app, every machine's
`multipath-client`) fetch the list from `<origin>/multipath/v3/lines`, dial every line's
`/multipath/v3/link` at once and send every byte over all of them, so a dying line costs nothing as
long as one works. The list is `multipath/lines.json`, served as it is by the multipath server
(read on every request, so no restart is needed):

```json
{"lines": [
  {"id": "origin", "url": "https://teams.example"},
  {"id": "direct", "url": "https://direct.mt.teams.example:8443"}
]}
```

Rules, enforced by the server (it refuses to start, and the line list answers 500, when the file
breaks them) and by the clients:

- Every `url` is a bare origin: scheme, host, optional port, no path and no trailing slash; ids are
  unique and non-empty; at most 8 lines are used (the server's `-max-links`).
- An `https` entry accepts only `https` lines.
- Browsers accept only lines on the site they were loaded from: the entry's host or its subdomains
  (`direct.mt.teams.example` for `teams.example`). The first line is normally the public origin
  itself.
- A client that loads the app from a host the list does not cover refuses the list, logs why, and
  uses the network the ordinary way.

To add a line:

1. Make the path reach nginx on this host: a DNS record, a port mapping, a tunnel (frp, for example)
   to the plain (`:80`) or the TLS server block. A TLS block must carry the same
   `location /multipath/v3/` as `nginx.conf` (see "TLS in front", below).
2. Check it on its own before publishing it:
   `curl -fsS https://<line>/multipath/v3/lines` must print the current list, and
   `curl -si -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' https://<line>/multipath/v3/link`
   must answer `101 Switching Protocols`.
3. Add it to `multipath/lines.json` (edit in place or replace the file: the directory is mounted, so
   both are seen). Check: `curl -fsS https://<origin>/multipath/v3/lines`.
4. Running clients pick it up within ten minutes (their refresh) or with their next session; a
   machine at once with `microteams restart` (its sessions keep running). Removing a line works the same way: clients
   close its links once another line is up.

Each client shows its lines: the web and Android apps under *me → version → lines* (with a button
that copies every diagnostic as JSON), a machine in `microteams status`. The server logs every
session, link and REJECT, and every minute a counters line
(`docker compose logs multipath | grep status:`); the same counters are JSON on its status port,
`docker compose exec multipath wget -qO- 127.0.0.1:9101`.

Requests that come over the lines reach nginx with the session's client address (the PROXY
protocol, see "Origin and client"); the multipath server's log has it too, per session and link.

## TLS in front, and the order of a reload

The bundle's `nginx.conf` is the plain server block on port 80. A deployment that terminates TLS in
this nginx as well (for lines that reach the host directly) has its own copy of the server block for
`:443` (on the production host, a hand-kept `nginx-tls.conf` mounted by
`docker-compose.override.yml`). That copy must carry every location this file has — in particular
`location /multipath/v3/`, the `log_format`/`access_log` and the `gzip` settings — and the same
forwarded headers (`X-Forwarded-Proto $fwd_proto`, `X-Forwarded-Host $fwd_host`, `X-Forwarded-Port
$fwd_port`, `X-Forwarded-For $fwd_for`; the maps are in `nginx.conf` and shared by every server
block), and has to be brought in step by hand whenever `nginx.conf` changes. It needs no
`listen ... proxy_protocol`: the multipath server talks only to `:81`/`:82` of `nginx.conf`.

nginx resolves the literal upstream names (`backend`, `cheese-auth`) once, when it loads its
configuration. **Reload nginx only after the containers it proxies to are up**: a reload while the
backend is being recreated keeps an address that no longer exists, and every `/mt/` request then
fails with 502 until the next reload. So, after an upgrade: `docker compose up -d`, wait until
`docker compose ps` shows every service healthy, then
`docker compose exec nginx nginx -t && docker compose exec nginx nginx -s reload`. (The multipath
upstream is looked up at request time and is not affected.)

## The multipath server, and why nothing may be deployed on its own

The `multipath` service is the server end of MultiPath: clients bring up one session carried over
every published line at once, and it terminates that, demultiplexes it, and splices each stream back
into nginx.

**The whole bundle goes out together — the multipath server, the backend and all three clients.** A
client reaches the deployment only through the multipath server, so a client deployed before the
server it was built for has nothing at the other end of a line.

The transport delivers every byte of a live session exactly once, but a write that was executed and
whose answer was lost — the connection died before the response came back — is still a write the
client may send again, and that is an application-level fact no transport can settle. Sending a
message carries a `clientToken` for exactly this reason and the server de-duplicates on it. Anything
new that retries a write automatically needs its own equivalent; it cannot inherit one from the
network.

## Upgrading

A new bundle is a new set of files for the same directory; state (`app_data/`, `.env`,
`multipath/lines.json`) is never part of one. In order:

1. **Compare** the new bundle with what runs, file by file: `docker-compose.yml`, `nginx.conf`,
   `gen-env.sh`, `init/`, `applets/`, `connector/`, `multipath/multipath-server`,
   `backend/backend.jar`, `frontend/dist/`, and `CREATE.sql` (see "Schema reference" below). Read
   what changed in `docker-compose.yml` and `nginx.conf` before taking them: a local edit (an image
   digest kept on purpose, say) is yours to carry over.
2. **Back up** `app_data/` (as root: the database files belong to the postgres container's user) and
   `.env`, and dump the database (`docker compose exec -T postgres pg_dump -U "$POSTGRES_USER" -Fc
   "$POSTGRES_DB" > backup.pgdump`).
3. **Replace files in place.** Overwrite the jar, `applets/*.js`, the binaries under `connector/`
   and `nginx.conf` (`cp -f`); for `frontend/dist/` clear its *contents* and copy the new ones in
   (`rsync -a --delete new/frontend/dist/ frontend/dist/`). Do **not** `rm -rf` a directory that is
   bind-mounted into a container and recreate it: the mount follows the original inode, so the
   container keeps serving the deleted one and you get `403 directory index forbidden` / `500` until
   it is restarted. The multipath server is the exception: a running executable cannot be
   overwritten (`Text file busy`), so copy the new one beside it and rename it over the old
   (`cp new/multipath/multipath-server multipath/.new && chmod +x multipath/.new && mv multipath/.new multipath/multipath-server`).
4. **Make it take effect**, nginx first when its configuration changed, because the other services'
   new behaviour may depend on it (a new port, say):
   - `nginx.conf`: `docker compose exec nginx nginx -t && docker compose exec nginx nginx -s reload`.
   - `docker-compose.yml` or `.env`: `docker compose up -d` recreates exactly the services whose
     definition changed.
   - the jar: `docker compose restart backend` (it is bind-mounted, so `up -d` alone keeps the old
     JVM running).
   - the multipath server: `docker compose restart multipath`. Every client notices within a second
     and starts a new session within two.
   - applets, `connector/`, `frontend/dist/`: nothing; they are read when asked for.
   Then wait until `docker compose ps` shows every service healthy, and reload nginx once more (see
   "TLS in front, and the order of a reload").
5. **Check** `curl -s http://127.0.0.1/version` (the new build), that the app's files answer with
   `Cache-Control: no-cache` (`curl -sI http://127.0.0.1/app/sw.js`), and the multipath server's log
   (`docker compose logs --since 5m multipath`: links come up).
6. **Connectors** are not part of this: each connected machine keeps its own until it is updated
   (see "Fresh-machine install").

**From a bundle before the PROXY protocol** (one whose `nginx.conf` has no `listen 81`): take the new
`nginx.conf` and reload nginx *before* the new `docker-compose.yml` starts the multipath server with
`-proxy-protocol` toward `:81`, or every stream fails until it is. A deployment whose public origin
is plain http also adds `MULTIPATH_TARGET=nginx:82` to `.env` (see "Origin and client").

## Notes

- **Secrets** live only in `.env` (chmod 600), generated locally, never committed.
- **Schema reference (`CREATE.sql`).** The bundle root carries the full table structure this build
  expects, generated from the backend's JPA entities. It is **not applied on deploy** — the backend
  manages its own tables (`ddl-auto=update` creates and adds, but never drops or rewrites). It's here
  so that when you upgrade you can *see* the current schema and, by diffing this file against the copy
  from the bundle you're replacing (`diff old-bundle/CREATE.sql CREATE.sql`), see exactly what changed
  — a renamed/removed column, a new table, a changed type — and perform any manual migration the
  automatic `update` won't do for you (it never drops or alters existing columns).
- **Live agents survive a backend restart.** Their terminals run in tmux on each machine, and the
  backend re-adopts them when the machine reconnects — so upgrading the jar doesn't kill running
  agents. Connectors are not upgraded by a deploy: see "Fresh-machine install" for how a connected
  machine gets a new one.
- **Images** are digest-pinned in `docker-compose.yml`; to move to newer bases, update the digests.
