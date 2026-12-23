import { getRequestLocale } from "@/lib/i18n/server";
import { t } from "@/lib/i18n/t";

// Renders when `resolveTenant` finds nothing and the layout calls
// `notFound()`. That happens before any provider mounts, so there is no
// tenant and no locale context here — `t()` is a plain function, not a
// context read, so it works with an explicit locale instead.
//
// Deliberately unstyled by any tenant theme: this file lives in `app/r/`,
// the parent of `[restaurant]/`, so it renders *above* the tenant layout
// that would otherwise apply `restaurant.theme` as CSS custom properties.
// By construction there is no resolved tenant to theme with here — an
// unknown restaurant slug has no theme to borrow, so neutral, global
// styling (whatever `globals.css`/`@theme` provide) is correct, not a gap
// to fill later.
export default async function RestaurantNotFound() {
  return (
    <main className="flex flex-1 items-center justify-center p-8 text-center">
      <p className="text-sm text-neutral-500">
        {t(await getRequestLocale(), "restaurantNotFound")}
      </p>
    </main>
  );
}
