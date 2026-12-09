import mongoose, { Schema, Types } from "mongoose";
import { COMO_NOS_CONOCIO, MAX_LONGITUD_OTRO_CANAL } from "../types/survey";

/**
 * Lo que la encuesta pregunta una sola vez por cliente, reconocido por su identificación (cédula o
 * RUC). Hay a lo sumo uno por identificación, y lo impone su índice único.
 *
 * El celular pendiente de escribir en PCGerente es `celular != null && celularEscritoEnPcgerenteEn == null`;
 * no hay un estado aparte.
 */
export interface ISurveyRespondent {
  identificacion: string;
  idClientePcgerente: number;
  /** El celular que dejó en la encuesta; `null` si PCGerente ya tenía uno. */
  celular: string | null;
  celularEscritoEnPcgerenteEn: Date | null;
  comoNosConocio: { opcion: string; otro: string | null };
  primeraEncuesta: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
}

const surveyRespondentSchema = new Schema<ISurveyRespondent>(
  {
    identificacion: { type: String, required: true },
    idClientePcgerente: { type: Number, required: true },
    celular: { type: String, default: null },
    celularEscritoEnPcgerenteEn: { type: Date, default: null },
    comoNosConocio: {
      opcion: { type: String, required: true, enum: Object.keys(COMO_NOS_CONOCIO) },
      otro: { type: String, default: null, maxlength: MAX_LONGITUD_OTRO_CANAL },
    },
    primeraEncuesta: { type: Schema.Types.ObjectId, ref: "Survey", required: true },
  },
  { timestamps: true }
);

surveyRespondentSchema.index({ identificacion: 1 }, { unique: true });
surveyRespondentSchema.index({ primeraEncuesta: 1 });

export const SurveyRespondent =
  (mongoose.models.SurveyRespondent as mongoose.Model<ISurveyRespondent>) ||
  mongoose.model<ISurveyRespondent>("SurveyRespondent", surveyRespondentSchema);
