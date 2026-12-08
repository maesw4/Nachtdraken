# NACHTDRAKEN — Deploying the website on Vercel

Vercel hosts only the **static website** (`web/`, built with Vite). There is no server code on Vercel: all backend logic runs in Supabase (see `SUPABASE_SETUP.md`, which you complete first).

## 1. What gets deployed

`vercel.json` in the repository root tells Vercel to:

| Setting | Value | Why |
|---|---|---|
| Install | `npm ci --workspace web --include-workspace-root` | Installs only the website's packages, not the legacy `server/` (which contains a 100 MB embedded Postgres) |
| Build | `npm run build --workspace web` | `tsc -b && vite build` |
| Output | `web/dist` | |
| Rewrites | everything except `/assets/`, `/catalog/` and `favicon.svg` → `/index.html` | Single-page app: `/winkel`, `/bestelling/ND…` and `/beheer` work on reload and when opened from e-mail links |
| Headers | long cache for hashed `/assets/*`, 1 day for product photos, plus `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy` and `Permissions-Policy` | |

## 2. Import the project

1. Push the repository to GitHub. It is already at `github.com/maesw4/Nachtdraken`.
2. Vercel → **Add New → Project** → import the repository.
3. **Root Directory:** leave it as `./`, the repository root. Do **not** choose `web`: the install and build commands in `vercel.json` already point to it.
4. Framework preset: *Vite*. `vercel.json` overrides the commands, so leave them empty.

## 3. Environment variables (Vercel → Project → Settings → Environment Variables)

**Only these two**, for *Production* and *Preview*:

| Name | Value | Where to find it |
|---|---|---|
| `VITE_SUPABASE_URL` | `https://<project-ref>.supabase.co` | Supabase → Project Settings → API → Project URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…` (or the legacy *anon* key) | Supabase → Project Settings → API Keys → **Publishable key** |

Both values are **public by design**: they end up in the JavaScript every visitor downloads. The publishable key gives no more access than the RLS policies allow (see `BACKEND_ARCHITECTURE.md` §1).

**Never** add these to Vercel:

- `SUPABASE_SERVICE_ROLE_KEY` / secret key
- `MOLLIE_API_KEY`
- `RESEND_API_KEY`
- `CRON_SECRET`
- the database password

They belong in Supabase Edge Function secrets only (`SUPABASE_SETUP.md` step 8). A variable with a `VITE_` prefix is always visible to visitors, so never give a secret a `VITE_` name.

### Where each variable belongs

| Variable | Vercel | Supabase function secret | Supabase Vault | Local file |
|---|---|---|---|---|
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | ✅ | — | — | `web/.env.local` |
| `SITE_URL`, `ALLOWED_ORIGINS`, `MOLLIE_API_KEY`, `ALLOW_TEST_PAYMENTS`, `RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REPLY_TO` | ❌ | ✅ | — | `supabase/functions/.env` |
| `CRON_SECRET` | ❌ | ✅ | ✅ (`cron_secret`) | `supabase/functions/.env` |
| Project URL for cron | ❌ | — | ✅ (`project_url`) | — |
| `SUPABASE_URL`, `SUPABASE_DB_URL`, service role / secret keys | ❌ | set automatically by Supabase | — | — |
| Database password | ❌ | — | — | password manager only |

All local files above are git-ignored. Only the `.env.example` files, which have no values, are committed.

## 4. Deploy

Click **Deploy**, or push to `main`. Every push to `main` creates a production deployment, and every other branch or pull request creates a preview deployment.

## 5. Domain

1. Vercel → Project → **Domains** → add `www.jouwdomein.nl` and `jouwdomein.nl`, with a redirect to `www`.
2. Set the DNS records Vercel shows at your registrar.
3. Use the exact production URL in three places:
   - Supabase Auth → URL Configuration → **Site URL** and **Redirect URLs** (`https://www.jouwdomein.nl/**`)
   - Edge Function secret `SITE_URL`
   - Resend: the sending domain may be the same domain

   ```bash
   supabase secrets set SITE_URL=https://www.jouwdomein.nl --project-ref <project-ref>
   ```

## 6. Preview deployments

Preview URLs (`https://nachtdraken-git-<branch>-<team>.vercel.app`) are not allowed by default:

- **CORS:** add the preview origin to `ALLOWED_ORIGINS` (comma separated) and set it again with `supabase secrets set`. Otherwise the Edge Functions refuse the browser's requests.
- **Auth redirects:** add `https://nachtdraken-*-<team>.vercel.app/**` to the Supabase Redirect URLs.

Better: point previews at a separate **staging** Supabase project, with Mollie test keys or `ALLOW_TEST_PAYMENTS=true`, by giving the *Preview* environment in Vercel different `VITE_SUPABASE_*` values.

## 7. Test the build locally first

```bash
cp web/.env.example web/.env.local        # fill in the two public values
npm ci --workspace web --include-workspace-root
npm run build --workspace web
npx vite preview --config web/vite.config.ts web   # → http://localhost:4173
```

This is the same install and build that Vercel runs. It was checked from a clean copy of the repository (see `TESTING_REPORT.md`).

## 8. After deploying

- [ ] The home page loads products, and the browser console shows no CORS errors.
- [ ] Reloading `/winkel`, `/bestelling/<nummer>` and `/beheer` works (no Vercel 404).
- [ ] Sign up → the confirmation e-mail link opens `/account/verifieren` on the production domain.
- [ ] Forgotten password → the link opens `/wachtwoord-herstellen` → the new password works.
- [ ] Test order → Mollie test page → back on `/bestelling/…` with status *Nieuw*.
- [ ] Admin panel: upload a product photo → it appears on the product page right away.
- [ ] Browser DevTools → Sources: search for the first characters of your real secret values (Mollie `live_…`/`test_…` key, Resend `re_…` key, `sb_secret_…`, `CRON_SECRET`) → nothing found.

## 9. Rolling back and maintenance

- **Rollback:** Vercel → Deployments → pick an earlier deployment → *Promote to Production*. This takes seconds. Database changes are **not** rolled back with it.
- **Change the schema:** add a new migration (`supabase migration new <name>`), test it locally (`npm run test:supabase`), then push to `main`. The Supabase GitHub integration applies it. Never edit a migration that was already applied.
- **Change a function:** push to `main`. The Supabase GitHub integration redeploys the functions; `supabase functions deploy <name>` also works. This is independent of Vercel.
- **Rotate a key:** create the new key at the provider, run `supabase secrets set …`, then revoke the old key. No Vercel redeploy is needed for server secrets. For the publishable key: update it in Vercel and **redeploy**, because `VITE_` values are baked into the build.
