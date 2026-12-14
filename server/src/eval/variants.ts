/** Other starts, ends and times for the dev sentences (E36); shared by runVariants.ts and compareSearchArea.ts. */
import { haversineMeters } from "../data/geo.js";
import { metersPerMinute } from "../params.js";

export interface Variant {
  id: string;
  origin: { lat: number; lng: number; label: string };
  destination: { lat: number; lng: number; label: string };
  departAt: string;
}

/** Public places in Cluj-Napoca, other parts of the city than the dev cases, and times the dev cases rarely use. */
export const VARIANTS: Variant[] = [
  {
    id: "manastur-monday-morning",
    origin: { lat: 46.7547, lng: 23.5497, label: "Piața Flora, Mănăștur" },
    destination: { lat: 46.7695, lng: 23.5898, label: "Piața Unirii" },
    departAt: "2026-12-14T08:00:00+02:00",
  },
  {
    id: "gheorgheni-sunday-evening",
    origin: { lat: 46.7716, lng: 23.6257, label: "Iulius Mall, Gheorgheni" },
    destination: { lat: 46.7623, lng: 23.5887, label: "Grădina Botanică" },
    departAt: "2026-12-13T19:30:00+02:00",
  },
  {
    id: "marasti-friday-night",
    origin: { lat: 46.7797, lng: 23.6141, label: "Piața Mărăști" },
    destination: { lat: 46.7746, lng: 23.5901, label: "Piața Mihai Viteazul" },
    departAt: "2026-12-11T22:00:00+02:00",
  },
];

/** The case's budget plus the variant's direct walk (straight line × 1.3 for streets); null stays null. */
export function variantBudget(caseBudget: number | null, v: Variant): number | null {
  if (caseBudget == null) return null;
  return caseBudget + Math.round((haversineMeters(v.origin.lat, v.origin.lng, v.destination.lat, v.destination.lng) * 1.3) / metersPerMinute());
}
