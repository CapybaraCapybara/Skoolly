/** Copies a link; when the browser blocks the clipboard (permission, plain http) shows it to copy by hand and returns false */
export async function copyLink(url: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(url);
    return true;
  } catch {
    window.prompt("คัดลอกลิงก์นี้", url);
    return false;
  }
}

/** Saves an image; a phone gets its share sheet instead, where saving to photos and chat apps are */
export async function saveImage(image: Blob, fileName: string): Promise<void> {
  const file = new File([image], fileName, { type: image.type });
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (e) {
      if ((e as Error).name === "AbortError") return; // closed by the user
      // anything else (sharing not allowed here, or the tap was too long ago): download it
    }
  }
  const url = URL.createObjectURL(image);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
