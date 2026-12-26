/**
 * Links that lead to this computer or its own network. Only the address is read: a public name that
 * points there looks like any other.
 */

export function isLoopbackHost(host) {
  const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "127.0.0.1" || h === "::1";
}

export function isPrivateIPv4(host) {
  const p = String(host || "").split(".");
  if (p.length !== 4) return false;
  if (!p.every((x) => /^\d+$/.test(x) && +x >= 0 && +x <= 255)) return false;
  const a = +p[0], b = +p[1];
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

/** Loopback, "this computer" and the range that providers and VPNs hand out: 127/8, 0/8 and 100.64/10. */
const OTHER_IPV4 = /^(?:127|0|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./;
const LOCAL_IPV6 = /^\[(?:::.*|f[cd][\da-f]{2}:.*|fe[89a-f][\da-f]:.*)\]$/;
/** A name without a dot, or with an ending that no public address has. */
const LOCAL_NAME = /^[^.:]+$|\.(?:localhost|local|lan|internal|home|corp|home\.arpa)$/;

/** Does the link lead to this computer or its own network? Nobody outside can open it. */
export function isLocalLink(url) {
  try {
    const { protocol, hostname } = new URL(String(url || "").trim());
    if (!/^https?:$/.test(protocol)) return false;
    // Dots at the end do not count, and without them "0x7f.1.." is a number that has to be read again.
    const host = new URL("http://" + hostname.replace(/\.+$/, "")).hostname;
    const mapped = /^\[::ffff:([\da-f]+):([\da-f]+)\]$/.exec(host)?.slice(1).map((part) => parseInt(part, 16));
    const ip = mapped ? mapped.flatMap((part) => [part >> 8, part & 255]).join(".") : host;
    if (/^\d+(?:\.\d+){3}$/.test(ip)) return isPrivateIPv4(ip) || OTHER_IPV4.test(ip);
    return LOCAL_IPV6.test(host) || LOCAL_NAME.test(host);
  } catch { return false; }
}
