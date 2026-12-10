import { Response } from "express";
import { Branch } from "../models/Branch";
import { AuthRequest } from "../types/AuthRequest";
import { buildSalesReport } from "../services/salesReport.service";
import { salesWorkbook } from "../services/salesReport.workbook";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 366;

/**
 * GET /api/orders/sales-report?from=YYYY-MM-DD&to=YYYY-MM-DD[&format=xlsx]
 * Sin `format` devuelve los totales en JSON (el tablero); con `format=xlsx`, el Excel para descargar.
 */
export async function getSalesReport(req: AuthRequest, res: Response) {
  const { from, to, format } = req.query as Record<string, string | undefined>;
  if (!from || !to || !DAY.test(from) || !DAY.test(to)) {
    res.status(400).json({ message: "Elige las fechas del reporte (desde y hasta)." });
    return;
  }
  const [start, end] = from <= to ? [from, to] : [to, from];
  const days = (Date.parse(end) - Date.parse(start)) / 86_400_000;
  if (Number.isNaN(days) || days > MAX_DAYS) {
    res.status(400).json({ message: "El reporte puede abarcar hasta un año. Acorta el rango de fechas." });
    return;
  }

  try {
    const report = await buildSalesReport(req.branchFilter || {}, start, end);
    if (format !== "xlsx") {
      res.json({ from: start, to: end, totals: report.totals, scheduledPending: report.scheduledPending.length });
      return;
    }
    const branchLabel = await branchName(req.branchFilter);
    const file = await salesWorkbook(report, branchLabel);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="ventas-boloncity-${start}_${end}.xlsx"`);
    res.send(file);
  } catch (error) {
    console.error("[sales-report]", error);
    res.status(500).json({ message: "No se pudo generar el reporte. Intenta de nuevo en un momento." });
  }
}

async function branchName(filter?: Record<string, unknown>) {
  const branch = filter?.branch;
  if (!branch) return "Todas las sucursales";
  if (typeof branch === "object" && branch !== null && "$in" in branch) return "Sucursales asignadas";
  const found = await Branch.findById(branch).select("name").lean<{ name?: string }>();
  return found?.name || "Sucursal";
}
