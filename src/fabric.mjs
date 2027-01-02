/** A Fabric row without version terms keeps the common video settings. */
export function fabricVersions(type, row) {
  if (type !== "lipsync" || row?.id !== "veed-fabric-1.0") return;
  const versions = row.pricing?.versions;
  if (versions && typeof versions === "object" && !Array.isArray(versions) && Object.keys(versions).length) return versions;
}

/** Undefined for a common row, null for an unknown selection, otherwise the chosen version's price table. */
export function fabricVersion(type, row, opts) {
  const versions = fabricVersions(type, row);
  if (!versions) return;
  const key = Object.hasOwn(opts ?? {}, "version") ? opts.version
    : row.pricing.default_version ?? row.supported_parameters?.parameters?.version?.default ?? "1.0";
  return typeof key === "string" && Object.hasOwn(versions, key) ? versions[key] : null;
}

/** With a pending selector only a recording too long for every version can be refused. */
export function fabricLimit(type, row, opts, versionKnown) {
  const versions = fabricVersions(type, row);
  if (!versions) return;
  const choices = versionKnown ? [fabricVersion(type, row, opts)] : Object.values(versions);
  let maximum = 0;
  for (const choice of choices) {
    const limit = choice?.maximum_duration;
    if (!Number.isFinite(limit) || limit <= 0) return null;
    maximum = Math.max(maximum, limit);
  }
  return maximum;
}

export function fabricProblem(version, resolution) {
  if (!version) return "Choose a listed Fabric version.";
  const rates = version.per_second_by_resolution;
  if (resolution != null && rates && Object.keys(rates).length &&
      (typeof resolution !== "string" || !Object.hasOwn(rates, resolution))) {
    return "Choose a resolution supported by this Fabric version.";
  }
}
