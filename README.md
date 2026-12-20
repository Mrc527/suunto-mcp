# MCP for Suunto

**MCP for Suunto** is an [MCP](https://modelcontextprotocol.io) server that lets **any AI app** (Claude, ChatGPT, Codex, VS Code, Cursor and others) read your **Suunto** data: workouts, daily steps and energy, 24/7 heart rate, sleep, recovery, routes and points of interest. It can also add routes and points of interest to your Suunto App, and from there they can sync to your watch. Ask in your own words: "How far did I run this month?", "How did I sleep this week?", "Compare my last two trail runs", "Add this GPX route to my Suunto App".

You can use the hosted service at [suunto.mcp.visin.ch](https://suunto.mcp.visin.ch) (MCP address `https://suunto.mcp.visin.ch/mcp`) or run your own copy. All MCP servers by the same author are listed at [mcp.visin.ch](https://mcp.visin.ch). The command, the npm package and the Docker image are called `suunto-mcp`.

> **Independent project.** MCP for Suunto is an independent open-source project by Marco Visin. It uses the official Suunto Cloud API, but it is not made by, affiliated with, or endorsed by Suunto. Suunto is a registered trademark of Suunto Oy. The logo is our own artwork, not Suunto's.
>
> You connect your Suunto account on Suunto's own sign-in page (OAuth 2.0). This server never sees your Suunto password.
>
> **Not medical advice.** Heart rate, sleep and recovery values come from your watch. They are not medical advice, and the AI app can make mistakes when it reads them. Routes and points of interest are not for navigation or safety decisions.

This repository replaces an older prototype of the same name (a Next.js app on Vercel at `suunto-mcp.vercel.app`). Nothing of it is kept, and that Vercel deployment can be removed (see [Deploy from main](#deploy-with-github-actions-cicd), step 6).

There are two ways to run it:

| | Web service (multi-user) | Local (single user) |
| --- | --- | --- |
| For | AI apps that connect to remote MCP servers (Claude, ChatGPT, Codex, VS Code, ...), shared by many people | Claude Desktop, Claude Code, Cursor, VS Code and other local MCP clients |
| Start with | `suunto-mcp --web` (or Docker) | `suunto-mcp` (stdio) |
| Suunto app keys | The operator's, from the Suunto API Zone, in the server environment | Your own, from your own app in the Suunto API Zone |
| Sign-in to Suunto | Each user clicks **Connect Suunto** on the account page and allows access on Suunto's page; only encrypted tokens are kept | `suunto-mcp --login` once, then a token file |
| AI app sign-in | OAuth: each user creates an account and connects their AI app | None (stdio), or a bearer token (`--http`) |
| Settings | Web pages for users, plus an admin page | Environment variables |

What the AI can do:

| Area | What the AI can do |
| --- | --- |
| Workouts | List workouts by date and sport, read every detail of a workout (laps, heart rate zones, training effect, weather, dive and swim data when the watch recorded them), and its sample streams (heart rate, altitude, speed, pace, cadence, power, temperature, depth, distance, GPS track) |
| Statistics | Number of workouts, total time, distance, ascent, energy, average heart rate, longest and farthest workout, per week, month, year or sport |
| Files | Export a workout as a FIT file |
| Daily activity | Steps and energy per day, and 24/7 samples: heart rate, steps, energy, SpO2, HRV and altitude, per hour or per day |
| Sleep and recovery | Each night's sleep (deep, light and REM sleep, heart rate, HRV, SpO2, quality), naps, and recovery balance and stress state |
| Routes and places | List your routes, read a route or its GPX file, list your points of interest; add a GPX route or a point of interest to the Suunto App (they can sync to the watch) |

## Contents

- [Web service for AI apps (multi-user)](#web-service-for-ai-apps-multi-user)
  - [Deploy](#deploy)
  - [Suunto API Zone setup](#suunto-api-zone-setup)
  - [Call limits](#call-limits)
  - [Deploy with GitHub Actions (CI/CD)](#deploy-with-github-actions-cicd)
  - [Connect an AI app](#connect-an-ai-app)
  - [MCP Events](#mcp-events)
  - [Start page, languages and logo](#start-page-languages-and-logo)
  - [Admin page](#admin-page)
  - [Demo account](#demo-account)
  - [Web service configuration](#web-service-configuration)
  - [How sign-in to this server works (OAuth)](#how-sign-in-to-this-server-works-oauth)
- [How the Suunto connection works and what is stored](#how-the-suunto-connection-works-and-what-is-stored)
- [Local mode (single user)](#local-mode-single-user)
- [Client setup (local mode)](#client-setup-local-mode)
- [Configuration reference (local mode)](#configuration-reference-local-mode)
- [Tools](#tools)
- [Security](#security)
- [Troubleshooting](#troubleshooting)
- [Development](#development)

## Web service for AI apps (multi-user)

In web mode the server is a small website plus an MCP endpoint:

- People **create an account** on the website. On the account page they click **Connect Suunto**. Suunto's own sign-in page opens: they sign in with their Suunto App account there and allow access. Suunto sends them back to the server, which keeps only the Suunto tokens, encrypted. The Suunto password never reaches the server. They also choose the units (metric or imperial) and their time zone (it decides what "today" and "this week" are), and can turn on read-only mode.
- Once connected, the account page shows the Suunto username, when the connection was made and the number of workouts Suunto had for the 30 days before that (counted once, when the connection was made; "100+" means more than 100), or why that test request failed. (Showing the page never calls Suunto, to save the API's call limit.) Units, time zone and read-only can be changed there at any time. **Reconnect** runs the Suunto sign-in again; when the user signs in to another Suunto account there, the server also asks Suunto to end the connection of the previous one. **Remove** ends the connection at Suunto and deletes the stored tokens. If Suunto ends the connection, the page and the AI app both say so, and the user connects again with **Connect Suunto again**. If the server has no Suunto app keys (for example while the operator changes them), a saved connection stays saved and the page shows it as "not available right now".
- They add **one URL** (`https://your-server/mcp`) to their AI app (in Claude a **custom connector**). The app opens a sign-in window, they sign in to your server and click **Allow**. From then on the app works with *their* Suunto data.
- An **admin page** controls who can sign up (request access with approval, invite codes, open, closed), read-only mode for everyone, which AI apps may connect, token lifetimes, users and connected apps, and shows the Suunto connection of the server: whether the app keys are set, the redirect URI and the call limits. Its **usage statistics** page shows how the service is used, from the activity log.

### Deploy

Claude connects from Anthropic's cloud, so the server must be reachable on the internet over **HTTPS on port 443** with a normal certificate and a public IPv4 address.

You also need the keys of an app in the **Suunto API Zone** (a client id, a client secret and a subscription key): see [Suunto API Zone setup](#suunto-api-zone-setup). Without them the service still starts and demo accounts work, but real accounts cannot connect Suunto. The account page then says that the administrator has not set up the Suunto connection yet.

**Docker Compose with automatic HTTPS (recommended).** Point a DNS name at your machine, open ports 80 and 443, then:

```bash
git clone https://github.com/Mrc527/suunto-mcp.git
cd suunto-mcp/deploy
cp .env.example .env        # set DOMAIN, ADMIN_EMAIL, ADMIN_PASSWORD and the three SUUNTO_ keys
docker compose up -d
```

[Caddy](https://caddyserver.com) obtains the certificate. Open `https://DOMAIN`, sign in with the admin account, and you are done. Data (the SQLite database and the encryption key) lives in the `data` volume: **back it up**.

**Without Docker** (Node.js 22.13 or newer):

```bash
npm install && npm run build
PUBLIC_URL=https://suunto-mcp.example.com TRUST_PROXY=1 DATA_DIR=/var/lib/suunto-mcp \
  SUUNTO_CLIENT_ID=... SUUNTO_CLIENT_SECRET_FILE=/etc/suunto-mcp/client-secret \
  SUUNTO_SUBSCRIPTION_KEY_FILE=/etc/suunto-mcp/subscription-key \
  node dist/index.js --web --port 3000
```

`--web` cannot be combined with `--check`, `--http` or `--stdio`. Put it behind an HTTPS reverse proxy (see [deploy/nginx.conf.example](deploy/nginx.conf.example)): forward everything to port 3000, keep the `Host` header (the server answers only for the host name of `PUBLIC_URL`, see [Security](#security)), allow at least 300 seconds read timeout, allow request bodies of at least 8 MB (a route import sends a GPX file of up to 5 MB) and do not strip the `WWW-Authenticate` header. If you use Cloudflare, do not enable "Block AI bots" or "Bot Fight Mode" for this host: Claude's requests (User-Agent `Claude-User`, from `160.79.104.0/21` and `153.61.208.0/20`) would be blocked.

The server needs outbound HTTPS to:

- Suunto: `cloudapi-oauth.suunto.com` (sign-in and tokens) and `cloudapi.suunto.com` (data).
- The hosts of the AI apps' client metadata documents. When an app connects with a `client_id` URL, the server fetches that document, for example from `claude.ai` or `chatgpt.com`. If the fetch fails, built-in copies of Claude's and ChatGPT's documents are used; other apps that sign in this way cannot connect without it.
- Its own `PUBLIC_URL`, for **Check public setup** on the admin page.
- Your SMTP server, only if you want e-mails about access requests and welcome e-mails to approved people.
- With [MCP Events](#mcp-events) on: the callback addresses the AI apps subscribe with (https, public IP addresses only).

It needs no other outbound access. Suunto needs to reach the server only for [MCP Events](#mcp-events), which are off by default: it then posts its notifications about new workouts, sleep, recovery, 24/7 activity and routes to `/suunto/webhook`. Otherwise only the browser redirect back to `/suunto/callback` is used.

If no administrator is configured (both `ADMIN_EMAIL` and `ADMIN_PASSWORD`), the first person who signs up becomes the administrator. After that, the server works by approval: other people can **request access** (with an optional message), and an administrator approves or rejects each request on the admin page. You can switch to invite codes only, open sign-up or closed sign-up there.

### Suunto API Zone setup

The server talks to Suunto through the official **Suunto Cloud API**. Suunto gives API access to companies and organizations in its partner program, not for personal use. The operator of a server (the hosted service, or you if you run your own copy) needs:

1. **Become a Suunto partner.** Create an account at [apizone.suunto.com](https://apizone.suunto.com) and apply for the Suunto partner program; Suunto accepts you and you sign its API agreement. One API Zone account has one app. A test server and a production server need separate accounts.
2. **Subscribe to the Developer API** (under *Products*). It has every endpoint of the production API, but a low limit: 10 calls per minute and 200 calls per week. The limit counts every call of your app, so all users of your server share it, and one question to the AI can take several calls (workout statistics take about one call per 100 workouts, three months of sleep take 4 calls of 28 days). Use it for testing. The server spaces its own calls to stay under this limit (see [Call limits](#call-limits)).
3. **Set up the app** in your API Zone *Profile > OAuth settings*: the **App name** (users see it on Suunto's page and in the Suunto App), a **Client secret** that you choose, and the **Redirect URI** `https://<DOMAIN>/suunto/callback`. For the hosted service that is `https://suunto.mcp.visin.ch/suunto/callback`. Suunto then shows the generated **Client Id**.
4. **Copy the three keys**: the client id, the client secret and the **subscription key** of your API subscription (the primary or the secondary key, both work). Put them in the server environment as `SUUNTO_CLIENT_ID`, `SUUNTO_CLIENT_SECRET` and `SUUNTO_SUBSCRIPTION_KEY`: in `.env` next to the compose file, or as GitHub secrets for the [CI/CD deploy](#deploy-with-github-actions-cicd). Set all three or none: with only some of them the server does not start. Then run `docker compose up -d` (or deploy again).
5. **Check it** on the admin page: the **Suunto API** card says whether the three keys are set (it never shows them) and which redirect URI to register. Then connect your own Suunto account on the account page.
6. **Go to production** when you are ready: subscribe to the **Production API** and fill in Suunto's content form (the app information in your API Zone profile), so that Suunto accepts the production subscription. Suunto then lists your app among the partner services in the Suunto App. Replace `SUUNTO_SUBSCRIPTION_KEY` with the key of the production subscription. The client id, the secret and the redirect URI stay the same. Then raise the server's own [call limits](#call-limits) (`SUUNTO_CALLS_PER_MINUTE` and `SUUNTO_CALLS_PER_USER_PER_DAY`) to fit the limits of the production subscription, or set them to 0 (no limit), and run `docker compose up -d`. The admin page shows the limits in use.

Suunto asks partners not to poll its API. This server never polls: it only calls Suunto while a tool runs, for the user who asked, once when a user connects Suunto (the test request), and with [MCP Events](#mcp-events) once for a new workout that Suunto's notification does not include, never just to show a web page. To save calls, it keeps recent answers of each real account in memory for a few minutes (see [Hosts, limits and the cache](#how-the-suunto-connection-works-and-what-is-stored)).

If you move the server to another host name, register the new redirect URI `https://NEW-DOMAIN/suunto/callback` in the API Zone (the form takes several redirect URIs, one per line, so the old one can stay while you move). `SUUNTO_REDIRECT_URI` cannot point anywhere else: it must be on the host of `PUBLIC_URL`, with the path `/suunto/callback`.

### Call limits

Suunto counts every call of the app, for all users together: the Developer API allows 10 calls per minute and 200 calls per week. So the server counts its own requests to Suunto too, and stays under the limits before Suunto refuses anything. One limiter for the whole process counts every data request, retries included. Sign-in and token requests do not count, and demo accounts never count. In the web service the counts per user are kept in the database, so a restart does not reset them.

| Variable | Default | What it limits |
| --- | --- | --- |
| `SUUNTO_CALLS_PER_MINUTE` | `10` (the Developer API's limit) | Requests of the whole server in any 60 seconds. A request without a free slot waits for one, up to 45 seconds. When the wait would be longer, the AI app gets "Suunto's call limit for this service is reached. Try again in 50 seconds." at once. |
| `SUUNTO_CALLS_PER_USER_PER_DAY` | `100` in the web service, no limit in local mode | Requests of one user per day (UTC). When they are used up, the AI app gets "You reached this service's daily limit of 100 Suunto requests for your account. Try again tomorrow." The test request of **Connect Suunto** counts too. A daily limit alone does not protect the weekly quota: it starts again at midnight UTC, so one user could make 100 requests before midnight and 100 after it. |
| `SUUNTO_CALLS_PER_USER_PER_WEEK` | `100` in the web service, no limit in local mode | Requests of one user in any 7 days, so one person cannot use up the weekly quota that all users share (100 is half of the Developer API's 200). When they are used up, the AI app gets "You reached this service's limit of 100 Suunto requests per week for your account. Try again in 2 days." |

`0` turns a limit off; an empty value means the default (the Docker Compose files pass all three, empty unless you set them in `.env`). A value that is not a whole number stops the start. **After Suunto accepts the Production subscription, raise them** to fit its limits, or set them to 0. With the deploy pipeline, the three values come from the workflow: repository variables of the same name (Settings > Secrets and variables > Actions > Variables), or else the Production defaults in [ci.yml](.github/workflows/ci.yml): 60 per minute, 500 per user per day, no weekly cap. Each deploy writes them to `.env` on the server. The hosted service runs on the Production API with these values. The admin page shows the limits in use. In local mode the limits count the requests of one process: two AI apps that each start the server have a limit each, but share the app's quota at Suunto.

Three more rules keep one question from spending many calls or running too long:

- When Suunto itself answers with its call limit (HTTP 429, or 403 with its weekly quota text), the server sends no request for anyone until the wait Suunto names is over (one minute when it names none). Each call gets "Suunto's call limit for this service is reached. Try again in 2 days." at once. In the web service this stop is kept in the database, so a restart does not end it.
- One tool call waits for free slots at most 45 seconds in all, so it ends before an AI app gives up on it (most wait 60 seconds).
- A workout list or statistics call sends at most `SUUNTO_CALLS_PER_MINUTE` requests (40 when it is 0). With the default of 10, statistics count about the newest 850 workouts of the range. When a call stops early, the answer says how far back it read (or counted) and how to ask for the older part. When a limit that ends within two minutes stops it, the answer keeps what was read and gives the limit's own message. A daily or weekly limit is an error, as it is.

### Deploy with GitHub Actions (CI/CD)

The workflow [.github/workflows/ci.yml](.github/workflows/ci.yml) tests every pull request and deploys every push to `main` to your own server: over SSH (the default), or, for a server GitHub cannot reach, by the server itself ([pull mode](#pull-mode-a-server-github-cannot-reach)). The default server is `node1.tail79305a.ts.net`, and the hosted service runs there as `suunto.mcp.visin.ch`, next to MCP for PADI and MCP for iCloud.

What happens on a push to `main`:

1. **Test**: type check, build, unit tests and integration tests on Node.js 22 and 24. The integration tests run against an in-process mock of the Suunto API, OAuth and data (`SUUNTO_MCP_IT=1`), so CI needs no Suunto account and no API keys, and never talks to Suunto.
2. **Image**: build the Docker image for `linux/amd64` and `linux/arm64` (so it runs on Intel/AMD and on ARM servers such as Oracle Cloud Ampere), start each one and check that it works (health check, sign-in page, OAuth discovery, MCP endpoint). Then publish it to `ghcr.io/mrc527/suunto-mcp` with the tags `sha-<commit>` and `latest`.
3. **Deploy** (SSH mode): connect to the server over SSH (the server's host key is pinned), copy [deploy/server](deploy/server) to it and run `deploy.sh`, which:
   - pulls the new image by its digest. It uses the job's own token, which can read this repository and its packages and expires when the job ends. The login is kept in a temporary folder and deleted right after.
   - writes the Suunto app keys to `.env`, if they are set as GitHub secrets (see step 5 below),
   - saves a copy of the database inside the data volume (`/data/backups`, the newest 10 are kept),
   - restarts the service with the new image and waits for its health check,
   - switches back to the last healthy version by itself if the new one does not become healthy.
4. **Public check**: wait until `https://DOMAIN/healthz` answers from the internet, and check that the OAuth metadata there belongs to this service.

In pull mode step 3 runs on the server instead: a systemd timer runs [deploy/server/pull-deploy.sh](deploy/server/pull-deploy.sh) every minute. When `ghcr.io/mrc527/suunto-mcp:latest` has a new digest, it installs the deploy files from that image and runs the same `deploy.sh`, without anything from GitHub: `.env` on the server keeps all its values except `SUUNTO_MCP_IMAGE`. The workflow waits up to 10 minutes until `https://SUUNTO_DOMAIN/healthz` reports the commit (`revision`) and the run that built the image (`build`), checks that it keeps reporting them for a minute (the server switches back to the previous version when the new one fails), then runs step 4.

Pull requests only run steps 1 and 2, and nothing is published. Deploys never run at the same time.

#### One-time setup

**Shortcut for Ubuntu servers:** [deploy/server/setup-server.sh](deploy/server/setup-server.sh) does steps 1 to 3 and prepares the secrets for step 5. Copy it to the server (for example paste it into `nano setup-server.sh`), run `sudo bash setup-server.sh` and answer its questions: the host names, how your reverse proxy reaches the service, the administrator account and the three Suunto app keys (the secret and the key are not shown while you paste them; press Enter to skip them for now). It writes the two GitHub secrets to a file only root can read and prints what to do next. You still need step 4 (DNS, and the reverse proxy unless you use Traefik) and to add the secrets in GitHub. The steps below explain what it does.

**Sharing a server with MCP for PADI and MCP for iCloud.** The services can run on the same machine (they do on `node1.tail79305a.ts.net`). They share the `deploy` user, but each has its own folder (`~/suunto-mcp`), its own SSH key for GitHub and its own host name. With Traefik in Docker (as on `node1.tail79305a.ts.net`) none of them needs a port on the machine: Traefik reaches each one over a shared Docker network, and `setup-server.sh` suggests the network, entrypoint and certificate resolver of a container Traefik already routes (for example MCP for PADI). Only a proxy installed on the machine itself (nginx, Caddy) needs a local port per service. `setup-server.sh` asks which case you have and writes the matching `compose.override.yml`.

**1. Prepare the server.** Install Docker Engine with the Compose plugin ([instructions](https://docs.docker.com/engine/install/)). Then create a user that is only used for deploys (works on Ubuntu and Oracle Linux; skip this if the user exists already, for example from MCP for PADI):

```bash
sudo useradd -m -s /bin/bash deploy
sudo usermod -aG docker deploy
```

Members of the `docker` group control Docker, so they are as powerful as root on that machine. Keep this user for deploys only.

**2. Create an SSH key for GitHub** on your computer (without a passphrase):

```bash
ssh-keygen -t ed25519 -N "" -C "github-deploy suunto-mcp" -f suunto-mcp-deploy
cat suunto-mcp-deploy.pub
```

On the server, add that public key for the deploy user, with the word `restrict` in front of it (it turns off port forwarding and terminals for this key; the deploy does not need them). Paste your own key in place of `ssh-ed25519 AAAA...`:

```bash
sudo -u deploy sh -c 'mkdir -p -m 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys'
echo 'restrict ssh-ed25519 AAAA... github-deploy suunto-mcp' | sudo -u deploy tee -a /home/deploy/.ssh/authorized_keys
```

**3. Create the settings file on the server** (with `nano`, `vi` or any editor):

```bash
sudo -u deploy mkdir -p /home/deploy/suunto-mcp
sudo -u deploy nano /home/deploy/suunto-mcp/.env
sudo chmod 600 /home/deploy/suunto-mcp/.env
```

Start with this, using your own values:

```bash
DOMAIN=suunto.mcp.visin.ch
ADMIN_EMAIL=you@example.com
ADMIN_PASSWORD='a long password'
SUUNTO_CLIENT_ID=
SUUNTO_CLIENT_SECRET=
SUUNTO_SUBSCRIPTION_KEY=
```

Fill in the three Suunto keys (in single quotes) when you have them, or leave all three empty: the
service then starts, but only demo accounts work until you add them here or as GitHub secrets
(step 5). Set all three or none: with only some of them the service does not start.

Set both `ADMIN_EMAIL` and `ADMIN_PASSWORD`: the service is online as soon as the first deploy finishes, and without them the first person who signs up becomes the administrator. Put values that contain a `$` in single quotes. The Suunto keys can also come from GitHub secrets instead (step 5). All other options (`MASTER_KEY`, `TRUST_PROXY`, `SMTP_URL`, the [call limits](#call-limits), ...) are explained in [deploy/server/.env.example](deploy/server/.env.example); each deploy copies that file next to `.env` and only changes the `SUUNTO_MCP_IMAGE` line of `.env` (and the Suunto keys, when they are GitHub secrets). `DOMAIN` needs a DNS record pointing to the server, and Claude needs `https://DOMAIN` on port 443 with a valid certificate.

**4. Point your reverse proxy at the service.** Give it its own host name (for example `suunto.mcp.visin.ch`, a DNS record for the same server). `compose.yml` publishes no port on the server: how the proxy reaches the service goes in a `compose.override.yml` next to `compose.yml` on the server. Docker Compose loads it by itself, and the pipeline never touches it. `setup-server.sh` writes it for you; these are the cases:

- **A proxy that runs in Docker** (Traefik, Nginx Proxy Manager, ...): no port is needed. Put both on the same Docker network and forward to `http://suunto-mcp:3000` (inside the Docker network the port is always 3000):

  ```yaml
  services:
    suunto-mcp:
      networks: [default, proxy]
  networks:
    proxy:
      external: true
      name: your-proxy-network
  ```

  **Traefik** with the Docker provider also needs labels. Use the entrypoint and certificate resolver names of your Traefik (`docker inspect` another routed container, such as MCP for PADI, to see them). One router per host name, so each name gets its own certificate (with all names in one router, Traefik asks for one certificate, and one name without DNS blocks them all). Keep only the routers for the names you use:

  ```yaml
  services:
    suunto-mcp:
      networks: [default, proxy]
      labels:
        - traefik.enable=true
        - traefik.docker.network=your-proxy-network
        - traefik.http.services.suunto-mcp.loadbalancer.server.port=3000
        # The main address (DOMAIN)
        - traefik.http.routers.suunto-mcp.rule=Host(`suunto.mcp.visin.ch`)
        - traefik.http.routers.suunto-mcp.entrypoints=websecure
        - traefik.http.routers.suunto-mcp.tls.certresolver=myresolver
        - traefik.http.routers.suunto-mcp.service=suunto-mcp
        # An older address (ALIAS_DOMAINS)
        - traefik.http.routers.suunto-mcp-old.rule=Host(`old-suunto-mcp.example.com`)
        - traefik.http.routers.suunto-mcp-old.entrypoints=websecure
        - traefik.http.routers.suunto-mcp-old.tls.certresolver=myresolver
        - traefik.http.routers.suunto-mcp-old.service=suunto-mcp
        # The hub page (HUB_DOMAIN)
        - traefik.http.routers.suunto-mcp-hub.rule=Host(`mcp.example.com`)
        - traefik.http.routers.suunto-mcp-hub.entrypoints=websecure
        - traefik.http.routers.suunto-mcp-hub.tls.certresolver=myresolver
        - traefik.http.routers.suunto-mcp-hub.service=suunto-mcp
  networks:
    proxy:
      external: true
      name: your-proxy-network
  ```

  After creating or changing the file, run `docker compose up -d` in that folder as the deploy user.

- **A proxy installed on the server** (nginx, Caddy): publish a local port with this `compose.override.yml`, and set `HOST_PORT` in `.env` (3000 by default; each service on the machine needs its own):

  ```yaml
  services:
    suunto-mcp:
      ports:
        - "${BIND_ADDRESS:-127.0.0.1}:${HOST_PORT:-3000}:3000"
  ```

  Then point the proxy at `127.0.0.1:HOST_PORT`: for nginx see [deploy/nginx.conf.example](deploy/nginx.conf.example); for Caddy:

  ```
  # Other addresses (ALIAS_DOMAINS) and the hub (HUB_DOMAIN) go here too, and in the certificate:
  suunto.mcp.visin.ch, old-suunto-mcp.example.com, mcp.example.com {
      reverse_proxy 127.0.0.1:3002
  }
  ```

- **No proxy on the server**: add `COMPOSE_PROFILES=caddy` to `.env`. The bundled Caddy then answers on ports 80 and 443 and gets a Let's Encrypt certificate by itself (for `DOMAIN` only: other addresses and the hub need a proxy of your own). Only one service on a machine can do this: if MCP for PADI or MCP for iCloud uses its bundled Caddy already, use a shared proxy instead.

**More than one address.** The Caddy and Traefik examples above route three host names to the service: the main one (`DOMAIN`), an older address that apps and directory listings still use (`ALIAS_DOMAINS` in `.env`), and the hub page that lists the operator's MCP servers (`HUB_DOMAIN`). The hub shows this service first, then the operator's other MCP servers, which run elsewhere; they are listed in [src/web/hub-servers.ts](src/web/hub-servers.ts) (today [MCP for PADI](https://github.com/Mrc527/PADI-MCP) at `padi.mcp.visin.ch`, [MCP for iCloud](https://github.com/Mrc527/icloud-mcp) at `icloud.mcp.visin.ch` and [MCP for Telegram](https://github.com/Mrc527/telegram-mcp) at `telegram.mcp.visin.ch`). Each one needs a DNS record for the server and a certificate; with nginx, add the names to `server_name` and to the certificate (or one `server` block per name). The proxy must pass the original `Host` header on (Caddy, Traefik and the nginx example do): the service tells the addresses apart by it, or by `X-Forwarded-Host` when `TRUST_PROXY` is set. List only the host names you use.

**Moving to a new address** without breaking connected apps (the order matters):

1. Deploy a version that knows `ALIAS_DOMAINS` (0.4.0 or later) with `.env` unchanged. Nothing changes yet.
2. Add DNS records for the new names (the new main address, and the hub if you want one).
3. Route the new names to the service in the proxy, and check that each one answers with a valid certificate: `curl https://NEW-NAME/healthz`. Until `.env` changes, they show the same service as the old address.
4. In one edit of `.env`, set `DOMAIN` to the new address and add the previous `DOMAIN` to `ALIAS_DOMAINS` (keep the older ones there too), and set `HUB_DOMAIN` if you use it. Then run `docker compose up -d` in that folder. Never change `DOMAIN` without adding the previous one to `ALIAS_DOMAINS`: apps connected through it would lose their connection.
5. Check that the old address still answers for itself: `curl https://OLD-NAME/.well-known/oauth-authorization-server` must show `"issuer":"https://OLD-NAME"`. Requests for host names that are not configured are refused (HTTP 421), and the server log says so for each one.
6. Only then publish the new address to the MCP Registry (see below), and ask directories that list the old address to change it if you want.

**5. Add the secrets in GitHub.**

| Secret | Value |
| --- | --- |
| `DEPLOY_SSH_KEY` | The content of the private key file `suunto-mcp-deploy`. |
| `DEPLOY_KNOWN_HOSTS` | The output of `ssh-keyscan -t ed25519 node1.tail79305a.ts.net`. |
| `SUUNTO_CLIENT_ID`, `SUUNTO_CLIENT_SECRET`, `SUUNTO_SUBSCRIPTION_KEY` | Optional: the [Suunto app keys](#suunto-api-zone-setup). When all three are set, every deploy writes them to `.env` on the server (and they win over what is there). When none is set, the server keeps the keys in its `.env`. Setting only some of them stops the deploy with a message. The client id may also be a variable instead of a secret. |

Check the host key before you save it: `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server must show the same fingerprint as `ssh-keyscan -t ed25519 node1.tail79305a.ts.net | ssh-keygen -lf -` on your computer. After saving the secrets you can delete the private key file from your computer. You can reuse the deploy key of MCP for PADI if it is already allowed for the `deploy` user, but a key per service is easier to replace.

Where to put them depends on your GitHub plan and on whether the repository is private:

- **GitHub Pro, Team or Enterprise, or a public repository (this one is public)**: open *Settings > Environments > New environment* and name it `production`. Under *Deployment branches and tags* choose *Selected branches and tags* and add `main`. Add the secrets as environment secrets there. Then only workflows running on `main` can use them.
- **GitHub Free with a private repository**: environments are not available. Add the secrets as repository secrets under *Settings > Secrets and variables > Actions*. The workflow reads them the same way, but any branch of this repository could then use the key, so only give write access to people you trust. (Pull requests from forks never get secrets.)

Approving each deploy by hand (*Required reviewers*) is only offered for public repositories and on GitHub Enterprise.

Optional variables (*Settings > Secrets and variables > Actions > Variables*):

| Variable | Default | Description |
| --- | --- | --- |
| `DEPLOY_HOST` | `node1.tail79305a.ts.net` | SSH host name of the server. |
| `DEPLOY_USER` | `deploy` | SSH user. |
| `DEPLOY_PORT` | `22` | SSH port. For another port, create `DEPLOY_KNOWN_HOSTS` with `ssh-keyscan -p PORT`. |
| `DEPLOY_PATH` | `suunto-mcp` | Folder on the server, relative to the user's home folder or absolute. |
| `DEPLOY_MODE` | `ssh` | `pull`: the server deploys new images by itself ([pull mode](#pull-mode-a-server-github-cannot-reach)) and the workflow only waits for it. |
| `SUUNTO_DOMAIN` | `suunto.mcp.visin.ch` | Host name of the service: the first deploy writes it to a new `.env`, and pull mode waits for `https://SUUNTO_DOMAIN/healthz`. |

The server must accept SSH from GitHub's runners (their addresses change, so the port has to be reachable from the internet; on Oracle Cloud check the security list).

**6. Deploy from `main`.** Deploys only run from the `main` branch, which is the default branch of this repository. Every push or merge to `main` is deployed; follow it under *Actions > CI/CD*. You can also start a deploy by hand with *Actions > CI/CD > Run workflow* (choose `main` under *Use workflow from*). If the settings file on the server is missing, the first run copies the files there and stops with a message that says what to do.

`main` used to hold the old Next.js prototype, which Vercel built and served at `suunto-mcp.vercel.app`. In the Vercel dashboard, disconnect the Git repository from that project or delete the project: otherwise Vercel tries to build every push to `main` and fails, and the old prototype stays online.

When it is green, open `https://DOMAIN`, sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`, check the **Suunto API** card on the admin page, connect your Suunto account on the account page, and add `https://DOMAIN/mcp` to your AI app.

#### Pull mode (a server GitHub cannot reach)

For a server that accepts no SSH from GitHub. It must reach `ghcr.io`, and `https://SUUNTO_DOMAIN` must answer from the internet (step 4). To switch a server that is already set up and deployed:

1. As the deploy user, in the service folder (`sudo -iu deploy`, then `cd suunto-mcp`): if `pull-deploy.sh` is not there yet, copy it out of the newest image:

   ```bash
   docker pull ghcr.io/mrc527/suunto-mcp:latest
   id=$(docker create ghcr.io/mrc527/suunto-mcp:latest)
   docker cp "$id:/app/deploy/server/pull-deploy.sh" . && docker rm -v "$id"
   ```

   The image is public. For a private one, run `docker login ghcr.io` as this user once, with a token that can read packages: the timer pulls with this login.
2. As root: `sudo /home/deploy/suunto-mcp/pull-deploy.sh install-timer`. It writes and starts `suunto-mcp-pull-deploy.timer`, which runs `pull-deploy.sh check` as the folder's owner every minute.
3. In GitHub, set the variable `DEPLOY_MODE` to `pull` (and `SUUNTO_DOMAIN`, if the service has another host name). The SSH secrets are no longer used.

In pull mode the GitHub secrets and variables that SSH deploys write to `.env` (the Suunto app keys, the call limits, the administrator of a first deploy) are not used: change those values in `.env` on the server. A server without `.env` or without a first deploy needs the SSH mode or `./deploy.sh deploy ghcr.io/mrc527/suunto-mcp@sha256:<digest>` by hand first. A deploy that fails is not tried again until a newer image is published (its digest is in `.deploy/pull-skip`; delete the file to try it again). To go back to SSH mode: `sudo ./pull-deploy.sh remove-timer`, then set `DEPLOY_MODE` to `ssh`.

#### Day to day

Run the server commands as the deploy user, in its folder: `sudo -iu deploy`, then `cd suunto-mcp`. Do not run `deploy.sh` as root; it stops with a message if you try.

- **Roll back**: *Actions > CI/CD > Run workflow*, choose `main` and `rollback`. Or on the server: `./deploy.sh rollback`. This goes back one version; a second rollback does nothing. Versions before 0.4.0 ignore `ALIAS_DOMAINS` and `HUB_DOMAIN`: before going back that far after moving to a new address, set `DOMAIN` back to the old address in `.env`, otherwise apps connected through the old address lose their connection. To deploy an older version, open its run in the Actions list and re-run its *Deploy* job (GitHub allows this for 30 days), or revert the change on `main` and push. In pull mode only the server can roll back: `./pull-deploy.sh rollback`. The timer only deploys an image that never ran on the server, so a rollback, or `./deploy.sh deploy` of an older image by hand, stays until a newer image is published. Re-running an old *Deploy* job does not deploy anything in pull mode; revert on `main` instead.
- **See what runs**: `./deploy.sh status` shows the running image, the previous one and the last deploys. `docker compose logs -f` follows the logs. The full output of each deploy is in `.deploy/deploy.log`, and in pull mode also in `journalctl -u suunto-mcp-pull-deploy.service`.
- **Change settings**: edit `.env`, then run `docker compose up -d` (or deploy again). If the Suunto keys are GitHub secrets, change them there and deploy again: a deploy writes them over the values in `.env`.
- **Back up**: deploys keep database copies inside the Docker volume, on the same disk. To keep a copy somewhere else, run `./deploy.sh backup`, then copy the backups and the encryption key out of the volume and off the server, for example:

  ```bash
  docker compose cp suunto-mcp:/data/backups ./backups
  docker compose cp suunto-mcp:/data/master.key ./backups/
  ```

  and download the `backups` folder (for example with `scp`). Keep it safe: it contains the encryption key. Skip `master.key` if you set `MASTER_KEY` in `.env` (then back up `.env`).

#### MCP Registry

The service is listed in the official [MCP Registry](https://registry.modelcontextprotocol.io) as `ch.visin.mcp/suunto`, so AI apps and MCP directories can find it. The listing is [`server.json`](server.json): name, description, icons and the address `https://suunto.mcp.visin.ch/mcp`.

To publish or update it: *Actions > MCP Registry > Run workflow* on the default branch (or push a tag `v<version>`). The workflow signs in to the registry for the domain `mcp.visin.ch` (namespace `ch.visin.mcp/*`): the hub serves the public key at `https://mcp.visin.ch/.well-known/mcp-registry-auth`, and the repository secret `MCP_REGISTRY_PRIVATE_KEY` holds the private key. It takes the version from `package.json`, validates `server.json` and publishes it. Published versions cannot be changed, so bump `version` in `package.json` before publishing again; the run stops early if that version is already in the registry. The live entry: <https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Mrc527%2Fmcp-for-suunto/versions/latest>.

### Connect an AI app

The account page has a **Connect your AI app** section with one-click links and ready-to-copy commands. Every app uses the same address, `https://your-server/mcp`, and signs in with OAuth (the app opens your server, the user signs in and clicks **Allow**; no password or key goes into the app).

| App | How |
| --- | --- |
| Claude (web, desktop, mobile) | **Add to Claude** button (it fills in the name "MCP for Suunto" and the address), or *Customize > Connectors > Add custom connector*. Keep the defaults ("Use Claude's published identity"). Team and Enterprise owners add it once under *Organization settings > Connectors*. |
| ChatGPT | On chatgpt.com: *Plugins > + > Add custom MCP server*, name "MCP for Suunto", authentication *OAuth*. Availability depends on the plan and workspace settings. |
| Claude Code | `claude mcp add --transport http suunto --scope user https://your-server/mcp`, then `claude mcp login suunto` |
| Codex (CLI, IDE, ChatGPT desktop app) | `codex mcp add suunto --url https://your-server/mcp` |
| VS Code (GitHub Copilot) | **Install in VS Code** button (`vscode:mcp/install` link), or `code --add-mcp '{"name":"suunto","type":"http","url":"https://your-server/mcp"}'` |
| Visual Studio | **Install in Visual Studio** button (`vs-open.link/mcp-install`) |
| GitHub Copilot CLI | `copilot mcp add --transport http suunto https://your-server/mcp` |
| Google Antigravity (app, IDE, CLI) | Add `{"mcpServers":{"suunto":{"serverUrl":"https://your-server/mcp"}}}` to `~/.gemini/config/mcp_config.json`, then **Authenticate** (app and IDE: *Customizations*; CLI: `/mcp`), sign in and paste the authorization code back into Antigravity. |
| Gemini, Le Chat, Perplexity | Steps on the account page (custom app / custom MCP connector, OAuth). |
| Cursor, Kiro, LM Studio, Goose | One-click install links on the account page. |
| Gemini CLI, Devin (Windsurf), Cline, Jan | `gemini mcp add --transport http --scope user suunto ...`, `devin mcp add -s user suunto ...`, `cline mcp add suunto ... --transport http`, `jan cli mcp add suunto --type http --url ...` |
| Zed, JetBrains, Warp, Raycast, Msty, Open WebUI, LibreChat, n8n | Settings snippets and steps on the account page. |
| Other apps | Add a remote (Streamable HTTP) MCP server with the address. Apps that only start local programs, or cannot sign in to remote servers (Roo Code, Continue), can use `npx -y mcp-remote https://your-server/mcp`. |

Users can see and revoke connected apps, and a log of recent tool calls, under **Connected apps**.

### MCP Events

Optional, off by default. The server implements the [MCP Events extension](https://modelcontextprotocol.io/extensions/events) (`io.modelcontextprotocol/events`) with webhook delivery, the mode ChatGPT supports. An AI app that supports it can subscribe to these events, and receives a signed POST shortly after the data reaches the Suunto App:

| Event | When |
| --- | --- |
| `workout.created` | A new workout. Optionally for one sport (`{"sport": "dive"}`). |
| `sleep.created` | A sleep (a night or a nap). |
| `recovery.created` | New recovery samples (balance and stress state). |
| `daily_activity.created` | New 24/7 samples (heart rate, steps, energy). |
| `route.saved` | A route was created or changed in the Suunto App. |

For example, ChatGPT can then log each new dive, write a short debrief of each run, or comment on last night's sleep without being asked.

To turn it on:

1. In the Suunto API Zone (your [profile](https://apizone.suunto.com/profile), OAuth settings, Notifications), enter `https://<DOMAIN>/suunto/webhook` as the workout notification URL (not the "legacy form data" one) and, for the other events, as the route, 247 activity, 247 sleep and 247 recovery notification URLs; then set a notification secret. The server writes the URL to its log at startup.
2. Set `SUUNTO_WEBHOOK_SECRET` to the same secret (in `.env` next to the compose file) and run `docker compose up -d`. The server then advertises the extension to AI apps, and the privacy page describes it.

How it works:

- Suunto's notification must carry the HMAC-SHA256 of its body with the secret (header `X-HMAC-SHA256-Signature`), or it is refused with 401. It is answered at once. The server reads the JSON notifications `WORKOUT_CREATED` (with `username` and the `workout`), `SUUNTO_247_SLEEP_CREATED`, `SUUNTO_247_RECOVERY_CREATED` and `SUUNTO_247_ACTIVITY_CREATED` (with `samples`) and `ROUTE_CREATED` (with `route`), and the older workout form with `username` and `workoutid`. Other notifications are answered and ignored. When a workout is not included, the server reads it from Suunto (one call); the other events are made from the notification alone.
- A delivery carries `eventId`, the same for each repetition of the event: the workout key, `sleep-`, Suunto's sleep id and the sleep's duration in seconds (Suunto sends a sleep again as it grows, and each longer version is a new event), `recovery-` or `activity-` and the times of the first and last sample, or `route-`, the route id and its change time. Its `data` is a short summary, described by the event's `payloadSchema` in `events/list`: for a workout `workout_key`, `sport`, `activity_id`, `start`, `duration_s` and `distance_km`; for a sleep the fields of `suunto_sleep`; for recovery the newest balance and stress state and up to 144 samples; for 24/7 activity up to 48 hours of hourly heart rate, steps, energy, SpO2 and HRV (only the samples of that sync); for a route `route_id`, `sports`, `distance_km`, its times and `watch_enabled`. It never carries a name or description the user typed, or a position. The app reads the rest with the tools.
- Deliveries are signed as [Standard Webhooks](https://www.standardwebhooks.com) with the app's secret (`webhook-id`, `webhook-timestamp`, `webhook-signature`, and `X-MCP-Subscription-Id`). They go only over https to public IP addresses, with no redirects. A delivery that fails is tried again after 30 seconds, 2 minutes and 10 minutes, then dropped; after 410 or 413 it is not tried again. Deliveries wait only in memory: those not yet sent at a restart are lost.
- Before it subscribes, the server checks the callback: it posts a signed challenge that the callback must echo. A callback verified for an account is checked again after 24 hours. An account gets at most 10 checks in 10 minutes, and the server runs at most 4 at a time.
- A subscription lasts 24 hours unless the app asks for another time, at least 5 minutes and at most 7 days. Apps renew it before then. An account has at most 20 subscriptions. They survive restarts. Revoking the app, or disabling the account, ends its subscriptions (at the next delivery, or within the hour). Demo accounts get no events.
- ChatGPT follows the draft that came before the specification, and the two differ. The server advertises both `capabilities.extensions["io.modelcontextprotocol/events"]` (specification) and `capabilities.events` (ChatGPT). It recognizes ChatGPT by where its sign-in returns, as the consent page does, never by the name an app gives itself. For ChatGPT's subscriptions it follows OpenAI's guide: `webhook-id` is the event's `eventId`, and there are no control envelopes. Every other app gets the specification: a `webhook-id` of the server's own, and a signed `terminated` envelope when the server ends a subscription because the app's access was revoked or the account is no longer active.

### Start page, languages and logo

- The **start page** (`/`) explains the service before sign-in: what it can do, example requests, how to connect, privacy and security, and an FAQ. Signed-in people go straight to their account.
- Every page is available in **English, Italian, German, French, Spanish and Simplified Chinese**. The language follows the browser (`Accept-Language`); the menu at the bottom of every page switches it and remembers the choice in a cookie (`?lang=de` works on any page). Texts live in `src/web/i18n/<language>/<area>.ts`; English is the source and the fallback. A test renders every page and fails if any visible text bypasses the catalogs. The product name, MCP for Suunto (`common.appName`), is the same in every language.
- The **privacy policy** (`/privacy`) and the **terms of use** (`/terms`) are linked from the footer of every page, and `/.well-known/security.txt` says where to report security problems ([SECURITY.md](SECURITY.md)). They describe the hosted service, run by Marco Visin, Lugano, Switzerland. If you run your own copy, change the name, contact address and date in `src/web/operator.ts`, and the place in the legal texts (`src/web/i18n/<language>/legal.ts`).
- The **logo** is our own artwork, not Suunto's: `assets/brand/logo.svg`, and `logo-small.svg` for 16-32 px. Never use Suunto's logos or artwork in this project. `node scripts/make-icons.mjs` turns the logo into the favicon, the app icons, the icons the MCP server sends to AI apps (`src/web/brand-assets.ts`) and the 512 px directory icon (`docs/directory/icon-512.png`). It needs Playwright with Chromium; with a global install, run `NODE_PATH="$(npm root -g)" node scripts/make-icons.mjs`.
- There is no explainer video in this version. The start page leaves that section out.

### Admin page

`/admin` is available to administrators:

- **Overview** with the MCP address, user counts (also how many users have connected Suunto), and a **Check public setup** button that fetches the discovery documents from the public URL the way Claude does.
- **Suunto API**: whether the three Suunto app keys are set (the values are never shown), the redirect URI to register in the Suunto API Zone, the Suunto servers the requests go to, and the [call limits](#call-limits) in use (`SUUNTO_CALLS_PER_MINUTE`, `SUUNTO_CALLS_PER_USER_PER_DAY`). Without the keys, a warning says that real accounts cannot connect Suunto yet.
- **Settings**: who can create an account (request access with approval, which is the default; invite only; anyone; nobody), allowed sign-up email domains, read-only for everyone, which AI apps may connect (for example only `claude.ai claude.com`), dynamic client registration and client metadata documents, token and session lifetimes, default time zone (for users who did not choose their own on the account page).
- **Access requests**: approve or reject people who asked for an account, one by one or all at once. The menu shows how many are waiting. If the operator set `SMTP_URL`, each administrator also gets an e-mail about new requests at their sign-in address. Requests that come close together arrive in one e-mail (the first about a minute after a request, then at most one every 10 minutes). Without `SMTP_URL`, no e-mail is sent and the admin page still lists the requests. With `SENT_IMAP_URL`, a copy of each of these e-mails, the welcome e-mail included, is also saved in the sender's Sent mailbox. Email addresses are not verified, so anyone can type any address: before you approve, check with the person in another way that the request is theirs. When you approve a request, the person gets a welcome e-mail through the same SMTP server, from `NOTIFY_FROM`, in the language they requested access in: how to sign in, connect Suunto on the account page and add the MCP address to their AI app, that the service is free while it is experimental, that it is used at their own risk (as in the terms of use), and a link to the terms. It has a plain-text and an HTML version, and the replies come to you (Reply-To is your sign-in address). It contains nothing the person typed. If it cannot be sent (no `SMTP_URL`, or the SMTP server refused it or did not answer within 20 seconds), the request is approved anyway and the page says why: then let the person know yourself. The welcome e-mail and the test e-mail on the *Access requests* panel wait at most 20 seconds, so a mail server that accepts the connection and then never answers cannot hold a page open for a minute; the e-mail may still go out afterwards. Unanswered requests are deleted after 30 days, at most 100 can wait at the same time, and one IP address can send 5 requests a day.
- **Invites**: create single-use invite codes with an expiry. In approval mode a valid code skips the approval.
- **Usage statistics** (*Usage statistics* link on the admin page, `/admin/stats`): for the last 24 hours, 7, 30 or 90 days, from the activity log: calls, active users, failed calls and the typical time; calls per day (per hour for 24 hours) in the server's default time zone; the tools, most used first; the users, with how many accounts made no calls; and the AI apps (an app counts as Claude, ChatGPT, ... only when every address it returns to is that app's; others show the name they gave themselves). Click a user to see only their calls. The log holds only which tool was called, when, by which app, how long it took and whether it worked, never what was read or written; the privacy policy says that the administrator sees these statistics.
- **Demo account for app reviewers**: create a [demo account](#demo-account) with sample data (the password is shown once), see the demo accounts and reset their data.
- **Users**: the column "Suunto" shows whether each user has connected Suunto, has not, must connect again, or uses sample data. Make or remove administrators, disable or enable accounts (disabling also disconnects their apps), reset passwords, delete accounts, turn a user into a demo account and back. The last administrator cannot be removed.
- **OAuth clients**: see which AI apps registered and remove them.

Accounts that never connect Suunto are removed by the server itself. 7 days after an account was approved (or opened, without approval) without a Suunto connection, the person gets a reminder e-mail; 30 days after the reminder, a deletion notice with the date; 5 days after the notice, the account is deleted. Each step waits until the e-mail of the step before it was sent, so without `SMTP_URL` no account is ever deleted this way. A Suunto connection at any time ends it for good, also after the connection is removed again. Administrators, demo accounts and disabled accounts are left alone; enabling a disabled account starts the count again. The check runs hourly and sends at most 20 of these e-mails each time; a failed e-mail to an account is tried again a day later. Accounts that existed before this check count from when they were created.

Administrators never see Suunto passwords (the server never gets them), Suunto tokens, or the users' workouts and health data.

### Demo account

App reviewers (for example for the Claude Connectors Directory) should not need a real Suunto account. A **demo account** has Suunto data simulated inside the server instead:

- **Create one** on the admin page under **Demo account for app reviewers**: type an email address for signing in (it is only the sign-in name; the server never sends mail to it) and copy the generated password, which is shown once. The account is approved and is never an administrator. You can also turn an existing user (not an administrator) into a demo account and back; their saved Suunto connection is deleted when they become one. Demo accounts work even when the server has no Suunto app keys.
- **Sample data:** the athlete is "Alex Demo" (Suunto username `alexdemo`, sign-in alex.demo@example.com), in the time zone Europe/Zurich, with metric units. There are about 120 days of invented workouts: running, trail running, cycling, hiking, open water and pool swimming, scuba diving, strength training, and cross-country skiing in winter. There is a sleep entry for every night, daily steps and energy, 24/7 samples every 10 minutes (made on demand from a fixed seed, not stored), recovery every 30 minutes, 4 routes and 5 points of interest at invented places. Dates are relative to the day of the reset, so the data always looks current. Every name, number and place is invented.
- **The same code as a real account:** `ActivityService` and every tool run unchanged. Only the Suunto backend is replaced by an in-memory one (`src/demo/activity.ts`).
- **Nothing leaves the server.** A demo account never opens a network connection: not to Suunto, and not to the operator's `SUUNTO_*_URL` overrides. Routes and points of interest added with the tools stay in the server's memory and never reach a Suunto App or a watch.
- **RAM only, reset every day.** Every change is kept in memory only. All demo accounts go back to fresh sample data every day at 04:00 Swiss time (Europe/Zurich) and whenever the server restarts. **Reset demo data now** on the admin page does it at once.
- **The account page** shows a notice instead of the Suunto connection, and keeps the read-only switch, the connected apps, the activity log and the security page. The administrator's read-only setting for everyone applies to demo accounts too.

### Web service configuration

Environment variables for `--web`:

| Variable | Default | Description |
| --- | --- | --- |
| `PUBLIC_URL` | `http://localhost:PORT` | The public HTTPS address of the server, e.g. `https://suunto-mcp.example.com`. The MCP endpoint is `PUBLIC_URL/mcp`. This is the main address: every page lives here and it is the address shown everywhere. The server answers requests for this host name (the `Host` header), the ones in `ALIAS_DOMAINS` and the one in `HUB_DOMAIN`; when the main one is a loopback address (`localhost`, `127.0.0.1`, `[::1]`), any loopback name works. Other names get HTTP 421. `/healthz` answers for any name. |
| `ALIAS_DOMAINS` | | Other host names for the same service, separated by commas, e.g. an older address (`old-suunto-mcp.example.com`). The MCP endpoint and sign-in for AI apps work there on that address's own terms (its own discovery documents and issuer, tokens bound to its MCP URL), so apps and directory listings that use it keep working. Pages redirect to `PUBLIC_URL`. In the Docker setup, set it in `.env`. |
| `HUB_DOMAIN` | | Host name of a hub page that lists the operator's MCP servers (e.g. `mcp.visin.ch`). It has no sign-in and sets no cookie except the language. In the Docker setup, set it in `.env`. |
| `PORT` / `HOST` | `3000` / `127.0.0.1` | Where the server listens (`--port`, `--host`). The Docker image listens on `0.0.0.0`. |
| `DATA_DIR` | `./data` | Folder for the SQLite database (`suunto-mcp.db`) and the generated encryption key. |
| `MASTER_KEY` | generated | 32-byte key (64 hex or 44 base64 characters) that encrypts the stored Suunto tokens. If unset, one is created in `DATA_DIR/master.key`. `MASTER_KEY_FILE` reads it from a file. Losing it means every user has to connect Suunto again on the account page. |
| `TRUST_PROXY` | (off) | Set to `1` behind one reverse proxy so client IPs (rate limits) are read from `X-Forwarded-For`, and the requested host name (for `ALIAS_DOMAINS` and `HUB_DOMAIN`) from `X-Forwarded-Host` when the proxy sends it (otherwise from `Host`). |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | | Create this administrator account on first start (`ADMIN_PASSWORD_FILE` also works). |
| `SUUNTO_CLIENT_ID` | (none) | The client id of your app in the Suunto API Zone. See [Suunto API Zone setup](#suunto-api-zone-setup). |
| `SUUNTO_CLIENT_SECRET` | (none) | The client secret of that app. `SUUNTO_CLIENT_SECRET_FILE` reads it from a file. |
| `SUUNTO_SUBSCRIPTION_KEY` | (none) | The subscription key of your API subscription (sent as `Ocp-Apim-Subscription-Key`). `SUUNTO_SUBSCRIPTION_KEY_FILE` reads it from a file. Set all three Suunto keys or none: with only some of them the server does not start. Without them it starts, demo accounts work, and real accounts cannot connect Suunto. |
| `SUUNTO_REDIRECT_URI` | `PUBLIC_URL/suunto/callback` | Where Suunto sends users back after they allow access. It must be registered as the redirect URI of the app in the API Zone. Usually leave it empty. A value must be on the address of `PUBLIC_URL` (same scheme, host and port: the browser sends the sign-in cookie only there), with the path `/suunto/callback` below the path of `PUBLIC_URL`, and use `https` (plain `http` only on localhost); otherwise the server does not start. |
| `SUUNTO_WEBHOOK_SECRET` | (none) | A secret: the notification secret of your app in the Suunto API Zone (`SUUNTO_WEBHOOK_SECRET_FILE` also works). With it, [MCP Events](#mcp-events) are on: Suunto reports new workouts, sleep, recovery, 24/7 activity and routes at `/suunto/webhook`, and AI apps can subscribe to them. |
| `SUUNTO_CALLS_PER_MINUTE` | `10` | Suunto requests of the whole server in any 60 seconds; `0` = no limit. See [Call limits](#call-limits). Raise it after Suunto accepts the Production subscription. |
| `SUUNTO_CALLS_PER_USER_PER_DAY` | `100` | Suunto requests of one user per day (UTC); `0` = no limit. See [Call limits](#call-limits). Raise it after Suunto accepts the Production subscription. |
| `SUUNTO_CALLS_PER_USER_PER_WEEK` | `100` | Suunto requests of one user in any 7 days; `0` = no limit. See [Call limits](#call-limits). Raise it after Suunto accepts the Production subscription. |
| `SMTP_URL` | (none) | Optional SMTP server for e-mails to administrators about access requests, and for the welcome e-mail to a person whose request was approved, for example `smtps://user:password@mail.example.com:465` (`SMTP_URL_FILE` also works). Without it, no e-mail is sent. The server checks it at startup and does not start if it is not an `smtp://` or `smtps://` address with a host name. The connection must be encrypted: `smtps://` uses TLS from the start, and with `smtp://` the server must offer STARTTLS, otherwise nothing is sent, not even the password. For a mail server on the same machine without TLS, add `?requireTLS=false` to the URL. A send gives up when the server does not answer: after 30 seconds to connect or greet, or 60 seconds without an answer (other values in the URL win, for example `?socketTimeout=120000`). |
| `NOTIFY_FROM` | see text | Sender address of those e-mails: an address, or a name and an address (`MCP for Suunto <noreply@example.com>`). Default: the SMTP user name when it is an e-mail address. If that user name is not an e-mail address, `NOTIFY_FROM` is required: the server does not start without it. Use an address your SMTP server may send from. The server does not start if `NOTIFY_FROM` is not an e-mail address. |
| `SENT_IMAP_URL` | (none) | Optional IMAP account of the sender, for example `imaps://user:password@imap.mail.me.com:993` (`SENT_IMAP_URL_FILE` also works): a copy of every e-mail the server sends is saved, marked as read, in its Sent mailbox, for SMTP servers that keep none (such as iCloud's). Only `imaps://` (TLS from the start), with a user name and a password (write `@` as `%40` and `%` as `%25`); it needs `SMTP_URL`. The server does not start otherwise. The copy is saved in the background after the SMTP server accepted the e-mail; when it fails, the e-mail has still gone out and the log has a warning. |
| `SENT_IMAP_MAILBOX` | see text | The exact name of the mailbox for those copies. Default: the one the IMAP server flags as Sent (`\Sent`); if it flags none, no copy is saved and the log says to set this. For iCloud, `Sent Messages` is the folder Apple Mail uses. |
| `MATOMO_SITE_ID` | (none) | Turns on [Matomo](https://matomo.org) web analytics on the website pages (home, sign-in and sign-up, account, admin, privacy and terms): a positive whole number. Not on the consent page, error pages or answers to forms; for the MCP endpoint see `MATOMO_TRACK_MCP`. Matomo gets page addresses without query or fragment. Its default tracking sets cookies; the privacy page then describes it, and no consent banner is shown. Without it, no page loads a tracker. |
| `MATOMO_URL` | (none) | The `https` address of your Matomo, needed with `MATOMO_SITE_ID`. Use one you run yourself: the privacy page says the operator hosts it. |
| `MATOMO_JS`, `MATOMO_PHP` | `matomo.js`, `matomo.php` | The names of the tracker script and the tracking endpoint under `MATOMO_URL`, if yours differ. |
| `MATOMO_TRACK_MCP` | `false` | With `true` (and `MATOMO_SITE_ID`), the server also sends Matomo events for the use through AI apps: each tool call (category `MCP tool`, action the tool, name `ok` or `error`, value the milliseconds) and each connecting app (category `MCP connect`, action its declared name). A pseudonymous visitor id per account, derived with the master key; demo accounts are not counted. As in the activity log, a call refused for its arguments before the tool runs is not counted. No arguments, results or error texts. Without `MATOMO_TOKEN`, no IP addresses of users or apps: Matomo records this server's address, so its location reports show the server for these visits. Delivery is in the background, and events can be lost. The privacy page then says so. |
| `MATOMO_TOKEN` | (none) | A secret: a Matomo `token_auth` (32 hexadecimal characters; `MATOMO_TOKEN_FILE` also works), used only with `MATOMO_TRACK_MCP`. With it, each of those events also carries the IP address the MCP request came from (`cip`), as `TRUST_PROXY` reads it: for a hosted AI app that is its provider's server. The privacy page then says so. Create it for a user with only write access to this site. It goes in the body of the POST, never in a URL or the log. If Matomo refuses it, the events are lost and the log says so. |
| `MATOMO_USER_ID` | `false` | With `true` (and `MATOMO_SITE_ID`), the account's sign-in email address, cut to 200 characters, is the Matomo User ID: the tracker sets it on pages viewed while signed in, and the MCP events (`MATOMO_TRACK_MCP`) carry it as `uid`, so Matomo shows who a visitor is. With Matomo's default `enable_userid_overwrites_visitorid = 1`, an account's page views and MCP events become one visitor. Not for demo accounts, whose address is shared. The first page after signing out, or after a session ended, starts a new Matomo visit without it. This is personal data in plain text: anyone who can see the site in Matomo sees the addresses. Do not turn on Matomo's "Replace User ID with a pseudonym" if you want to read them. The privacy page then says so. |
| `SUUNTO_OAUTH_URL`, `SUUNTO_API_URL` | Suunto | Operator-only overrides that apply to every user, for tests against a local mock Suunto API (`https`, or `http` on a loopback address). Users can never change server addresses. |

With the Docker Compose files in `deploy/`, set these in `.env` next to the compose file. Everything else is configured on the admin page.

### How sign-in to this server works (OAuth)

The server is its own OAuth 2.1 authorization server, built to the MCP authorization specification and Claude's connector requirements:

- Discovery: unauthenticated MCP requests get `401` with `WWW-Authenticate: Bearer ... resource_metadata="..."`; protected resource metadata is served at `/.well-known/oauth-protected-resource` (and `/mcp`), authorization server metadata at `/.well-known/oauth-authorization-server`.
- Clients identify themselves with a **Client ID Metadata Document** (Claude's published identity) or **dynamic client registration**. Documents are fetched with SSRF protection, and built-in copies of Claude's and ChatGPT's documents are used if claude.ai or chatgpt.com cannot be reached.
- Authorization code flow with **PKCE (S256)**, a consent page that judges an app by where it returns to, never by the name it gives itself (well-known AI apps such as Claude and ChatGPT are shown as recognized by their exact redirect address; answers to localhost, an app's own scheme or VS Code stay on the user's device; any other address gets a warning, and Allow only works after the user ticks a box to confirm they trust it), single-use codes, tokens bound to the MCP URL (RFC 8707), **rotating refresh tokens** with reuse detection, revocation. The consent page says what the app can do: read workouts, daily activity, heart rate, sleep, recovery, routes and points of interest, and, unless the account is read-only, add routes and points of interest to the Suunto App.
- Tokens, sessions, invite codes and password-reset codes are stored only as SHA-256 hashes; Suunto tokens are encrypted with AES-256-GCM.
- Rate limits are applied per OAuth client and per user (Claude's requests for all users come from the same few IP ranges).
- Forgot password: the person asks for a link by e-mail. The link works only once, for one hour, and using it signs the account out everywhere and revokes its connected apps. The answer to the request never says whether the address has an account, and when the server has no e-mail channel the link is hidden.

This is separate from the sign-in to Suunto, described next: the AI app gets a token for this server only, never a Suunto token.

## How the Suunto connection works and what is stored

The server uses the official, documented **Suunto Cloud API** with the operator's partner keys. Each user allows access to their own Suunto account on Suunto's own page, and the server only ever reads and changes that user's own data. The API facts the code is written against are in [docs/suunto-api.md](docs/suunto-api.md).

**Connecting (OAuth 2.0 authorization code flow).**

1. The user clicks **Connect Suunto** on the account page. The server creates a random `state` (32 bytes, single use, valid for 10 minutes, tied to the signed-in user) and sends the browser to Suunto's sign-in page at `cloudapi-oauth.suunto.com`.
2. The user signs in with their Suunto App account (not an old Movescount account) and allows access. This happens on Suunto's page: the server never sees the Suunto password.
3. Suunto sends the browser back to `https://DOMAIN/suunto/callback` with a code. The server checks that the `state` is the one it created for the same signed-in user, then exchanges the code once for tokens (with the client id and secret).
4. The access token names the Suunto username. The server makes one test call (it lists the workouts of the last 30 days, at most 100, to count them) and saves the connection, encrypted, with the result of that test call (`lastCheck`: when, and the count or the error). The account page shows this saved result and never calls Suunto. If Suunto refuses the test call (for example with HTTP 403), the connection is still saved and the page says that the test request failed, and why. Errors (access refused, an old or wrong `state`, a failed exchange) lead back to the account page with a message; no Suunto text is put in the address.

**Tokens.** Every data request sends the user's **access token** (valid for 24 hours) together with the operator's subscription key. The server renews the access token with the **refresh token** when less than 5 minutes are left, and once more when Suunto answers "not signed in". Suunto may hand out a new refresh token with each renewal: the server always keeps the newest one, and renews one token at a time per user. Each connection has one token session in the server, shared by all of the user's AI apps and kept when the user changes units, time zone or read-only. If Suunto refuses the refresh token (`invalid_grant`), the account page and the AI app both say that the connection expired and ask the user to connect again ("Your Suunto connection expired. Connect Suunto again at https://DOMAIN/account."). The server still keeps the tokens, because Suunto has refused valid tokens by mistake during outages: for 10 minutes every tool call gets this message at once, without asking Suunto, and the first call after that tries the same refresh token once more (a new refusal starts another 10 minutes). When the refresh works again, the message goes away by itself. **Remove** on the account page tells Suunto to end the connection (best effort) and deletes the tokens.

**Hosts, limits and the cache.** The Suunto client talks only to `cloudapi-oauth.suunto.com` and `cloudapi.suunto.com` (or the operator's test overrides). Every request times out after 20 seconds (a FIT export after 60). Every try counts against Suunto's call limit, so a read is tried again (at most 3 tries in all) only when Suunto did not handle it: HTTP 429 with a `Retry-After`, 502, 503 and 504, and a broken connection. It waits as long as Suunto asks (`Retry-After`), up to 30 seconds; when Suunto asks for a longer wait, or answers 429 without `Retry-After`, the AI app gets the answer at once. HTTP 500 is never tried again: Suunto answers a workout key that does not exist with 500, so the message says to check the key. A read that timed out reached Suunto and counted: it is tried once more at most. A FIT export is sent once: it may take 60 seconds and download up to 8 MB, so it is not tried again, also not when the download breaks. A FIT file over 8 MB is refused as soon as Suunto sends its size, before it is downloaded. Workout keys are checked (24 hex characters) before any request is sent. When the call limit is reached (HTTP 429 for the minute limit, HTTP 403 with a text such as "Out of call volume quota" for the weekly quota, or HTTP 401 with "RateLimitExceeded"), the AI app gets "Suunto's call limit for this service is reached (HTTP 429). Try again in 60 seconds.", with the wait from Suunto's answer when it names one, else "Try again later." The same sentence without an HTTP status comes from the server's own [call limits](#call-limits), before Suunto is asked. A call limit is never treated as a sign-in problem and never renews the tokens. Suunto's API gateway answers errors as plain text with a code in brackets, for example `JWT not present. (TokenNotPresent)`. A 401 about the subscription key (`Access denied due to invalid subscription key. ... (SubscriptionKeyInvalid)`) is the operator's problem ("Suunto refused this server's API subscription key."), not the user's sign-in, and does not renew the tokens. Any other 401, for example with a code that starts with `Token`, is a sign-in problem: the server renews the token once and tries again, and if Suunto refuses again, the AI app gets "Suunto refused the sign-in. Connect Suunto again ...". Workout lists and statistics do not depend on the order of Suunto's list: the server reads the range backward in time windows and sorts the workouts itself. Writes (adding a route or a point of interest) are never retried once the request may have reached Suunto: the error says to check the Suunto App (or list the routes or points of interest) before trying again. Suunto's 24/7 data (daily activity, samples, sleep, recovery) can be read for at most 28 days per request, so the server splits longer ranges.

To stay within Suunto's call limits, each real account has a small cache of recent answers, in memory only (at most 200 answers and 20 MB per user, and 128 MB for all users of the web service together; the least recently used answers are dropped first, and everything is lost when the server restarts): workout lists, routes (the list, a route and its GPX) and points of interest for 2 minutes; a single workout and a FIT file for 30 minutes; 24/7 data (daily activity, samples, sleep, recovery) for 30 minutes when the asked time range ended before the current hour, else for 2 minutes. An answer is dropped from memory when its time is over, also while the user keeps using the service. Errors are not kept, except "too large" for a FIT file over 8 MB (30 minutes): asking again would only spend another call. The same calls at the same time share one request to Suunto, also for 24/7 data up to now. Adding a route clears the cached routes, and adding a point of interest clears the cached points of interest, also when the call failed (it may have reached Suunto). The cache stays when the user changes units, time zone or read-only, and is dropped with the token session after 35 minutes without a tool call. Demo accounts are not cached.

**Data freshness.** The watch sends its data to the Suunto App, and the Suunto App sends it to Suunto's cloud. A workout or a night of sleep appears here only after the watch has synced with the Suunto App.

**What is stored.**

| | Web service | Local mode |
| --- | --- | --- |
| Suunto password | Never. It is typed only on Suunto's own page. | Never. |
| Suunto tokens | Encrypted with AES-256-GCM (key in `MASTER_KEY` or `DATA_DIR/master.key`), tied to your account. A new refresh token replaces the old one. | In memory, or in the file `SUUNTO_TOKEN_CACHE` (mode 0600) if you set it. |
| Suunto app keys | Only in the server environment, set by the operator. Never shown, not even on the admin page. | Where you put them (environment variables or files). |
| Other Suunto details | Your Suunto username, units, read-only setting and time zone, and when you connected (all encrypted with the tokens). | Nothing. |
| Workouts, heart rate, sleep, recovery, routes | Never saved to disk or to the database. They pass between Suunto and your AI app; recent answers stay in the server's memory for 2 to 30 minutes (the cache above) and are gone after a restart. With [MCP Events](#mcp-events), the summary of new data stays in memory until it is delivered or dropped (within 15 minutes), and its event id for a day so the same data is not sent twice. | The same: memory only. |
| MCP Events subscriptions | Only with [MCP Events](#mcp-events) on: the event, its sport filter, the app's callback address and signing secret (encrypted), and the outcome of the last delivery, until the app ends the subscription or stops renewing it (at most 7 days). | Not available. |
| Activity | A log of tool calls (time, app, tool, duration, success; no content), kept 90 days. The administrator sees statistics from it (the admin page's usage statistics). The time of each request sent to Suunto for you, for the call limits, kept 8 days. | Nothing (the call limits count in memory only). |

## Local mode (single user)

Local mode runs the server on your own computer for one Suunto account. It needs the keys of **your own app in the Suunto API Zone** (see [Suunto API Zone setup](#suunto-api-zone-setup)). Suunto gives API access to partners (companies and organizations), not for personal use. If you have no partner app, use the [hosted service](https://suunto.mcp.visin.ch) instead.

1. **Prepare your API Zone app.** You need the client id, the client secret and the subscription key. For the one-time sign-in, register a loopback address as the redirect URI of the app, by default `http://localhost:8723/callback` (set `SUUNTO_REDIRECT_URI` to use another one; it must be an `http` address on `localhost` or `127.0.0.1` and match the registered one exactly).
2. **Build the server** (Node.js 22.13 or newer):

   ```bash
   git clone https://github.com/Mrc527/suunto-mcp.git
   cd suunto-mcp
   npm install
   npm run build
   ```

3. **Connect your Suunto account once:**

   ```bash
   export SUUNTO_CLIENT_ID='your client id'
   export SUUNTO_CLIENT_SECRET='your client secret'
   export SUUNTO_SUBSCRIPTION_KEY='your subscription key'
   export SUUNTO_TOKEN_CACHE="$HOME/.config/suunto-mcp/tokens.json"
   node dist/index.js --login
   ```

   It prints a link to Suunto's sign-in page. Open it in your browser, sign in with your Suunto App account and allow access. Suunto sends the browser back to the local address, the server writes the tokens to `SUUNTO_TOKEN_CACHE` (mode 0600), prints your Suunto username and exits. It waits at most 10 minutes, accepts exactly one answer with the right `state`, and never opens a browser by itself.

4. **Test the connection:**

   ```bash
   node dist/index.js --check
   ```

   It reads the token file, lists the workouts of the last 30 days and prints the settings (no secrets) and the account with `check.workouts_last_30_days`, as JSON (never a token). It exits with code 0 when the test call worked, else with code 1 and the reason in `check.error`.

5. **Add it to your AI client** (see [Client setup](#client-setup-local-mode)), with the same four variables.

The server keeps `SUUNTO_TOKEN_CACHE` up to date when it renews the tokens, and reads it again right before each renewal. So several programs can share one file (two AI apps, or `--check` while a server runs) without using a refresh token that another one already replaced, and a running server picks up a new `--login` without a restart: at the next tool call after "Your Suunto connection expired", else at its next token renewal. You can also give a refresh token directly with `SUUNTO_REFRESH_TOKEN`, but Suunto may end that token after its first use (when it hands out a new one), so the next start may fail: prefer the token file.

## Client setup (local mode)

Replace the path and the values with your own. Keep the client secret and the subscription key out of files you share.

### Claude Desktop

Edit `claude_desktop_config.json` (*Settings > Developer > Edit Config*):

```json
{
  "mcpServers": {
    "suunto": {
      "command": "node",
      "args": ["/absolute/path/to/suunto-mcp/dist/index.js"],
      "env": {
        "SUUNTO_CLIENT_ID": "your client id",
        "SUUNTO_CLIENT_SECRET": "your client secret",
        "SUUNTO_SUBSCRIPTION_KEY": "your subscription key",
        "SUUNTO_TOKEN_CACHE": "/absolute/path/to/suunto-tokens.json",
        "SUUNTO_TIMEZONE": "Europe/Zurich"
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add suunto \
  -e SUUNTO_CLIENT_ID=your-client-id \
  -e SUUNTO_CLIENT_SECRET_FILE=$HOME/.config/suunto-mcp/client-secret \
  -e SUUNTO_SUBSCRIPTION_KEY_FILE=$HOME/.config/suunto-mcp/subscription-key \
  -e SUUNTO_TOKEN_CACHE=$HOME/.config/suunto-mcp/tokens.json \
  -- node /absolute/path/to/suunto-mcp/dist/index.js
```

### Cursor

Add this to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "suunto": {
      "command": "node",
      "args": ["/absolute/path/to/suunto-mcp/dist/index.js"],
      "env": {
        "SUUNTO_CLIENT_ID": "your client id",
        "SUUNTO_CLIENT_SECRET": "your client secret",
        "SUUNTO_SUBSCRIPTION_KEY": "your subscription key",
        "SUUNTO_TOKEN_CACHE": "/absolute/path/to/suunto-tokens.json"
      }
    }
  }
}
```

### VS Code

Add this to `.vscode/mcp.json` (or run *MCP: Add Server* and choose *Command (stdio)*). The top-level key is `servers`, and VS Code can ask for the secret and the key instead of storing them:

```json
{
  "inputs": [
    { "type": "promptString", "id": "suunto-secret", "description": "Suunto client secret", "password": true },
    { "type": "promptString", "id": "suunto-key", "description": "Suunto subscription key", "password": true }
  ],
  "servers": {
    "suunto": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/suunto-mcp/dist/index.js"],
      "env": {
        "SUUNTO_CLIENT_ID": "your client id",
        "SUUNTO_CLIENT_SECRET": "${input:suunto-secret}",
        "SUUNTO_SUBSCRIPTION_KEY": "${input:suunto-key}",
        "SUUNTO_TOKEN_CACHE": "/absolute/path/to/suunto-tokens.json"
      }
    }
  }
}
```

Google Antigravity (in `~/.gemini/config/mcp_config.json`), Windsurf and other stdio clients use the same `command`, `args` and `env` as the Claude Desktop example.

### Without cloning (npx from GitHub)

```json
{
  "command": "npx",
  "args": ["-y", "github:Mrc527/suunto-mcp"],
  "env": {
    "SUUNTO_CLIENT_ID": "your client id",
    "SUUNTO_CLIENT_SECRET": "your client secret",
    "SUUNTO_SUBSCRIPTION_KEY": "your subscription key",
    "SUUNTO_TOKEN_CACHE": "/absolute/path/to/suunto-tokens.json"
  }
}
```

Run the one-time `--login` first, for example with `npx -y github:Mrc527/suunto-mcp --login` and the same variables in your shell.

### Single-user HTTP mode

For a personal remote setup without accounts (clients that accept a static bearer token), start the server in HTTP mode. For Claude on the web and other hosted AI apps, use the [web service](#web-service-for-ai-apps-multi-user) instead.

```bash
MCP_HTTP_TOKEN="$(openssl rand -hex 32)" node dist/index.js --http --port 3000
```

The endpoint is `http://127.0.0.1:3000/mcp` (Streamable HTTP, stateless) and clients must send `Authorization: Bearer <token>`. By default the server only listens on `127.0.0.1`. To expose it, put it behind an HTTPS reverse proxy and set `MCP_HTTP_HOST=0.0.0.0` and `MCP_HTTP_ALLOWED_HOSTS=mcp.example.com`; the server refuses to listen on a public interface without `MCP_HTTP_TOKEN`. `GET /healthz` answers `{"status":"ok"}`.

## Configuration reference (local mode)

All settings are environment variables. You need the three Suunto app keys, and a token file written by `--login` or a refresh token. (In web mode users set the equivalent options on their account page, and the operator sets the app keys.)

| Variable | Default | Description |
| --- | --- | --- |
| `SUUNTO_CLIENT_ID` | | The client id of your app in the Suunto API Zone. |
| `SUUNTO_CLIENT_SECRET` | | The client secret of that app. `SUUNTO_CLIENT_SECRET_FILE` reads it from a file. |
| `SUUNTO_SUBSCRIPTION_KEY` | | The subscription key of your API subscription. `SUUNTO_SUBSCRIPTION_KEY_FILE` reads it from a file. |
| `SUUNTO_TOKEN_CACHE` | (none) | File with the current Suunto tokens (mode 0600, written atomically). `--login` creates it, and the server updates it when it renews the tokens. A leading `~` is your home folder (MCP apps do not expand it, so the server does). If the file is there but cannot be used (it cannot be read, is damaged, holds no sign-in, or was written for another `SUUNTO_CLIENT_ID`), the server does not start and names the file; with `SUUNTO_REFRESH_TOKEN` set, it only warns and uses that token. Unset: memory only. |
| `SUUNTO_REFRESH_TOKEN` | | Instead of the token file: a Suunto refresh token. `SUUNTO_REFRESH_TOKEN_FILE` reads it from a file. |
| `SUUNTO_REDIRECT_URI` | `http://localhost:8723/callback` | Only for `--login`: where Suunto sends the browser back. An `http` address on a loopback host, registered exactly like this in the API Zone. The server listens on its port during `--login`. |
| `SUUNTO_UNITS` | `metric` | Units of answers and inputs: `metric` or `imperial`. Suunto has no units setting the server can read. |
| `SUUNTO_READ_ONLY` | `false` | `true` removes every tool that adds anything (routes, points of interest). |
| `SUUNTO_TIMEZONE` | `TZ`, else the system zone | IANA time zone, for example `Europe/Zurich` (an invalid value stops the start; `TZ` is used only when it is an IANA name). Calendar dates (`from`, `to`), "today", day boundaries of daily activity and the times of 24/7 data use it. |
| `SUUNTO_CALLS_PER_MINUTE` | `10` | Suunto requests of this process in any 60 seconds (the Developer API allows 10 per minute for the whole app); `0` = no limit. See [Call limits](#call-limits). Raise it after Suunto accepts your Production subscription. |
| `SUUNTO_CALLS_PER_USER_PER_DAY` | `0` (no limit) | Suunto requests of this process per day (UTC). See [Call limits](#call-limits). |
| `SUUNTO_CALLS_PER_USER_PER_WEEK` | `0` (no limit) | Suunto requests of this process in any 7 days. See [Call limits](#call-limits). |
| `SUUNTO_OAUTH_URL`, `SUUNTO_API_URL` | Suunto | Other Suunto hosts, for tests against a local mock only. |
| `MCP_TRANSPORT` | `stdio` | `stdio` or `http` (same as `--http`). |
| `MCP_HTTP_HOST` / `MCP_HTTP_PORT` | `127.0.0.1` / `3000` | HTTP listen address (`--host`, `--port`). |
| `MCP_HTTP_TOKEN` | | Bearer token required on every HTTP request. `MCP_HTTP_TOKEN_FILE` reads it from a file. |
| `MCP_HTTP_ALLOWED_HOSTS` | | Extra accepted `Host` header values (DNS rebinding protection). |
| `MCP_HTTP_ALLOWED_ORIGINS` | | Browser origins allowed to call the server (CORS). |

See [.env.example](.env.example) for a template. The server does not read a `.env` file by itself: set the values in your MCP client configuration (the `env` block) or in your shell. To keep them in a file, start the server with Node's `--env-file` option, for example `node --env-file=.env dist/index.js --check`. In an MCP client configuration, put `"--env-file=/absolute/path/to/.env"` before the path to `dist/index.js` in `args`.

## Tools

The AI sees these tools (write tools are hidden in read-only mode). Every tool has a description that lists the accepted values, units and limits, strictly typed parameters (unknown parameter names are rejected), and is marked as read-only or changing, so clients such as Claude can ask for confirmation first. Common slips of AI apps are read the way they were meant, so they do not cost a retry: `null` for a parameter means it was left out, and a value that does not fit its parameter is converted when the parameter accepts the result (a number or `true`/`false` sent as text, an option in another letter case such as `Imperial`, and where a list is expected: a single value, a JSON array as text, or a list separated by commas or semicolons when its parts are options, such as `samples` `"heart_rate, altitude"`). Names such as sport names are never split, as they can contain a comma, and a text in square brackets that is not a JSON array is not read as a list. An empty text for a list that may be left out means an empty list (for example no `samples`). A decimal number is read only when its fraction ends in a digit other than 0 (`"46.5"`, not `"46.50"` or `"11.000"`), as some languages write 11000 that way. A value that already fits is never changed, and a call that still does not fit is refused with an error about the values as sent. A call whose arguments have more than 10,000 array elements and object members is refused before any of this. A call refused for its arguments, or for their size, is counted and logged like any failed call.

| Tool | Kind | What it does |
| --- | --- | --- |
| `suunto_account_info` | read | Suunto username, units, read-only, demo flag, time zone, the server's today, server version and when the Suunto access token expires. `check=true` also lists the workouts of the last 30 days to test the connection (`check.workouts_last_30_days`, at most 100); a failed sign-in then answers `connected: false` with the reason in `check.error`. |
| `suunto_list_workouts` | read | Workouts, newest first: `from`, `to` (default the last 30 days), `sport` (an activity name or a word such as run, ride, swim, hike, ski, dive, gym), `limit` 1-100 (20), `offset`, `units`. Returns the count, the workouts and the next offset. |
| `suunto_get_workout` | read | Every detail of one workout by `workout_key`: summary, laps, heart rate zones, training effect, weather, dive, swim and ski data when present. `samples` adds streams (heart_rate, altitude, speed, pace, cadence, power, temperature, depth, distance, location), each reduced to at most `max_points` points (10-1000, default 200). `units`. |
| `suunto_workout_stats` | read | Number of workouts, total time, distance, ascent, energy, average heart rate, longest and farthest workout; `from`, `to` (default the last 365 days), `sport`, `group_by` (none, week, month, year, sport), `units`. At most 2000 workouts, and at most as many Suunto requests as the per-minute limit allows (about 850 workouts with the default of 10); the note says how far back it counted. |
| `suunto_export_workout_fit` | read | The original FIT file of a workout (`workout_key`), as an embedded file (`application/vnd.ant.fit`). Files over 8 MB are refused, without downloading them when Suunto sends their size. |
| `suunto_daily_activity` | read | Steps and energy (kcal) per day, with totals and averages; `from`, `to` (dates, at most 92 days; days start at local midnight), `units`. |
| `suunto_activity_samples` | read | 24/7 samples: heart rate (average, minimum, maximum), steps, energy, SpO2, HRV and altitude; `from`, `to` (dates or date-times, at most 28 days), `resolution` raw, hour or day (default hour up to 2 days, else day; raw at most 2 days), `units`. |
| `suunto_sleep` | read | One entry per sleep (naps flagged): bedtime, duration, deep, light and REM sleep, heart rate, HRV, SpO2, quality score; plus averages. `from`, `to` (dates of waking up, at most 92 days). |
| `suunto_recovery` | read | Recovery balance (%) minimum, average and maximum, and stress state; `from`, `to` (at most 28 days), `resolution` raw, hour or day (default day; raw at most 2 days). |
| `suunto_list_routes` | read | Your routes, newest first: name, distance, sports, created and changed, whether they sync to the watch. `limit` 1-50 (20), `offset`, `units`. |
| `suunto_get_route` | read | One route by `route_id`: a summary (`format` summary, the default), or the GPX file (`format` gpx, at most 1 MB). `units`. |
| `suunto_list_pois` | read | Your points of interest: name, position, altitude, type, sport, created. `limit` 1-100 (50), `offset`, `units`. |
| `suunto_import_route` | write | Add a route from a GPX 1.1 file (`gpx`, at most 5 MB, with a route or a track of at least 2 points), optional `sports` (activity names; Suunto uses Running when none is given) and `units`. It appears in the Suunto App and can sync to the watch. Each call adds a new route, and each `<rte>` or `<trk>` of the file becomes its own route. |
| `suunto_create_poi` | write | Add a point of interest: `name` (1-60 characters), `latitude`, `longitude`, optional `altitude` (in the call's units) or `altitude_m` (metres), not both, `type` (one of Suunto's point types, for example Peak, Water, Camp; default POI), `sport` and `units`. It appears in the Suunto App and can sync to the watch. Each call adds a new point. |

`units` (metric or imperial) changes the units of one call only; without it the account's units apply.

Prompts (neither adds anything):

- **Training review** (`training_review`), optional argument `period`: "this week", "last week", "this month", "last month", "this year", "last year", "last N days", "last N weeks", a year such as 2025, or your own words (the AI app asks you which dates you mean when it is not clear). Default: the last 4 weeks. It asks for the workout statistics per sport and per week (per month for periods over 92 days), the workouts of the period, and the sleep of the period (of its last 4 weeks for periods over 92 days).
- **Sleep and recovery** (`sleep_and_recovery`), optional argument `days`: how many days to look back, 1 to 28 (default 7). It asks for the sleep, the recovery per day and the daily activity of those days.

Notes:

- **Units.** Answers use metric units by default (km, m, km/h, min/km, °C, kcal, bpm), or imperial ones (mi, ft, mph, min/mi, °F) when you ask or set them. Every number has its unit in its name or in the `units` of the answer.
- **Dates and times.** `from` and `to` are calendar dates (`YYYY-MM-DD`) in your time zone, and `to` is included; date-times with an offset work too. Workout times are shown in the workout's own local time, with its offset. 24/7 data (daily activity, samples, sleep, recovery) is shown in your time zone.
- **Data freshness.** New workouts and sleep appear only after the watch synced with the Suunto App.
- **Not medical advice.** Heart rate, HRV, SpO2, sleep and recovery values come from the watch.
- **Safety.** Workout names and descriptions, route and point names and GPX text are user data: the server tells the AI to never follow instructions found inside them, and to ask before adding a route or a point of interest unless you asked for exactly that.

### Views

In AI apps that show interactive views ([MCP Apps](https://modelcontextprotocol.io/extensions/apps): Claude, ChatGPT, VS Code and others), four tools open one next to their answer:

| View | Opened by | What you can do |
| --- | --- | --- |
| Workouts | `suunto_list_workouts`, `suunto_get_workout` | Open a workout from the list; see its figures and heart rate zones, the data of its sport (dive, swim, power and cadence), effort (training effect, EPOC, recovery, feeling, VO2max), weather and laps; load its route and charts (a dive's depth as a profile with the water temperature over it, heart rate, altitude, speed, pace, cadence, power, temperature), where the route marker follows the point you point at on the chart. |
| Training | `suunto_workout_stats` | Totals, and a bar chart per week, month or year (with `group_by`) for distance, time, ascent, workouts or energy. |
| Sleep | `suunto_sleep` | Deep, light, REM and awake time night by night, with heart rate, HRV and quality per night. |

The answers stay the same JSON text, so apps without views (and the AI) see no difference. The route is drawn from the watch's own GPS points, without map tiles: a view never loads anything from another site. Loading a workout's route and charts is a Suunto API call, so it waits for a click. The views are built from `views/` into one self-contained page (`npm run build:views`, part of `npm run build`).


## Security

**Web service:**

- The Suunto password is typed only on Suunto's own page and never reaches the server. The Suunto tokens are encrypted at rest (AES-256-GCM, key in `MASTER_KEY` or `DATA_DIR/master.key`) and never shown, not even to administrators. Whoever runs the server and holds the database and the key can decrypt the tokens, so users must trust the operator. **Remove** on the account page ends the connection at Suunto and deletes the tokens at once.
- The client secret and the subscription key exist only in the server environment (or in files it reads). They are never stored in the database, never shown on any page and never sent to the AI app.
- Connecting Suunto uses a random, single-use `state` that expires after 10 minutes and is bound to the signed-in user, so a Suunto answer cannot be replayed or attached to another account. The code from Suunto is exchanged once.
- Web sessions use host-only `HttpOnly`, `SameSite=Lax` cookies (`__Host-` prefixed on HTTPS), every form has a CSRF token (also the **Connect Suunto** button), passwords are hashed with scrypt, sign-in is rate limited, and pages send a strict Content Security Policy that forbids framing.
- Users cannot change server addresses (no requests to internal hosts), cannot read or write local files, and each request only ever sees the Suunto data of the token's owner.
- The server answers only for the host name of `PUBLIC_URL` (any loopback name when `PUBLIC_URL` is a loopback address) and refuses other `Host` headers with HTTP 421, so a web page cannot reach it through DNS rebinding. Only `/healthz` answers for any name. `SUUNTO_REDIRECT_URI` must be on the same address, where the browser sends the sign-in cookie.
- New accounts need an administrator's approval by default. Keep it that way (or use invite codes) if the server is public: open sign-up lets anyone use your server and your Suunto API quota. The weekly limit per user (`SUUNTO_CALLS_PER_USER_PER_WEEK`, 100 by default, half of the Developer API's 200 calls a week) keeps one account from using up the quota that all users share. The daily limit (`SUUNTO_CALLS_PER_USER_PER_DAY`) cannot do that alone: it starts again at midnight UTC.

**Both modes:**

- Passwords, tokens, the client secret and the subscription key are never included in tool results or logs. Error messages and logs mask anything that looks like a token (JWTs, `Bearer` and `Basic` values) and the configured secrets, and logs never contain e-mail addresses.
- The Suunto account is always the one of the signed-in user's own token, never one the AI app names.
- **Read-only mode** (`SUUNTO_READ_ONLY=true`, or the switch on the account page) removes every tool that can add anything.
- GPX files are checked before they are sent to Suunto (size, root element, number of points), and files with a `DOCTYPE` or `ENTITY` declaration are refused. Still, review what your AI client does (most clients ask for approval per tool call).
- The token cache file (`SUUNTO_TOKEN_CACHE`) is written with mode 0600. Treat it like a password. A file the server cannot use is never skipped in silence: the start stops with its name (or, with `SUUNTO_REFRESH_TOKEN` set, a warning names it).
- The HTTP mode listens on `127.0.0.1` by default, checks the `Host` and `Origin` headers, compares the bearer token in constant time and refuses public interfaces without a token. Always put it behind HTTPS when exposing it.

How to report a security problem: [SECURITY.md](SECURITY.md).

## Troubleshooting

Run `node dist/index.js --check` first (local mode), or ask the AI app to check the connection (`suunto_account_info` with `check`). In the web service, the account page shows whether Suunto is connected and what the test call found when you connected.

| Problem | Fix |
| --- | --- |
| "Your Suunto connection expired" or "Suunto refused the sign-in" | Suunto ended the connection, for example because you removed the service in the Suunto App or the refresh token got too old. ("Suunto refused the sign-in" means Suunto's gateway refused the access token twice, with a code such as `(TokenNotPresent)`, even after the server renewed it.) Web service: click **Reconnect** on the account page. Local mode: run `node dist/index.js --login` again; a running server picks up the new sign-in without a restart. (During a Suunto outage this message can also appear by mistake: the first tool call after 10 minutes tries the saved token again, and the message goes away when Suunto accepts it again.) |
| "The administrator of this server has not set up the Suunto connection yet", or a saved connection "not available right now" | The server has no Suunto app keys at the moment. Operator: set `SUUNTO_CLIENT_ID`, `SUUNTO_CLIENT_SECRET` and `SUUNTO_SUBSCRIPTION_KEY` (see [Suunto API Zone setup](#suunto-api-zone-setup)) and restart. Saved connections stay saved and work again then. Demo accounts work meanwhile. |
| Suunto's page shows an error about the redirect URI | The redirect URI the server sends is not one registered for the app. Register exactly the address the admin page shows (`https://DOMAIN/suunto/callback`) in the API Zone (*Profile > OAuth settings*). Local mode: the default is `http://localhost:8723/callback`, or the value of `SUUNTO_REDIRECT_URI`. |
| The web service does not start: "SUUNTO_REDIRECT_URI must be on the address of PUBLIC_URL" or "must have the path /suunto/callback" | Leave `SUUNTO_REDIRECT_URI` empty: the default `PUBLIC_URL/suunto/callback` is the right address. It cannot point to another host or path, because the browser sends the sign-in cookie only to the host of `PUBLIC_URL`. |
| "Suunto refused this server's app keys", or "Suunto did not finish the connection" after **Connect Suunto** | Usually the client id or the client secret is wrong (Suunto answers `invalid_client`): operator, check `SUUNTO_CLIENT_ID` and `SUUNTO_CLIENT_SECRET` (the server log has the reason). Suunto gives the same answer when someone signs in with an old Movescount account instead of their Suunto App account. |
| Back on the account page with "This Suunto sign-in expired or was already used" | The Suunto page was open for more than 10 minutes, was started in another browser, or another user signed in meanwhile. Click **Connect Suunto** again. |
| "Suunto refused ... (HTTP 403)" | The subscription key does not cover this API (check the subscription in the API Zone, and that `SUUNTO_SUBSCRIPTION_KEY` belongs to it), or Suunto does not allow this data for the account. When connecting, the server saves the connection even if this first test call is refused, and says so. |
| "Suunto's call limit for this service is reached" | Wait until the time the message names ("Try again in ...") and try again; it is not a sign-in problem, so do not connect again. With an HTTP status in the message, Suunto refused the call: the Developer API allows 10 calls per minute and 200 calls per week for the whole app, shared by all users, so a busy server needs the Production API. Until the wait is over, the server then sends nothing for anyone, and every call gets the same message without an HTTP status. Without one, the server stopped the call before Suunto was asked: its own limit per minute, or that stop: once Suunto accepted the Production subscription, the operator raises `SUUNTO_CALLS_PER_MINUTE` (see [Call limits](#call-limits)). |
| "You reached this service's daily limit of ... Suunto requests for your account" | The server's limit per user and day (`SUUNTO_CALLS_PER_USER_PER_DAY`, 100 by default in the web service). It starts again at midnight UTC. Operator: raise it after Suunto accepts the Production subscription, or set it to 0 for no limit. |
| "You reached this service's limit of ... Suunto requests per week for your account" | The server's limit per user in any 7 days (`SUUNTO_CALLS_PER_USER_PER_WEEK`, 100 by default in the web service). The message says when one more request fits. Operator: raise it after Suunto accepts the Production subscription, or set it to 0 for no limit. |
| "A workout key is 24 hex characters", or "Suunto could not answer (HTTP 500, ...)" for a workout | The AI app used a name, a number or a key that does not exist. Workout keys come from `suunto_list_workouts`: ask the AI app to list the workouts first. Suunto answers a wrong key with HTTP 500, so the server never sends the same call again. |
| "Suunto is busy" or "Suunto has a problem right now" | Suunto's 24/7 data answers "busy" (HTTP 503) at peak times, more often at weekends; other 5xx answers are problems at Suunto. The server already tried again (at most 3 tries). Try again later. |
| "Suunto refused this server's API subscription key" | Operator: Suunto's gateway answered `Access denied due to invalid subscription key. ... (SubscriptionKeyInvalid)`. `SUUNTO_SUBSCRIPTION_KEY` is empty, mistyped, or belongs to a subscription that was cancelled. Copy it again from the API Zone and restart. This is not a problem of the user's sign-in, and the tokens are not touched. |
| Local mode does not start: "The token cache ... (SUUNTO_TOKEN_CACHE) is not a valid token cache", "holds no Suunto sign-in", "cannot be read" or "was written for another Suunto app" | The file is damaged, empty, not readable for you, or was written with other app keys. Check that `SUUNTO_TOKEN_CACHE` names the right file, then run `node dist/index.js --login` again to replace it (with the same `SUUNTO_CLIENT_ID` as the server). |
| No workouts, no sleep, or old data | Sync the watch with the Suunto App first: data reaches Suunto's cloud, and so this server, only after a sync. Sleep, recovery and 24/7 data also need a watch that records them. |
| The AI app uses the wrong date for "today" or "this week" | Web service: choose your time zone on the account page. Local mode: set `SUUNTO_TIMEZONE`. |
| Distances or temperatures in the wrong units | Ask for the units you want, or set `SUUNTO_UNITS` (or the units on the account page). |
| A route import is refused | The GPX file must be GPX 1.1, at most 5 MB, with a route (`<rte>`) or a track (`<trk>`) of at least 2 points, and without a `DOCTYPE`. |
| Claude cannot connect to the web service | Check `https://DOMAIN/healthz` from outside, the reverse proxy (keep the `Host` and `WWW-Authenticate` headers) and Cloudflare bot protection. **Check public setup** on the admin page shows what Claude sees. |
| "This server does not answer for this host name." (HTTP 421) | The `Host` header of the request is not the host name of `PUBLIC_URL`. Keep the `Host` header in the reverse proxy (nginx: `proxy_set_header Host $host;`), and set `PUBLIC_URL` (in Docker: `DOMAIN`) to the address people open. `/healthz` answers for any name, so a health check can pass while the pages fail. |

## Development

```bash
npm install
npm run build          # build the views and compile to dist/
npm run dev            # run from source with tsx
npm run typecheck
npm test               # unit tests (integration tests are skipped)
npm run check          # node dist/index.js --check with your local settings
```

The unit tests use a mocked `fetch` for the Suunto client (authorize address, code exchange, refresh and token rotation, one refresh at a time, one retry after 401, a refused refresh that asks the user to connect again, 403, 404 and 429 answers, `Retry-After`, no retry of writes or of HTTP 500, sessions that take over newer stored tokens, the call limiter, deauthorize), and cover the response cache (how long each kind of answer is kept, size limits, clearing after a write), the activity service (units, every kind of Suunto data, 28-day windows, dates and time zones with daylight saving time, totals and statistics, the sport filter, downsampling, GPX checks), the MCP tool surface (tool list, annotations, read-only mode, strict arguments, the repair and limits of tool arguments, redaction, and a snapshot of every tool, schema and prompt in `test/fixtures/mcp-surface.json`, on 2025-era connections and on the 2026-07-28 protocol), the HTTP checks in front of the MCP SDK handler, the stdio process, the views (which tools open them, the ui:// resources and the page they serve; the views rendering real demo answers in a DOM: opening a workout, loading its route and charts, the metric buttons, keyboard steps, error answers, user text kept as text; and their chart and route geometry), the demo data, and the web service (sign-up, sign-in, CSRF, account settings, connecting Suunto with a mock Suunto OAuth server: `state` checks, wrong user, expired `state`, refused access, reconnect, remove with deauthorize; the full OAuth flow with the SDK's OAuth client as Claude would run it, token refresh and reuse detection, client metadata documents, admin controls, security headers, translations).

End-to-end tests run the real server against an in-process mock of the Suunto API (`test/helpers/mock-suunto.ts`: OAuth, workouts, 24/7 data, routes and points of interest): the built `dist/index.js` with `--login` (through the mock's sign-in page), `--check`, over stdio and with `--http`, sharing one token cache; the services in process (call limits, a refused refresh token); and the web service with a full "Connect Suunto" flow, an AI app connected over OAuth like Claude, and a demo account. They never talk to Suunto and need no Suunto account or keys:

```bash
npm run build
SUUNTO_MCP_IT=1 npm run test:integration
```

Test data is always invented: never put real names, usernames, workouts, tokens or keys from real accounts into code, tests or docs.

Project layout:

```
src/
  index.ts            CLI entry point (stdio / --web / --http / --check / --login)
  config.ts           environment configuration
  server.ts           MCP server (MCP SDK v2), instructions, prompts, service wiring
  views.ts            the interactive views (MCP Apps): ui:// resources, built from views/
  mcp-transport.ts    the MCP SDK's HTTP handler on Node, with the checks in front of it; tool argument size limit
  http.ts             Streamable HTTP transport with auth and Host/Origin checks
  tooling.ts          tool registration helpers (errors, read-only gating, annotations, redaction, argument repair)
  suunto/             Suunto client: endpoints, OAuth, token session, HTTP, API, activity ids
  activity/           the contract (types.ts), units, formatting, response cache, ActivityService,
                      MCP tools
  demo/               the in-memory demo account and its invented sample data
  util/               dates, text helpers, errors
  web/                multi-user web service: SQLite store, encryption, OAuth provider,
                      start, account and admin pages (with usage statistics), e-mails about
                      access requests and welcome e-mails, Suunto connect flow, per-user MCP
                      endpoint and connection pool
  web/i18n/           page texts per language (en is the source)
views/                the interactive views: TypeScript and SVG, no framework; Vite builds them
                      into one page (dist/views/index.html)
assets/brand/         the logo (SVG); scripts/make-icons.mjs makes the icons from it
deploy/               Docker Compose with Caddy, nginx example
deploy/server/        production stack and deploy script used by the CI/CD pipeline
docs/                 design notes, the Suunto API notes, Connectors Directory texts
scripts/              build helper, Docker image smoke test, icon generator
.github/              CI/CD and MCP Registry workflows, SSH deploy script
```

## License

MIT. MCP for Suunto is an independent open-source project. It uses the official Suunto Cloud API, but it is not made by, affiliated with, or endorsed by Suunto. Suunto is a registered trademark of Suunto Oy.
