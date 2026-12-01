// MediaRecorder may produce a live WebM without duration or seek cues. Remux
// the original packets unchanged and retain their presentation times for edits.
self.onmessage = async ({ data: { blob, durationMs, runtimeUrl } }) => {
  try {
    const { default: LibAV } = await import(/* @vite-ignore */ runtimeUrl);
    const av = await LibAV.LibAV({ noworker: true, nothreads: true });
    await av.writeFile("source.webm", new Uint8Array(await blob.arrayBuffer()));
    const [input, streams] = await av.ff_init_demuxer_file("source.webm");
    const video = streams.find(s => s.codec_type === av.AVMEDIA_TYPE_VIDEO);
    if (!video) throw new Error("В записи отсутствует видеодорожка.");
    const [output] = await av.ff_init_muxer({ filename: "clip.webm", format_name: "webm", open: true, codecpars: true },
      [[video.codecpar, video.time_base_num, video.time_base_den]]);
    await av.avformat_write_header(output, 0);
    const packet = await av.av_packet_alloc();
    const tickMs = 1000 * video.time_base_num / video.time_base_den;
    let firstPts, previous;
    const frameTimes = [];
    for (;;) {
      const [code, group] = await av.ff_read_frame_multi(input, packet, { limit: 1024 * 1024 });
      const ready = [];
      for (const next of group[video.index] ?? []) {
        const pts = av.i64tof64(next.pts, next.ptshi);
        firstPts ??= pts;
        const ticks = pts - firstPts;
        [next.pts, next.ptshi] = av.f64toi64(ticks);
        [next.dts, next.dtshi] = av.f64toi64(av.i64tof64(next.dts, next.dtshi) - firstPts);
        next.stream_index = 0;
        if (previous) ready.push(previous);
        previous = next;
        frameTimes.push(Math.max(0, Math.round(ticks * tickMs)));
      }
      if (ready.length) await av.ff_write_multi(output, packet, ready);
      if (code === av.AVERROR_EOF) break;
      if (code !== -av.EAGAIN && code < 0) throw new Error("Не удалось прочитать кадры WebM.");
    }
    if (!previous) throw new Error("В записи нет кадров.");
    const last = frameTimes.at(-1);
    const lengthMs = Math.max(durationMs, last + 1);
    [previous.duration, previous.durationhi] = av.f64toi64(Math.max(1, Math.round((lengthMs - last) / tickMs)));
    await av.ff_write_multi(output, packet, [previous]);
    await av.av_write_trailer(output);
    const bytes = await av.readFile("clip.webm");
    self.postMessage({ bytes, durationMs: lengthMs, frameTimes }, [bytes.buffer]);
  } catch (error) { self.postMessage({ error: error.message || String(error) }); }
};
