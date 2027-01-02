import { describe, expect, it } from "vitest";
import { JOURNEY_STEPS, journeyFrame } from "./order-journey";

const web = { width: 1440, stageHeight: 832, reducedMotion: false };
const phone = { width: 390, stageHeight: 776, reducedMotion: false };
/** The resting point of a step. */
const at = (step: number) => step + 0.8;

describe("journeyFrame", () => {
  it("moves the order through the board, past Listos, until it is delivered and paid", () => {
    const columns = [0, 1, 2, 3, 4, 5].map((step) => journeyFrame({ ...web, progress: at(step) }).column);
    expect(columns).toEqual([null, null, 0, 1, 3, 4]);
    expect(journeyFrame({ ...web, progress: at(3) })).toMatchObject({ assigned: false, paid: false });
    expect(journeyFrame({ ...web, progress: at(4) })).toMatchObject({ assigned: true, paid: false, caption: "courier" });
    expect(journeyFrame({ ...web, progress: at(5) })).toMatchObject({ assigned: true, paid: true });
  });

  it("shows only the text of the step at rest", () => {
    for (let step = 0; step < JOURNEY_STEPS; step++) {
      const { texts } = journeyFrame({ ...web, progress: at(step) });
      expect(texts.map((text) => text.opacity)).toEqual(texts.map((_, index) => (index === step ? 1 : 0)));
    }
  });

  it("adds the products one by one in the first step", () => {
    expect([0, 0.3, 0.5, 0.9].map((progress) => journeyFrame({ ...web, progress }).added)).toEqual([0, 1, 2, 3]);
  });

  it("keeps both devices inside the page on a wide screen", () => {
    for (const width of [860, 1024, 1440, 1920]) {
      const { vars } = journeyFrame({ ...web, width, progress: 0 });
      expect(vars["phone-x"]).toBeGreaterThanOrEqual(20);
      expect(vars["panel-x"]! + 900 * vars["panel-scale"]!).toBeLessThanOrEqual(width - 19.9);
    }
  });

  it("shows one device at a time on a small screen", () => {
    const onScreen = (x: number) => x >= 0 && x < phone.width;
    const visible = [0, 1, 2, 3, 4, 5].map((step) => {
      const { vars } = journeyFrame({ ...phone, progress: at(step) });
      return [onScreen(vars["phone-x"]!), onScreen(vars["panel-x"]!)];
    });
    expect(visible).toEqual([[true, false], [true, false], [false, true], [false, true], [true, false], [true, false]]);
  });

  it("skips the movement with reduced motion and clamps the progress", () => {
    expect(journeyFrame({ ...web, reducedMotion: true, progress: 2.01 })).toMatchObject({ step: 2, column: 0, added: 3 });
    expect(journeyFrame({ ...web, reducedMotion: true, progress: 2.01 }).vars["ticket-o"]).toBe(0);
    expect(journeyFrame({ ...web, progress: -3 }).step).toBe(0);
    expect(journeyFrame({ ...web, progress: 99 }).step).toBe(5);
  });
});
