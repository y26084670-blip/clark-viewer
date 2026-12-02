import test from "node:test";
import assert from "node:assert/strict";
import { createActionCapture } from "../packages/action-recording/actionCapture.js";
import { actionFilePrefixes, actionFilename, matchesActionFilename, drawStroke, editFrameTimes, measureLabel, pixelCrop, strokeAt } from "../packages/action-recording/actionVideo.js";
import { movieTimestamp } from "../src/services/movie/movieFilename.js";

const tick = () => new Promise(resolve => setImmediate(resolve));
function fakeBrowser() {
  const calls = { picked: 0, states: [], clips: [], errors: [], tracks: [], recorders: [] };
  let now = 100;
  const source = {
    async acquire() {
      calls.picked++;
      const track = Object.assign(new EventTarget(), { readyState: "live", stops: 0,
        stop() { this.stops++; this.readyState = "ended"; } });
      calls.tracks.push(track);
      return { getVideoTracks: () => [track], getTracks: () => [track] };
    },
    matches: () => true,
  };
  function makeRecorder() {
    const recorder = {
      state: "inactive",
      start() { this.state = "recording"; },
      stop() {
        assert.equal(this.state, "recording"); this.state = "inactive";
        queueMicrotask(() => { this.ondataavailable({ data: new Blob(["last-frame"]) }); this.onstop(); });
      },
    };
    calls.recorders.push(recorder); return recorder;
  }
  const controller = createActionCapture({ source, application: "Viewer", makeRecorder, clock: () => now,
    onState: s => calls.states.push(s),
    onClip: async c => calls.clips.push(c), onError: e => calls.errors.push(e) });
  return { calls, source, controller, advance: ms => { now += ms; } };
}

test("single capture accepts its last chunk once and releases the track before preview", async () => {
  const { calls, controller, advance } = fakeBrowser();
  await controller.start(); advance(900);
  controller.stop(); controller.stop(); assert.equal(calls.tracks[0].stops, 1);
  await tick();
  assert.deepEqual(calls.states, ["requesting", "recording", "finishing", "review"]);
  assert.equal(await calls.clips[0].blob.text(), "last-frame");
  assert.equal(calls.clips[0].durationMs, 900);
  controller.closeReview(); await controller.start(); assert.equal(calls.picked, 2); controller.dispose();
});

test("ending sharing in the browser completes the clip and the next recording acquires a fresh track", async () => {
  const { calls, controller } = fakeBrowser();
  await controller.start();
  calls.tracks[0].dispatchEvent(new Event("ended")); await tick();
  assert.equal(calls.clips.length, 1); assert.equal(calls.tracks[0].stops, 1);
  controller.closeReview(); await controller.start(); assert.equal(calls.picked, 2);
  assert.notEqual(calls.tracks[1], calls.tracks[0]);
  controller.stop(); await tick(); assert.equal(calls.tracks[1].stops, 1);
  assert.equal(calls.clips.length, 2);
});

test("the session ends if the browser replaces the shared document", async () => {
  const { calls, source, controller } = fakeBrowser();
  await controller.start();
  const [track] = calls.tracks;
  track.dispatchEvent(new Event("capturehandlechange"));
  assert.equal(track.stops, 0);
  source.matches = () => false;
  track.dispatchEvent(new Event("capturehandlechange"));
  await tick();
  assert.equal(track.stops, 1);
  assert.equal(calls.clips.length, 1);
  assert.equal(calls.states.at(-1), "review");
  controller.dispose();
});

test("a late browser picker after cancellation is discarded even if a new request has started", async () => {
  const { calls, source, controller } = fakeBrowser();
  const select = source.acquire, first = await select();
  let resolve;
  source.acquire = () => new Promise(r => { resolve = r; });
  const slow = controller.start();
  controller.stop(); source.acquire = select; await controller.start();
  resolve(first); await slow;
  assert.equal(calls.tracks[0].stops, 1); assert.equal(calls.tracks[1].stops, 0); assert.equal(calls.recorders.length, 1);
  controller.dispose(); await tick(); assert.deepEqual(calls.clips, []);
});

