import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { catalogDisplayName } from "../src/services/cloudExamples.js";
import { listProjectCatalogs, projectDiskPermission } from "../src/services/projectDiskAccessService.js";
import { sortTaskDirectories } from "../src/services/taskLastOpenedService.js";

const source = await readFile(new URL("../src/tabs/Tasks.jsx", import.meta.url), "utf8");
const start = source.indexOf("  let revision = 0,");
const end = source.indexOf("  async function pickProject(name)", start);
assert.ok(start >= 0 && end > start);

// Run the actual picker and directory enumeration without mounting unrelated JSX.
const createPicker = new Function("dependencies", `
    const { diskPicked, setDiskPicked, projectDiskPermission } = dependencies;
    const { batch, onMount, accessBusy, setAccessBusy, setAccessNotice, disk, setDisk, pendingDisk, setPendingDisk, catalogs, setCatalogs, setLastTask, setLastTaskNotice, listProjectCatalogs, saveProjectDisk, props, window, root, setError, setRoot, setProjects, setProject, setTasks, setCandidate, browserBusy, onCleanup, lastTaskHistory, sortTaskDirectories, createTaskSelectionChannel } = dependencies;
    ${source.slice(start, end)}
    return pickRoot;
`);

function directory(name, items = []) {
    return { name, kind: "directory", async isSameEntry(other) { return this === other; }, async *entries() {
        for (const item of items) yield [item.name, item];
    } };
}

function runtime(picker, windowOverrides = {}) {
    const state = { root: null, projects: [], project: "Previous", tasks: [1], candidate: 1, error: "", permissions: [], galleryBusy: false, historyRoots: [], diskPicked: false };
    const pick = createPicker({
        props: { onRootChange: value => { state.plotRoot = value; } },
        window: {
            isSecureContext: true,
            showDirectoryPicker: async options => {
                state.permissions.push(options);
                return directory("User disk", [await picker()]);
            },
            ...windowOverrides,
        },
        setError: value => { state.error = value; },
        setRoot: value => { state.root = value; },
        root: () => state.root,
        setProjects: value => { state.projects = value; },
        setProject: value => { state.project = value; },
        setTasks: value => { state.tasks = value; },
        setCandidate: value => { state.candidate = value; },
        browserBusy: () => state.galleryBusy,
        createTaskSelectionChannel: () => ({ dispose() {} }),
        onCleanup() {}, onMount() {}, batch: action => action(), sortTaskDirectories, listProjectCatalogs,
        projectDiskPermission,
        saveProjectDisk: async handle => { state.saved = handle; },
        accessBusy: () => state.accessBusy, setAccessBusy: value => { state.accessBusy = value; },
        setAccessNotice: value => { state.notice = value; },
        disk: () => state.disk, setDisk: value => { state.disk = value; },
        diskPicked: () => state.diskPicked, setDiskPicked: value => { state.diskPicked = value; },
        pendingDisk: () => null, setPendingDisk() {},
        catalogs: () => state.catalogs, setCatalogs: value => { state.catalogs = value; },
        setLastTask() {}, setLastTaskNotice() {},
        lastTaskHistory: { async open(handle) { state.historyRoots.push(handle); } },
    });
    return { state, pick };
}

test("viewer selects clark catalogs, lists sorted projects and requests disk read-write access", async () => {
    for (const name of ["clark.projects", "CLARK.Расчёты 2026", "clark.custom-projects"]) {
        const handle = directory(name, [directory("Project 10"), { name: "note.txt", kind: "file" }, directory("Project 2")]);
        const { state, pick } = runtime(() => handle);
        await pick();
        assert.equal(state.root, handle);
        assert.equal(state.plotRoot, handle);
        assert.deepEqual(state.projects.map(item => item.name), ["Project 2", "Project 10"]);
        assert.deepEqual(state.permissions, [{ id: "clark-project-disk", mode: "readwrite" }]);
        assert.equal(state.project, "");
        assert.deepEqual(state.tasks, []);
        assert.equal(state.candidate, null);
        assert.equal(state.error, "");
        assert.deepEqual(state.historyRoots, [handle]);
        await pick();
        assert.equal(state.permissions.length, 1, "completed selection blocks another system picker");
        assert.deepEqual(state.historyRoots, [handle]);
    }
});

