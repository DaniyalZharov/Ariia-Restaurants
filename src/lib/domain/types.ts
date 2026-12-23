import type { Locale } from "../i18n/locales";

export type LocalizedText = Record<Locale, string>;

export type MediaAsset = {
  posterUrl: string;
  videoUrl?: string;
  webmUrl?: string;
};

export type Badge = "popular" | "new" | "chef";

export type Restaurant = {
  id: string;
  slug: string;
  name: string;
  subtitle: LocalizedText;
  logoUrl?: string;
  currency: "KZT";
  defaultLocale: Locale;
  supportedLocales: Locale[];
  // Browser/native UI rendering intent (scrollbars, form controls, the
  // browser's own dark-mode content adaptation) — a sibling of `theme`,
  // not a member of it, because `theme` holds arbitrary color tokens while
  // this is a single rendering-mode flag. Authored explicitly per
  // restaurant, never inferred from theme.background's brightness.
  colorScheme: "dark" | "light";
  theme: Record<string, string>;
  // Product guarantee, not a visual preference: true means this tenant may
  // expose guest-facing service-request UI (Call Waiter / Request Bill) and
  // the API will accept requests for it; false means both stay hidden and
  // rejected. Required, strict `=== true` check wherever it's enforced — no
  // optional/inferred-default. Real (non-demo) tenants must stay false until
  // requests are genuinely delivered to staff.
  serviceRequestsEnabled: boolean;
};

export type Category = {
  id: string;
  restaurantId: string;
  name: LocalizedText;
  slug: string;
  sortOrder: number;
  isActive: boolean;
};

export type ModifierOption = {
  id: string;
  name: LocalizedText;
  priceDelta: number;
  isDefault?: boolean;
};

/**
 * Selection behavior is fully derived from minSelections/maxSelections —
 * there is no separate `required` flag or `type: "radio" | "checkbox"`.
 * 1/1 = required single choice, 0/1 = optional single choice, 0/N (N>1) =
 * optional multiple choice, M/N (M>0, N>1) = required multiple choice.
 *
 * A required group (minSelections > 0) may have zero default options.
 * Defaults are convenience values and are not required to satisfy
 * minSelections before user interaction.
 *
 * `id` only needs to be unique within the owning MenuItem; each option's
 * `id` only needs to be unique within that ModifierGroup. Array position
 * (both `modifierGroups` on MenuItem and `options` here) is the
 * authoritative display order — there is no separate sortOrder field.
 */
export type ModifierGroup = {
  id: string;
  name: LocalizedText;
  minSelections: number;
  maxSelections: number;
  options: ModifierOption[];
};

export type MenuItem = {
  id: string;
  restaurantId: string;
  categoryId: string;
  slug: string;
  name: LocalizedText;
  description: LocalizedText;
  price: number;
  media: MediaAsset;
  badges: Badge[];
  isActive: boolean;
  // isActive = published in the guest menu at all. isAvailable = currently
  // orderable right now. An active-but-unavailable item still shows in its
  // canonical category (temporarily unavailable), but is excluded from
  // Popular and is non-interactive. Required, not optional: every fixture
  // must state this explicitly, even one that's already isActive:false and
  // therefore not guest-visible either way.
  isAvailable: boolean;
  sortOrder: number;
  modifierGroups?: ModifierGroup[];
};

export type TableSession = {
  restaurantSlug: string;
  tableCode: string;
  startedAt: number;
};
