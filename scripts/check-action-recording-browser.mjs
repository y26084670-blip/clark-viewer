import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { preview } from "vite";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const base = "/clark-viewer/";
const native = process.argv.includes("--native");
const server = await preview({ root, base, preview: { host: "127.0.0.1", port: 0, strictPort: false } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE, headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--auto-accept-this-tab-capture", "--auto-select-tab-capture-source-by-title=E3D Viewer"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  const failures = [];
  page.on("pageerror", e => failures.push(e.message));
  page.setDefaultTimeout(20000);
  await page.addInitScript(native => {
    window.pickerCalls = 0;
    window.cancelFilePicker = () => Object.defineProperty(window, "showSaveFilePicker", { configurable: true, writable: true, value: async () => {
      throw new DOMException("cancel", "AbortError");
    } });
    window.useDownload = () => Object.defineProperty(window, "showSaveFilePicker", { configurable: true, writable: true, value: undefined });
    window.useDownload();
    if (native) {
      const acquire = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getDisplayMedia = async options => {
        window.pickerCalls++;
        const stream = await acquire(options);
        [window.lastTrack] = stream.getVideoTracks();
        return stream;
      };
      return;
    }
    let handle;
    const devices = navigator.mediaDevices;
    devices.setCaptureHandleConfig = config => { handle = config.handle; };
    devices.getDisplayMedia = async () => {
      window.pickerCalls++;
      const canvas = document.createElement("canvas");
      canvas.width = 640; canvas.height = 400;
      const ctx = canvas.getContext("2d");
      let frame = 0;
      function paint() {
        ctx.fillStyle = "#bf1226"; ctx.fillRect(0, 0, 640, 400);
        ctx.fillStyle = "#087c4e"; ctx.fillRect(160, 100, 320, 200);
        ctx.fillStyle = [ "#fff", "#000" ][frame++ % 2]; ctx.fillRect(164, 104, 8, 8);
      }
      paint(); const timer = setInterval(paint, 80);
      const stream = canvas.captureStream(25), [track] = stream.getVideoTracks();
      const stop = track.stop.bind(track); track.stop = () => { clearInterval(timer); stop(); };
      track.getCaptureHandle = () => ({ handle }); track.getSettings = () => ({ displaySurface: "browser" });
      window.lastTrack = track;
      return stream;
    };
  }, native);
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}${base}`);
  const button = name => page.getByRole("button", { name, exact: true });
  const review = page.getByRole("dialog", { name: "Сохранить запись действий" });
  const inReview = name => review.getByRole("button", { name, exact: true });
  await page.locator(".task-disk-dialog[open]").getByRole("button", { name: "Закрыть" }).click();
  async function start() {
    await page.getByRole("button", { name: /^Инструменты/ }).click();
    await page.getByRole("menuitem", { name: "Записать действия", exact: true }).click();
    await button("Стоп · Esc").waitFor();
  }
  async function line(layer, from, to) {
    const rect = await layer.boundingBox();
    await page.mouse.move(rect.x + rect.width * from[0], rect.y + rect.height * from[1]);
    await page.mouse.down(); await page.mouse.move(rect.x + rect.width * to[0], rect.y + rect.height * to[1], { steps: 8 }); await page.mouse.up();
  }
  await start();
  await button("Маркер").click();
  const live = page.getByLabel("Рисование поверх Viewer");
  await line(live, [.31, .49], [.53, .49]);
  assert.ok(await live.evaluate(c => c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some(v => v)));
  await button("Ластик").click(); await line(live, [.40, .49], [.4, .49]);
  assert.equal(await live.evaluate(c => c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some(v => v)), false);
  await button("Управление").click();
  await page.getByLabel("Серия", { exact: true }).check();
  await page.waitForTimeout(1000);
  await page.keyboard.press("Escape"); await review.waitFor();
  await page.waitForFunction(() => Number.isFinite(document.querySelector(".action-review video")?.duration));
  const duration = await review.locator("video").evaluate(v => v.duration);
  assert.ok(duration > .8);
  assert.match(await review.getByRole("textbox").inputValue(), /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/);
  assert.equal(await review.getByRole("textbox").evaluate(e => e.selectionStart === 0 && e.selectionEnd === e.value.length), true);
  await review.getByRole("textbox").fill("Тест_обводки");
  await page.evaluate(() => window.cancelFilePicker());
  await inReview("Сохранить WebM").click();
  await inReview("Сохранить WebM").waitFor(); assert.ok(await review.isVisible());
  await page.evaluate(() => window.useDownload());
  const source = await review.locator("video").evaluate(v => [v.videoWidth, v.videoHeight]);
  await inReview("Маркер").click();
  const ink = review.getByLabel("Пометки и рамка кадрирования");
  await line(ink, [.35,.50], [.61,.50]);
  await review.getByLabel("С, с", {exact:true}).fill("0.2"); await review.getByLabel("С, с", {exact:true}).press("Tab");
  await review.getByLabel("До, с", {exact:true}).fill("0.7"); await review.getByLabel("До, с", {exact:true}).press("Tab");
  await inReview("Кадрировать").click(); await line(ink,[.25,.25],[.75,.75]);
  const dimensions = await review.locator(".action-tools span").innerText();
  const [width,height] = dimensions.split("×").map(Number);
  assert.ok(Math.abs(width-source[0]/2) <= 3 && Math.abs(height-source[1]/2) <= 3);
  const downloading = page.waitForEvent("download", { timeout: 120000 });
  await inReview("Сохранить WebM").click();
  const download = await downloading;
  assert.equal(download.suggestedFilename(), "USER_Тест_обводки.webm");
  const bytes = await readFile(await download.path());
  const actual = await page.evaluate(async data => {
    const file = new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: "video/webm" });
    const video = document.createElement("video"); const url = URL.createObjectURL(file);
    try {
      await new Promise((ok, no) => { video.onloadeddata = ok; video.onerror = no; video.src = url; });
      const canvas = document.createElement("canvas"); canvas.width=video.videoWidth; canvas.height=video.videoHeight;
      const ctx = canvas.getContext("2d", {willReadFrequently:true});
      const yellow = [];
      for (const t of [.1,.45,.8]) {
        await new Promise(ok => { video.onseeked = ok; video.currentTime = t; });
        ctx.drawImage(video,0,0);
        const area=ctx.getImageData(canvas.width*.20, canvas.height*.45, canvas.width*.48, Math.max(4,canvas.height*.10)).data;
        let count = 0;
        for(let i=0;i<area.length;i+=4) if(area[i]>175 && area[i+1]>125 && area[i+2]<135) count++;
        yellow.push(count);
      }
      return { w:canvas.width,h:canvas.height,duration:video.duration,yellow };
    } finally { URL.revokeObjectURL(url); }
  },bytes.toString("base64"));
  assert.deepEqual([actual.w,actual.h],[width,height]); assert.ok(Math.abs(actual.duration-duration) < .02);
  assert.ok(actual.yellow[1] > Math.max(actual.yellow[0],actual.yellow[2])+15, JSON.stringify(actual));
  await button("Следующий фрагмент").click();
  await button("Стоп · Esc").waitFor(); await page.waitForTimeout(400);
  await button("Рабочие точки").click(); await review.waitFor(); await inReview("Отмена").click();
  await button("Завершить сеанс").click();
  assert.equal(await page.evaluate(() => window.pickerCalls),1);
  assert.equal(await page.evaluate(() => window.lastTrack.readyState),"ended");
  assert.equal(await button("Рабочие точки").getAttribute("aria-current"),"page");
  await start();
  await button("О программе").click();
  const about = page.getByRole("dialog", { name: "О программе E3D Viewer" });
  await about.getByRole("button", { name:"Маркер", exact:true }).click();
  await line(about.getByLabel("Рисование поверх Viewer"), [.42,.41], [.5,.41]);
  await page.waitForTimeout(350); await page.keyboard.press("Escape"); await review.waitFor();
  assert.ok(await about.isVisible());
  assert.equal(await page.evaluate(() => window.pickerCalls),2);
  assert.equal(await page.evaluate(() => window.lastTrack.readyState),"ended");
  await review.getByRole("textbox").fill("Окно");
  await page.evaluate(() => { window.showSaveFilePicker = async options => {
    const dir = await navigator.storage.getDirectory();
    return dir.getFileHandle(options.suggestedName, {create:true});
  }; });
  await inReview("Сохранить WebM").click(); await review.waitFor({state:"hidden"});
  assert.ok(await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory();
    const file = await (await dir.getFileHandle("USER_Окно.webm")).getFile();
    return file.size > 200 && (new DataView(await file.slice(0,4).arrayBuffer())).getUint32(0) === 0x1a45dfa3;
  }));
  await about.getByRole("button", {name:"Закрыть",exact:true}).click();
  assert.deepEqual(failures,[]);
  console.log(`OK · ${native ? "browser tab" : "test pattern"} · ${source.join("×")} → ${actual.w}×${actual.h} · ${duration.toFixed(3)} s · yellow pixels ${actual.yellow.join("/")} · session reuse, new permission and cancellation`);
} finally { await browser?.close(); await server.close(); }
