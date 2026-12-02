import { createMovieWebmEncoder } from "./webmEncoder.js";

export const actionFilePrefixes = Object.freeze({ Viewer: "USER_VIEWER_", Editor: "USER_EDITOR_" });

export function actionFilename(prefix, part) {
  const name = part.trim();
  if (!name || /[<>:"/\\|?*\u0000-\u001f]/u.test(name)) return "";
  const filename = `${prefix}${name}.webm`;
  return new TextEncoder().encode(filename).length <= 255 ? filename : "";
}

export function matchesActionFilename(prefix, name) {
  return name.startsWith(prefix) && name.endsWith(".webm")
    && actionFilename(prefix, name.slice(prefix.length, -5)) === name;
}

export function prepareActionClip(raw, signal) {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./actionWebm.worker.js", import.meta.url), { type: "module" });
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(signal.reason); };
    function cleanup() { worker.terminate(); signal.removeEventListener("abort", abort); }
    worker.onmessage = ({ data }) => {
      cleanup();
      if (data.error) reject(new Error(data.error));
      else resolve({ ...raw, blob: new Blob([data.bytes], { type: "video/webm" }), durationMs: data.durationMs, frameTimes: data.frameTimes });
    };
    worker.onerror = event => { cleanup(); reject(new Error(event.message || "Не удалось подготовить запись к перемотке.")); };
    signal.addEventListener("abort", abort, { once: true });
    const runtimeUrl = new URL(`${import.meta.env.BASE_URL}vendor/libav/libav-6.10.9.0-webm-vp9.mjs`, location.href).href;
    worker.postMessage({ blob: raw.blob, durationMs: raw.durationMs, runtimeUrl });
  });
}

export const fullFrame = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });
export const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v));

export function pixelCrop(rect, width, height) {
  const { x, y, w, h } = rect ?? fullFrame;
  const left = clamp(Math.round(x * width), 0, width - 1);
  const top = clamp(Math.round(y * height), 0, height - 1);
  return { x: left, y: top, w: clamp(Math.round((x + w) * width), left + 1, width) - left,
    h: clamp(Math.round((y + h) * height), top + 1, height) - top };
}

export const markerColor = "#ffd346";
export const textHeight = 25;
export const textFont = (scale = 1) => `${textHeight * scale}px Arial, sans-serif`;

export function measureLabel(ctx, text) {
  ctx.save();
  ctx.font = textFont();
  ctx.textBaseline = "alphabetic";
  const { width, fontBoundingBoxAscent, fontBoundingBoxDescent } = ctx.measureText(text);
  ctx.restore();
  // Match the native input's centered CSS line box when the label is committed.
  return { widthPx: width, baselinePx: Math.floor((textHeight + fontBoundingBoxAscent - fontBoundingBoxDescent) / 2) };
}

export function drawStroke(ctx, mark, width, height, pixelRatio = 1) {
  if (mark.kind === "text") {
    ctx.save();
    ctx.font = textFont(pixelRatio);
    ctx.fillStyle = markerColor;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.fillText(mark.text, mark.x * width, mark.y * height + mark.baselinePx * pixelRatio);
    ctx.restore();
    return;
  }
  if (!mark.points.length) return;
  const radius = mark.width * Math.min(width, height) / 2;
  const [first, ...rest] = mark.points;
  ctx.lineJoin = ctx.lineCap = "round";
  for (const [color, scale] of [["#38290b", 1.5], [markerColor, 1]]) {
    ctx.beginPath();
    if (!rest.length) {
      ctx.arc(first.x * width, first.y * height, radius * scale, 0, 2 * Math.PI);
      ctx.fillStyle = color; ctx.fill();
    } else {
      ctx.moveTo(first.x * width, first.y * height);
      for (const p of rest) ctx.lineTo(p.x * width, p.y * height);
      ctx.lineWidth = 2 * radius * scale; ctx.strokeStyle = color; ctx.stroke();
    }
  }
}

