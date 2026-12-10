import { Order } from "../models/Order";

/**
 * REPORTE DE VENTAS.
 *
 * Una venta es un pedido que se cobró y que el local ya facturó. La factura ante el SRI la cierra el cajero en el
 * POS al entregar el pedido, así que:
 *  - Un pedido inmediato cuenta el día en que se hizo (salvo cancelado o tarjeta sin cobrar).
 *  - Un pedido PROGRAMADO solo cuenta cuando ya se entregó, y cuenta el día para el que estaba programado.
 *    Antes contaba el día en que se pidió aunque todavía no se hubiera preparado ni facturado.
 * Los programados que aún no se entregan salen aparte, en «Programadas sin facturar», y no suman.
 */

const MAX_ROWS = 20_000;
const ECUADOR_OFFSET = "-05:00";

export interface ReportOrder {
  orderNumber: string;
  createdAt?: Date;
  scheduledFor?: Date | null;
  status: string;
  paymentMethod: string;
  deliveryType: string;
  source: string;
  subtotal: number;
  tax: number;
  total: number;
  discount?: number;
  deliveryCost?: number;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  branch?: { name?: string } | null;
  payphone?: { transactionId?: string | null } | null;
}

export interface SalesReport {
  from: string;
  to: string;
  sales: ReportOrder[];
  scheduledPending: ReportOrder[];
  totals: { count: number; total: number; subtotal: number; tax: number; delivery: number; discount: number; averageTicket: number };
}

/** "2026-12-01" → inicio de ese día en Ecuador; el fin es el inicio del día siguiente a `to`. */
export function rangeFor(from: string, to: string) {
  const start = new Date(`${from}T00:00:00${ECUADOR_OFFSET}`);
  const end = new Date(`${to}T00:00:00${ECUADOR_OFFSET}`);
  end.setDate(end.getDate() + 1);
  return { start, end };
}

const inRange = (date: Date | null | undefined, start: Date, end: Date) => Boolean(date && date >= start && date < end);
const isUnpaidCard = (order: ReportOrder) => order.paymentMethod === "card" && order.status === "pending" && !order.payphone?.transactionId;

/** ¿Este pedido es una venta del rango? (ver la regla arriba) */
export function isSaleInRange(order: ReportOrder, start: Date, end: Date) {
  if (order.status === "cancelled" || isUnpaidCard(order)) return false;
  if (order.scheduledFor) return order.status === "delivered" && inRange(new Date(order.scheduledFor), start, end);
  return inRange(order.createdAt ? new Date(order.createdAt) : null, start, end);
}

/** Programado, vigente, del rango y todavía sin entregar: no es venta todavía. */
function isPendingScheduled(order: ReportOrder, start: Date, end: Date) {
  if (!order.scheduledFor || order.status === "delivered" || order.status === "cancelled" || isUnpaidCard(order)) return false;
  return inRange(new Date(order.scheduledFor), start, end) || inRange(order.createdAt ? new Date(order.createdAt) : null, start, end);
}

/** Fecha en que cuenta la venta: la programada si la hay, si no la de creación. */
export const saleDate = (order: ReportOrder) => new Date(order.scheduledFor || order.createdAt || Date.now());

export async function buildSalesReport(branchFilter: Record<string, unknown>, from: string, to: string): Promise<SalesReport> {
  const { start, end } = rangeFor(from, to);
  const orders = await Order.find({
    ...branchFilter,
    $or: [{ createdAt: { $gte: start, $lt: end } }, { scheduledFor: { $gte: start, $lt: end } }],
  })
    .sort({ createdAt: 1 })
    .limit(MAX_ROWS)
    .populate("branch", "name")
    .lean<ReportOrder[]>();

  const sales = orders.filter((order) => isSaleInRange(order, start, end)).sort((a, b) => saleDate(a).getTime() - saleDate(b).getTime());
  const scheduledPending = orders.filter((order) => isPendingScheduled(order, start, end));
  const sum = (pick: (order: ReportOrder) => number) => sales.reduce((acc, order) => acc + (pick(order) || 0), 0);
  const total = sum((order) => order.total);
  return {
    from,
    to,
    sales,
    scheduledPending,
    totals: {
      count: sales.length,
      total,
      subtotal: sum((order) => order.subtotal),
      tax: sum((order) => order.tax),
      delivery: sum((order) => order.deliveryCost || 0),
      discount: sum((order) => order.discount || 0),
      averageTicket: sales.length ? Math.round(total / sales.length) : 0,
    },
  };
}
