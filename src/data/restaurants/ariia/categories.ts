import type { Category } from "@/lib/domain/types";
import { RESTAURANT_ID } from "./restaurant";

// Kazakh category names are prototype copy and need native review before
// any owner-facing demo.

export const CATEGORY_STARTERS_ID = "cat_ariia_starters";
export const CATEGORY_SALADS_ID = "cat_ariia_salads";
export const CATEGORY_MAINS_ID = "cat_ariia_mains";
export const CATEGORY_DESSERTS_ID = "cat_ariia_desserts";
export const CATEGORY_DRINKS_ID = "cat_ariia_drinks";

// "Популярное" is not a stored category — it is derived in the menu layer
// from `badges.includes("popular")`, ordered by category.sortOrder then
// item.sortOrder. Exactly 5 real categories are stored here.
export const categories: Category[] = [
  {
    id: CATEGORY_STARTERS_ID,
    restaurantId: RESTAURANT_ID,
    name: { en: "Appetizers", ru: "Закуски", kk: "Тіскебасарлар" },
    slug: "starters",
    sortOrder: 10,
    isActive: true,
  },
  {
    id: CATEGORY_SALADS_ID,
    restaurantId: RESTAURANT_ID,
    name: { en: "Salads", ru: "Салаты", kk: "Салаттар" },
    slug: "salads",
    sortOrder: 20,
    isActive: true,
  },
  {
    id: CATEGORY_MAINS_ID,
    restaurantId: RESTAURANT_ID,
    name: { en: "Main courses", ru: "Основные блюда", kk: "Негізгі тағамдар" },
    slug: "mains",
    sortOrder: 30,
    isActive: true,
  },
  {
    id: CATEGORY_DESSERTS_ID,
    restaurantId: RESTAURANT_ID,
    name: { en: "Desserts", ru: "Десерты", kk: "Десерттер" },
    slug: "desserts",
    sortOrder: 40,
    isActive: true,
  },
  {
    id: CATEGORY_DRINKS_ID,
    restaurantId: RESTAURANT_ID,
    name: { en: "Drinks", ru: "Напитки", kk: "Сусындар" },
    slug: "drinks",
    sortOrder: 50,
    isActive: true,
  },
];
