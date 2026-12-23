import { StaffLanguage } from "@/components/staff/StaffLanguage";
import { getStaffLocale } from "@/lib/i18n/server";
import { t } from "@/lib/i18n/t";
import type { ReactNode } from "react";
import type { Viewport } from "next";

/**
 * Staff chrome only — deliberately NO session check.
 *
 * The login page lives under this layout too, so requiring a session here
 * would make signing in impossible. Authorization belongs to the
 * `(protected)` route group's layout and, more importantly, to the data
 * access layer each page calls: a layout check alone is not authorization.
 *
 * Neutral styling rather than tenant tokens: this surface is Ariia's, not a
 * restaurant's, and it is reached before any restaurant is known.
 */

/**
 * The staff page background, as one literal used in all three places that
 * need it: the browser canvas, the page box, and Safari's chrome tint.
 *
 * A literal rather than Tailwind's `neutral-950` utility because
 * `theme-color` needs a concrete value in a meta tag and cannot read a CSS
 * variable. `#0a0a0a` is exactly what `--color-neutral-950` resolves to in
 * the built stylesheet, so this is a no-op visually — and keeping one literal
 * means the canvas, the box and the chrome cannot drift to three near-blacks.
 */
export async function generateMetadata() {
  return { title: `Ariia · ${t(await getStaffLocale(), "staffTitle")}` };
}

const STAFF_BACKGROUND = "#0a0a0a";

/**
 * Tints Safari's translucent chrome to match the page.
 *
 * Viewport objects from multiple segments are shallowly merged, with later
 * segments replacing duplicate keys — so declaring only `themeColor` here
 * keeps the root layout's `width`, `initialScale` and, critically,
 * `viewportFit: "cover"`. Guest routes never see this value, because they do
 * not render under this layout.
 */
export const viewport: Viewport = {
  themeColor: STAFF_BACKGROUND,
};

/**
 * Paints the browser CANVAS, not just a box — which is the actual fix for the
 * white strips behind the iPhone status bar and Safari's bottom controls.
 *
 * Nothing painted `html`/`body` on staff routes: `globals.css` sets only
 * `height: 100%`, the root layout sets no background, and this layout's
 * `div` is a nested box. Combined with the root layout's
 * `viewportFit: "cover"` — which deliberately extends the page under the
 * status bar and the home indicator so the guest UI can use safe-area insets
 * — any area outside that box showed the browser's default white canvas.
 *
 * This is the same technique and the same reasoning the tenant layout already
 * uses for guest routes (see its comment about the native page canvas during
 * iOS rubber-band overscroll). The rule is global CSS, but it is only ever
 * emitted while a staff route is rendering, so a restaurant's own
 * `html, body { background: var(--background) }` is untouched: guest pages do
 * not render under this layout, and no tenant theme is overridden.
 *
 * `color-scheme: dark` is here for the same reason the tenant layout sets it
 * at `:root`: browsers consult it for native chrome — overscroll glow,
 * scrollbars, and the default rendering of the login form's own inputs — and
 * it must be explicit rather than inferred from the background's brightness.
 */
const staffCanvasCss = `
  html,
  body {
    background: ${STAFF_BACKGROUND};
    color-scheme: dark;
  }
`;

export default function StaffLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <style>{staffCanvasCss}</style>
      {/* Still painted on the box as well: the canvas rule covers the area
          outside it, and this covers the box itself even before the style
          above applies. Same literal, so there is no seam between them. */}
      <div
        className="min-h-dvh text-neutral-100"
        style={{ background: STAFF_BACKGROUND }}
      >
        <StaffLanguage />
        {children}
      </div>
    </>
  );
}
