import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { adminMiddleware } from "../middlewares/admin.middleware";
import { adminOnlyMiddleware } from "../middlewares/adminOnly.middleware";
import { branchScope } from "../middlewares/branchScope.middleware";
import {
  encuestaEncendida,
  exportSurveys,
  getEncuestaPublica,
  getSurveyDetail,
  listPcgerenteBodegas,
  listSurveys,
  postEncuestaPublica,
  recibirFotos,
  runSyncCelulares,
} from "../controllers/survey.controller";

/**
 * Encuesta de satisfacción del correo de la factura. Contrato con el front:
 * `docs/encuestas/contrato-api.md`. Las rutas fijas van antes que `/:idFactura`.
 */
const surveyRouter = Router();

// El cron de Vercel. Se protege con CRON_SECRET dentro del controlador.
surveyRouter.get("/cron/sync-celulares", runSyncCelulares);

// Panel: administradores, acotados a sus sucursales.
surveyRouter.get("/", authMiddleware, adminMiddleware, branchScope, listSurveys);
surveyRouter.get("/export.csv", authMiddleware, adminMiddleware, branchScope, exportSurveys);
surveyRouter.get("/bodegas-pcgerente", authMiddleware, adminOnlyMiddleware, listPcgerenteBodegas);
surveyRouter.get("/:id/detalle", authMiddleware, adminMiddleware, branchScope, getSurveyDetail);

// Públicas: las abre el cliente desde el link del correo de su factura.
surveyRouter.get("/:idFactura", encuestaEncendida, getEncuestaPublica);
surveyRouter.post("/:idFactura", encuestaEncendida, recibirFotos, postEncuestaPublica);

export default surveyRouter;
