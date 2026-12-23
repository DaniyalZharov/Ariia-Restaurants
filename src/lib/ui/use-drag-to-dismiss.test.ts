import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  measureVelocity,
  resolveReleaseVelocity,
  shouldDismissSheet,
} from "./useDragToDismiss";

/**
 * The gesture's decision boundary — the only part of drag-to-dismiss that can
 * be verified without a device. Everything else (pointer capture, transforms,
 * transitions) is physical behaviour and is covered by the manual pass.
 *
 * Heights are chosen so the clamp lands in a known place:
 *   600px -> 25% = 150, inside the clamp, so the threshold is 150
 *   200px -> 25% =  50, below the floor, so the threshold is  96
 *  1000px -> 25% = 250, above the cap,   so the threshold is 160
 */

const STILL = { velocity: 0 };

describe("shouldDismissSheet — distance", () => {
  it("does not dismiss just below the threshold", () => {
    assert.equal(
      shouldDismissSheet({ dragY: 149, sheetHeight: 600, ...STILL }),
      false,
    );
  });

  it("dismisses exactly at the threshold", () => {
    assert.equal(
      shouldDismissSheet({ dragY: 150, sheetHeight: 600, ...STILL }),
      true,
    );
  });

  it("dismisses above the threshold", () => {
    assert.equal(
      shouldDismissSheet({ dragY: 400, sheetHeight: 600, ...STILL }),
      true,
    );
  });

  it("applies the 96px floor to a short sheet", () => {
    // 25% of 200 is 50, which would make a short cart far too easy to
    // dismiss by accident.
    assert.equal(
      shouldDismissSheet({ dragY: 95, sheetHeight: 200, ...STILL }),
      false,
    );
    assert.equal(
      shouldDismissSheet({ dragY: 96, sheetHeight: 200, ...STILL }),
      true,
    );
  });

  it("applies the 160px cap to a tall sheet", () => {
    // 25% of 1000 is 250, which would be an uncomfortably long pull.
    assert.equal(
      shouldDismissSheet({ dragY: 159, sheetHeight: 1000, ...STILL }),
      false,
    );
    assert.equal(
      shouldDismissSheet({ dragY: 160, sheetHeight: 1000, ...STILL }),
      true,
    );
  });
});

describe("shouldDismissSheet — flick", () => {
  it("dismisses on a fast flick that moved far enough", () => {
    assert.equal(
      shouldDismissSheet({ dragY: 30, velocity: 0.6, sheetHeight: 600 }),
      true,
    );
  });

  it("ignores a fast flick that barely moved", () => {
    // Finger jitter during a tap can compute an enormous velocity over a few
    // milliseconds; without the displacement floor this would close the sheet
    // on what the guest experienced as a tap.
    assert.equal(
      shouldDismissSheet({ dragY: 2, velocity: 5, sheetHeight: 600 }),
      false,
    );
    assert.equal(
      shouldDismissSheet({ dragY: 23, velocity: 5, sheetHeight: 600 }),
      false,
    );
    assert.equal(
      shouldDismissSheet({ dragY: 24, velocity: 5, sheetHeight: 600 }),
      true,
    );
  });

  it("ignores velocity below the threshold", () => {
    assert.equal(
      shouldDismissSheet({ dragY: 30, velocity: 0.59, sheetHeight: 600 }),
      false,
    );
  });

  it("ignores a stationary release", () => {
    assert.equal(
      shouldDismissSheet({ dragY: 30, velocity: 0, sheetHeight: 600 }),
      false,
    );
  });
});

describe("measureVelocity", () => {
  it("measures downward speed across an interval", () => {
    assert.equal(
      measureVelocity({ y: 20, t: 40 }, { y: 50, t: 80 }),
      30 / 40,
    );
  });

  it("returns zero for upward movement", () => {
    assert.equal(measureVelocity({ y: 50, t: 40 }, { y: 20, t: 80 }), 0);
  });

  it("returns zero when no time has elapsed", () => {
    assert.equal(measureVelocity({ y: 20, t: 80 }, { y: 50, t: 80 }), 0);
    assert.equal(measureVelocity({ y: 20, t: 80 }, { y: 50, t: 70 }), 0);
  });
});

