// Pixi performs browser feature detection during module evaluation. Keep the
// export orchestration suite runnable on Node 20 without masking browser tests.
if (typeof globalThis.navigator === "undefined") {
  Object.defineProperty(globalThis, "navigator", {
    value: { userAgent: "node" },
    configurable: true,
  });
}