test("saved disk selection requests permission on click and saves only a successful choice", async () => {
    const { state, pick } = runtime(() => assert.fail("Unexpected system picker"));
    const previous = directory("clark.Old");
    const catalog = directory("clark.New");
    const saved = directory("\\", [catalog]);
    let allowed = false;
    saved.requestPermission = async options => {
        assert.deepEqual(options, { mode: "readwrite" });
        return allowed ? "granted" : "denied";
    };
    state.root = previous;
    await pick(saved);
    assert.equal(state.root, previous);
    assert.equal(state.saved, undefined);
    assert.equal(state.diskPicked, false);
    assert.match(state.notice, /не разрешён/);
    allowed = true;
    await pick(saved);
    assert.equal(state.root, catalog);
    assert.equal(state.saved, saved);
    assert.equal(state.diskPicked, true);
    assert.deepEqual(state.permissions, []);
});

test("cancelled and denied picks allow a successful retry before locking selection", async () => {
    for (const name of ["AbortError", "NotAllowedError"]) {
        let first = true;
        const handle = directory("clark.Retry");
        const { state, pick } = runtime(() => {
            if (first) { first = false; throw new DOMException("Picker interrupted", name); }
            return handle;
        });
        await pick();
        await pick();
        assert.equal(state.root, handle);
        assert.equal(state.error, "");
        assert.equal(state.permissions.length, 2);
        await pick();
        assert.equal(state.permissions.length, 2);
    }
});

test("cancelling the viewer picker preserves the previous selection", async () => {
    const { state, pick } = runtime(() => { throw new DOMException("Cancelled", "AbortError"); });
    const previous = directory("Previous");
    state.root = previous;
    await pick();
    assert.equal(state.root, previous);
    assert.equal(state.project, "Previous");
    assert.deepEqual(state.tasks, [1]);
    assert.equal(state.candidate, 1);
    assert.equal(state.error, "");
});

test("viewer still reports denied browser access and preserves the selection", async () => {
    const { state, pick } = runtime(() => { throw new DOMException("Access denied", "NotAllowedError"); });
    const previous = directory("Previous");
    state.root = previous;
    await pick();
    assert.equal(state.root, previous);
    assert.equal(state.project, "Previous");
    assert.equal(state.error, "Access denied");
});

test("viewer checks browser support and secure context before opening the picker", async () => {
    for (const overrides of [{ isSecureContext: false }, { showDirectoryPicker: undefined }]) {
        const { state, pick } = runtime(() => assert.fail("Unsupported picker must not open"), overrides);
        await pick();
        assert.equal(state.root, null);
        assert.deepEqual(state.permissions, []);
        assert.match(state.error, /HTTPS или localhost/u);
    }
});

test("viewer waits for GIF deletion before allowing a different root", async () => {
    const handle = directory("clark.Next"), { state, pick } = runtime(() => handle);
    const previous = directory("Previous");state.root = previous;state.galleryBusy = true;
    await pick();assert.equal(state.root, previous);assert.deepEqual(state.permissions, []);
    state.galleryBusy = false;await pick();assert.equal(state.root, handle);
});

test("a delayed previous directory cannot replace the newest viewer selection", async () => {
    let finish, entered;
    const ready = new Promise(resolve => { entered = resolve; });
    const pending = new Promise(resolve => { finish = resolve; });
    const old = { name: "clark.Old", kind: "directory", async *entries() {
        entered();
        await pending;
        yield ["Old project", directory("Old project")];
    } };
    const latest = directory("clark.Latest", [directory("New project")]);
    const handles = [old, latest];
    const { state, pick } = runtime(() => handles.shift());
    const firstPick = pick();
    await ready;
    await pick();
    finish();
    await firstPick;
    assert.equal(state.root, latest);
    assert.deepEqual(state.projects.map(item => item.name), ["New project"]);
    assert.equal(state.error, "");
});

