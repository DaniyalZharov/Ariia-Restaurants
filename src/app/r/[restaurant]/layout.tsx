import { cookies } from "next/headers";
import { getRequestLocale } from "@/lib/i18n/server";
import { t } from "@/lib/i18n/t";
import { GUEST_COOKIE, isLocale } from "@/lib/i18n/locales";
import { notFound } from "next/navigation";
import { resolveTenant } from "@/lib/tenant/resolve-tenant";
import { TenantProvider } from "@/lib/tenant/TenantProvider";
import { CartProvider } from "@/lib/cart/CartProvider";
import { LocaleProvider } from "@/lib/i18n/LocaleProvider";
import { TableSessionProvider } from "@/lib/session/TableSessionProvider";

export async function generateMetadata() {
  return { title: `Ariia · ${t(await getRequestLocale(), "menuTitle")}` };
}

// Typed by hand rather than the generated `.next/types` ambient `LayoutProps`
// — that directory doesn't exist until a build has run, and depending on it
// broke `tsc --noEmit` once already (see the root layout).
export default async function TenantLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ restaurant: string }>;
}) {
  const { restaurant: slug } = await params;
  const restaurant = await resolveTenant(slug);
  const language = (await cookies()).get(GUEST_COOKIE)?.value;

  if (!restaurant) {
    notFound();
  }

  // Tenant theme values are computed per-request from this restaurant's
  // data and declared exactly ONCE, at :root, via this server-rendered
  // <style> tag — never in globals.css or @theme (which stay neutral
  // defaults shared by every restaurant), and never repeated as a second,
  // inline-style declaration on the wrapper div below.
  //
  // Declaring at :root instead of on the nested wrapper div matters for two
  // reasons:
  //   1. CSS custom properties cascade downward from an ancestor, never
  //      upward. html/body are ANCESTORS of this layout, so a nested div's
  //      inline style can never reach them — only a :root-level
  //      declaration can. Painting html/body's own background here is what
  //      actually fixes the browser canvas: with only a nested box
  //      painting the background, any area outside that box (the native
  //      page canvas during iOS rubber-band overscroll, or any gap before
  //      the tenant subtree paints) falls back to the browser's default
  //      white canvas.
  //   2. Every descendant — the wrapper div, and everything menu-related
  //      under it — still resolves the same seven variables through
  //      ordinary downward inheritance, so nothing below needs its own
  //      copy either.
  //
  // `colorScheme` lives at the same :root scope for the same reason:
  // browsers consult the root-level color-scheme (not a nested subtree's)
  // for native UI chrome like scrollbars/overscroll glow, and for whether
  // to auto-adapt page content for dark mode. It's explicit from
  // restaurant.colorScheme, not inferred from theme.background's
  // brightness.
  //
  // Exact emitted CSS custom properties (the Step 6 styling contract —
  // every menu component references one of these seven literal names
  // verbatim, never a re-derived or re-cased variant):
  //   --background
  //   --surface
  //   --foreground
  //   --muted
  //   --accent
  //   --accent-foreground
  //   --border
  //
  // Values are static, developer-authored Phase 1 data (never end-user
  // input), so interpolating them directly into this CSS string is safe
  // today. If tenant theme data ever becomes admin-editable, this needs
  // sanitizing before it can stay a raw string template — it is
  // deliberately NOT a generic CSS serializer, only these seven known
  // properties are ever emitted.
  const tenantThemeCss = `
    :root {
      --background: ${restaurant.theme.background};
      --surface: ${restaurant.theme.surface};
      --foreground: ${restaurant.theme.foreground};
      --muted: ${restaurant.theme.muted};
      --accent: ${restaurant.theme.accent};
      --accent-foreground: ${restaurant.theme.accentForeground};
      --border: ${restaurant.theme.border};
      color-scheme: ${restaurant.colorScheme};
    }
    html,
    body {
      background: var(--background);
    }
  `;

  return (
    <>
      <style>{tenantThemeCss}</style>
      {/* --category-nav-height is layout geometry, not a tenant color/theme
          token, so it's defined here as its own inherited custom property —
          never inside restaurant.theme — and consumed by CategoryNav (its
          own height) and MenuSection (scroll-margin-top), so both always
          agree on the same single 48px value. */}
      <div className="min-h-dvh bg-[var(--background)] [--category-nav-height:48px]">
        <TenantProvider restaurant={restaurant}>
          {/* LocaleProvider stays OUTSIDE the keyed boundary: the stored
              locale preference is global rather than tenant-scoped, so a
              tenant change has no reason to reset it. */}
          <LocaleProvider
            initialLocale={isLocale(language) ? language : undefined}
            defaultLocale={restaurant.defaultLocale}
          >
            {/* CartProvider sits BELOW TableSessionProvider (Step 10F) so
                cart persistence can read the one validated table-session
                context instead of parsing that localStorage a second time.
                Both are keyed by restaurant.id: a changed key always forces
                React to unmount/remount, independent of whatever Next.js
                does with layout/RSC caching, which keeps both the cart and
                the session's hasHydrated flag strictly tenant-scoped.
                Ids/slugs are passed explicitly rather than read via
                useTenant() internally. */}
            <TableSessionProvider
              key={restaurant.id}
              restaurantSlug={restaurant.slug}
            >
              <CartProvider key={restaurant.id} restaurantId={restaurant.id}>
                {children}
              </CartProvider>
            </TableSessionProvider>
          </LocaleProvider>
        </TenantProvider>
      </div>
    </>
  );
}
