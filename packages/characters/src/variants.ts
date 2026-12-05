// packages/characters/src/variants.ts
//
// Character appearances. Ports MediaGen's CharacterVariantSystem idea — a
// variant is a PALETTE over one shared rig, never a second animation engine —
// and extends it with style slots (hair style, glasses, inner shirt) so
// presenters can look genuinely different while every action, expression and
// viseme works unchanged on all of them.
//
// MediaGen's palette keys map as: skin->skin, hair->hair, shirt->jacket,
// pants->pants, shoes->shoes. Its four built-ins are kept under their
// original ids (hero_default, villain_default, hero_alt, neutral).

export type HairStyle = "short" | "bob" | "curly" | "buzz";

export interface Palette {
  skin: string;
  hair: string;
  jacket: string;
  inner: string;
  pants: string;
  shoes: string;
  iris: string;
  lips: string;
}

export interface Variant {
  id: string;
  displayName: string;
  palette: Palette;
  hair: HairStyle;
  glasses?: boolean;
}

const BASE: Omit<Palette, "skin" | "hair" | "jacket" | "pants" | "shoes"> = {
  inner: "#F4F1EA",
  iris: "#4A3426",
  lips: "#C9706A",
};

export const VARIANTS: Record<string, Variant> = {
  presenter: {
    id: "presenter", displayName: "Presenter (Alex)", hair: "short",
    palette: { ...BASE, skin: "#F2C9A1", hair: "#3B2A21", jacket: "#2F4C8F", pants: "#2A2F3C", shoes: "#23232B" },
  },
  presenter_maya: {
    id: "presenter_maya", displayName: "Presenter (Maya)", hair: "bob",
    palette: { ...BASE, skin: "#C98E68", hair: "#22191A", jacket: "#1F7A73", inner: "#FBF3E4", pants: "#2E2A33", shoes: "#3A2A24", iris: "#3A2618", lips: "#A85A55" },
  },
  presenter_sam: {
    id: "presenter_sam", displayName: "Presenter (Sam)", hair: "curly", glasses: true,
    palette: { ...BASE, skin: "#8A5A3C", hair: "#1B120E", jacket: "#C8872E", inner: "#FFFFFF", pants: "#2B2B33", shoes: "#1E1A18", iris: "#2B1A10", lips: "#8E4E45" },
  },
  presenter_jo: {
    id: "presenter_jo", displayName: "Presenter (Jo)", hair: "buzz",
    palette: { ...BASE, skin: "#E9B48C", hair: "#6B4A2E", jacket: "#7A3B69", inner: "#F6EFE6", pants: "#25303A", shoes: "#2A221E" },
  },
  // ── Ported verbatim from MediaGen BUILTIN_VARIANTS (palette only) ────────
  hero_default: {
    id: "hero_default", displayName: "Hero", hair: "short",
    palette: { ...BASE, skin: "#FADADB", hair: "#5C3D2E", jacket: "#3A6BBF", pants: "#2A4480", shoes: "#2A1A0A" },
  },
  villain_default: {
    id: "villain_default", displayName: "Villain", hair: "short",
    palette: { ...BASE, skin: "#D4B896", hair: "#1A1A1A", jacket: "#1A1A2E", inner: "#3A3A4A", pants: "#0A0A1A", shoes: "#0A0A0A" },
  },
  hero_alt: {
    id: "hero_alt", displayName: "Hero (Alt)", hair: "curly",
    palette: { ...BASE, skin: "#8B5E3C", hair: "#1A0A00", jacket: "#BF3A3A", pants: "#3A1A1A", shoes: "#1A0A00", iris: "#2B1A10", lips: "#8E4E45" },
  },
  neutral: {
    id: "neutral", displayName: "Neutral", hair: "short",
    palette: { ...BASE, skin: "#FADADB", hair: "#5C3D2E", jacket: "#666666", pants: "#444444", shoes: "#222222" },
  },
};

export const DEFAULT_VARIANT = "presenter";

/** Unknown ids fall back to the default presenter (a typo must not blank the character). */
export function resolveVariant(id: string | undefined): Variant {
  return (id && VARIANTS[id]) || VARIANTS[DEFAULT_VARIANT];
}
