"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Camera, FileText, Loader2, Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES } from "@/lib/attachments";

export type PickedFile = { id: string; file: File; preview: string | null };

const MAX_SIDE = 2000; // photos are shrunk to at most this many pixels on the long side
const PHOTO_TARGET = 1.2 * 1024 * 1024;
const mb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/**
 * Re-saves a photo as a smaller JPG. This keeps uploads quick, turns iPhone
 * HEIC photos into something every browser can show, and drops hidden photo
 * details such as the location it was taken.
 */
async function shrinkPhoto(file: Blob, name: string): Promise<File> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error(`Couldn't read "${name}". Try a JPG or PNG photo.`);
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(`Couldn't read "${name}". Try another photo.`);
  ctx.fillStyle = "#fff"; // see-through parts become white, not black
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  let blob: Blob | null = null;
  for (const q of [0.85, 0.75, 0.6, 0.45]) {
    blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", q));
    if (blob && blob.size <= PHOTO_TARGET) break;
  }
  if (!blob) throw new Error(`Couldn't read "${name}". Try another photo.`);
  const base = name.replace(/\.[^.]*$/, "").slice(0, 80) || "photo";
  return new File([blob], `${base}.jpg`, { type: "image/jpeg" });
}

const isPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
const isImage = (f: File) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif|gif|bmp)$/i.test(f.name);