const appSource = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");
const loadStart = appSource.indexOf("  let loadRevision = 0, activeReader;");
const loadEnd = appSource.indexOf("  function changeTime(", loadStart);
assert.ok(loadStart >= 0 && loadEnd > loadStart);
const createViewerLoad = new Function("dependencies", `
    const batch = callback => callback();
    const { loadTask, ResultService, mapResultObjects, setBusy, setError, setTime,
        setElements, setRegions, setActivePlotId, setPlotRecipes, setPlotSources, setProtocolEntries, plotTaskStore, setTask, setPath, setActive } = dependencies;
    ${appSource.slice(loadStart, loadEnd)}
    return load;
`);

function viewerLoadingRuntime(loadTask, openResults = async () => ({})) {
    const state = { active: 0, task: null, path: "", error: "", busy: false, opened: [], closedReaders: 0 };
    const load = createViewerLoad({
        loadTask, ResultService: class {
            open(files) { return openResults(files); }
            close() { state.closedReaders++; }
        }, mapResultObjects() {},
        setBusy: value => { state.busy = value; }, setError: value => { state.error = value; },
        setTime() {}, setElements: value => { state.elements = value; }, setRegions: value => { state.regions = value; },
        setActivePlotId() {}, setPlotRecipes() {}, setPlotSources() {}, plotTaskStore: { clear() {} },
        setProtocolEntries: value => { state.protocolEntries = value; },
        setTask: value => { state.task = value; }, setPath: value => { state.path = value; },
        setActive: value => { state.active = value; state.opened.push({ active: value, task: state.task, path: state.path }); },
    });
    return { state, load };
}

const viewerTaskData = (name, files = {}) => ({ name, files, elements: [], regions: [] });

test("viewer opens 3D only after the task and HDF5 metadata finish loading", async () => {
    let finish, entered;
    const ready = new Promise(resolve => { entered = resolve; });
    const metadata = new Promise(resolve => { finish = resolve; });
    const h = viewerLoadingRuntime(async () => ({ ...viewerTaskData("New", { JE: {} }),
        elements: [{ id: 1 }, { id: 2 }], regions: [{ id: 1 }] }), () => { entered(); return metadata; });
    h.state.elements = [99]; h.state.regions = [99]; h.state.protocolEntries = { old: { id: "old" } };
    const loading = h.load({}, "Projects/New");
    await ready;
    assert.equal(h.state.active, 0); assert.equal(h.state.task, null);
    finish({}); assert.equal(await loading, true);
    assert.equal(h.state.active, 1); assert.equal(h.state.opened.length, 1);
    assert.equal(h.state.opened[0].task.name, "New"); assert.equal(h.state.opened[0].path, "Projects/New");
    assert.equal(h.state.busy, false);
    assert.deepEqual(h.state.elements, []); assert.deepEqual(h.state.regions, []);
    assert.deepEqual(h.state.protocolEntries, {});
    assert.match(source, /onClick=\{\(\) => \{ if \(!browserBusy\(\)\) setCandidate\(\{ \.\.\.item \}\); \}\}/u);
});

test("viewer load errors preserve the current tab and previously loaded task", async () => {
    const h = viewerLoadingRuntime(async () => { throw new Error("Unreadable task"); });
    const previous = viewerTaskData("Previous");
    h.state.active = 4; h.state.task = previous; h.state.path = "Projects/Previous";
    const previousSelection = h.state.protocolEntries = { old: { id: "keep" } };
    assert.equal(await h.load({}, "Projects/Broken"), false);
    assert.equal(h.state.active, 4); assert.equal(h.state.task, previous);
    assert.equal(h.state.path, "Projects/Previous"); assert.deepEqual(h.state.opened, []);
    assert.equal(h.state.protocolEntries, previousSelection);
    assert.match(h.state.error, /Unreadable task/u);
});

