import { useEffect, useEffectEvent, useRef, useState, type DragEvent, type ReactNode } from "react";
import { dragHasFiles, isTextPaste, pickImageFile } from "@/lib/image-drop";
import { cn } from "@/lib/utils";

interface ImageDropzoneProps {
  /** Accessible name, e.g. "Foto del producto". */
  label: string;
  /** Shown over the zone while a file is dragged on it. */
  dropText: string;
  /** An upload is running: new files are ignored. */
  busy: boolean;
  /**
   * "page": an image pasted anywhere on the page lands here (only one such zone per page).
   * "zone": only while the focus is inside; clicking the zone focuses it.
   */
  paste: "page" | "zone";
  onFile: (file: File) => void;
  className?: string;
  children: ReactNode;
}

/**
 * Box around an image control that also takes a dropped or pasted image. Inside a disabled fieldset
 * (read-only members) it does nothing, and touch devices do not see the box.
 */
export function ImageDropzone({ label, dropText, busy, paste, onFile, className, children }: ImageDropzoneProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);

  const isReadOnly = () => Boolean(ref.current?.closest("fieldset:disabled"));

  const handlePaste = useEffectEvent((event: ClipboardEvent) => {
    const zone = ref.current;
    if (!zone || !event.clipboardData || event.defaultPrevented || isReadOnly()) return;
    // A modal makes the page behind it inert, and this zone with it.
    if (document.querySelector("dialog:modal")) return;
    if (paste === "zone" && !zone.contains(document.activeElement)) return;
    const inTextField = event.target instanceof Element && Boolean(event.target.closest("input, textarea"));
    if (isTextPaste(event.clipboardData.types, inTextField)) return;
    const file = pickImageFile(event.clipboardData.files);
    if (!file) return;
    event.preventDefault();
    if (!busy) onFile(file);
  });

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => handlePaste(event);
    // A file dropped outside the zone would make the browser open it and lose the form.
    const blockFileDrop = (event: globalThis.DragEvent) => {
      if (event.defaultPrevented || !dragHasFiles(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
    };
    document.addEventListener("paste", onPaste);
    document.addEventListener("dragover", blockFileDrop);
    document.addEventListener("drop", blockFileDrop);
    return () => {
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("dragover", blockFileDrop);
      document.removeEventListener("drop", blockFileDrop);
    };
  }, []);

  function onDragOver(event: DragEvent<HTMLDivElement>) {
    if (busy || !dragHasFiles(event.dataTransfer) || isReadOnly()) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setOver(true);
  }

  function onDragLeave(event: DragEvent<HTMLDivElement>) {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setOver(false);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    setOver(false);
    if (busy || !dragHasFiles(event.dataTransfer) || isReadOnly()) return;
    event.preventDefault();
    const file = pickImageFile(event.dataTransfer.files);
    if (file) onFile(file);
  }

  return (
    <div
      ref={ref}
      role="group"
      aria-label={label}
      tabIndex={paste === "zone" ? -1 : undefined}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn(
        "relative rounded-lg outline-none pointer-fine:not-in-disabled:border pointer-fine:not-in-disabled:border-dashed pointer-fine:not-in-disabled:border-line-strong pointer-fine:not-in-disabled:p-4",
        paste === "zone" && "pointer-fine:not-in-disabled:focus-within:border-primary! pointer-fine:not-in-disabled:focus-within:ring-2 pointer-fine:not-in-disabled:focus-within:ring-primary/20",
        className,
      )}
    >
      {children}
      {over && (
        <div className="pointer-events-none absolute -inset-px flex items-center justify-center rounded-lg border-2 border-primary bg-primary-soft p-4 text-center text-sm font-bold text-primary">
          {dropText}
        </div>
      )}
    </div>
  );
}

/** How to drop or paste, only where there is a mouse and the member can edit. */
export function ImageDropHint({ children }: { children: ReactNode }) {
  return <p className="m-0 hidden text-[13px] leading-[1.4] text-ink pointer-fine:not-in-disabled:block">{children}</p>;
}
