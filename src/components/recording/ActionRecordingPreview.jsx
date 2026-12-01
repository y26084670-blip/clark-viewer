import { createEffect, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { movieTimestamp } from "../../services/movie/movieFilename.js";
import { actionFilename, clamp, exportActionClip, pixelCrop } from "../../services/recording/actionVideo.js";
import { StrokeLayer } from "./StrokeLayer.jsx";

const modes = [
  ["control", "Просмотр", "Просмотреть запись и выбрать момент на шкале"],
  ["marker", "Маркер", "Нарисовать пометку на кадре и задать интервал её показа"],
  ["move", "Сдвинуть пометку", "Перетащить штрих, добавленный в предпросмотре, на новое место для всего интервала его показа"],
  ["eraser", "Ластик", "Удалить штрих, добавленный в предпросмотре"],
  ["crop", "Кадрировать", "Выделить прямоугольную область для всех кадров сохраняемого видео"],
];
const seconds = ms => (ms / 1000).toLocaleString("ru-RU", { maximumFractionDigits: 2 });

export function ActionRecordingPreview(props) {
  const clip = props.clip, url = URL.createObjectURL(clip.blob), length = clip.durationMs;
  const [name, setName] = createSignal(movieTimestamp(clip.date));
  const [mode, setMode] = createSignal("control"), [time, setTime] = createSignal(0), [playing, setPlaying] = createSignal(false);
  const [size, setSize] = createSignal(null), [crop, setCrop] = createSignal(null);
  const [marks, setMarks] = createSignal([]), [selected, select] = createSignal(null);
  const [saving, setSaving] = createSignal(false), [progress, setProgress] = createSignal(null), [error, setError] = createSignal("");
  let dialog, video, input, job, disposed = false, nextId = 0;
  const current = () => marks().find(m => m.id === selected());
  const visible = () => marks().filter(m => m.from <= time() && time() < m.to);
  const output = () => size() && pixelCrop(crop(), ...size());
  const filename = () => actionFilename(name());
  function syncTime() { setTime(clamp(Math.round(video.currentTime * 1000), 0, length)); }
  function seek(t) { video.pause(); setTime(t); video.currentTime = t / 1000; }
  function chooseMode(value) { video.pause(); setMode(value); }
  function add(mark) {
    const id = ++nextId, from = Math.min(time(), length - 1);
    if (time() === length) seek(from);
    setMarks(list => [...list, { ...mark, id, from, to: length }]); select(id);
  }
  function remove(id) { setMarks(list => list.filter(m => m.id !== id)); if (selected() === id) select(null); }
  function move(mark) { setMarks(list => list.map(m => m.id === mark.id ? mark : m)); }
  function interval(key, event) {
    const mark = current(), value = event.currentTarget.valueAsNumber;
    if (!mark) return;
    if (Number.isFinite(value)) {
      const ms = Math.round(value * 1000);
      move({ ...mark, [key]: key === "from" ? clamp(ms, 0, mark.to - 1) : clamp(ms, mark.from + 1, length) });
    }
    event.currentTarget.value = String(current()[key] / 1000);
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
      if (handle && handle.name !== actionFilename(handle.name.slice(5, -5)))
        throw new Error("Сохраните файл с префиксом USER_ и расширением .webm.");
      const blob = await exportActionClip(clip, url, crop(), marks(), abort.signal, setProgress);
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
  return <dialog ref={dialog} class="viewer-movie-dialog action-review" aria-label="Сохранить запись действий"
    onCancel={e => { e.preventDefault(); cancel(); }}>
    <h2>Запись действий</h2>
    <div class="action-video-stage" style={{ width: `min(100%, ${45 * (size() ? size()[0]/size()[1] : 16/9)}dvh)` }}>
      <video ref={video} src={url} muted playsinline preload="auto" aria-label="Предпросмотр записи действий"
        onLoadedMetadata={() => { if (video.videoWidth) setSize([video.videoWidth, video.videoHeight]); }}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onSeeked={syncTime}
        onEnded={() => { setPlaying(false); setTime(length); }}
        onError={() => setError("Браузер не смог открыть предпросмотр WebM.")} />
      <StrokeLayer label="Пометки и рамка кадрирования" mode={saving() ? "control" : mode()} marks={visible()} crop={crop()}
        onInteract={() => video.pause()} onAdd={add} onErase={remove} onMove={move} onSelect={select} onCrop={setCrop} />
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
        <For each={modes}>{([key, label, title]) => <button type="button" title={title}
          disabled={!size() || ((key === "move" || key === "eraser") && !visible().length)}
          aria-pressed={mode() === key} onClick={() => chooseMode(key)}>{label}</button>}</For>
      </div>
      <Show when={mode() === "crop"}>
        <p class="viewer-movie-note">Обведите мышью область, которую нужно оставить во всём ролике. Рамку можно перетащить за середину или изменить за угол.</p>
      </Show>
      <Show when={mode() === "move"}>
        <p class="viewer-movie-note">Перетащите пометку мышью. Её положение изменится на всём интервале показа.</p>
      </Show>
      <Show when={size() && (mode() === "crop" || crop())}>
        <div class="action-crop-info">
          <span>Размер сохраняемого кадра <output aria-label="Размер сохраняемого кадра">{output().w} × {output().h}</output> пикс.</span>
          <Show when={crop()}><button type="button" onClick={() => setCrop(null)}>Сбросить рамку</button></Show>
        </div>
      </Show>
      <Show when={marks().length}>
        <div class="action-mark-times">
          <label>Пометка <select value={selected() ?? ""} onChange={e => { video.pause(); select(Number(e.currentTarget.value)); }}>
            <option value="">Выберите</option><For each={marks()}>{m => <option value={m.id}>{m.id}</option>}</For>
          </select></label>
          <Show when={current()}><label>С, с <input type="number" step=".001" min="0" max={length/1000}
            value={current().from/1000} onChange={e => interval("from", e)} /></label>
            <label>До, с <input type="number" step=".001" min="0" max={length/1000}
              value={current().to/1000} onChange={e => interval("to", e)} /></label>
            <button type="button" onClick={() => remove(selected())}>Удалить пометку</button></Show>
        </div>
      </Show>
      <label class="action-filename">Имя файла
        <span><span>USER_</span><input ref={input} aria-label="Редактируемая часть имени файла" type="text"
          value={name()} onInput={e => setName(e.currentTarget.value)} /><span>.webm</span></span>
      </label>
      <Show when={!filename()}><p class="viewer-movie-error">Введите допустимое имя файла.</p></Show>
    </fieldset>
    <Show when={clip.notice}><p class="viewer-movie-note">{clip.notice}</p></Show>
    <Show when={error()}><p role="alert" class="viewer-movie-error">{error()}</p></Show>
    <Show when={saving()}><p role="status">{progress() == null ? "Подготовка к сохранению…" : `Обработка кадров · ${Math.round(progress()*100)} %`}</p></Show>
    <div class="viewer-movie-actions">
      <Show when={props.sharing}><button type="button" onClick={props.onEndSession}>Завершить сеанс захвата</button></Show>
      <button type="button" disabled={!filename() || saving()} onClick={save}>Сохранить WebM</button>
      <button type="button" onClick={cancel}>{saving() ? "Прервать сохранение" : "Отмена"}</button>
    </div>
  </dialog>;
}
