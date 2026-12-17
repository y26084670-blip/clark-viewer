import { createSignal, onMount, onCleanup } from "solid-js";
import { loadCloudCatalogs } from "../../services/cloudExamples.js";

export function useCloudCatalogs(app, root) {
  const [catalogs, setCatalogs] = createSignal([]);
  const [error, setError] = createSignal("");
  const controller = new AbortController();
  let catalogRequest;
  function refresh() {
    if (catalogRequest) return catalogRequest;
    setError("");
    catalogRequest = loadCloudCatalogs(app, { signal: controller.signal }).then(entries => {
      if (!controller.signal.aborted) setCatalogs(entries);
      return entries;
    }).catch(error => {
      if (!controller.signal.aborted) setError("Облачные примеры недоступны. " + error.message);
      return [];
    }).finally(() => { catalogRequest = null; });
    return catalogRequest;
  }
  onMount(() => { void refresh(); });
  onCleanup(() => controller.abort());
  return { catalogs, error, refresh,
    getCatalogs: () => catalogs().length ? catalogs() : refresh(),
    value: () => root()?.cloud ? "cloud:" + root().name : root()?.name ?? "",
  };
}
