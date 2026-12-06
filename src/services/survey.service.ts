import mongoose, { ClientSession, PipelineStage, Types } from "mongoose";
import { Branch } from "../models/Branch";
import { ISurvey, ISurveyFoto, ISurveyProducto, Survey } from "../models/Survey";
import { SurveyRespondent } from "../models/SurveyRespondent";
import {
  CANAL_OTRO,
  CanalComoNosConocio,
  CARPETA_FOTOS_ENCUESTA,
  COMO_NOS_CONOCIO,
  DESFASE_UTC_NEGOCIO,
  ESCALA_ATENCION,
  ESCALA_CALIDAD,
  ESCALA_EXPERIENCIA,
  ESTADO_ENCUESTA,
  ESTADO_FACTURA_ANULADA,
  EstadoEncuesta,
  IDENTIFICACION_CONSUMIDOR_FINAL,
  MAX_BYTES_FOTO_ENCUESTA,
  MAX_FOTOS_ENCUESTA,
  MAX_LONGITUD_COMENTARIO,
  MAX_LONGITUD_OTRO_CANAL,
  NOTA_MAXIMA,
  NOTA_MAXIMA_QUE_EXIGE_COMENTARIO,
  NOTA_MINIMA,
  opcionesComoNosConocio,
  SUCURSAL_DESCONOCIDA,
  ZONA_HORARIA_NEGOCIO,
} from "../types/survey";
import { normalizePhone } from "../utils/phone";
import { deleteFromCloudinary, isCloudinaryConfigured, uploadToCloudinary } from "./cloudinary.service";
import {
  actualizarCelularCliente,
  ClientePcgerente,
  DetalleFacturaPcgerente,
  FacturaPcgerente,
  listarBodegas,
  obtenerCliente,
  obtenerFactura,
  obtenerVigenciaEncuesta,
} from "./pcgerente.service";

/** Error de la encuesta con el status HTTP y, si aplica, la pregunta que lo causó. */
export class EncuestaError extends Error {
  /** Detalle técnico para el log y Slack; nunca llega al cliente. */
  details?: string;

  constructor(
    public readonly status: number,
    message: string,
    public readonly campo?: string
  ) {
    super(message);
  }
}

// ─── Indices ────────────────────────────────────────────────────────────────

/**
 * Espera a que existan los índices únicos de la encuesta. Mongoose los crea solo al arrancar
 * (`autoIndex`), pero si uno no se puede construir (porque ya hay duplicados) solo emite un evento que
 * nadie escucha, y la unicidad no existiría. `Model.init()` devuelve esa misma creación: si falló,
 * la promesa queda rechazada y la encuesta responde error en vez de aceptar duplicados.
 */
export async function esperarIndicesDeEncuesta(): Promise<void> {
  try {
    await Promise.all([Survey.init(), SurveyRespondent.init()]);
  } catch (error) {
    const falla = new EncuestaError(503, "No pudimos cargar tu encuesta. Intenta en unos minutos.");
    falla.details =
      `No se pudieron crear los índices únicos de la encuesta de satisfacción (${error instanceof Error ? error.message : error}). ` +
      "Revisa duplicados en surveys.factura.idPcgerente o surveyrespondents.identificacion.";
    throw falla;
  }
}

// ─── Fechas de negocio ──────────────────────────────────────────────────────

/** La fecha de hoy en Ecuador, `YYYY-MM-DD`. */
export function hoyEnNegocio(ahora: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: ZONA_HORARIA_NEGOCIO, year: "numeric", month: "2-digit", day: "2-digit" }).format(ahora);
}

function inicioDelDia(fecha: string): Date {
  return new Date(`${fecha}T00:00:00.000${DESFASE_UTC_NEGOCIO}`);
}

function finDelDia(fecha: string): Date {
  return new Date(`${fecha}T23:59:59.999${DESFASE_UTC_NEGOCIO}`);
}

// ─── El link público ────────────────────────────────────────────────────────

const PATRON_CLAVE_ACCESO = /^\d{49}$/;

/** El `idMC` del link, o `null` si no tiene forma de id. */
export function idFacturaDelLink(valor: unknown): number | null {
  const texto = String(valor ?? "");
  if (!/^\d{1,10}$/.test(texto)) return null;
  const id = Number(texto);
  return id > 0 && Number.isSafeInteger(id) ? id : null;
}

export function claveDelLink(valor: unknown): string | null {
  const texto = String(valor ?? "").trim();
  return PATRON_CLAVE_ACCESO.test(texto) ? texto : null;
}

/** Las líneas que el cliente califica: las de primer nivel. Las hijas de una receta no. */
export function lineasImprimibles(factura: FacturaPcgerente): DetalleFacturaPcgerente[] {
  return factura.detalles.filter((linea) => linea.idDetallePadre === null);
}

/**
 * El primer nombre del cliente, para el saludo. Es lo único de sus datos que muestra la respuesta
 * pública, porque el link se puede adivinar. La razón social de una persona en el SRI va con los
 * apellidos primero (`PEREZ GARCIA MARIA JOSE`), así que con cédula y tres palabras o más se toma la
 * tercera; si no, la primera.
 */
