# PromptForge AI Studio

## Setup

1. Copy `.env.example` to `.env.local` and fill in the values.
   - Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
   - Set `NEXT_PUBLIC_SITE_URL` to the public app URL, for example `http://localhost:3000` or your production domain.
   - Add `SUPABASE_SERVICE_ROLE_KEY` to enable full account deletion and shared auth rate limits.
   - Add an AI writer key (`OLLAMA_API_KEY` or `OPENAI_API_KEY`) and a VideoGen key (`VIDEOGEN_API_KEY`) for storyboard frames and clips. Add `PEXELS_API_KEY` for Pexels stock photos and videos. See `.env.example` for all options.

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

## Plans and billing

Blueprint generation, key frame generation, and video clip generation have monthly limits per plan. Limits are in `src/lib/plans.ts` and in the `plan_limits` table from `supabase/schema.sql`:

- Free: 5 blueprint generations, 5 key frames, and 2 video clips each month.
- Pro ($12/month): 50 blueprint generations, 200 key frames, and 50 video clips each month.
- Studio ($29/month): 200 blueprint generations, 1000 key frames, and 200 video clips each month.

### Turn on live payments

1. Run the latest `supabase/schema.sql` (or the billing section) in the Supabase SQL Editor.
2. Set these project secrets in Freebuff (Settings -> Project settings -> Secrets), or in `.env.local` for local work:
   - `STRIPE_SECRET_KEY`: the live secret key (`sk_live_...`) from Stripe -> Developers -> API keys.
   - `SUPABASE_SERVICE_ROLE_KEY`: the Supabase service role key. The webhook needs it to save plans.
   - `STRIPE_WEBHOOK_SECRET`: the signing secret (`whsec_...`) from step 4.
   - `STRIPE_PRICE_PRO` and `STRIPE_PRICE_STUDIO` (optional): the live monthly price ids for Pro ($12) and Studio ($29). The defaults are already the live PromptForge prices in the Stripe account.
