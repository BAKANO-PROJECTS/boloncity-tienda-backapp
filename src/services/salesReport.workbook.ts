import ExcelJS from "exceljs";
import { ReportOrder, saleDate, SalesReport } from "./salesReport.service";

/** El Excel del reporte de ventas: «Resumen», «Ventas» y «Programadas sin facturar». */

const TIME_ZONE = "America/Guayaquil";
const MONEY_FORMAT = '"$"#,##0.00';
const BRAND = "FFF2B705";

const STATUS: Record<string, string> = {
  pending: "Pendiente",
  paid: "Pagado",
  preparing: "Preparando",
  awaiting_pickup: "Esperando motorizado",
  ready: "Listo",
  delivered: "Entregado",
  cancelled: "Cancelado",
};

const dateTime = (date?: Date | null) =>
  date
    ? new Intl.DateTimeFormat("es-EC", { timeZone: TIME_ZONE, dateStyle: "short", timeStyle: "short", hour12: false }).format(new Date(date))
    : "";
const dollars = (cents?: number) => Math.round(cents || 0) / 100;

const COLUMNS: Array<Partial<ExcelJS.Column>> = [
  { header: "Orden", key: "orderNumber", width: 12 },
  { header: "Fecha de venta", key: "saleDate", width: 18 },
  { header: "Pedido hecho el", key: "createdAt", width: 18 },
  { header: "Programado para", key: "scheduledFor", width: 18 },
  { header: "Sucursal", key: "branch", width: 22 },
  { header: "Cliente", key: "customer", width: 26 },
  { header: "Correo", key: "email", width: 28 },
  { header: "Teléfono", key: "phone", width: 15 },
  { header: "Canal", key: "source", width: 11 },
  { header: "Entrega", key: "deliveryType", width: 11 },
  { header: "Pago", key: "payment", width: 11 },
  { header: "Estado", key: "status", width: 20 },
  { header: "Productos (con IVA)", key: "subtotal", width: 16, style: { numFmt: MONEY_FORMAT } },
  { header: "IVA", key: "tax", width: 13, style: { numFmt: MONEY_FORMAT } },
  { header: "Descuento", key: "discount", width: 12, style: { numFmt: MONEY_FORMAT } },
  { header: "Envío", key: "delivery", width: 11, style: { numFmt: MONEY_FORMAT } },
  { header: "Total", key: "total", width: 12, style: { numFmt: MONEY_FORMAT } },
];

const toRow = (order: ReportOrder) => ({
  orderNumber: order.orderNumber,
  saleDate: dateTime(saleDate(order)),
  createdAt: dateTime(order.createdAt),
  scheduledFor: dateTime(order.scheduledFor),
  branch: order.branch?.name || "",
  customer: order.customerName || "",
  email: order.customerEmail || "",
  phone: order.customerPhone || "",
  source: order.source === "whatsapp" ? "WhatsApp" : "Web",
  deliveryType: order.deliveryType === "pickup" ? "Retiro" : "Delivery",
  payment: order.paymentMethod === "card" ? "Tarjeta" : "Efectivo",
  status: STATUS[order.status] || order.status,
  subtotal: dollars(order.subtotal),
  tax: dollars(order.tax),
  discount: dollars(order.discount),
  delivery: dollars(order.deliveryCost),
  total: dollars(order.total),
});

function styleHeader(sheet: ExcelJS.Worksheet) {
  const header = sheet.getRow(1);
  header.font = { bold: true };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BRAND } };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
}

function ordersSheet(workbook: ExcelJS.Workbook, name: string, orders: ReportOrder[], withTotal: boolean) {
  const sheet = workbook.addWorksheet(name);
  sheet.columns = COLUMNS;
  orders.forEach((order) => sheet.addRow(toRow(order)));
  styleHeader(sheet);
  if (withTotal && orders.length) {
    const last = orders.length + 1;
    const totalRow = sheet.addRow({ orderNumber: "TOTAL" });
    for (const key of ["subtotal", "tax", "discount", "delivery", "total"]) {
      const letter = sheet.getColumn(key).letter;
      totalRow.getCell(key).value = { formula: `SUM(${letter}2:${letter}${last})` };
    }
    totalRow.font = { bold: true };
  }
  if (orders.length) sheet.autoFilter = { from: "A1", to: { row: orders.length + 1, column: COLUMNS.length } };
}

export async function salesWorkbook(report: SalesReport, branchLabel: string): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Boloncity";
  workbook.created = new Date();

  const summary = workbook.addWorksheet("Resumen");
  summary.columns = [
    { header: "Reporte de ventas", key: "label", width: 34 },
    { header: "", key: "value", width: 22 },
  ];
  const { totals } = report;
  const rows: Array<[string, string | number, boolean?]> = [
    ["Desde", report.from],
    ["Hasta", report.to],
    ["Sucursal", branchLabel],
    ["Ventas (pedidos)", totals.count],
    ["Total vendido", dollars(totals.total), true],
    ["Productos (con IVA)", dollars(totals.subtotal), true],
    ["IVA", dollars(totals.tax), true],
    ["Descuentos", dollars(totals.discount), true],
    ["Envíos cobrados", dollars(totals.delivery), true],
    ["Ticket promedio", dollars(totals.averageTicket), true],
    ["Programadas sin facturar (no suman)", report.scheduledPending.length],
  ];
  rows.forEach(([label, value, money]) => {
    const row = summary.addRow({ label, value });
    if (money) row.getCell("value").numFmt = MONEY_FORMAT;
  });
  summary.getRow(1).font = { bold: true, size: 13 };
  summary.addRow({});
  summary.addRow({ label: "Las ventas programadas cuentan el día para el que se programaron y solo cuando ya se entregaron (facturadas)." });

  ordersSheet(workbook, "Ventas", report.sales, true);
  ordersSheet(workbook, "Programadas sin facturar", report.scheduledPending, false);

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
