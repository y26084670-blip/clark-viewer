const webmTypes = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];

// A per-page handle distinguishes this Viewer from another tab on the same origin.
export function currentTabSource() {
  const devices = navigator.mediaDevices;
  let handle;
  if (devices?.setCaptureHandleConfig && globalThis.crypto?.randomUUID) {
    try {
      const id = crypto.randomUUID();
      devices.setCaptureHandleConfig({ handle: id, permittedOrigins: [location.origin] });
      handle = id;
    } catch { /* Some browsers only expose displaySurface. */ }
  }
  return {
    async acquire() {
      if (!devices?.getDisplayMedia) throw new Error("Для записи вкладки откройте Viewer по HTTPS или на localhost в браузере с захватом вкладок.");
      return devices.getDisplayMedia({ audio: false, video: { displaySurface: "browser", frameRate: { ideal: 25 } },
        preferCurrentTab: true, selfBrowserSurface: "include", surfaceSwitching: "exclude", monitorTypeSurfaces: "exclude" });
    },
    matches(track) {
      if (handle && track?.getCaptureHandle) return track.getCaptureHandle()?.handle === handle;
      return track?.getSettings().displaySurface === "browser";
    },
  };
}

export function startWebmRecorder(stream, Recorder = globalThis.MediaRecorder) {
  const mimeType = webmTypes.find(type => Recorder?.isTypeSupported(type));
  if (!mimeType) throw new Error("В этом браузере недоступна запись WebM. Откройте Viewer в браузере с поддержкой записи WebM.");
  return new Recorder(stream, { mimeType });
}

export function createActionCapture({ source, makeRecorder = startWebmRecorder, clock = () => performance.now(),
  keepSession, onState, onSharing, onClip, onError }) {
  let phase = "idle", generation = 0, stream, track, recording, startedAt, elapsed, nextTab, disposed = false;
  function state(next) { if (next !== phase) { phase = next; onState(next); } }
  function release() {
    if (!stream) return;
    track?.removeEventListener("ended", endSession);
    track?.removeEventListener("capturehandlechange", checkSource);
    for (const item of stream.getTracks()) item.stop();
    stream = track = null;
    onSharing(false);
  }
  function checkSource() {
    if (!source.matches(track)) endSession();
  }
  function stop() {
    if (phase === "requesting") {
      generation++;
      release();
      state("idle");
    } else if (phase === "recording") {
      elapsed = Math.max(1, Math.round(clock() - startedAt));
      state("finishing");
      if (recording.state !== "inactive") recording.stop();
      if (!keepSession()) release();
    }
  }
  function beforeTabChange(change) {
    // Wait for the final native frame even when a series keeps the shared track open.
    if (recording && (phase === "recording" || phase === "finishing")) {
      nextTab = change;
      stop();
    } else {
      stop();
      change();
    }
  }
  function endSession() {
    stop();
    release();
  }
  async function start() {
    if (disposed || phase !== "idle") return;
    const version = ++generation;
    state("requesting");
    try {
      if (!stream) {
        const selected = await source.acquire();
        if (version !== generation || disposed) { selected.getTracks().forEach(t => t.stop()); return; }
        stream = selected;
        track = stream.getVideoTracks()[0];
        if (!track || !source.matches(track)) throw new Error("Выберите в окне браузера текущую вкладку Viewer.");
        track.addEventListener("ended", endSession);
        track.addEventListener("capturehandlechange", checkSource);
        onSharing(true);
      }
      const recorder = makeRecorder(stream);
      recording = recorder;
      const chunks = [];
      const date = new Date();
      let failure;
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = event => { failure = event.error || new Error("Браузер прервал запись."); endSession(); };
      recorder.onstop = async () => {
        if (disposed || version !== generation) return;
        const durationMs = elapsed ?? Math.max(1, Math.round(clock() - startedAt));
        recording = null;
        const change = nextTab; nextTab = null; change?.();
        if (!keepSession() || failure || track?.readyState === "ended") release();
        state("finishing");
        try {
          if (!chunks.length) throw failure || new Error("Браузер не передал ни одного кадра. Попробуйте записать более длинный фрагмент.");
          await onClip({ blob: new Blob(chunks, { type: "video/webm" }), date, durationMs });
          if (version === generation && !disposed) state("review");
        } catch (error) {
          if (version === generation && !disposed) { release(); state("idle"); onError(error); }
        }
      };
      elapsed = null;
      startedAt = clock();
      recorder.start(500);
      state("recording");
    } catch (error) {
      if (disposed || version !== generation) return;
      recording = null;
      release(); state("idle");
      if (error?.name === "AbortError") return;
      const reasons = {
        NotAllowedError: "Захват не начат. Для записи выберите вкладку Viewer и разрешите доступ в окне браузера.",
        NotSupportedError: "Этот браузер не поддерживает захват вкладки. Откройте Viewer в настольном браузере с выбором вкладок.",
      };
      onError(reasons[error?.name] ? new Error(reasons[error.name]) : error);
    }
  }
  return {
    start, stop, endSession, beforeTabChange,
    closeReview() { if (phase === "review") state("idle"); },
    dispose() {
      disposed = true; generation++; nextTab = null;
      if (recording?.state === "recording") recording.stop();
      release();
    },
  };
}
