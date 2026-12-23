import type { ConfiguredDish } from "@/components/dish/types";
import { createCartLine, getCartLineTotal } from "./cart-line";
import {
  MAX_CART_LINE_QUANTITY,
  type AddCartResult,
  type CartLine,
} from "./types";

/**
 * The only place "may this addition enter the cart, and does it merge with
 * an existing line" is decided — a pure function so it's usable and
 * testable with no React involved. Rejections return the exact same
 * `lines` reference (never a copy), so a caller checking `nextLines !==
 * lines` can tell a no-op from a real change without inspecting `result`.
 */
export function addToCart(
  lines: CartLine[],
  configuredDish: ConfiguredDish,
  currentRestaurantId: string,
): { lines: CartLine[]; result: AddCartResult } {
  if (configuredDish.restaurantId !== currentRestaurantId) {
    return { lines, result: { ok: false, reason: "restaurant_mismatch" } };
  }

  const { quantity } = configuredDish;
  if (
    !Number.isFinite(quantity) ||
    !Number.isInteger(quantity) ||
    quantity <= 0
  ) {
    return { lines, result: { ok: false, reason: "invalid_quantity" } };
  }

  const candidate = createCartLine(configuredDish);
  const existingIndex = lines.findIndex((line) => line.key === candidate.key);

  if (existingIndex === -1) {
    const capped = candidate.quantity > MAX_CART_LINE_QUANTITY;
    const newLine: CartLine = capped
      ? { ...candidate, quantity: MAX_CART_LINE_QUANTITY }
      : candidate;
    return {
      lines: [...lines, newLine],
      result: { ok: true, key: newLine.key, capped },
    };
  }

  const existing = lines[existingIndex];
  const requestedFinal = existing.quantity + candidate.quantity;
  const finalQuantity = Math.min(requestedFinal, MAX_CART_LINE_QUANTITY);
  const capped = requestedFinal > MAX_CART_LINE_QUANTITY;

  if (finalQuantity === existing.quantity) {
    // Existing line was already at the cap (99) and stays there — nothing
    // in state actually changes, so the original reference is returned,
    // but the result still reports the canonical key and capped:true.
    return { lines, result: { ok: true, key: existing.key, capped } };
  }

  const updatedLine: CartLine = { ...existing, quantity: finalQuantity };
  const nextLines = lines.slice();
  nextLines[existingIndex] = updatedLine;

  return {
    lines: nextLines,
    result: { ok: true, key: updatedLine.key, capped },
  };
}

export function incrementLine(lines: CartLine[], key: string): CartLine[] {
  const index = lines.findIndex((line) => line.key === key);
  if (index === -1) return lines;

  const existing = lines[index];
  if (existing.quantity >= MAX_CART_LINE_QUANTITY) return lines;

  const nextLines = lines.slice();
  nextLines[index] = { ...existing, quantity: existing.quantity + 1 };
  return nextLines;
}

// Never removes at quantity 1 — removal is explicit via removeLine only.
export function decrementLine(lines: CartLine[], key: string): CartLine[] {
  const index = lines.findIndex((line) => line.key === key);
  if (index === -1) return lines;

  const existing = lines[index];
  if (existing.quantity <= 1) return lines;

  const nextLines = lines.slice();
  nextLines[index] = { ...existing, quantity: existing.quantity - 1 };
  return nextLines;
}

export function removeLine(lines: CartLine[], key: string): CartLine[] {
  const index = lines.findIndex((line) => line.key === key);
  if (index === -1) return lines;
  return lines.filter((line) => line.key !== key);
}

export function clearCart(lines: CartLine[]): CartLine[] {
  return lines.length === 0 ? lines : [];
}

export function getTotalQuantity(lines: CartLine[]): number {
  return lines.reduce((sum, line) => sum + line.quantity, 0);
}

export function getSubtotal(lines: CartLine[]): number {
  return lines.reduce((sum, line) => sum + getCartLineTotal(line), 0);
}
