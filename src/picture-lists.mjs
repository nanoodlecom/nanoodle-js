/**
 * All the pictures of a step at once: a wire from its output `images` brings them as a list. Which inputs take the whole
 * list. Every other input takes the first picture.
 */
import { catItem, modelId } from "./catalog.mjs";
import { EDIT_IMG_RE, IMG_PORT_RE } from "./graph.mjs";
import { inAnyOrder } from "./model3d-request.mjs";
import { IMG_INPUT_ROLES, ruleFor } from "./model-rules.mjs";

/** The steps that work with every picture that comes, and their ports for them. */
const TAKES_ALL = { edit: EDIT_IMG_RE, composite: EDIT_IMG_RE, game: EDIT_IMG_RE, draw2d: EDIT_IMG_RE, build3d: EDIT_IMG_RE, trainnet: EDIT_IMG_RE, animated: EDIT_IMG_RE, circuit: EDIT_IMG_RE, case: EDIT_IMG_RE, program: EDIT_IMG_RE, llm: IMG_PORT_RE, decide: IMG_PORT_RE };
/** The extra inputs of a video step that go out as one list. A keyframe is a single picture with its time. */
const VIDEO_LIST_RE = /^(?:ref|refvideo|refaudio|middle)\d*$/;

/**
 * Does this input take a whole list? Not where each place has a meaning of its own: a picture too many would push the
 * next one into the wrong place.
 * @param {object} step its `type`, and its `fields` as they run
 */
export function takesList(step, port, catalog) {
  if (step.type === "endpoint" || VIDEO_LIST_RE.test(port)) return true;
  if (step.type === "model3d") return EDIT_IMG_RE.test(port) && inAnyOrder(catItem(catalog, "model3d", modelId(step)));
  return !!TAKES_ALL[step.type]?.test(port) && !(step.type === "edit" && ruleFor(IMG_INPUT_ROLES, modelId(step)));
}
