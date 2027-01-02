import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the maker page cannot silently drop an imported limit", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nanoodle-maker-build-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const part of ["scripts", "src/patchling", "src/page-assets/face"]) mkdirSync(join(dir, part), { recursive: true });
  const put = (file, code) => writeFileSync(join(dir, "src", file), code + "\n");
  copyFileSync(new URL("../scripts/makers-page.mjs", import.meta.url), join(dir, "scripts/makers-page.mjs"));
  put("patchling/LICENSE", "fixture");
  put("page-assets/face/NOTICE.md", "fixture");
  const build = (...args) => execFileSync(process.execPath, ["scripts/makers-page.mjs", ...args], { cwd: dir, stdio: "pipe" });
  const page = join(dir, "src/page-assets/makers/page.html");
  put("limits.mjs", "export const PORT = 'trained', MAX = 4;");
  put("makers-page.mjs", 'import { MAX as count } from "./limits.mjs";');
  assert.throws(() => build(), /makers-page\.mjs" imports MAX from "limits\.mjs/);
  put("api.mjs", 'export { MAX as count } from "./limits.mjs";');
  put("makers-page.mjs", 'import { count } from "./api.mjs";');
  assert.throws(() => build("--check"), /api\.mjs" imports MAX from "limits\.mjs/);
  put("limits.mjs", "export const PORT = 'trained';\nexport const MAX = 4;");
  build();
  build("--check");
  assert.match(readFileSync(page, "utf8"), /get MAX\(\) \{ return MAX; \}/);
});
