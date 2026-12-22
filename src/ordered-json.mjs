/**
 * JSON objects whose key order matters. JavaScript moves keys that look like whole numbers ("10")
 * to the front of an object, so the wanted order is kept beside it.
 */
const keyOrder = new WeakMap();

/** An object with `value` under each key, that stringifyInOrder writes in the order of `keys`. */
export function orderedObject(keys, value) {
  const object = Object.fromEntries(keys.map((key) => [key, value]));
  keyOrder.set(object, keys);
  return object;
}

/** The keys of an object, in orderedObject's order when it has one. */
export const orderedKeys = (object) => keyOrder.get(object) ?? Object.keys(object);

/** JSON.stringify for plain data, except that orderedObject's order is kept. */
export function stringifyInOrder(value) {
  if (Array.isArray(value)) return "[" + value.map((item) => stringifyInOrder(item) ?? "null").join(",") + "]";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const parts = [];
  for (const key of orderedKeys(value)) {
    const text = stringifyInOrder(value[key]);
    if (text !== undefined) parts.push(JSON.stringify(key) + ":" + text);
  }
  return "{" + parts.join(",") + "}";
}
