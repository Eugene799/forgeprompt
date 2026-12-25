# PromptForge AI Studio

## Setup

1. Copy `.env.example` to `.env.local` and fill in the values.
   - Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
   - Set `NEXT_PUBLIC_SITE_URL` to the public app URL, for example `http://localhost:3000` or your production domain.
   - Add `SUPABASE_SERVICE_ROLE_KEY` to enable full account deletion and shared auth rate limits.
   - Add an AI writer key (`OLLAMA_API_KEY` or `OPENAI_API_KEY`) and an image key (`CLOUDFLARE_API_TOKEN` or `WAVESPEED_API_KEY`) for storyboard frames. See `.env.example` for all options.

2. Run `supabase/schema.sql` once in the Supabase SQL Editor. It creates the tables, policies, storage bucket, and rate-limit function.

3. In Supabase Auth settings:
   - Keep Email sign-in on and set the minimum password length to 8.
   - Confirm email is optional. Turn it off if you want `npm run test:api` to pass.
   - Set the Site URL to the public app URL.
   - Add the app callback URL to Redirect URLs: `http://localhost:3000/auth/callback` for local work and `https://<your-domain>/auth/callback` for production.

4. Google sign-in:
   - In Supabase Auth -> Providers -> Google, enable Google and paste the Google OAuth client ID and secret.
   - In the Google Cloud OAuth 2.0 client, add this Authorized redirect URI:
     `https://<project-ref>.supabase.co/auth/v1/callback`
   - This project uses `https://ifnvecjydqskcibzwckh.supabase.co/auth/v1/callback`.
   - Keep the Google client ID and secret in Supabase. The app env vars do not need them.

5. Start the app with `npm run dev`.

## Tests

Run these from the project root after `npm install`:

- `npx tsc --noEmit` — typecheck.
- `npm run test:unit` — unit tests. No network or keys needed.
- `npm run build` — production build.
- `npm run test:api` — API tests against the real Supabase project. This builds first and needs the Supabase env vars and confirm email off. Set `SUPABASE_SERVICE_ROLE_KEY` to also run the auth-user deletion check; without it, that check is skipped.
- `npm test` — unit tests, then API tests.