test("stale viewer metadata cannot reopen 3D after the user chooses another tab", async () => {
    let finish, entered;
    const ready = new Promise(resolve => { entered = resolve; });
    const metadata = new Promise(resolve => { finish = resolve; });
    const h = viewerLoadingRuntime(async name => viewerTaskData(name, name === "Old" ? { JE: {} } : {}),
        () => { entered(); return metadata; });
    const old = h.load("Old", "Projects/Old"); await ready;
    await h.load("Latest", "Projects/Latest");
    h.state.active = 5;
    finish({}); assert.equal(await old, false);
    assert.equal(h.state.active, 5); assert.equal(h.state.task.name, "Latest");
    assert.equal(h.state.path, "Projects/Latest"); assert.equal(h.state.opened.length, 1);
    assert.equal(h.state.closedReaders, 1);
});

const taskLoadStart = source.indexOf("  async function load() {");
const taskLoadEnd = source.indexOf("  return <div", taskLoadStart);
const createTaskLoad = new Function("dependencies", `
    const { props, browserBusy, candidate, projects, project, tasks, root, catalogDisplayName, lastTaskHistory, setError } = dependencies;
    let loadRequest = 0, disposed = false;
    ${source.slice(taskLoadStart, taskLoadEnd)}
    return load;
`);
function taskLoadRuntime(onLoad, { cloud = false } = {}) {
    const first = { name: "First", handle: { cloud } }, second = { name: "Second", handle: { cloud } };
    const state = { candidate: first, saved: [], error: "" };
    const rootHandle = { name: "Root", cloud };
    const load = createTaskLoad({ props: { busy: false, onLoad }, browserBusy: () => false, catalogDisplayName,
        candidate: () => state.candidate, projects: () => [{ name: "Project" }], project: () => "Project",
        tasks: () => [first, second], root: () => rootHandle, setError: value => { state.error = value; },
        lastTaskHistory: {
            capture(_projects, _project, tasks, item) { return { projectIndex: 1, taskIndex: tasks.indexOf(item) + 1 }; },
            async remember(snapshot) { state.saved.push(snapshot); },
        },
    });
    return { state, load, first, second };
}

test("viewer saves the requested task's position only after successful loading, even if the preview changes", async () => {
    let finish;
    const h = taskLoadRuntime(() => new Promise(resolve => { finish = resolve; }));
    const loading = h.load(); assert.deepEqual(h.state.saved, []);
    h.state.candidate = h.second; finish(true); await loading;
    assert.deepEqual(h.state.saved, [{ projectIndex: 1, taskIndex: 1 }]);
});

test("viewer opens the cloud path without updating local task history", async () => {
    let opened;
    const h = taskLoadRuntime(async (handle, path) => { opened = { handle, path }; return true; }, { cloud: true });
    await h.load();
    assert.deepEqual(opened, { handle: h.first.handle, path: "Root_cloud/Project/First" });
    assert.deepEqual(h.state.saved, []);
});

test("viewer does not save failed, blocked or superseded loads", async () => {
    for (const result of [false, undefined]) {
        const h = taskLoadRuntime(async () => result); await h.load(); assert.deepEqual(h.state.saved, []);
    }
    const failed = taskLoadRuntime(async () => { throw new Error("Load failed"); });
    await failed.load(); assert.deepEqual(failed.state.saved, []); assert.equal(failed.state.error, "Load failed");
    let finish;
    const h = taskLoadRuntime(handle => handle === h.first.handle ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(true));
    const old = h.load(); h.state.candidate = h.second; await h.load(); finish(true); await old;
    assert.deepEqual(h.state.saved, [{ projectIndex: 1, taskIndex: 2 }]);
});

test("a delayed system picker result cannot replace the most recent root", async () => {
    let finish;
    const latest = directory("clark.Latest");
    const results = [new Promise(resolve => { finish = resolve; }), latest];
    const h = runtime(() => results.shift());
    const old = h.pick(); await h.pick(); finish(directory("clark.Old")); await old;
    assert.equal(h.state.root, latest); assert.deepEqual(h.state.historyRoots, [latest]);
});

test("reselecting the same physical root keeps its handle to serialize file writes", async () => {
    const previous = directory("clark.Base", [directory("Project")]);
    previous.isSameEntry = async () => true;
    const h = runtime(() => directory("clark.Base")); h.state.root = previous;
    await h.pick();
    assert.equal(h.state.root, previous);
    assert.deepEqual(h.state.historyRoots, [previous]);
});
