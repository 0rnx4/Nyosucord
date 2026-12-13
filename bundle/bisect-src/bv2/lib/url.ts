export interface UrlParts {
  protocol: string;
  hostname: string;
  pathname: string;
  username: string;
  password: string;
  relative: boolean;
}

/**
 * Parse a URL without assuming a WHATWG URL implementation exists in the
 * host runtime. Returns null for input that is neither an absolute
 * scheme:// URL nor a path.
 */
export function parseUrlParts(raw: string): UrlParts | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  const UrlCtor = (globalThis as { URL?: typeof URL }).URL;
  if (typeof UrlCtor === "function") {
    try {
      const parsed = new UrlCtor(raw);
      return {
        protocol: parsed.protocol.toLowerCase(),
        hostname: parsed.hostname.toLowerCase(),
        pathname: parsed.pathname,
        username: parsed.username,
        password: parsed.password,
        relative: false
      };
    } catch {
      try {
        const parsed = new UrlCtor(raw, "https://discord.com");
        return {
          protocol: parsed.protocol.toLowerCase(),
          hostname: parsed.hostname.toLowerCase(),
          pathname: parsed.pathname,
          username: "",
          password: "",
          relative: true
        };
      } catch {
        return null;
      }
    }
  }
  const absolute = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/.exec(raw);
  if (absolute) {
    let authority = absolute[2]!;
    let username = "";
    let password = "";
    const at = authority.lastIndexOf("@");
    if (at >= 0) {
      const credentials = authority.slice(0, at);
      authority = authority.slice(at + 1);
      const colon = credentials.indexOf(":");
      username = colon >= 0 ? credentials.slice(0, colon) : credentials;
      password = colon >= 0 ? credentials.slice(colon + 1) : "";
    }
    const hostname = authority.split(":")[0]!.toLowerCase();
    return {
      protocol: `${absolute[1]!.toLowerCase()}:`,
      hostname,
      pathname: absolute[3] || "/",
      username,
      password,
      relative: false
    };
  }
  if (raw.startsWith("/")) {
    return {
      protocol: "https:",
      hostname: "discord.com",
      pathname: raw.split(/[?#]/)[0]!,
      username: "",
      password: "",
      relative: true
    };
  }
  return null;
}

export function utf8ByteLength(text: string): number {
  const Encoder = (globalThis as { TextEncoder?: typeof TextEncoder }).TextEncoder;
  if (typeof Encoder === "function") {
    try {
      return new Encoder().encode(text).byteLength;
    } catch {
    }
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

export function decodeUtf8(bytes: Uint8Array): string {
  const Decoder = (globalThis as { TextDecoder?: typeof TextDecoder }).TextDecoder;
  if (typeof Decoder === "function") {
    try {
      return new Decoder().decode(bytes);
    } catch {
    }
  }
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const first = bytes[i]!;
    let codePoint: number;
    let length: number;
    if (first < 0x80) {
      codePoint = first;
      length = 1;
    } else if ((first & 0xe0) === 0xc0) {
      codePoint = first & 0x1f;
      length = 2;
    } else if ((first & 0xf0) === 0xe0) {
      codePoint = first & 0x0f;
      length = 3;
    } else if ((first & 0xf8) === 0xf0) {
      codePoint = first & 0x07;
      length = 4;
    } else {
      out += "�";
      i++;
      continue;
    }
    if (i + length > bytes.length) {
      out += "�";
      break;
    }
    let valid = true;
    for (let j = 1; j < length; j++) {
      const next = bytes[i + j]!;
      if ((next & 0xc0) !== 0x80) {
        valid = false;
        break;
      }
      codePoint = (codePoint << 6) | (next & 0x3f);
    }
    if (!valid) {
      out += "�";
      i++;
      continue;
    }
    out += String.fromCodePoint(codePoint);
    i += length;
  }
  return out;
}
