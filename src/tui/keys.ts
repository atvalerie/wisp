import { graphemes } from "./text.ts";

export type Key = { name: string; ctrl: boolean; alt: boolean; shift: boolean; super: boolean; text?: string };

export type Input =
  | { type: "key"; key: Key }
  | { type: "paste"; text: string }
  | {
      type: "mouse";
      button: "left" | "middle" | "right" | "wheelUp" | "wheelDown";
      release: boolean;
      x: number;
      y: number;
    }
  /** The pointer moved with a button held: a drag. */
  | { type: "drag"; x: number; y: number }
  | { type: "keyboardFlags"; flags: number }
  | { type: "deviceAttributes" }
  | { type: "graphics"; reply: string }
  | { type: "cellSize"; width: number; height: number };

const TILDE: Record<string, string> = {
  "1": "home",
  "2": "insert",
  "3": "delete",
  "4": "end",
  "5": "pageup",
  "6": "pagedown",
  "7": "home",
  "8": "end",
  "11": "f1",
  "12": "f2",
  "13": "f3",
  "14": "f4",
  "15": "f5",
  "17": "f6",
  "18": "f7",
  "19": "f8",
  "20": "f9",
  "21": "f10",
  "23": "f11",
  "24": "f12",
};
const LETTER: Record<string, string> = {
  A: "up",
  B: "down",
  C: "right",
  D: "left",
  H: "home",
  F: "end",
  P: "f1",
  Q: "f2",
  R: "f3",
  S: "f4",
};
const CODE: Record<number, string> = {
  9: "tab",
  13: "enter",
  27: "escape",
  32: "space",
  127: "backspace",
  57414: "enter",
  57399: "0",
};

export function key(name: string, mods: Partial<Omit<Key, "name">> = {}): Key {
  return { name, ctrl: false, alt: false, shift: false, super: false, ...mods };
}

/** The key a chord as `chord` writes it names: what a click on a key's hint presses. */
export function chordKey(text: string): Key {
  const parts = text.split("+");
  const name = parts.pop() || "+";
  const has = (m: string) => parts.includes(m);
  const k = key(name, { ctrl: has("ctrl"), alt: has("alt"), shift: has("shift"), super: has("super") });
  return [...name].length === 1 && !k.ctrl && !k.alt && !k.super ? { ...k, text: name } : k;
}

/** `ctrl+alt+shift+super+name`, the form `[keys]` uses. */
export function chord(k: Key): string {
  return `${k.ctrl ? "ctrl+" : ""}${k.alt ? "alt+" : ""}${k.shift ? "shift+" : ""}${k.super ? "super+" : ""}${k.name}`;
}

/** Normalises a chord as written in settings, or returns undefined when it names no key. */
export function parseChord(text: string): string | undefined {
  const parts = text.trim().split("+");
  if (parts.at(-1) === "" && parts.length > 1) parts.splice(-2, 2, "+");
  const name = parts.pop()!;
  const mods = new Set(
    parts.map((p) =>
      p
        .toLowerCase()
        .replace(/^(control|ctl)$/, "ctrl")
        .replace(/^(meta|option)$/, "alt"),
    ),
  );
  for (const m of mods) {
    if (!["ctrl", "alt", "shift", "super"].includes(m)) return undefined;
  }
  const lower = name.toLowerCase();
  const known = [
    "enter",
    "escape",
    "tab",
    "backspace",
    "delete",
    "insert",
    "up",
    "down",
    "left",
    "right",
    "home",
    "end",
    "pageup",
    "pagedown",
    "space",
  ];
  let normal = lower;
  if (lower === "esc") normal = "escape";
  else if (lower === "return") normal = "enter";
  const single = graphemes(name).length === 1;
  if (!known.includes(normal) && !/^f([1-9]|1[0-2])$/.test(normal) && !single) return undefined;
  let named = normal;
  if (single) named = mods.size ? lower : name;
  const k = key(named, {
    ctrl: mods.has("ctrl"),
    alt: mods.has("alt"),
    shift: mods.has("shift"),
    super: mods.has("super"),
  });
  return chord(k);
}

