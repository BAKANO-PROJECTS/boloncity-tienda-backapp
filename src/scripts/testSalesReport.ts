import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { Types } from "mongoose";
import { Order } from "../models/Order";
import { calculateOrderTax } from "../services/orderTax.service";
import { salesWorkbook } from "../services/salesReport.workbook";
import { summarizeSalesReport, isSaleInRange, rangeFor, ReportOrder } from "../services/salesReport.service";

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
// Cuatrocientas ventas de $20. El panel anterior podía mostrar $4.000 de las 200 últimas.
const month = Array.from({ length: 400 }, (_, i) => ({
  ...base, orderNumber: String(i), createdAt: new Date(i % 2 ? "2026-12-01T00:00:00-05:00" : "2026-12-10T23:59:59-05:00"),
  total: 2000, deliveryCost: 250, picker: { deliveryFee: 2.1 }, pointsEarned: 1, source: i % 2 ? "whatsapp" : "web",
}));
const report = summarizeSalesReport(month, "2026-12-01", "2026-12-10");
const sum = (buckets: number[]) => buckets.reduce((a, b) => a + b, 0);
check("ventas completas", report.totals.total === 800000 && report.totals.count === 400, true);
check("no trunca pedidos", report.dashboard.orderCount === 400 && report.dashboard.statusCounts.paid === 400, true);
check("24 horas de Ecuador", report.dashboard.ordersByHour[0] === 200 && report.dashboard.ordersByHour[23] === 200, true);
check("gráficos concilian", sum(report.dashboard.revenueByHour) === report.totals.total && sum(report.dashboard.ordersByHour) === 400, true);
check("costos completos", report.dashboard.pickerCost === 84000 && report.dashboard.chargedWithPicker === 100000, true);
check("canal y puntos completos", report.dashboard.whatsappCount === 200 && report.dashboard.pointsGranted === 400, true);
const mixed = summarizeSalesReport([
  { ...base, createdAt: today, status: "cancelled" },
  { ...base, createdAt: today, paymentMethod: "card", status: "pending" },
  { ...base, createdAt: today, scheduledFor: tomorrow },
  { ...base, createdAt: yesterday, scheduledFor: today, status: "delivered" },
], "2026-12-10", "2026-12-10");
check("pedidos visibles con cancelado y tarjeta abandonada aparte", mixed.dashboard.orderCount === 3 && mixed.dashboard.statusCounts.cancelled === 1 && mixed.dashboard.unpaidCards === 1, true);
check("programada entregada suma una vez a su hora", mixed.dashboard.revenueByHour[10] === 1000 && mixed.totals.count === 1, true);
check("programada pendiente aparte", mixed.scheduledPending.length === 1, true);
check("ningún pedido visible se pierde en el gráfico", sum(mixed.dashboard.ordersByHour) === 3, true);
assert.throws(() => summarizeSalesReport(Array(20001).fill(base), "2026-12-01", "2026-12-10"), /20.000/);
passed++;

async function testWorkbook() {
  const taxable = { product: new Types.ObjectId(), name: "Bolón", quantity: 2, price: 5.75, ivaRate: 15 };
  const exempt = { product: new Types.ObjectId(), name: "Bebida", quantity: 1, price: 2, ivaRate: 0 };
  const { lines, tax } = calculateOrderTax([taxable, exempt], 1350, 0);
  const saved = new Order({ items: lines }).toObject().items;
  assert.deepEqual(saved.map((item: { tax: number }) => item.tax), [150, 0]);
  const legacy = [taxable, exempt].map(({ product, name, price, quantity }) => ({ product, name, price, quantity }));
  const sale = { ...base, createdAt: today, subtotal: 1350, total: 1350, tax };
  const data = summarizeSalesReport([
    { ...sale, items: saved },
    { ...sale, orderNumber: "ORD-2", items: legacy },
    { ...sale, orderNumber: "ORD-3", items: legacy, tax: 120 },
    { ...sale, orderNumber: "ORD-4", items: legacy, scheduledFor: tomorrow },
  ], "2026-12-10", "2026-12-10");
  data.catalogRates = new Map([[String(taxable.product), 15], [String(exempt.product), 0]]);
  const file = new ExcelJS.Workbook();
  await file.xlsx.load(Uint8Array.from(await salesWorkbook(data, "Todas")).buffer);
  const products = file.getWorksheet("Productos")!;
  assert.equal(products.rowCount, 8);
  assert.deepEqual(products.getRow(2).values, [, "ORD-1", products.getCell("B2").value, "", "Bolón", 2, 5.75, 11.5, 10, 0.15, 1.5, "Registrado"]);
  assert.equal(products.getCell("J3").value, 0);
  assert.equal(products.getCell("K4").value, "Reconstruido");
  assert.equal(products.getCell("J6").value, null);
  assert.equal(products.getCell("D8").value, "IVA sin asignar");
  assert.equal(products.getCell("J8").value, 1.2);
  assert.equal(file.getWorksheet("Ventas")!.getCell("R2").value, 12);
  assert.equal(file.getWorksheet("Resumen")!.getCell("B8").value, 4.2);
  const discounted = calculateOrderTax([taxable, taxable, exempt], 2500, 125);
  assert.equal(discounted.tax, 285);
  assert.equal(discounted.lines.reduce((sum, item) => sum + item.tax, 0), discounted.tax);
  console.log(`salesReport: ${passed} pruebas de ventas y validación del Excel OK`);
}

testWorkbook().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