export function primerNombre(cliente: ClientePcgerente): string {
  const palabras = (cliente.razonSocial || "").trim().split(/\s+/).filter(Boolean);
  if (!palabras.length) return "";
  const esCedula = /^\d{10}$/.test(cliente.identificacion || "");
  const palabra = esCedula && palabras.length >= 3 ? palabras[2] : palabras[0];
  return palabra.charAt(0).toLocaleUpperCase("es-EC") + palabra.slice(1).toLocaleLowerCase("es-EC");
}

/** Lo que se sabe de un link que todavía se puede responder. */
interface EncuestaDisponible {
  estado: typeof ESTADO_ENCUESTA.disponible;
  factura: FacturaPcgerente;
  cliente: ClientePcgerente;
  lineas: DetalleFacturaPcgerente[];
  primeraVez: boolean;
  pedirCelular: boolean;
}

/** Una encuesta que ya cerró dice cuántos días había para responderla: el plazo lo fija PCGerente. */
type EncuestaVencida = { estado: typeof ESTADO_ENCUESTA.vencida; diasParaResponder: number };

type ResolucionDelLink =
  | EncuestaDisponible
  | EncuestaVencida
  | { estado: Exclude<EstadoEncuesta, typeof ESTADO_ENCUESTA.disponible | typeof ESTADO_ENCUESTA.vencida> };

/**
 * Decide en qué estado está un link. La clave se compara antes de decir nada, para que un `idMC`
 * válido con otra clave responda igual que uno que no existe (`noEncontrada`).
 */
export async function resolverLink(idFacturaCrudo: unknown, claveCruda: unknown): Promise<ResolucionDelLink> {
  const idFactura = idFacturaDelLink(idFacturaCrudo);
  const clave = claveDelLink(claveCruda);
  if (!idFactura || !clave) return { estado: ESTADO_ENCUESTA.noEncontrada };

  // Una factura respondida se reconoce sin preguntar a PCGerente: sigue "respondida" aunque después
  // la anulen o PCGerente esté caído.
  const respondida = await Survey.findOne({ "factura.idPcgerente": idFactura }).select("factura.claveAcceso").lean();
  if (respondida) {
    return respondida.factura.claveAcceso === clave ? { estado: ESTADO_ENCUESTA.respondida } : { estado: ESTADO_ENCUESTA.noEncontrada };
  }

  const factura = await obtenerFactura(idFactura);
  if (!factura || !factura.claveAcceso || factura.claveAcceso !== clave) return { estado: ESTADO_ENCUESTA.noEncontrada };
  if (factura.estadoValor === ESTADO_FACTURA_ANULADA) return { estado: ESTADO_ENCUESTA.anulada };

  const cliente = await obtenerCliente(factura.idCliente);
  if (!cliente) return { estado: ESTADO_ENCUESTA.noEncontrada };
  if (cliente.identificacion === IDENTIFICACION_CONSUMIDOR_FINAL) return { estado: ESTADO_ENCUESTA.noDisponible };
  // El plazo es de PCGerente: el sitio pregunta si sigue abierta y no cuenta días por su cuenta.
  const vigencia = await obtenerVigenciaEncuesta(idFactura);
  if (!vigencia) return { estado: ESTADO_ENCUESTA.noEncontrada };
  if (!vigencia.abierta) return { estado: ESTADO_ENCUESTA.vencida, diasParaResponder: vigencia.diasParaResponder };

  const yaRespondioAntes = await SurveyRespondent.exists({ identificacion: cliente.identificacion });
  const primeraVez = !yaRespondioAntes;
  return {
    estado: ESTADO_ENCUESTA.disponible,
    factura,
    cliente,
    lineas: lineasImprimibles(factura),
    primeraVez,
    pedirCelular: primeraVez && !cliente.numeroCelular?.trim(),
  };
}

/** El nombre del local: la sucursal enlazada a la bodega; si no hay, la bodega; si tampoco, "nuestro local". */
async function nombreDeLaSucursal(idBodega: number): Promise<string> {
  const branch = await Branch.findOne({ "pcgerente.idBodega": idBodega }).select("name").lean<{ name: string }>();
  if (branch?.name?.trim()) return branch.name.trim();
  // PCGerente guarda la descripción de la bodega con espacios de relleno ("BOLONCITY GARZOTA ").
  const bodega = (await listarBodegas()).find((item) => item.id === idBodega);
  return bodega?.nombre?.trim() || SUCURSAL_DESCONOCIDA;
}

