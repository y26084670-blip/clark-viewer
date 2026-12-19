import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const server = await createServer({ root, server: { host: "127.0.0.1", port: 0, hmr: false } });
const profile = await mkdtemp(join(tmpdir(), "clark-viewer-disk-focus-"));
let context;
try {
  await server.listen();
  context = await chromium.launchPersistentContext(profile, { executablePath: process.env.CHROMIUM_EXECUTABLE, headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.text().includes("will never be disposed")) errors.push(message.text());
  });
  await page.route("**/__disk-focus*", route => route.fulfill({ contentType: "text/html",
    body: '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/test/browser/projectDisk.fixture.jsx"></script>' }));
  const url = `http://127.0.0.1:${server.httpServer.address().port}/__disk-focus`;
  const picker = "Выбрать диск с проектами", proceed = "Продолжить", other = "Другой диск…";
  const dialog = page.locator(".task-disk-dialog");
  const button = name => dialog.getByRole("button", { name, exact: true });
  const focused = name => page.waitForFunction(name => {
    const button = document.activeElement;
    return button?.tagName === "BUTTON" && !button.disabled && button.textContent.trim() === name
      && getComputedStyle(button).outlineStyle !== "none" && parseFloat(getComputedStyle(button).outlineWidth) >= 2;
  }, name);
  const enter = async name => { await focused(name); await page.keyboard.press("Enter"); };
  const finish = async () => {
    await enter(proceed);
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await page.locator("#projectCatalog").evaluate(el => el === document.activeElement), true);
  };

  await page.goto(url);
  await page.waitForFunction(() => window.diskFixture?.ready);
  // An old full-task report can still list a task after Editor cleared its inputs.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Page.enable");
  const zoneRequests = [];
  cdp.on("Page.frameRequestedNavigation", ({ url }) => {
    if (url.startsWith("clark://zones")) zoneRequests.push(url);
  });
  await page.evaluate(async () => {
    const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("Viewer disk", { create: true });
    const root = await disk.getDirectoryHandle("clark.viewer", { create: true });
    const project = await root.getDirectoryHandle("Проект Viewer", { create: true });
    const task = await project.getDirectoryHandle("Задание", { create: true });
    await task.getDirectoryHandle("input3XX", { create: true });
    const workspaceId = crypto.randomUUID();
    const write = async (directory, name, data) => {
      const stream = await (await directory.getFileHandle(name, { create: true })).createWritable();
      await stream.write(data);
      await stream.close();
    };
    await write(root, "clark.workspace.json", JSON.stringify({
      schemaVersion: 1, workspaceId, bindingState: "bound", rootName: root.name, fileZonesVersion: 1,
    }));
    await write(root, "clark.file-zones.json", JSON.stringify({
      version: 1, workspaceId, requestId: crypto.randomUUID(), blocked: ["Проект Viewer/Задание"], inputBlocked: [],
    }));
    window.addSolution = async () => write(await task.getDirectoryHandle("output3XX", { create: true }),
      "_summary_out.txt", "STATUS = COMPLETED");
    window.zoneReads = 0;
    const getFileHandle = FileSystemDirectoryHandle.prototype.getFileHandle;
    FileSystemDirectoryHandle.prototype.getFileHandle = function(name, options) {
      if (name === "clark.file-zones.json") window.zoneReads++;
      return getFileHandle.call(this, name, options);
    };
  });
  for (const mode of ["cancel", "denied", "disk"]) {
    await page.evaluate(mode => diskFixture.mode(mode), mode);
    await enter(picker);
  }
  await focused(proceed);
  assert.equal(await page.evaluate(() => diskFixture.calls.length), 3);
  await page.keyboard.press("Tab");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await focused("Закрыть");
  await page.keyboard.press("Shift+Tab");
  await finish();
  console.log("PASS disk selection, cancellation, retry and Continue using Enter");

  await page.locator("#listProject").selectOption("Проект Viewer");
  const row = page.locator(".task-status-row").filter({ hasText: "Задание" });
  await row.waitFor();
  const solution = row.getByRole("img", { name: "Решение получено" });
  assert.equal(await solution.count(), 0);
  await page.evaluate(() => window.addSolution());
  await page.getByRole("button", { name: "Обновить список заданий", exact: true }).click();
  await solution.waitFor();
  assert.equal(await page.evaluate(() => window.zoneReads), 0);
  assert.deepEqual(zoneRequests, []);
  assert.equal(await row.evaluate(el => el.classList.contains("is-zone-blocked")), false);
  assert.equal(await row.getAttribute("title"), "Двойной щелчок — загрузить задание для просмотра");
  await cdp.detach();
  console.log("PASS task refresh detects a new solution without checking Windows file zones");

  await page.reload();
  await page.waitForFunction(() => document.querySelector("#projectCatalog")?.value === "clark.viewer"
    && !document.querySelector(".task-disk-dialog-actions button").disabled);
  assert.equal(await page.evaluate(() => diskFixture.calls.length), 0);
  await focused("Диск 1");
  assert.equal(await button(other).isEnabled(), true);
  await button("Диск 1").click();
  await focused(proceed);
  assert.equal(await page.evaluate(() => diskFixture.calls.length), 0);
  await finish();
  console.log("PASS F5 focuses the recent disk, mouse selection focuses Continue without a system picker");

  await page.evaluate(async () => {
    const storage = await navigator.storage.getDirectory();
    const disk = await storage.getDirectoryHandle("Диск Д", { create: true });
    await disk.getDirectoryHandle("clark.projects", { create: true });
    const { saveProjectDisk } = await import("/src/services/projectDiskAccessService.js");
    await saveProjectDisk(disk);
  });
  await page.goto(url + "?permission=prompt");
  await focused("Диск 2");
  assert.equal(await dialog.getByRole("button", { name: /Разрешить доступ к диску/ }).count(), 0);
  assert.equal(await page.evaluate(() => diskFixture.requests.length), 0);
  await page.evaluate(() => diskFixture.requestResult("denied"));
  await enter("Диск 2");
  await dialog.getByRole("status").filter({ hasText: "не разрешён" }).waitFor();
  assert.equal(await button("Диск 1").isEnabled(), true);
  assert.equal(await button(other).isEnabled(), true);
  await page.evaluate(() => diskFixture.requestResult("granted"));
  await enter("Диск 2");
  await finish();
  assert.deepEqual(await page.evaluate(() => diskFixture.requests.map(request => request.active)), [true, true]);
  console.log("PASS saved-disk permission, denial and keyboard retry");

  await page.goto(url);
  await page.waitForFunction(() => document.querySelector("#projectCatalog")?.value === "clark.projects"
    && !document.querySelector(".task-disk-dialog-actions button").disabled);
  await focused("Диск 2");
  await page.evaluate(() => diskFixture.mode("cancel"));
  await button(other).click();
  await page.waitForFunction(() => diskFixture.calls.length === 1 && !document.querySelector(".task-disk-dialog-actions button").disabled);
  assert.equal(await page.locator("#projectCatalog").inputValue(), "clark.projects");
  await button("Диск 1").click();
  await finish();
  assert.equal(await page.locator("#projectCatalog").inputValue(), "clark.viewer");
  await page.reload();
  await focused("Диск 1");
  assert.equal(await button("Диск 2").isEnabled(), true);
  assert.equal(await page.evaluate(() => diskFixture.calls.length), 0);
  console.log("PASS cancelling another disk keeps the selection and reopening preserves disk numbers after F5");
  await button("Переименовать «Диск 2»").click();
  const rename = page.getByRole("dialog", { name: "Подпись диска 2", exact: true });
  await rename.getByRole("textbox").fill("E:");
  await rename.getByRole("button", { name: "Сохранить", exact: true }).click();
  await focused("E:");
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#projectCatalog")?.value === "clark.viewer"
    && !document.querySelector(".task-disk-dialog-actions button").disabled);
  await focused("Диск 1");
  assert.equal(await button("E:").isEnabled(), true);
  assert.equal(await page.evaluate(() => diskFixture.calls.length), 0);
  console.log("PASS renaming another disk survives F5 without changing the active disk");
  await page.evaluate(() => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("Empty", { create: true });
  });
  await button(other).click();
  await focused("Закрыть");
  assert.equal(await dialog.getByRole("button", { name: proceed }).isDisabled(), true);
  assert.deepEqual(errors, []);
  console.log("PASS empty disk keeps Continue disabled");
} finally {
  await context?.close();
  await server.close();
  await rm(profile, { recursive: true, force: true });
}
