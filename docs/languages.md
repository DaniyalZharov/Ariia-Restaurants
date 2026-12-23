# Language support

Guests and staff can each choose English, Russian, or Kazakh. English is the default. The language of a submitted order never determines the language of the staff inbox.

## Preferences

The guest picker updates the page immediately. A cookie scoped to `/r` lets the server use the selected language on the next visit. The browser can also import a previous `ariia:locale` setting from local storage.

Staff use a separate cookie scoped to `/staff`. Switching languages preserves the current filter and page. The staff setting belongs to that browser profile, so the next person on a shared laptop may want to change it at sign-in.

## What changes when staff switch languages

New orders store dish names, modifier groups, and option names in all three languages. Changing the wording on the menu later leaves those snapshots intact. Guest notes stay in the original language. Prices use whole tenge and staff timestamps use Almaty time.

Some older orders have only Russian and Kazakh labels. The English inbox displays their saved Russian wording with a notice. For orders without saved labels, the inbox identifies names taken from the current menu. Missing items or options keep their IDs visible. See the [label resolver](../src/lib/orders/staff-order-labels.ts).

## Changing the menu or interface

1. Add interface text to all three [dictionaries](../src/lib/i18n/dictionaries). Russian keys define the TypeScript dictionary shape.
2. For dishes and modifiers, update all three translations in the [restaurant catalog](../src/data/restaurants/ariia). Keep IDs stable.
3. Run `npm test` and `npx tsc --noEmit`. Check the menu, cart, and staff inbox at a narrow phone width. Verify that a language change preserves the selected options, total, and guest note.

The Kazakh copy still needs a native speaker's review before a restaurant rollout.
