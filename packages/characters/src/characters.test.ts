// packages/characters/src/characters.test.ts
import { describe, expect, it } from "vitest";
import { NodeKindRegistry, evaluateComposition, interpolate, toFrame, defaultAudioTrack } from "core";
import type { AudioTrack, Composition, Frame, Id, Node } from "core";
import { characterKind, renderCharacter, baseMouth } from "./kind";
import { apply } from "./geometry/path";
import { DIM } from "./art/body";
import { PARAMS, PARAM_NAMES, restPose } from "./pose";
import { solveJoints, drawCharacter, HEAD_SCALE } from "./rig";
import { VARIANTS, resolveVariant } from "./variants";
import { ACTIONS, EXPRESSIONS, IDLES, resolveAction, resolveExpression } from "./presets";
import { bakePerformance, performanceAt, simplify, type PerformanceSpec } from "./performance";
import {
  audioTimeAt, combineMouth, formatCues, parseCues, parseLipsync, resolveSpeech, speechAt, VISEMES,
} from "./lipsync";
import { MOUTH_REST } from "./art/face";

const close = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

function track(assetId: string, startFrame: number, patch: Partial<AudioTrack> = {}): AudioTrack {
  return { ...defaultAudioTrack("t1" as Id, assetId, "vo", startFrame), ...patch };
}

describe("rig construction", () => {
  it("is a connected FK hierarchy: each child joint sits at its parent's segment end", () => {
    const p = restPose();
    Object.assign(p, { armUR: -120, armLR: -40, handR: 25, armUL: 60, armLL: -80, legL: 20, torsoRot: 8, hipRot: -5, rootX: 100 });
    const J = solveJoints(p);
    close(apply(J.armLR, { x: 0, y: 0 }), apply(J.armUR, { x: 0, y: DIM.upperArmLen }));
    close(apply(J.handR, { x: 0, y: 0 }), apply(J.armLR, { x: 0, y: DIM.forearmLen }));
    close(apply(J.armLL, { x: 0, y: 0 }), apply(J.armUL, { x: 0, y: DIM.upperArmLen }));
    close(apply(J.footL, { x: 0, y: 0 }), apply(J.legL, { x: 0, y: DIM.legLen }));
  });

  it("stands with the feet on the origin and the head well above (big presenter head)", () => {
    const J = solveJoints(restPose());
    const foot = apply(J.footR, { x: 0, y: 0 });
    expect(foot.y).toBeLessThan(0);
    expect(foot.y).toBeGreaterThan(-80);
    const headTop = apply(J.head, { x: 0, y: -302 });
    expect(headTop.y).toBeLessThan(-950);
    expect(HEAD_SCALE).toBeGreaterThan(1);
  });

  it("torso squash does not squash the head", () => {
    const a = restPose(), b = restPose();
    b.torsoSY = 0.8;
    const ha = solveJoints(a).head, hb = solveJoints(b).head;
    expect(Math.hypot(ha[0], ha[1])).toBeCloseTo(Math.hypot(hb[0], hb[1]), 9); // same scale
    expect(hb[5]).toBeGreaterThan(ha[5]); // just lower
  });

  it("draws every variant with finite geometry and unique ids", () => {
    for (const v of Object.values(VARIANTS)) {
      const nodes = renderCharacter({ id: "c" as Id, props: { variant: v.id } }, 0, { fps: 30 });
      expect(nodes.length).toBeGreaterThan(40);
      const ids = new Set(nodes.map((n) => n.id));
      expect(ids.size).toBe(nodes.length);
      for (const n of nodes) {
        expect(n.t).toBe("shape");
        if (n.t !== "shape" || n.geom.kind !== "polygon") continue;
        expect(n.geom.points.length).toBeGreaterThanOrEqual(2); // 2 bezier anchors = a lens shape
        for (const a of n.geom.points) {
          expect(Number.isFinite(a.point.x) && Number.isFinite(a.point.y)).toBe(true);
        }
      }
    }
  });

  it("unknown variant ids fall back to the default presenter", () => {
    expect(resolveVariant("nope").id).toBe("presenter");
    expect(resolveVariant(undefined).id).toBe("presenter");
  });

  it("flip mirrors the drawing horizontally", () => {
    const a = renderCharacter({ id: "c" as Id, props: { variant: "presenter", armUR: -90 } }, 0, { fps: 30 });
    const b = renderCharacter({ id: "c" as Id, props: { variant: "presenter", armUR: -90, flip: true } }, 0, { fps: 30 });
    const pa = a.find((n) => n.id === "c:armR.upper")!, pb = b.find((n) => n.id === "c:armR.upper")!;
    if (pa.t !== "shape" || pb.t !== "shape" || pa.geom.kind !== "polygon" || pb.geom.kind !== "polygon") throw new Error("shape");
    expect(pb.geom.points[0].point.x).toBeCloseTo(-pa.geom.points[0].point.x, 9);
  });
});

