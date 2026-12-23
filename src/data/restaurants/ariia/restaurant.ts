import type { Restaurant } from "@/lib/domain/types";

/** Referenced by categories.ts and menu-items.ts so the id lives in one place. */
export const RESTAURANT_ID = "rst_ariia";

export const restaurant: Restaurant = {
  id: RESTAURANT_ID,
  slug: "ariia",
  name: "Ariia",
  subtitle: {
    en: "Contemporary cuisine · Almaty",
    ru: "Современная кухня · Алматы",
    kk: "Заманауи ас үйі · Алматы",
  },
  currency: "KZT",
  defaultLocale: "en",
  supportedLocales: ["en", "ru", "kk"],
  colorScheme: "dark",
  // Ariia is our controlled demo tenant, so this is allowed to be true.
  // Real restaurant tenants must remain false until service requests are
  // genuinely delivered to staff (Step 9G is a prototype boundary only).
  serviceRequestsEnabled: true,
  theme: {
    background: "#0E0D0C",
    surface: "#161513",
    foreground: "#F5F2EC",
    muted: "#9A948A",
    accent: "#C8A96A",
    accentForeground: "#14120F",
    border: "#2A2724",
  },
};
