import axios from "axios";
import { env } from "../config/env";
import { normalizePhone } from "../utils/phone";

const PICKER_API = env.PICKER_API_BASE_URL.replace(/\/+$/, "");

export interface PreCheckoutInput {
  branchKey: string;
  latitude: number;
  longitude: number;
  /** Obligatorio segun la doc de Picker; se omitia y la cotizacion viajaba incompleta. */
  paymentMethod?: "CARD" | "CASH";
}

/**
 * Respuesta real de `preCheckout` segun la doc de Picker (Theneo, 2026-09).
 *
 * `covered` y `message` NO estan documentados: se dejan opcionales porque el
 * codigo los consulta, pero la cobertura de verdad no se puede dar por hecha con
 * ellos. El techo de distancia es la garantia que si tenemos.
 */
export interface PreCheckoutResponse {
  deliveryFee: number;
  /** Mismo monto con impuesto incluido. Se usa para cotizar cuando está disponible. */
  deliveryFeeWithTax?: number;
  tax?: number;
  taxPercentage?: number;
  currency?: string;
  /** Minutos aproximados que tarda un motorizado en llegar AL LOCAL (no a la casa). */
  eta?: number;
  distance: number;
  covered?: boolean;
  message?: string;
}

export interface CreateBookingInput {
  branchKey: string;
  latitude: number;
  longitude: number;
  address: string;
  reference: string;
  customerName: string;
  customerLastName: string;
  customerEmail: string;
  customerPhone: string;
  customerCountryCode: string;
  orderAmount: number;
  businessDeliveryFee: number;
  paymentMethod: "CARD" | "CASH";
  externalBookingId: string;
  notes?: string;
  /** Espera antes de que Picker busque motorizado, en MILISEGUNDOS (doc: cookTime). 0 = inmediato. */
  cookTime?: number;
}

export interface PickerBookingResponse {
  _id: string;
  bookingNumericId: number;
  currentStatus: number;
  statusText: string;
  smrURL: string;
  bookingDetailUrl: string;
  deliveryFee: number;
  /** Picker factura el envio con impuesto; no siempre manda las dos formas. */
  deliveryFeeWithTax?: number;
}

export type StartSearchResponse = Record<string, unknown>;

export interface CreatePickerStoreInput {
  addressReference: string;
  email: string;
  mobile: string;
  countryCode: string;
  companyName: string;
  longitude: number;
  latitude: number;
  fullAddress: string;
}

export interface CreatePickerStoreResponse {
  token: string;
  storeId?: string;
}

function parsePhone(phone: string): { code: string; number: string } {
  const normalized = normalizePhone(phone);
  if (!normalized) {
    // Mejor fallar acá con un motivo legible que dejar que Picker responda un
    // 422 genérico: el mensaje termina en la auditoría del pedido.
    throw new Error(`Teléfono del cliente inválido: "${phone || "(vacío)"}"`);
  }
  return { code: normalized.code, number: normalized.number };
}

export async function createPickerStore(
  input: CreatePickerStoreInput
): Promise<CreatePickerStoreResponse> {
  try {
    const response = await axios.post(`${PICKER_API}/createStore`, input, {
      headers: {
        Authorization: `Bearer ${env.PICKER_MASTER_KEY}`,
        "Content-Type": "application/json",
      },
    });
    const data = response.data?.data || response.data;
    const token = typeof data?.token === "string" ? data.token.trim() : "";

    if (!token) {
      throw new Error("Picker createStore response did not include a token");
    }

    const storeId = typeof data?._id === "string"
      ? data._id
      : typeof data?.storeId === "string"
        ? data.storeId
        : undefined;
    return { token, storeId };
  } catch (error) {
    if (error instanceof Error && error.message === "Picker createStore response did not include a token") {
      throw error;
    }
    const detail = axios.isAxiosError(error) ? `${error.response?.status} ${JSON.stringify(error.response?.data ?? "").slice(0, 200)}` : "";
    throw new Error(`Picker store creation failed ${detail}`.trim());
  }
}

async function tryPreCheckout(
  url: string,
  body: Record<string, unknown>,
  apiKey: string,
  headerName: string
) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  headers[headerName] = headerName === "Authorization" ? `Bearer ${apiKey}` : apiKey;

  console.error(`[pickerexpress/preCheckout] Intentando con header "${headerName}"`);

  // Sin timeout, un Picker colgado dejaba la request abierta hasta que Vercel o el
  // nodo HTTP del bot la mataban, y el cliente se quedaba sin respuesta.
  return await axios.post(url, body, { headers, timeout: 8000 });
}

