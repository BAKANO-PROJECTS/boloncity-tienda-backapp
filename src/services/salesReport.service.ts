import { IOrderItem, Order } from "../models/Order";
import { Product, IProduct } from "../models/Product";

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
export class ReportTooLarge extends Error {}
const hourFormatter = new Intl.DateTimeFormat("en-US", { timeZone: "America/Guayaquil", hour: "2-digit", hourCycle: "h23" });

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
  items?: Pick<IOrderItem, "product" | "name" | "price" | "quantity" | "ivaRate" | "tax">[];
  total: number;
  discount?: number;
  deliveryCost?: number;
  pointsEarned?: number;
  picker?: { deliveryFee?: number } | null;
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
  catalogRates?: Map<string, number>;
  dashboard: ReturnType<typeof dashboardMetrics>;
  totals: { count: number; total: number; subtotal: number; tax: number; delivery: number; discount: number; averageTicket: number };
}

/** "2026-12-01" → inicio de ese día en Ecuador; el fin es el inicio del día siguiente a `to`. */
export function rangeFor(from: string, to: string) {
  const start = new Date(`${from}T00:00:00${ECUADOR_OFFSET}`);
  const end = new Date(`${to}T00:00:00${ECUADOR_OFFSET}`);
  end.setUTCDate(end.getUTCDate() + 1);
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

/** Las cifras operativas incluyen cancelaciones. Ventas y costos solo usan las ventas del Excel. */
function dashboardMetrics(orders: ReportOrder[], sales: ReportOrder[]) {
  const ordersByHour = Array<number>(24).fill(0);
  const revenueByHour = Array<number>(24).fill(0);
  const statusCounts: Record<string, number> = {};
  let orderCount = 0, whatsappCount = 0, pointsGranted = 0, unpaidCards = 0;
  for (const order of orders) {
    if (isUnpaidCard(order)) {
      unpaidCards++;
      continue;
    }
    orderCount++;
    statusCounts[order.status] = (statusCounts[order.status] || 0) + 1;
    if (order.source === "whatsapp") whatsappCount++;
    pointsGranted += order.pointsEarned || 0;
    const created = order.createdAt || order.scheduledFor;
    if (created) ordersByHour[Number(hourFormatter.format(created))]++;
  }
  let pickerCost = 0, chargedWithPicker = 0;
  for (const sale of sales) {
    revenueByHour[Number(hourFormatter.format(saleDate(sale)))] += sale.total || 0;
    const fee = sale.picker?.deliveryFee || 0;
    if (fee > 0) {
      pickerCost += Math.round(fee * 100);
      chargedWithPicker += sale.deliveryCost || 0;
    }
  }
  return { orderCount, statusCounts, ordersByHour, revenueByHour, whatsappCount, pointsGranted, unpaidCards, pickerCost, chargedWithPicker };
}

export async function buildSalesReport(branchFilter: Record<string, unknown>, from: string, to: string, includeItems = false): Promise<SalesReport> {
  const { start, end } = rangeFor(from, to);
  const query = Order.find({
    ...branchFilter,
    $or: [{ createdAt: { $gte: start, $lt: end } }, { scheduledFor: { $gte: start, $lt: end } }],
  })
    .select("orderNumber createdAt scheduledFor status paymentMethod deliveryType source subtotal tax total discount deliveryCost pointsEarned picker.deliveryFee payphone.transactionId branch customerName customerEmail customerPhone")
    .sort({ createdAt: 1 })
    .limit(MAX_ROWS + 1)
    .populate("branch", "name");
  if (includeItems) query.select("items.product items.name items.quantity items.price items.tax items.ivaRate");
  const orders = await query.lean<ReportOrder[]>();

  const report = summarizeSalesReport(orders, from, to);
  if (includeItems) {
    const legacyIds = new Set<string>();
    for (const { items } of report.sales) {
      if (items && items.length > 1 && items.some((item) => item.tax == null)) {
        for (const item of items) if (item.product) legacyIds.add(String(item.product));
      }
    }
    if (legacyIds.size) {
      const products = await Product.find({ _id: { $in: [...legacyIds] } })
        .select("hasIva ivaRate")
        .lean<Array<Pick<IProduct, "hasIva" | "ivaRate"> & { _id: unknown }>>();
      report.catalogRates = new Map(products.map((product) => [String(product._id), product.hasIva ? product.ivaRate : 0]));
    }
  }
  return report;
}

export function summarizeSalesReport(orders: ReportOrder[], from: string, to: string): SalesReport {
  if (orders.length > MAX_ROWS) throw new ReportTooLarge("Hay más de 20.000 pedidos. Acorta el período para consultar el reporte completo.");
  const { start, end } = rangeFor(from, to);
  const sales = orders.filter((order) => isSaleInRange(order, start, end)).sort((a, b) => saleDate(a).getTime() - saleDate(b).getTime());
  const scheduledPending = orders.filter((order) => isPendingScheduled(order, start, end));
  const sum = (pick: (order: ReportOrder) => number) => sales.reduce((acc, order) => acc + (pick(order) || 0), 0);
  const total = sum((order) => order.total);
  return {
    from,
    to,
    sales,
    scheduledPending,
    dashboard: dashboardMetrics(orders, sales),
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