describe("expressions & actions", () => {
  const required = ["neutral", "happy", "sad", "angry", "surprised", "thinking", "confused", "worried", "panicked", "laughing"];
  it("covers the required expression set with finite targets", () => {
    for (const e of required) {
      expect(EXPRESSIONS[e], e).toBeDefined();
      for (const [k, v] of Object.entries(EXPRESSIONS[e])) {
        expect(k in PARAMS, k).toBe(true);
        expect(Number.isFinite(v)).toBe(true);
      }
    }
    expect(resolveExpression("excitement")).toBe(EXPRESSIONS.excited);
    expect(resolveExpression("???")).toBe(EXPRESSIONS.neutral);
  });

  it("expressions are visibly distinct (face params differ from neutral)", () => {
    for (const e of required.filter((x) => x !== "neutral")) {
      const p = performanceAt({ fps: 30, startFrame: 0, duration: 1, beats: [{ start: 0, end: 1, expression: e }], idle: [] }, 0.5).pose;
      const n = performanceAt({ fps: 30, startFrame: 0, duration: 1, beats: [{ start: 0, end: 1, expression: "neutral" }], idle: [] }, 0.5).pose;
      const diff = ["browLRot", "browLY", "eyeLOpen", "smile", "jaw", "lookX", "mouthSkew"].reduce((s, k) => s + Math.abs((p as never)[k] - (n as never)[k]), 0);
      expect(diff, e).toBeGreaterThan(0.3);
    }
  });

  const requiredActions = ["walking_in", "waving", "pointing", "nodding", "shrugging", "thinking", "laughing", "reacting", "explain", "present", "emphasize", "count"];
  it("covers the required actions; clips are finite and return to rest", () => {
    for (const a of requiredActions) {
      const c = resolveAction(a);
      expect(c, a).toBeDefined();
      for (const [p, v] of Object.entries(c!.tracks)) {
        expect(v!.every(Number.isFinite), `${a}.${p}`).toBe(true);
        const end = v![v!.length - 1];
        const rest = p === "torsoSY" || p === "rootScale" || p === "shadowSX" || p === "opacity" ? 1 : 0;
        expect(Math.abs(end - rest), `${a}.${p} returns to rest`).toBeLessThan(0.5);
      }
    }
  });

  it("migrated every MediaGen preset", () => {
    expect(Object.keys(ACTIONS)).toEqual(expect.arrayContaining(["walk_in", "wave", "point_forward", "nod", "shrug", "think", "laugh", "celebrate", "hands_up"]));
    expect(Object.keys(IDLES)).toEqual(expect.arrayContaining(["breathe", "blink", "sway", "idle_look", "finger_twitch", "weight_shift"]));
    expect(Object.keys(EXPRESSIONS).length).toBeGreaterThanOrEqual(24);
  });

  it("symmetric MediaGen presets raise each arm on its own side (migration sign fix)", () => {
    for (const name of ["hands_up", "celebrate"]) {
      const c = ACTIONS[name];
      const peakR = Math.min(...c.tracks.armUR!), peakL = Math.max(...c.tracks.armUL!);
      expect(peakR, name).toBeLessThan(-90); // screen-right arm up via the right
      expect(peakL, name).toBeGreaterThan(90); // screen-left arm up via the left
    }
  });
});

