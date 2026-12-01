import { createMovieWebmEncoder as createEncoder } from "@clark/action-recording/encoder";

export function createMovieWebmEncoder(options = {}) {
  return createEncoder({ workerFactory: () => new Worker(new URL("../../workers/movieWebm.worker.js", import.meta.url), { type: "module" }), ...options });
}
