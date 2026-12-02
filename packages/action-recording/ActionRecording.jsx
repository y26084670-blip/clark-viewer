import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { createActionCapture, currentTabSource } from "./actionCapture.js";
import { prepareActionClip } from "./actionVideo.js";
import { ActionRecordingPreview } from "./ActionRecordingPreview.jsx";
import { StrokeLayer } from "./StrokeLayer.jsx";
import "./ActionRecording.css";

const recordingModes = [
  { tool: "control", label: "Управление" },
  { tool: "marker", label: "Маркер" },
  { tool: "text", label: "Текст" },
  { tool: "eraser", label: "Ластик" },
];

function RecordingToolbar(props) {
  let drag;
  function startDrag(event) {
    if (drag || !event.isPrimary || event.button !== 0 || event.target.closest("button")) return;
    event.preventDefault();
    const bar = event.currentTarget, rect = bar.getBoundingClientRect();
    drag = { id: event.pointerId, offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top };
    bar.setPointerCapture(event.pointerId);
  }
  function moveDrag(event) {
    if (drag?.id !== event.pointerId) return;
    const bar = event.currentTarget;
    bar.style.setProperty("--bar-x", `${event.clientX - drag.offsetX}px`);
    bar.style.setProperty("--bar-y", `${event.clientY - drag.offsetY}px`);
  }
  function endDrag(event) {
    if (drag?.id === event.pointerId) drag = null;
  }
  return <div class="action-live-bar" role="group" aria-label="Запись действий"
    title="Перетащите панель за подсказку или рамку"
    on:pointerdown={startDrag} on:pointermove={moveDrag} on:pointerup={endDrag}
    on:pointercancel={endDrag} on:lostpointercapture={endDrag}>
    <button id="action-recording-mode" type="button" title="Переключить режим записи" aria-keyshortcuts="Control+E"
      aria-describedby="action-mode-help" onClick={props.onCycle}>{props.label}</button>
    <span id="action-mode-help">переключение режимов: <kbd>Ctrl-E</kbd>, стоп: <kbd>Esc</kbd></span>
  </div>;
}

export function ActionRecording(props) {
  const [phase, setPhase] = createSignal("idle"), [modeIndex, setModeIndex] = createSignal(0);
  const [marks, setMarks] = createSignal([]), [clip, setClip] = createSignal(null), [error, setError] = createSignal("");
  const [overlayParent, setOverlayParent] = createSignal(document.body);
  let capture, opener, nextId = 0, pending, disposed = false;
  const mode = () => recordingModes[modeIndex()];
  function cycleMode() { setModeIndex(index => (index + 1) % recordingModes.length); }
  function restoreFocus() { if (opener?.isConnected && !document.querySelector("dialog:modal")) opener.focus({ preventScroll: true }); }
  function reviewClosed() { setClip(null); capture.closeReview(); queueMicrotask(restoreFocus); }
  function start(button) {
    if (phase() === "recording") { capture.stop(); return; }
    if (phase() !== "idle") return;
    if (button) opener = button;
    setError(""); setMarks([]); setModeIndex(0); nextId = 0;
    void capture.start();
  }
  onMount(() => {
    const source = currentTabSource(props.application);
    capture = createActionCapture({
      source, application: props.application,
      onState: s => { setPhase(s); props.onPhase(s); },
      onError: e => { setError(e.message || String(e)); queueMicrotask(restoreFocus); },
      async onClip(raw) {
        const job = new AbortController(); pending = job;
        let result;
        try { result = await prepareActionClip(raw, job.signal); }
        catch (failure) {
          if (job.signal.aborted) throw failure;
          result = { ...raw, notice: `Исходная запись доступна для сохранения. Ошибка подготовки к перемотке: ${failure.message}` };
        } finally { pending = null; }
        if (!disposed) setClip(result);
      },
    });
    props.bind({ start });
    let escapeHeld = false;
    const keydown = event => {
      if (event.key === "Escape" && (phase() === "recording" || (escapeHeld && event.repeat))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        escapeHeld = true;
        capture.stop();
        return;
      }
      if (phase() !== "recording" || event.code !== "KeyE" || !event.ctrlKey
        || event.altKey || event.shiftKey || event.metaKey || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) cycleMode();
    };
    const release = e => { if (e.key === "Escape") escapeHeld = false; };
    const hide = () => capture.stop();
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", release, true);
    window.addEventListener("pagehide", hide);
    onCleanup(() => {
      disposed = true; props.bind(null); pending?.abort(); capture.dispose();
      window.removeEventListener("keydown", keydown, true); window.removeEventListener("keyup", release, true);
      window.removeEventListener("pagehide", hide);
    });
  });
  createEffect(() => {
    if (phase() !== "recording") return;
    const old = document.title;
    document.title = "● Запись · Esc — завершить | " + old;
    onCleanup(() => { document.title = old; });
  });
  // Keep the ink and toolbar in the captured document, including its active modal.
  createEffect(() => {
    if (phase() !== "recording") return;
    const followDialog = () => {
      const dialogs = document.querySelectorAll("dialog:modal");
      setOverlayParent(document.activeElement?.closest("dialog:modal") ?? dialogs[dialogs.length - 1] ?? document.body);
    };
    followDialog();
    const observer = new MutationObserver(followDialog);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
    onCleanup(() => observer.disconnect());
  });
  return <>
    <Show when={phase() === "recording"}><Portal mount={overlayParent()} ref={host => { host.style.display = "contents"; }}>
      <div class="action-live-layer"><StrokeLayer label={`Рисование поверх ${props.application}`} mode={mode().tool} marks={marks()}
        onAdd={mark => setMarks(list => [...list, { ...mark, id: ++nextId }])}
        onErase={id => setMarks(list => list.filter(m => m.id !== id))} /></div>
      <RecordingToolbar label={mode().label} onCycle={cycleMode} />
    </Portal></Show>
    <Show when={phase() === "finishing"}><Portal><div class="action-notice" role="status">Подготовка записи…</div></Portal></Show>
    <Show when={phase() === "review" && clip()} keyed>{result => <Portal>
      <ActionRecordingPreview application={props.application} createEncoder={props.createEncoder} clip={result} catalogRoot={props.catalogRoot} onClose={reviewClosed} />
    </Portal>}</Show>
    <Show when={error()}><Portal><div class="action-notice" role="alert">{error()}
      <button type="button" onClick={() => setError("")}>Закрыть</button></div></Portal></Show>
  </>;
}