/** La respuesta del GET público (ver `docs/encuestas/contrato-api.md`). */
export async function encuestaPublica(idFactura: unknown, clave: unknown): Promise<Record<string, unknown>> {
  const link = await resolverLink(idFactura, clave);
  if (link.estado === ESTADO_ENCUESTA.vencida) return { estado: link.estado, diasParaResponder: link.diasParaResponder };
  if (link.estado !== ESTADO_ENCUESTA.disponible) return { estado: link.estado };

  const catalogos: Record<string, unknown> = {
    escalaExperiencia: ESCALA_EXPERIENCIA,
    escalaAtencion: ESCALA_ATENCION,
    escalaCalidad: ESCALA_CALIDAD,
  };
  if (link.primeraVez) catalogos.comoNosConocio = opcionesComoNosConocio();

  return {
    estado: link.estado,
    nombreCliente: primerNombre(link.cliente),
    sucursal: await nombreDeLaSucursal(link.factura.idBodega),
    numeroFactura: link.factura.numeroCompleto,
    productos: link.lineas.map((linea) => ({ idDetalle: linea.idDetalle, descripcion: linea.descripcion, cantidad: linea.cantidad })),
    primeraVez: link.primeraVez,
    ...(link.primeraVez ? { pedirCelular: link.pedirCelular } : {}),
    catalogos,
    reglas: {
      notaMaximaQueExigeComentario: NOTA_MAXIMA_QUE_EXIGE_COMENTARIO,
      maxFotos: MAX_FOTOS_ENCUESTA,
      maxBytesFoto: MAX_BYTES_FOTO_ENCUESTA,
    },
  };
}

// ─── Validación de la respuesta ─────────────────────────────────────────────

export interface RespuestaEncuesta {
  experienciaGeneral: number;
  atencion: number;
  productos: { idDetalle: number; calidad: number }[];
  comentario: string;
  celular: string | null;
  comoNosConocio: { opcion: CanalComoNosConocio; otro: string | null } | null;
}