/** photos (from the device or the camera) and PDFs for a new query */
export function AttachmentPicker({
  files,
  onChange,
  onBusyChange,
  disabled,
}: {
  files: PickedFile[];
  onChange: (next: PickedFile[] | ((prev: PickedFile[]) => PickedFile[])) => void;
  onBusyChange?: (busy: boolean) => void;
  disabled?: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  // phones and tablets open their own camera app; laptops use the camera here
  const [phone, setPhone] = useState(false);
  useEffect(() => setPhone(window.matchMedia("(pointer: coarse)").matches), []);
  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);

  // free the previews when they're no longer shown
  const previews = useRef(new Set<string>());
  useEffect(() => {
    const now = new Set(files.map((f) => f.preview).filter((p): p is string => !!p));
    for (const p of previews.current) if (!now.has(p)) URL.revokeObjectURL(p);
    previews.current = now;
  }, [files]);
  useEffect(() => () => previews.current.forEach((p) => URL.revokeObjectURL(p)), []);

  const used = files.reduce((s, f) => s + f.file.size, 0);

  async function add(list: File[]) {
    if (list.length === 0 || busy) return;
    const room = MAX_ATTACHMENTS - files.length;
    if (room <= 0) {
      toast.error(`You can attach up to ${MAX_ATTACHMENTS} files.`, { id: "attach" });
      return;
    }
    if (list.length > room) toast.info(`Only the first ${room} will be attached (up to ${MAX_ATTACHMENTS}).`, { id: "attach-room" });
    setBusy(true);
    const added: PickedFile[] = [];
    let total = used;
    try {
      for (const raw of list.slice(0, room)) {
        let file: File;
        if (isPdf(raw)) {
          file = raw.type === "application/pdf" ? raw : new File([raw], raw.name, { type: "application/pdf" });
        } else if (isImage(raw)) {
          file = await shrinkPhoto(raw, raw.name);
        } else {
          toast.error(`"${raw.name}" can't be attached. Only photos and PDF files can.`, { id: "attach" });
          continue;
        }
        if (total + file.size > MAX_ATTACHMENT_BYTES) {
          toast.error(`"${raw.name}" is too large. All files together must be under ${mb(MAX_ATTACHMENT_BYTES)}.`, { id: "attach" });
          continue;
        }
        total += file.size;
        added.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          file,
          preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
        });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't add that file.", { id: "attach" });
    } finally {
      setBusy(false);
    }
    if (added.length) onChange((prev) => [...prev, ...added].slice(0, MAX_ATTACHMENTS));
  }

  function takePhoto() {
    if (phone) cameraRef.current?.click();
    else if (typeof navigator.mediaDevices?.getUserMedia === "function") setCameraOpen(true);
    else toast.error("This browser can't use the camera. Take the photo on your device and add it instead.", { id: "attach" });
  }

  const full = files.length >= MAX_ATTACHMENTS;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={disabled || busy || full}>
          <Paperclip className="mr-1 h-3.5 w-3.5" /> Add photo or PDF
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={takePhoto} disabled={disabled || busy || full}>
          <Camera className="mr-1 h-3.5 w-3.5" /> Take a photo
        </Button>
        {busy && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" aria-live="polite">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Preparing…
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Optional. Up to {MAX_ATTACHMENTS} photos or PDFs, {mb(MAX_ATTACHMENT_BYTES)} in total. Only you and your TA can see them.
      </p>
      <input
        ref={fileRef}
        type="file"
        multiple
        accept="image/*,.heic,.heif,application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          const list = Array.from(e.target.files || []);
          e.target.value = ""; // so the same file can be picked again
          add(list);
        }}
      />
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const list = Array.from(e.target.files || []);
          e.target.value = "";
          add(list);
        }}
      />

      {files.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {files.map((f) => (
            <li key={f.id} className="relative flex w-28 flex-col overflow-hidden rounded-md border bg-muted/30">
              {f.preview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={f.preview} alt="" className="h-20 w-full object-cover" />
              ) : (
                <div className="flex h-20 items-center justify-center text-muted-foreground">
                  <FileText className="h-8 w-8" aria-hidden="true" />
                </div>
              )}
              <div className="px-1.5 py-1">
                <p className="truncate text-[11px]" title={f.file.name}>
                  {f.file.name}
                </p>
                <p className="text-[10px] text-muted-foreground">{mb(f.file.size)}</p>
              </div>
              <button
                type="button"
                onClick={() => onChange((prev) => prev.filter((x) => x.id !== f.id))}
                disabled={disabled}
                aria-label={`Remove ${f.file.name}`}
                className="absolute right-1 top-1 rounded-full bg-background/90 p-1 shadow hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <CameraDialog
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onShot={(file) => {
          setCameraOpen(false);
          add([file]);
        }}
      />
    </div>
  );
}

/** a laptop's camera: live view and a button to take the photo */
function CameraDialog({ open, onClose, onShot }: { open: boolean; onClose: () => void; onShot: (f: File) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [state, setState] = useState<"starting" | "ready" | "error">("starting");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setState("starting");
    setError("");
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
        setState("ready");
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const name = err instanceof DOMException ? err.name : "";
        setError(
          name === "NotAllowedError" || name === "SecurityError"
            ? "Camera access is blocked. Allow the camera for this site in your browser settings, or add a photo from your device instead."
            : name === "NotFoundError" || name === "OverconstrainedError"
              ? "No camera was found. Add a photo from your device instead."
              : name === "NotReadableError"
                ? "The camera is being used by another app. Close it and try again."
                : "Couldn't start the camera. Add a photo from your device instead."
        );
        setState("error");
      });
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [open]);

  const shooting = useRef(false);
  function shoot() {
    const v = videoRef.current;
    if (!v || state !== "ready" || !v.videoWidth || shooting.current) return;
    shooting.current = true;
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext("2d")?.drawImage(v, 0, 0);
    canvas.toBlob(
      (blob) => {
        shooting.current = false;
        if (!blob) {
          setError("Couldn't take the photo. Please try again.");
          return;
        }
        const d = new Date();
        onShot(new File([blob], `photo-${d.getHours()}${String(d.getMinutes()).padStart(2, "0")}.jpg`, { type: "image/jpeg" }));
      },
      "image/jpeg",
      0.9
    );
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Take a photo</DialogTitle>
          <DialogDescription>Point the camera at your paper or screen, then press Take photo.</DialogDescription>
        </DialogHeader>
        {state === "error" ? (
          <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>
        ) : (
          <div className="relative overflow-hidden rounded-md bg-black">
            <video ref={videoRef} playsInline muted className="aspect-video w-full object-contain" />
            {state === "starting" && (
              <div className="absolute inset-0 flex items-center justify-center text-sm text-white/80">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Starting the camera…
              </div>
            )}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {state === "error" ? "Close" : "Cancel"}
          </Button>
          {state !== "error" && (
            <Button type="button" onClick={shoot} disabled={state !== "ready"}>
              <Camera className="mr-1 h-4 w-4" /> Take photo
            </Button>
          )}
        </div>
        {error && state !== "error" && <p className="text-xs text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
