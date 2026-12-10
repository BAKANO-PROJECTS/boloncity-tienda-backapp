import assert from "node:assert/strict";
import { isSaleInRange, rangeFor, ReportOrder } from "../services/salesReport.service";

/** Regla del reporte de ventas: las programadas no son venta hasta que se entregan (facturadas). */
const base: ReportOrder = { orderNumber: "ORD-1", status: "paid", paymentMethod: "cash", deliveryType: "pickup", source: "web", subtotal: 1000, tax: 130, total: 1000 };
const { start, end } = rangeFor("2026-12-10", "2026-12-10");
const today = new Date("2026-12-10T10:00:00-05:00");
const tomorrow = new Date("2026-12-11T08:00:00-05:00");
const yesterday = new Date("2026-12-09T20:00:00-05:00");
let passed = 0;
const check = (name: string, actual: boolean, expected: boolean) => { assert.equal(actual, expected, name); passed++; };

check("pedido inmediato de hoy cuenta", isSaleInRange({ ...base, createdAt: today }, start, end), true);
check("cancelado no cuenta", isSaleInRange({ ...base, createdAt: today, status: "cancelled" }, start, end), false);
check("tarjeta sin cobrar no cuenta", isSaleInRange({ ...base, createdAt: today, paymentMethod: "card", status: "pending" }, start, end), false);
check("tarjeta cobrada cuenta", isSaleInRange({ ...base, createdAt: today, paymentMethod: "card", status: "pending", payphone: { transactionId: "123" } }, start, end), true);
check("programada para mañana, pedida hoy, NO cuenta hoy", isSaleInRange({ ...base, createdAt: today, scheduledFor: tomorrow }, start, end), false);
check("programada para hoy sin entregar NO cuenta", isSaleInRange({ ...base, createdAt: yesterday, scheduledFor: today, status: "preparing" }, start, end), false);
check("programada para hoy y entregada cuenta hoy", isSaleInRange({ ...base, createdAt: yesterday, scheduledFor: today, status: "delivered" }, start, end), true);
const ayer = rangeFor("2026-12-09", "2026-12-09");
check("programada entregada no cuenta el día que se pidió", isSaleInRange({ ...base, createdAt: yesterday, scheduledFor: today, status: "delivered" }, ayer.start, ayer.end), false);
check("pedido de ayer no cuenta hoy", isSaleInRange({ ...base, createdAt: yesterday }, start, end), false);
console.log(`salesReport: ${passed} pruebas OK`);
process.exit(0);
