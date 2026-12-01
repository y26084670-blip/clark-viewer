import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { TaskTextProtocolsDialog } from "../tasks/TaskTextProtocolsDialog.jsx";
import { ElementFaceCurrentsDialog } from "../ElementFaceCurrentsDialog.jsx";
import { saveTaskGif } from "../../services/taskGifService.js";
import { listTaskTestProtocols, readTaskTestProtocol } from "../../services/taskTestProtocolService.js";
import "./ViewerToolsMenu.css";

export function ViewerToolsMenu(props) {
  const menuId = createUniqueId(), titleId = createUniqueId(), protocolsTitleId = createUniqueId();
  const selectionTab = () => props.tabIndex === 0;
  const testProtocolTask = () => selectionTab() ? props.selectedTask : props.task;
  const testProtocolEligible = () => selectionTab() ? props.selectionActionsEligible : props.taskActionsEligible;
  const canEditProtocol = createMemo(() => Boolean(testProtocolTask()) && !testProtocolTask()?.handle?.cloud && Boolean(testProtocolEligible()));
  const [textProtocolHandle, setTextProtocolHandle] = createSignal(null);
  let recordMenuItem, taskProtocolMenuItem, textProtocolMenuItem, faceCurrentsMenuItem, comparisonMenuItem;
  const [currentsTask, setCurrentsTask] = createSignal(null);
  createEffect(() => { if (currentsTask() && currentsTask() !== props.task) setCurrentsTask(null); });
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [menuPosition, setMenuPosition] = createSignal({ left: 8, top: 8 });
  const [dialogOpen, setDialogOpen] = createSignal(false);
  const [phase, setPhase] = createSignal("setup");
  const [intervalMs, setIntervalMs] = createSignal(100);
  const [progress, setProgress] = createSignal({ phase: "preparing", completed: 0, total: 0, step: null });
  const [error, setError] = createSignal("");
  const [result, setResult] = createSignal(null);
  const [saveInTask, setSaveInTask] = createSignal(true);
  const [saving, setSaving] = createSignal(false);
  const [savedNotice, setSavedNotice] = createSignal("");
  const [protocols, setProtocols] = createSignal([]);
  const [protocolScanning, setProtocolScanning] = createSignal(false);
  const [protocolScanError, setProtocolScanError] = createSignal("");
  const [protocolOpenError, setProtocolOpenError] = createSignal("");
  const [protocolsDialogOpen, setProtocolsDialogOpen] = createSignal(false);
  const [protocolOpening, setProtocolOpening] = createSignal("");
  let trigger, menu, menuItem, protocolsMenuItem, dialog, protocolsDialog, protocolsCloseButton;
  let intervalInput, cancelButton, saveButton, startButton;
  let runAbort, saveAbort, revision = 0, disposed = false;
  let protocolTaskHandle, protocolScanAbort, protocolReadAbort, protocolScanRevision = 0;
  const protocolTabs = new Set();
  let openedTask, openedTab, closeAfterRun = false, closeAfterSave = false;
  const running = () => phase() === "running" || phase() === "cancelling";
  const staticImage = () => props.frameCount === 1;
  const validInterval = () => staticImage() || (Number.isInteger(intervalMs()) && intervalMs() >= 20
    && intervalMs() <= 60000 && intervalMs() % 10 === 0);
  const focusSetup = () => (staticImage() ? startButton : intervalInput)?.focus();
  const duration = () => (props.frameCount * intervalMs() / 1000).toLocaleString("ru-RU", { maximumFractionDigits: 2 });
  const protocolsDisabledReason = () => {
    if (!testProtocolTask()?.handle) return selectionTab() ? "Выберите задание в списке." : "Загрузите задание.";
    if (!testProtocolEligible()) return "Дождитесь завершения текущей операции.";
    if (protocolScanning()) return "Поиск протоколов…";
    if (protocolScanError()) return protocolScanError();
    return protocols().length ? "" : "В comparison нет HTML-протоколов.";
  };

  function faceCurrentsDisabledReason() {
    if (selectionTab()) return "Откройте вкладку результатов загруженного задания.";
    const task = props.task;
    if (!task) return "Загрузите задание.";
    if (!props.taskActionsEligible) return "Дождитесь завершения текущей операции.";
    const je = task.metadata?.JE;
    if (je?.error) return je.error;
    if (!je?.steps?.length) return "В задании нет сохранённых результатов JE.";
    return task.elements?.some(record => record.targ === 0 && record.rv > 0)
      ? "" : "В задании нет элементов с рассчитанными токами проводимости.";
  }
  function openFaceCurrents() {
    if (faceCurrentsDisabledReason()) return;
    closeMenu();
    setCurrentsTask(props.task);
  }
  function closeFaceCurrents() {
    setCurrentsTask(null);
    queueMicrotask(() => trigger?.focus());
  }
  function openComparison() {
    if (!props.comparisonEligible) return;
    closeMenu();
    props.onCompareResults?.(trigger);
  }

  async function refreshProtocols(handle = testProtocolTask()?.handle) {
    const current = ++protocolScanRevision;
    protocolScanAbort?.abort();
    const abort = new AbortController(); protocolScanAbort = abort;
    setProtocols([]); setProtocolScanError(""); setProtocolScanning(Boolean(handle));
    try {
      const entries = handle ? await listTaskTestProtocols(handle, { signal: abort.signal }) : [];
      if (!disposed && current === protocolScanRevision && !abort.signal.aborted && handle === testProtocolTask()?.handle) {
        setProtocols(entries);
      }
    } catch (failure) {
      if (!disposed && current === protocolScanRevision && !abort.signal.aborted && handle === testProtocolTask()?.handle) {
        setProtocolScanError(`Не удалось найти протоколы: ${failure?.message ?? String(failure)}`);
      }
    } finally {
      if (!disposed && current === protocolScanRevision) { protocolScanAbort = null; setProtocolScanning(false); }
    }
  }
  function releaseProtocolTabs(all = false) {
    for (const item of protocolTabs) {
      if (all || item.tab.closed) { URL.revokeObjectURL(item.url); protocolTabs.delete(item); }
    }
  }
  function openProtocols() {
    if (protocolsDisabledReason()) return;
    closeMenu(); setProtocolOpenError(""); setProtocolsDialogOpen(true);
    queueMicrotask(() => protocolsCloseButton?.focus());
  }
  function closeProtocols() {
    protocolReadAbort?.abort(); protocolReadAbort = null; setProtocolOpening("");
    setProtocolsDialogOpen(false); trigger?.focus();
  }
  async function openProtocol(entry) {
    if (disposed || !protocolsDialogOpen() || protocolOpening() || !testProtocolEligible() || !protocols().includes(entry)) return;
    const handle = testProtocolTask()?.handle;
    setProtocolOpenError(""); releaseProtocolTabs();
    // Reserve the tab during the click, before the asynchronous filesystem read.
    const tab = window.open("", "_blank");
    if (!tab) { setProtocolOpenError("Браузер заблокировал новую вкладку. Разрешите её открытие и повторите попытку."); return; }
    const abort = new AbortController(); protocolReadAbort = abort;
    const closePending = () => tab.close();
    abort.signal.addEventListener("abort", closePending, { once: true });
    let url;
    setProtocolOpening(entry.path);
    try {
      tab.opener = null;
      const blob = await readTaskTestProtocol(entry.handle, { signal: abort.signal });
      if (disposed || abort.signal.aborted || handle !== testProtocolTask()?.handle || !protocolsDialogOpen() || tab.closed) {
        tab.close(); return;
      }
      url = URL.createObjectURL(blob);
      tab.location.replace(url);
      protocolTabs.add({ tab, url }); url = null;
    } catch (failure) {
      tab.close();
      if (!disposed && !abort.signal.aborted && handle === testProtocolTask()?.handle) {
        setProtocolOpenError(`Не удалось открыть ${entry.path}: ${failure?.message ?? String(failure)}`);
        // A deleted file must also disappear from the next list.
        void refreshProtocols(handle);
      }
    } finally {
      abort.signal.removeEventListener("abort", closePending);
      if (url) URL.revokeObjectURL(url);
      if (protocolReadAbort === abort) { protocolReadAbort = null; if (!disposed) setProtocolOpening(""); }
    }
  }
  const onProtocolFocus = () => { releaseProtocolTabs(); void refreshProtocols(); };
  window.addEventListener("focus", onProtocolFocus);

  function discardResult() {
    const previous = result();
    if (previous?.url) URL.revokeObjectURL(previous.url);
    setResult(null);
  }
  function closeMenu(restoreFocus = false) {
    setMenuOpen(false);
    if (restoreFocus) trigger?.focus();
  }
  function positionMenu() {
    if (!trigger) return;
    const bounds = trigger.getBoundingClientRect();
    const width = menu?.offsetWidth ?? 260, height = menu?.offsetHeight ?? 90;
    setMenuPosition({ left: Math.max(8, Math.min(bounds.right - width, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(bounds.bottom + 4, window.innerHeight - height - 8)) });
  }
  function toggleMenu() {
    if (menuOpen()) { closeMenu(); return; }
    void refreshProtocols();
    setMenuOpen(true);
    queueMicrotask(() => {
      if (menuOpen() && !disposed) {
        positionMenu();
        (menuItems()[0] ?? menu)?.focus({ preventScroll: true });
      }
    });
  }
  function openSetup() {
    if (selectionTab() || !props.eligible || running() || saving()) return;
    closeMenu(); discardResult(); setError(""); setPhase("setup");
    setSaveInTask(!props.task?.handle?.cloud); setSavedNotice("");
    openedTask = props.task; openedTab = props.tabIndex; closeAfterRun = false;
    setDialogOpen(true);
    queueMicrotask(focusSetup);
  }
  function cancelCapture(close = false) {
    if (!running()) return;
    closeAfterRun ||= close;
    setPhase("cancelling"); runAbort?.abort();
  }
  function closeDialog() {
    if (saving()) return;
    if (running()) { cancelCapture(true); return; }
    setDialogOpen(false); discardResult(); setError("");
    trigger?.focus();
  }
  async function startCapture() {
    if (running() || saving() || !props.eligible) return;
    if (!validInterval()) {
      setError("Введите интервал от 20 до 60000 мс с шагом 10 мс.");
      intervalInput?.focus(); return;
    }
    const current = ++revision;
    const capturedTask = props.task;
    const abort = new AbortController(); runAbort = abort;
    discardResult(); setError(""); setPhase("running"); closeAfterRun = false;
    setProgress({ phase: "preparing", completed: 0, total: props.frameCount, step: null });
    props.onBusyChange?.(true);
    queueMicrotask(() => cancelButton?.focus());
    try {
      const movie = await props.onRun({ intervalMs: staticImage() ? 100 : intervalMs(), signal: abort.signal,
        onProgress: value => { if (!disposed && current === revision) setProgress(value); } });
      if (disposed || current !== revision || abort.signal.aborted) return;
      if (!(movie?.blob instanceof Blob) || movie.blob.size === 0) throw new Error("Не удалось сформировать WebM.");
      setResult({ ...movie, task: capturedTask, url: URL.createObjectURL(movie.blob) });
      setPhase("ready");
      queueMicrotask(() => saveButton?.focus());
    } catch (failure) {
      if (disposed || current !== revision) return;
      if (failure?.name === "AbortError") abort.abort();
      else {
        setError(failure?.message ?? String(failure)); setPhase("error");
      }
    } finally {
      if (current === revision) {
        runAbort = null; props.onBusyChange?.(false);
        if (!disposed && phase() !== "error" && (abort.signal.aborted || phase() === "cancelling")) {
          setPhase("setup"); setError("");
          if (closeAfterRun) { setDialogOpen(false); discardResult(); trigger?.focus(); }
          else queueMicrotask(focusSetup);
        }
      }
    }
  }
  function changeSaveLocation(checked) {
    if (saving()) return;
    setSaveInTask(Boolean(checked)); setError(""); setSavedNotice("");
  }
  async function saveToTask() {
    const movie = result();
    if (!movie || !saveInTask() || saving() || running() || disposed) return;
    if (movie.task !== props.task || movie.task !== openedTask || props.tabIndex !== openedTab) {
      setError("Задание изменилось. Создайте фильм для текущего открытого задания."); return;
    }
    const current = ++revision;
    const abort = new AbortController(); saveAbort = abort; closeAfterSave = false;
    setSaving(true); setError(""); setSavedNotice(""); props.onBusyChange?.(true);
    try {
      // Call directly from the click before the first await, preserving browser
      // user activation for the directory's write-permission request.
      const saved = await saveTaskGif(movie.task?.handle, movie.blob, movie.filename, { signal: abort.signal });
      if (disposed || current !== revision || abort.signal.aborted || props.task !== movie.task) return;
      setSavedNotice(`Сохранено: output3XX/demo/${saved.name}`);
    } catch (failure) {
      if (!disposed && current === revision && !closeAfterSave) {
        setError(failure?.name === "AbortError" ? "Сохранение отменено. WebM доступен для повторного сохранения."
          : failure?.message ?? String(failure));
      }
    } finally {
      if (current === revision) {
        saveAbort = null; setSaving(false); props.onBusyChange?.(false);
        if (!disposed && closeAfterSave) closeDialog();
      }
    }
  }
  function onTriggerKeyDown(event) {
    if (event.code === "ArrowDown" || event.code === "ArrowUp") {
      event.preventDefault(); if (!menuOpen()) toggleMenu(); else menuItem?.focus();
    } else if (event.code === "Escape" && menuOpen()) {
      event.preventDefault(); closeMenu(true);
    }
  }
  const menuItems = () => [menuItem, recordMenuItem, taskProtocolMenuItem, textProtocolMenuItem, protocolsMenuItem, faceCurrentsMenuItem, comparisonMenuItem].filter(item => item && !item.disabled);
  function onMenuKeyDown(event) {
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.code)) {
      event.preventDefault();
      const items = menuItems();
      const current = Math.max(0, items.indexOf(event.target));
      const index = event.code === "Home" ? 0 : event.code === "End" ? items.length - 1
        : event.code === "ArrowUp" ? (current + items.length - 1) % items.length : (current + 1) % items.length;
      items[index]?.focus();
    } else if (event.code === "Escape") {
      event.preventDefault(); event.stopPropagation(); closeMenu(true);
    } else if (event.code === "Tab") closeMenu(true);
  }
  const progressText = () => {
    const current = progress();
    if (phase() === "cancelling") return "Отмена и восстановление вида…";
    if (current.phase === "encoding") return "Формирование WebM…";
    if (current.phase === "restoring") return "Восстановление исходного вида…";
    if (current.phase === "capturing") return `Кадр ${current.completed} из ${current.total}`;
    return "Подготовка кадров…";
  };

  createEffect(() => {
    const handle = testProtocolTask()?.handle;
    if (handle === protocolTaskHandle) return;
    protocolTaskHandle = handle;
    protocolReadAbort?.abort(); protocolReadAbort = null; setProtocolOpening("");
    setProtocolsDialogOpen(false); setProtocolOpenError("");
    void refreshProtocols(handle);
  });
  createEffect(() => {
    if (!protocolsDialog) return;
    if (protocolsDialogOpen()) { if (!protocolsDialog.open) protocolsDialog.showModal(); }
    else if (protocolsDialog.open) protocolsDialog.close();
  });
  createEffect(() => {
    if (!menuOpen()) return;
    const owner = trigger?.ownerDocument ?? document;
    const outside = event => {
      const path = event.composedPath?.() ?? [];
      if (!path.includes(trigger) && !path.includes(menu)) closeMenu();
    };
    const escape = event => { if (event.code === "Escape") { event.preventDefault(); closeMenu(true); } };
    const move = () => closeMenu();
    const scroll = e => { if (e.target && e.target === trigger?.parentElement) positionMenu(); else closeMenu(); };
    owner.addEventListener("pointerdown", outside, true);
    owner.addEventListener("keydown", escape, true);
    window.addEventListener("resize", move);
    window.addEventListener("scroll", scroll, true);
    onCleanup(() => {
      owner.removeEventListener("pointerdown", outside, true);
      owner.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", move);
      window.removeEventListener("scroll", scroll, true);
    });
  });
  createEffect(() => {
    if (!dialog) return;
    if (dialogOpen()) { if (!dialog.open) dialog.showModal(); }
    else if (dialog.open) dialog.close();
  });
  createEffect(() => {
    const task = props.task, tab = props.tabIndex;
    if (dialogOpen() && (task !== openedTask || tab !== openedTab)) {
      // Handle each context change once. A later restoration error must remain
      // visible instead of retriggering this effect and closing its dialog.
      openedTask = task; openedTab = tab;
      if (saving()) { closeAfterSave = true; saveAbort?.abort(); }
      else closeDialog();
    }
  });
  onCleanup(() => {
    disposed = true; runAbort?.abort(); saveAbort?.abort(); discardResult();
    protocolScanRevision++; protocolScanAbort?.abort(); protocolReadAbort?.abort(); releaseProtocolTabs(true);
    window.removeEventListener("focus", onProtocolFocus);
    if (dialog?.open) dialog.close();
    if (protocolsDialog?.open) protocolsDialog.close();
  });

  return <>
    <button ref={trigger} type="button" class="viewer-tools-trigger" aria-haspopup="menu" aria-expanded={menuOpen()}
      aria-controls={menuId} onClick={toggleMenu} onKeyDown={onTriggerKeyDown}>Инструменты</button>
    <Portal>
      <Show when={menuOpen()}>
        <div ref={menu} id={menuId} class="viewer-tools-popup" role="menu" tabindex="-1" aria-label="Инструменты"
          style={{ left: `${menuPosition().left}px`, top: `${menuPosition().top}px` }} onKeyDown={onMenuKeyDown}>
          <button ref={menuItem} type="button" role="menuitem" disabled={selectionTab()} aria-disabled={selectionTab() || !props.eligible}
            title="анимационные или статические картинки результатов для загруженного задания" onClick={openSetup}>Создать moview</button>
          <button ref={recordMenuItem} type="button" role="menuitem" disabled={["requesting", "finishing", "review"].includes(props.actionPhase)}
            title="Записать работу с Viewer, включая переходы между его вкладками и открытие панелей. Esc завершает запись и открывает предпросмотр WebM."
            onClick={() => { closeMenu(); props.onRecordActions?.(trigger); }}>{props.actionPhase === "recording" ? "Завершить запись" : "Записать действия"}</button>
          <button ref={taskProtocolMenuItem} type="button" role="menuitem" disabled={!canEditProtocol()}
            title="Создание или редактирование html протокола с результатами, предварительно отобранными с помощью опции 'в протокол' для задания, выделенного в списке"
            onClick={() => { if (canEditProtocol()) { closeMenu(); props.onCreateProtocol?.(trigger); } }}>Протокол (интерактивный)</button>
          <button ref={textProtocolMenuItem} type="button" role="menuitem" disabled={!canEditProtocol() || !testProtocolTask()?.handle}
            title="Создание или удаление стандартных текстовых протоколов источников в элементах и поля в областях для загруженного задания"
            onClick={() => { setTextProtocolHandle(testProtocolTask().handle); closeMenu(); }}>Протоколы (текстовые)</button>
          <button ref={protocolsMenuItem} type="button" role="menuitem" disabled={Boolean(protocolsDisabledReason())}
            aria-disabled={Boolean(protocolsDisabledReason())}
            title={["Открыть сохранённые HTML-протоколы тестов из каталога comparison задания. Доступность определяется по символу T в строке списка заданий.", protocolsDisabledReason()].filter(Boolean).join(" ")} onClick={openProtocols}>Протоколы тестов</button>
          <button ref={faceCurrentsMenuItem} type="button" role="menuitem" disabled={Boolean(faceCurrentsDisabledReason())}
            title="При наличии токов проводимости вычисление токов через выбранные сечения элементов для загруженного задания"
            aria-description={faceCurrentsDisabledReason() || undefined} onClick={openFaceCurrents}>Полные токи через грани</button>
          <button ref={comparisonMenuItem} type="button" role="menuitem" disabled={!props.comparisonEligible}
            title="Выбрать два задания и сопоставить их рассчитанные результаты. Вычисляет СКВ норму для разницы результатов двух идентичных заданий. Также показывает таблицу сравнения тайминга расчета." onClick={openComparison}>Сравнить результаты</button>
        </div>
      </Show>
      <Show when={textProtocolHandle()} keyed>{handle => <TaskTextProtocolsDialog taskHandle={handle}
        onBusyChange={props.onBusyChange} onClose={() => { setTextProtocolHandle(null); queueMicrotask(() => trigger?.focus()); }} />}</Show>
      <Show when={currentsTask() && currentsTask() === props.task}>
        <ElementFaceCurrentsDialog task={props.task} time={props.time} workspace={props.getWorkspace()} hidden={selectionTab()}
          onFaceCurrentSelection={props.onFaceCurrentSelection} onClose={closeFaceCurrents} />
      </Show>
      <dialog ref={protocolsDialog} class="viewer-movie-dialog viewer-protocols-dialog" aria-labelledby={protocolsTitleId}
        aria-busy={protocolScanning() || Boolean(protocolOpening())}
        onCancel={event => { event.preventDefault(); closeProtocols(); }}
        onClose={() => { if (protocolsDialogOpen()) closeProtocols(); }}>
        <h2 id={protocolsTitleId}>Протоколы тестов</h2>
        <p class="viewer-movie-note">{testProtocolTask()?.name} · comparison</p>
        <Show when={protocolScanning()}><p role="status">Поиск протоколов…</p></Show>
        <Show when={protocolScanError() || protocolOpenError()}>
          <p class="viewer-movie-error" role="alert">{protocolScanError() || protocolOpenError()}</p>
        </Show>
        <Show when={!protocolScanning() && !protocolScanError() && !protocols().length}><p>Протоколы не найдены.</p></Show>
        <div class="viewer-protocols-list">
          <For each={protocols()}>{entry => <button type="button" title="Открыть в новой вкладке браузера"
            disabled={Boolean(protocolOpening()) || !testProtocolEligible()} onClick={() => void openProtocol(entry)}>{entry.path}</button>}</For>
        </div>
        <Show when={protocolOpening()}><p role="status">Открытие {protocolOpening()}…</p></Show>
        <div class="viewer-movie-actions">
          <button type="button" disabled={protocolScanning() || Boolean(protocolOpening())} onClick={() => void refreshProtocols()}>Обновить</button>
          <button ref={protocolsCloseButton} type="button" onClick={closeProtocols}>Закрыть</button>
        </div>
      </dialog>
      <dialog ref={dialog} class="viewer-movie-dialog" aria-labelledby={titleId}
        onCancel={event => { event.preventDefault(); closeDialog(); }}
        onClose={() => { if (dialogOpen()) closeDialog(); }}>
        <h2 id={titleId}>Создать moview</h2>
        <p class="viewer-movie-note">WebM · VP9 · CRF 30</p>
        <Show when={!running() && phase() !== "ready"}>
          <Show when={staticImage()} fallback={<p>Текущий вид · шаги 0–{Math.max(0, props.frameCount - 1)} · {props.frameCount} кадров.</p>}>
            <p>WebM — 1 кадр текущего вида.</p>
          </Show>
          <Show when={!staticImage()}>
            <label class="viewer-movie-interval">Интервал между кадрами, мс
              <input ref={intervalInput} type="number" min="20" max="60000" step="10" value={intervalMs()}
                onInput={event => setIntervalMs(event.currentTarget.valueAsNumber)} />
            </label>
            <p>Длительность WebM: {validInterval() ? duration() : "—"} с.</p>
          </Show>
          <p class="viewer-movie-note">Сохраняются камера и режим масштаба. Нормировка длин векторов 3D фиксирована; «Авто» графиков сохраняет выбранный режим. Подпись показывает время расчёта.</p>
        </Show>
        <Show when={running()}>
          <p role="status" aria-live="polite">{progressText()}</p>
          <progress max={Math.max(1, progress().total)} value={progress().completed} aria-label="Создание WebM" />
          <p class="viewer-movie-note">По завершении будет восстановлен исходный момент времени.</p>
        </Show>
        <Show when={result()}>{movie => <>
          <video class="viewer-movie-preview" src={movie().url} aria-label="Предпросмотр созданного WebM" autoplay loop muted controls playsinline />
          <p>{movie().frameCount === 1 ? "WebM — 1 кадр" : `${movie().frameCount} кадров`} · {movie().width} × {movie().height}</p>
        </>}</Show>
        <Show when={error()}><p class="viewer-movie-error" role="alert">{error()}</p></Show>
        <Show when={saving()}><p class="viewer-movie-note" role="status">Сохранение WebM в задании…</p></Show>
        <Show when={savedNotice()}><p class="viewer-movie-saved" role="status">{savedNotice()}</p></Show>
        <div class="viewer-movie-actions">
          <Show when={running()} fallback={<>
            <Show when={result()} fallback={<button ref={startButton} type="button" disabled={!props.eligible || !validInterval()} onClick={startCapture}>Начать</button>}>
              <Show when={saveInTask()} fallback={<a ref={saveButton} class="viewer-movie-save" href={result()?.url} download={result()?.filename}>Сохранить WebM</a>}>
                <button ref={saveButton} type="button" class="viewer-movie-save" disabled={saving()} onClick={saveToTask}>Сохранить WebM</button>
              </Show>
              <label class="viewer-movie-task-save"><input type="checkbox" checked={saveInTask()} disabled={saving() || props.task?.handle?.cloud}
                onChange={event => changeSaveLocation(event.currentTarget.checked)} />в задании</label>
            </Show>
            <button type="button" disabled={saving()} onClick={closeDialog}>Закрыть</button>
          </>}>
            <button ref={cancelButton} type="button" disabled={phase() === "cancelling"} onClick={() => cancelCapture(false)}>Отмена</button>
          </Show>
        </div>
      </dialog>
    </Portal>
  </>;
}
