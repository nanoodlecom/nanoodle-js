const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
export const glTypes = {
  5120: [1, "getInt8", 127],
  5121: [1, "getUint8", 255],
  5122: [2, "getInt16", 32767],
  5123: [2, "getUint16", 65535],
  5125: [4, "getUint32", 4294967295],
  5126: [4, "getFloat32", 1],
};

/** Shared reader for Sprite stack and edits of a face GLB. Validates before
 * expanding interleaved or sparse data. Counts are in elements, not bytes. */
export function gltfData(json, buffers) {
  function bufferView(index) {
    const bv = json.bufferViews?.[index],
      buffer = buffers[bv?.buffer],
      start = bv?.byteOffset ?? 0;
    if (
      !buffer ||
      !Number.isSafeInteger(bv.byteLength) ||
      !Number.isSafeInteger(start) ||
      start < 0 ||
      bv.byteLength < 0 ||
      start + bv.byteLength > buffer.length
    )
      throw new Error("Invalid glTF buffer view.");
    if (bv.extensions?.EXT_meshopt_compression)
      throw new Error("Meshopt-compressed buffers are unsupported.");
    return buffer.subarray(start, start + bv.byteLength);
  }
  const cache = new Map();
  function accessor(index, shapes, count) {
    const a = json.accessors?.[index],
      spec = glTypes[a?.componentType];
    if (!spec || !shapes.includes(a.type)) throw new Error("Unsupported glTF accessor type.");
    if (!Number.isSafeInteger(a.count) || a.count < 1 || (count != null && a.count !== count))
      throw new Error("Invalid glTF accessor count.");
    if (cache.has(index)) return cache.get(index);
    const n = components[a.type],
      [size, get, max] = spec;
    function source(viewIndex, offset, stride, length, elements, bytes) {
      const buf = bufferView(viewIndex);
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(stride) ||
        stride < elements * bytes ||
        offset + (length - 1) * stride + elements * bytes > buf.length
      )
        throw new Error("Invalid glTF accessor bounds.");
      return new DataView(buf.buffer, buf.byteOffset + offset, buf.byteLength - offset);
    }
    function row(view, offset, data, output) {
      for (let c = 0; c < n; c++) {
        const v = view[get](offset + c * size, true);
        if (!Number.isFinite(v)) throw new Error("Non-finite glTF attribute.");
        data[output + c] = a.normalized ? Math.max(-1, v / max) : v;
      }
    }
    const stride = json.bufferViews?.[a.bufferView]?.byteStride ?? n * size;
    const base =
      a.bufferView == null ? null : source(a.bufferView, a.byteOffset ?? 0, stride, a.count, n, size);
    // Sparse-only accessors can expand far beyond the size of the uploaded file.
    if (!base && a.count * n > 16_777_216) throw new Error("glTF sparse accessor is too large.");
    const data = new Float64Array(n * a.count);
    if (base) for (let i = 0; i < a.count; i++) row(base, i * stride, data, i * n);
    if (a.sparse) {
      const { indices, values, count: length } = a.sparse;
      if (
        !Number.isSafeInteger(length) ||
        length < 1 ||
        length > a.count ||
        ![5121, 5123, 5125].includes(indices?.componentType) ||
        !values
      )
        throw new Error("Invalid glTF sparse accessor.");
      const [indexSize, indexGet] = glTypes[indices.componentType];
      const indicesView = source(
        indices.bufferView,
        indices.byteOffset ?? 0,
        indexSize,
        length,
        1,
        indexSize,
      );
      const valuesView = source(values.bufferView, values.byteOffset ?? 0, n * size, length, n, size);
      let previous = -1;
      for (let i = 0; i < length; i++) {
        const target = indicesView[indexGet](i * indexSize, true);
        if (target <= previous || target >= a.count) throw new Error("Invalid glTF sparse index.");
        row(valuesView, i * n * size, data, target * n);
        previous = target;
      }
    }
    const result = { data, n, count: a.count };
    cache.set(index, result);
    return result;
  }
  return { bufferView, accessor };
}