test("an incorrect capture source and an aborted picker leave the application usable", async () => {
  const { calls, source, controller } = fakeBrowser();
  source.matches = () => false; await controller.start();
  assert.equal(calls.tracks[0].stops, 1); assert.match(calls.errors[0].message, /вкладку Viewer/);
  source.acquire = async () => { throw new DOMException("Dismissed", "AbortError"); };
  await controller.start(); assert.equal(calls.errors.length, 1); assert.equal(calls.states.at(-1), "idle");
});

test("filename mask preserves Cyrillic and accepts a local timestamp without path separators", () => {
  assert.equal(movieTimestamp(new Date(2026, 11, 1, 16, 24, 8)), "2026-12-01_16-24-08");
  for (const [app, prefix] of Object.entries(actionFilePrefixes)) {
    assert.equal(prefix, `USER_${app.toUpperCase()}_`);
    const name = actionFilename(prefix, "  Пропал график  ");
    assert.equal(name, `${prefix}Пропал график.webm`);
    assert.ok(matchesActionFilename(prefix, name));
    for (const bad of ["USER_файл.webm", `${prefix}.webm`, `${prefix}имя.mp4`]) assert.equal(matchesActionFilename(prefix, bad), false);
    for (const bad of [" ", "../a", "C:\\test", "a?", "д".repeat(150)]) assert.equal(actionFilename(prefix, bad), "");
    const room = 255 - prefix.length - ".webm".length;
    assert.ok(actionFilename(prefix, "a".repeat(room)));
    assert.equal(actionFilename(prefix, "a".repeat(room+1)), "");
  }
  assert.equal(matchesActionFilename(actionFilePrefixes.Editor, "USER_VIEWER_пример.webm"), false);
});

test("crop uses original pixels and timed marks split even a single held frame", () => {
  assert.deepEqual(pixelCrop({ x:.25,y:.2,w:.5,h:.6 }, 960, 500), { x:240,y:100,w:480,h:300 });
  assert.deepEqual(pixelCrop(null, 643, 479), { x:0,y:0,w:643,h:479 });
  assert.deepEqual(editFrameTimes({ frameTimes: [0,400,400], durationMs:1000 }, [{from:125,to:600},{from:400,to:1000}]), [0,125,400,600]);
  const mark = { width:.006, points:[{x:.2,y:.5},{x:.8,y:.5}] };
  assert.equal(strokeAt([mark], {x:.49,y:.509}, 1000, 500), mark);
  assert.equal(strokeAt([mark], {x:.49,y:.7}, 1000, 500), undefined);
});

test("text uses marker ink and a 25 CSS pixel font at each display density", () => {
  const mark = { kind: "text", x: .3, y: .4, text: "Поле 25" };
  for (const ratio of [1, 1.5, 2]) {
    const ctx = {
      save() {}, restore() {},
      measureText(value) {
        assert.equal(this.font, "25px Arial, sans-serif"); assert.equal(value, mark.text);
        return { width: 86.5, fontBoundingBoxAscent: 23, fontBoundingBoxDescent: 5 };
      },
      fillText(value, x, y) {
        assert.equal(this.fillStyle, "#ffd346"); assert.equal(this.font, `${25 * ratio}px Arial, sans-serif`);
        assert.equal(this.textBaseline, "alphabetic");
        assert.deepEqual([value, x, y], [mark.text, 300 * ratio, 221 * ratio]);
      },
    };
    const metrics = measureLabel(ctx, mark.text);
    assert.deepEqual(metrics, { widthPx: 86.5, baselinePx: 21 });
    drawStroke(ctx, { ...mark, ...metrics }, 1000 * ratio, 500 * ratio, ratio);
  }
});

test("eraser hits the topmost label or stroke and keeps the text box in screen pixels after resize", () => {
  const label = { kind: "text", x: .25, y: .5, widthPx: 90 };
  const stroke = { width: .006, points: [{x:.2,y:.51},{x:.6,y:.51}] };
  const point = {x:.28,y:.51};
  assert.equal(strokeAt([stroke,label], point, 1000, 500), label);
  assert.equal(strokeAt([label,stroke], point, 1000, 500), stroke);
  assert.equal(strokeAt([label], {x:.33,y:.54}, 1000, 500), label);
  assert.equal(strokeAt([label], {x:.33,y:.54}, 2000, 500), undefined);
  assert.equal(strokeAt([label], {x:.26,y:.56}, 1000, 500), undefined);
});
