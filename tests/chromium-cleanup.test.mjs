import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter, once } from "node:events";
import fs, { existsSync } from "node:fs";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { withChromium } from "../src/chromium.mjs";
import { openGameHost } from "../src/game-host.mjs";

// Only the messages needed for the page to finish starting.
class Socket extends EventTarget {
  static OPEN = 1;
  readyState = Socket.OPEN;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  send(text) {
    const { id, method } = JSON.parse(text);
    const result = {
      "Target.getTargets": { targetInfos: [{ type: "page", url: "about:blank", targetId: "tab" }] },
      "Target.attachToTarget": { sessionId: "session" },
      "Runtime.evaluate": { result: { value: { loaded: true, initialized: true, ready: true } } },
    }[method] ?? {};
    queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, result }) })));
  }
  close() { this.dispatchEvent(new Event("close")); }
}

// A helper has inherited all three pipes. Node emits "exit" for the
// browser but cannot emit "close" until our side shuts the pipes.
function browser(t) {
  const started = Promise.withResolvers(), killed = Promise.withResolvers();
  const child = new EventEmitter(), pipes = [new PassThrough(), new PassThrough(), new PassThrough()];
  child.stdio = [null, null, ...pipes];
  child.stderr = pipes[0];
  child.kill = killed.resolve;
  Promise.all(pipes.map(pipe => once(pipe, "close"))).then(() => child.emit("close"));
  const chrome = process.env.NANOODLE_CHROME, socket = globalThis.WebSocket;
  process.env.NANOODLE_CHROME = process.execPath;
  globalThis.WebSocket = Socket;
  const remove = t.mock.method(files, "rm");
  const spawn = t.mock.method(childProcess, "spawn", (_, args) => {
    started.resolve(args.find(arg => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length));
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    remove.mock.restore();
    syncBuiltinESMExports();
    globalThis.WebSocket = socket;
    if (chrome === undefined) delete process.env.NANOODLE_CHROME;
    else process.env.NANOODLE_CHROME = chrome;
  });
  return { child, pipes, remove, spawn, started: started.promise, killed: killed.promise };
}

for (const step of ["game", "lettering"]) {
  for (const mode of ["success", "abort", "failure"]) {
    test(step + " releases inherited Chromium pipes after " + mode, async t => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const { child, pipes, remove, started, killed } = browser(t);
      const caller = new AbortController(), reason = new Error("canceled");
      const run = step === "game" ? openGameHost({ signal: caller.signal }).then(host => host.close())
        : withChromium(step, caller.signal, ({ open }) => open({ page: "test.html", api: "test", files: new Map() }));
      const profile = await started;
      if (mode === "success") child.stderr.write("DevTools listening on ws://localhost/test\n");
      if (mode === "abort") caller.abort(reason);
      if (mode !== "failure") {
        await killed;
        t.mock.timers.tick(1000);
        assert.ok(pipes.every(pipe => !pipe.destroyed));
        assert.ok(existsSync(profile));
      }
      child.emit("exit");
      // Final diagnostics can arrive after process exit.
      if (mode === "failure") child.stderr.write("No usable sandbox!\n");
      t.mock.timers.tick(mode === "abort" ? 1000 : 100);
      assert.ok(pipes.every(pipe => pipe.destroyed));
      if (mode === "success") await run;
      else if (mode === "abort") await assert.rejects(run, error => error === reason);
      else await assert.rejects(run, { code: "missing-tool", message: step === "game" ? /sandbox/i : /exited/ });
      // A helper creating one last file can make the final rmdir fail with ENOTEMPTY.
      assert.deepEqual(remove.mock.calls.map(call => call.arguments), [
        [profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }],
      ]);
      assert.ok(!existsSync(profile));
    });
  }
}

for (const [name, owner, group, atLimit] of [
  ["drains its own process group", process.pid, 12345],
  ["bounds the wait for helpers", process.pid, 12345, true],
  ["spares an inherited group", process.pid, 42],
  ["spares a reused PID", process.pid + 1, 12345],
]) {
  test("stopping Chromium " + name, { skip: process.platform !== "linux" }, async t => {
    const { child, pipes, started, spawn } = browser(t);
    Object.assign(child, { pid: 12345, exitCode: null, signalCode: null });
    const caller = new AbortController(), reason = new Error("stopped");
    const stopped = assert.rejects(openGameHost({ signal: caller.signal }), error => error === reason);
    const profile = await started;
    // One helper has no inherited pipes and outlives the browser for one check.
    let checks = 0, now = 0;
    t.mock.method(performance, "now", () => now);
    const kill = t.mock.method(process, "kill", (_, signal) => {
      if (signal === 0 && checks++) throw Object.assign(new Error("gone"), { code: "ESRCH" });
      if (signal === 0 && atLimit) now = 1000;
      return true;
    });
    const direct = t.mock.method(child, "kill"), read = fs.readFileSync;
    const stat = t.mock.method(fs, "readFileSync", (path, ...args) => path === "/proc/12345/stat"
      ? `12345 (test) S ${owner} ${group} ${group}` : read(path, ...args));
    syncBuiltinESMExports();
    try { caller.abort(reason); }
    finally { stat.mock.restore(); syncBuiltinESMExports(); }
    child.emit("exit");
    for (const pipe of pipes) pipe.destroy();
    await stopped;
    assert.equal(spawn.mock.calls[0].arguments[2].detached, true);
    const own = owner === process.pid && group === child.pid;
    assert.equal(direct.mock.callCount(), owner === process.pid && !own ? 1 : 0);
    const expected = [[-group, "SIGKILL"], [-group, 0]];
    if (!atLimit) expected.push([-group, 0]);
    assert.deepEqual(kill.mock.calls.map(call => call.arguments), own ? expected : []);
    assert.ok(!existsSync(profile));
  });
}

test("a helper can finish opening the profile after a timeout stops Chromium during startup", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { child, pipes, remove, started, killed } = browser(t);
  const caller = new AbortController(), reason = new Error("timed out");
  const stopped = assert.rejects(withChromium("texture recipe", caller.signal, ({ open }) =>
    open({ page: "test.html", api: "test", files: new Map() })), error => error === reason);
  const profile = await started;
  caller.abort(reason);
  await killed;
  child.emit("exit");
  pipes[1].destroy();
  pipes[2].destroy();
  // Only the helper holds stderr. Deleting the profile now would let it
  // recreate the folder after the step had already finished cleanup.
  t.mock.timers.tick(500);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(remove.mock.callCount(), 0);
  await files.writeFile(join(profile, "last-write"), "");
  child.stderr.destroy();
  await stopped; // natural close, without waiting for the fallback timer
  assert.ok(!existsSync(profile));
});
