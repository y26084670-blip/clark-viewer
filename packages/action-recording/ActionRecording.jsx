import { createEffect, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { createActionCapture, currentTabSource } from "./actionCapture.js";
import { prepareActionClip } from "./actionVideo.js";
import { ActionRecordingPreview } from "./ActionRecordingPreview.jsx";
import { StrokeLayer } from "./StrokeLayer.jsx";
import "./ActionRecording.css";

export function ActionRecording(props) {
  const [phase, setPhase] = createSignal("idle"), [sharing, setSharing] = createSignal(false);
  const [series, setSeries] = createSignal(false), [mode, setMode] = createSignal("control");
  const [marks, setMarks] = createSignal([]), [clip, setClip] = createSignal(null), [error, setError] = createSignal("");
  const [overlayParent, setOverlayParent] = createSignal(document.body);
  let capture, opener, nextId = 0, pending, disposed = false;
  function restoreFocus() { if (opener?.isConnected && !document.querySelector("dialog:modal")) opener.focus({ preventScroll: true }); }
  function reviewClosed() { setClip(null); capture.closeReview(); queueMicrotask(restoreFocus); }
  function start(button) {
    if (phase() === "recording") { capture.stop(); return; }
    if (phase() !== "idle") return;
    if (button) opener = button;
    setError(""); setMarks([]); setMode("control"); nextId = 0;
    if (!sharing()) setSeries(false);
    void capture.start();
  }
  onMount(() => {
    const source = currentTabSource(props.application);
    capture = createActionCapture({
      source, application: props.application, keepSession: series, onSharing: setSharing,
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
    const escape = e => {
      if (e.key !== "Escape" || (phase() !== "recording" && !(escapeHeld && e.repeat))) return;
      e.preventDefault(); e.stopImmediatePropagation(); escapeHeld = true; capture.stop();
    };
    const release = e => { if (e.key === "Escape") escapeHeld = false; };
    const hide = () => capture.endSession();
    window.addEventListener("keydown", escape, true);
    window.addEventListener("keyup", release, true);
    window.addEventListener("pagehide", hide);
    onCleanup(() => {
      disposed = true; props.bind(null); pending?.abort(); capture.dispose();
      window.removeEventListener("keydown", escape, true); window.removeEventListener("keyup", release, true);
      window.removeEventListener("pagehide", hide);
    });
  });
  createEffect(() => {
    const p = phase(), shared = sharing();
    if (p !== "recording" && !shared) return;
    const old = document.title;
    document.title = (p === "recording" ? "● Запись · Esc — завершить | " : "Захват вкладки активен | ") + old;
    onCleanup(() => { document.title = old; });
  });
  // Put the pen above application dialogs as well as over the 3D canvas.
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
    <Show when={phase() === "recording"}><Portal mount={overlayParent()}>
      <div class="action-live-layer"><StrokeLayer label={`Рисование поверх ${props.application}`} mode={mode()} marks={marks()}
        onAdd={mark => setMarks(list => [...list, { ...mark, id: ++nextId }])}
        onErase={id => setMarks(list => list.filter(m => m.id !== id))} /></div>
    </Portal><Portal mount={overlayParent() === document.body ? props.toolbarSlot() : overlayParent()}>
      <div class="action-live-bar" role="group" aria-label="Запись действий">
        <For each={[[ "control", "Управление" ], [ "marker", "Маркер" ], [ "eraser", "Ластик" ]]}>{([id, label]) =>
          <button type="button" aria-pressed={mode() === id} onClick={() => setMode(id)}>{label}</button>}</For>
        <label title="Оставить захват активным между фрагментами"><input type="checkbox" checked={series()}
          onChange={e => setSeries(e.currentTarget.checked)} />Серия</label>
        <button type="button" class="action-stop" title="Остановить запись и открыть предпросмотр" onClick={() => capture.stop()}>Стоп · Esc</button>
      </div>
    </Portal></Show>
    <Show when={phase() === "idle" && sharing()}><Portal mount={props.toolbarSlot()}>
      <div class="action-live-bar action-session-bar" role="group" aria-label="Сеанс захвата">
        <span>Захват активен</span><button type="button" onClick={() => start()}>Следующий фрагмент</button>
        <button type="button" onClick={() => capture.endSession()}>Завершить сеанс</button>
      </div>
    </Portal></Show>
    <Show when={phase() === "finishing"}><Portal><div class="action-notice" role="status">Подготовка записи…</div></Portal></Show>
    <Show when={phase() === "review" && clip()} keyed>{result => <Portal>
      <ActionRecordingPreview application={props.application} createEncoder={props.createEncoder} clip={result} catalogRoot={props.catalogRoot} sharing={sharing()} onEndSession={() => capture.endSession()} onClose={reviewClosed} />
    </Portal>}</Show>
    <Show when={error()}><Portal><div class="action-notice" role="alert">{error()}
      <button type="button" onClick={() => setError("")}>Закрыть</button></div></Portal></Show>
  </>;
}
