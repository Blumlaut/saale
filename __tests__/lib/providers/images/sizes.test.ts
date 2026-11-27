import { describe, it, expect } from "vitest";
import {
  DEFAULT_IMAGE_SIZES,
  defaultImageSize,
  imageSizeParts,
  imageSizeShape,
  IMAGE_SIZE_TIERS,
  isImageSize,
  normalizeImageSizes,
  pickAspectRatio,
  pickImageSize,
  usesPixelSizes,
} from "@/lib/providers/images/sizes";

describe("image sizes", () => {
  it("takes a WxH an endpoint will render", () => {
    expect(isImageSize("1024x1024")).toBe(true);
    expect(isImageSize("2752x1536")).toBe(true);
    // A side the flow schedule cannot divide, one off the scale, junk.
    expect(isImageSize("1023x1024")).toBe(false);
    expect(isImageSize("32x32")).toBe(false);
    expect(isImageSize("8192x8192")).toBe(false);
    expect(isImageSize("1024×1024")).toBe(false);
    expect(isImageSize(1024)).toBe(false);
  });

  it("cleans a stored list: valid entries, no repeats, in order", () => {
    expect(
      normalizeImageSizes(["1024x1024", "bogus", "1024x1024", " 1536x1024 ", "512x512"]),
    ).toEqual(["1024x1024", "1536x1024", "512x512"]);
  });

  it("falls back to the default size rather than to no list", () => {
    expect(normalizeImageSizes([])).toEqual([...DEFAULT_IMAGE_SIZES]);
    expect(normalizeImageSizes(null)).toEqual([...DEFAULT_IMAGE_SIZES]);
    expect(normalizeImageSizes(["nonsense"])).toEqual([...DEFAULT_IMAGE_SIZES]);
  });

  it("caps the list so a picker stays a picker", () => {
    const many = [
      "1024x1024",
      "512x512",
      "768x768",
      "1024x1536",
      "1536x1024",
      "1536x2752",
      "2752x1536",
      "2048x2048",
    ];
    expect(normalizeImageSizes(many)).toHaveLength(6);
  });

  it("takes a size only when the model's list has it", () => {
    const sizes = ["2048x2048", "1024x1024"];
    expect(pickImageSize(sizes, "1024x1024")).toBe("1024x1024");
    expect(pickImageSize(sizes, undefined)).toBeUndefined();
    expect(pickImageSize(sizes, "512x512")).toBeUndefined();
    expect(pickImageSize([], "1024x1024")).toBeUndefined();
  });

  it("defaults to the first pixel size, and leaves a hosted model to itself", () => {
    expect(defaultImageSize(["2048x2048", "1024x1024"])).toBe("2048x2048");
    expect(defaultImageSize([])).toBe(DEFAULT_IMAGE_SIZES[0]);
    expect(defaultImageSize(IMAGE_SIZE_TIERS)).toBeUndefined();
  });

  it("tells a pixel list from a tier list", () => {
    expect(usesPixelSizes(["1024x1024"])).toBe(true);
    expect(usesPixelSizes(IMAGE_SIZE_TIERS)).toBe(false);
  });

  it("takes a frame only when the model's list has it", () => {
    expect(pickAspectRatio(["1:1", "16:9"], "16:9")).toBe("16:9");
    expect(pickAspectRatio(["1:1"], "16:9")).toBeUndefined();
    expect(pickAspectRatio(["1:1"], undefined)).toBeUndefined();
  });

  it("reads the two numbers a card needs to hold the shape", () => {
    expect(imageSizeParts("1536x2752")).toEqual({ width: 1536, height: 2752 });
    expect(imageSizeParts("big")).toBeUndefined();
  });
});

describe("imageSizeShape", () => {
  it("names the shape without repeating the numbers", () => {
    expect(imageSizeShape("1024x1536")).toBe("portrait");
    expect(imageSizeShape("512x512")).toBe("square, fast");
  });

  it("falls back to the size when no preset names it", () => {
    expect(imageSizeShape("640x640")).toBe("640x640");
  });
});
