import { isBlank, moleculePicture } from "@/components/content/molecule-drawing";

test("a structure file has no ribbon: its atoms are of no protein", async () => {
  expect(await moleculePicture("", "sdf", "cartoon")).toBeNull();
});

test("a picture of one colour is blank", () => {
  expect(isBlank(new Uint8ClampedArray([254, 252, 247, 255, 254, 252, 247, 255]))).toBe(true);
  expect(isBlank(new Uint8ClampedArray([254, 252, 247, 255, 254, 252, 246, 255]))).toBe(false);
});
