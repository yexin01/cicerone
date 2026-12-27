# Cicerone

**Plan a trip you can actually take.** Cicerone drafts your days with AI and then checks the draft
against the real world: each stop is looked up on the map, opening hours and travel times shape the
schedule, and whatever could not be confirmed says so.

[**Open the app**](https://cicerone.vercel.app) · [Run it without any key](#try-it-without-any-key) · [Deploy your own](#deploy)

[![CI](https://github.com/yexin01/cicerone/actions/workflows/ci.yml/badge.svg)](https://github.com/yexin01/cicerone/actions/workflows/ci.yml)

![A two-day plan for Florence: the days and their stops on the left, numbered on the map](docs/screenshots/trip.webp)

## Ask for a change, see it before it happens

Say what is wrong with a day in your own words. The assistant proposes the change with the new
times; nothing moves until you apply it, and one click undoes it.

![One message to the assistant, the proposed schedule, and the plan after applying it](docs/screenshots/assistant.gif)

## Why you can trust the plan

- **Real places.** Stops are matched against map data. One that cannot be confirmed says so.
- **Honest checks.** The health panel lists what was checked and what nobody knows, such as
  unpublished opening hours, instead of guessing.
- **You stay in charge.** Move, lock, rate or remove any stop; changes by the assistant are
  proposals.
- **No account needed.** Trips stay in your browser unless you sign in. Open map data by default,
  Google Maps if you bring keys.

| Every stop checked, gaps listed                                                       | What the days will cost                                                                                                        |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| ![Health panel: 12 of 12 stops matched to a real place](docs/screenshots/health.webp) | ![Budget panel: cost by day and by kind](docs/screenshots/budget.webp)                                                         |
| **Places near your plan**                                                             | **Ready to use on the day**                                                                                                    |
| ![Explore panel: cafés around the first day](docs/screenshots/explore.webp)           | <img src="docs/screenshots/phone-today.webp" width="220" alt="Today on a phone: what is on now, the time left and directions"> |

## What it does

- **Plans a trip** from where, when, who, pace, budget and what you care about. You watch it outline
  the days and fill them. Stops are matched to real places, opening hours and travel times are
  applied, and each stop can say why it is there.
- **Lets you change it**: drag stops between days, lock the ones that must stay, rate them, put a
  day in the best order, re-plan a day or the whole trip. Changes to the plan can be undone until
  the page is reloaded.
- **Takes requests in plain words.** The assistant proposes typed changes that you preview, apply
  or discard. Where live web search is configured, its answers carry their sources.
- **Shows it on a map** beside the plan, with travel between stops and places to explore nearby or
  along the route.
- **Checks the plan**: a health score that says which checks ran, warnings with one-tap fixes, a
  budget by day and by kind (in your home currency too, if your profile names one), and
  alternatives for any stop.
- **Briefs you**: money and a converter, plugs, emergency number, holidays on your dates, weather,
  entry rules to confirm with official sources, and a packing list. With the AI model also tipping
  and phrases; with a web search or Ticketmaster key, events.
- **Goes with you**: a checklist before you leave, a recap when you are back, and during the trip a
  Today page with what is now and next, when to leave, directions, done and skipped, spending,
  re-timing when you run late and places near you. After one visit the app and your saved trips open
  offline (this, location and installing need HTTPS or `localhost`).
- **Brings things in**: a link (a blog, a video), a screenshot, your own notes, a Google Takeout,
  KML or GPX file, or a booking confirmation, also as a PDF. You review what was found before
  anything is saved.
- **Learns your tastes**: likes, removals, locks and saves adjust them as you go (you can switch
  this off), and facts to remember need your yes. The profile shows what the planner is told, and
  you can export it or delete everything it holds. Trips are deleted in "My trips".
- **Shares and exports**: a link that needs no account, choosing what private detail it carries
  (none by default), calendar, Google Maps day links, GPX, KML, GeoJSON, Markdown, a backup file
  and a printable day-by-day sheet.
- **Syncs, if you want accounts**: trips and your profile across devices with Supabase, and short
  share links you can turn off.

Without accounts, trips and your profile are stored only in your browser. Requests still send what
they need (the trip, your preferences, your messages) to the server and the AI model.

## Try it without any key

```bash
npm ci
CICERONE_MOCK=1 npm run dev
```

Demo mode uses made-up places, routes and weather and a scripted assistant. No place, route, weather
or AI service is called. The map background still comes from OpenStreetMap's tile servers, which see
your IP address and the area you view. Node 22.19 or later is required.

## Run it with real data

```bash
cp .env.example .env.local   # every variable is optional and explained there
npm run dev                  # development, or:
npm run build && npm start   # production server on PORT (default 3000)
```

The one key that matters is `GEMINI_API_KEY`. What else you set decides where the data comes from:

| Set                                                | Places, routes, weather                                                                                                                      | Map                 |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `CICERONE_MOCK=1`                                  | made up (demo)                                                                                                                               | OpenStreetMap tiles |
| Gemini key only                                    | OpenStreetMap (Nominatim, Photon), OSRM or Valhalla, Open-Meteo                                                                              | OpenStreetMap       |
| + both Google Maps keys (EEA billing, the default) | Google under the European terms; opening hours and destination suggestions still from OpenStreetMap; Open-Meteo where Google has no forecast | Google              |
| + both Google Maps keys and `GOOGLE_MAPS_EEA=0`    | Google, with full place details                                                                                                              | Google              |

`npm run smoke:live` calls each configured provider once and reports what it got back. **Run it
before trusting a new set of keys**: the automated tests never touch the network.

### Google Maps Platform

Both keys are needed, and they must be different (the browser key is public).

| Key                                 | Restrict it to                                                     | Enable                                    |
| ----------------------------------- | ------------------------------------------------------------------ | ----------------------------------------- |
| `GOOGLE_MAPS_API_KEY` (server)      | these three APIs, and your server's IP addresses if they are fixed | Places API (New), Routes API, Weather API |
| `GOOGLE_MAPS_BROWSER_KEY` (browser) | your site's HTTP referrers                                         | Maps JavaScript API, Places UI Kit API    |

Also create a map id in Google Cloud and set `GOOGLE_MAPS_MAP_ID`: without one the map uses
Google's demo map id, which is for testing only.

Google's content security policy guide for the Maps JavaScript API lists `'unsafe-eval'`. The Node
server adds it only when both Google keys are set. `vercel.json` cannot depend on your variables
and always carries it: remove it there if you do not use a Google map.

**Set daily quota caps in Google Cloud.** The app limits requests, route elements and checked stops per
visitor and per server instance, but those limits still let one visitor who tries cause tens of
thousands of place lookups and route elements an hour (a plan of a month alone may look up 250 places),
and the photo endpoint (global mode only) is billed and cannot require sign-in.

`GOOGLE_MAPS_EEA` follows your **billing account's** country, not your visitors'. In the European
mode, only place ids and positions come from Google's place search: names are not compared, so a
match is shown as "located, check the name", closed places cannot be detected, and place details
are rendered by Google's own UI kit.

### Gemini

Use a key from a project with billing enabled: what travelers type is then not used to train models,
and the best models and live search are open to it. `GEMINI_MODEL_SMART` and `GEMINI_MODEL_FAST` pin the
models; without them the app takes the best ones your key can use, and tries those it was refused again
after an hour. When a model is busy the next one answers, and when all of them are, the app waits for one
while there is time for it. When a model says nothing for 6 to 20 seconds, depending on the task and on
how long the app waits for it in all, it is asked once more, and after as long again the next one as well.
The first answer counts, and nothing is asked more than twelve times.

### Accounts and sync (optional)

Set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` and apply the migrations: see
[`supabase/README.md`](supabase/README.md). On a public deployment also set `AUTH_REQUIRED=1`, so
that only signed-in people can use the AI model and billed Google lookups. Lookups in free open-data
services and the photo endpoint stay public, and anyone can sign up unless you turn sign-ups off in
Supabase.

### Optional extras

Live web answers use Google Search grounding when the Gemini key allows it
(`GEMINI_SEARCH_GROUNDING`, on by default). Each of these adds one more thing:

| Set                                        | Adds                                                                           |
| ------------------------------------------ | ------------------------------------------------------------------------------ |
| `TAVILY_API_KEY` or `BRAVE_SEARCH_API_KEY` | web search for research, and live answers when grounding is off or unavailable |
| `TICKETMASTER_API_KEY`                     | concerts, sport and other events during the trip                               |
| `JINA_API_KEY`                             | reading pages that need JavaScript, through Jina Reader, which gets their link |
| `OPEN_METEO_API_KEY`                       | Open-Meteo's commercial service                                                |

## Deploy

- **Vercel**: import the repository; `vercel.json` sets the function, rewrites and security
  headers. Add your variables in the project settings. Once connected, every push to `main` goes live
  and every other branch gets a preview.
- **Docker**: `docker build -t cicerone . && docker run -p 3000:3000 --env-file .env.local cicerone`
- **Any Node 22 host**: `npm ci && npm run build && npm start`. Behind a reverse proxy set
  `TRUST_PROXY` to the number of proxies, or every visitor shares one rate limit.

The rate limiter believes the `x-real-ip` header, which the included server and Vercel write
themselves. Do not serve the API from anything that passes a client's own header through.

**Whoever can open the site spends your Gemini key.** By default one visitor can send 30 AI requests a
minute (`RATE_LIMIT_PER_MINUTE`), among them 15 plans, 60 chat messages, 30 imports and 30 briefings in
ten minutes, and every server instance counts for itself. A plan of a week is about 8 model calls, one of
a month about 31 and a chat message up to 10, so a visitor who tries can cause some 8,000 model calls an
hour, and more while models are slow to answer.
Before you share the address widely, set `AUTH_REQUIRED=1`, add a rate limiting rule for `/api/` in the
Vercel Firewall or your proxy, and give the key a budget alert and a quota in Google Cloud.

A visitor is an account or, for people who are not signed in, an internet address: everybody in one
hotel or office shares these limits. Do not put another proxy in front of Vercel (Cloudflare with its
proxy switched on, for example). Vercel then sees the proxy's address, and strangers use up each
other's limits.

## Upgrading from the old version

- **Rotate your Gemini key.** The previous version compiled it into the JavaScript sent to every
  visitor, so treat it as public.
- Trips saved in the browser are picked up automatically. The Supabase `travels` table is kept and
  extended by the migrations. They **replace every earlier access policy** on `travels` with "your
  own rows only", so back up first and re-add any extra policy you need.
- Until the migrations have run, people can sign in (their old password still works) and open the
  trips in their account, but nothing new is synced and there are no short links. The app says so.
  What they change meanwhile waits in their browser and is sent afterwards. The order of deploying and
  migrating does not matter: a first version that is still open can go on saving its trips.

## Development

```bash
npm run check                       # lint, types, unit tests (Node 22.22 or later)
npx playwright install chromium     # once, before the browser tests
npm run test:e2e                    # browser tests of the production build: demo mode, and live mode on stand-in services
npm run format
```

```
src/            React app (src/features/* are self-contained areas of the product)
server/         Hono API: providers (llm, places, routing, ...), agents (planner, chat, import, brief)
shared/         schemas, API contract and the pure trip engine, used by both sides
e2e/            Playwright tests
scripts/smoke/  live checks against real providers
```

## Rules that shape the product

These come from the providers' terms; this is a description, not legal advice.

- A saved trip holds our own text, place ids and positions. Google coordinates are kept at most
  30 days and then re-read; Google names, ratings, hours, photos and routes are never stored, and
  Google content is never drawn on another map.
- Answers grounded in Google Search are shown as returned, with their sources.
- The planner does not use Google grounding unless `PLANNER_GOOGLE_GROUNDING=1`.
- In global mode the assistant's place search sends result names and categories to Gemini, and a
  chat reply written from such a search is not saved in the browser.
- OpenStreetMap's public services are for light use. For real traffic point `PHOTON_URL`,
  `NOMINATIM_URL`, `OSRM_URL`, `VALHALLA_URL` and `TILE_URL` at your own or a paid service, and set
  `CICERONE_CONTACT`.
- Open-Meteo's free service is for non-commercial use.
- Data credits are shown in the app; keep them.

## Known limits

- The automated tests use stand-ins for Gemini, Google and the open-data services: they cannot tell
  whether the real ones answer as expected, or when one of them changes. `npm run smoke:live` can.
  The Google mode has never run with real keys, its map and UI Kit under the Content-Security-Policy
  included.
- Accounts, sync and short links have never run against a real Supabase project.
- A link carries the whole trip in its address, so a long trip makes a long link; some chat apps
  cut it. Send a file, or use a short link.
- Demo answers are scripted and understand only simple requests.
- Booking and map links are built from documented URL formats and may change.
- Opening hours from OpenStreetMap are weekly patterns; holidays may differ. Many sights have none
  there: a new plan has those indoors before 18:00 where it can, and says that nobody knows their hours.
- The rate limit and caches live in one server instance.
- An attached PDF is limited by size (3 MB), not by page count, so a long one costs more model tokens.
- Inside the assistant, place names from OpenStreetMap and your own profile text reach the model
  as plain text; the assistant can only propose changes, which you approve.
