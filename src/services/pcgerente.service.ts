import axios, { AxiosError, AxiosInstance, AxiosRequestConfig } from "axios";
import { env, PcgerenteConfig } from "../config/env";
import { CLAVE_SESION_PCGERENTE, PcgerenteSession } from "../models/PcgerenteSession";

/**
 * Cliente de la API de PCGerente, el ERP donde BOLONCITY factura. El back es el único que habla con
 * PCGerente: el front nunca ve el token ni el tenant.
 *
 * Se autentica con un usuario de servicio (JWT + `X-Tenant-Id`, ver
 * `PCGerente.API/Docs/Integraciones/acceso-integracion-externa.md`). El token se guarda en
 * `PcgerenteSession` porque en serverless la memoria no sobrevive entre invocaciones. Ante un 401 se
 * vuelve a iniciar sesión una sola vez y se reintenta.
 *
 * Cada llamada queda en el log con su status y su duración, nunca con el token.
 */

/** Factura de `GET api/v1/ventas/facturas/{id}`, solo con los campos que usa la encuesta. */
export interface FacturaPcgerente {
  id: number;
  numeroCompleto: string;
  estadoValor: string;
  /** Fecha de emisión, `YYYY-MM-DD`. */
  fecha: string;
  idCliente: number;
  idBodega: number;
  /** Clave de acceso del SRI; cadena vacía si la factura no la tiene (en papel o sin autorizar). */
  claveAcceso: string;
  detalles: DetalleFacturaPcgerente[];
}

/**
 * `GET api/v1/ventas/facturas/{id}/encuesta-satisfaccion`: si la encuesta de la factura sigue abierta. El plazo
 * lo decide PCGerente (configuración 864 de la empresa), no el sitio.
 */
export interface VigenciaEncuestaPcgerente {
  abierta: boolean;
  /** Último día, inclusive, en que se puede responder, `YYYY-MM-DD`. */
  fechaLimite: string;
  diasParaResponder: number;
}

/** Línea de la factura (`DetalleVentaResponse`). */
export interface DetalleFacturaPcgerente {
  idDetalle: number;
  /** `null` en la línea de primer nivel, que es la que se califica; si no, el `idDetalle` del padre. */
  idDetallePadre: number | null;
  idArticulo: number;
  descripcion: string;
  cantidad: number;
  /** Precio unitario sin IVA. */
  precio: number;
  subtotal: number;
  iva: number;
  total: number;
}

/** Cliente de `GET api/v1/cxc/clientes/{id}`. */
export interface ClientePcgerente {
  id: number;
  identificacion: string;
  razonSocial: string;
  email: string | null;
  numeroCelular: string | null;
}

export interface BodegaPcgerente {
  id: number;
  nombre: string;
}

interface LoginPcgerente {
  token: string;
  refreshToken: string;
  expiracion: string;
}

/** La encuesta está apagada en este entorno: faltan las variables `PCGERENTE_*`. */
export class PcgerenteNoConfiguradoError extends Error {
  status = 503;
  constructor() {
    super("La encuesta no está disponible en este momento.");
  }
}

/** PCGerente no respondió o respondió con un error que no es del pedido. */
export class PcgerenteNoDisponibleError extends Error {
  status = 503;
  constructor(public readonly detalle: string) {
    super("No pudimos comunicarnos con el sistema de facturación. Intenta en unos minutos.");
  }
}

const TIMEOUT_MS = 7_000;
/** Margen con el que un token se da por vencido antes de su expiración real. */
const MARGEN_EXPIRACION_MS = 60_000;
/** Las bodegas casi no cambian: se reusan por instancia durante este tiempo. */
const VIGENCIA_CACHE_BODEGAS_MS = 5 * 60_000;
const AGENTE = "IntegracionExterna";
const MEDIA_TYPE_MERGE_PATCH = "application/merge-patch+json";

let cacheBodegas: { expira: number; bodegas: BodegaPcgerente[] } | null = null;

export function isPcgerenteConfigured(): boolean {
  return env.PCGERENTE !== null;
}

function config(): PcgerenteConfig {
  if (!env.PCGERENTE) throw new PcgerenteNoConfiguradoError();
  return env.PCGERENTE;
}

function client(): AxiosInstance {
  const { baseUrl, tenantId } = config();
  return axios.create({
    baseURL: baseUrl.replace(/\/+$/, ""),
    timeout: TIMEOUT_MS,
    headers: { "X-Tenant-Id": tenantId },
  });
}

function statusDe(error: unknown): number | undefined {
  return axios.isAxiosError(error) ? error.response?.status : undefined;
}

function registrar(metodo: string, ruta: string, inicio: number, status: number | string) {
  console.log(`[pcgerente] ${metodo} ${ruta} → ${status} (${Date.now() - inicio} ms)`);
}

async function guardarSesion(login: LoginPcgerente): Promise<string> {
  await PcgerenteSession.findOneAndUpdate(
    { clave: CLAVE_SESION_PCGERENTE },
    { token: login.token, refreshToken: login.refreshToken || "", expiraEn: new Date(login.expiracion) },
    { upsert: true }
  );
  return login.token;
}

