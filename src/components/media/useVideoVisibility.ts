"use client";

import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { mediaVisibilityCoordinator } from "./media-visibility-coordinator";

/**
 * Thin React glue over the shared media-visibility coordinator. This is
 * NOT an independent per-component IntersectionObserver — it registers
 * this instance's element with the one shared observer/coordinator and
 * subscribes to whether the coordinator has granted it a playback slot.
 *
 * `useId()` gives each DishMedia instance a stable identity to register
 * under without requiring an id prop or any coupling to menu/domain data —
 * DishMedia only ever receives a MediaAsset.
 */
export function useVideoVisibility<T extends Element>() {
  const id = useId();
  const ref = useRef<T | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return mediaVisibilityCoordinator.register(id, element);
  }, [id]);

  const shouldPlay = useSyncExternalStore(
    (onChange) => mediaVisibilityCoordinator.subscribe(onChange),
    () => mediaVisibilityCoordinator.isWinner(id),
    () => false, // server snapshot: never playing on the server
  );

  return { ref, shouldPlay };
}
