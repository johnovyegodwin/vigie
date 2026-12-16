# VIGIE — autonomous AI crisis command

VIGIE watches satellite data for wildfires and, when one starts, a team of AI agents runs the first hour of the response: spread forecast, safe evacuation routes, shelters and multilingual alerts — with a human approving the plan.

**Status: Day 1** — live NASA FIRMS fire detections on a dark map.

## Architecture (so far)
- `lib/firms.ts` — NASA FIRMS client. Queries 4 satellites (VIIRS SNPP, NOAA-20, NOAA-21, MODIS) in parallel; a failed feed is reported but does not fail the request.
- `app/api/fires` — API route with input validation and a 10-minute cache (FIRMS limit: 5000 transactions / 10 min).
- `app/page.tsx` — MapLibre map, fire intensity shown by size and colour (fire radiative power).

## Run
Deployed on Vercel. Set `FIRMS_MAP_KEY` in the project's environment variables.

Locally: `npm install`, copy `.env.example` to `.env.local` and add your key, then `npm run dev`.

Tests: `npm test`

## API
`GET /api/fires?region=provence|mediterranean|world&days=1-5&date=YYYY-MM-DD`
`GET /api/health`

## Credits
- Fire data: NASA FIRMS (LANCE)
- Basemap: CARTO Dark Matter, © OpenStreetMap contributors
- Built with Next.js and MapLibre GL JS
