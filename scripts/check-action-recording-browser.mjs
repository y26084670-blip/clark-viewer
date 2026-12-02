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
    window.cancelFilePicker = () => Object.defineProperty(window, "showSaveFilePicker", { configurable: true, writable: true, value: async options => {
      window.saveOptions = options;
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
      canvas.width = innerWidth; canvas.height = innerHeight;
      const ctx = canvas.getContext("2d");
      ctx.scale(canvas.width / 640, canvas.height / 400);
      let frame = 0;
      function paint() {
        ctx.fillStyle = "#bf1226"; ctx.fillRect(0, 0, 640, 400);
        ctx.fillStyle = "#087c4e"; ctx.fillRect(160, 100, 320, 200);
        ctx.fillStyle = [ "#fff", "#000" ][frame++ % 2]; ctx.fillRect(164, 104, 8, 8);
        const ink = document.querySelector(".action-live-layer canvas");
        if (ink?.width && ink.height) ctx.drawImage(ink, 0, 0, 640, 400);
      }
      paint(); const timer = setInterval(paint, 80);
      const stream = canvas.captureStream(25), [track] = stream.getVideoTracks();
      const stop = track.stop.bind(track); track.stop = () => { clearInterval(timer); stop(); };
      track.getCaptureHandle = () => ({ handle }); track.getSettings = () => ({ displaySurface: "browser" });
      window.lastTrack = track;
      return stream;
    };
  }, native);
  await page.route("**/clark-editor/cloud-examples.json", route => route.fulfill({ json: {
    version: 1, baseUrl: "examples/", entries: [{ path: "clark.cloud", type: "directory" }],
    catalogs: [{ directory: "clark.cloud", name: "clark.cloud_cloud" }],
  } }));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}${base}`);
  const button = name => page.getByRole("button", { name, exact: true });
  const tab = name => page.getByRole("navigation", { name: "Вкладки просмотра" }).getByRole("button", { name, exact: true });
  const review = page.getByRole("dialog", { name: "Сохранить запись действий" });
  const inReview = name => review.getByRole("button", { name, exact: true });
  await page.evaluate(async () => {
    const disk = await navigator.storage.getDirectory();
    window.catalogA = await disk.getDirectoryHandle("clark.a", { create: true });
    window.catalogB = await disk.getDirectoryHandle("clark.b", { create: true });
    const project = await window.catalogA.getDirectoryHandle("Проверка панели", {create:true});
    const task = await project.getDirectoryHandle("Положение панели", {create:true});
    const input = await task.getDirectoryHandle("input3XX", {create:true});
    const kv = { name:"Брусок", geoType:2, geo:[20,2,3,...Array(21).fill(0)], dr:[0,0,0], dp:[1,1,1] };
    for (const [name,value] of [["general.txt",{countTimeSteps:0,timeStep:.1}], ["kvs.txt",kv]]) {
      const writer = await (await input.getFileHandle(name, {create:true})).createWritable();
      await writer.write(JSON.stringify(value)); await writer.close();
    }
    window.showDirectoryPicker = async () => disk;
  });
  const diskDialog = page.getByRole("dialog", { name: "Доступ к проектам" });
  await diskDialog.getByRole("button", { name: "Выбрать диск с проектами" }).click();
  await diskDialog.getByRole("button", { name: "Продолжить" }).click();
  async function selectCatalog(name) {
    await page.getByLabel("Каталоги с проектами", { exact: true }).selectOption(name);
    await page.waitForFunction(value => {
      const menu = document.getElementById("projectCatalog");
      return menu.value === value && !menu.disabled;
    }, name);
  }
  async function equalWidths(group) {
    const widths = await group.locator(":scope > :is(button, label)").evaluateAll(controls => controls.map(b => b.getBoundingClientRect().width));
    assert.ok(widths.length > 1 && Math.max(...widths) - Math.min(...widths) < 1, JSON.stringify(widths));
  }
  const liveControls = page.getByRole("group", { name: "Запись действий", exact: true });
  async function checkBar(mode) {
    const control = liveControls.getByRole("button", { name: mode, exact: true });
    await control.waitFor();
    assert.equal(await liveControls.getByRole("button").count(), 1);
    const cursor = await page.locator(".action-live-layer canvas").evaluate(canvas => {
      const style = getComputedStyle(canvas);
      return { cursor: style.cursor, events: style.pointerEvents };
    });
    if (mode === "Управление") assert.equal(cursor.events, "none");
    if (mode === "Маркер") assert.match(cursor.cursor, /url\(.+\) 3 26, crosshair/);
    if (mode === "Текст") assert.equal(cursor.cursor, "text");
    if (mode === "Ластик") assert.match(cursor.cursor, /url\(.+\) 7 24, crosshair/);
    const help = liveControls.getByText("переключение режимов: Ctrl-E, стоп: Esc", { exact: true });
    const yellow = "rgb(255, 211, 70)";
    assert.deepEqual(await control.evaluate(button => {
      const style = getComputedStyle(button);
      return [style.color, style.borderColor];
    }), [yellow, yellow]);
    const keys = await help.locator("kbd").evaluateAll(items => items.map(key => [key.textContent, getComputedStyle(key).color]));
    assert.deepEqual(keys, [["Ctrl-E", yellow], ["Esc", yellow]]);
    assert.notEqual(await help.evaluate(element => getComputedStyle(element).color), yellow);
    const [buttonBox, helpBox] = await Promise.all([control.boundingBox(), help.boundingBox()]);
    assert.ok(helpBox.x >= buttonBox.x + buttonBox.width && helpBox.y < buttonBox.y + buttonBox.height);
  }
  async function start() {
    const tabs = page.locator(".tabs-header"), workspace = page.locator("main.tabs-body");
    const before = [await tabs.boundingBox(), await workspace.boundingBox()];
    await page.getByRole("button", { name: /^Инструменты/ }).click();
    await page.getByRole("menuitem", { name: "Записать действия", exact: true }).click();
    await checkBar("Управление");
    assert.deepEqual([await tabs.boundingBox(), await workspace.boundingBox()], before);
    const bar = await liveControls.boundingBox(), path = await page.locator(".task-path").boundingBox();
    const center = page.viewportSize().width / 2;
    assert.ok(Math.abs(bar.x + bar.width/2 - center) < 1 && bar.y === 0);
    assert.ok(path.x <= center && center <= path.x + path.width && bar.y <= path.y);
  }
  async function line(layer, from, to) {
    const rect = await layer.boundingBox();
    await page.mouse.move(rect.x + rect.width * from[0], rect.y + rect.height * from[1]);
    await page.mouse.down(); await page.mouse.move(rect.x + rect.width * to[0], rect.y + rect.height * to[1], { steps: 8 }); await page.mouse.up();
  }
  await start();
  await selectCatalog("clark.b");
  await page.waitForTimeout(350);
  await page.keyboard.down("Control");
  await page.keyboard.down("e"); await page.keyboard.down("e");
  await page.keyboard.up("e"); await page.keyboard.up("Control");
  await checkBar("Маркер");
  const live = page.getByLabel("Рисование поверх Viewer");
  await line(live, [.35, .50], [.61, .50]);
  assert.ok(await live.evaluate(c => c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some(v => v)));
  await page.waitForTimeout(600);
  await page.keyboard.press("Control+e"); await checkBar("Текст");
  const field = page.getByRole("textbox", { name: "Текст пометки", exact: true });
  await line(live, [.37,.35], [.37,.35]);
  await page.keyboard.insertText("Поле 25");
  assert.equal(await field.inputValue(), "Поле 25");
  const style = await field.evaluate(input => {
    const r = input.getBoundingClientRect(), css = getComputedStyle(input);
    return [document.activeElement === input, css.fontSize, css.color, r.x, r.y, r.height];
  });
  assert.deepEqual(style.slice(0, 3), [true, "25px", "rgb(255, 211, 70)"]);
  assert.ok(Math.abs(style[3] - 1280 * .37) <= 1 && Math.abs(style[4] - 800 * .35) <= 1 && style[5] === 25);
  await field.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert.equal(await field.isVisible(), true);
  await page.waitForTimeout(400);
  await page.keyboard.press("Enter");
  await field.waitFor({state:"hidden"});
  await page.waitForTimeout(450);
  await line(live, [.41,.61], [.41,.61]); await page.keyboard.insertText("Ток");
  await line(live, [.60,.60], [.60,.60]); assert.equal(await field.inputValue(), "");
  await page.keyboard.press("Control+e"); await checkBar("Ластик");
  await line(live, [.40, .50], [.40, .50]);
  await line(live, [.38,.365], [.38,.365]);
  assert.ok(await live.evaluate(c => c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some(v => v)));
  await line(live, [.42,.625], [.42,.625]);
  assert.equal(await live.evaluate(c => c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some(v => v)), false);
  await page.keyboard.press("Control+e"); await checkBar("Управление");
  await button("Управление").click(); await checkBar("Маркер");
  await page.waitForTimeout(500);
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
  assert.ok(await page.evaluate(() => window.saveOptions.startIn.isSameEntry(window.catalogB)));
  await page.evaluate(() => window.useDownload());
  const source = await review.locator("video").evaluate(v => [v.videoWidth, v.videoHeight]);
  const tools = review.getByRole("group", { name: "Правка записи" });
  assert.deepEqual(await tools.getByRole("button").allTextContents(), ["Кадрировать"]);
  const cropButton = inReview("Кадрировать");
  const cropHelp = tools.getByText(/Обведите мышью область/);
  const [cropBox, helpBox] = await Promise.all([cropButton.boundingBox(), cropHelp.boundingBox()]);
  assert.ok(helpBox.x >= cropBox.x + cropBox.width && helpBox.y < cropBox.y + cropBox.height);
  await equalWidths(review.locator(".action-review-actions"));
  assert.ok(await review.getByText("USER_VIEWER_", { exact: true }).isVisible());
  assert.equal(await cropButton.getAttribute("aria-pressed"), "false");
  await cropButton.click();
  const ink = review.getByLabel("Рамка кадрирования", { exact: true });
  const output = review.getByLabel("Размер сохраняемого кадра");
  assert.equal(await output.innerText(), source.join(" × "));
  await line(ink,[.1,.1],[.5,.5]); await cropButton.click();
  assert.equal(await cropButton.getAttribute("aria-pressed"), "false");
  assert.equal(await output.innerText(), source.join(" × "));
  await cropButton.click();
  await line(ink,[.25,.25],[.75,.75]);
  const dimensions = await output.innerText();
  const [width,height] = dimensions.split("×").map(Number);
  assert.ok(Math.abs(width-source[0]/2) <= 3 && Math.abs(height-source[1]/2) <= 3);
  const downloading = page.waitForEvent("download", { timeout: 120000 });
  await inReview("Сохранить WebM").click();
  const download = await downloading;
  assert.equal(download.suggestedFilename(), "USER_VIEWER_Тест_обводки.webm");
  const bytes = await readFile(await download.path());
  const actual = await page.evaluate(async data => {
    const file = new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: "video/webm" });
    const video = document.createElement("video"); const url = URL.createObjectURL(file);
    try {
      await new Promise((ok, no) => { video.onloadeddata = ok; video.onerror = no; video.src = url; });
      const canvas = document.createElement("canvas"); canvas.width=video.videoWidth; canvas.height=video.videoHeight;
      const ctx = canvas.getContext("2d", {willReadFrequently:true});
      const ink = [], text = [];
      function yellow(x, y, w, h) {
        const area = ctx.getImageData(canvas.width*x, canvas.height*y, canvas.width*w, canvas.height*h).data;
        let count = 0;
        for (let i=0; i<area.length; i+=4) if (area[i]>175 && area[i+1]>125 && area[i+2]<135) count++;
        return count;
      }
      for (let t = .1; t < video.duration - .01; t += .15) {
        await new Promise(ok => { video.onseeked = ok; video.currentTime = t; });
        ctx.drawImage(video,0,0);
        ink.push(yellow(.20, .45, .48, .10));
        text.push(yellow(.225, .18, .195, .095));
      }
      return { w:canvas.width,h:canvas.height,duration:video.duration,ink,text };
    } finally { URL.revokeObjectURL(url); }
  },bytes.toString("base64"));
  assert.deepEqual([actual.w,actual.h],[width,height]); assert.ok(Math.abs(actual.duration-duration) < .02);
  for (const samples of [actual.ink, actual.text])
    assert.ok(Math.max(...samples) > Math.max(samples[0], samples.at(-1)) + 15, JSON.stringify(actual));
  assert.equal(await page.evaluate(() => window.lastTrack.readyState), "ended");
  await selectCatalog("cloud:clark.cloud");
  // Sample a screen pixel tied to the active tab at both ends of a single native recording.
  if (native) await page.addStyleTag({ content: `
    body::after { content: ""; position: fixed; top: 180px; left: 18px; width: 42px; height: 42px; background: #d01010; pointer-events: none; z-index: 20; }
    body:has(.tabs-header button:nth-child(3)[aria-current="page"])::after { background: #1020dc; }` });
  await start();
  await page.waitForTimeout(600); await tab("Рабочие точки").click();
  assert.equal(await tab("Рабочие точки").getAttribute("aria-current"), "page");
  await checkBar("Управление");
  assert.equal(await review.isVisible(), false);
  await page.waitForTimeout(600); await page.keyboard.press("Escape"); await review.waitFor();
  if (native) {
    await page.waitForFunction(() => Number.isFinite(document.querySelector(".action-review video")?.duration));
    const pixels = await review.locator("video").evaluate(async video => {
      const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true }), colors = [];
      for (const t of [.2, video.duration - .2]) {
        await new Promise(resolve => { video.onseeked = resolve; video.currentTime = t; });
        ctx.drawImage(video, 39 * video.videoWidth / 1280, 201 * video.videoHeight / 800, 1, 1, 0, 0, 1, 1);
        colors.push([...ctx.getImageData(0,0,1,1).data]);
      }
      return colors;
    });
    assert.ok(pixels[0][0] > pixels[0][2] + 90 && pixels[1][2] > pixels[1][0] + 90, JSON.stringify(pixels));
  }
  await page.evaluate(() => window.cancelFilePicker());
  await inReview("Сохранить WebM").click();
  assert.ok(await page.evaluate(() => !("startIn" in window.saveOptions)));
  await inReview("Отмена").click();
  assert.equal(await page.evaluate(() => window.pickerCalls),2);
  assert.equal(await page.evaluate(() => window.lastTrack.readyState),"ended");
  await tab("Выбор задания").click(); await selectCatalog("clark.a");
  await page.locator("#listProject").selectOption("Проверка панели");
  await page.getByText("Положение панели", {exact:true}).click();
  await button("Загрузить для просмотра").click();
  await page.waitForFunction(() => document.querySelector(".task-path")?.textContent.includes("Положение панели"));
  await start();
  await tab("Поле на линиях").click(); await tab("Графики").click();
  await checkBar("Управление");
  assert.equal(await review.isVisible(), false);
  await button("О программе").click();
  const about = page.getByRole("dialog", { name: "О программе E3D Viewer" });
  await about.waitFor();
  const controlRects = () => liveControls.locator("button, kbd").evaluateAll(nodes => nodes.map(node => {
    const {x,y,width,height} = node.getBoundingClientRect();
    return [x/innerWidth, y/innerHeight, width/innerWidth, height/innerHeight];
  }));
  const positions = [await controlRects()];
  const original = await liveControls.boundingBox(), help = await liveControls.locator("span").boundingBox();
  const x = help.x + help.width/2, y = help.y + help.height/2;
  const dx = 48 - original.x, dy = 520 - original.y;
  await page.waitForTimeout(600);
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x+dx/2, y+dy/2, {steps:6}); positions.push(await controlRects());
  await page.waitForTimeout(600);
  await page.mouse.move(x+dx, y+dy, {steps:6}); await page.mouse.up();
  positions.push(await controlRects());
  const moved = await liveControls.boundingBox();
  assert.ok(Math.abs(moved.x-48) < 1 && Math.abs(moved.y-520) < 1);
  assert.deepEqual([moved.width,moved.height], [original.width,original.height]);
  await checkBar("Управление");
  if (!native) {
    await page.setViewportSize({width:365,height:320});
    const small = await liveControls.boundingBox();
    assert.ok(small.x >= 0 && small.y >= 0 && small.x+small.width <= 366 && small.y+small.height <= 321);
    await page.setViewportSize({width:1280,height:800});
  }
  await about.getByRole("button", { name:"Управление", exact:true }).click();
  await checkBar("Маркер");
  // Change tools while the pencil is down, then type over the dialog.
  await page.mouse.move(530, 330); await page.mouse.down(); await page.mouse.move(600, 330);
  await page.keyboard.press("Control+e"); await page.mouse.up(); await checkBar("Текст");
  await line(about.getByLabel("Рисование поверх Viewer"), [.42,.41], [.42,.41]);
  await page.keyboard.insertText("Окно");
  await about.getByRole("button", { name:"Закрыть", exact:true }).click();
  await about.waitFor({ state: "hidden" });
  await checkBar("Текст");
  const afterDialog = await liveControls.boundingBox();
  assert.ok(Math.abs(afterDialog.x-moved.x) < 1 && Math.abs(afterDialog.y-moved.y) < 1);
  await button("Текст").click(); await button("Ластик").click();
  await page.getByRole("button", { name: /^Что нового/ }).click();
  const news = page.getByRole("dialog", { name: "Что нового в Clark" });
  await page.keyboard.press("Control+e"); await page.keyboard.press("Control+e"); await checkBar("Текст");
  await page.keyboard.press("Control+e"); await checkBar("Ластик");
  await news.getByRole("button", { name: "Закрыть уведомления" }).click();
  await news.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.lastTrack.readyState), "live");
  await button("Ластик").click();
  await button("О программе").click();
  await page.waitForTimeout(350); await page.keyboard.press("Escape"); await review.waitFor();
  assert.ok(await about.isVisible());
  assert.equal(await page.evaluate(() => window.pickerCalls),3);
  assert.equal(await page.evaluate(() => window.lastTrack.readyState),"ended");
  await review.getByRole("textbox").fill("Окно");
  await page.evaluate(() => { window.showSaveFilePicker = async options => {
    return options.startIn.getFileHandle(options.suggestedName, {create:true});
  }; });
  await inReview("Сохранить WebM").click(); await review.waitFor({state:"hidden"});
  const panelFrames = await page.evaluate(async ({ native, positions }) => {
    const file = await (await window.catalogA.getFileHandle("USER_VIEWER_Окно.webm")).getFile();
    if (file.size < 200 || new DataView(await file.slice(0,4).arrayBuffer()).getUint32(0) !== 0x1a45dfa3)
      throw new Error("Missing WebM recording");
    if (!native) return [];
    const url = URL.createObjectURL(file), video = document.createElement("video");
    try {
      await new Promise((ok,no) => { video.onloadeddata=ok; video.onerror=no; video.src=url; });
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d", {willReadFrequently:true});
      function hasYellow([x,y,w,h]) {
        const area = ctx.getImageData(x*canvas.width,y*canvas.height,w*canvas.width,h*canvas.height).data;
        let count = 0;
        // VP9 blends chroma on thin text and borders; measure their yellow contrast.
        for (let i=0; i<area.length; i+=4) {
          const r=area[i], g=area[i+1], b=area[i+2];
          if (r>160 && g>120 && r>=g && r-b>45 && g-b>30) count++;
        }
        return count >= 5;
      }
      const seen = [];
      for (let t=.1; t<video.duration && seen.length<positions.length; t+=.16) {
        await new Promise(ok => { video.onseeked=ok; video.currentTime=t; });
        ctx.drawImage(video,0,0);
        const visible = positions.map(rects => rects.every(hasYellow));
        if (visible[seen.length] && visible.filter(Boolean).length === 1) seen.push(t);
      }
      return seen;
    } finally { URL.revokeObjectURL(url); }
  }, { native, positions });
  if (native) assert.equal(panelFrames.length, 3, `Toolbar at start, during drag and after release: ${panelFrames}`);
  await about.getByRole("button", {name:"Закрыть",exact:true}).click();
  assert.deepEqual(failures,[]);
  console.log(`OK · ${native ? "browser tab" : "test pattern"} · ${source.join("×")} → ${actual.w}×${actual.h} · four modes, live ink, floating toolbar, unchanged layout${native ? " · toolbar in saved WebM at "+panelFrames.map(t=>t.toFixed(2)).join(", ")+" s" : ""}`);
} finally { await browser?.close(); await server.close(); }
