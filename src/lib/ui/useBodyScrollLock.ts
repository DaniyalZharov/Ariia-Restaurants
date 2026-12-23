import { useEffect } from "react";

/**
 * Locks background page scrolling while `locked` is true, and restores the
 * exact scroll position the page was at when the lock engaged.
 *
 * The simpler overflow:hidden-only approach was tried first and FAILED
 * physical-iPhone testing — closing the overlay returned the page to the top
 * instead of where it was opened. This is the fixed-body lock that replaced
 * it: capture the exact scroll position up front, pin the body with
 * position:fixed offset by that amount, and restore explicitly on unlock
 * rather than relying on the browser to preserve anything on its own.
 *
 * NOT REENTRANT. It assumes exactly one consumer holds the lock at a time:
 * each lock captures and later restores the body's previous inline styles,
 * so two overlapping consumers would have the second one capture the FIRST
 * one's locked styles as its "previous" values and restore those on unlock,
 * leaving the page permanently frozen. That assumption is intentionally
 * valid for Ariia — the product rule is that DishSheet and CartSheet are
 * never open at the same time. There is deliberately no reference counting
 * or lock stack here; if two overlays ever genuinely need to coexist, that
 * is a product decision to revisit before this hook is made reentrant.
 */
export function useBodyScrollLock(locked: boolean): void {
  useEffect(() => {
    if (!locked) return;

    const scrollY = window.scrollY;
    const { documentElement, body } = document;

    const previousHtmlOverflow = documentElement.style.overflow;
    const previousBodyOverflow = body.style.overflow;
    const previousBodyPosition = body.style.position;
    const previousBodyTop = body.style.top;
    const previousBodyLeft = body.style.left;
    const previousBodyRight = body.style.right;
    const previousBodyWidth = body.style.width;
    const previousBodyHeight = body.style.height;

    documentElement.style.overflow = "hidden";
    body.style.overflow = "hidden";
    body.style.position = "fixed";
    body.style.top = `-${scrollY}px`;
    body.style.left = "0";
    body.style.right = "0";
    body.style.width = "100%";
    // globals.css declares `html, body { height: 100% }`. Once body is
    // position:fixed that 100% resolves against the VIEWPORT, so the body box
    // becomes exactly one screen tall at top:-scrollY — and the overflow:hidden
    // above then clips the page to it. Past one screenful of scroll the clip
    // rect no longer intersects the viewport and none of the page is painted,
    // leaving only the canvas behind the overlay. Auto height makes the box as
    // tall as its content again, so the page stays painted where it was at any
    // scroll offset.
    body.style.height = "auto";

    return () => {
      documentElement.style.overflow = previousHtmlOverflow;
      body.style.overflow = previousBodyOverflow;
      body.style.position = previousBodyPosition;
      body.style.top = previousBodyTop;
      body.style.left = previousBodyLeft;
      body.style.right = previousBodyRight;
      body.style.width = previousBodyWidth;
      body.style.height = previousBodyHeight;
      // Removing position:fixed drops the page back to wherever the
      // (now-unfrozen) document's own scroll offset happens to be, not
      // necessarily Y — this explicit, non-smooth restore is what actually
      // returns the guest to where they opened the overlay from.
      window.scrollTo(0, scrollY);
    };
  }, [locked]);
}