const SPEC: PerformanceSpec = {
  fps: 30, startFrame: 60, duration: 6, seed: 42, energy: 1,
  beats: [
    { start: 0, end: 3, expression: "happy", actions: [{ name: "wave", at: 0.2 }], words: [[0.3, 0.6], [0.7, 1.2], [1.4, 1.9]] },
    { start: 3, end: 6, expression: "thinking", actions: [{ name: "explain", at: 3.4 }], words: [[3.1, 3.5], [3.6, 4.4]] },
  ],
};

describe("performance baking (timeline integration)", () => {
  it("is deterministic", () => {
    expect(JSON.stringify(bakePerformance(SPEC, "n"))).toBe(JSON.stringify(bakePerformance(SPEC, "n")));
  });

  it("bakes plain props.* scalar channels with sorted absolute-frame keys", () => {
    const chs = bakePerformance(SPEC, "n");
    expect(chs.length).toBeGreaterThan(10);
    for (const ch of chs) {
      expect(ch.path === "opacity" || ch.path.startsWith("props.")).toBe(true);
      expect(ch.type).toBe("scalar");
      for (let i = 1; i < ch.keys.length; i++) expect(ch.keys[i].frame).toBeGreaterThan(ch.keys[i - 1].frame);
      expect(ch.keys[0].frame).toBeGreaterThanOrEqual(60);
    }
  });

  it("baked keys reproduce the un-baked performance within tolerance", () => {
    const chs = bakePerformance(SPEC, "n");
    for (const f of [0, 17, 45, 90, 133, 170]) {
      const expected = performanceAt(SPEC, f / 30).pose;
      for (const ch of chs) {
        const name = ch.path.replace("props.", "") as keyof typeof PARAMS;
        if (!(name in PARAMS) || PARAMS[name].discrete) continue;
        const got = interpolate(ch, (60 + f) as Frame) as number;
        expect(Math.abs(got - expected[name]), `${name}@${f}`).toBeLessThanOrEqual(PARAMS[name].tol + 1e-3);
      }
    }
  });

  it("simplify keeps endpoints and drops collinear samples", () => {
    expect(simplify([0, 1, 2, 3, 4], 0.01)).toEqual([0, 4]);
    expect(simplify([0, 0, 5, 0, 0], 0.01)).toEqual([0, 1, 2, 3, 4]);
  });

  it("blinks happen (eyes close at some frame) and the face isn't frozen", () => {
    let minOpen = 1;
    for (let t = 0; t < 6; t += 1 / 30) minOpen = Math.min(minOpen, performanceAt(SPEC, t).pose.eyeROpen);
    expect(minOpen).toBeLessThan(0.2);
  });

  it("evaluates through the real evaluator as an ordinary node", () => {
    const reg = new NodeKindRegistry();
    reg.register(characterKind);
    const node: Node = reg.create("character", { time: { start: toFrame(60), duration: toFrame(180) } as Node["time"] });
    node.channels = bakePerformance(SPEC, node.id);
    expect(reg.validate(node).success).toBe(true);
    const comp: Composition = {
      id: "comp" as Id, name: "c", size: { width: 1080, height: 1920 }, fps: 30, duration: toFrame(300), root: [node],
    };
    const t0 = evaluateComposition(comp, toFrame(30), reg);
    expect(t0.nodes.length).toBe(0); // time-gated before its clip
    const t1 = evaluateComposition(comp, toFrame(90), reg);
    expect(t1.nodes.length).toBeGreaterThan(40);
    // Same frame, same output (preview == export).
    expect(JSON.stringify(evaluateComposition(comp, toFrame(120), reg))).toBe(JSON.stringify(evaluateComposition(comp, toFrame(120), reg)));
  });
});

