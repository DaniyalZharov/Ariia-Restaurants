import type { MenuItem } from "@/lib/domain/types";
import { RESTAURANT_ID } from "./restaurant";
import {
  CATEGORY_STARTERS_ID,
  CATEGORY_SALADS_ID,
  CATEGORY_MAINS_ID,
  CATEGORY_DESSERTS_ID,
  CATEGORY_DRINKS_ID,
} from "./categories";

// All EN/RU/KK copy below is prototype text. Kazakh in particular needs native
// review before any owner-facing demo — it has not been checked by a native
// speaker. Prices are integer KZT, zero minor units (5490 means 5 490 ₸).
//
// Exactly 3 dishes carry `videoUrl` (beshbarmak, ribeye-steak,
// chocolate-fondant); every other dish is poster-only. Exactly 1 dish
// (grilled-dorado) is `isActive: false`. Exactly 1 active, non-Popular dish
// (roasted-vegetables-salad) is `isAvailable: false` — Step 9F's permanent
// demo of a temporarily-unavailable-but-still-listed item.
export const menuItems: MenuItem[] = [
  {
    id: "itm_ariia_beef_tartare",
    restaurantId: RESTAURANT_ID,
    categoryId: CATEGORY_STARTERS_ID,
    slug: "beef-tartare",
    name: { en: "Beef Tartare", ru: "Тартар из говядины", kk: "Сиыр етінен тартар" },
    description: {
      en: "Hand-chopped beef, capers, egg yolk and toast.",
      ru: "Рубленая говядина, каперсы, желток, тосты.",
      kk: "Ұсақталған сиыр еті, каперс, жұмыртқа сарысы, тост.",
    },
    price: 5490,
    media: { posterUrl: "/media/ariia/beef-tartare/poster.png" },
    badges: ["chef"],
    isActive: true,
    isAvailable: true,
    sortOrder: 10,
  },
  {
    id: "itm_ariia_baursaki_cheese",
    restaurantId: RESTAURANT_ID,
    categoryId: CATEGORY_STARTERS_ID,
    slug: "baursaki-cheese",
    name: {
      en: "Baursaki with Cheese and Herbs",
      ru: "Баурсаки с сыром и зеленью",
      kk: "Ірімшік пен көк қосылған бауырсақ",
    },
    description: {
      en: "Warm Kazakh fried dough with cheese and fresh herbs.",
      ru: "Тёплые баурсаки с сыром и зеленью.",
      kk: "Ірімшік пен көк қосылған жылы бауырсақ.",
    },
    price: 2490,
    media: { posterUrl: "/media/ariia/baursaki-cheese/poster.png" },
    badges: ["popular"],
    isActive: true,
    isAvailable: true,
    sortOrder: 20,
  },
  {
    id: "itm_ariia_salmon_salad",
    restaurantId: RESTAURANT_ID,
    categoryId: CATEGORY_SALADS_ID,
    slug: "salmon-salad",
    name: {
      en: "Seared Salmon Salad",
      ru: "Салат с обожжённым лососем",
      kk: "Аздап қуырылған албырт қосылған салат",
    },
    description: {
      en: "Seared salmon, arugula, avocado and citrus dressing.",
      ru: "Обожжённый лосось, руккола, авокадо, цитрусовая заправка.",
      kk: "Аздап қуырылған албырт, руккола, авокадо, цитрус тұздығы.",
    },
    price: 6290,
    media: { posterUrl: "/media/ariia/salmon-salad/poster.png" },
    badges: ["popular"],
    isActive: true,
    isAvailable: true,
    sortOrder: 10,
  },
  {
    id: "itm_ariia_roasted_vegetables_salad",
    restaurantId: RESTAURANT_ID,
    categoryId: CATEGORY_SALADS_ID,
    slug: "roasted-vegetables-salad",
    name: {
      en: "Roasted Vegetable Salad",
      ru: "Салат из печёных овощей",
      kk: "Пісірілген көкөніс салаты",
    },
    description: {
      en: "Roasted vegetables, feta and pine nuts.",
      ru: "Печёные овощи, сыр фета, кедровые орехи.",
      kk: "Пісірілген көкөністер, фета ірімшігі, балқарағай жаңғағы.",
    },
    price: 4190,
    media: { posterUrl: "/media/ariia/roasted-vegetables-salad/poster.png" },
    badges: [],
    isActive: true,
    // Step 9F permanent demo state: the one active, non-Popular dish that
    // is temporarily unavailable — proves an available category can still
    // contain an unorderable item without the category itself vanishing.
    isAvailable: false,
    sortOrder: 20,
  },
  {
    id: "itm_ariia_beshbarmak",
    restaurantId: RESTAURANT_ID,
    categoryId: CATEGORY_MAINS_ID,
    slug: "beshbarmak",
    name: { en: "Veal Beshbarmak", ru: "Бешбармак из телятины", kk: "Бұзау етінен бешбармақ" },
    description: {
      en: "Veal with handmade noodles and onion sauce.",
      ru: "Телятина, домашнее тесто, луковый соус.",
      kk: "Бұзау еті, үй қамыры, пияз тұздығы.",
    },
    price: 7990,
    media: {
      posterUrl: "/media/ariia/beshbarmak/poster.png",
      videoUrl: "/media/ariia/beshbarmak/clip.mp4",
    },
    badges: ["popular", "chef"],
    isActive: true,
    isAvailable: true,
    sortOrder: 10,
    // Step 9A demo modifiers — one of exactly 3 dishes exercising the
    // modifier domain model. "portion" ships a default (Standard); "extra"
    // is a genuinely optional single add-on with no default.
    modifierGroups: [
      {
        id: "portion",
        name: { en: "Portion size", ru: "Порция", kk: "Порция" },
        minSelections: 1,
        maxSelections: 1,
        options: [
          {
            id: "standard",
            name: { en: "Regular", ru: "Стандартная", kk: "Стандартты" },
            priceDelta: 0,
            isDefault: true,
          },
          {
            id: "large",
            name: { en: "Large", ru: "Большая", kk: "Үлкен" },
            priceDelta: 1500,
          },
        ],
      },
      {
        id: "extra",
        name: { en: "Extras", ru: "Дополнительно", kk: "Қосымша" },
        minSelections: 0,
        maxSelections: 1,
        options: [
          {
            id: "extra-meat",
            name: { en: "Extra meat", ru: "Дополнительное мясо", kk: "Қосымша ет" },
            priceDelta: 1200,
          },
        ],
      },
    ],
  },
  {
    id: "itm_ariia_ribeye_steak",
    restaurantId: RESTAURANT_ID,
    categoryId: CATEGORY_MAINS_ID,
    slug: "ribeye-steak",
    name: { en: "Charcoal-Grilled Ribeye", ru: "Рибай на углях", kk: "Көмірде піскен рибай" },
    description: {
      en: "Charcoal-grilled ribeye with black pepper sauce.",
      ru: "Стейк рибай на углях, соус из чёрного перца.",
      kk: "Көмірде пісірілген рибай стейк, қара бұрыш тұздығы.",
    },
    price: 13900,
    media: {
      posterUrl: "/media/ariia/ribeye-steak/poster.png",
      videoUrl: "/media/ariia/ribeye-steak/clip.mp4",
    },
    badges: ["chef"],
    isActive: true,
    isAvailable: true,
    sortOrder: 20,
    // Step 9A demo modifiers — deliberately exercises all three shapes:
    // "doneness" is required with NO default (the guest must actively
    // choose — see ModifierGroup's doc comment in lib/domain/types.ts),
    // "sauce" is optional single-choice, "extras" is optional
    // multiple-choice with a binding max (2 of 3 options).
    modifierGroups: [
      {
        id: "doneness",
        name: { en: "Doneness", ru: "Прожарка", kk: "Қуырылу дәрежесі" },
        minSelections: 1,
        maxSelections: 1,
        options: [
          {
            id: "medium-rare",
            name: { en: "Medium rare", ru: "Медиум рэйр", kk: "Медиум рэйр" },
            priceDelta: 0,
          },
          {
            id: "medium",
            name: { en: "Medium", ru: "Медиум", kk: "Медиум" },
            priceDelta: 0,
          },
          {
            id: "medium-well",
            name: { en: "Medium well", ru: "Медиум велл", kk: "Медиум велл" },
            priceDelta: 0,
          },
        ],
      },
      {
        id: "sauce",
        name: { en: "Sauce", ru: "Соус", kk: "Тұздық" },
        minSelections: 0,
        maxSelections: 1,
        options: [
          {
            id: "pepper-sauce",
            name: { en: "Peppercorn sauce", ru: "Перечный соус", kk: "Бұрыш тұздығы" },
            priceDelta: 0,
          },
          {
            id: "mushroom-sauce",
            name: { en: "Mushroom sauce", ru: "Грибной соус", kk: "Саңырауқұлақ тұздығы" },
            priceDelta: 400,
          },
        ],
      },
      {
        id: "extras",
        name: { en: "Extras", ru: "Дополнительно", kk: "Қосымша" },
        minSelections: 0,
        maxSelections: 2,
        options: [
          {
            id: "grilled-vegetables",
            name: { en: "Grilled vegetables", ru: "Овощи гриль", kk: "Грильдегі көкөністер" },
            priceDelta: 1200,
          },
          {
            id: "extra-sauce",
            name: { en: "Extra sauce", ru: "Дополнительный соус", kk: "Қосымша тұздық" },
            priceDelta: 400,
          },
          {
            id: "mashed-potatoes",
            name: { en: "Mashed potatoes", ru: "Картофельное пюре", kk: "Картоп пюресі" },
            priceDelta: 900,
          },
        ],
      },
    ],
  },
  {
    id: "itm_ariia_beef_lagman",
    restaurantId: RESTAURANT_ID,
    categoryId: CATEGORY_MAINS_ID,
    slug: "beef-lagman",
    name: { en: "Beef Lagman", ru: "Лагман с говядиной", kk: "Сиыр еті қосылған лағман" },
    description: {
      en: "Hand-pulled noodles with beef and bell peppers.",
      ru: "Тянутая лапша, говядина, болгарский перец.",
      kk: "Созылған кеспе, сиыр еті, тәтті бұрыш.",
    },
    price: 5490,
    media: { posterUrl: "/media/ariia/beef-lagman/poster.png" },
    badges: ["popular"],
    isActive: true,
    isAvailable: true,
    sortOrder: 30,
  },
  {
    id: "itm_ariia_grilled_dorado",
    restaurantId: RESTAURANT_ID,
    categoryId: CATEGORY_MAINS_ID,
    slug: "grilled-dorado",
    name: { en: "Grilled Sea Bream", ru: "Дорадо на гриле", kk: "Грильдегі дорадо" },
    description: {
      en: "Grilled sea bream with lemon and herb butter.",
      ru: "Дорадо на гриле, лимон, масло с зеленью.",
      kk: "Грильдегі дорадо, лимон, шөпті май.",
    },
    price: 9490,
    media: { posterUrl: "/media/ariia/grilled-dorado/poster.jpg" },
    badges: [],
    isActive: false,
    // Not guest-visible either way (isActive:false already hides it), but
    // the model requires this explicitly on every fixture regardless.
    isAvailable: true,
    sortOrder: 40,
  },
  {
    id: "itm_ariia_honey_cake",
    restaurantId: RESTAURANT_ID,
    categoryId: CATEGORY_DESSERTS_ID,
    slug: "honey-cake",
    name: { en: "Medovik", ru: "Медовик", kk: "Бал торты" },
    description: {
      en: "Layers of honey cake with sour cream frosting.",
      ru: "Медовые коржи, сметанный крем.",
      kk: "Бал қабаттары, қаймақ кремі.",
    },
    price: 3290,
    media: { posterUrl: "/media/ariia/honey-cake/poster.png" },
    badges: ["popular"],
    isActive: true,
    isAvailable: true,
    sortOrder: 10,
  },
  {
    id: "itm_ariia_chocolate_fondant",
    restaurantId: RESTAURANT_ID,
    categoryId: CATEGORY_DESSERTS_ID,
    slug: "chocolate-fondant",
    name: { en: "Chocolate Lava Cake", ru: "Шоколадный фондан", kk: "Шоколад фонданы" },
    description: {
      en: "Warm chocolate cake with a molten center.",
      ru: "Тёплый шоколадный кекс с жидкой серединой.",
      kk: "Ортасы сұйық жылы шоколад кексі.",
    },
    price: 3690,
    media: {
      posterUrl: "/media/ariia/chocolate-fondant/poster.png",
      videoUrl: "/media/ariia/chocolate-fondant/clip.mp4",
    },
    badges: [],
    isActive: true,
    isAvailable: true,
    sortOrder: 20,
  },
  {
    id: "itm_ariia_sea_buckthorn_tea",
    restaurantId: RESTAURANT_ID,
    categoryId: CATEGORY_DRINKS_ID,
    slug: "sea-buckthorn-tea",
    name: { en: "Sea Buckthorn Tea", ru: "Облепиховый чай", kk: "Шырғанақ шайы" },
    description: {
      en: "Sea buckthorn, ginger and honey. Served in a 700 mL teapot.",
      ru: "Облепиха, имбирь, мёд. Чайник 700 мл.",
      kk: "Шырғанақ, зімбір, бал. Шәйнек 700 мл.",
    },
    price: 2490,
    media: { posterUrl: "/media/ariia/sea-buckthorn-tea/poster.png" },
    badges: ["new"],
    isActive: true,
    isAvailable: true,
    sortOrder: 10,
  },
  {
    id: "itm_ariia_homemade_lemonade",
    restaurantId: RESTAURANT_ID,
    categoryId: CATEGORY_DRINKS_ID,
    slug: "homemade-lemonade",
    name: { en: "House Lemonade", ru: "Домашний лимонад", kk: "Үйде дайындалған лимонад" },
    description: {
      en: "Lemon, mint and sparkling water. 400 mL.",
      ru: "Лимон, мята, содовая. 400 мл.",
      kk: "Лимон, жалбыз, содалы су. 400 мл.",
    },
    price: 2190,
    media: { posterUrl: "/media/ariia/homemade-lemonade/poster.png" },
    badges: [],
    isActive: true,
    isAvailable: true,
    sortOrder: 20,
    // Step 9A demo modifiers — third of exactly 3 dishes exercising the
    // modifier domain model: a required single choice with a default.
    modifierGroups: [
      {
        id: "size",
        name: { en: "Size", ru: "Размер", kk: "Көлемі" },
        minSelections: 1,
        maxSelections: 1,
        options: [
          {
            id: "400ml",
            name: { en: "400 mL", ru: "400 мл", kk: "400 мл" },
            priceDelta: 0,
            isDefault: true,
          },
          {
            id: "700ml",
            name: { en: "700 mL", ru: "700 мл", kk: "700 мл" },
            priceDelta: 800,
          },
        ],
      },
    ],
  },
];
