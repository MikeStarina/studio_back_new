# Deploy: Yandex Cloud (API)

Agent-ready pieces live in this repo (`Dockerfile`, `deploy/`, `.github/workflows/deploy-api.yml`).
Cloud resources and DNS are created in the [Yandex Cloud console](https://console.yandex.cloud) (no local `yc` CLI).

## Your checklist (console / DNS / Reg.ru)

### Phase 0 — access
- [ ] Billing + folder OK
- [ ] SSH key on laptop (`ssh-keygen -t ed25519`)
- [ ] Service account `studio-deploy` with `container-registry.images.pusher` + `puller`
- [ ] Download SA JSON key → GitHub Secret `YC_SA_JSON` (never commit)
- [ ] Use **existing** default VPC / subnet (same zone for API VM + StoreDoc)

### Phase 1 — StoreDoc
- [ ] Check DB size on Reg.ru: `mongosh studio --eval 'db.stats()'`
- [ ] Create `studio-stage-mongo` (7.0, small class, **no public access**, DB `studio`)
- [ ] Create `studio-prod-mongo` (`s2.micro`, backups on, **no public access**)
- [ ] Save connection URIs (port **27018**) for GitHub Secrets `DBURL`

### Phase 2 — VMs + Registry
- [ ] Create Container Registry `studio` → note `YCR_ID`
- [ ] Create VMs (Ubuntu 24.04, existing network):
  - `studio-stage-api` — 2 vCPU / 50% / 2 GB / 20 GB SSD + public IP
  - `studio-stage-fe` — 2 vCPU / 50% / 2–4 GB / 30 GB SSD + public IP
  - `studio-prod-api` — 2 vCPU / **100%** / **4 GB** / 30 GB SSD + public IP
  - `studio-prod-fe` — 2 vCPU / **100%** / **4 GB** / 40 GB SSD + public IP
- [ ] On each VM: install Docker Engine + Compose plugin; `sudo usermod -aG docker $USER`
- [ ] `sudo mkdir -p /opt/studio-api` (API) or `/opt/studio-fe` (FE); `chown` to deploy user
- [ ] On API VMs: install `mongodb-database-tools` + `mongosh`
- [ ] From API VM: `mongosh "<StoreDoc URI>" --eval 'db.runCommand({ ping: 1 })'`

### Phase 2b — GitHub
Create Environments **`stage`** and **`prod`**.

**Secrets** (все пароли и ключи; Environment или Repository → Secrets):

| Secret | Purpose |
|--------|---------|
| `YC_SA_JSON` | SA key JSON |
| `SSH_KEY` | private deploy SSH key |
| `JWT_SECRET` | подпись сессий: случайная строка от 48 символов |
| `MAIL_PASS`, `STOCK_TOKEN`, `PAYMENT_AUTH` | почта, вебхук остатков, платежи |
| `BLOG_IMPORT_TOKEN` | ключ приёма черновиков блога (`POST /api/blog/import`): случайная строка от 32 символов; пусто или короче — приём выключен |
| `CDEK_CLIENT_ID`, `CDEK_CLIENT_SECRET` | доступ к API СДЭК |
| `YANDEX_S3_ACCESS_KEY_ID`, `YANDEX_S3_SECRET_ACCESS_KEY` | хранилище файлов |
| `CORS_ORIGINS` | необязательно: дополнительные адреса сайта через запятую (локальная разработка) |

Пароли и ключи нельзя держать в Variables: лог выкладки печатает их открыто, а лог открытого репозитория
читает любой пользователь GitHub. В логе маскируются только Secrets.

**Variables** (Environment → Variables) — только несекретные настройки, берутся workflow’ом в `.env` на VM. Список как в `.env.deploy.template` / `.env.example`, плюс:

| Variable | Example stage / prod |
|----------|----------------------|
| `YCR_ID` | `crpdhqf0ql8be99eu4km` |
| `SSH_HOST` | stage-api / prod-api public IP |
| `SSH_USER` | `strn` |
| `DBURL` | StoreDoc URI (`!` → `%21`) |
| `FRONTEND_URL` | `https://studio-stage.pnhd.ru` / `https://studio.pnhd.ru` |
| `PUBLIC_API_URL` | `https://api-stage.pnhd.ru` / `https://api.pnhd.ru` |
| `COOKIE_DOMAIN` | `.pnhd.ru` |
| `COOKIE_CROSS_SITE` | `false` |
| `MAIL_LOGIN`, адреса `CDEK_*`, `YANDEX_S3_BUCKET` и префиксы, … | из текущего `.env` |

Сессионная кука ставится с `SameSite=Lax` (`COOKIE_CROSS_SITE=false`): сайт и API должны быть на одном домене
второго уровня. Браузерные запросы к API принимаются только с `FRONTEND_URL` и адресов из `CORS_ORIGINS`.

Deploy triggers:
- push to `prod` → environment **prod**. Задачи идут ветками и pull request'ами в `prod`; merge = выкладка.
- `main` — прежняя версия API, в работе не используется. Откат на неё: Actions → **Deploy API** → Run workflow → ветка `main`.
- push to `stage` → environment **stage**

### Phase 1b — stage data
```bash
# on Reg.ru
mongodump --uri="..." --db=studio --gzip --archive=/tmp/studio-stage.archive.gz
scp /tmp/studio-stage.archive.gz ubuntu@STAGE_API:/tmp/
# on stage-api
mongorestore --uri="<stage StoreDoc URI>" --gzip --archive=/tmp/studio-stage.archive.gz --drop
```

### Phase 3 — DNS (stage first)
| Name | Type | Value |
|------|------|-------|
| `api-stage` | A | stage-api IP |
| `studio-stage` | A | stage-fe IP (`103.76.55.184`) |

Lower TTL to 300 before cutover. Do **not** move `api` / `studio` until phase 5.

### Phase 5 — cutover
1. Maintenance on Reg.ru API (no writes)
2. Final `mongodump` → `mongorestore` to **prod** StoreDoc
3. DNS: `api` → prod-api IP; `studio` → prod-fe IP; redirect `pnhdstudioapi.ru` → `api.pnhd.ru`
4. Smoke test + YooKassa webhooks
5. Keep Reg.ru read-only / off

## Database migrations

Schema/data changes go only through versioned files in `src/migrations/` (`001_*.ts`, `002_*.ts`, …). Applied ids are stored in Mongo collection `schema_migrations`.

Deploy API runs migrations automatically on the API VM after `compose up` (StoreDoc is not reachable from GitHub Actions):

```bash
docker compose exec -T api node dist/migrations/cli.js up
```

Locally (with `DBURL` in `.env`):

```bash
npm run migrate:status
npm run migrate:up
```

Forward-only (`up`). Do not put one-off data changes in `src/scripts/` for new work — add a migration instead.

## Object Storage — prints lifecycle

User print uploads go to prefix `prints/` (`YANDEX_S3_PRINTS_PREFIX`). In the Yandex Object Storage console, enable a **Lifecycle** rule on the bucket: delete objects under `prints/` older than **7 days**.

## Local image smoke test
```bash
docker build -t studio-api:local .
docker run --rm -p 8000:8000 --env-file .env studio-api:local
curl -s http://127.0.0.1:8000/health
```