export interface FotoRecibida {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

function esNota(valor: unknown): valor is number {
  return Number.isInteger(valor) && (valor as number) >= NOTA_MINIMA && (valor as number) <= NOTA_MAXIMA;
}

/**
 * Normaliza el celular al formato de 10 dígitos locales (`09XXXXXXXX`).
 * TODO: confirmar contra `CLIENTE.celular` de BOLONCORP cómo se guarda hoy (con prefijo o sin él).
 */
export function celularLocal(valor: unknown): string | null {
  const telefono = normalizePhone(valor, "593");
  if (!telefono || telefono.code !== "593" || !/^9\d{8}$/.test(telefono.number)) return null;
  return `0${telefono.number}`;
}

/** Lee el campo `datos` del multipart. El back es la autoridad: valida todo otra vez. */
export function leerRespuesta(datosCrudos: unknown, link: EncuestaDisponible): RespuestaEncuesta {
  let datos: Record<string, unknown>;
  try {
    datos = typeof datosCrudos === "string" ? JSON.parse(datosCrudos) : (datosCrudos as Record<string, unknown>);
  } catch {
    throw new EncuestaError(422, "No pudimos leer tus respuestas. Recarga la página y vuelve a enviarlas.");
  }
  if (!datos || typeof datos !== "object") {
    throw new EncuestaError(422, "No pudimos leer tus respuestas. Recarga la página y vuelve a enviarlas.");
  }

  if (!esNota(datos.experienciaGeneral)) {
    throw new EncuestaError(422, "Califica tu experiencia general, de 1 a 5 estrellas.", "experienciaGeneral");
  }
  if (!esNota(datos.atencion)) {
    throw new EncuestaError(422, "Califica la atención, de 1 a 5 estrellas.", "atencion");
  }

  const enviados = Array.isArray(datos.productos) ? (datos.productos as Record<string, unknown>[]) : [];
  const imprimibles = new Set(link.lineas.map((linea) => linea.idDetalle));
  const productos: RespuestaEncuesta["productos"] = [];
  for (const item of enviados) {
    const idDetalle = Number(item?.idDetalle);
    if (!imprimibles.has(idDetalle)) {
      throw new EncuestaError(422, "Ese producto no es de tu pedido. Recarga la página y vuelve a calificar.", "productos");
    }
    if (productos.some((p) => p.idDetalle === idDetalle)) {
      throw new EncuestaError(422, "Calificaste un producto dos veces. Recarga la página y vuelve a calificar.", "productos");
    }
    if (!esNota(item.calidad)) {
      throw new EncuestaError(422, "Califica todos los productos de tu pedido, de 1 a 5 estrellas.", "productos");
    }
    productos.push({ idDetalle, calidad: item.calidad as number });
  }
  if (productos.length !== imprimibles.size) {
    throw new EncuestaError(422, "Califica todos los productos de tu pedido.", "productos");
  }

  const comentario = typeof datos.comentario === "string" ? datos.comentario.trim() : "";
  if (comentario.length > MAX_LONGITUD_COMENTARIO) {
    throw new EncuestaError(422, `Tu comentario puede tener hasta ${MAX_LONGITUD_COMENTARIO} caracteres. Acórtalo un poco.`, "comentario");
  }
  const notas = [datos.experienciaGeneral as number, datos.atencion as number, ...productos.map((p) => p.calidad)];
  if (!comentario && notas.some((n) => n <= NOTA_MAXIMA_QUE_EXIGE_COMENTARIO)) {
    throw new EncuestaError(422, "Cuéntanos qué podemos mejorar: nos ayuda a corregir lo que no salió bien.", "comentario");
  }

  let celular: string | null = null;
  let comoNosConocio: RespuestaEncuesta["comoNosConocio"] = null;
  if (link.primeraVez) {
    if (link.pedirCelular) {
      celular = celularLocal(datos.celular);
      if (!celular) {
        throw new EncuestaError(422, "Escribe tu celular de Ecuador de 10 dígitos, por ejemplo 0991234567.", "celular");
      }
    }
    const canal = (datos.comoNosConocio as { opcion?: unknown; otro?: unknown } | undefined) || {};
    const opcion = String(canal.opcion ?? "");
    if (!(opcion in COMO_NOS_CONOCIO)) {
      throw new EncuestaError(422, "Cuéntanos cómo nos conociste: elige una opción.", "comoNosConocio");
    }
    const otro = typeof canal.otro === "string" ? canal.otro.trim() : "";
    if (opcion === CANAL_OTRO && !otro) {
      throw new EncuestaError(422, "Cuéntanos cómo nos conociste: escribe dónde nos viste.", "comoNosConocio");
    }
    if (otro.length > MAX_LONGITUD_OTRO_CANAL) {
      throw new EncuestaError(422, `Escribe cómo nos conociste en hasta ${MAX_LONGITUD_OTRO_CANAL} caracteres.`, "comoNosConocio");
    }
    comoNosConocio = { opcion: opcion as CanalComoNosConocio, otro: opcion === CANAL_OTRO ? otro : null };
  }

  return {
    experienciaGeneral: datos.experienciaGeneral as number,
    atencion: datos.atencion as number,
    productos,
    comentario,
    celular,
    comoNosConocio,
  };
}

export function validarFotos(fotos: FotoRecibida[]): void {
  if (fotos.length > MAX_FOTOS_ENCUESTA) {
    throw new EncuestaError(422, `Puedes subir hasta ${MAX_FOTOS_ENCUESTA} fotos. Quita alguna y vuelve a enviar.`, "fotos");
  }
  for (const foto of fotos) {
    if (!foto.mimetype.startsWith("image/")) {
      throw new EncuestaError(422, "Solo puedes subir fotos (imágenes). Quita el archivo que no es una foto.", "fotos");
    }
    if (foto.size > MAX_BYTES_FOTO_ENCUESTA) {
      throw new EncuestaError(422, `Cada foto puede pesar hasta ${MAX_BYTES_FOTO_ENCUESTA / 1024 / 1024} MB. Elige una más liviana.`, "fotos");
    }
  }
}

// ─── Guardado ───────────────────────────────────────────────────────────────

let transaccionesSoportadas: boolean | null = null;

/**
 * Atlas (producción y develop) es un replica set y admite transacciones. El Mongo local de pruebas
 * suele correr standalone, donde `withTransaction` falla con "Transaction numbers are only allowed on
 * a replica set member or mongos". Se detecta una vez por instancia.
 */
async function hayTransacciones(): Promise<boolean> {
  if (transaccionesSoportadas !== null) return transaccionesSoportadas;
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
  transaccionesSoportadas = Boolean(hello.setName) || hello.msg === "isdbgrid";
  if (!transaccionesSoportadas) {
    console.warn("[encuestas] Mongo sin replica set: la encuesta y su respondente se guardan sin transacción (solo en local)");
  }
  return transaccionesSoportadas;
}

/**
 * Corre `trabajo` en una transacción cuando la base la admite. Sin replica set (solo el Mongo local)
 * corre sin sesión, y `deshacer` compensa a mano lo que alcanzó a escribirse si algo falla después.
 */
async function enTransaccion<T>(
  trabajo: (session: ClientSession | undefined, escritos: Types.ObjectId[]) => Promise<T>,
  deshacer: (escritos: Types.ObjectId[]) => Promise<void>
): Promise<T> {
  if (await hayTransacciones()) {
    const session = await mongoose.startSession();
    try {
      let resultado: T | undefined;
      await session.withTransaction(async () => {
        resultado = await trabajo(session, []);
      });
      return resultado as T;
    } finally {
      await session.endSession();
    }
  }

  const escritos: Types.ObjectId[] = [];
  try {
    return await trabajo(undefined, escritos);
  } catch (error) {
    await deshacer(escritos).catch((falla) => console.error("[encuestas] no se pudo deshacer el guardado parcial:", falla));
    throw error;
  }
}

function indiceDuplicado(error: unknown): string | null {
  const e = error as { code?: number; keyPattern?: Record<string, unknown> };
  if (e?.code !== 11000) return null;
  return Object.keys(e.keyPattern || {})[0] || "";
}

async function subirFotos(fotos: FotoRecibida[], idFactura: number): Promise<ISurveyFoto[]> {
  if (!fotos.length) return [];
  if (!isCloudinaryConfigured()) {
    throw new EncuestaError(503, "No pudimos subir tus fotos en este momento. Envía la encuesta sin fotos o intenta en unos minutos.", "fotos");
  }
  const subidas: ISurveyFoto[] = [];
  try {
    for (const [indice, foto] of fotos.entries()) {
      const resultado = await uploadToCloudinary(foto.buffer, CARPETA_FOTOS_ENCUESTA, `factura-${idFactura}-${Date.now()}-${indice + 1}`);
      subidas.push({ url: resultado.secure_url, publicId: resultado.public_id });
    }
    return subidas;
  } catch (error) {
    await borrarFotos(subidas);
    console.error("[encuestas] falló la subida a Cloudinary:", error);
    throw new EncuestaError(503, "No pudimos subir tus fotos. Envía la encuesta sin fotos o intenta en unos minutos.", "fotos");
  }
}

async function borrarFotos(fotos: ISurveyFoto[]) {
  await Promise.all(fotos.map((foto) => deleteFromCloudinary(foto.publicId).catch(() => undefined)));
}

function documentoDeEncuesta(link: EncuestaDisponible, respuesta: RespuestaEncuesta, fotos: ISurveyFoto[], primeraVez: boolean): ISurvey {
  const calidadPorLinea = new Map(respuesta.productos.map((p) => [p.idDetalle, p.calidad]));
  const productos: ISurveyProducto[] = link.lineas.map((linea) => ({
    idDetallePcgerente: linea.idDetalle,
    idArticuloPcgerente: linea.idArticulo,
    descripcion: linea.descripcion,
    cantidad: linea.cantidad,
    precioUnitario: linea.precio,
    subtotal: linea.subtotal,
    iva: linea.iva,
    total: linea.total,
    calidad: calidadPorLinea.get(linea.idDetalle)!,
  }));
  return {
    factura: {
      idPcgerente: link.factura.id,
      claveAcceso: link.factura.claveAcceso,
      numeroCompleto: link.factura.numeroCompleto,
      fecha: new Date(`${link.factura.fecha.slice(0, 10)}T00:00:00.000${DESFASE_UTC_NEGOCIO}`),
      idBodega: link.factura.idBodega,
    },
    identificacion: link.cliente.identificacion,
    nombreCliente: link.cliente.razonSocial || "",
    experienciaGeneral: respuesta.experienciaGeneral,
    atencion: respuesta.atencion,
    productos,
    comentario: respuesta.comentario,
    fotos,
    primeraVez,
  };
}

/** Guarda la encuesta (y, la primera vez, su respondente) en una sola unidad. */
async function guardar(link: EncuestaDisponible, respuesta: RespuestaEncuesta, fotos: ISurveyFoto[], primeraVez: boolean) {
  return enTransaccion(
    async (session, escritos) => {
      const [encuesta] = await Survey.create([documentoDeEncuesta(link, respuesta, fotos, primeraVez)], { session });
      escritos.push(encuesta._id);
      if (primeraVez) {
        await SurveyRespondent.create(
          [
            {
              identificacion: link.cliente.identificacion,
              idClientePcgerente: link.cliente.id,
              celular: respuesta.celular,
              celularEscritoEnPcgerenteEn: null,
              comoNosConocio: respuesta.comoNosConocio!,
              primeraEncuesta: encuesta._id,
            },
          ],
          { session }
        );
      }
      return encuesta;
    },
    async (escritos) => {
      await Survey.deleteMany({ _id: { $in: escritos } });
    }
  );
}

/**
 * El POST público. Vuelve a consultar a PCGerente y a verificar clave, estado y vigencia; valida;
 * sube las fotos; guarda; y por último escribe el celular en PCGerente (si falla, queda pendiente
 * para el cron).
 */
export async function responderEncuesta(idFactura: unknown, clave: unknown, datos: unknown, fotosRecibidas: FotoRecibida[]) {
  const link = await resolverLink(idFactura, clave);
  switch (link.estado) {
    case ESTADO_ENCUESTA.disponible:
      break;
    case ESTADO_ENCUESTA.respondida:
      throw new EncuestaError(409, "Ya respondiste esta encuesta. ¡Gracias!");
    case ESTADO_ENCUESTA.vencida:
      throw new EncuestaError(410, `Esta encuesta ya cerró: se puede responder hasta ${link.diasParaResponder} días después de tu compra.`);
    default:
      throw new EncuestaError(404, "No encontramos tu factura. Abre el link tal como llegó en el correo de tu factura.");
  }

  const respuesta = leerRespuesta(datos, link);
  validarFotos(fotosRecibidas);

  const fotos = await subirFotos(fotosRecibidas, link.factura.id);
  let primeraVez = link.primeraVez;
  try {
    try {
      await guardar(link, respuesta, fotos, primeraVez);
    } catch (error) {
      // El mismo cliente nuevo respondió otra factura al mismo tiempo y esa creó el respondente
      // primero: esta queda como "no primera vez" y se descartan su celular y su canal.
      if (!primeraVez || indiceDuplicado(error) !== "identificacion") throw error;
      primeraVez = false;
      await guardar(link, { ...respuesta, celular: null, comoNosConocio: null }, fotos, false);
    }
  } catch (error) {
    await borrarFotos(fotos);
    if (indiceDuplicado(error) === "factura.idPcgerente") {
      throw new EncuestaError(409, "Ya respondiste esta encuesta. ¡Gracias!");
    }
    throw error;
  }

  if (primeraVez && respuesta.celular) {
    await escribirCelularEnPcgerente(link.cliente.identificacion, link.cliente.id, respuesta.celular);
  }
  return { estado: ESTADO_ENCUESTA.respondida };
}

/** Escribe el celular en PCGerente y lo marca como sincronizado. Si falla, queda pendiente. */
async function escribirCelularEnPcgerente(identificacion: string, idCliente: number, celular: string): Promise<boolean> {
  try {
    await actualizarCelularCliente(idCliente, celular);
    await SurveyRespondent.updateOne({ identificacion }, { celularEscritoEnPcgerenteEn: new Date() });
    return true;
  } catch (error) {
    console.error(`[encuestas] el celular del cliente ${idCliente} quedó pendiente de escribir en PCGerente:`, error instanceof Error ? error.message : error);
    return false;
  }
}

/**
 * La corrida del cron: reintenta los celulares pendientes. Si mientras tanto alguien ya le cargó un
 * celular al cliente en PCGerente, no se pisa: el del sitio se descarta (`celular = null`), que es lo
 * mismo que guarda la encuesta cuando PCGerente ya tenía uno.
 */
export async function sincronizarCelularesPendientes() {
  const pendientes = await SurveyRespondent.find({ celular: { $ne: null }, celularEscritoEnPcgerenteEn: null }).limit(50).lean();
  const resumen = { pendientes: pendientes.length, escritos: 0, descartados: 0, fallidos: 0 };
  for (const respondente of pendientes) {
    try {
      const cliente = await obtenerCliente(respondente.idClientePcgerente);
      if (!cliente || cliente.numeroCelular?.trim()) {
        await SurveyRespondent.updateOne({ _id: respondente._id }, { celular: null });
        resumen.descartados++;
        continue;
      }
    } catch (error) {
      console.error("[encuestas] no se pudo leer el cliente para sincronizar su celular:", error instanceof Error ? error.message : error);
      resumen.fallidos++;
      continue;
    }
    const escrito = await escribirCelularEnPcgerente(respondente.identificacion, respondente.idClientePcgerente, respondente.celular!);
    if (escrito) resumen.escritos++;
    else resumen.fallidos++;
  }
  return resumen;
}

// ─── Panel ──────────────────────────────────────────────────────────────────

export interface FiltrosPanel {
  desde?: string;
  hasta?: string;
  soloNotasBajas?: boolean;
  soloPrimeraVez?: boolean;
  q?: string;
}

/** Quién mira el panel: el filtro de `branchScope` y si es un admin de sucursal sin sucursales. */
export interface AlcancePanel {
  branchFilter: Record<string, unknown>;
  sinSucursales: boolean;
}

const PATRON_FECHA = /^\d{4}-\d{2}-\d{2}$/;

function escaparRegex(texto: string) {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Traduce el alcance por sucursal a bodegas de PCGerente. `null` = sin restricción (admin general sin
 * sucursal activa); un arreglo vacío = no ve nada.
 */
async function bodegasDelAlcance(alcance: AlcancePanel): Promise<number[] | null> {
  if (alcance.sinSucursales) return [];
  const filtro = alcance.branchFilter.branch as string | { $in: string[] } | undefined;
  if (filtro === undefined) return null;
  const ids = (typeof filtro === "string" ? [filtro] : filtro.$in).filter((id) => Types.ObjectId.isValid(id));
  const branches = await Branch.find({ _id: { $in: ids }, "pcgerente.idBodega": { $type: "number" } }).select("pcgerente").lean<{ pcgerente: { idBodega: number } }[]>();
  return branches.map((branch) => branch.pcgerente.idBodega);
}

async function filtroDeEncuestas(filtros: FiltrosPanel, alcance: AlcancePanel): Promise<Record<string, unknown>> {
  const match: Record<string, unknown> = {};
  const bodegas = await bodegasDelAlcance(alcance);
  if (bodegas !== null) match["factura.idBodega"] = { $in: bodegas };

  const fecha: Record<string, Date> = {};
  if (filtros.desde && PATRON_FECHA.test(filtros.desde)) fecha.$gte = inicioDelDia(filtros.desde);
  if (filtros.hasta && PATRON_FECHA.test(filtros.hasta)) fecha.$lte = finDelDia(filtros.hasta);
  if (Object.keys(fecha).length) match.createdAt = fecha;

  if (filtros.soloPrimeraVez) match.primeraVez = true;

  const condiciones: Record<string, unknown>[] = [];
  if (filtros.soloNotasBajas) {
    condiciones.push({
      $or: [
        { experienciaGeneral: { $lte: NOTA_MAXIMA_QUE_EXIGE_COMENTARIO } },
        { atencion: { $lte: NOTA_MAXIMA_QUE_EXIGE_COMENTARIO } },
        { "productos.calidad": { $lte: NOTA_MAXIMA_QUE_EXIGE_COMENTARIO } },
      ],
    });
  }
  const q = filtros.q?.trim();
  if (q) {
    const patron = new RegExp(escaparRegex(q), "i");
    condiciones.push({ $or: [{ nombreCliente: patron }, { identificacion: patron }, { "factura.numeroCompleto": patron }] });
  }
  if (condiciones.length) match.$and = condiciones;
  return match;
}

/** Une cada encuesta con la sucursal enlazada a su bodega (el join que reemplaza a copiar la sucursal). */
const ETAPAS_SUCURSAL: PipelineStage.FacetPipelineStage[] = [
  {
    $lookup: {
      from: Branch.collection.name,
      localField: "factura.idBodega",
      foreignField: "pcgerente.idBodega",
      as: "sucursales",
      pipeline: [{ $project: { name: 1 } }],
    },
  },
  { $addFields: { sucursal: { $ifNull: [{ $first: "$sucursales" }, null] } } },
  { $project: { sucursales: 0 } },
];

const redondear = (campo: unknown) => ({ $round: [campo, 2] });

export async function listarEncuestas(filtros: FiltrosPanel, alcance: AlcancePanel, page: number, limit: number) {
  const match = await filtroDeEncuestas(filtros, alcance);
  const [resultado] = await Survey.aggregate([
    { $match: match },
    {
      $facet: {
        items: [
          { $sort: { createdAt: -1 } },
          { $skip: (page - 1) * limit },
          { $limit: limit },
          ...ETAPAS_SUCURSAL,
          {
            $project: {
              createdAt: 1,
              factura: { idPcgerente: 1, numeroCompleto: 1, fecha: 1, idBodega: 1 },
              sucursal: 1,
              nombreCliente: 1,
              identificacion: 1,
              experienciaGeneral: 1,
              atencion: 1,
              promedioCalidad: redondear({ $avg: "$productos.calidad" }),
              tieneComentario: { $gt: [{ $strLenCP: { $ifNull: ["$comentario", ""] } }, 0] },
              cantidadFotos: { $size: { $ifNull: ["$fotos", []] } },
              primeraVez: 1,
            },
          },
        ],
        resumen: [
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              promedioExperiencia: { $avg: "$experienciaGeneral" },
              promedioAtencion: { $avg: "$atencion" },
            },
          },
        ],
        calidad: [{ $unwind: "$productos" }, { $group: { _id: null, promedio: { $avg: "$productos.calidad" } } }],
      },
    },
  ]);

