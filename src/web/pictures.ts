import type { Turn } from "../client/transcript.ts";
import { h } from "./dom.ts";

export const pictureEls = (turn: Pick<Turn, "images">) =>
  turn.images?.length
    ? h(
        "div",
        { class: "prompt-pictures" },
        turn.images.map((i) =>
          h(
            "button",
            {
              class: "picture",
              "data-picture": i.path,
              "aria-label": `picture${i.width && i.height ? ` ${i.width}x${i.height}` : ""}`,
            },
            h("img", { alt: "" }),
          ),
        ),
      )
    : undefined;

export function pictureStore(read: (path: string) => Promise<{ mime: string; data: string } | undefined>) {
  const urls = new Map<string, Promise<string | undefined>>();
  document.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-picture],.picture-full");
    if (!el) return;
    if (el.classList.contains("picture-full")) return el.remove();
    void urls
      .get(el.dataset.picture!)
      ?.then(
        (url) =>
          url &&
          document.body.append(
            h(
              "div",
              { class: "picture-full", role: "dialog", "aria-label": "picture" },
              h("img", { src: url, alt: "" }),
            ),
          ),
      );
  });
  return {
    load(box: HTMLElement) {
      const shown = new Set<string>();
      for (const el of box.querySelectorAll<HTMLElement>("[data-picture]")) {
        const path = el.dataset.picture!;
        shown.add(path);
        const img = el.querySelector("img")!;
        if (img.getAttribute("src")) continue;
        let url = urls.get(path);
        if (!url) {
          url = read(path).then(
            (r) => {
              if (!r) return undefined;
              const bytes = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0));
              return URL.createObjectURL(new Blob([bytes], { type: r.mime }));
            },
            () => undefined,
          );
          urls.set(path, url);
        }
        void url.then((u) => {
          if (u) img.setAttribute("src", u);
        });
      }
      for (const [path, url] of urls)
        if (!shown.has(path)) {
          urls.delete(path);
          void url.then((u) => {
            if (u) URL.revokeObjectURL(u);
          });
        }
    },
  };
}
