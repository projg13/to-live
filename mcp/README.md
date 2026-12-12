# to_live MCP Server (Local stdio & Cloud Run HTTPS + OAuth 2.1)

Model Context Protocol server for `to_live` supporting both:
1. **Remote HTTPS (`StreamableHTTP` + OAuth 2.1 + PKCE)** on **Google Cloud Run** for **Gemini (`gemini.google.com` → Connected Apps → Custom apps)**, paired with `/api/state` auto-sync in the `to_live` PWA.
2. **Local `stdio`** for desktop MCP clients.

---

## Available Tools (49)

- **Reference (1)**: `list_anchors_and_slots`
- **Tasks (5)**: `list_tasks`, `get_task`, `create_task`, `update_task`, `delete_task`
- **Blocks (7)**: `list_blocks`, `get_block`, `create_block`, `update_block`, `upsert_block_entry`, `remove_block_entry`, `delete_block`
- **Routines (7)**: `list_routines`, `get_routine`, `create_routine`, `update_routine`, `set_routine_task_config`, `reorder_routine_tasks`, `delete_routine`
- **Schedule & Daily Execution (15)**: `get_schedule`, `list_schedule_overview`, `recalculate_schedule`, `commit_task`, `uncommit_task`, `go_to_pin`, `add_adhoc_task`, `create_adhoc_from_task`, `update_adhoc_task`, `remove_adhoc_task`, `mark_task_done`, `unmark_task_done`, `skip_task`, `confirm_anchor`, `trigger_recovery`
- **Kitchen, Recipes, Pantry Inventory & Shopping List (14)**: `list_eating_slots`, `manage_eating_slots`, `list_ingredients`, `upsert_ingredient`, `delete_ingredient`, `update_pantry_stock`, `list_recipes`, `upsert_recipe`, `delete_recipe`, `get_menu_plan`, `set_meal_slot`, `mark_meal_cooked`, `get_kitchen_overview`, `manage_shopping_list`

---

## 1. Deploy to Google Cloud Run (Recommended for Gemini)

Cloud Run containers are ephemeral and run in UTC by default, so configure persistent storage (`TO_LIVE_STATE_FILE` on a Cloud Storage volume mount **or** `TO_LIVE_GITHUB_*`), your local `TO_LIVE_TIMEZONE`, and strong random secrets.

### Required Environment Variables

| Variable | Purpose |
| --- | --- |
| `TO_LIVE_PUBLIC_URL` | Your Cloud Run HTTPS URL (e.g. `https://to-live-mcp-xxxxx.a.run.app`) |
| `TO_LIVE_AUTH_SECRET` | Random 32+ byte hex secret for stateless HMAC OAuth tokens/clients (`openssl rand -hex 32`) |
| `TO_LIVE_PASSCODE` | Secret passphrase entered on the browser OAuth consent screen when linking Gemini |
| `TO_LIVE_SYNC_TOKEN` | Bearer token used by the `to_live` PWA in **Settings → Cloud Sync** |
| `TO_LIVE_TIMEZONE` | IANA timezone for `get_schedule` / `mark_task_done` (e.g. `Asia/Kolkata`) |
| `TO_LIVE_ALLOWED_ORIGINS` | Comma-separated CORS origins for `/api/state` (defaults include `https://projg13.github.io`) |
| `TO_LIVE_STATE_FILE` | Path to persistent JSON file (e.g. `/data/state.json` on a mounted GCS bucket) |

> Instead of (or alongside) a GCS mount, you can configure `TO_LIVE_GITHUB_OWNER`, `TO_LIVE_GITHUB_REPO`, `TO_LIVE_GITHUB_TOKEN` (and optional `TO_LIVE_GITHUB_BRANCH`) so MCP and Cloud Sync read/write directly to your private GitHub state backup repo.

### Example Deploy Sequence (`gcloud` / Cloud Shell, \$0 Always Free Setup)

Using `us-central1` keeps **both** Cloud Run (Tier 1 compute) and the GCS state bucket (5 GB regional storage) inside Google Cloud's Always Free tier. Set a \$1 Billing Budget alert in GCP Console for safety, and save `AUTH_SECRET`, `PASSCODE`, and `SYNC_TOKEN` in a password manager.