export function strokeAt(marks, p, width, height) {
  for (const mark of [...marks].reverse()) {
    if (mark.kind === "text") {
      const x = (p.x - mark.x) * width, y = (p.y - mark.y) * height;
      if (x >= 0 && x <= mark.widthPx && y >= 0 && y <= textHeight) return mark;
      continue;
    }
    const r = Math.max(8, mark.width * Math.min(width, height));
    for (let i = 0; i < mark.points.length; i++) {
      const a = mark.points[Math.max(0, i - 1)], b = mark.points[i];
      const dx = (b.x - a.x) * width, dy = (b.y - a.y) * height;
      const x = (p.x - a.x) * width, y = (p.y - a.y) * height;
      const t = clamp((x * dx + y * dy) / (dx * dx + dy * dy || 1));
      if ((x - t * dx) ** 2 + (y - t * dy) ** 2 <= r * r) return mark;
    }
  }
}

export function editFrameTimes(clip, marks) {
  const frames = clip.frameTimes ?? Array.from({ length: Math.ceil(clip.durationMs / 40) }, (_, i) => i * 40);
  return [...new Set([0, ...frames, ...marks.flatMap(m => [m.from, m.to])])]
    .filter(t => t >= 0 && t < clip.durationMs).sort((a, b) => a - b);
}

function videoEvent(video, event, signal, request) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    function cleanup() {
      video.removeEventListener(event, complete); video.removeEventListener("error", failure);
      signal.removeEventListener("abort", abort);
    }
    function complete() { cleanup(); resolve(); }
    function failure() { cleanup(); reject(new Error("Браузер не смог прочитать кадр записи.")); }
    function abort() { cleanup(); reject(signal.reason); }
    video.addEventListener(event, complete);
    video.addEventListener("error", failure);
    signal.addEventListener("abort", abort, { once: true });
    try { request(); } catch (error) { cleanup(); reject(error); }
  });
}

// Encode at the original presentation times, adding frames only at the start
// or end of an annotation. A stationary screen may span several seconds.
export async function exportActionClip(clip, url, crop, marks, signal, progress, createEncoder = createMovieWebmEncoder) {
  if (!crop && !marks.length) return clip.blob;
  const video = document.createElement("video");
  video.preload = "auto"; video.muted = true; video.playsInline = true;
  const encoder = createEncoder();
  const abort = () => encoder.close();
  signal.addEventListener("abort", abort, { once: true });
  try {
    await videoEvent(video, "loadeddata", signal, () => { video.src = url; video.load(); });
    const output = pixelCrop(crop, video.videoWidth, video.videoHeight);
    const canvas = document.createElement("canvas");
    canvas.width = output.w; canvas.height = output.h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true, alpha: false });
    const times = editFrameTimes(clip, marks);
    for (let i = 0; i < times.length; i++) {
      signal.throwIfAborted();
      const t = times[i];
      if (i) {
        const pos = (t + 0.25) / 1000;
        await videoEvent(video, "seeked", signal, () => { video.currentTime = pos; });
      }
      const w = video.videoWidth, h = video.videoHeight;
      const src = pixelCrop(crop, w, h);
      ctx.drawImage(video, src.x, src.y, src.w, src.h, 0, 0, output.w, output.h);
      ctx.save();
      ctx.scale(output.w / src.w, output.h / src.h); ctx.translate(-src.x, -src.y);
      for (const mark of marks) if (mark.from <= t && t < mark.to) drawStroke(ctx, mark, w, h);
      ctx.restore();
      const next = times[i + 1] ?? clip.durationMs;
      await encoder.addFrame(ctx.getImageData(0, 0, output.w, output.h), { delayMs: next - t });
      progress((i + 1) / times.length);
    }
    signal.throwIfAborted();
    return await encoder.finish();
  } finally {
    signal.removeEventListener("abort", abort); encoder.close();
    video.removeAttribute("src"); video.load();
  }
}
