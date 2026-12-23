/**
 * DOM id of the guest menu's <main> landmark, rendered by MenuFeed and
 * focused by CartSurface when the cart empties and the CartBar trigger it
 * would normally return focus to has unmounted.
 *
 * Shared through this module rather than duplicated as a literal, the same
 * way section-dom-id.ts is the single source for the ids CategoryNav
 * queries against the sections MenuSection renders.
 */
export const MENU_MAIN_ID = "guest-menu-main";
