# VIGIE — autonomous AI crisis command

VIGIE watches satellite data for wildfires and, when one starts, a team of AI agents runs the first hour of the response: spread forecast, safe evacuation routes, shelters and multilingual alerts — with a human approving the plan.

**Status:** all six agents live (Sentinel, Forecaster, Evacuation, Herald, Commander, plus the Gemini briefing) over Abuja (FCT), Nigeria and West Africa, in live mode or replaying any real past day.

## Replay mode
Add `?replay=YYYY-MM-DD` (or pick a date in the panel) to re-run the same agents on a real past day: NASA's archived detections for the 5 days ending that date (near-real-time feeds, or the standard-processing archive for older dates) and the hourly weather recorded that day (Open-Meteo historical archive, ERA5). The agents see only what was known at the time of that day's last satellite pass. Nothing is simulated.

**Replay days** (found by scanning two dry seasons of recorded weather around Abuja for the highest fire danger, then replaying the worst days):
- [11 Feb 2025](https://vigie-sepia.vercel.app/?replay=2025-02-11): Harmattan wind from the NE, high fire danger; two fires projected to reach Bwari in ~4.5–5 h.
- [16 Feb 2026](https://vigie-sepia.vercel.app/?replay=2026-02-16): a fire projected to reach Bwari in ~3 h.

## Agents
| Agent | Job | Status |
|---|---|---|
| **Sentinel** | Turns thousands of raw satellite hotspots into a short list of real fire events, rejects gas flares, scores confidence and threat, writes a briefing | ✅ live |
| **Forecaster** | Pulls live wind and humidity for every threatening fire, projects 1/3/6 h spread zones and lists the settlements in the path with an ETA | ✅ live |
| **Evacuation** | Finds real road routes out of every town in a fire's path, checks them against the danger zones and says when people must leave | ✅ live |
| Logistics | Matches people to shelters and hospitals | planned |
| **Herald** | Writes SMS-sized public alerts for every threatened town in English, Hausa, Yoruba, Igbo and Nigerian Pidgin, and fact-checks every message | ✅ live |
| **Commander** | Merges everything into one action plan, resolves conflicts between the agents, and waits for a named human to approve before anything is sent | ✅ live |

### How Sentinel works (`lib/sentinel.ts`)
1. **Ingest** 5 days of detections from 4 NASA satellites (VIIRS SNPP, NOAA-20, NOAA-21, MODIS).
2. **Filter** persistent heat sources: a spot that burns on 4+ of the last 5 days within a tight ~1.3 km window is a gas flare or industrial site, not a wildfire. (The Niger Delta has hundreds.) The window is kept tight on purpose: a wider one wrongly hid real bush fires that burn near each other for days in peak season.
3. **Cluster** the last 24 h of detections into fire events (detections within 1.5 km are the same fire; union-find on a spatial grid).
4. **Assess** each event: confidence 0–100 from detection count, number of independent satellites, fire radiative power, NASA confidence flags and burn duration; threat level from distance to the nearest watched settlement (high ≤ 10 km, elevated ≤ 30 km).
5. **Brief**: Gemini writes a short situation briefing from the scored events. Event ids it returns are checked against the real data, and if Gemini fails, a rule-based briefing is used so the system never stops.

### How Forecaster works (`lib/forecaster.ts`, `lib/weather.ts`)
1. **Weather**: one Open-Meteo request returns hourly 10 m wind, humidity and temperature for every high/elevated fire for the next 6 h.
2. **Rate of spread**: McArthur Mk5 Grassland Fire Danger Index (Noble, Bary & Gill, 1980) with 90 % curing for dry-season savanna: `GFDI = 2·exp(−23.6 + 5.01 ln C + 0.0281 T − 0.226 √RH + 0.633 √V)`, `ROS = 0.13·GFDI km/h`, computed hour by hour as the wind changes.
3. **Shape**: a wind-driven ellipse from the ignition point, length-to-breadth ratio from Anderson (1983).
4. **Exposure**: settlements inside a zone, or within 35° of the spread direction, get an estimated time of arrival.
5. **Honest limits**: it assumes continuous dry grass on flat ground and ignores roads, rivers and firebreaks, so it is a worst-case planning envelope, not an exact perimeter. The interface says so.

If the weather service is down, the run continues without forecasts and logs why.

### How Evacuation works (`lib/evacuation.ts`)
1. **Who**: every town the Forecaster puts in a fire's path, most urgent first (up to 4).
2. **Where to**: safe destination towns that are outside every danger zone, not threatened themselves, and **crosswind**: never toward the fire and never straight down its path, because running ahead of a wind-driven fire keeps people inside its spread zone.
3. **How**: real driving routes on OpenStreetMap roads from the OSRM router, with alternatives.
4. **Check (time-aware)**: for every stretch of road, the agent compares when the car would pass it (leaving now) with the earliest time the fire could be there: a point in the 3 h zone but outside the 1 h zone cannot burn before ~1 h, so it may be driven through early but not late (30 min margin). Roads through the 1 h zone are always rejected. Clear routes win, then those with the most spare time, then the fastest.
5. **When**: leave-by time = the earlier of (fire arrival at the town − travel time − 1 h) and the time the route itself stays passable.
6. If no safe route exists (or the router is down, or the 20 s routing budget runs out), the town is flagged for a human decision instead of guessing.

### How Herald works (`lib/herald.ts`)
1. **Facts are computed, not generated**: town, distance and direction of the fire, arrival time, destination, route length and the leave-by clock time in West Africa Time.
2. **Gemini only words and translates** those facts, in parallel with the briefing so the run is no slower.
3. **Fact check per message**: each one must keep the town and destination names, the exact leave-by time and Nigeria's 112 emergency number, and fit SMS length (GSM-7 vs UCS-2 segments are counted; Yoruba and Igbo tone marks need UCS-2). A message that fails is withheld, never sent wrong.
4. **Fallback**: fixed English and Pidgin templates if Gemini is unavailable.
5. **Human in the loop**: alerts are drafts held for approval, and machine translations should be checked by a native speaker before a real broadcast.

### How Commander and approval work (`lib/commander.ts`, `lib/dispatch.ts`, `lib/sms.ts`)
1. **One plan**: one action per threatened town (evacuate / prepare / human decision), most urgent first, with concrete steps and the leave-by time.
2. **Conflicts it resolves or flags**: several towns sent to the same destination (reception capacity), a town threatened by more than one fire (plan for the earliest), a town with no safe road route (shelter-in-place or convoy is a human call), missing alert languages, and an escape route that runs through another threatened town.
3. **Human approval**: nothing leaves VIGIE until a named duty officer clicks *Approve*. The approval is logged.
4. **Dispatch**: the most urgent town's alert goes by SMS through **eBulkSMS** to **one registered alert phone only**, prefixed "[REPLAY <date>]" in replay mode or "[VIGIE TEST]" in live mode, so it can never be mistaken for a current public alert. Other towns are logged as the cell broadcasts that would follow. The endpoint only accepts VIGIE-format alerts for known towns and is rate-limited (3 SMS per 10 minutes), so it cannot be used as an SMS relay. With no provider configured, approval is recorded as a dry run.
5. **eBulkSMS client** (`lib/sms.ts`, server-side only): credentials only from environment variables, never in responses, logs or browser code; Nigerian numbers normalised (`0803…`, `+234…`, `234…`, `803…` → `234803…`) and deduplicated; unique `msgid` (≤ 30 chars) per recipient; `flash: "0"`, `dndsender: 1`; sender ≤ 11 characters; an SMS counts as sent **only** when eBulkSMS answers `status: "SUCCESS"` (every documented error status is mapped to a clear message); a timeout is reported as *uncertain* and never retried automatically, because the first request may already have delivered. Each dispatch keeps a sanitised record: reference, provider status, total sent and cost. The balance check (`GET /api/sms-balance`) runs server-side only and needs the `x-admin-token` header.

## Architecture
- `lib/firms.ts` — NASA FIRMS client. Queries 4 satellites (VIIRS SNPP, NOAA-20, NOAA-21, MODIS) in parallel; a failed feed is reported but does not fail the request.
- `app/api/fires` — API route with input validation and a 10-minute cache (FIRMS limit: 5000 transactions / 10 min).
- `lib/sentinel.ts`, `lib/brief.ts`, `lib/places.ts` — Sentinel agent, Gemini briefing with fallback, watched settlements.
- `lib/gemini.ts` — shared Gemini client: fast fallback to a lighter model, retries only on overload.
- `lib/pipeline.ts` — the agent chain: Sentinel → Forecaster → Evacuation → (Gemini briefing ∥ Herald alerts) → Commander plan → human approval. The briefing ranks fires by who is in their path and names the escape route.
- `app/api/run` — runs the full chain for a region (10-minute cache, `fresh=1` to force a new run). `app/api/sentinel` runs Sentinel alone.
- `app/page.tsx` — MapLibre map with fire events coloured by threat, ignored flares in grey, the agent's step-by-step log and the briefing.

## Run
Deployed on Vercel. Environment variables:
- `FIRMS_MAP_KEY` (required)
- `GEMINI_API_KEY` (optional: Gemini briefing and translated alerts), `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` (optional)
- SMS (optional): `EBULKSMS_USERNAME`, `EBULKSMS_API_KEY`, `EBULKSMS_SENDER` (≤ 11 characters, default `VIGIE`) and `ALERT_SMS_TO` (the registered Nigerian number that receives approved alerts)
- `ADMIN_TOKEN` (optional): enables the protected `GET /api/sms-balance` endpoint

Locally: `npm install`, copy `.env.example` to `.env.local` and add your key, then `npm run dev`.

Tests: `npm test`

## API
`GET /api/fires?region=abuja|nigeria|westafrica|world&days=1-5&date=YYYY-MM-DD`
`GET /api/run?region=abuja|nigeria|westafrica[&replay=YYYY-MM-DD][&fresh=1]`
`GET /api/sentinel?region=abuja|nigeria|westafrica[&fresh=1]`
`POST /api/dispatch` (approve and send), `GET /api/dispatch` (SMS status)
`GET /api/health`

## Credits
- Fire data: NASA FIRMS (LANCE)
- Basemap: CARTO Dark Matter, © OpenStreetMap contributors
- SMS: eBulkSMS
- Weather: Open-Meteo
- Road routing: OSRM (Project OSRM public server), OpenStreetMap road data
- Briefings: Google Gemini API
- Built with Next.js and MapLibre GL JS
