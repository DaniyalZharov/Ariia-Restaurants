"use client";

import { useCallback, useRef, useState } from "react";
import type { MenuData } from "@/lib/menu/get-menu";
import type { AcceptedOrder } from "@/lib/order/submit-order";
import { MENU_MAIN_ID } from "@/components/menu/menu-main-id";
import { CartBar } from "./CartBar";
import { CartSheet } from "./CartSheet";

export type CartSurfaceProps = {
  /** Forwarded to CartSheet only, which resolves CartLine.itemId against
   * it. CartSurface itself stays lifecycle-focused and never reads menu or
   * cart data. */
  data: MenuData;
};

/**
 * Owns cart UI lifecycle only: whether CartSheet is open, which element
 * focus returns to when it closes, and the most recently accepted order.
 * Cart domain state stays in CartProvider — overlay state there would
 * re-render every cart consumer on open/close and mix React-UI lifecycle
 * into what is currently pure domain plumbing.
 *
 * The accepted order lives HERE rather than inside CartSheet for one
 * specific reason: a successful submission clears the cart, and the
 * confirmation must outlive that clear. Keeping it at this level also means
 * Step 12 has exactly one place to lift from when it builds the real
 * confirmation experience. It is transient by design — not persisted, not
 * in CartProvider, and not its own context.
 *
 * This component exists at all because src/app/r/[restaurant]/page.tsx is an
 * async Server Component and cannot hold React state itself.
 */
export function CartSurface({ data }: CartSurfaceProps) {
  const [open, setOpen] = useState(false);
  const [acceptedOrder, setAcceptedOrder] = useState<AcceptedOrder | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const handleOpen = useCallback(() => {
    setOpen(true);
  }, []);

  const handleClose = useCallback(() => {
    setOpen(false);
    // Every close path ends here, so this is also where a shown
    // confirmation is retired: the accepted order only has to survive the
    // cart clear and stay visible until the guest is done with it. Leaving
    // it set would make the next cart open straight into a stale
    // confirmation. Step 12 owns any longer-lived behavior.
    setAcceptedOrder(null);

    // The trigger's own DOM connectivity distinguishes the two close paths
    // — no close-reason state is needed. A normal close (×, Escape) leaves
    // the cart non-empty, so CartBar is still mounted and its CTA is the
    // right place to return to. Removing the final line empties the cart —
    // as does clearing it after an accepted order — React unmounts CartBar
    // before the dialog's queued close event runs, and the now-detached
    // trigger sends us to the menu landmark instead of dropping focus to
    // <body>.
    const trigger = triggerRef.current;
    if (trigger && trigger.isConnected) {
      trigger.focus({ preventScroll: true });
      return;
    }

    document.getElementById(MENU_MAIN_ID)?.focus({ preventScroll: true });
  }, []);

  return (
    <>
      <CartBar onOpen={handleOpen} triggerRef={triggerRef} />
      <CartSheet
        data={data}
        open={open}
        acceptedOrder={acceptedOrder}
        onAccepted={setAcceptedOrder}
        onClose={handleClose}
      />
    </>
  );
}
