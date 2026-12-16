# VIGIE — autonomous AI crisis command

VIGIE watches satellite data for wildfires and, when one starts, a team of AI agents runs the first hour of the response: spread forecast, safe evacuation routes, shelters and multilingual alerts — with a human approving the plan.

**Status:** Sentinel agent live over Abuja (FCT), Nigeria and West Africa.

## Agents
| Agent | Job | Status |
|---|---|---|
| **Sentinel** | Turns thousands of raw satellite hotspots into a short list of real fire events, rejects gas flares, scores confidence and threat, writes a briefing | ✅ live |
| Forecaster | Projects fire spread from wind and terrain | next |
| Evacuation | Plans safe routes away from the projected fire | planned |
| Logistics | Matches people to shelters and hospitals | planned |
| Herald | Writes alerts in English, Hausa, Yoruba, Igbo and Pidgin | planned |
| Commander | Resolves conflicts and produces one plan for human approval | planned |

### How Sentinel works (`lib/sentinel.ts`)
1. **Ingest** 5 days of detections from 4 NASA satellites (VIIRS SNPP, NOAA-20, NOAA-21, MODIS).
2. **Filter** persistent heat sources: a ~1 km spot that burns on 4+ of the last 5 days is a gas flare or industrial site, not a wildfire. (The Niger Delta has hundreds.)
3. **Cluster** the last 24 h of detections into fire events (detections within 1.5 km are the same fire; union-find on a spatial grid).
4. **Assess** each event: confidence 0–100 from detection count, number of independent satellites, fire radiative power, NASA confidence flags and burn duration; threat level from distance to the nearest watched settlement (high ≤ 10 km, elevated ≤ 30 km).
5. **Brief**: Gemini writes a short situation briefing from the scored events. Event ids it returns are checked against the real data, and if Gemini fails, a rule-based briefing is used so the system never stops.

## Architecture
- `lib/firms.ts` — NASA FIRMS client. Queries 4 satellites (VIIRS SNPP, NOAA-20, NOAA-21, MODIS) in parallel; a failed feed is reported but does not fail the request.
- `app/api/fires` — API route with input validation and a 10-minute cache (FIRMS limit: 5000 transactions / 10 min).
- `lib/sentinel.ts`, `lib/brief.ts`, `lib/places.ts` — Sentinel agent, Gemini briefing with fallback, watched settlements.
- `app/api/sentinel` — runs Sentinel for a region (10-minute cache, `fresh=1` to force a new run).
- `app/page.tsx` — MapLibre map with fire events coloured by threat, ignored flares in grey, the agent's step-by-step log and the briefing.

## Run
Deployed on Vercel. Environment variables: `FIRMS_MAP_KEY` (required), `GEMINI_API_KEY` (optional, enables the Gemini briefing), `GEMINI_MODEL` (optional).

Locally: `npm install`, copy `.env.example` to `.env.local` and add your key, then `npm run dev`.

Tests: `npm test`

## API
`GET /api/fires?region=abuja|nigeria|westafrica|world&days=1-5&date=YYYY-MM-DD`
`GET /api/sentinel?region=abuja|nigeria|westafrica[&fresh=1]`
`GET /api/health`

## Credits
- Fire data: NASA FIRMS (LANCE)
- Basemap: CARTO Dark Matter, © OpenStreetMap contributors
- Briefings: Google Gemini API
- Built with Next.js and MapLibre GL JS
