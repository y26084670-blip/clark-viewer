import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { clamp, drawStroke, strokeAt } from "../../services/recording/actionVideo.js";

function box(a, b) { return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }; }
function hitCorner(rect, p, w, h) {
  for (const x of [rect.x, rect.x + rect.w]) for (const y of [rect.y, rect.y + rect.h]) {
    if (Math.abs(x - p.x) * w <= 9 && Math.abs(y - p.y) * h <= 9)
      return { x: x === rect.x ? rect.x + rect.w : rect.x, y: y === rect.y ? rect.y + rect.h : rect.y };
  }
}

// Coordinates are fractions of the entire video frame, independent of preview size or display DPI.
export function StrokeLayer(props) {
  let canvas, gesture;
  const [size, setSize] = createSignal([0, 0]);
  const [draft, setDraft] = createSignal();
  const [rubberBand, setRubberBand] = createSignal();
  onMount(() => {
    const observer = new ResizeObserver(() => {
      const r = canvas.getBoundingClientRect();
      setSize([Math.round(r.width * devicePixelRatio), Math.round(r.height * devicePixelRatio)]);
    });
    observer.observe(canvas); onCleanup(() => observer.disconnect());
  });
  createEffect(() => {
    const [w, h] = size(), marks = props.marks, active = draft(), crop = rubberBand() ?? props.crop;
    if (!canvas || !w || !h) return;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);
    for (const mark of marks) if (mark.id !== active?.id) drawStroke(ctx, mark, w, h);
    if (active) drawStroke(ctx, active, w, h);
    if (crop) {
      const x = crop.x * w, y = crop.y * h, width = crop.w * w, height = crop.h * h;
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.rect(x, y, width, height);
      ctx.fillStyle = "rgba(0,0,0,.60)"; ctx.fill("evenodd");
      ctx.strokeStyle = "#fff"; ctx.lineWidth = devicePixelRatio; ctx.setLineDash([6 * devicePixelRatio, 4 * devicePixelRatio]); ctx.strokeRect(x, y, width, height);
      ctx.fillStyle = "#fff"; const dot = 3 * devicePixelRatio;
      for (const a of [x, x + width]) for (const b of [y, y + height]) ctx.fillRect(a - dot, b - dot, 2 * dot, 2 * dot);
      ctx.restore();
    }
  });
  function point(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
  }
  function erase(p) {
    const hit = strokeAt(props.marks, p, canvas.clientWidth, canvas.clientHeight);
    if (hit) props.onErase(hit.id);
  }
  function down(event) {
    if (gesture || event.button !== 0 || !event.isPrimary || props.mode === "control") return;
    event.preventDefault(); event.stopPropagation();
    props.onInteract?.();
    const p = point(event), mode = props.mode;
    gesture = { mode, id: event.pointerId, start: p };
    canvas.setPointerCapture(event.pointerId);
    if (mode === "marker") setDraft({ points: [p], width: .006 });
    if (mode === "eraser") erase(p);
    if (mode === "move") {
      const mark = strokeAt(props.marks, p, canvas.clientWidth, canvas.clientHeight);
      if (mark) {
        gesture.mark = mark;
        gesture.bounds = mark.points.reduce((b, q) => ({
          x: Math.min(b.x,q.x), y: Math.min(b.y,q.y), right: Math.max(b.right,q.x), bottom: Math.max(b.bottom,q.y)
        }), { x: 1, y: 1, right: 0, bottom: 0 });
        props.onSelect?.(mark.id); setDraft(mark);
      }
    }
    if (mode === "crop") {
      const r = props.crop;
      if (r) {
        const opposite = hitCorner(r, p, canvas.clientWidth, canvas.clientHeight);
        if (opposite) gesture.start = opposite;
        else if (p.x > r.x && p.x < r.x+r.w && p.y > r.y && p.y < r.y+r.h) gesture.rect = r;
      }
    }
  }
  function move(event) {
    if (gesture?.id !== event.pointerId) return;
    const g = gesture, p = point(event);
    const dx = p.x - g.start.x, dy = p.y - g.start.y;
    if (g.mode === "marker") {
      const last = draft().points.at(-1);
      if (p.x !== last.x || p.y !== last.y) setDraft(m => ({ ...m, points: [...m.points, p] }));
    } else if (g.mode === "eraser") erase(p);
    else if (g.mode === "move" && g.mark) {
      const x = clamp(dx, -g.bounds.x, 1-g.bounds.right), y = clamp(dy, -g.bounds.y, 1-g.bounds.bottom);
      setDraft({ ...g.mark, points: g.mark.points.map(q => ({ x: q.x+x, y: q.y+y })) });
    } else if (g.mode === "crop") {
      const r = g.rect;
      setRubberBand(r ? { ...r, x: clamp(r.x+dx, 0, 1-r.w), y: clamp(r.y+dy, 0, 1-r.h) } : box(g.start, p));
    }
  }
  function end(event, commit) {
    if (gesture?.id !== event.pointerId) return;
    if (commit) {
      move(event);
      if (gesture.mode === "marker") props.onAdd(draft());
      if (gesture.mode === "move" && gesture.mark) props.onMove(draft());
      const rect = rubberBand();
      if (gesture.mode === "crop" && rect && rect.w*canvas.clientWidth >= 3 && rect.h*canvas.clientHeight >= 3) props.onCrop(rect);
    }
    gesture = null; setDraft(); setRubberBand();
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  }
  return <canvas ref={canvas} class="action-ink" classList={{ "action-ink-active": props.mode !== "control" }}
    aria-label={props.label} onPointerDown={down} onPointerMove={move}
    onPointerUp={e => end(e, true)} onPointerCancel={e => end(e, false)} onLostPointerCapture={e => end(e, false)} />;
}
