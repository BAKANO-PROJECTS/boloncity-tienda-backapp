import mongoose, { Schema, Types } from "mongoose";
import { MAX_LONGITUD_COMENTARIO, NOTA_MAXIMA, NOTA_MINIMA } from "../types/survey";

/**
 * Una encuesta de satisfacción respondida: la opinión de un cliente sobre una factura de PCGerente.
 * Hay a lo sumo una por factura, y lo impone el índice único de `factura.idPcgerente`.
 *
 * La sucursal no se guarda: se resuelve en cada consulta uniendo `factura.idBodega` con
 * `Branch.pcgerente.idBodega`, así que re-enlazar una bodega mueve también las encuestas viejas.
 * Lo que viene de PCGerente (nombre del cliente, descripción e importes de cada producto) sí se
 * copia, porque Mongo no puede unirse con la base SQL de PCGerente y porque es lo que el cliente vio
 * y pagó cuando calificó.
 */
export interface ISurveyFactura {
  idPcgerente: number;
  claveAcceso: string;
  numeroCompleto: string;
  fecha: Date;
  idBodega: number;
}

export interface ISurveyProducto {
  idDetallePcgerente: number;
  idArticuloPcgerente: number;
  descripcion: string;
  cantidad: number;
  /** Precio unitario sin IVA de la línea (el neto). */
  precioUnitario: number;
  /** Importe de la línea sin IVA, con el descuento aplicado. */
  subtotal: number;
  iva: number;
  /** Lo que pagó el cliente por la línea, con descuento e IVA. */
  total: number;
  calidad: number;
}

export interface ISurveyFoto {
  url: string;
  publicId: string;
}

export interface ISurvey {
  factura: ISurveyFactura;
  identificacion: string;
  nombreCliente: string;
  experienciaGeneral: number;
  atencion: number;
  productos: ISurveyProducto[];
  comentario: string;
  fotos: ISurveyFoto[];
  /** `true` si esta respuesta creó al `SurveyRespondent` del cliente. */
  primeraVez: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export type SurveyDocument = ISurvey & { _id: Types.ObjectId };

const nota = { type: Number, required: true, min: NOTA_MINIMA, max: NOTA_MAXIMA };

const surveySchema = new Schema<ISurvey>(
  {
    factura: {
      idPcgerente: { type: Number, required: true },
      claveAcceso: { type: String, required: true },
      numeroCompleto: { type: String, required: true },
      fecha: { type: Date, required: true },
      idBodega: { type: Number, required: true },
    },
    identificacion: { type: String, required: true },
    nombreCliente: { type: String, default: "" },
    experienciaGeneral: nota,
    atencion: nota,
    productos: {
      type: [
        new Schema<ISurveyProducto>(
          {
            idDetallePcgerente: { type: Number, required: true },
            idArticuloPcgerente: { type: Number, required: true },
            descripcion: { type: String, default: "" },
            cantidad: { type: Number, required: true },
            precioUnitario: { type: Number, required: true },
            subtotal: { type: Number, required: true },
            iva: { type: Number, required: true },
            total: { type: Number, required: true },
            calidad: nota,
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    comentario: { type: String, default: "", maxlength: MAX_LONGITUD_COMENTARIO },
    fotos: {
      type: [new Schema<ISurveyFoto>({ url: { type: String, required: true }, publicId: { type: String, required: true } }, { _id: false })],
      default: [],
    },
    primeraVez: { type: Boolean, required: true },
  },
  { timestamps: true }
);

// Una encuesta por factura. No sobre la clave de acceso: en PCGerente ese índice no es único.
surveySchema.index({ "factura.idPcgerente": 1 }, { unique: true });
surveySchema.index({ identificacion: 1 });
// Es por donde se filtra la sucursal del panel.
surveySchema.index({ "factura.idBodega": 1, createdAt: -1 });
surveySchema.index({ createdAt: -1 });

export const Survey =
  (mongoose.models.Survey as mongoose.Model<ISurvey>) || mongoose.model<ISurvey>("Survey", surveySchema);