async function iniciarSesion(): Promise<string> {
  const { usuario, contrasena } = config();
  const inicio = Date.now();
  try {
    const { data, status } = await client().post<LoginPcgerente>("/api/v1/sesion/login", { usuario, contrasena, agente: AGENTE });
    registrar("POST", "/api/v1/sesion/login", inicio, status);
    return await guardarSesion(data);
  } catch (error) {
    registrar("POST", "/api/v1/sesion/login", inicio, statusDe(error) ?? "sin respuesta");
    throw new PcgerenteNoDisponibleError(
      statusDe(error) === 401
        ? "PCGerente rechazó el usuario de servicio: revisa PCGERENTE_USUARIO y PCGERENTE_CONTRASENA, y que el usuario esté habilitado"
        : `No se pudo iniciar sesión en PCGerente: ${error instanceof Error ? error.message : error}`
    );
  }
}

/** Renueva con el refresh token; si no se puede (la API se reinició y lo olvidó), inicia sesión de cero. */
async function renovarSesion(refreshToken: string): Promise<string> {
  if (!refreshToken) return iniciarSesion();
  const inicio = Date.now();
  try {
    const { data, status } = await client().post<LoginPcgerente>("/api/v1/sesion/refresh", { refreshToken });
    registrar("POST", "/api/v1/sesion/refresh", inicio, status);
    return await guardarSesion(data);
  } catch (error) {
    registrar("POST", "/api/v1/sesion/refresh", inicio, statusDe(error) ?? "sin respuesta");
    return iniciarSesion();
  }
}

async function tokenVigente(): Promise<string> {
  const sesion = await PcgerenteSession.findOne({ clave: CLAVE_SESION_PCGERENTE }).lean();
  if (sesion && sesion.expiraEn.getTime() - MARGEN_EXPIRACION_MS > Date.now()) return sesion.token;
  return sesion ? renovarSesion(sesion.refreshToken) : iniciarSesion();
}

/**
 * Hace una llamada autenticada. Ante un 401 inicia sesión otra vez y reintenta una sola vez. Un 404
 * se devuelve como `null`, porque para la encuesta "no existe" es una respuesta válida y no un fallo.
 */
async function llamar<T>(peticion: AxiosRequestConfig & { method: string; url: string }): Promise<T | null> {
  const ejecutar = async (token: string) => {
    const inicio = Date.now();
    try {
      const { data, status } = await client().request<T>({
        ...peticion,
        headers: { ...peticion.headers, Authorization: `Bearer ${token}` },
      });
      registrar(peticion.method.toUpperCase(), peticion.url, inicio, status);
      return data;
    } catch (error) {
      registrar(peticion.method.toUpperCase(), peticion.url, inicio, statusDe(error) ?? "sin respuesta");
      throw error;
    }
  };

  try {
    try {
      return await ejecutar(await tokenVigente());
    } catch (error) {
      if (statusDe(error) !== 401) throw error;
      return await ejecutar(await iniciarSesion());
    }
  } catch (error) {
    if (error instanceof PcgerenteNoDisponibleError) throw error;
    if (statusDe(error) === 404) return null;
    const respuesta = (error as AxiosError).response?.data;
    throw new PcgerenteNoDisponibleError(
      `${peticion.method.toUpperCase()} ${peticion.url} falló: ${statusDe(error) ?? (error as Error).message} ${respuesta ? JSON.stringify(respuesta).slice(0, 300) : ""}`
    );
  }
}

/** La factura por su id en PCGerente (`MOVIMIENTOCABECERA.id`); `null` si no existe o no es una factura. */
export async function obtenerFactura(idFactura: number): Promise<FacturaPcgerente | null> {
  return llamar<FacturaPcgerente>({ method: "get", url: `/api/v1/ventas/facturas/${idFactura}` });
}

export async function obtenerVigenciaEncuesta(idFactura: number): Promise<VigenciaEncuestaPcgerente | null> {
  return llamar<VigenciaEncuestaPcgerente>({ method: "get", url: `/api/v1/ventas/facturas/${idFactura}/encuesta-satisfaccion` });
}

export async function obtenerCliente(idCliente: number): Promise<ClientePcgerente | null> {
  return llamar<ClientePcgerente>({ method: "get", url: `/api/v1/cxc/clientes/${idCliente}` });
}

/** Las bodegas utilizables, reusadas por instancia durante unos minutos. */
export async function listarBodegas(): Promise<BodegaPcgerente[]> {
  if (cacheBodegas && cacheBodegas.expira > Date.now()) return cacheBodegas.bodegas;
  const respuesta = await llamar<{ datos: BodegaPcgerente[] }>({ method: "get", url: "/api/v1/bodegas" });
  const bodegas = respuesta?.datos ?? [];
  cacheBodegas = { expira: Date.now() + VIGENCIA_CACHE_BODEGAS_MS, bodegas };
  return bodegas;
}

/** Escribe el celular en la ficha del cliente de PCGerente. Lanza si no se pudo. */
export async function actualizarCelularCliente(idCliente: number, celular: string): Promise<void> {
  const resultado = await llamar<unknown>({
    method: "patch",
    url: `/api/v1/cxc/clientes/${idCliente}`,
    data: { numeroCelular: celular },
    headers: { "Content-Type": MEDIA_TYPE_MERGE_PATCH },
  });
  if (resultado === null) {
    throw new PcgerenteNoDisponibleError(`El cliente ${idCliente} ya no existe en PCGerente`);
  }
}
