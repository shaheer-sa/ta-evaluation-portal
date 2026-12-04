/** query attachments: limits shared by the browser and the server, and server-side file checks */

export const ATTACHMENT_BUCKET = "query-attachments";
export const MAX_ATTACHMENTS = 3;
// everything is sent in one request, and the host refuses requests over ~4.5 MB
export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;
export const ATTACHMENT_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;

export type AttachmentKind = { ext: string; type: (typeof ATTACHMENT_TYPES)[number] };

/** what the file really is, from its first bytes (not its name or the type the browser claims) */
export function attachmentKind(buf: Buffer): AttachmentKind | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: "jpg", type: "image/jpeg" };
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return { ext: "png", type: "image/png" };
  if (buf.length > 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP")
    return { ext: "webp", type: "image/webp" };
  if (buf.length > 5 && buf.toString("ascii", 0, 5) === "%PDF-") return { ext: "pdf", type: "application/pdf" };
  return null;
}

/** PDFs that run code or carry other files are refused (they're never needed for a marks query) */
export function pdfLooksActive(buf: Buffer) {
  const text = buf.toString("latin1");
  return /\/(JavaScript|JS|Launch|EmbeddedFiles?|RichMedia|XFA)[\s/<[(>]/.test(text);
}

/** a file name that is safe to show and store: no folders, odd characters, or very long names */
export function safeFileName(name: string, ext: string) {
  const base = (name.split(/[\\/]/).pop() || "")
    .replace(/\.[^.]*$/, "")
    .replace(/[^\p{L}\p{N} ._()-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return `${base || "attachment"}.${ext}`;
}
