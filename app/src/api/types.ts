// Mirrors docs/api.md. Keep in sync with the server contract.

export type Pace = 'quick' | 'normal' | 'long';
export type StreetMode = 'prefer' | 'require';
export type PlaceSource = 'google' | 'osm' | 'both';
export type SkipReason =
  | 'no_candidates'
  | 'no_match'
  | 'already_used'
  | 'unreachable'
  | 'over_budget'
  | 'optional_too_far'
  | 'closed';

export interface ApiError {
  error: string;
}

export interface HealthResponse {
  ok: boolean;
  city: string;
  bbox: { south: number; west: number; north: number; east: number };
  /** Street preferences the app may offer for adding on the review screen */
  streetProperties: StreetProperty[];
}

export interface StreetProperty {
  id: string;
  label: string;
  /** One or two words for a button. */
  short?: string;
}

export interface OsmPreset {
  presetId: string;
  name: string;
  tags: Record<string, string>;
}

export interface Item {
  id: string;
  phrase: string;
  label: string;
  /** 1-3 plain kinds of place used for searching */
  search: string[];
  details: string;
  osm: OsmPreset[];
  googleTypes: string[];
  required: boolean;
  order: number | null;
  count: number;
  pace: Pace;
  stayMinutes: number;
  /** true once the user edits stayMinutes; a fixed stay is never shortened */
  stayFixed: boolean;
}

export interface StreetPreference {
  property: string;
  label: string;
  mode: StreetMode;
}

export interface UnderstandRequest {
  request: string;
  /** Start and end as typed, so the server does not mistake them for stops. */
  origin?: string;
  destination?: string;
}

export interface UnderstandResponse {
  items: Item[];
  street: StreetPreference[];
  notices: string[];
}

export type PlaceInput =
  | { text: string }
  | { lat: number; lng: number; label: string };

export interface PlanRequest {
  origin: PlaceInput;
  destination: PlaceInput;
  budgetMinutes: number | null;
  departAt?: string;
  items: Item[];
  street: StreetPreference[];
  /** How closely to follow the street wishes, from the street slider; 1 = not at all. */
  streetStrength?: number;
  /** Places (ids) to replace when anything else fits. */
  avoid?: string[];
  /** Places the user picked for an item. */
  choose?: { itemId: string; placeId: string }[];
  /** For a new route during a walk: the stops still to come. Nothing else is considered or searched. */
  places?: KnownPlace[];
}

export interface KnownPlace {
  itemId: string;
  placeId: string;
  name: string;
  lat: number;
  lng: number;
  source: PlaceSource;
  rating: number | null;
  ratingCount: number | null;
  address: string | null;
}

/** When the app asks for a new route (server/src/params.ts). */
export interface RerouteRules {
  offRouteMeters: number;
  offRouteSeconds: number;
  offRouteWalkedMeters: number;
  gapSeconds: number;
  reachedMeters: number;
}

export interface NamedPoint {
  name: string;
  lat: number;
  lng: number;
}

/** Another place that fits in a stop's stead when the other stops stay. */
export interface Alternative {
  placeId: string;
  name: string;
  source: PlaceSource;
  rating: number | null;
  ratingCount: number | null;
  address: string | null;
  extraMinutes: number;
}

export interface Stop {
  /** Missing in mock plans, like alternatives. */
  placeId?: string;
  alternatives?: Alternative[];
  itemId: string;
  label: string;
  name: string;
  lat: number;
  lng: number;
  source: PlaceSource;
  rating: number | null;
  /** Number of Google reviews behind the rating. */
  ratingCount?: number | null;
  address: string | null;
  /** The item's wish when this place was confirmed to fit it ("modern"), otherwise null. */
  wishConfirmed?: string | null;
  stayMinutes: number;
  arriveMinute: number;
}

export interface Leg {
  /** [lat, lng] pairs */
  points: [number, number][];
  meters: number;
  minutes: number;
}

export interface Totals {
  walkMinutes: number;
  stayMinutes: number;
  totalMinutes: number;
  budgetMinutes: number | null;
  withinBudget: boolean;
  staysShortened: boolean;
  shortestWalkMinutes: number;
}

export interface Coverage {
  property: string;
  label: string;
  goodWord: string;
  badWord: string;
  goodPercent: number;
  badPercent: number;
  unknownPercent: number;
}

export interface Skipped {
  itemId: string;
  label: string;
  reason: SkipReason;
  message: string;
  cityCount: number | null;
}

export interface PlanResponse {
  /** How closely the street wishes were followed (missing in mock plans). */
  streetStrength?: number;
  departAt?: string;
  /** Missing in mock plans. */
  reroute?: RerouteRules;
  origin: NamedPoint;
  destination: NamedPoint;
  stops: Stop[];
  legs: Leg[];
  totals: Totals;
  coverage: Coverage[];
  skipped: Skipped[];
  notices: string[];
  /** Streets on this walk with unknown lighting, surface or sidewalks, and how to ask about them (missing in mock plans). */
  questions?: StreetQuestions;
}

// The street slider: other routes for the same stops

export interface StreetRoutesRequest {
  /** The start, the stops in order, and the end. */
  points: { lat: number; lng: number; stayMinutes: number; placeId: string | null }[];
  street: StreetPreference[];
  budgetMinutes: number | null;
  departAt?: string;
  /** Of the route on screen; left out after the wishes changed. */
  strength?: number;
  onTheWay: boolean;
}

export interface StreetRoute {
  strength: number;
  meters: number;
  legs: Leg[];
  walkMinutes: number;
  totalMinutes: number;
  /** For each stop. */
  arriveMinutes: number[];
  coverage: Coverage[];
  questions: StreetQuestions['streets'];
}

export interface StreetRoutesResponse {
  /** The wishes as the server used them. */
  street: StreetPreference[];
  /** The route on screen, or the one to show first. */
  at: number;
  /** Longer routes were left out because of the time. */
  noTime: boolean;
  notice: string | null;
  /** From the fastest to the one with the most of what the user wants. */
  routes: StreetRoute[];
}

// OpenStreetMap street questions

export type QuestionProperty = 'lit' | 'surface' | 'sidewalk';
export type AnswerValue = 'yes' | 'no' | 'both' | 'one_side' | 'none';

export interface StreetQuestion {
  wayId: number;
  /** What the map does not know about this street; the app asks about one of them. */
  properties: QuestionProperty[];
  name: string | null;
  meters: number;
  /** How far along the walk the street starts. */
  atMeters?: number;
  /** Walked parts of the street, as [lat, lng] lines. */
  segments: [number, number][][];
  /** The street model's chance of yes per property; when present, properties come least sure first. */
  chances?: Partial<Record<QuestionProperty, number>>;
}

export interface QuestionRules {
  maxPerWalk: number;
  minGapSeconds: number;
  showSeconds: number;
  minWalkedMeters: number;
  nearWayMeters: number;
}

export interface StreetQuestions {
  rules: QuestionRules;
  streets: StreetQuestion[];
}

export type OsmConfig =
  | { enabled: false }
  | { enabled: true; server: string; upload: boolean; authorizeUrl: string };

export interface OsmLoginResponse {
  token: string;
  user: string;
}

export interface StreetAnswer {
  wayId: number;
  property: QuestionProperty;
  value: AnswerValue;
  answeredAt: string;
}

export interface UploadResult {
  mode: 'upload' | 'dry-run';
  server: string;
  changesetId: number | null;
  applied: StreetAnswer[];
  /** Kept in the app's own data only (a sidewalk on one side: OSM needs to know which side). */
  appOnly: StreetAnswer[];
  skipped: { wayId: number; reason: string }[];
}
