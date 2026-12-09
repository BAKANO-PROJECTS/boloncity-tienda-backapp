/**
 * Hora que el cliente pide para un pedido programado ("a las 8am", "8:30", "para las 9").
 * Antes el bot programaba siempre a la hora de apertura y confirmaba «07:00» aunque el cliente dijera 8am.
 */

const MINUTES_PER_HOUR = 60;

const toMinutes = (hhmm?: string) => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
  return match ? Number(match[1]) * MINUTES_PER_HOUR + Number(match[2]) : null;
};

export const formatMinutes = (minutes: number) =>
  `${String(Math.floor(minutes / MINUTES_PER_HOUR)).padStart(2, "0")}:${String(minutes % MINUTES_PER_HOUR).padStart(2, "0")}`;

/**
 * Minutos desde medianoche de la hora pedida, o null si el mensaje no trae una hora.
 * Sin am/pm, de 1 a 6 se entiende de la tarde (el local abre a las 7): "a las 3" son las 15:00.
 */
export function parseRequestedTime(message?: string): number | null {
  const text = String(message || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
  const withMeridiem = /(?<![\d:])(\d{1,2})(?:[:.h](\d{2}))?\s*(am|pm|a\.\s?m\.?|p\.\s?m\.?|de la manana|de la tarde|de la noche)/.exec(text);
  const afterLas = /\b(?:a|para|tipo|como a)\s+las?\s+(\d{1,2})(?:[:.](\d{2}))?(\s+y\s+(?:media|cuarto))?(?![\d:])/.exec(text);
  const match = withMeridiem || afterLas;
  if (!match) return null;
  let hour = Number(match[1]);
  const fraction = afterLas && match === afterLas ? match[3] || "" : "";
  const minute = /media/.test(fraction) ? 30 : /cuarto/.test(fraction) ? 15 : Number(match[2] || 0);
  if (hour > 23 || minute > 59) return null;
  const meridiem = withMeridiem && match === withMeridiem ? match[3] : "";
  if (/^p|tarde|noche/.test(meridiem) && hour < 12) hour += 12;
  else if (/^a|manana/.test(meridiem) && hour === 12) hour = 0;
  else if (!meridiem && hour >= 1 && hour <= 6) hour += 12;
  return hour * MINUTES_PER_HOUR + minute;
}

export type RequestedSchedule =
  | { status: "ok"; at: string; time: string }
  | { status: "outside"; asked: string }
  | null;

/**
 * Ubica la hora pedida dentro del día en que el local vuelve a abrir.
 * "ok" si cae entre la apertura y el cierre; "outside" si el local no atiende a esa hora; null si no pidió hora.
 */
export function placeRequestedTime(
  requested: number | null | undefined,
  offer: { nextOpeningAt?: string; opensAt?: string; closesAt?: string }
): RequestedSchedule {
  if (requested == null || !offer.nextOpeningAt) return null;
  const opens = toMinutes(offer.opensAt);
  const closes = toMinutes(offer.closesAt);
  if (opens == null || closes == null) return null;
  if (requested < opens || requested >= closes) return { status: "outside", asked: formatMinutes(requested) };
  const at = new Date(new Date(offer.nextOpeningAt).getTime() + (requested - opens) * 60_000);
  return { status: "ok", at: at.toISOString(), time: formatMinutes(requested) };
}
