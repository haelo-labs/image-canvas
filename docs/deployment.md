# Operating Image Canvas

The repository is the source of truth. The same React, Canvas and Three.js editor runs locally, on an HTTPS static host and in the Sites build. A fresh editor page starts with no document and no Google connection. **Try sample** opens the bundled *Shanghai Crossing* project with 14 layers and a hand-prepared spatial layout. Export a layered ZIP to continue editing later. Refreshing the same tab can restore the last local save.

## Local development and self-hosting

Use Node.js 22.18+ and npm. Run these commands from the repository root.

```sh
npm ci
npm test
npm run build
npm run preview
```

- **Development** — `npm run dev` uses the visitor key flow. A local environment file alone cannot turn on a server key.
- **Private loopback mode** — Set `GEMINI_API_KEY` in the ignored `.env.local` file or process environment and start `npm run dev:local`. This explicitly enables the Node transport in `server/gemini.ts`. It accepts same-origin JSON POSTs on loopback and checks the host, origin and peer. Stop the process to turn this mode off. Keep it private. Avoid tunnels, shared computers and port forwarding. Never use a `VITE_` prefix for secrets.
- **Static deployment** — Serve only the contents of `dist/` over HTTPS. No backend, Sites SDK or environment key is needed for editing or Google access. Keep the script and connection restrictions in [server/site.ts](../server/site.ts) as response headers on your host. Use a short cache policy for HTML and immutable caching for hashed assets. Update the canonical and card URLs in `index.html` for another domain. The static build has no reporting service.
- **Portable** — `npm run portable` creates `offline/index.html`. Use a current browser. AI requires a secure web origin. File mode supports local editing, the example and local exports.

## Request and data flow

In private loopback mode, [360° meshes in Spatial edit](../scripts/photo360/README.md) use a separate disk cache for photos, Gemini predictions and GLB files outside the repository. **Start fresh** only clears the editor project and browser recovery. The server checks the photo digest before opening a scene. Cached viewing and local rebuilds make no Google requests. Private Spatial edit uses the configured server key and shows the build choices inline. Starting an uncached build or clicking **Done & render** sends billable requests immediately, without a key or confirmation dialog. Public builds retain the visitor key flow.

