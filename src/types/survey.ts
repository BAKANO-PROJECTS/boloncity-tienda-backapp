/**
 * Vocabulario de la encuesta de satisfacción que llega en el correo de la factura electrónica.
 * Las reglas y los catálogos viajan al front en la respuesta del GET público, así que el front no los
 * declara otra vez.
 */

/** Identificación con la que PCGerente factura a consumidor final: esa factura no tiene encuesta. */
export const IDENTIFICACION_CONSUMIDOR_FINAL = "9999999999999";

/** `estadoValor` de una factura anulada en `GET api/v1/ventas/facturas/{id}` de PCGerente. */
export const ESTADO_FACTURA_ANULADA = "I";

export const MAX_FOTOS_ENCUESTA = 3;
export const MAX_BYTES_FOTO_ENCUESTA = 10 * 1024 * 1024;
/** Una nota menor o igual a esta (en cualquier pregunta) vuelve obligatorio el comentario. */
export const NOTA_MAXIMA_QUE_EXIGE_COMENTARIO = 3;
export const MAX_LONGITUD_COMENTARIO = 2000;
export const MAX_LONGITUD_OTRO_CANAL = 200;
/** Zona en la que se cuentan los días de vigencia y se filtran las fechas del panel. */
export const ZONA_HORARIA_NEGOCIO = "America/Guayaquil";
/** Desfase fijo de Ecuador continental (no tiene horario de verano). */
export const DESFASE_UTC_NEGOCIO = "-05:00";
/** Carpeta de Cloudinary donde quedan las fotos de las encuestas. */
export const CARPETA_FOTOS_ENCUESTA = "encuestas";
/** Lo que se muestra como sucursal cuando la bodega de la factura ya no está en PCGerente. */
export const SUCURSAL_DESCONOCIDA = "nuestro local";

/** Qué pantalla muestra el front para un link de encuesta. Es el contrato del GET público. */
export const ESTADO_ENCUESTA = {
  disponible: "disponible",
  respondida: "respondida",
  vencida: "vencida",
  anulada: "anulada",
  noDisponible: "noDisponible",
  noEncontrada: "noEncontrada",
} as const;
export type EstadoEncuesta = (typeof ESTADO_ENCUESTA)[keyof typeof ESTADO_ENCUESTA];

/** Canal por el que el cliente conoció a Boloncity: valor guardado → etiqueta visible. */
export const COMO_NOS_CONOCIO = {
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  influencer: "Influencer o creador de contenido",
  recomendacion: "Me lo recomendó un amigo o familiar",
  local: "Pasé por el local",
  google: "Google o Google Maps",
  pedidosya: "PedidosYa",
  ubereats: "Uber Eats",
  rappi: "Rappi",
  otro: "Otro",
} as const;
export type CanalComoNosConocio = keyof typeof COMO_NOS_CONOCIO;
/** El canal que exige escribir el texto libre. */
export const CANAL_OTRO: CanalComoNosConocio = "otro";

export interface OpcionDeEscala {
  valor: number;
  etiqueta: string;
}

export const ESCALA_EXPERIENCIA: OpcionDeEscala[] = [
  { valor: 1, etiqueta: "Muy malo" },
  { valor: 2, etiqueta: "Malo" },
  { valor: 3, etiqueta: "Regular" },
  { valor: 4, etiqueta: "Bueno" },
  { valor: 5, etiqueta: "Muy bueno" },
];

export const ESCALA_ATENCION: OpcionDeEscala[] = [
  { valor: 1, etiqueta: "Muy insatisfecho" },
  { valor: 2, etiqueta: "Insatisfecho" },
  { valor: 3, etiqueta: "Neutral" },
  { valor: 4, etiqueta: "Satisfecho" },
  { valor: 5, etiqueta: "Muy satisfecho" },
];

export const ESCALA_CALIDAD: OpcionDeEscala[] = [
  { valor: 1, etiqueta: "Muy por debajo de mis expectativas" },
  { valor: 2, etiqueta: "Por debajo de mis expectativas" },
  { valor: 3, etiqueta: "Conforme" },
  { valor: 4, etiqueta: "Mejor de lo esperado" },
  { valor: 5, etiqueta: "Excelente" },
];

export const NOTA_MINIMA = 1;
export const NOTA_MAXIMA = 5;

export function opcionesComoNosConocio(): { valor: string; etiqueta: string }[] {
  return Object.entries(COMO_NOS_CONOCIO).map(([valor, etiqueta]) => ({ valor, etiqueta }));
}
