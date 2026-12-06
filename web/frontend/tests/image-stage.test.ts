import { describe, expect, it } from "vitest";
import { adjustBox } from "../src/components/ui/ImageStage";

const naturalSize = { width: 1000, height: 800 };

describe("adjustBox geometry helper", () => {
  it("moves the whole box, keeps its size, and clamps it inside the image", () => {
    expect(adjustBox([100, 100, 200, 200], "move", 50, 20, naturalSize, 5)).toEqual([150, 120, 250, 220]);

    const clamped = adjustBox([900, 700, 990, 790], "move", 100, 100, naturalSize, 5);
    expect(clamped).toEqual([910, 710, 1000, 800]);
    expect(clamped[2] - clamped[0]).toBe(90);
    expect(clamped[3] - clamped[1]).toBe(90);
  });

  it("grows the box when the south-east handle is dragged outwards", () => {
    expect(adjustBox([100, 100, 200, 200], "se", 50, 30, naturalSize, 5)).toEqual([100, 100, 250, 230]);
  });

  it("stops the north-west handle minSize short of the south-east corner", () => {
    expect(adjustBox([100, 100, 200, 200], "nw", 200, 200, naturalSize, 5)).toEqual([195, 195, 200, 200]);
  });

  it("clamps each edge at the image border", () => {
    expect(adjustBox([10, 10, 100, 100], "w", -50, 0, naturalSize, 5)).toEqual([0, 10, 100, 100]);
    expect(adjustBox([10, 10, 100, 100], "e", 2000, 0, naturalSize, 5)).toEqual([10, 10, 1000, 100]);
    expect(adjustBox([10, 10, 100, 100], "n", 0, -50, naturalSize, 5)).toEqual([10, 0, 100, 100]);
    expect(adjustBox([10, 10, 100, 100], "s", 0, 2000, naturalSize, 5)).toEqual([10, 10, 100, 800]);
  });
});
