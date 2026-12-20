import { NextFunction, Request, Response } from "express";
import multer from "multer";
import { env } from "../config/env";
import { ErrorHandler } from "../errors/errorHandler.error";
import { AuthRequest } from "../types/AuthRequest";
import { MAX_BYTES_FOTO_ENCUESTA, MAX_FOTOS_ENCUESTA } from "../types/survey";
import { isPcgerenteConfigured, listarBodegas, PcgerenteNoConfiguradoError, PcgerenteNoDisponibleError } from "../services/pcgerente.service";
import {
  AlcancePanel,
  detalleDeEncuesta,
  encuestaPublica,
  EncuestaError,
  esperarIndicesDeEncuesta,
  exportarEncuestasCsv,
  FiltrosPanel,
  FotoRecibida,
  hoyEnNegocio,
  listarEncuestas,
  responderEncuesta,
  sincronizarCelularesPendientes,
} from "../services/survey.service";

/**
 * Responde un error de la encuesta con el formato del contrato (`{ message, campo? }`). Los de
 * servidor (PCGerente caído, índices que no se pudieron crear) además se registran y llegan a Slack,
 * con el detalle técnico que el cliente nunca ve.
 */
function responderError(res: Response, error: unknown) {
  if (error instanceof EncuestaError && error.status < 500) {
    res.status(error.status).json({ message: error.message, ...(error.campo ? { campo: error.campo } : {}) });
    return;
  }
  if (error instanceof EncuestaError || error instanceof PcgerenteNoDisponibleError || error instanceof PcgerenteNoConfiguradoError) {
    const details = error instanceof PcgerenteNoDisponibleError ? error.detalle : error instanceof EncuestaError ? error.details : undefined;
    new ErrorHandler(env.SLACK_ERROR_WEBHOOK).handleHttpError(res, error.message, error.status, { details, stack: error.stack });
    return;
  }
  throw error;
}

/** Corta con 503 si la encuesta está apagada en este entorno, y espera los índices únicos. */
export async function encuestaEncendida(_req: Request, res: Response, next: NextFunction) {
  if (!isPcgerenteConfigured()) {
    res.status(503).json({ message: "La encuesta no está disponible en este momento." });
    return;
  }
  try {
    await esperarIndicesDeEncuesta();
  } catch (error) {
    responderError(res, error);
    return;
  }
  next();
}

const subidaDeFotos = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES_FOTO_ENCUESTA, files: MAX_FOTOS_ENCUESTA, fields: 10, fieldSize: 64 * 1024 },
}).array("fotos", MAX_FOTOS_ENCUESTA);

/** Lee el multipart y traduce los límites de multer a los mensajes de la encuesta. */
export function recibirFotos(req: Request, res: Response, next: NextFunction) {
  subidaDeFotos(req, res, (error?: unknown) => {
    if (!error) return next();
    if (error instanceof multer.MulterError) {
      const mensaje =
        error.code === "LIMIT_FILE_SIZE"
          ? `Cada foto puede pesar hasta ${MAX_BYTES_FOTO_ENCUESTA / 1024 / 1024} MB. Elige una más liviana.`
          : error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE"
            ? `Puedes subir hasta ${MAX_FOTOS_ENCUESTA} fotos. Quita alguna y vuelve a enviar.`
            : "No pudimos leer lo que enviaste. Recarga la página y vuelve a intentarlo.";
      res.status(422).json({ message: mensaje, campo: "fotos" });
      return;
    }
    next(error);
  });
}

/** GET /api/surveys/:idFactura?clave= — público. */
export async function getEncuestaPublica(req: Request, res: Response) {
  try {
    res.json(await encuestaPublica(req.params.idFactura, req.query.clave));
  } catch (error) {
    responderError(res, error);
  }
}

/** POST /api/surveys/:idFactura?clave= — público, multipart con `datos` y `fotos`. */
export async function postEncuestaPublica(req: Request, res: Response) {
  const fotos: FotoRecibida[] = ((req.files as Express.Multer.File[] | undefined) || []).map((file) => ({
    buffer: file.buffer,
    mimetype: file.mimetype,
    size: file.size,
  }));
  try {
    res.status(201).json(await responderEncuesta(req.params.idFactura, req.query.clave, req.body?.datos, fotos));
  } catch (error) {
    responderError(res, error);
  }
}

/** GET /api/surveys/cron/sync-celulares — el cron de Vercel, protegido con `CRON_SECRET`. */
export async function runSyncCelulares(req: Request, res: Response) {
  const esperado = process.env.CRON_SECRET;
  if (esperado) {
    const enviado = (req.headers.authorization || "").replace(/^Bearer\s+/i, "") || String(req.query.secret || "");
    if (enviado !== esperado) {
      res.status(401).json({ message: "No autorizado" });
      return;
    }
  }
  if (!isPcgerenteConfigured()) {
    res.json({ omitido: "La encuesta está apagada en este entorno" });
    return;
  }
  const resumen = await sincronizarCelularesPendientes();
  console.log("[encuestas] sincronización de celulares:", JSON.stringify(resumen));
  res.json(resumen);
}

function alcanceDe(req: AuthRequest): AlcancePanel {
  const user = req.user;
  const sinSucursales = Boolean(user && user.accountType === "branch_admin" && !user.allBranches && !(user.branches || []).length);
  return { branchFilter: req.branchFilter || {}, sinSucursales };
}

function filtrosDe(req: Request): FiltrosPanel {
  const texto = (valor: unknown) => (typeof valor === "string" ? valor : undefined);
  return {
    desde: texto(req.query.desde),
    hasta: texto(req.query.hasta),
    soloNotasBajas: req.query.soloNotasBajas === "true",
    soloPrimeraVez: req.query.soloPrimeraVez === "true",
    q: texto(req.query.q),
  };
}

/** GET /api/surveys — lista del panel con su resumen. */
export async function listSurveys(req: AuthRequest, res: Response) {
  const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
  const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit)) || 20));
  res.json(await listarEncuestas(filtrosDe(req), alcanceDe(req), page, limit));
}

/** GET /api/surveys/:id/detalle — una encuesta para el drawer. */
export async function getSurveyDetail(req: AuthRequest, res: Response) {
  const encuesta = await detalleDeEncuesta(String(req.params.id), alcanceDe(req));
  if (!encuesta) {
    res.status(404).json({ message: "No encontramos esa encuesta, o es de una sucursal que no administras." });
    return;
  }
  res.json(encuesta);
}

/** GET /api/surveys/export.csv — los datos crudos, una fila por producto calificado. */
export async function exportSurveys(req: AuthRequest, res: Response) {
  const csv = await exportarEncuestasCsv(filtrosDe(req), alcanceDe(req));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="encuestas-${hoyEnNegocio()}.csv"`);
  res.send(csv);
}

/** GET /api/surveys/bodegas-pcgerente — para el combo «Bodega en PCGerente» de la sucursal. */
export async function listPcgerenteBodegas(_req: Request, res: Response) {
  if (!isPcgerenteConfigured()) {
    res.status(503).json({ message: "La conexión con PCGerente no está configurada en este entorno, así que no hay bodegas para elegir." });
    return;
  }
  try {
    res.json(await listarBodegas());
  } catch (error) {
    responderError(res, error);
  }
}
