import { cn } from "@/lib/utils";

/** Turning ring in the color of the text, for a button whose action is in progress. */
export function Spinner({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      className={cn("mr-2 inline-block size-[1.1em] shrink-0 animate-spin align-[-0.15em]", className)}
    >
      <circle cx="12" cy="12" r="9" className="opacity-30" />
      <path d="M21 12a9 9 0 0 0-9-9" />
    </svg>
  );
}
