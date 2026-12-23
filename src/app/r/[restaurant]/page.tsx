import { notFound } from "next/navigation";
import { resolveTenant } from "@/lib/tenant/resolve-tenant";
import { getMenu } from "@/lib/menu/get-menu";
import { MenuHeader } from "@/components/menu/MenuHeader";
import { CategoryNav } from "@/components/menu/CategoryNav";
import { MenuFeed } from "@/components/menu/MenuFeed";
import { ServiceActions } from "@/components/service/ServiceActions";
import { CartSurface } from "@/components/cart/CartSurface";

// Resolves the tenant a second time even though the parent layout already
// did — acceptable per Step 6B scope, not worth a shared cache() yet.
export default async function MenuPage({
  params,
}: {
  params: Promise<{ restaurant: string }>;
}) {
  const { restaurant: slug } = await params;
  const restaurant = await resolveTenant(slug);

  if (!restaurant) {
    notFound();
  }

  const menu = await getMenu(restaurant);

  return (
    <>
      <MenuHeader />
      {/* Step 9G: independent sibling, not part of MenuHeader — provisional
          placement until Step 10's persistent cart surface exists. Renders
          nothing itself unless the tenant allows it and a fresh table
          session exists. */}
      <ServiceActions />
      {/* CategoryNav's sticky containing block must span the entire menu
          feed, not stop short partway through it — so CategoryNav and
          MenuFeed share this one explicit wrapper (MenuHeader stays
          outside it, and stays non-sticky). No overflow/height/width
          constraint here: it grows to exactly CategoryNav + MenuFeed's
          natural height and stays full width. */}
      <div className="relative w-full">
        <CategoryNav data={menu} />
        <MenuFeed data={menu} />
      </div>
      {/* Owns cart UI lifecycle (CartBar + CartSheet open state) — this
          page is a Server Component and cannot hold that state itself.
          Renders nothing visible while the cart is empty. */}
      <CartSurface data={menu} />
    </>
  );
}