3. In Stripe -> Settings -> Billing -> Customer portal, turn on the billing portal once. Users change or cancel plans there.
4. In Stripe -> Developers -> Webhooks, add an endpoint for `https://<your-domain>/api/billing/webhook`. Select these events: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted`. Copy its signing secret into `STRIPE_WEBHOOK_SECRET`, then restart the app.
5. Open Account as a paid test user and check that the plan shows Pro or Studio, that Upgrade buttons are gone, and that Manage billing opens the portal.

### Test safely before going live

1. In Stripe, turn on Test mode. Copy the test secret key (`sk_test_...`).
2. Create test prices for Pro and Studio (or repeat step 2 with the test-mode price ids in `STRIPE_PRICE_PRO` and `STRIPE_PRICE_STUDIO`). Never mix live prices with a test key.
3. For local webhooks, run `stripe login` and then `stripe listen --forward-to localhost:3000/api/billing/webhook`. Put the `whsec_...` it prints into `STRIPE_WEBHOOK_SECRET`, and start the app.
4. Sign in as a new test user. Click Upgrade to Pro and pay with test card `4242 4242 4242 4242`, any future date, and any CVC.
5. Check the Supabase table `public.user_plans`: the row must show `plan = pro`, `subscription_status = active`, and a `stripe_customer_id`. Check that the Account page shows Pro and no Upgrade buttons.
6. Open Manage billing, cancel the test subscription, and check that the row returns to `plan = free`.
7. When the test run looks right, remove the test-mode secrets and set the live values from the steps above. Test-mode prices and live prices have different ids and keys.

Each single Generate button for a blueprint, key frame, or video clip shows how many monthly units are left. The count updates after each action. When only one unit is left, the button gets an amber note and an Upgrade link. At zero, the note turns red. Blocked actions and failures caused by the monthly limit show an Upgrade in Account link. All unit-spending buttons use one shared `GenerateButton` component, so the count text stays the same in every panel. The Account page shows a monthly usage summary with the used and left blueprint, frame, and clip units for the current plan, and the next reset date (the first day of next month, UTC). A project header shows the blueprint, key frame, and video clip units that project spent this month; this count comes from `public.project_usage_counters`, so run the latest `supabase/schema.sql` to turn it on. Deleting a project also deletes its rows from `public.project_usage_counters`. Users upgrade and manage their plan on the Account page. Stripe Checkout starts the subscription, and the webhook saves the plan in `public.user_plans`. Checkout is blocked while a paid plan or open subscription exists; plan changes and cancellations go through the Stripe billing portal. The webhook reads the plan from the subscription price, so a plan change in the portal updates the saved plan. Each blueprint generation, key frame, and video clip reserves one unit through `public.consume_usage()` before the provider is called, and gets it back through `public.refund_usage()` when the provider fails and nothing was made. Scene prompt rewrites and edits do not count toward the limit. Without `STRIPE_SECRET_KEY`, billing is off and the Account page says so; limits still apply to the Free plan. When a Generate all run has failed scenes, the page keeps that failure list in the browser, so a refresh shows the same Retry button for only those scenes. The list clears on Dismiss or on the next run.

## Continuity Director

Each new blueprint gets a continuity lock: a style phrase, location locks, and each on-screen character's appearance and wardrobe. The lock is added to that scene's image and video prompts, including rebuilt prompts and AI prompt variations. Open the **Continuity Director** tab in a project to edit locks, map characters to scenes, review conflict warnings, and apply the locks to every scene prompt. Older blueprints without a lock show a **Create continuity lock** button. Continuity data lives in the project blueprint, so version history and exports include it.

## Video clips

Storyboard Studio makes real image-to-video clips. Generate a key frame for a scene, then click **Generate clip**. The clip starts from that key frame and uses the scene's video prompt with its continuity lock, so locked characters, locations, and style stay the same. Clips are saved in the private `storyboard-clips` Storage bucket and shown in the scene card. AI clip generation runs as a background job: the page polls the job status, so a slow VideoGen request does not time out, and the job picks up again after a refresh. If generation fails or the job stops before it finishes, the reserved clip usage is given back. If the key frame or video prompt changes later, the scene card says the clip is out of date.

Key frames and clips use `VIDEOGEN_API_KEY`. VideoGen picks the video model for each clip. Clips are silent (`generateAudio: false`) to keep the cost low. Clip length follows the scene length, rounded to a whole second and kept between 2 and 15 seconds. Before you make a clip, pick a quality tier in the scene card (`Low`, `Standard`, `High`, or `Max`) and see the estimated VideoGen credits. The estimate uses the VideoGen credit rate card: 5, 10, 50, and 100 credits per second for Low, Standard, High, and Max. Each clip uses one video clip from your plan. The scene card shows the stored resolution after the clip is saved. Set the server default quality tier with `VIDEOGEN_IMAGE_QUALITY` or `VIDEOGEN_VIDEO_QUALITY` (`LOW`, `STANDARD`, `HIGH`, or `MAX`; default `STANDARD`).

Storyboard Studio also has **Generate all frames** and **Generate all clips**. Each action opens a plan preview before it starts. The preview lists how many scenes will run, how many existing frames or clips will be replaced, which scenes are skipped and why, and how many monthly plan units are left. For clips, it also shows the VideoGen credit estimate and lets you pick the clip quality. If your plan covers fewer items than the run needs, the preview says how many will run and that the run stops at the limit. The run works on one item at a time and shows a progress bar with a **Stop** button. Stop takes effect after the current key frame or clip finishes. If one frame or clip fails, the run keeps going with the next scene. After the run, a banner lists the failed scenes and their errors, with a **Retry** button that runs only the failed items again. A bulk key frame run saves its pending scenes in the browser, so a page refresh resumes the remaining scenes. A run older than 10 minutes is not resumed, so a stale tab does not spend units later. If a frame is still being made when the page refreshes, the resumed request waits for that same frame, so the scene spends only one key frame. Only one tab at a time can run a bulk key frame run for a project. A second tab shows a message and does not start the run. Short provider failures (rate limits, server errors, and network blips) are retried up to 3 times with a short wait before a scene is marked failed. The server still checks the monthly limit for each item. Use **Download all frames** or **Download all clips** to save all saved key frames or all saved video clips for the project as one ZIP file, named by scene number and title.

## Stock photos and videos

Add `PEXELS_API_KEY` to turn on the **📷 Stock photo** and **🎞 Stock video** buttons in Storyboard. Without the key, those buttons stay hidden and the Storyboard tab says that stock photos and videos are not set up yet. Stock photos use the scene image prompt as a Pexels search query and become that scene's key frame. Stock videos use the scene video prompt as a Pexels search query and become that scene's clip. Stock media does not use the continuity lock, because Pexels needs short keywords. Every stock frame and clip shows its Pexels credit line. Pexels stock counts toward the same monthly key frame and video clip limits as AI generations. Run the latest `supabase/schema.sql` to add the `project_clips` and `clip_jobs` tables, the `storyboard-clips` bucket, the credit columns, and the clip usage limit.

## Tests

Run these from the project root after `npm install`:

- `npx tsc --noEmit` — typecheck.
- `npm run test:unit` — unit tests. No network or keys needed.
- `npm run build` — production build.
- `npm run test:api` — API tests against the real Supabase project. This builds first and needs the Supabase env vars and confirm email off. Set `SUPABASE_SERVICE_ROLE_KEY` to also run the auth-user deletion check; without it, that check is skipped.
- `npm test` — unit tests, then API tests.
