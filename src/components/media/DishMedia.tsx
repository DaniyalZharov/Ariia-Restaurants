"use client";

import { usePrefersReducedMotion } from "@/lib/ui/use-prefers-reduced-motion";
import { useEffect, useRef, useState } from "react";
import type { MediaAsset } from "@/lib/domain/types";
import { useVideoVisibility } from "./useVideoVisibility";

function cx(...classes: Array<string | false | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

export type DishMediaProps = {
  /** From the domain layer only — never a MenuItem or restaurant data. */
  media: MediaAsset;
  /** Accessible text for the poster image; the caller supplies the dish
   * name since DishMedia doesn't know about LocalizedText or locale. */
  alt: string;
  className?: string;
};

/**
 * Poster-first, video-optional dish media block. Fixed 4:5 box, full-bleed
 * object-cover, no card wrapper/shadow/gradient — restaurant-agnostic by
 * design (no Ariia-specific logic lives here; theming comes from CSS
 * custom properties set by the tenant layout).
 */
export function DishMedia({ media, alt, className }: DishMediaProps) {
  const { ref, shouldPlay } = useVideoVisibility<HTMLDivElement>();
  const [posterFailed, setPosterFailed] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const prefersReducedMotion = usePrefersReducedMotion();

  // Reduced motion: the <video> branch below is never rendered at all, not
  // rendered-and-hidden. That's also what suppresses the poster-to-video
  // crossfade in reduced-motion mode — there is no video element for
  // there to be a transition with, so the poster is simply the complete,
  // final rendering.
  const canAttemptVideo =
    Boolean(media.videoUrl) && !videoFailed && !prefersReducedMotion;

  // The coordinator's "winner" slot is revoked immediately when this dish
  // stops being the shared coordinator's choice — either because it left
  // the eligible region, or because a meaningfully closer-to-center dish
  // won the slot instead. On revoke, the <video> element is UNMOUNTED
  // (not paused-and-hidden): this is a deliberate tradeoff. Our clips are
  // short (3-6s) decorative loops, so releasing the element's decode and
  // network resources — keeping actual resource ownership aligned with
  // the "max 3 playing at once" policy — matters more than preserving
  // playback position. If this dish regains a slot later, a fresh <video>
  // mounts and playback restarts from frame zero. No grace period, no
  // delayed unmount, no retry timer: the poster (which never unmounts) is
  // immediately and fully visible the instant the slot is revoked.
  const isVideoMounted = canAttemptVideo && shouldPlay;

  return (
    <div
      ref={ref}
      className={cx(
        "relative aspect-[4/5] overflow-hidden bg-[var(--surface)]",
        className,
      )}
    >
      {/* Poster: the permanent base layer and the fallback of last resort.
          It never unmounts on its own — only a load error replaces it,
          and even then with an intentional neutral fill, never a browser
          broken-image icon. */}
      {!posterFailed ? (
        // eslint-disable-next-line @next/next/no-img-element -- deliberate: see Step 5 proposal for the next/image vs img tradeoff.
        <img
          src={media.posterUrl}
          alt={alt}
          loading="lazy"
          className="absolute inset-0 h-full w-full object-cover"
          onError={() => setPosterFailed(true)}
        />
      ) : (
        <div aria-hidden className="absolute inset-0 bg-[var(--surface)]" />
      )}

      {isVideoMounted && (
        <DishVideo media={media} onError={() => setVideoFailed(true)} />
      )}
    </div>
  );
}

// Each playback slot starts hidden until this video actually plays.
function DishVideo({ media, onError }: { media: MediaAsset; onError: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [hasStartedPlaying, setHasStartedPlaying] = useState(false);

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;
    videoEl.play().catch(() => {
      // Autoplay denied (permissions policy, iOS Low Power Mode, etc).
      // Caught and silenced deliberately — the poster is already the only
      // thing visible, so there is nothing to recover or roll back.
    });
  }, []);

  return (
    <video
      ref={videoRef}
      muted
      loop
      playsInline
      // metadata avoids iOS Safari winners remaining at readyState 0
      // after mount; the element only exists for coordinator winners,
      // so this does not preload the full menu.
      preload="metadata"
      // Starts fully transparent. Only the "playing" event — actual
      // confirmed frame output, not just play()'s resolved promise —
      // reveals it over the poster. A play() rejection or a decode
      // error simply means this opacity never leaves 0.
      className={cx(
        "absolute inset-0 h-full w-full object-cover transition-opacity duration-300",
        hasStartedPlaying ? "opacity-100" : "opacity-0",
      )}
      onPlaying={() => setHasStartedPlaying(true)}
      onError={onError}
    >
      {media.webmUrl && <source src={media.webmUrl} type="video/webm" />}
      <source src={media.videoUrl} type="video/mp4" />
    </video>
  );
}
