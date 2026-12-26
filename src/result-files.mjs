/**
 * The finished files of one step. Each is fetched once, and opened here only where its link does not tell what is
 * behind it: the provider's own links have no ending, and a reply may name no type.
 */
import { absoluteLink } from "./content-url.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { isNode } from "./http.mjs";
import { assetKindOf } from "./job-status.mjs";
import { isLocalLink } from "./local-link.mjs";
import { dataUrlBytes, downloadMedia, isDataUrl, mediaTypeOf, sniffMime } from "./media.mjs";
import { meshFormat } from "./mesh-file.mjs";

/** As many bytes of a file as its kind needs. */
const START_BYTES = 1024;
const GLTF_PART = /"(?:asset|accessors|buffers|bufferViews|meshes|nodes|scenes?|extensionsUsed)"\s*:/;

/** What kind of file this is, by its type, else by its first bytes. "file" when neither tells. */
export function fileKind(bytes, type) {
  const declared = assetKindOf({ contentType: type });
  if (declared !== "file" && declared !== "text") return declared; // hosts call an OBJ file text too
  const sniffed = assetKindOf({ contentType: sniffMime(bytes) });
  if (sniffed !== "file") return sniffed;
  const format = meshFormat(bytes);
  if (format && (format !== "gltf" || GLTF_PART.test(new TextDecoder().decode(bytes.subarray(0, START_BYTES))))) return "model3d";
  return declared === "text" || !bytes.includes(0) ? "text" : "file";
}

export class ResultFiles {
  #found = new Map();

  /** @param {{ network: boolean, signal: AbortSignal, runId: () => string | null }} step `runId` names the paid job in an error */
  constructor(client, step) { Object.assign(this, { client, step }); }

  /**
   * { value }: a link that anybody can open, or the file itself. { error } when the link leads nowhere.
   * `json`: the file may be a report in JSON, which is otherwise what a server says when it has no file.
   */
  async collect(link, { json = false } = {}) {
    if (typeof link !== "string" || !link) return { value: link };
    if (!this.#found.has(link)) this.#found.set(link, await this.#resolve(link, json));
    return this.#found.get(link);
  }

  async #resolve(link, json) {
    const { client, step } = this, { signal } = step, runId = step.runId();
    throwIfAborted(signal);
    try {
      const value = await client.resolveContentUrl(link, { signal, runId, json });
      // Whatever a provider calls a result, only a web link or the file itself may become an output.
      if (step.network && !/^(?:https?|data|blob):/i.test(value)) throw this.#lost("the result is not an http(s) link", link);
      return { value };
    } catch (error) {
      throwIfAborted(signal);
      return { error };
    }
  }

  #lost(message, link, props) {
    const runId = this.step.runId();
    return new NanoodleError(message + (runId == null ? "" : ` — NanoGPT job ${runId}`), { ...props, code: "download", url: absoluteLink(link, this.client.baseUrl) });
  }

  /** A link to the user's own network that a provider elsewhere returned: it must not choose what is read there. */
  #staysClosed(link) { return isLocalLink(link) && !isLocalLink(this.client.baseUrl); }

  /** The words in a file with a report: { value } or { error }. */
  async read(link) {
    const found = await this.collect(link, { json: true });
    if (found.error) return found;
    if (this.#staysClosed(found.value)) return { error: this.#lost("the report is behind a link to your own computer or network, which is not opened", link) };
    const { client, step: { signal } } = this;
    try {
      const { bytes } = isDataUrl(found.value) ? dataUrlBytes(found.value)
        : await downloadMedia(found.value, { fetch: client.fetch, signal, what: "the report", noPage: true, json: true });
      if (bytes.includes(0)) throw this.#lost("the report is not text", link);
      return { value: new TextDecoder().decode(bytes) };
    } catch (error) {
      throwIfAborted(signal);
      return { error };
    }
  }

  /**
   * The kind of a file whose link does not tell it, "" when the file cannot be read. With `open` false only a file
   * that comes with the link is looked at, and a link that anybody can open stays closed.
   */
  async kindOf(link, { json = false, open = true } = {}) {
    const { value, error } = await this.collect(link, { json });
    if (error) return "";
    if (isDataUrl(value)) {
      const { bytes, mime } = dataUrlBytes(value);
      return fileKind(bytes, mime);
    }
    const named = assetKindOf({ url: value });
    if (named !== "file" || !open || this.#staysClosed(value)) return named;
    const { client, step: { signal } } = this;
    try {
      const { bytes, response } = await downloadMedia(value, { fetch: client.fetch, signal, what: "a file of the result", noPage: true, json, enough: START_BYTES });
      return fileKind(bytes, mediaTypeOf(response));
    } catch (cause) {
      throwIfAborted(signal);
      // A browser does not tell a host that is gone from one that keeps pages out. There the link is handed on.
      if (cause.status || isNode()) this.#found.set(link, { error: this.#lost(cause.message, link, { status: cause.status, cause }) });
      return "";
    }
  }

  /** The file behind a link as a data: URL, or null when it cannot be read here. */
  async open(link) {
    const { value, error } = await this.collect(link);
    if (error || isDataUrl(value)) return error ? null : value;
    if (this.#staysClosed(value)) return null;
    const { client, step: { signal } } = this;
    try { return await client.fetchMediaDataUrl(value, { signal }); }
    catch {
      throwIfAborted(signal);
      return null;
    }
  }

  /** What could not be collected. */
  errors() { return [...this.#found.values()].flatMap(({ error }) => error ?? []); }
}