1. Generate strong secrets (keep them out of git):
   ```bash
   export PROJECT_ID="your-gcp-project"
   export REGION="us-central1"
   export SERVICE="to-live-mcp"
   export AUTH_SECRET="$(openssl rand -hex 32)"
   export PASSCODE="choose-a-strong-passphrase"
   export SYNC_TOKEN="$(openssl rand -hex 32)"
   echo "Save SYNC_TOKEN for to_live Settings: ${SYNC_TOKEN}"
   ```
2. Create a private GCS bucket in `us-central1` for `/data/state.json` *(or skip this step and use `TO_LIVE_GITHUB_*` env vars instead)*:
   ```bash
   gcloud storage buckets create "gs://${PROJECT_ID}-to-live-state" --location="${REGION}"
   ```
3. Build & deploy from repo root (`Dockerfile`):
   ```bash
   gcloud run deploy "${SERVICE}" \
     --source . \
     --region "${REGION}" \
     --allow-unauthenticated \
     --min-instances 0 \
     --max-instances 1 \
     --add-volume "name=statevol,type=cloud-storage,bucket=${PROJECT_ID}-to-live-state,mount-options=uid=1000;gid=1000" \
     --add-volume-mount volume=statevol,mount-path=/data \
     --set-env-vars "TO_LIVE_STATE_FILE=/data/state.json,TO_LIVE_TIMEZONE=Asia/Kolkata,TO_LIVE_ALLOWED_ORIGINS=https://projg13.github.io,TO_LIVE_AUTH_SECRET=${AUTH_SECRET},TO_LIVE_PASSCODE=${PASSCODE},TO_LIVE_SYNC_TOKEN=${SYNC_TOKEN}"
   ```
4. Copy the service URL printed by Cloud Run and set `TO_LIVE_PUBLIC_URL` on the service so OAuth issuer/resource metadata match exactly:
   ```bash
   SERVICE_URL="$(gcloud run services describe "${SERVICE}" --region "${REGION}" --format 'value(status.url)')"
   gcloud run services update "${SERVICE}" --region "${REGION}" --update-env-vars "TO_LIVE_PUBLIC_URL=${SERVICE_URL}"
   echo "MCP URL for Gemini: ${SERVICE_URL}/mcp"
   echo "Sync URL for to_live: ${SERVICE_URL}"
   ```
5. **Stay under 0.5 GB Artifact Registry free tier:** After future redeploys, delete older container images in GCP Console → **Artifact Registry → `cloud-run-source-deploy`**, and reuse your original `AUTH_SECRET` so Gemini stays logged in.

---

## 2. Connect to Gemini (`Add a custom app`)

1. Open `gemini.google.com` → **Settings** → **Connected Apps** → **Add a custom app**.
2. Enter:
   - **MCP Server URL**: `https://<your-cloud-run-url>/mcp`
   - **Authentication**: **OAuth** (Dynamic Client Registration via RFC 7591 + PKCE is automatic; leave static Client ID/Secret empty unless your UI requires static credentials, in which case set `TO_LIVE_OAUTH_CLIENT_ID`, `TO_LIVE_OAUTH_CLIENT_SECRET`, and `TO_LIVE_OAUTH_REDIRECT_URIS` on Cloud Run).
3. When the consent window opens, enter your `TO_LIVE_PASSCODE` and click **Approve Access**.

---

## 3. Enable Auto-Sync in the `to_live` Web App

1. Open your `to_live` web app → **Manage** → **Settings** → **Cloud Sync (MCP & Gemini)**.
2. Enter your **Cloud Run Server URL** (`https://<your-cloud-run-url>`) and **Sync Token** (`TO_LIVE_SYNC_TOKEN`).
3. Click **Sync Now**. Once connected:
   - Edits in `to_live` automatically debounce-push to the server after ~1.5s.
   - Edits made through Gemini automatically pull into `to_live` on load, tab focus, or **Sync Now** (with conflict detection if both sides edited offline; secrets in `to-live-settings` are never uploaded).

---

## 4. Local `stdio` Mode (Desktop Clients)

```bash
npm run mcp
```

Or run the HTTP server locally for development (`HOST=127.0.0.1` by default):

```bash
TO_LIVE_STATE_FILE=/tmp/to-live-state.json \
TO_LIVE_AUTH_SECRET="$(openssl rand -hex 32)" \
TO_LIVE_PASSCODE=dev-pass \
TO_LIVE_SYNC_TOKEN=dev-sync \
npm run mcp:http
```

## Checks

```bash
npm run mcp:check
npm run test:mcp
```
