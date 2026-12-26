# Server API

Base URL: `http://<computer LAN IP>:3000`. JSON in, JSON out. Errors: HTTP 4xx/5xx with `{ "error": string }`.

The app works in two steps:
1. **Understand**: send the sentence and get back editable items (the review cards).
2. **Plan**: send the (possibly edited) items with origin, destination and time, and get back the route.

## `GET /api/health`
`{ "ok": true, "city": "Cluj-Napoca", "bbox": { south, west, north, east }, "streetProperties": [ { "id": "lit", "label": "Lit streets", "short": "Lit" } ] }`

`streetProperties` is the menu of street preferences the app may offer (the user can add one on the review screen).

## `POST /api/understand`
Request: `{ "request": "Visit a museum, then grab a quick coffee, and sit on a bench if there's one along the way. Well-lit streets please.", "origin": "Gara Cluj-Napoca", "destination": "Parcul Central" }`

`origin` and `destination` are optional: the start and end as the user typed them (leave `origin` out for "my location"). They let the server tell the endpoints apart from stops ("before heading to the mall" when the mall is the end of the walk).

Response:
```jsonc
{
  "items": [
    {
      "id": "i1",
      "phrase": "a museum",            // the user's words
      "label": "Museum",               // display name of the kind of place
      "search": ["museum"],            // 1-3 plain kinds of place used for searching ("charge my phone" -> ["cafe", "library"])
      "details": "",                   // extra wishes, e.g. "catholic", "cheap"
      "osm": [ { "presetId": "tourism/museum", "name": "Museum", "tags": { "tourism": "museum" } } ],  // may be empty
      "googleTypes": ["museum"],       // may be empty when Google has no such category (e.g. a bench)
      "required": true,                // false = only if it's along the way
      "order": 1,                      // null = any order
      "count": 1,
      "pace": "normal",                // "quick" | "normal" | "long"
      "stayMinutes": 60,               // editable on the card; this is the value the planner uses
      "stayFixed": false               // set to true when the user edits stayMinutes: a fixed stay is never shortened
    }
  ],
  "street": [
    { "property": "lit", "label": "Lit streets", "mode": "prefer" }   // mode: "prefer" | "require"
  ],
  "notices": ["Shady streets are not supported yet."],
  "unsupported": ["shady"]             // street wishes not on the menu, raw (also in notices); used by the evaluation
}
```

## `POST /api/plan`
Request:
```jsonc
{
  "origin": { "text": "Gara Cluj-Napoca" },             // or { "lat": 46.78, "lng": 23.59, "label": "My location" }
  "destination": { "text": "Parcul Central" },
  "budgetMinutes": 90,                                  // or null
  "departAt": "2026-11-14T15:00:00+02:00",              // optional, default now
  "items": [ /* items from /api/understand, possibly edited */ ],
  "street": [ /* street preferences, possibly edited */ ],
  "streetStrength": 0.7,                                // optional, from the street slider: how closely to follow the "prefer" wishes (0.35 = most, 1 = not at all)
  "avoid": ["osm:n123"],                                // optional: places to replace when anything else fits
  "choose": [ { "itemId": "i1", "placeId": "osm:n456" } ]  // optional: places the user picked for an item
}
```

**A second plan for the same request.** "Other places": send the same request with the `departAt` of the first answer and
the `placeId` of every stop shown so far in `avoid`. Changing one stop: send the picked alternative and the places of all
other stops in `choose`. A picked place wins over `avoid`. An avoided place comes back only when its stop would be lost
without it, and `notices` says so. No new searches are made: the places come from the first answer's searches (saved).

