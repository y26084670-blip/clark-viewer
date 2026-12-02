import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";
import { movieTimestamp } from "./timestamp.js";
import { actionFilePrefixes, actionFilename, matchesActionFilename, clamp, exportActionClip, pixelCrop } from "./actionVideo.js";
import { StrokeLayer } from "./StrokeLayer.jsx";

const seconds = ms => (ms / 1000).toLocaleString("ru-RU", { maximumFractionDigits: 2 });

export function ActionRecordingPreview(props) {
  const clip = props.clip, url = URL.createObjectURL(clip.blob), length = clip.durationMs;
  const [name, setName] = createSignal(movieTimestamp(clip.date));
  const [time, setTime] = createSignal(0), [playing, setPlaying] = createSignal(false);
  const [size, setSize] = createSignal(null), [crop, setCrop] = createSignal(null);
  const [cropping, setCropping] = createSignal(false);
  const [saving, setSaving] = createSignal(false), [progress, setProgress] = createSignal(null), [error, setError] = createSignal("");
  let dialog, video, input, job, disposed = false;
  const output = () => size() && pixelCrop(crop(), ...size());
  const prefix = actionFilePrefixes[props.application];
  const filename = () => actionFilename(prefix, name());
  function syncTime() { setTime(clamp(Math.round(video.currentTime * 1000), 0, length)); }
  function seek(t) { video.pause(); setTime(t); video.currentTime = t / 1000; }
  function toggleCrop() {
    video.pause();
    if (cropping()) setCrop(null);
    setCropping(active => !active);
  }
  function cancel() {
    if (saving()) job?.abort();
    else props.onClose();
  }
  async function save() {
    if (!filename() || saving()) return;
    video.pause();
    const abort = new AbortController();
    job = abort; setSaving(true); setError(""); setProgress(null);
    const target = filename();
    let writer;
    try {
      // Open the native picker in this click, before waiting for any encoding.
      const directory = props.catalogRoot;
      const handle = window.showSaveFilePicker && await window.showSaveFilePicker({
        ...(directory?.kind === "directory" && !directory.cloud ? { startIn: directory } : {}),
        suggestedName: target, types: [{ description: "Видео WebM", accept: { "video/webm": [".webm"] } }],
      });
      if (handle && !matchesActionFilename(prefix, handle.name))
        throw new Error(`Сохраните файл с префиксом ${prefix} и расширением .webm.`);
      const blob = await exportActionClip(clip, url, crop(), [], abort.signal, setProgress, props.createEncoder);
      abort.signal.throwIfAborted();
      if (handle) {
        writer = await handle.createWritable();
        abort.signal.throwIfAborted();
        await writer.write(blob); abort.signal.throwIfAborted();
        await writer.close(); writer = null;
      } else {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob); link.download = target;
        document.body.append(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      }
      if (!disposed) props.onClose();
    } catch (failure) {
      if (writer) await writer.abort().catch(() => {});
      if (!disposed && failure?.name !== "AbortError") setError(failure.message || String(failure));
    } finally { job = null; if (!disposed) setSaving(false); }
  }
  onMount(() => { dialog.showModal(); input.focus(); input.select(); });
  onCleanup(() => { disposed = true; job?.abort(); video?.pause(); URL.revokeObjectURL(url); });
  createEffect(() => {
    if (!playing()) return;
    let frame;
    function tick() { syncTime(); frame = requestAnimationFrame(tick); }
    tick(); onCleanup(() => cancelAnimationFrame(frame));
  });
  return <dialog ref={dialog} class="action-review" aria-label="Сохранить запись действий"
    onCancel={e => { e.preventDefault(); cancel(); }}>
    <h2>Запись действий</h2>
    <div class="action-video-stage" style={{ width: `min(100%, ${45 * (size() ? size()[0]/size()[1] : 16/9)}dvh)` }}>
      <video ref={video} src={url} muted playsinline preload="auto" aria-label="Предпросмотр записи действий"
        onLoadedMetadata={() => { if (video.videoWidth) setSize([video.videoWidth, video.videoHeight]); }}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onSeeked={syncTime}
        onEnded={() => { setPlaying(false); setTime(length); }}
        onError={() => setError("Браузер не смог открыть предпросмотр WebM.")} />
      <Show when={cropping()}>
        <StrokeLayer label="Рамка кадрирования" mode={saving() ? "control" : "crop"} marks={[]} crop={crop()}
          onInteract={() => video.pause()} onCrop={setCrop} />
      </Show>
    </div>
    <fieldset disabled={saving()} class="action-controls">
      <div class="action-transport">
        <button type="button" disabled={!size()} onClick={() => {
          if (!video.paused) video.pause();
          else { if (video.ended || time() >= length) video.currentTime = 0; video.play().catch(e => setError(e.message)); }
        }}>{playing() ? "Пауза" : "Воспроизвести"}</button>
        <input aria-label="Момент записи" type="range" min="0" max={length} step="1" value={time()}
          disabled={!size()} onInput={e => seek(e.currentTarget.valueAsNumber)} />
        <output>{seconds(time())} / {seconds(length)} с</output>
      </div>
      <div class="action-tools" role="group" aria-label="Правка записи">
        <button type="button" disabled={!size()} aria-pressed={cropping()} aria-describedby="action-crop-help"
          onClick={toggleCrop}>Кадрировать</button>
        <span class="action-help" id="action-crop-help">Обведите мышью область, которую нужно оставить во всём ролике. Рамку можно перетащить за середину или изменить за угол. Повторное нажатие вернёт полный кадр.</span>
      </div>
      <Show when={size()}>
        <div class="action-crop-info">
          <span>Размер сохраняемого кадра <output aria-label="Размер сохраняемого кадра">{output().w} × {output().h}</output> пикс.</span>
        </div>
      </Show>
      <label class="action-filename">Имя файла
        <span><span>{prefix}</span><input ref={input} aria-label="Редактируемая часть имени файла" type="text"
          value={name()} onInput={e => setName(e.currentTarget.value)} /><span>.webm</span></span>
      </label>
      <Show when={!filename()}><p class="action-error">Введите допустимое имя файла.</p></Show>
    </fieldset>
    <Show when={clip.notice}><p class="action-help">{clip.notice}</p></Show>
    <Show when={error()}><p role="alert" class="action-error">{error()}</p></Show>
    <Show when={saving()}><p role="status">{progress() == null ? "Подготовка к сохранению…" : `Обработка кадров · ${Math.round(progress()*100)} %`}</p></Show>
    <div class="action-review-actions">
      <button type="button" disabled={!filename() || saving()} onClick={save}>Сохранить WebM</button>
      <button type="button" onClick={cancel}>{saving() ? "Прервать сохранение" : "Отмена"}</button>
    </div>
  </dialog>;
}
