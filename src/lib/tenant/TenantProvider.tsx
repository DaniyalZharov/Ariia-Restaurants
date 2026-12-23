"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { Restaurant } from "@/lib/domain/types";

// `restaurant` is passed in from a Server Component as a plain, JSON-safe
// object — that's what makes this prop crossing the server/client boundary
// work today. Keep provider props plain data. Restaurant must never gain a
// function or a class instance; a richer value such as a Date should be
// re-checked against this boundary before it's added, rather than assumed
// safe or assumed broken.
const TenantContext = createContext<Restaurant | null>(null);

export function TenantProvider({
  restaurant,
  children,
}: {
  restaurant: Restaurant;
  children: ReactNode;
}) {
  return (
    <TenantContext.Provider value={restaurant}>
      {children}
    </TenantContext.Provider>
  );
}

export function useTenant(): Restaurant {
  const context = useContext(TenantContext);
  if (!context) {
    throw new Error("useTenant must be used within a TenantProvider");
  }
  return context;
}