  const resumen = resultado.resumen[0] || { total: 0, promedioExperiencia: null, promedioAtencion: null };
  const dosDecimales = (n: number | null | undefined) => (typeof n === "number" ? Math.round(n * 100) / 100 : null);
  return {
    items: resultado.items,
    total: resumen.total,
    page,
    limit,
    summary: {
      total: resumen.total,
      promedioExperiencia: dosDecimales(resumen.promedioExperiencia),
      promedioAtencion: dosDecimales(resumen.promedioAtencion),
      promedioCalidad: dosDecimales(resultado.calidad[0]?.promedio),
      celularesPendientes: await contarCelularesPendientes(alcance),
    },
  };
}

/** Celulares que la encuesta dejó y todavía no llegaron a PCGerente, dentro del alcance de quien mira. */
async function contarCelularesPendientes(alcance: AlcancePanel): Promise<number> {
  const bodegas = await bodegasDelAlcance(alcance);
  const pipeline: PipelineStage[] = [{ $match: { celular: { $ne: null }, celularEscritoEnPcgerenteEn: null } }];
  if (bodegas !== null) {
    pipeline.push(
      { $lookup: { from: Survey.collection.name, localField: "primeraEncuesta", foreignField: "_id", as: "encuesta" } },
      { $match: { "encuesta.factura.idBodega": { $in: bodegas } } }
    );
  }
  pipeline.push({ $count: "n" });
  const [conteo] = await SurveyRespondent.aggregate(pipeline);
  return conteo?.n ?? 0;
}

