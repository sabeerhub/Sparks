/**
 * components/chat/fileDownload.ts
 *
 * The one way a file is saved in Sparks: fetch the already-signed
 * URL, turn it into a blob, and trigger a real browser download.
 * The signed URL is never opened in a tab and never shown to the
 * user — tapping a file used to open a raw Supabase URL in a new
 * tab, which is exactly what Mustapha complained about. Returns
 * true when the download started, false when it could not.
 */
export async function downloadSignedFile(
  url: string,
  fileName: string
): Promise<boolean> {
  try {
    const res = await fetch(url);
    if (!res.ok) return false;
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = fileName || "file";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);
    return true;
  } catch {
    return false;
  }
}
