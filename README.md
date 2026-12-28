# hnca

A learning platform for a small training center: classes, schedules, lessons, homework, attendance, certificates, and an AI assistant that answers students. The interface is in Vietnamese.

Hưng Nghiệp Cùng AI uses it to run real classes. The code is public so students can clone it and build their own version.

Bản tiếng Việt: [README.vi.md](README.vi.md)

## What you get, and what you don't

You can run the core with three things: the web app, the API and Postgres. Zoom, Zalo, file storage and the AI assistant are add-ons, listed in [Optional services](#optional-services).

Know these limits before you start:

- Google is the only way to sign in, so you need a Google OAuth client even on your own machine.
- There is no public sign-up. An admin enrolls a student by email first; then the student signs in with the matching Google account.
- There is no screen for adding teachers or more admins. Use the SQL in step 5 with the role `trainer`, `mentor` or `academic_admin`.
- The center's name, logo, contact details and privacy policy are written into the code. See [Make it yours](#make-it-yours).
- There is no one-command installer. Course content, student data and signatures are not in this repository.

## How it fits together

```
browser ──► reverse proxy ──┬──► apps/web   (Next.js, port 3100)
            one address     └──► apps/api   (NestJS, port 3001) ──► Postgres
                                                                      ▲
                                 apps/worker (background jobs) ───────┘
```

The web app and the API must share one address. The session cookie uses the `__Host-` prefix, so signing in fails if they sit on two domains.

| Folder | What it does | Needed for the core? |
|---|---|---|
| `apps/web` | Pages for students, teachers and admins | Yes |
| `apps/api` | All business rules, sign-in, REST API, MCP server | Yes |
| `apps/worker` | Notifications, email, opening sessions on schedule, Zoom jobs | Recommended |
| `apps/zalo-bot` | Zalo chatbot, class reminders | No |
| `apps/bot` | Telegram chatbot | No |
| `apps/ingestion` | Loads lessons and documents into Qdrant for the assistant | No |
| `apps/stt` | Turns class recordings into subtitles (Python) | No |
| `packages/*` | Code shared by the apps | Yes |
| `db/migrations` | The database schema, as plain SQL | Yes |

## Before you start

- Git
- Node.js 22 and Corepack (it installs the right pnpm version for you)
- Docker, used here for Postgres 16 and the Caddy reverse proxy
- A Google account, to create an OAuth client

## Run the core on your machine

The commands are for macOS or Linux. Clone this repository, `cd` into it, and run everything from that folder.

**1. Install and build the shared packages.**

```bash
corepack enable
pnpm install
pnpm --filter "./packages/*" build
```

**2. Start Postgres and create the tables.**

```bash
docker run -d --name hnca-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=hnca \
  -p 127.0.0.1:5432:5432 postgres:16-alpine
cp .env.example .env
unset DATABASE_URL
until docker exec hnca-pg pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done
pnpm migrate
```

The `until` line waits for Postgres to be ready. At the end you should see `Xong toàn bộ migration.` ("all migrations done").

The `unset` line matters: a `DATABASE_URL` already set in your shell wins over the `.env` file, and you would create tables in the wrong database.

**3. Create a Google OAuth client.** In the [Google Cloud console](https://console.cloud.google.com/auth/clients), create a client of type *Web application* and add this authorized redirect URI:

```
http://localhost:8080/api/auth/callback/google
```

While the app is in testing mode, add your own address as a test user. Google's guide: [OAuth 2.0 for web server apps](https://developers.google.com/identity/protocols/oauth2/web-server).

**4. Create the settings files and the secrets.**

```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
for key in BETTER_AUTH_SECRET BOT_SERVICE_SECRET ZALO_BOT_SERVICE_SECRET ZALO_UNLINK_TOKEN_SECRET; do
  sed -i.bak "s/^$key=.*/$key=$(openssl rand -hex 32)/" apps/api/.env
done
rm apps/api/.env.bak
```

Then open `apps/api/.env` and fill in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Leave the rest as it is for now.

**5. Add yourself as the first admin.** Replace the email with the Google account you will sign in with.

```bash
docker exec -i hnca-pg psql -U postgres -d hnca -v ON_ERROR_STOP=1 \
  -v email='you@gmail.com' -v name='Your Name' <<'SQL'
WITH new_user AS (
  INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES (:'email', :'name') RETURNING id
)
INSERT INTO he_thong.user_roles (user_id, role) SELECT id, 'super_admin' FROM new_user;
SQL
```

You should see `INSERT 0 1`.

**6. Start the API, the web app and the proxy.** The first two keep running, so give each its own terminal. Run the third in another one.

```bash
unset DATABASE_URL
pnpm --filter @hnca/api build && pnpm --filter @hnca/api start
```

```bash
pnpm --filter @hnca/web dev
```

```bash
docker run -d --name hnca-proxy -p 127.0.0.1:8080:8080 \
  --add-host=host.docker.internal:host-gateway \
  -v "$PWD/deploy/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine
```

**7. Check it.** `curl localhost:8080/health/ready` should answer `{"status":"ok","db":true}`. Then open <http://localhost:8080> in Chrome or Firefox and sign in. Always use port 8080, not 3100: sign-in only works through the proxy.

**8. Start the worker** (recommended), in a new terminal. Without it, sessions do not open on schedule and no notification or email goes out.

```bash
cp apps/worker/.env.example apps/worker/.env
unset DATABASE_URL
pnpm --filter @hnca/worker dev
```

It starts without Redis, but logs a connection error again and again until `REDIS_URL` points at a real one. `docker run -d --name hnca-redis -p 127.0.0.1:6379:6379 redis:7-alpine` is enough.

## Settings

Each app except `apps/stt` has an `.env.example` that lists its variables and says which are required. The comments are in Vietnamese: `[BẮT BUỘC]` means required, `[TUỲ CHỌN]` means optional, and `[GIẢ ĐƯỢC]` or `[BẮT BUỘC CÓ, GIẢ ĐƯỢC]` means it must be set but a placeholder is fine. The API and the worker check theirs at start-up and stop with the name of any variable that is missing or wrong.

These are the ones the core needs in `apps/api/.env`:

| Variable | Example | Notes |
|---|---|---|
| `DATABASE_URL` | `postgresql://user:pass@localhost:5432/hnca` | |
| `BETTER_AUTH_SECRET` | 64 random hex characters | Signs sessions. At least 32 characters |
| `BETTER_AUTH_URL` | `https://learn.example.com` | The address people open. Must match the Google redirect URI |
| `HNCA_WEB_BASE_URL` | `https://learn.example.com` | Used in links. Usually the same as above |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | from Google | |
| `BOT_SERVICE_SECRET`, `ZALO_BOT_SERVICE_SECRET`, `ZALO_UNLINK_TOKEN_SECRET` | random, all different | Required even if you run no bot, because the routes they protect always exist |

## Optional services

The API refuses to start if the R2, Gemini or Qdrant variables are missing, even when you don't use them. The placeholder values in `.env.example` get past that check; the matching features then fail when someone uses them. The Zoom and model keys can stay empty.

| Service | Variables | Without it |
|---|---|---|
| Cloudflare R2 (files) | `R2_*` in api, worker | No file uploads or downloads: homework files, article images, documents, recordings. Certificates cannot be issued |
| Claude or Gemini (assistant) | `ANTHROPIC_API_KEY`, or the three `ASSISTANT_GEMINI_*` | Asking the assistant returns an error (502). AI help with marking is off |
| Gemini + Qdrant (search) | `GEMINI_API_KEY`, `QDRANT_URL`; also run `apps/ingestion`, which needs real R2 keys and `WHISPER_API_KEY` | The assistant cannot look things up in lessons and documents |
| Zoom | `ZOOM_*` in api, worker | No automatic meetings, joining from the web page, Zoom attendance or recordings |
| Zalo | run `apps/zalo-bot` | No Zalo chat, class reminders or staff alerts on Zalo |
| Telegram | `TELEGRAM_*` in worker; run `apps/bot` | No Telegram chat or group actions |
| Brevo (email) | `BREVO_API_KEY`, `MAIL_FROM`, `HNCA_WEB_BASE_URL`, `ZALO_BOT_CHAT_URL` in worker | No email. Each one is recorded as `config_missing`. The welcome email always has a Zalo button: set your bot's link, or change the template if you have no bot |
| n8n | `N8N_*` in worker | Events are not forwarded to your own automations |
| Speech to text | `STT_SERVICE_TOKEN` in api; run `apps/stt` | No subtitles made from recordings |
| Website orders | `WEBSITE_WEBHOOK_SECRET` in api | Paid orders from another site are refused (503) |

Browsers upload straight to R2, so the bucket needs a CORS rule that allows `PUT` and `GET` from your site's address with the `Content-Type` header. Certificates use a sample background until you upload your own: see [`apps/api/assets/chung-nhan/README.md`](apps/api/assets/chung-nhan/README.md). For speech to text, see [`apps/stt/README.md`](apps/stt/README.md).

## Before real students use it

The steps above connect as the Postgres superuser. That is fine on your laptop and wrong for real data. On a server:

1. **Use the low-privilege database roles.** On an empty database, this script creates the roles, builds the schema and gives each role limited rights instead of full control. It replaces step 2 above, and needs the `psql` client, Node.js and the `postgres` superuser.

   ```bash
   export DB='postgresql://postgres:PASSWORD@HOST:5432/hnca'
   # Only if you will run apps/ingestion: create its role first.
   psql "$DB" -c "CREATE ROLE hnca_ingestion_user LOGIN PASSWORD 'CHANGE_ME'"
   PRODLIKE_ROLE_PASSWORD='CHANGE_ME_TOO' bash db/prodlike/setup.sh "$DB"
   psql "$DB" -c 'COMMENT ON DATABASE hnca IS NULL'
   ```

   **Do not skip the last line.** The script was written for test databases: it marks the database, and running it again deletes and rebuilds any database that still has the mark. Removing the mark makes it refuse to touch your data.

   Then use `hnca_api_user` in `apps/api`, `hnca_worker_user` in `apps/worker` and `hnca_zalobot_user` in `apps/zalo-bot`. All three start with the password you passed in; give each its own with `ALTER ROLE`.

2. **Serve it over HTTPS on one domain.** [`deploy/Caddyfile`](deploy/Caddyfile) is a starting point. Set `BETTER_AUTH_URL` and `HNCA_WEB_BASE_URL` to that domain and add the new redirect URI at Google. Keep ports 3001, 3002, 3100 and Postgres closed to the internet.
3. **Check the `CF-Connecting-IP` header.** The API trusts it when it limits sign-in attempts. Your proxy must overwrite it, as the sample Caddyfile does, unless all traffic comes through Cloudflare.
4. **Back up Postgres**, and try a restore before you need one.

Each app has a Dockerfile. Build from the repository root, for example `docker build -f apps/api/Dockerfile .`; `apps/stt` builds from its own folder.

**Updating later:** `pnpm migrate` works only on an empty database. After you pull new code, run just the new files in `db/migrations`, in order, with `psql "$DB" -v ON_ERROR_STOP=1 -f <file>`. Read [`db/migrations/README.md`](db/migrations/README.md) first, because re-running some old files means re-running others.

## Make it yours

Change these before you show the site to anyone, or your students will see our name and email:

| What | Where |
|---|---|
| Contact phone | `NEXT_PUBLIC_SUPPORT_PHONE` for the web app (read at build time), `SUPPORT_PHONE` for the worker and the bots. Leave them empty to show no number |
| Contact email | `apps/web/lib/lien-he.ts`, `apps/worker/src/modules/mail/notification-template.ts` |
| Logo and icons | `apps/web/public/` |
| Page titles and app name | `apps/web/app/layout.tsx`, `apps/web/app/manifest.ts` |
| Privacy policy | `apps/web/app/chinh-sach-quyen-rieng-tu/`. It describes what our center does with data, so write your own |
| Email text | `apps/worker/src/modules/mail/notification-template.ts` |
| Certificate text | `apps/api/src/modules/chung-nhan/chung-nhan.pdf.ts` |
| End-of-course survey | Created by migrations `055`, `070` and `071` |

Then search the code for `Hưng Nghiệp Cùng AI` and `hungnghiepcungai` to find the rest.

## Common problems

| You see | Why, and what to do |
|---|---|
| `Invalid environment configuration` | The lines below it name each variable to fix in `apps/api/.env` |
| `relation "nguoi_dung" already exists` | `pnpm migrate` ran on a database that already has tables. On a test machine, remove the container (`docker rm -f hnca-pg`) and redo step 2. This deletes its data |
| Google says `redirect_uri_mismatch` | The redirect URI at Google must equal `BETTER_AUTH_URL` + `/api/auth/callback/google`, character for character |
| Signed in at Google, but the site says the email is not enrolled | No user has that email. Check step 5; for students, an admin adds them to a class first |
| `port is already allocated` or `address already in use` | Another program uses port 5432, 8080, 3001 or 3100. Stop it and try again |
| The sign-in button fails straight away | You opened port 3100. Use 8080 |
| You sign in and are signed out again | Your browser refuses secure cookies on plain `http`. Safari may do this; use Chrome or Firefox locally |
| The proxy returns 502 | The API or the web app is not running yet |

## Development

`bash scripts/verify.sh` runs the checks we use before every push. Database tests need a throwaway Postgres; never point them at real data. Specifications are in [`docs/spec`](docs/spec) (Vietnamese), and [`docs/huong-dan-ket-noi-mcp.md`](docs/huong-dan-ket-noi-mcp.md) explains how to connect an AI client through MCP.

Found a security problem? Follow [SECURITY.md](SECURITY.md) and do not open an issue.

## License

Apache-2.0, © 2026 Panda (Pandify). See [LICENSE](LICENSE). If you share your version, keep the [NOTICE](NOTICE) file.

The license does not cover the Hưng Nghiệp Cùng AI name and logo as trademarks. The fonts in `apps/api/assets/fonts` are under the SIL Open Font License; their license files are next to them. The Zoom Meeting SDK is installed from npm under Zoom's own terms.
