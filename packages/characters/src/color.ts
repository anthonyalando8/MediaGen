// packages/characters/src/color.ts
//
// Hex <-> OKLCH for character palettes. Art is authored in hex (like the
// MediaGen palette it replaces); the renderer contract carries OKLCH.

import type { ColorOKLCH } from "contract";

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** "#rrggbb" (or "#rgb") -> OKLCH. Throws on malformed input so bad palettes fail loudly in tests. */
export function hexToOklch(hex: string, alpha?: number): ColorOKLCH {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`invalid hex color "${hex}"`);
  const h6 = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => srgbToLinear(parseInt(h6.slice(i, i + 2), 16) / 255));
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  const C = Math.sqrt(A * A + B * B);
  let H = (Math.atan2(B, A) * 180) / Math.PI;
  if (H < 0) H += 360;
  const out: ColorOKLCH = { l: +L.toFixed(4), c: +C.toFixed(4), h: +H.toFixed(2) };
  if (alpha !== undefined) out.alpha = alpha;
  return out;
}

/** Same hue, shifted lightness (negative = darker). Used for cel shading tones. */
export function shade(c: ColorOKLCH, dl: number, chromaScale = 1): ColorOKLCH {
  return { ...c, l: Math.max(0, Math.min(1, c.l + dl)), c: c.c * chromaScale };
}

export function withAlpha(c: ColorOKLCH, alpha: number): ColorOKLCH {
  return { ...c, alpha };
}

/** Linear blend in OKLCH (shortest hue path). */
export function mix(a: ColorOKLCH, b: ColorOKLCH, t: number): ColorOKLCH {
  let dh = b.h - a.h;
  if (dh > 180) dh -= 360;
  if (dh < -180) dh += 360;
  return { l: a.l + (b.l - a.l) * t, c: a.c + (b.c - a.c) * t, h: (a.h + dh * t + 360) % 360 };
}
