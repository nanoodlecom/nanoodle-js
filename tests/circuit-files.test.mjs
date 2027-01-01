// The archive of a circuit with the report of the step in it.
import test from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync, deflateSync, inflateRawSync } from "node:zlib";
import { withReport } from "../src/circuit-files.mjs";
import { crc32, inflateRaw, streamZlib } from "../src/zlib.mjs";

const bytesOf = (url) => Buffer.from(url.split(",")[1], "base64"), urlOf = (bytes) => "data:application/zip;base64," + Buffer.from(bytes).toString("base64");
/** An archive as the kit makes it, every file packed. */
function zip(files) {
  const parts = [], records = []; let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text), packed = deflateRawSync(body), head = Buffer.alloc(26), more = Buffer.alloc(14);
    head.writeUInt16LE(20); head.writeUInt16LE(8, 4); head.writeUInt32LE(0x5c210000, 6); head.writeUInt32LE(crc32(body), 10); head.writeUInt32LE(packed.length, 14); head.writeUInt32LE(body.length, 18); head.writeUInt16LE(name.length, 22); more.writeUInt32LE(at, 10);
    const whole = Buffer.concat([Buffer.from("PK\x03\x04"), head, Buffer.from(name), packed]);
    parts.push(whole); records.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\0"), head, more, Buffer.from(name)])); at += whole.length;
  }
  const end = Buffer.alloc(22), list = Buffer.concat(records); end.write("PK\x05\x06"); end.writeUInt16LE(records.length, 8); end.writeUInt16LE(records.length, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(at, 16);
  return urlOf(Buffer.concat([...parts, list, end]));
}
/** As a program for archives reads it: by the list at the end. */
function list(url) {
  const bytes = bytesOf(url), end = bytes.length - 22, out = [];
  assert.equal(bytes.readUInt32LE(end), 0x06054b50); assert.equal(bytes.readUInt32LE(end + 12) + bytes.readUInt32LE(end + 16), end, "the list ends where the end begins");
  for (let i = bytes.readUInt16LE(end + 10), at = bytes.readUInt32LE(end + 16); i--; at += 46 + bytes.readUInt16LE(at + 28)) {
    const from = bytes.readUInt32LE(at + 42), body = from + 30 + bytes.readUInt16LE(from + 26), packed = bytes.subarray(body, body + bytes.readUInt32LE(at + 20));
    out.push([bytes.toString("utf8", at + 46, at + 46 + bytes.readUInt16LE(at + 28)), (bytes.readUInt16LE(at + 10) ? inflateRawSync(packed) : packed).toString("utf8")]);
  }
  return out;
}

test("the report of the step takes the place of the kit's own, and what to do with the files starts with its first line", async () => {
  const made = await withReport(zip({ "gerbers.zip": "PK...", "READ ME.txt": "Order it here: ü\n", "report.txt": "ALL CHECKS PASSED", "bom.csv": "a,b" }), "NOT AS ASKED: no light\n\nMISSING\n- ä");
  assert.deepEqual(list(made), [["READ ME.txt", "NOT AS ASKED: no light\n\nOrder it here: ü\n"], ["report.txt", "NOT AS ASKED: no light\n\nMISSING\n- ä"], ["gerbers.zip", "PK..."], ["bom.csv", "a,b"]]);
  assert.deepEqual(list(await withReport(zip({ "a.stl": "solid" }), "finished")), [["report.txt", "finished"], ["a.stl", "solid"]], "an archive without a word of its own gets the report alone");
});

test("an archive that cannot be read goes on as it came", async () => {
  const good = bytesOf(zip({ "READ ME.txt": "x", "report.txt": "y" })), broken = (at, value) => { const copy = Buffer.from(good); copy.writeUInt32LE(value, at); return copy; };
  const end = good.length - 22, listed = good.readUInt32LE(end + 16);
  for (const bytes of [Buffer.from("PK"), Buffer.alloc(0), good.subarray(0, -30), broken(listed, 7), broken(listed + 42, 0xffffff), broken(listed + 20, 0xffffff), broken(end + 16, 0xfffffff0), broken(0, 7)]) {
    const url = urlOf(bytes); assert.equal(await withReport(url, "finished"), url);
  }
  const bomb = zip({ "READ ME.txt": "a".repeat(3e6) }); assert.equal(await withReport(bomb, "finished"), bomb, "a text of more than a megabyte is none");
});

test("the packed files of an archive, with and without node:zlib", async () => {
  const text = Buffer.from("light ".repeat(500)), packed = deflateRawSync(text);
  for (const unpack of [inflateRaw, streamZlib.inflateRaw]) { assert.deepEqual(Buffer.from(await unpack(packed, 3000)), text); await assert.rejects(async () => unpack(packed, 2999)); await assert.rejects(async () => unpack(deflateSync(text).subarray(0, 40), 3000)); }
});