export async function preCheckout(
  input: PreCheckoutInput
): Promise<PreCheckoutResponse> {
  const url = `${PICKER_API}/preCheckout`;
  const body = {
    latitude: input.latitude,
    longitude: input.longitude,
    carName: "BIKE",
    // La doc lo marca obligatorio. Se enviaba sin el.
    paymentMethod: input.paymentMethod || "CARD",
  };

  console.error(`[pickerexpress/preCheckout] POST ${url}`);
  console.error(`[pickerexpress/preCheckout] Body:`, body);

  // Picker autentica con `Authorization: Bearer <api key de la sucursal>`;
  // x-api-key queda como respaldo por si cambian el contrato.
  const strategies = [
    { key: input.branchKey, header: "Authorization" },
    { key: input.branchKey, header: "x-api-key" },
  ];

  for (const s of strategies) {
    if (!s.key) continue;
    try {
      const response = await tryPreCheckout(url, body, s.key, s.header);
      console.error(`[pickerexpress/preCheckout] Estrategia exitosa! header=${s.header}, status=${response.status}`);
      console.error(`[pickerexpress/preCheckout] Response data:`, JSON.stringify(response.data, null, 2));
      const data = response.data?.data || response.data;
      return data;
    } catch (err) {
      if (axios.isAxiosError(err) && err.response) {
        console.error(`[pickerexpress/preCheckout] Falló con header=${s.header}, status=${err.response.status}`);
        console.error(`[pickerexpress/preCheckout] Data:`, JSON.stringify(err.response.data, null, 2));
        if (err.response.status === 401) continue;
        throw err;
      }
      throw err;
    }
  }

  throw new Error("Picker pre-checkout no autorizado con ninguna estrategia de autenticación");
}

export async function createPickerBooking(
  input: CreateBookingInput
): Promise<PickerBookingResponse> {
  const phone = parsePhone(input.customerPhone);
  const orderAmount = Math.round((input.orderAmount + Number.EPSILON) * 100) / 100;

  const body: Record<string, unknown> = {
    latitude: input.latitude,
    longitude: input.longitude,
    address: input.address,
    reference: input.reference,
    customerName: input.customerName,
    customerLastName: input.customerLastName,
    customerEmail: input.customerEmail,
    customerCountryCode: `+${phone.code}`,
    customerMobile: phone.number,
    paymentMethod: input.paymentMethod,
    orderAmount,
    businessDeliveryFee: Math.round((input.businessDeliveryFee + Number.EPSILON) * 100) / 100,
    externalBookingId: input.externalBookingId,
    sendTrackingLink: true,
    carName: "BIKE",
  };

  // La doc de Picker acota bookingNotes a 3-250 caracteres. Solo se validaba el
  // minimo: una nota larga del cliente hacia que Picker respondiera 422 y el
  // pedido se quedaba sin motorizado sin que nadie supiera por que.
  const notes = (input.notes || "").trim();
  if (notes.length >= 3) body.bookingNotes = notes.slice(0, 250);
  if (typeof input.cookTime === "number" && Number.isFinite(input.cookTime) && input.cookTime >= 0) {
    body.cookTime = Math.round(input.cookTime);
  }

  console.log(`[Picker] Creating booking order=${input.externalBookingId} amount=${orderAmount.toFixed(2)} address="${input.address}"`);

  const response = await axios.post(
    `${PICKER_API}/createBooking`,
    body,
    {
      headers: {
        Authorization: `Bearer ${input.branchKey}`,
        "Content-Type": "application/json",
      },
    }
  );

  const data = response.data?.data || response.data;
  return data;
}

export async function startSearch(bookingId: string, branchApiKey: string): Promise<StartSearchResponse> {
  const response = await axios.post(
    `${PICKER_API}/startSearch`,
    { bookingID: bookingId },
    {
      headers: {
        Authorization: `Bearer ${branchApiKey}`,
        "Content-Type": "application/json",
      },
    }
  );

  return response.data?.data || response.data || {};
}

/**
 * El motivo libre queda en la auditoría del local. Picker solo admite códigos
 * del catálogo /bookings/cancel-reasons y rechazaba el texto con un 409.
 * https://app.theneo.io/pickerexpress/picker-api-suite/booking/cancel-booking
 */
export async function cancelPickerBooking(bookingId: string, branchApiKey: string): Promise<void> {
  const host = env.PICKER_ENV === "production" ? "external-api.pickerexpress.com" : "dev-external-api.pickerexpress.com";
  const url = `https://${host}/bookings/${encodeURIComponent(bookingId)}`;
  const options = {
    headers: { Authorization: `Bearer ${branchApiKey}`, "Content-Type": "application/json" },
    timeout: 5000,
    maxRedirects: 0,
  };
  async function cancel(body: { cancelReason?: string }) {
    const { data } = await axios.post(url + "/cancel", body, options);
    if (data?.messageKey !== "SUCCESS") throw new Error("Picker no confirmó la cancelación");
  }

  try {
    await cancel({ cancelReason: "NOT_NEEDED" });
  } catch (error) {
    const response = axios.isAxiosError(error) ? error.response : undefined;
    // Ante un rechazo o una respuesta perdida, consultar la misma reserva
    // antes de reintentar. Nunca reintentar después del retiro.
    const current = await axios.get(url, options).catch(() => null);
    const booking = current?.data?.data;
    if (!booking || booking._id !== bookingId) throw error;
    if (["CANCELLED_BY_BUSINESS", "CANCELLED_BY_ADMIN", "CANCELLED_BY_DELIVERY_PROVIDER", "CANCELLED"].includes(booking.statusText)) return;
    const invalidReason = response?.status === 409 && /invalid cancel reason/i.test(String(response.data?.message));
    const transient = axios.isAxiosError(error) && (!response || response.status >= 500);
    if (!(invalidReason || transient) || !["ON_HOLD", "READY_FOR_PICKUP", "ACCEPTED", "ARRIVED_AT_PICKUP"].includes(booking.statusText)) throw error;
    // El motivo es opcional, incluso si cambia el catálogo.
    await cancel({});
  }
}
