import type { Connection, Update } from "../client/connection.ts";
import type { Image, SessionId } from "../protocol.ts";
import { type ImageFile, imageBytes, imageFile } from "./kitty.ts";
import type { State } from "./state.ts";

/** The pictures an update brings: a tool's, or those sent with a prompt. */
export function picturesOf(update: Update): Image[] {
  if (update.type !== "event") return [];
  const e = update.event;
  if (e.type === "tool_result" || e.type === "prompt" || e.type === "prompt_queued" || e.type === "prompt_taken")
    return e.images ?? [];
  return [];
}

/** Learns each PNG's size and version so the transcript can place it. */
export function pictureFetcher(state: State, changed: () => void) {
  const known = new Map<string, Promise<ImageFile | undefined>>();
  return {
    learn(c: Connection, session: SessionId, images: Image[]) {
      for (const image of images) {
        if (image.mime !== "image/png") continue;
        if (c.welcome.local !== false) {
          const file = imageFile(image.path);
          if (file) state.graphics.files.set(image, file);
          continue;
        }
        let asked = known.get(image.path);
        if (!asked) {
          asked = c.request({ type: "read_image", session, path: image.path }).then(
            (r) => imageBytes(r.data),
            () => undefined,
          );
          known.set(image.path, asked);
          void asked.then((file) => {
            if (!file) return;
            state.graphics.fetched ??= new Map();
            state.graphics.fetched.set(image.path, file);
          });
        }
        void asked.then((file) => {
          if (!file) return;
          state.graphics.files.set(image, file);
          changed();
        });
      }
    },
    /** A new connection may be to another core: what the old one gave is not reused. */
    forget: () => known.clear(),
  };
}
