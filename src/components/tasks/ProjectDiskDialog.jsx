import { createEffect, Show } from "solid-js";
import { ProjectDiskChoices } from "./ProjectDiskChoices.jsx";

export function ProjectDiskDialog(props) {
  let dialog, proceed, closeButton;
  createEffect(() => {
    if (!props.open) {
      if (dialog.open) dialog.close();
      return;
    }
    if (!dialog.open) dialog.showModal();
    // Автовосстановление оставляет возможность выбрать другой диск.
    if (props.busy || !props.picked) return;
    const next = props.count ? proceed : closeButton;
    queueMicrotask(() => {
      if (dialog.open && !props.busy && !next.disabled) next.focus();
    });
  });
  return <dialog ref={dialog} class="task-selection-error-dialog task-disk-dialog" aria-labelledby="project-disk-title"
    onCancel={event => { event.preventDefault(); if (!props.busy) props.onClose(); }}>
    <h2 id="project-disk-title">Доступ к проектам</h2>
    <ProjectDiskChoices open={props.open} busy={props.busy} picked={props.picked}
      disk={props.disk} count={props.count} onPick={props.onPick} />
    <Show when={props.notice}><p role="status" aria-live="polite">{props.notice}</p></Show>
    <div class="task-disk-dialog-actions">
      <button ref={proceed} type="button" disabled={props.busy || !props.count} onClick={props.onClose}>Продолжить</button>
      <button ref={closeButton} type="button" disabled={props.busy} onClick={props.onClose}>Закрыть</button>
    </div>
  </dialog>;
}
