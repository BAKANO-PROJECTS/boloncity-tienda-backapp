import { Order } from "../../models/Order";
import type { BotState } from "./router";

const DAY_MS = 86_400_000;

/** Lo mínimo de la orden que hace falta para saber si sigue viva. */
type OrderSnapshot = { status: string; paymentMethod?: string; scheduledFor?: Date | null; createdAt?: Date | null };

/**
 * Una orden ya no está en curso si se canceló, se entregó, o es de tarjeta sin pagar y venció
 * (la hora programada ya pasó o lleva más de 24 h sin programar: misma regla que el seguimiento).
 */
export function isOrderFinished(order: OrderSnapshot, now = Date.now()): boolean {
  if (order.status === "cancelled" || order.status === "delivered") return true;
  if (order.status !== "pending" || order.paymentMethod === "cash") return false;
  const due = order.scheduledFor
    ? new Date(order.scheduledFor).getTime()
    : new Date(order.createdAt || now).getTime() + DAY_MS;
  return due < now;
}

/**
 * La sesión vuelve a estar libre para un pedido nuevo: se olvidan el pedido y la entrega,
 * y se conserva quién es el cliente (nombre, correo, factura, local preferido).
 */
export function releaseOrderFromState(state: BotState): BotState {
  return {
    ...state,
    stage: "idle",
    cart: [],
    pendingChoice: null,
    choiceQueue: [],
    paymentMethod: undefined,
    lastOrderNumber: undefined,
    lastOrderTotal: undefined,
    lastPaymentLink: undefined,
    paymentConfirmed: undefined,
    notes: undefined,
    requestedTime: undefined,
    // Igual que al arrancar un pedido nuevo en el router: no se ofrece «¿lo mismo de siempre?» con la orden cancelada.
    reorderOffered: true,
    reuseLocationOffered: false,
    deliveryType: undefined,
    branchId: undefined,
    branchName: undefined,
    deliveryCoordinates: undefined,
    deliveryGoogleMapsUrl: undefined,
    deliveryAddress: undefined,
    previousDeliveryAddress: undefined,
    deliveryFee: undefined,
    deliveryDistance: undefined,
    savedDeliveryLocation: undefined,
  } as BotState;
}

/**
 * Antes de cada turno: si la sesión sigue «en pedido» pero esa orden ya se canceló, se entregó o venció,
 * se libera. Sin esto, un «hola» respondía con el link de pago de una orden cancelada.
 */
export async function releaseFinishedOrder(state: BotState): Promise<BotState> {
  if (state.stage !== "ordered" || !state.lastOrderNumber) return state;
  const order = await Order.findOne({ orderNumber: state.lastOrderNumber })
    .select("status paymentMethod scheduledFor createdAt")
    .lean<OrderSnapshot>();
  if (!order || !isOrderFinished(order)) return state;
  return releaseOrderFromState(state);
}