describe("lip-sync", () => {
  const cues = parseCues("0:rest,0.5:MBP,0.6:AH_AA:1.2,0.9:EE_IH,1.2:rest");
  const raw = JSON.stringify([{ a: "vo1", c: formatCues(cues) }]);

  it("parses, sorts and round-trips cues; tolerates junk", () => {
    expect(parseCues("0.6:AH_AA,0.1:MBP").map((c) => c.v)).toEqual(["MBP", "AH_AA"]);
    expect(parseCues("x:AH,0.2:BOGUS")).toEqual([{ t: 0.2, v: "rest", amp: 1 }]);
    expect(parseCues(formatCues(cues))).toEqual(cues);
    expect(parseLipsync("{not json")).toEqual([]);
    expect(parseLipsync(undefined)).toEqual([]);
    expect(VISEMES).toHaveLength(10);
  });

  it("maps composition frames to audio time through the track placement, trim and mute", () => {
    expect(audioTimeAt([track("vo1", 30)], "vo1", 45, 30)).toBeCloseTo(0.5);
    expect(audioTimeAt([track("vo1", 30, { trimIn: 1 })], "vo1", 45, 30)).toBeCloseTo(1.5);
    expect(audioTimeAt([track("vo1", 30)], "vo1", 29, 30)).toBeNull();
    expect(audioTimeAt([track("vo1", 30, { muted: true })], "vo1", 45, 30)).toBeNull();
    expect(audioTimeAt([track("vo1", 30, { endFrame: 40 })], "vo1", 45, 30)).toBeNull();
    expect(audioTimeAt([track("other", 30)], "vo1", 45, 30)).toBeNull();
    expect(audioTimeAt(undefined, "vo1", 45, 30)).toBeNull();
  });

  it("opens on vowels, closes on M/B/P and rests in silence", () => {
    const open = (t: number) => combineMouth(MOUTH_REST, speechAt(cues, t)).open;
    expect(open(0.75)).toBeGreaterThan(0.6); // AH
    expect(open(0.5)).toBeLessThan(0.05); // MBP (lips pressed)
    expect(combineMouth(MOUTH_REST, speechAt(cues, 0.5)).press).toBeGreaterThan(0.5);
    expect(open(0.2)).toBe(0); // rest
    expect(speechAt(cues, 3)).toBeNull(); // long after the last cue
  });

  it("transitions smoothly between visemes (no snap at cue boundaries)", () => {
    let prev = combineMouth(MOUTH_REST, speechAt(cues, 0.5)).open;
    for (let t = 0.5; t <= 1.3; t += 1 / 120) {
      const o = combineMouth(MOUTH_REST, speechAt(cues, t)).open;
      expect(Math.abs(o - prev)).toBeLessThan(0.3); // ≤ ~1/3 of full travel per 8 ms
      prev = o;
    }
  });

  it("follows the audio clip when it is moved on the timeline", () => {
    // At frame 52 with the clip at 30: audio t = 0.733 -> AH (open).
    const a = resolveSpeech(raw, 52, 30, [track("vo1", 30)]);
    expect(a?.a === "AH_AA" || a?.b === "AH_AA").toBe(true);
    // Move the clip 2s later: same frame is now before the audio -> silent.
    expect(resolveSpeech(raw, 52, 30, [track("vo1", 90)])).toBeNull();
    // ...and the AH moved with it.
    const moved = resolveSpeech(raw, 112, 30, [track("vo1", 90)]);
    expect(moved).toEqual(a);
  });

  it("drives the rendered mouth at render time (open while speaking, closed when muted)", () => {
    const props = { variant: "presenter", lipsync: raw };
    const mouthIn = (tracks: AudioTrack[]) =>
      renderCharacter({ id: "c" as Id, props }, 52, { fps: 30, audioTracks: tracks }).some((n) => n.id === "c:head.mouth.in");
    expect(mouthIn([track("vo1", 30)])).toBe(true);
    expect(mouthIn([track("vo1", 30, { muted: true })])).toBe(false);
  });

  it("keeps the expression's character while speaking", () => {
    const smiling = baseMouth({ ...restPose(), smile: 0.9 });
    const s = combineMouth(smiling, speechAt(cues, 0.75));
    expect(s.smile).toBeGreaterThan(0.5);
    expect(s.open).toBeGreaterThan(0.6);
  });

  it("every param has a channel spec and inspector field", () => {
    for (const n of PARAM_NAMES) {
      expect(characterKind.schema.channels.some((c) => c.path === `props.${n}`)).toBe(true);
      expect(characterKind.schema.inspector.some((c) => c.path === `props.${n}`)).toBe(true);
    }
    expect(drawCharacter(restPose(), VARIANTS.presenter, MOUTH_REST).length).toBeGreaterThan(40);
  });
});
