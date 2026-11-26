import { cn } from "@/lib/utils";

const SYMBOL =
  "M25 12H95Q98 12 98 15V100L91.67 108L85.33 100L79 108L72.67 100L66.33 108L60 100L53.67 108L47.33 100L41 108L34.67 100L28.33 108L22 100V15Q22 12 25 12ZM29.6 28A2.4 2.4 0 1 0 34.4 28A2.4 2.4 0 1 0 29.6 28ZM38.93 28A2.4 2.4 0 1 0 43.73 28A2.4 2.4 0 1 0 38.93 28ZM48.27 28A2.4 2.4 0 1 0 53.07 28A2.4 2.4 0 1 0 48.27 28ZM57.6 28A2.4 2.4 0 1 0 62.4 28A2.4 2.4 0 1 0 57.6 28ZM66.93 28A2.4 2.4 0 1 0 71.73 28A2.4 2.4 0 1 0 66.93 28ZM76.27 28A2.4 2.4 0 1 0 81.07 28A2.4 2.4 0 1 0 76.27 28ZM85.6 28A2.4 2.4 0 1 0 90.4 28A2.4 2.4 0 1 0 85.6 28ZM35.5 86V60.5A14.5 14.5 0 0 1 60 50A14.5 14.5 0 0 1 84.5 60.5V86H75.5V60.5A5.5 5.5 0 0 0 64.5 60.5V86H55.5V60.5A5.5 5.5 0 0 0 44.5 60.5V86Z";
const WORDMARK =
  "M0 60V34.5A14.5 14.5 0 0 1 24.5 24A14.5 14.5 0 0 1 49 34.5V60H40V34.5A5.5 5.5 0 0 0 29 34.5V60H20V34.5A5.5 5.5 0 0 0 9 34.5V60ZM95.99 35A20.8 20.8 0 1 0 91.73 53.37L84.84 47.58A11.8 11.8 0 0 1 64.39 43H96.38L95.99 35ZM65.11 35A11.8 11.8 0 0 1 86.49 35ZM102.6 60V35.5A15.5 15.5 0 0 1 133.6 35.5V60H124.6V35.5A6.5 6.5 0 0 0 111.6 35.5V60ZM141.6 20V44.5A15.5 15.5 0 0 0 172.6 44.5V20H163.6V44.5A6.5 6.5 0 0 1 150.6 44.5V20ZM214.11 25.29A20.8 20.8 0 1 0 214.11 54.71L207.74 48.34A11.8 11.8 0 1 1 207.74 31.66ZM221.11 20H230.11V60H221.11ZM241.11 10L250.11 6V20H257.11V28H250.11V60H241.11V28H235.11V20H241.11ZM281.91 19.2A20.8 20.8 0 1 1 281.91 60.8A20.8 20.8 0 1 1 281.91 19.2ZM281.91 28.2A11.8 11.8 0 1 0 281.91 51.8A11.8 11.8 0 1 0 281.91 28.2Z";
/** The "i" dot of the wordmark, always in Sello. */
const DOT = "M221.11 6H230.11V15H221.11Z";

/**
 * Menucito lockup (order-pad symbol + wordmark) from `brand/svg/menucito-lockup-horizontal.svg`.
 * Takes `currentColor`, so `text-primary` on light grounds and `text-bg` on Birome.
 */
export function BrandLogo({ className, label = "Menucito" }: { className?: string; label?: string }) {
  return (
    <svg viewBox="22 12 415.84 96" role="img" aria-label={label} className={cn("block h-7 w-auto", className)}>
      <path fill="currentColor" fillRule="evenodd" d={SYMBOL} />
      <g transform="translate(120 18) scale(1.05)">
        <path fill="currentColor" fillRule="evenodd" d={WORDMARK} />
        <path fill="#C9213A" d={DOT} />
      </g>
    </svg>
  );
}
