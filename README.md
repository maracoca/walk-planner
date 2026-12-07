# Walk planner

Plan a walk between two points that includes the things you want to do on the way, within the time you have:

> *From the train station to Central Park in 90 minutes: visit a museum, then grab a quick coffee, and sit on a bench if there's one along the way. Well-lit streets please.*

- `server/`: Node + TypeScript API. It understands the request, finds places, routes on an offline street graph and plans the stops.
- `app/`: Expo app. It runs in **Expo Go**, so it can be tested on an iPhone from Windows.
- `docs/api.md`: the API between them.
- `docs/street-tags-*.md`: how often each street tag is mapped, worldwide and per city.
- `eval/`: the evaluation format, its instructions (`eval/README.md`) and the development cases.

## How it works

1. **City data (once per city).** `npm run build:city -- <city>` downloads an OpenStreetMap extract (Geofabrik), cuts the city's area, and saves the walkable street graph (with the street tags the app supports) and every OSM place that matches an iD preset. No map API is called at request time. Cities are listed in `server/config/cities.json`.
2. **Vocabularies (once).** `npm run build:presets` embeds the ~1,300 OSM kinds of place (iD tagging schema: names and search terms written by OSM contributors) and Google's place types.
3. **Understanding.** One LLM call turns the sentence into items with labels only (required/optional, order, count, quick/normal/long, visit length, wishes such as "catholic") and street preferences chosen from a fixed menu. Each item's search phrases are matched to real OSM kinds and Google types by embedding similarity; when the best match is not clearly ahead, the LLM chooses among the candidates only.
4. **Review.** The app shows the items as editable cards.
5. **Places.** OSM places from the city file plus Google Text Search results inside the reachable area; the same place from both sources is merged. Places no plan could use (too far for the time limit, or closed whenever the walk could arrive) are dropped first. Ratings are adjusted for the number of reviews (a Bayesian average). Places found under a broader kind than the one asked for, and items with a wish ("with a terrace"), are checked by the LLM using only the facts held about each place: places that clearly do not fit are dropped, and a confirmed fit counts as a few minutes closer.
6. **Planning.** An exact planner (dynamic programming that keeps every way not beaten on both time and score) chooses the stops and their order: required stops first, optional stops only if they add little walking, the requested order, walking + stays within the budget, places open on arrival. `npm run bench:planner` checks it against brute force and compares it with greedy, insertion and local-search planners.
7. **Streets.** Street preferences: lit, paved & smooth, no stairs, little traffic, sidewalks. "Require" removes bad streets; "prefer" makes good streets count as shorter when choosing stops and routes (at most about 12 % extra walking, after Quercia et al. 2014). The result reports how much of the walk is good, bad or unknown for each requested property.
8. **Street questions (OpenStreetMap users).** During the walk ("Start walk"), users logged in to OpenStreetMap are sometimes asked, Waze-style, about the street they are on (lit? paved? sidewalks?), only where the map does not know. Answers are uploaded to OSM in the user's own name and used by the app at once. Off unless an OSM app is registered (`OSM_CLIENT_ID`, see `server/.env.example` and `docs/api.md`); dry run unless `OSM_UPLOAD=on`.

Every number used is in `server/src/params.ts`, with its source or marked as assumed.

## Run it

### Server
```bash
cd server
npm install
cp .env.example .env                 # fill in OPENAI_API_KEY and GOOGLE_PLACES_API_KEY
npm run build:city -- cluj-napoca    # ~1 min, downloads ~330 MB the first time
npm run build:presets                # ~15 s
npm start                            # http://0.0.0.0:3000 (CITY=<id> for another built city)
npm test                             # unit tests
```

`API_CACHE=record` (default) saves every OpenAI and Google answer under `server/data/api-cache/` on your computer; `API_CACHE=replay` uses only saved answers, so runs repeat exactly. These saved answers are not part of the repository.

### Evaluation and measurements (in `server/`)
| Command | What it does |
|---|---|
| `npm run eval:check -- --set dev` | checks a case file's format (no API calls) |
| `npm run eval -- --set dev` (`--replay`) | runs the development cases end to end and saves the run in `eval/runs/` |
| `npm run bench:planner` (`--pairs 15`, `CITY=<id>`) | planner benchmark: brute force, greedy, insertion, local search, exact |
| `npm run report:street-tags -- <city>` | tag coverage on a city's walkable streets → `docs/street-tags-<city>.md` |
| `npm run report:street-tags-world` | worldwide tag usage (OSM taginfo) → `docs/street-tags-world.md` |
| `npm run report:ratings -- <city>` | average Google rating in a city, from saved searches (for `ratingMean` in `cities.json`) |

### App on an iPhone
See `app/README.md`. In short: install **Expo Go** from the App Store, put `EXPO_PUBLIC_API_URL=http://<your PC's LAN IP>:3000` in `app/.env.local`, run `npx expo start` in `app/`, scan the QR code. Phone and PC must be on the same Wi-Fi. `EXPO_PUBLIC_MOCK=1` runs the app without the server.

### Add a city
Add an entry (id, name, Geofabrik extract URL, bounding box) to `server/config/cities.json`, run `npm run build:city -- <id>`, and start the server with `CITY=<id>`. Large, well-mapped cities need more memory: `NODE_OPTIONS=--max-old-space-size=6144`.

## Data and credits

- **Map data © OpenStreetMap contributors**, available under the Open Database License (ODbL): https://www.openstreetmap.org/copyright. City files you build are derived from it and stay under the ODbL. Extracts are downloaded from Geofabrik.
- **Kinds of place** come from the iD tagging schema (`@openstreetmap/id-tagging-schema`, ISC licence).
- **Google Places** results are fetched at run time with your own API key and saved only on your computer; no Google data is included in this repository. Use of the Places API is subject to Google's terms.
- Street tag statistics use OSM taginfo.

## License

No licence has been chosen yet, so all rights are reserved: you may read the code, but not reuse it. Map data and other third-party data keep their own licences; see above.
