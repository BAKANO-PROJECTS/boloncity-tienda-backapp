import mongoose, { Schema } from "mongoose";

/**
 * Sesión del back con la API de PCGerente. Va aparte de `Setting`, que es la configuración comercial
 * del negocio, para no mezclar una credencial con ella. En Vercel la memoria no sobrevive entre
 * invocaciones, así que el token se guarda aquí y lo comparten todas las instancias.
 */
export interface IPcgerenteSession {
  /** Clave fija del único documento de la colección. */
  clave: string;
  token: string;
  refreshToken: string;
  expiraEn: Date;
}

/** Clave del único documento de sesión. */
export const CLAVE_SESION_PCGERENTE = "pcgerente";

const pcgerenteSessionSchema = new Schema<IPcgerenteSession>(
  {
    clave: { type: String, required: true, unique: true },
    token: { type: String, required: true },
    refreshToken: { type: String, default: "" },
    expiraEn: { type: Date, required: true },
  },
  { timestamps: true }
);

export const PcgerenteSession =
  (mongoose.models.PcgerenteSession as mongoose.Model<IPcgerenteSession>) ||
  mongoose.model<IPcgerenteSession>("PcgerenteSession", pcgerenteSessionSchema);
