/**
 * Maths of the landing's "Cómo funciona" (one order moving with the scroll). Pure: it turns a scroll position
 * into the CSS variables of `order-journey.css`, so the component only reads the page and writes styles.
 */

export const JOURNEY_STEPS = 6;
/** Same breakpoint as `order-journey.css`: below it the phone and the panel take turns on screen. */
const COMPACT_MAX_WIDTH = 860;

const PHONE = { width: 280, height: 500 };
const PANEL = { width: 900, height: 500, compactHeight: 390, padding: 16 };
const COLUMN_WIDTH = (PANEL.width - PANEL.padding * 2) / 5;
const CARD_SPACE = 122;
const PHONE_PANEL_GAP = 36;

export interface JourneyInput {
  width: number;
  stageHeight: number;
  /** Scroll position in steps, from 0 to `JOURNEY_STEPS`. */
  progress: number;
  /** `prefers-reduced-motion`: every step jumps to its final state. */
  reducedMotion: boolean;
}

export interface JourneyFrame {
  step: number;
  /** How many products the customer already added (0 to 3). */
  added: number;
  /** Board column (0 to 4) that counts the order, or `null` before it arrives. */
  column: number | null;
  assigned: boolean;
  paid: boolean;
  caption: "customer" | "panel" | "courier";
  /** Opacity and offset of each step's text, and how full its progress bar is. */
  texts: { opacity: number; offset: number; fill: number }[];
  /** How far each column's own cards move down to leave room for the order. */
  columnPush: number[];
  vars: Record<string, number>;
}

const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));
const smooth = (value: number) => value * value * (3 - 2 * value);
/** 0 to 1 around `at`, quick enough that two phone screens are never read one over the other. */
const appearAt = (position: number, at: number) => clamp((position - at) * 16 + 0.5);

export function journeyFrame({ width, stageHeight, progress, reducedMotion }: JourneyInput): JourneyFrame {
  const compact = width < COMPACT_MAX_WIDTH;
  const t = clamp(progress, 0, JOURNEY_STEPS);
  const step = Math.min(JOURNEY_STEPS - 1, Math.floor(t));
  const within = t - step;
  // Each step moves during its first half and then rests, so there is time to read it.
  const position = step === 0 ? 0 : reducedMotion ? step : step - 1 + smooth(clamp(within / 0.5));

  // Same box as `.wrap`, so the devices line up with the rest of the page.
  const content = Math.min(width - 40, 1120);
  const left = (width - content) / 2;
  const top = compact ? 258 : 216;
  const available = Math.max(200, stageHeight - top - 40);

  const phoneScale = Math.min(1.12, available / PHONE.height);
  const phoneWidth = PHONE.width * phoneScale;
  const panelScale = compact
    ? 0.92
    : Math.min((content - phoneWidth - PHONE_PANEL_GAP) / PANEL.width, available / PANEL.height);
  const panelWidth = compact ? content / panelScale : PANEL.width;
  const panelHeight = compact ? Math.min(PANEL.compactHeight, (available - 90) / panelScale) : PANEL.height;

  // Compact: the phone leaves to the left as the order travels and comes back as the courier's.
  const travel = clamp(position - 1);
  const back = clamp(position - 3);
  const phoneX = compact ? (width - phoneWidth) / 2 + (position < 2 ? -travel * width : (1 - back) * width) : left;
  const panelX = compact
    ? left + (position < 2 ? (1 - travel) * width : -back * width)
    : left + phoneWidth + PHONE_PANEL_GAP;
  const panelY = compact ? top : top + (PHONE.height * phoneScale - PANEL.height * panelScale) / 2;

  // Nuevos -> En preparación -> (past Listos) Enviados -> Entregados.
  const column = position <= 2 ? 0 : position <= 3 ? position - 2 : position <= 4 ? 1 + (position - 3) * 2 : position - 1;
  const visibleBoard = panelWidth - PANEL.padding * 2;
  const camera = compact
    ? -clamp(column * COLUMN_WIDTH - (visibleBoard - COLUMN_WIDTH) / 2, 0, Math.max(0, COLUMN_WIDTH * 5 - visibleBoard))
    : 0;
  const lift = position > 2 ? Math.sin(Math.PI * (position % 1)) : 0;

  const fromX = compact ? width / 2 : left + phoneWidth / 2;
  const fromY = top + (PHONE.height / 2) * phoneScale;
  const toX = (compact ? left : panelX) + (PANEL.padding + COLUMN_WIDTH / 2) * panelScale;
  const toY = panelY + 200 * panelScale;

  const arrived = position > 1.8;
  return {
    step,
    added: reducedMotion || step > 0 ? 3 : within < 0.2 ? 0 : within < 0.42 ? 1 : within < 0.62 ? 2 : 3,
    column: arrived ? Math.round(column) : null,
    assigned: position > 3.5,
    paid: position > 4.6,
    caption: position > 3.5 ? "courier" : compact && position > 1.5 ? "panel" : "customer",
    texts: Array.from({ length: JOURNEY_STEPS }, (_, index) => ({
      opacity: clamp(1 - Math.abs(position - index) * 2.2),
      offset: (index - position) * 30,
      fill: clamp(t - index),
    })),
    columnPush: Array.from({ length: 5 }, (_, index) => clamp(1 - Math.abs(column - index)) * CARD_SPACE * travel),
    vars: {
      "phone-x": phoneX,
      "phone-y": top,
      "phone-scale": phoneScale,
      "panel-x": panelX,
      "panel-y": panelY,
      "panel-scale": panelScale,
      "panel-w": panelWidth,
      "panel-h": panelHeight,
      camera,
      "card-x": column * COLUMN_WIDTH,
      "card-o": clamp((position - 1.85) * 7),
      lift,
      "sent-o": appearAt(position, 0.5),
      // On small screens the notice is a bubble under the panel: the phone is out of sight then.
      "chat-o": compact ? 0 : appearAt(position, 2.5),
      "courier-o": appearAt(position, compact ? 2.5 : 3.5),
      "done-o": appearAt(position, 4.6),
      "stamp-scale": 1.6 - clamp((position - 4.6) / 0.4) * 0.6,
      "bubble-o": compact ? clamp(Math.min((position - 2.8) * 6, (3.25 - position) * 6)) : 0,
      "bubble-y": panelY + panelHeight * panelScale + 12,
      "ticket-o": clamp(Math.min(travel * 8, (0.97 - travel) * 8)),
      "ticket-x": fromX + (toX - fromX) * travel,
      "ticket-y": fromY + (toY - fromY) * travel - 70 * Math.sin(Math.PI * travel),
      "ticket-turn": -8 + travel * 8,
    },
  };
}
