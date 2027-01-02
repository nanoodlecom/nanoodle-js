/**
 * The archive that the circuit kit packs for a factory or a printer, with the report of the step in it. The kit makes the
 * archive before anybody compares the result with the request, so its own report cannot say what is missing.
 */
import { bytesToBase64, dataUrlBytes } from "./data-url.mjs";
import { catBytes, crc32, inflateRaw } from "./zlib.mjs";

const END = 0x06054b50, ENTRY = 0x02014b50, FILE = 0x04034b50, UTF8 = 0x0800;
const REPORT = "report.txt", README = "READ ME.txt", MOST_README = 1024 * 1024;

/** The list at the end of an archive. Each file has its own record there, and its packed bytes further up. */
function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), files = [];
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== END) end--;
  if (end < 0) throw new Error("no archive");
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left--) {
    if (view.getUint32(at, true) !== ENTRY) throw new Error("no archive");
    const length = view.getUint16(at + 28, true), next = at + 46 + length + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    const from = view.getUint32(at + 42, true), body = from + 30 + view.getUint16(from + 26, true) + view.getUint16(from + 28, true), to = body + view.getUint32(at + 20, true);
    if (view.getUint16(at + 8, true) & 8 || view.getUint32(from, true) !== FILE || to > bytes.length) throw new Error("no archive that the kit makes"); // 8: its sizes stand behind the file
    files.push({ name: new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + length)), record: bytes.slice(at, next), whole: bytes.subarray(from, to), packed: bytes.subarray(body, to), method: view.getUint16(at + 10, true) });
    at = next;
  }
  return files;
}

/** A text as a file of an archive, as it is: a report is short. */
function textFile(name, text, date) {
  const title = new TextEncoder().encode(name), body = new TextEncoder().encode(text), head = new Uint8Array(30), record = new Uint8Array(46), view = new DataView(head.buffer), list = new DataView(record.buffer);
  view.setUint32(0, FILE, true); view.setUint16(4, 20, true); view.setUint16(6, UTF8, true); view.setUint32(10, date, true);
  view.setUint32(14, crc32(body), true); view.setUint32(18, body.length, true); view.setUint32(22, body.length, true); view.setUint16(26, title.length, true);
  list.setUint32(0, ENTRY, true); list.setUint16(4, 20, true); record.set(head.subarray(4, 30), 6);
  return { name, record: catBytes([record, title]), whole: catBytes([head, title, body]) };
}

function writeZip(files) {
  const end = new Uint8Array(22), view = new DataView(end.buffer);
  let at = 0;
  for (const { record, whole } of files) { new DataView(record.buffer, record.byteOffset).setUint32(42, at, true); at += whole.length; }
  view.setUint32(0, END, true); view.setUint16(8, files.length, true); view.setUint16(10, files.length, true);
  view.setUint32(12, files.reduce((sum, { record }) => sum + record.length, 0), true); view.setUint32(16, at, true);
  return catBytes([...files.map((f) => f.whole), ...files.map((f) => f.record), end]);
}

/**
 * The archive with this report in place of the kit's own, and the first line of it at the top of what to do with the files.
 * @param {string} url the archive as a data: URL. One that cannot be read stays as it is: it is the person's file, and was paid for
 */
export async function withReport(url, report) {
  try {
    const files = readZip(dataUrlBytes(url).bytes), old = files.find(({ name }) => name === README), [verdict] = report.split("\n");
    const date = files.length ? new DataView(files[0].record.buffer).getUint32(12, true) : 0x5c210000; // 2026-01-01
    const words = old && new TextDecoder().decode(old.method ? await inflateRaw(old.packed, MOST_README) : old.packed);
    const mine = [...(old ? [textFile(README, `${verdict}\n\n${words}`, date)] : []), textFile(REPORT, report, date)];
    return "data:application/zip;base64," + bytesToBase64(writeZip([...mine, ...files.filter(({ name }) => name !== README && name !== REPORT)]));
  } catch { return url; }
}
