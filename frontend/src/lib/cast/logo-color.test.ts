import { expect, it } from "vitest";

import { strongestColor } from "./logo-color";

type Part = [count: number, r: number, g: number, b: number];
const picture = (...parts: Part[]) =>
  new Uint8ClampedArray(parts.flatMap(([count, ...rgb]) => Array.from({ length: count }, () => [...rgb, 255]).flat()));

it("takes the colour of a large part, not of a brighter speck", () => {
  expect(strongestColor(picture([3826, 255, 255, 255], [200, 48, 80, 80], [70, 255, 0, 0]))).toBe("#305050");
});

it("finds none in a black and white picture, nor in one with a speck alone", () => {
  expect(strongestColor(picture([2048, 0, 0, 0], [2048, 255, 255, 255]))).toBeNull();
  expect(strongestColor(picture([4026, 255, 255, 255], [70, 255, 0, 0]))).toBeNull();
});
