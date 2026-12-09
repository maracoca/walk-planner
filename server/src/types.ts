/** Shapes shared by the API, the understanding step and the planner (see docs/api.md). */
import type { StreetPropertyId } from "./routing/streetProperties.js";

export type Pace = "quick" | "normal" | "long";
export type TypicalVisit = "brief" | "short" | "medium" | "long";

export interface OsmKind {
  presetId: string;
  name: string;
  tags: Record<string, string>;
}

export interface Item {
  id: string;
  phrase: string;
  label: string;
  search: string[];
  details: string;
  osm: OsmKind[];
  googleTypes: string[];
  required: boolean;
  order: number | null;
  count: number;
  pace: Pace;
  stayMinutes: number;
  /** True when the user stated or edited the stay, or marked it quick/long; such a stay is never shortened. */
  stayFixed: boolean;
  /** How long a visit the request implies (brief/short/medium/long); the stay was derived from it. Not needed when planning. */
  visit?: TypicalVisit;
}

export interface StreetPreference {
  property: StreetPropertyId;
  label: string;
  /** require = streets with a bad value are not used; prefer = favoured within the allowed extra length. */
  mode: "prefer" | "require";
}

export interface Understanding {
  items: Item[];
  street: StreetPreference[];
  notices: string[];
  /** Street wishes that are not on the menu, in the model's words (also listed in notices). */
  unsupported: string[];
  /** How each item's OSM kinds were chosen, for the evaluation. */
  kindChoices?: KindChoice[];
}

/**
 * The OSM kinds closest in meaning to an item's search words (the options), and whether its kinds were taken
 * without asking the LLM because one option was clearly ahead ("shortcut") or picked by the LLM.
 */
export interface KindChoice {
  itemId: string;
  by: "shortcut" | "llm";
  options: Array<{ presetId: string; tags: Record<string, string> }>;
}
