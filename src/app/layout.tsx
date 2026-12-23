import type { Metadata, Viewport } from "next";
import { Noto_Sans } from "next/font/google";
import { getRequestLocale } from "@/lib/i18n/server";
import { t } from "@/lib/i18n/t";
import "./globals.css";

// Geist (next/font/google's bundled build) ships only latin/latin-ext glyphs,
// no cyrillic — unusable for RU/KK content. Noto Sans is verified in Google's
// own font metadata to cover Kazakh (kk_Cyrl), not just generic Cyrillic.
const notoSans = Noto_Sans({
  variable: "--font-noto-sans",
  subsets: ["latin", "latin-ext", "cyrillic", "cyrillic-ext"],
});

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getRequestLocale();
  return { title: "Ariia", description: t(locale, "siteDescription") };
}

// Explicit export replaces Next's default viewport meta entirely, so
// width/initialScale are restated here rather than omitted — this isn't
// only for CartBar's env(safe-area-inset-bottom): DishSheet's existing
// comment-textarea padding already depends on the same env() value and,
// without viewport-fit=cover, has likely never actually applied any inset.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const locale = await getRequestLocale();
  return (
    <html lang={locale} className={`${notoSans.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col font-sans">{children}</body>
    </html>
  );
}
