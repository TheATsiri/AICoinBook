# Coinbook cloud deployment

Use a new Supabase Free project for PostgreSQL, Storage, and the
`coinbook-api` Edge Function. Deploy the web interface to Cloudflare Pages
Free. A Pages Function forwards same-origin API and private media requests to
Supabase. Coinbook's Python server remains available for local development and
database migration.

## Supabase

1. Create a new Free project in Europe with the Data API disabled. Create a
   private bucket called `coinbook-media` with no public access policies.
2. Leave the Supabase Auth email provider disabled. The Coinbook Edge Function
   accepts usernames and passwords and does not send verification emails.
3. Set `COINBOOK_CLOUD_MODE=1`, `COINBOOK_SUPABASE_URL` to the project HTTPS
   URL, `COINBOOK_SUPABASE_SECRET_KEY` to an `sb_secret_` key, and
   `COINBOOK_DATABASE_URL` to the owner connection URI for the Supabase
   session pooler. Use TLS with certificate verification.
4. Run `python configure_cloud_database.py` with the declared Python
   dependencies installed. Save the generated password you supply for
   `coinbook_app` in the secret manager. Use the restricted
   `coinbook_app.<project-ref>` transaction pooler login for the Edge Function
   and retain the owner connection for migrations. For an existing installation,
   apply `supabase/migrations/202611280001_username_password.sql` before
   deploying the Edge Function.

## Data cutover

1. Pause writes to the local application. Run `python backup_coinbook.py
   sqlite` and verify the backup. Extract the media archive and set
   `COINBOOK_SOURCE_DB` and `COINBOOK_SOURCE_MEDIA` to the copied database
   and extracted media directory.
2. Run `python migrate_sqlite_to_postgres.py` to review counts. Run it again
   with `--apply` against the prepared, empty Supabase project using the owner
   connection. The import preserves IDs and verifies row counts and media
   checksums. It preserves the original salted password hashes. Imported users
   can sign in with their original email and password or use the username shown
   in their profile after signing in.
3. Keep the verified local backup. If reverting after the public site accepts
   writes, pause those writes and reconcile the Supabase changes first.

## Deploy

1. Set `COINBOOK_DATABASE_URL` to the restricted transaction pooler URI and
   `COINBOOK_SUPABASE_SECRET_KEY` to the project's secret API key in Supabase
   Edge Function secrets. Set `COINBOOK_DB_CA_BASE64` to the Base64 encoding
   of the official database CA downloaded from the Supabase dashboard. Set
   `COINBOOK_EDGE_SECRET` to a generated shared value of at least 32 characters.
2. From the repository root, deploy `coinbook-api` with
   `npx supabase functions deploy coinbook-api --remote=PROJECT_REF --use-api --yes`.
   The function requires the shared secret and authenticates app sessions.
3. Run `node cloudflare/build.mjs` and create a free Cloudflare Pages project.
   Set `COINBOOK_FUNCTION_URL` in the production variables in
   `cloudflare/wrangler.toml` to
   `https://PROJECT_REF.supabase.co/functions/v1/coinbook-api`. Store
   `COINBOOK_EDGE_SECRET` as an encrypted secret in Pages project settings.
   From the `cloudflare` directory, deploy with
   `npx wrangler pages deploy public --project-name coinbook`. To upload
   through the dashboard instead, run `npx wrangler pages functions build
   cloudflare/functions --outdir TEMP_WORKER_DIR` from the repository root.
   Zip the contents of `cloudflare/public` together with the compiled
   `TEMP_WORKER_DIR/index.js` named `_worker.js` at the archive root.

## Verify

Test registration and sign-in with a username and password. Verify returning
account ownership, incorrect-password rejection, sign-out, and access to private
images and messages. Direct requests to the Edge Function without the shared
secret should receive HTTP 404.

## Monitor availability

After deploying the Pages Function, use `GET /api/health` for availability
checks. It returns HTTP 200 with `{"ok":true}` when the Pages proxy can
reach the Edge Function and the database passes its schema check. A failed
check returns HTTP 503 with `{"ok":false}`. Responses are uncached and the
probe requires no user session. The homepage and readiness probe can also
be checked together from the repository root.

```powershell
node cloudflare/check-health.mjs
```

Pass a preview URL as the first argument to check that deployment. The script
exits with a nonzero status if either check fails.

## English catalog

When Cloudflare Workers AI is bound as `COINBOOK_TRANSLATION`, Pages can
translate Greek catalog text from successful, authorized responses when a
signed-in user chooses English. The service uses the `@cf/meta/m2m100-1.2b`
model. Review the
[Workers AI free allocation](https://developers.cloudflare.com/workers-ai/platform/pricing/)
before enabling the binding on a different account.

The browser uses the original text if translation is unavailable. The application
serves accurate English translations for the reference catalog locally and keeps
original values for edits and API requests.
