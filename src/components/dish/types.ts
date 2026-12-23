/**
 * DishSheet's output/boundary object — NOT yet a cart/domain type. No line
 * id, no random UUID, no totalPrice, no localized name/image snapshot:
 * restaurantId + itemId identify the menu item canonically, and a future
 * server/POS must re-price from those ids rather than trust unitPrice as
 * authoritative order pricing. This is a client display snapshot only.
 */
export type ConfiguredDish = {
  restaurantId: string;
  itemId: string;
  quantity: number;
  selectedModifiers: Array<{
    groupId: string;
    optionIds: string[];
  }>;
  comment?: string;
  unitPrice: number;
};