function mods(param: string | undefined): Omit<Key, "name"> {
  const m = Math.max(0, (Number(param?.split(":")[0] ?? 1) || 1) - 1);
  return { shift: !!(m & 1), alt: !!(m & 2), ctrl: !!(m & 4), super: !!(m & 8) };
}

/** Splits terminal input into keys, pastes, mouse events and replies. `rest` is an unfinished sequence. */
export function decode(data: string, final = false): { inputs: Input[]; rest: string } {
  const inputs: Input[] = [];
  let i = 0;
  const push = (k: Key) => inputs.push({ type: "key", key: k });
  while (i < data.length) {
    const c = data[i]!;
    if (c === "\x1b") {
      if (data.startsWith("\x1b[200~", i)) {
        const end = data.indexOf("\x1b[201~", i + 6);
        if (end === -1) {
          if (!final) return { inputs, rest: data.slice(i) };
          inputs.push({ type: "paste", text: normalize(data.slice(i + 6)) });
          return { inputs, rest: "" };
        }
        inputs.push({ type: "paste", text: normalize(data.slice(i + 6, end)) });
        i = end + 6;
        continue;
      }
      const next = data[i + 1];
      if (next === undefined) {
        if (!final) return { inputs, rest: data.slice(i) };
        push(key("escape"));
        i++;
        continue;
      }
      if (next === "[") {
        const m = /^\x1b\[([\x30-\x3f]*)([\x20-\x2f]*)([\x40-\x7e])/.exec(data.slice(i, i + 64));
        if (!m) {
          if (!final && data.length - i < 64) return { inputs, rest: data.slice(i) };
          push(key("[", { alt: true }));
          i += 2;
          continue;
        }
        csi(m[1]!, m[3]!, inputs);
        i += m[0].length;
        continue;
      }
      if (next === "O") {
        const f = data[i + 2];
        if (f === undefined && !final) return { inputs, rest: data.slice(i) };
        if (f && LETTER[f]) {
          push(key(LETTER[f]!));
          i += 3;
          continue;
        }
        push(key("O", { alt: true }));
        i += 2;
        continue;
      }
      if (next === "_") {
        const end = data.indexOf("\x1b\\", i);
        if (end === -1) {
          if (!final) return { inputs, rest: data.slice(i) };
          i = data.length;
          continue;
        }
        const body = data.slice(i + 2, end);
        if (body.startsWith("G")) inputs.push({ type: "graphics", reply: body.slice(1) });
        i = end + 2;
        continue;
      }
      if (next === "\x1b") {
        push(key("escape"));
        i++;
        continue;
      }
      const k = legacy(data.slice(i + 1));
      if (k) {
        push({ ...k.key, alt: true, text: undefined });
        i += 1 + k.length;
      } else {
        push(key("escape"));
        i++;
      }
      continue;
    }
    const k = legacy(data.slice(i));
    if (!k) break;
    push(k.key);
    i += k.length;
  }
  return { inputs, rest: "" };
}

function legacy(data: string): { key: Key; length: number } | undefined {
  const c = data[0];
  if (c === undefined) return undefined;
  const code = c.charCodeAt(0);
  if (c === "\r") return { key: key("enter"), length: 1 };
  if (c === "\t") return { key: key("tab"), length: 1 };
  if (c === "\x7f") return { key: key("backspace"), length: 1 };
  if (c === "\x08") return { key: key("backspace", { ctrl: true }), length: 1 };
  if (c === "\x00") return { key: key("space", { ctrl: true }), length: 1 };
  if (code < 0x1b) return { key: key(String.fromCharCode(code + 96), { ctrl: true }), length: 1 };
  if (code < 0x20) return { key: key(String.fromCharCode(code + 64), { ctrl: true }), length: 1 };
  const g = graphemes(data.slice(0, 16))[0]!;
  return { key: key(g === " " ? "space" : g, { text: g }), length: g.length };
}

const BUTTONS: Record<number, Extract<Input, { type: "mouse" }>["button"]> = {
  0: "left",
  1: "middle",
  2: "right",
  64: "wheelUp",
  65: "wheelDown",
};

function csi(params: string, final: string, inputs: Input[]) {
  const push = (name: string, p?: string, text?: string) =>
    inputs.push({ type: "key", key: { name, ...mods(p), ...(text ? { text } : {}) } });
  if (params.startsWith("?")) {
    if (final === "u") inputs.push({ type: "keyboardFlags", flags: Number(params.slice(1)) || 0 });
    if (final === "c") inputs.push({ type: "deviceAttributes" });
    return;
  }
  if (params.startsWith("<") && (final === "M" || final === "m")) {
    const [b = 0, x = 1, y = 1] = params.slice(1).split(";").map(Number);
    const base = b & ~(4 | 8 | 16 | 32);
    const button = BUTTONS[base];
    if (button && !(b & 32)) inputs.push({ type: "mouse", button, release: final === "m", x: x - 1, y: y - 1 });
    else if (button === "left") inputs.push({ type: "drag", x: x - 1, y: y - 1 });
    return;
  }
  const parts = params.split(";");
  if (final === "t" && parts[0] === "6") {
    inputs.push({ type: "cellSize", height: Number(parts[1]), width: Number(parts[2]) });
    return;
  }
  if (final === "u") {
    const code = Number(parts[0]!.split(":")[0]);
    const m = mods(parts[1]);
    if (parts[1]?.split(":")[1] === "3") return;
    const name = CODE[code] ?? (code >= 57344 && code <= 63743 ? undefined : String.fromCodePoint(code));
    if (!name) return;
    const plain = !m.ctrl && !m.alt && !m.super;
    if (plain && name.length === 1 && !CODE[code]) {
      const text = m.shift ? name.toUpperCase() : name;
      return push(text, undefined, text);
    }
    if (plain && name === "space") return push("space", m.shift ? "2" : undefined, " ");
    return push(name, parts[1]);
  }
  if (final === "~") {
    const name = TILDE[parts[0]!];
    if (name) push(name, parts[1]);
    return;
  }
  if (final === "Z") return push("tab", "2");
  if (LETTER[final]) push(LETTER[final]!, parts[1]);
}

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * Reads terminal input chunk by chunk. An unfinished escape sequence waits for `flush` (a lone
 * ESC). A paste waits for its end marker however long that takes, so a slow paste never turns
 * into keystrokes. Past `cap` characters the paste so far is passed on and the rest still counts.
 */
export function reader(cap = 32 << 20) {
  let rest = "";
  let pasting = false;
  return {
    feed(chunk: string): Input[] {
      const out: Input[] = [];
      let data = rest + chunk;
      rest = "";
      while (data) {
        if (pasting) {
          const end = data.indexOf(PASTE_END);
          if (end === -1) {
            const hold = Math.min(data.length, PASTE_END.length - 1);
            if (data.length > cap) {
              out.push({ type: "paste", text: normalize(data.slice(0, data.length - hold)) });
              rest = data.slice(data.length - hold);
            } else {
              rest = data;
            }
            return out;
          }
          out.push({ type: "paste", text: normalize(data.slice(0, end)) });
          pasting = false;
          data = data.slice(end + PASTE_END.length);
          continue;
        }
        const decoded = decode(data);
        out.push(...decoded.inputs);
        if (decoded.rest.startsWith(PASTE_START)) {
          pasting = true;
          data = decoded.rest.slice(PASTE_START.length);
          continue;
        }
        rest = decoded.rest;
        break;
      }
      return out;
    },
    /** True when a lone ESC or a cut sequence is waiting: the caller flushes it after a pause. */
    waiting: () => !pasting && rest !== "",
    flush(): Input[] {
      if (pasting || !rest) return [];
      const { inputs } = decode(rest, true);
      rest = "";
      return inputs;
    },
  };
}

function normalize(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}