**A new route during a walk.** When the user has left the route (rules in the answer's `reroute`), the app sends: its position
as `origin`, the plan's end, the minutes left, the items still to come, and `places`: the stops still to come
(`itemId`, `placeId`, `name`, `lat`, `lng`, `source`, `rating`, `ratingCount`, `address`). Only these places are considered and
nothing is searched. Their opening hours are known when the server still remembers the first plan.

Response:
```jsonc
{
  "reroute": { "offRouteMeters": 40, "offRouteSeconds": 15, "offRouteWalkedMeters": 20, "gapSeconds": 45, "reachedMeters": 35 },
  "departAt": "2026-11-14T13:00:00.000Z",
  "origin": { "name": "Gara Cluj-Napoca", "lat": 46.78, "lng": 23.58 },
  "destination": { "name": "Parcul Central", "lat": 46.77, "lng": 23.57 },
  "stops": [
    {
      "itemId": "i1", "label": "Museum",
      "name": "Muzeul de Artă", "lat": 46.77, "lng": 23.59,
      "source": "google",                 // "google" | "osm" | "both"
      "rating": 4.6,                       // Google's rating as shown to people, or null
      "ratingCount": 1303,                 // number of Google reviews behind it, or null
      "address": "Piața Unirii 30",       // or null
      "wishConfirmed": "modern",          // the item's wish when this place was confirmed to fit it, else null
      "placeId": "google:ChIJ…",
      "alternatives": [                   // other places that fit here with the other stops kept, nearest first
        { "placeId": "osm:n456", "name": "Muzeul Etnografic", "source": "osm", "rating": null, "ratingCount": null, "address": null, "extraMinutes": 3 }
      ],
      "stayMinutes": 52,
      "arriveMinute": 14                   // minutes after departure
    }
  ],
  "legs": [ { "points": [[46.78, 23.58], [46.779, 23.581]], "meters": 1200, "minutes": 14 } ],  // stops.length + 1 legs
  "totals": {
    "walkMinutes": 28, "stayMinutes": 62, "totalMinutes": 90,
    "budgetMinutes": 90, "withinBudget": true, "staysShortened": true,
    "shortestWalkMinutes": 25            // walking with no preferences and no stops
  },
  "streetStrength": 0.7,                  // how closely the "prefer" street wishes were followed; 1 = not at all
  "coverage": [
    { "property": "lit", "label": "Lit streets", "goodWord": "lit", "badWord": "unlit", "goodPercent": 60, "badPercent": 10, "unknownPercent": 30 }
  ],
  "skipped": [
    { "itemId": "i3", "label": "Bench", "reason": "optional_too_far",
      "message": "Skipped the bench: every option adds more than 5 minutes of walking.",
      "cityCount": 40 }                    // OSM places of this kind mapped in the whole city, or null
  ],
  "notices": [],
  "questions": {                         // the few streets of this walk the app asks about (lighting, surface or sidewalks unknown)
    "rules": { "maxPerWalk": 3, "minGapSeconds": 180, "showSeconds": 10, "minWalkedMeters": 30, "nearWayMeters": 25 },
    "streets": [
      { "wayId": 13341852, "properties": ["lit", "surface"], "name": "Strada Ilie Măcelaru", "meters": 119, "atMeters": 640,  // atMeters: how far along the walk it starts
        "segments": [[[46.768, 23.585], [46.767, 23.586]]],     // walked parts of the OSM way, [lat, lng]
        "chances": { "lit": 0.62, "surface": 0.97 } }         // street model's chance of yes; only with the model
    ]                                    // empty when the city was built without OSM way ids
  }
}
```

`reason` is one of: `no_candidates`, `no_match` (places found, but none fits the item's wish/details), `already_used` (the only places found are already stops for other items), `unreachable`, `over_budget`, `optional_too_far`, `closed`.

Notes:
- `pace` is informational (it was used to compute the first `stayMinutes`); the planner uses `stayMinutes` and `stayFixed`. `order` and `count` are used as sent.
- `budgetMinutes: null` means no time limit; then `withinBudget` is `true`.
- Stays shortened to fit are reported only by `totals.staysShortened` (no notice).
- `/api/plan` answers 200 even when items are skipped (they are in `skipped`). It answers 400 when the start or end cannot be found or is outside the city's map, and when a field is missing, has the wrong type or is over a limit: at most 12 items, 5 kinds of place per item in each of `osm`, `googleTypes` and `search`, `stayMinutes` 0-600, 200 characters for a start or end text (`params.ts`; `/api/understand` has the same text limit).
- When following a "prefer" street wish would cost a required stop, the wish is followed less closely and `notices` says so.
- `stops` are in visiting order and `legs[k]` leads to `stops[k]` (the last leg to the end). A place appears at most once, also when two items could use it.

## `POST /api/streets`
The street slider: the really different routes for a plan's stops, from the fastest to the one with the most of what the user
wants. Stops, order and stays do not change; nothing is searched.

Request:
```jsonc
{
  "points": [ { "lat": 46.78, "lng": 23.58 }, { "lat": 46.77, "lng": 23.59, "stayMinutes": 15, "placeId": "osm:n456" }, { "lat": 46.76, "lng": 23.57 } ],  // start, stops in order, end
  "street": [ { "property": "quiet", "mode": "prefer" } ],
  "budgetMinutes": 90,                   // or null; longer routes that do not fit are left out
  "departAt": "2026-11-14T13:00:00.000Z",
  "strength": 0.7,                       // the plan's streetStrength: its route is then always one of the answers. Left out after the wishes changed
  "onTheWay": false                      // true when the start is somewhere on the way (after a new route during a walk)
}
```
Response:
```jsonc
{
  "street": [ /* the wishes as used: "no stairs" is always a must here */ ],
  "at": 1,                               // the route on screen; without strength, the best one within the usual extra length
  "noTime": false,                       // longer routes were left out because of the time or a stop that closes
  "notice": null,                        // e.g. no walk without stairs exists
  "routes": [                            // 1-5, fastest first
    { "strength": 1, "meters": 1600, "legs": [ /* as in a plan */ ], "walkMinutes": 19, "totalMinutes": 34,
      "arriveMinutes": [8], "coverage": [ /* as in a plan */ ], "questions": [ /* streets, as in a plan */ ] }
  ]
}
```
A picked route becomes the plan's; its `strength` and the wishes go into later plan requests as `streetStrength` and `street`.

## OpenStreetMap street questions

Users logged in to OpenStreetMap are asked during the walk about one thing the map does not know about the street
they are on (at most one question per street):

| `property` | question | `value` → OSM tag |
|---|---|---|
| `lit` | "Are there street lamps here?" (by day) / "Is this street lit?" (after dark) | `yes` → `lit=yes`, `no` → `lit=no` |
| `surface` | "Is this street paved?" | `yes` → `surface=paved`, `no` → `surface=unpaved` |
| `sidewalk` | "Does this street have a sidewalk?" (roads with traffic only; not when a sidewalk is drawn as its own path alongside) | `both` → `sidewalk=both`, `none` → `sidewalk=no`, `one_side` → kept in the app only (`sidewalk=yes`), since OSM needs to know which side |

Which streets: with the street model (a saved model in `server/data/models/` and the city's street table from
`npm run export:streets`), the streets the model is least sure about come first, and on each street the property it
is least sure about (an answer there teaches it the most; each answer also updates the model's guesses for the
streets within 500 m at once). Without the model: longest walked stretch first. At most `maxPerWalk` streets are sent, each street
name once, far enough apart for the pause between questions.

Answers are uploaded in the user's own name (one changeset per walk) and also kept in `server/data/street-answers.jsonl`,
so the next plan uses them.
Off unless `OSM_CLIENT_ID` is set (see `server/.env.example`). `OSM_UPLOAD=on` uploads for real; otherwise a dry run
reads the way from the live OSM API, prepares the change and writes nothing.

### `GET /api/osm/config`
`{ "enabled": false }`, or `{ "enabled": true, "server": "https://master.apis.dev.openstreetmap.org", "upload": false, "authorizeUrl": "…" }`.
The app opens `authorizeUrl`; after approval OSM shows a code to copy (redirect `urn:ietf:wg:oauth:2.0:oob`).

### `POST /api/osm/login`
`{ "code": "…" }` → `{ "token": "…", "user": "display name" }`. The app keeps the token (secure storage) and sends it
with answers; the server keeps no session.

### `POST /api/osm/answers`
```jsonc
{ "token": "…", "answers": [ { "wayId": 13341852, "property": "lit", "value": "yes", "answeredAt": "2026-11-19T18:00:00Z" } ] }
```
→ `{ "mode": "upload" | "dry-run", "server": "…", "changesetId": 123 | null, "applied": [ …answers… ], "appOnly": [ …answers… ], "skipped": [ { "wayId": 1, "reason": "already recorded" } ] }`.
A way that already has the tag (for sidewalks: any of `sidewalk`, `sidewalk:both`, `sidewalk:left`, `sidewalk:right`) is never overwritten. 401 with `"osmLogin": true` when OSM rejects the token (log in again).
