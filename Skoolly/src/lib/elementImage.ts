/**
 * lib/elementImage.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Turns a part of the page into a PNG with the browser's own renderer: the element is copied into an SVG
 * <foreignObject> together with the page's CSS and fonts, and the SVG is drawn on a canvas.
 * An SVG image can't load anything from outside, so the fonts are put inside it as data URLs.
 */

/** The desktop layout, whatever screen the reader is on: media queries follow the image's width */
const WIDTH = 1280;
/** iPhones refuse a canvas over 16.7 million pixels */
const MAX_PIXELS = 16_000_000;

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** The Google Fonts stylesheet with its Thai and Latin files inlined; "" when it can't be fetched (system fonts then) */
async function inlineFonts(href: string): Promise<string> {
  try {
    const css = await (await fetch(href)).text();
    const faces = [...css.matchAll(/\/\* ([\w-]+) \*\/\s*(@font-face \{[^}]+\})/g)]
      .filter(([, subset, face]) => /^(thai|latin)$/.test(subset) && /font-style: normal/.test(face) && !/font-weight: 300/.test(face))
      .map(([, , face]) => face);
    return (
      await Promise.all(
        faces.map(async (face) => {
          const url = face.match(/url\(([^)]+)\)/)?.[1];
          if (!url) return "";
          return face.replace(url, await toDataUrl(await (await fetch(url)).blob()));
        })
      )
    ).join("\n");
  } catch {
    return "";
  }
}

async function pageCss(): Promise<string> {
  const rules = [...document.styleSheets].flatMap((sheet) => {
    try {
      return [...sheet.cssRules];
    } catch {
      return []; // another site's stylesheet
    }
  });
  const fonts = await Promise.all(rules.flatMap((r) => (r instanceof CSSImportRule ? inlineFonts(r.href) : [])));
  return [...fonts, ...rules.filter((r) => !(r instanceof CSSImportRule)).map((r) => r.cssText)].join("\n");
}

/** PNG of `source` in the desktop layout. Parts marked data-no-image are left out; a <select> becomes its chosen text. */
export async function elementToPng(source: HTMLElement, footer: string): Promise<Blob> {
  const css = await pageCss();

  const copy = source.cloneNode(true) as HTMLElement;
  const chosen = [...source.querySelectorAll("select")].map((s) => s.selectedOptions[0]?.text ?? "");
  copy.querySelectorAll("select").forEach((s, i) => {
    const text = document.createElement("span");
    text.className = "mt-1 block text-sm font-bold text-warm-charcoal";
    text.textContent = chosen[i];
    s.replaceWith(text);
  });
  copy.querySelectorAll("[data-no-image]").forEach((el) => el.remove());

  const page = document.createElement("div");
  page.className = "bg-warm-bg pb-8 font-sans leading-normal text-warm-charcoal";
  page.style.width = `${WIDTH}px`;
  const style = document.createElement("style");
  style.textContent = css;
  const note = document.createElement("p");
  note.className = "mt-2 px-6 text-xs text-warm-charcoal/60";
  note.textContent = footer;
  page.append(style, copy, note);

  // Laid out once in a hidden frame of the image's width, to learn how tall it is
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = `position:fixed;left:-9999px;top:0;width:${WIDTH}px;height:10px;border:0;visibility:hidden`;
  frame.srcdoc = "<!doctype html>";
  let height: number;
  try {
    await new Promise((resolve) => {
      frame.onload = resolve;
      document.body.append(frame);
    });
    const doc = frame.contentDocument!;
    doc.body.append(page);
    page.getBoundingClientRect(); // starts the fonts loading
    await doc.fonts.ready;
    height = Math.ceil(page.getBoundingClientRect().height);
  } finally {
    frame.remove();
  }

  // Control characters are fine in HTML text but make the SVG unreadable
  // eslint-disable-next-line no-control-regex
  const xml = new XMLSerializer().serializeToString(page).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}"><foreignObject width="100%" height="100%">${xml}</foreignObject></svg>`;
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();

  const scale = Math.min(2, Math.sqrt(MAX_PIXELS / (WIDTH * height)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(WIDTH * scale);
  canvas.height = Math.floor(height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = getComputedStyle(document.body).backgroundColor; // the last row is part transparent when the height isn't whole
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((png) => (png ? resolve(png) : reject(new Error("canvas.toBlob gave nothing"))), "image/png")
  );
}