function canalDelRespondente(respondente: { comoNosConocio?: { opcion: string; otro: string | null } } | null) {
  if (!respondente?.comoNosConocio) return null;
  const { opcion, otro } = respondente.comoNosConocio;
  return { opcion, etiqueta: COMO_NOS_CONOCIO[opcion as CanalComoNosConocio] ?? opcion, otro };
}

/** Una encuesta completa para el drawer de detalle; `null` si no existe o está fuera del alcance. */
export async function detalleDeEncuesta(id: string, alcance: AlcancePanel) {
  if (!Types.ObjectId.isValid(id)) return null;
  const match = { _id: new Types.ObjectId(id), ...(await filtroDeEncuestas({}, alcance)) };
  const [encuesta] = await Survey.aggregate([
    { $match: match },
    ...ETAPAS_SUCURSAL,
    {
      $lookup: {
        from: SurveyRespondent.collection.name,
        localField: "_id",
        foreignField: "primeraEncuesta",
        as: "respondentes",
      },
    },
  ]);
  if (!encuesta) return null;
  const respondente = encuesta.respondentes[0] ?? null;
  const productos = (encuesta.productos as ISurveyProducto[]).map((p) => ({
    idDetalle: p.idDetallePcgerente,
    descripcion: p.descripcion,
    cantidad: p.cantidad,
    precioUnitario: p.precioUnitario,
    subtotal: p.subtotal,
    iva: p.iva,
    total: p.total,
    calidad: p.calidad,
  }));
  return {
    _id: encuesta._id,
    createdAt: encuesta.createdAt,
    factura: {
      idPcgerente: encuesta.factura.idPcgerente,
      numeroCompleto: encuesta.factura.numeroCompleto,
      fecha: encuesta.factura.fecha,
      idBodega: encuesta.factura.idBodega,
    },
    sucursal: encuesta.sucursal,
    nombreCliente: encuesta.nombreCliente,
    identificacion: encuesta.identificacion,
    experienciaGeneral: encuesta.experienciaGeneral,
    atencion: encuesta.atencion,
    promedioCalidad: productos.length ? Math.round((productos.reduce((s, p) => s + p.calidad, 0) / productos.length) * 100) / 100 : null,
    tieneComentario: Boolean(encuesta.comentario),
    cantidadFotos: encuesta.fotos.length,
    primeraVez: encuesta.primeraVez,
    productos,
    comentario: encuesta.comentario,
    fotos: (encuesta.fotos as ISurveyFoto[]).map((foto) => ({ url: foto.url })),
    respondente: encuesta.primeraVez ? { comoNosConocio: canalDelRespondente(respondente) } : null,
  };
}

