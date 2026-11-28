# Coinbook cloud deployment

Use Supabase Free for PostgreSQL, Auth and Storage, Render Free for the Python
API, and Cloudflare Workers Free for the public site. Render may take about a
minute to wake after inactivity.

## Supabase

1. Create a new Free project in Europe with the Data API disabled. Create a
   private bucket called `coinbook-media` with no public access policies.
2. Enable email sign-ups and confirmations in Auth. Configure a verified SMTP
   sender that can deliver to external addresses. Set the email OTP length to
   six digits and the expiry to ten minutes. Put `{{ .Token }}` in both the
   Magic Link and Confirm Signup templates and remove the sign-in links from
   those templates. Enable Auth IP forwarding under Rate Limits.
3. Set `COINBOOK_CLOUD_MODE=1`, `COINBOOK_SUPABASE_URL` to the project HTTPS
   URL, `COINBOOK_SUPABASE_SECRET_KEY` to an `sb_secret_` key, and
   `COINBOOK_DATABASE_URL` to the owner connection URI for the Supabase
   session pooler. Use TLS with certificate verification.
4. Run `python configure_cloud_database.py` with the declared Python
   dependencies installed. Save the generated password you supply for
   `coinbook_app` in the deployment secret manager. Use the restricted
   `coinbook_app.<project-ref>` pooler login for Render and retain the owner
   connection for migrations.

## Data cutover

1. Pause writes to the local application. Run `python backup_coinbook.py
   sqlite` and verify the backup. Extract the media archive and set
   `COINBOOK_SOURCE_DB` and `COINBOOK_SOURCE_MEDIA` to the copied database
   and extracted media directory.
2. Run `python migrate_sqlite_to_postgres.py` to review counts. Run it again
   with `--apply` against the prepared, empty Supabase project using the owner
   connection. The import preserves IDs and verifies row counts and media
   checksums. Users reclaim their existing accounts on their first verified
   email-code sign-in.
3. Keep the verified local backup. If reverting after the public site accepts
   writes, pause those writes and reconcile the Supabase changes first.

## Deploy and verify

1. Create the Render service from `render.yaml` and enter the restricted
   database URI, Supabase URL and Supabase secret key as its environment
   variables. Generate a shared origin secret of at least 32 characters and
   store it as `COINBOOK_EDGE_SECRET` on Render and Cloudflare. Confirm the
   Render service returns HTTP 200 from `/health`. Render should use a clean
   code-only deployment source. The Git history includes a database dump.
2. Run `node cloudflare/build.mjs` to stage the public files, then run
   `npx wrangler@4 deploy --config cloudflare/wrangler.jsonc` from an
   authenticated Cloudflare account on Workers Free. Configure
   `COINBOOK_API_ORIGIN` with the HTTPS Render origin and
   `COINBOOK_EDGE_SECRET` with the shared secret through Worker settings.
   Use the resulting `workers.dev` address as the Supabase Auth Site URL.
3. Test sign-in from an external email address, returning-account ownership,
   sign-out, wrong and reused codes, and access to private images and
   messages. Record the site URL and verify that the direct Render URL refuses
   application requests that lack the shared secret.