describe("resolveReleaseVelocity", () => {
  it("keeps a measured velocity when the release lands on the same Y", () => {
    // The real-pointer-stream case this exists for: the final pointermove
    // arrives 2ms before pointerup at an identical Y. Measuring THAT interval
    // would report 0 and lose a genuine flick.
    assert.equal(
      resolveReleaseVelocity({
        measuredVelocity: 0.75,
        measuredAt: 80,
        anchor: { y: 50, t: 80 },
        release: { y: 50, t: 82 },
      }),
      0.75,
    );
  });

  it("measures a gesture too short to have produced a sample", () => {
    // No interval reached 40ms, so measuredAt is null — a 30ms flick must
    // still be measured end to end rather than treated as motionless.
    assert.equal(
      resolveReleaseVelocity({
        measuredVelocity: 0,
        measuredAt: null,
        anchor: { y: 10, t: 0 },
        release: { y: 40, t: 30 },
      }),
      1,
    );
  });

  it("discards a measurement the finger has rested on", () => {
    // Moved fast, then held still for 300ms before lifting: not a flick.
    assert.equal(
      resolveReleaseVelocity({
        measuredVelocity: 2,
        measuredAt: 100,
        anchor: { y: 50, t: 100 },
        release: { y: 50, t: 400 },
      }),
      0,
    );
  });

  it("discards a short gesture that took too long", () => {
    assert.equal(
      resolveReleaseVelocity({
        measuredVelocity: 0,
        measuredAt: null,
        anchor: { y: 10, t: 0 },
        release: { y: 300, t: 400 },
      }),
      0,
    );
  });

  it("never reports upward velocity", () => {
    assert.equal(
      resolveReleaseVelocity({
        measuredVelocity: 0,
        measuredAt: null,
        anchor: { y: 200, t: 0 },
        release: { y: 50, t: 30 },
      }),
      0,
    );
  });

  it("reports zero when the clock did not advance", () => {
    assert.equal(
      resolveReleaseVelocity({
        measuredVelocity: 0,
        measuredAt: null,
        anchor: { y: 10, t: 82 },
        release: { y: 50, t: 82 },
      }),
      0,
    );
  });

  it("feeds a flick that the distance path would have rejected", () => {
    // End to end: the sampled velocity survives the release, and
    // shouldDismissSheet then dismisses on a 30px drag that is far below the
    // 150px distance threshold.
    const velocity = resolveReleaseVelocity({
      measuredVelocity: measureVelocity({ y: 0, t: 0 }, { y: 30, t: 40 }),
      measuredAt: 40,
      anchor: { y: 30, t: 40 },
      release: { y: 30, t: 42 },
    });

    assert.equal(velocity, 0.75);
    assert.equal(
      shouldDismissSheet({ dragY: 30, velocity, sheetHeight: 600 }),
      true,
    );
  });
});

describe("shouldDismissSheet — upward and idle", () => {
  it("never dismisses on upward movement", () => {
    assert.equal(
      shouldDismissSheet({ dragY: -50, velocity: 0, sheetHeight: 600 }),
      false,
    );
    // Not even with a large upward velocity, which is what an upward flick
    // would otherwise produce.
    assert.equal(
      shouldDismissSheet({ dragY: -200, velocity: 5, sheetHeight: 600 }),
      false,
    );
  });

  it("never dismisses without movement", () => {
    assert.equal(
      shouldDismissSheet({ dragY: 0, velocity: 0, sheetHeight: 600 }),
      false,
    );
    assert.equal(
      shouldDismissSheet({ dragY: 0, velocity: 5, sheetHeight: 600 }),
      false,
    );
  });
});