// ─── Descarga CSV ───────────────────────────────────────────────────────────

const COLUMNAS_CSV = [
  "Fecha de respuesta",
  "Número de factura",
  "Fecha de factura",
  "Sucursal",
  "Identificación",
  "Cliente",
  "Experiencia general",
  "Atención",
  "Producto",
  "Cantidad",
  "Precio unitario sin IVA",
  "Subtotal",
  "IVA",
  "Total",
  "Calidad",
  "Comentario",
  "Fotos",
  "Primera vez",
  "Cómo nos conoció",
];

function celdaCsv(valor: unknown): string {
  if (valor === null || valor === undefined) return "";
  const texto = String(valor);
  return /[",\r\n]/.test(texto) ? `"${texto.replace(/"/g, '""')}"` : texto;
}

function fechaHoraNegocio(fecha: Date): string {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: ZONA_HORARIA_NEGOCIO,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(fecha);
  const parte = (tipo: string) => partes.find((p) => p.type === tipo)?.value ?? "";
  return `${parte("year")}-${parte("month")}-${parte("day")} ${parte("hour")}:${parte("minute")}`;
}

/**
 * Los datos crudos del panel: una fila por producto calificado, con los mismos filtros y el mismo
 * alcance que la lista. UTF-8 con BOM para que Excel lea bien las tildes.
 */
export async function exportarEncuestasCsv(filtros: FiltrosPanel, alcance: AlcancePanel): Promise<string> {
  const match = await filtroDeEncuestas(filtros, alcance);
  const encuestas = await Survey.aggregate([
    { $match: match },
    { $sort: { createdAt: -1 } },
    ...ETAPAS_SUCURSAL,
    {
      $lookup: {
        from: SurveyRespondent.collection.name,
        localField: "_id",
        foreignField: "primeraEncuesta",
        as: "respondentes",
      },
    },
  ]);

  const filas = [COLUMNAS_CSV.join(",")];
  for (const encuesta of encuestas) {
    const canal = encuesta.primeraVez ? canalDelRespondente(encuesta.respondentes[0] ?? null) : null;
    const textoCanal = canal ? (canal.otro ? `${canal.etiqueta}: ${canal.otro}` : canal.etiqueta) : "";
    for (const producto of encuesta.productos as ISurveyProducto[]) {
      filas.push(
        [
          fechaHoraNegocio(encuesta.createdAt),
          encuesta.factura.numeroCompleto,
          fechaHoraNegocio(encuesta.factura.fecha).slice(0, 10),
          encuesta.sucursal?.name ?? "",
          encuesta.identificacion,
          encuesta.nombreCliente,
          encuesta.experienciaGeneral,
          encuesta.atencion,
          producto.descripcion,
          producto.cantidad,
          producto.precioUnitario,
          producto.subtotal,
          producto.iva,
          producto.total,
          producto.calidad,
          encuesta.comentario,
          encuesta.fotos.length,
          encuesta.primeraVez ? "Sí" : "No",
          textoCanal,
        ]
          .map(celdaCsv)
          .join(",")
      );
    }
  }
  return `﻿${filas.join("\r\n")}\r\n`;
}