| Destination | Data and lifetime |
| --- | --- |
| Browser | The browser keeps an encrypted recovery copy of the source file, working layers, masks, draft, references and recent history. The Google API key and 3D analysis stay in memory. Save exports explicitly. A ZIP can contain the artwork, layer names, placements and editable effects. |
| Google | Connect performs two [model metadata lookups](https://aistudio.google.com/api-reference/models/get-model). AI submissions send the necessary rendered images, references, guides, prompts, recent notes and structured layer or scene details. See [what gets sent](guide.md#what-gets-sent). [Google's usage policies](https://aistudio.google.com/docs/usage-policies) describe 55 days of abuse-monitoring retention for prompts, context and responses. Avoid sensitive material. |
| Sites Worker | Serves compiled resources, an owner report and optional aggregate metrics. No photo upload route, AI proxy, private file URLs, object bucket, user projects, third-party scripts or Google key. Individual Google requests never traverse the Worker. |
| Sites database | Native SQL binding `DB` holds daily totals and expiring write guards. No photo, prompt, key, email, raw address or individual event history is part of the schema. See [measurement](#measurement). |

The original local server had no durable storage. Its Google request builder and response validator now live in [server/google.ts](../server/google.ts) with image checks in [server/images.ts](../server/images.ts). Both transports use the same fixed tasks, models, constrained schemas and sanitized error messages. The private development transport still supports multipart layers. Browsers unpack Google's JSON directly. The hosted backend accepts only strictly validated anonymous counts when enabled and serves reports after authorization. It cannot issue a Google request on someone else's behalf.

### Local refresh recovery

The [recovery store](../src/document/recovery.ts) uses AES-GCM with a fresh random IV per record. IndexedDB holds encrypted assets and a snapshot. The current tab’s session storage holds a random project identifier and encryption key, a pending-save flag and a reconnect flag. The Google credential is excluded. [Snapshot encoding](../src/document/snapshot.ts) shares unchanged artwork across edits and retains up to 20 steps each way. A single recovery asset is limited to 100 MiB.

Start fresh revokes the tab handle immediately and deletes that project’s records. A successful replacement also removes the old project. Only a reload attempts recovery. Later visits clean up encrypted records inactive for 24 hours. Browser session restore and storage eviction can affect availability. The encryption protects leftover records when the tab secret is gone. Code with access to the open tab can still read its project. Export a layered ZIP for long-term storage.

### Google connection and safeguards

Use a [Gemini authorization key](https://aistudio.google.com/docs/api-key) from Google AI Studio restricted to the Gemini API on a [paid Developer API project](https://aistudio.google.com/docs/billing#setup-billing). Google may bind that key to a service account. The editor accepts the key string only. It has no Vertex AI, OAuth, service-account JSON or application-default credential flow. [Gemini 4 Neon](https://aistudio.google.com/docs/models/gemini-4-neon) handles planning, spatial analysis and spatial edit instructions. [Nano Banana 3](https://aistudio.google.com/docs/models/gemini-nano-banana-3) handles images, depth, layers, masks, transparency, SVG, rendering, relighting and upscaling. The model IDs are `gemini-4-neon` and `gemini-nano-banana-3`. Both metadata checks must succeed. Billing, quota, regional and operation-specific access still apply at generation time.

The masked input is cleared on submission. [The browser transport](../src/ai/connection.ts) holds the key in a page-local closure. It uses only an `x-goog-api-key` header over HTTPS to `generativelanguage.googleapis.com/v1beta/models/` with the fixed model IDs and the optional `:generateContent` suffix. Fetch omits cookies and referrers, disallows redirects and bypasses the HTTP cache. Disconnect, replacement and page exit discard the app's reference and abort outstanding work. There is no shared key fallback. The Site never receives this header from the application.

A key entered into a web page is accessible to code running in that page. A compromised deployment, device, extension, password manager or a saved network trace could expose it. JavaScript cannot guarantee physical memory erasure. Recommend a dedicated restricted key, small project quotas and revocation on suspicion of exposure. Google's [key guidance](https://aistudio.google.com/docs/api-key) warns against exposing application keys in clients. Never embed one. Review the [Google API terms](https://developers.google.com/terms), [Gemini terms](https://aistudio.google.com/docs/terms) and [Sites terms](https://openai.com/policies/chatgpt-sites-terms/) before public availability. Technical success does not establish approval for a third-party BYOK service. Check the professional-use, age, audience, region and paid-service restrictions, including the EEA, UK and Switzerland. An eligibility notice alone may be insufficient for an unrestricted audience.

Sites sees normal HTTP requests, including incoming URLs, headers and network metadata. Treat [operational logging](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) and platform access records separately from product counters. Host retention and all infrastructure logging cannot be verified from app code. Keep secrets out of URLs, issue reports and request captures. The editor never needs an analytics or crash-reporting SDK.

### Limits and billing

- The Node-only server buffers responses that can exceed the underlying [Worker memory limit](https://developers.cloudflare.com/workers/platform/limits/) of 128 MB per isolate. Additional Sites deadlines are unspecified. Direct Google requests avoid a second copy, upload, compute and timeout boundary at Sites.
- Inputs are checked for supported operations, shapes, resolution, prompt length, image count, encoded size and image header dimensions. At most 14 inputs, 20,000,000 bytes including encoded JSON, 8,192 px per side, 25 MP per working image and 48 MP in aggregate. The original source may be larger. A local working copy is used. Google response ceilings are 94 MiB for normal operations, 230 MiB for upscale and about 292 MiB for layers. Parsing, canvas copies, history and GPU textures can require substantially more memory. Prefer desktop browsers for large images and WebGL 2 for Spatial edit.
- The editor runs one active job at a time. The transport allows 30 starts per minute per page. The optional Node server enforces one active job and 30 starts per minute across that local server. A new scene starts two requests in parallel. Client limits prevent mistakes, and Google enforces project quotas. Browser use cannot spend a site-wide Google budget.
- Model validation has a 15 s deadline. A normal call has a 10 min deadline, scene analysis 90 s, optional depth 60 s and spatial planning 45 s. With the corresponding visual check enabled, scene analysis gets 240 s and spatial planning gets 90 s. The optional layout comparison gets 120 s and the output review gets 90 s. Each check adds a paid analysis. A usable layout can survive a failed depth request. **Stop** cancels locally. Google can still charge for dispatched work. Each manual retry can incur a new charge. **Apply locally** and **Save ZIP** reuse a held result.
- Moving, resizing, reordering, collapsing, navigation, sample exploration and local exports use zero Google requests. Deselecting a changed layer offers AI relighting. It only runs after confirmation. An unchanged scene reuses its analysis in this session. Connecting during an action opens its price confirmation on **Done**. A prompt submitted with a connected key can spend planning tokens before a multi-layer confirmation. A changed document can need a new analysis. AI relighting, decomposition, new analysis, spatial rendering and upscale present explicit confirmation.
- [Standard image prices](https://aistudio.google.com/docs/pricing#gemini-nano-banana-3) checked 13 December 2026 were approximately USD 0.034 / 0.050 / 0.113 / 0.340 per 1K / 2K / 4K / 8K output. Three to six 1K layers are roughly $0.10–0.20. A new analysis adds a 1K depth image to [Neon planning](https://aistudio.google.com/docs/pricing#gemini-4-neon), listed at $3 per million input tokens and $15 per million output tokens. An 8K upscale can need a 2K intermediate. Estimates exclude other inputs, reasoning, regional differences and taxes. Only the visitor's Google project can report actual charges.

## Releasing a Sites update

The deployment is a single Sites Worker with its native D1 binding. No separate Cloudflare account, external analytics service or alternative deployment is required. Retain the same Site and database on updates.

1. In the Sites integration open the existing **Image Canvas** project, verify the current version and audience, and request a short-lived source write credential. Open the **Sites distribution checkout** in a clean, separate temporary directory using the Sites source helper. The checkout already contains its project manifest. Keep the opening result for the packaging step. Never run the helper against the application repository.
2. Keep `DASHBOARD_OWNER_EMAIL` in **Sites runtime secrets**, matching the owner's verified ChatGPT email. No production Google credentials are required. Leave `METRICS` unset for private testing. The build supplies the `DB` binding and migrations. Retain existing migrations unchanged and append new numbered SQL files to `drizzle/`. Use backward-compatible migrations. A migration can succeed before a Worker rollout fails.
3. From the canonical application repository, set `SITES_CHECKOUT` to that separate checkout's absolute path. Run the following in a clean development environment.

```sh
npm ci
npm test
npm run portable
npm run build:sites -- "$SITES_CHECKOUT"
git -C "$SITES_CHECKOUT" status --short
```

4. [The packager](../scripts/sites.mjs) builds the standard editor, creates an ESM Worker in the checkout, and verifies all editor resources byte-for-byte, header rules, disabled metrics, denied reports, missing development routes and common credential patterns. It packages the Vite asset list, the existing share image, HTML, Worker, SQL, MIT license and Sites metadata. Review the checkout before saving. Keep the application repository, photos, test data, environment files, logs, launch media and secrets out of it.
5. Package that checkout through the Sites source helper with its opening result, an absolute archive path outside the checkout and no additional build commands. Pass the returned project, revision and matching archive directly to the Sites private save-and-deploy operation while owner-only. Keep the archive unchanged until saved. The helper versions **only the separate distribution checkout**. An update to the canonical GitHub repository requires its own approval.
6. Verify deployment success, version, audience, binding, migrations and runtime secrets. Open the editor in an owner browser. Recheck the negative access cases and run the [release checks](#release-checks) below. If reverting, restore a known-good version on the same Site after checking schema compatibility. Avoid deleting or recreating the database.

After an explicitly approved audience change, preserve the current audience on updates using the normal Sites deployment operation. Keep anonymous viewing separate from editing permissions. A separate public repository push is never necessary to operate the Site.

## Measurement

**Traffic** — In [ChatGPT Sites](https://chatgpt.com/sites), choose **Image Canvas → More actions → Analytics**. Use [native analytics](https://learn.chatgpt.com/docs/sites/managing-a-site) for unique visitors, page views and available time ranges. Native traffic may include preview activity. The app cannot query reliable native visitor counts or identify unique feature users. Do not add daily uniques together to infer monthly uniques.

**Product report** — Open `/admin` on the Site and use the owning ChatGPT account. The server requires both a [Sites-authenticated identity](https://learn.chatgpt.com/docs/sites/data-and-connections) and a matching owner email. A missing owner secret fails closed. The page is server-rendered, private and uncached. There is no separate report API. Service access supplies no owner identity. Never expose this backend on a host that lets clients supply trusted identity headers.

**Collection** — Private previews, local builds and automated tests are excluded. For the production domain only, enable `METRICS=on` as a Sites runtime setting and redeploy after privacy review. Remove the flag and redeploy to stop writes. Signed-in owner pages omit the opt-in marker. The collector only accepts same-origin production requests. The browser respects DNT and GPC. **Help → Privacy and billing → Stop metrics for this page** stops further app submissions for that page. These controls do not govern native host analytics. Before enabling, review [audience-measurement consent conditions](https://www.cnil.fr/fr/cookies-solutions-pour-les-outils-de-mesure-daudience), disclosure, retention, host data practices and regional requirements. Where consent is needed, keep collection disabled until it can start after affirmative consent.

| Reading | Definition |
| --- | --- |
| Dates | Today, last 7 and last 30 include today in UTC. All time groups active months. Bars show sample opens, imports, first successful AI operations and exports. |
| Source | One category per measured page load. Allowlisted `utm_source=x`, `twitter` or `github` takes precedence. Otherwise recognize X, Twitter, t.co and GitHub referring hosts. Other referrals are grouped. An absent referrer counts as direct or unknown. Raw URLs and arbitrary campaigns never enter the product database. |
| Exploration and activation | Successful sample opens, supported file imports, opening Spatial edit or the exploded view, settings opens, Connect attempts, successful or failed validation and first successful AI operation per page. An export counts when the app initiates a download. The browser cannot confirm a file reached disk. |
| AI operations | One outcome per logical generation, edit, decomposition, spatial analysis, spatial render, relight or upscale. Decomposition requests count an existing-image split reaching the layer flow, including a cancelled confirmation. Generating new layers from scratch counts as generation. Applying a held result adds no new AI success. A manual retry is a new attempt. |
| Google requests | Each generation POST attempt has a separate outcome. A layout and depth call can yield two requests and one scene. Validation is separate. A returned image can still fail local document validation. |
| Reliability | Success and failure percentages use all outcomes for the category as denominator. Timeouts count as failures. Cancellations are separate. Reported median and P95 use upper bounds of successful duration buckets, from 1 second to over 900 seconds. Job time includes client work and can include waiting at a layer confirmation. Errors use fixed categories, including credentials, model, quota and billing. |
| Ratios | Attempts / settings opens and successful connections / attempts compare event totals. Repeated actions, blocked metrics, reloads and retries affect ratios. These figures cannot identify individuals, measure exact abandonment or verify bills. |

The browser reports outcomes because Google calls go directly to Google. A failed metrics request cannot block editing. The editor uses a best-effort sequential queue, a four-second deadline and no persistent tracking cookie, fingerprint or retry. Limits and opt-outs can undercount. Determined clients can fabricate eligible events, so treat totals as estimates.

The database keeps UTC day, allowlisted name, result, duration bucket and total until an operator applies a retention policy. The write guard stores a SHA-256 digest of a random per-page capability, the last accepted sequence and an expiry. A transaction suppresses duplicate or stale sequences. A grant expires after six hours or 512 sequence positions. Expired rows are removed on the next grant request. Bodies are limited to 256 bytes. Per Worker isolate the default limits are 16 concurrent writes and 12 grants or 100 events per minute per salted address bucket. The minute salt and buckets live only in memory. Missing addresses share a bucket. Local rate limits cannot prevent distributed abuse. Review native usage and set workspace spend limits before inviting traffic.

## Hosting budget

[Published Sites rates](https://learn.chatgpt.com/docs/sites/usage-and-cost) checked 13 December 2026 describe free hosting through 31 January 2027 and planned usage charges from 1 February. Budget 25 credits per month for a Site with a database, 25 for a custom domain, 15 per 100,000 HTTP requests including assets and event submissions, plus 150 per GiB-month of database storage. At 100,000 requests and 0.01 GiB this is about 66.5 credits per month before plan allowances. Check actual workspace terms, overage settings, registrar fees and traffic separately. No independent storage or analytics subscription is required.

## Release checks

1. Run the commands above, `npm audit` and `git diff --check`. Inspect the production output against any local secret values without printing them. Never put API keys in test fixtures. `npm test` exercises both request transports, independent connection state, sanitization, deadlines, duplicate rejection, local SQLite persistence, reporting, authorization and collector failure.
2. Run `npm run dev` and use `/tests/browser.html?large` for real browser image and ZIP checks. `/tests/workflow.html?byok` simulates model metadata, generation, decomposition and relighting. Enter the test string `simulated-key-for-ui-checks` only on this fixture. Move a sample layer and deselect it. Verify **Connect** → **Done** opens the relight estimate, cancellation keeps the new position and approval sends one simulated render. Check that refresh restores the image and draft, leaves the key field empty and makes no AI calls. Confirm Start fresh clears the project and connection across another reload. Use `?byok&no-storage` to test the fallback warning. Use `/tests/workflow.html` without the query for simulated scene reconstruction and rendering. Test pages are absent from production.
3. On the private Site confirm signed-out visitors encounter the gate. Check an authenticated owner's editor and report. Verify a non-owner cannot obtain statistics. Exercise the sample, 3D controls, repositioning, imports and exports. Recheck the database after an update. Use local fixtures for analytics tests to keep production clean.
4. With an explicitly authorized test project, verify both model lookups and a bounded real generation. Check actual Google invoices and the deployed origin's CORS and key restrictions. Verify that no AI or photo data goes to the Site. Avoid retaining traces containing headers, image bytes or prompts.
5. For `imagecanvas.app`, copy only current records from Sites → Domains. Add verification TXT records first. Recheck for extra certificate validation instructions. Replace conflicting apex address records only at the planned cutover. Preserve mail, other TXT records and subdomains. Refresh the domain status, verify external resolution and a valid HTTPS certificate, then recheck the owner gate.
6. Keep the Site owner-only until explicit launch approval. After approval, enable anonymous public viewing with no sign-in requirement on the editor. Verify in a clean signed-out browser that the editor opens, `/admin` refuses access, the owner can still sign in, the sample and exports work, and the Open Graph and X image at `/preview.jpg` loads. Check actual traffic and the first real aggregate after any separately approved metrics activation.

## Private deployment verification · 13 December 2026

The table records the initial deployment. The [V3 checks](spatial-v3.md#reproduce-the-checks) cover the updated editor.

| Scope | Result |
| --- | --- |
| Repository | 173 Node tests and 82 large-image browser checks passed. Type checking, Vite, Sites and portable builds passed. The dependency audit reported zero known vulnerabilities. The local developer key was absent from the source and build files checked. |
| Live Site | Owner-only access policy confirmed. The anonymous editor and report returned the platform sign-in gate. Sites service access returned the editor, all 19 assets matched the build, and the report denied service access with HTTP 403. The host added an inline script to the HTML. The app’s script policy remains same-origin only. The development endpoint and test pages were unavailable. Both hosted SQL tables existed and were empty. |
| Browser | The test browser had no signed-in owner session. An isolated local replay served the retrieved private assets. Browser checks across replay and development covered JPEG import, simulated file drop, Last Light, pan and zoom, layer selection, positioning, resizing, expansion and collapse, 3D navigation, subject movement, reframing and PNG download. Large-image tests included a 24 MP photo, SVG and archive round trips. |
| Google | Credential-free CORS preflight succeeded. Controlled responses exercised validation, invalid keys, isolated connections, disconnect, reload, editing, generation, decomposition, scene analysis, spatial rendering, quota, billing, unavailable models, timeouts and cancellation. No live key validation or billable generation was run for this deployment. |
| Analytics | Browser event helpers were exercised against the collector and real local SQLite through a D1-compatible test adapter. Counts, failed operations, percentiles, date filters, authorization, duplicate suppression, database reopen, write limits and dropped events passed. No test events were sent to hosted storage. |
| Remaining | Verify owner login and reporting in a signed-in browser, a small authorized Google test, retention of real counts across a hosted update, custom-domain TLS, mobile hardware, signed-out public access and external card previews. Public access and product collection remain separate release decisions. |
