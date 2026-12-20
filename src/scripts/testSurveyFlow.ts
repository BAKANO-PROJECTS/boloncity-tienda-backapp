/**
 * Prueba de punta a punta de la encuesta de satisfacción contra un PCGerente SIMULADO.
 *
 * Levanta un servidor falso de la API de PCGerente (login, factura, cliente, bodegas, PATCH del
 * celular) con las facturas del ejemplo de P09 del plan, y el back real sobre una base Mongo
 * aparte (`boloncity-test-encuestas`, que se borra al empezar). No toca la base de desarrollo ni
 * PCGerente de verdad. Las fotos sí se suben a la cuenta de Cloudinary de `CLOUDINARY_URL` y se
 * borran al terminar.
 *
 *   PowerShell: $env:CLOUDINARY_URL = [Environment]::GetEnvironmentVariable('cloudinary-url','User')
 *   pnpm ts-node --transpile-only src/scripts/testSurveyFlow.ts
 */
import "dotenv/config";
import express from "express";
import http from "http";
import jwt from "jsonwebtoken";
import { AddressInfo } from "net";

const PUERTO_MOCK = 4099;
const DB_PRUEBA = "mongodb://localhost:27017/boloncity-test-encuestas";

process.env.DB_URI = DB_PRUEBA;
process.env.PCGERENTE_API_BASE_URL = `http://localhost:${PUERTO_MOCK}/`;
process.env.PCGERENTE_TENANT_ID = "boloncity";
process.env.PCGERENTE_USUARIO = "ENCUESTA_WEB";
process.env.PCGERENTE_CONTRASENA = "secreto";
process.env.CRON_SECRET = "cron-de-prueba";
process.env.SLACK_ERROR_WEBHOOK = "";

// ─── PCGerente simulado ──────────────────────────────────────────────────────

const hoy = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Guayaquil" }).format(new Date());
const haceDias = (n: number) => {
  const d = new Date(`${hoy()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};
const clave = (id: number) => `${"1".repeat(39)}${String(id).padStart(10, "0")}`;

interface Cliente { id: number; identificacion: string; razonSocial: string; email: string; numeroCelular: string | null }
const clientes: Record<number, Cliente> = {
  9012: { id: 9012, identificacion: "0912345678", razonSocial: "PEREZ GARCIA MARIA JOSE", email: "maria@x.com", numeroCelular: null },
  9013: { id: 9013, identificacion: "0912345679", razonSocial: "LOPEZ RUIZ JUAN", email: "juan@x.com", numeroCelular: "0987654321" },
  9014: { id: 9014, identificacion: "0912345680", razonSocial: "CONCURRENTE UNO ANA", email: "ana@x.com", numeroCelular: null },
  9015: { id: 9015, identificacion: "0912345681", razonSocial: "DOBLE CLIC PEDRO", email: "p@x.com", numeroCelular: "0981111111" },
  9016: { id: 9016, identificacion: "0912345682", razonSocial: "SIN RED LUIS", email: "l@x.com", numeroCelular: null },
  9017: { id: 9017, identificacion: "0992345683001", razonSocial: "EMPRESA SA", email: "e@x.com", numeroCelular: "042222222" },
  1: { id: 1, identificacion: "9999999999999", razonSocial: "CONSUMIDOR FINAL", email: "", numeroCelular: null },
};

const lineasCombo = [
  { idDetalle: 551001, idDetallePadre: null, idArticulo: 77, descripcion: "BOLÓN MIXTO", cantidad: 2, precio: 3.5, subtotal: 7, iva: 1.05, total: 8.05 },
  { idDetalle: 551004, idDetallePadre: null, idArticulo: 90, descripcion: "COMBO DESAYUNO", cantidad: 1, precio: 6, subtotal: 6, iva: 0.9, total: 6.9 },
  { idDetalle: 551005, idDetallePadre: 551004, idArticulo: 12, descripcion: "CAFÉ", cantidad: 1, precio: 0, subtotal: 0, iva: 0, total: 0 },
];
const unaLinea = (id: number) => [{ idDetalle: id * 10, idDetallePadre: null, idArticulo: 5, descripcion: "TIGRILLO", cantidad: 1, precio: 4, subtotal: 4, iva: 0.6, total: 4.6 }];

const facturas: Record<number, Record<string, unknown>> = {};
function factura(id: number, idCliente: number, extra: Record<string, unknown> = {}) {
  facturas[id] = {
    id, numeroCompleto: `003-002-${String(id).padStart(9, "0")}`, estadoValor: "A", fecha: hoy(),
    idCliente, idBodega: 3, claveAcceso: clave(id), detalles: unaLinea(id), ...extra,
  };
}
factura(184522, 9012, { detalles: lineasCombo });
factura(184523, 9012);
factura(184524, 9012, { estadoValor: "I" });
factura(184525, 1);
factura(184526, 9013, { fecha: haceDias(31) });
factura(184527, 9013, { fecha: haceDias(30) });
factura(184528, 9013);
factura(184529, 9014);
factura(184530, 9014);
factura(184531, 9015);
factura(184532, 9016);
factura(184533, 9017, { idBodega: 99 });
factura(184534, 9015, { claveAcceso: "" });
factura(184535, 9015, { idBodega: 5 });

const estado = { logins: 0, tokenValido: "", patchCaido: false, patches: [] as string[], diasParaResponder: 30 };

function mockPcgerente() {
  const app = express();
  app.use(express.json({ type: ["application/json", "application/merge-patch+json"] }));
  app.use((req, res, next) => {
    if (req.headers["x-tenant-id"] !== "boloncity") return void res.status(400).json({ error: "tenant" });
    next();
  });
  app.post("/api/v1/sesion/login", (req, res) => {
    if (req.body.usuario !== "ENCUESTA_WEB" || req.body.contrasena !== "secreto") return void res.status(401).end();
    estado.logins++;
    estado.tokenValido = `tok-${estado.logins}`;
    res.json({ token: estado.tokenValido, refreshToken: `ref-${estado.logins}`, expiracion: new Date(Date.now() + 3600_000).toISOString() });
  });
  app.post("/api/v1/sesion/refresh", (_req, res) => void res.status(401).end());
  app.use((req, res, next) => {
    if (req.headers.authorization !== `Bearer ${estado.tokenValido}`) return void res.status(401).end();
    next();
  });
  app.get("/api/v1/ventas/facturas/:id", (req, res) => {
    const f = facturas[Number(req.params.id)];
    if (!f) return void res.status(404).end();
    res.json(f);
  });
  // Replica la regla de PCGerente: abierta hasta la fecha de emisión más `diasParaResponder`, inclusive.
  app.get("/api/v1/ventas/facturas/:id/encuesta-satisfaccion", (req, res) => {
    const f = facturas[Number(req.params.id)];
    if (!f) return void res.status(404).end();
    const limite = new Date(`${String(f.fecha).slice(0, 10)}T12:00:00Z`);
    limite.setUTCDate(limite.getUTCDate() + estado.diasParaResponder);
    const fechaLimite = limite.toISOString().slice(0, 10);
    res.json({ abierta: hoy() <= fechaLimite, fechaLimite, diasParaResponder: estado.diasParaResponder });
  });
  app.get("/api/v1/cxc/clientes/:id", (req, res) => {
    const c = clientes[Number(req.params.id)];
    if (!c) return void res.status(404).end();
    res.json(c);
  });
  app.get("/api/v1/bodegas", (_req, res) => void res.json({ datos: [{ id: 3, nombre: "KENNEDY" }, { id: 5, nombre: "CENTRO" }], total: 2, limite: 100, desplazamiento: 0, tieneMas: false }));
  app.patch("/api/v1/cxc/clientes/:id", (req, res) => {
    if (estado.patchCaido) return void res.status(500).end();
    if (req.headers["content-type"] !== "application/merge-patch+json") return void res.status(415).end();
    const c = clientes[Number(req.params.id)];
    if (!c) return void res.status(404).end();
    c.numeroCelular = req.body.numeroCelular;
    estado.patches.push(`${c.id}:${req.body.numeroCelular}`);
    res.json(c);
  });
  return new Promise<http.Server>((resolve) => {
    const server = app.listen(PUERTO_MOCK, () => resolve(server));
  });
}

// ─── Utilidades de prueba ────────────────────────────────────────────────────

const resultados: { caso: string; ok: boolean; detalle: string }[] = [];
function verificar(caso: string, condicion: boolean, detalle: unknown) {
  resultados.push({ caso, ok: condicion, detalle: typeof detalle === "string" ? detalle : JSON.stringify(detalle).slice(0, 300) });
}

const PNG_1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

async function main() {
  const mongoose = (await import("mongoose")).default;
  const { dbConnect } = await import("../config/mongo");
  await dbConnect();
  await mongoose.connection.dropDatabase();

  const { createApp } = await import("../app");
  const { Branch } = await import("../models/Branch");
  const { Survey } = await import("../models/Survey");
  const { SurveyRespondent } = await import("../models/SurveyRespondent");
  const { deleteFromCloudinary } = await import("../services/cloudinary.service");
  const { env } = await import("../config/env");

  const mock = await mockPcgerente();
  const { server } = createApp();
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const base = `http://localhost:${(server.address() as AddressInfo).port}/api/surveys`;

  const kennedy = await Branch.create({ name: "Boloncity Kennedy", slug: "kennedy", pcgerente: { idBodega: 3 } });
  const centro = await Branch.create({ name: "Boloncity Centro", slug: "centro", pcgerente: { idBodega: 5 } });
  const garzota = await Branch.create({ name: "Boloncity Garzota", slug: "garzota" });
  const token = (payload: Record<string, unknown>) => `Bearer ${jwt.sign({ userId: "x", email: "x@x.com", ...payload }, env.JWT_SECRET)}`;
  const admin = token({ accountType: "admin", allBranches: true, branches: [] });
  const adminKennedy = token({ accountType: "branch_admin", allBranches: false, branches: [String(kennedy._id)] });
  const adminSinSucursal = token({ accountType: "branch_admin", allBranches: false, branches: [] });
  const cliente = token({ accountType: "customer" });

  const get = async (id: number | string, c: string = clave(Number(id))) => {
    const r = await fetch(`${base}/${id}?clave=${c}`);
    return { status: r.status, body: await r.json() };
  };
  const post = async (id: number, datos: unknown, fotos: { buffer: Buffer; type: string; name: string }[] = []) => {
    const form = new FormData();
    form.append("datos", JSON.stringify(datos));
    for (const f of fotos) form.append("fotos", new Blob([new Uint8Array(f.buffer)], { type: f.type }), f.name);
    const r = await fetch(`${base}/${id}?clave=${clave(id)}`, { method: "POST", body: form });
    return { status: r.status, body: await r.json() };
  };
  const panel = async (ruta: string, auth: string, headers: Record<string, string> = {}) => {
    const r = await fetch(`${base}${ruta}`, { headers: { Authorization: auth, ...headers } });
    const texto = await r.text();
    let body: any = texto;
    try { body = JSON.parse(texto); } catch { /* CSV */ }
    return { status: r.status, body, headers: r.headers };
  };
  const simple = (id: number, nota = 5) => ({ experienciaGeneral: nota, atencion: nota, productos: [{ idDetalle: id * 10, calidad: nota }], comentario: "" });

  // 12 — primera vez sin celular
  const c12 = await get(184522);
  verificar("12 primera vez sin celular", c12.body.estado === "disponible" && c12.body.primeraVez === true && c12.body.pedirCelular === true &&
    c12.body.productos.length === 2 && c12.body.catalogos.comoNosConocio?.length === 11 && c12.body.nombreCliente === "Maria" &&
    c12.body.sucursal === "Boloncity Kennedy" && !("email" in c12.body) && !JSON.stringify(c12.body).includes("maria@x.com"), c12.body);

  // 26 — comentario obligatorio con nota ≤ 3
  const c26 = await post(184522, { experienciaGeneral: 5, atencion: 5, productos: [{ idDetalle: 551001, calidad: 3 }, { idDetalle: 551004, calidad: 5 }], comentario: "", celular: "0991234567", comoNosConocio: { opcion: "instagram" } });
  verificar("26 nota 3 sin comentario → 422", c26.status === 422 && c26.body.campo === "comentario", c26);

  // 27 — ítem sin calificar / ítem ajeno / hijo de receta
  const c27a = await post(184522, { experienciaGeneral: 5, atencion: 5, productos: [{ idDetalle: 551001, calidad: 4 }], comentario: "", celular: "0991234567", comoNosConocio: { opcion: "instagram" } });
  const c27b = await post(184522, { experienciaGeneral: 5, atencion: 5, productos: [{ idDetalle: 551001, calidad: 4 }, { idDetalle: 551005, calidad: 4 }], comentario: "", celular: "0991234567", comoNosConocio: { opcion: "instagram" } });
  verificar("27 ítem faltante y ítem hijo → 422", c27a.status === 422 && c27b.status === 422 && c27b.body.message.includes("no es de tu pedido"), [c27a, c27b]);

  // 32 — "otro" sin texto
  const c32 = await post(184522, { experienciaGeneral: 5, atencion: 5, productos: [{ idDetalle: 551001, calidad: 4 }, { idDetalle: 551004, calidad: 4 }], comentario: "", celular: "0991234567", comoNosConocio: { opcion: "otro", otro: " " } });
  verificar("32 otro sin texto → 422", c32.status === 422 && c32.body.campo === "comoNosConocio", c32);

  // 28 — cuatro fotos, una enorme, un archivo que no es imagen
  const cuatro = Array.from({ length: 4 }, (_, i) => ({ buffer: PNG_1x1, type: "image/png", name: `f${i}.png` }));
  const c28a = await post(184522, {}, cuatro);
  const c28b = await post(184522, {}, [{ buffer: Buffer.alloc(11 * 1024 * 1024), type: "image/jpeg", name: "grande.jpg" }]);
  const valido = { experienciaGeneral: 5, atencion: 5, productos: [{ idDetalle: 551001, calidad: 4 }, { idDetalle: 551004, calidad: 4 }], comentario: "", celular: "0991234567", comoNosConocio: { opcion: "instagram" } };
  const c28c = await post(184522, valido, [{ buffer: Buffer.from("hola"), type: "text/plain", name: "nota.txt" }]);
  verificar("28 fotos fuera de regla → 422", [c28a, c28b, c28c].every((r) => r.status === 422 && r.body.campo === "fotos") && (await Survey.countDocuments()) === 0, [c28a, c28b, c28c]);

  // 13 — guarda, con importes y celular escrito en PCGerente
  const conFoto = !!env.CLOUDINARY_URL;
  const c13 = await post(184522, { ...valido, celular: "+593 99 123 4567" }, conFoto ? [{ buffer: PNG_1x1, type: "image/png", name: "plato.png" }] : []);
  const s13 = await Survey.findOne({ "factura.idPcgerente": 184522 }).lean();
  const r13 = await SurveyRespondent.findOne({ identificacion: "0912345678" }).lean();
  const bolon = s13?.productos.find((p) => p.idDetallePcgerente === 551001);
  verificar("13 guarda con importes y celular a PCGerente", c13.status === 201 && s13?.primeraVez === true && s13.productos.length === 2 &&
    bolon?.precioUnitario === 3.5 && bolon.subtotal === 7 && bolon.iva === 1.05 && bolon.total === 8.05 && s13.factura.idBodega === 3 &&
    r13?.celular === "0991234567" && !!r13.celularEscritoEnPcgerenteEn && clientes[9012].numeroCelular === "0991234567" &&
    (!conFoto || s13.fotos.length === 1), { c13, s13, r13, conFoto });
  verificar("14 sin correo en el respondente", r13 !== null && !("correoContacto" in (r13 as object)) && !JSON.stringify(r13).includes("maria@x.com"), r13);

  // 17 — reabrir y reenviar
  const c17a = await get(184522);
  const c17b = await post(184522, valido);
  verificar("17 respondida y POST 409", c17a.body.estado === "respondida" && c17b.status === 409, [c17a, c17b]);

  // 15 — mismo cliente, otra factura
  const c15 = await get(184523);
  const p15 = await post(184523, simple(184523));
  const s15 = await Survey.findOne({ "factura.idPcgerente": 184523 }).lean();
  verificar("15 no primera vez", c15.body.primeraVez === false && !("pedirCelular" in c15.body) && !c15.body.catalogos.comoNosConocio && p15.status === 201 && s15?.primeraVez === false, { c15, p15 });

  // 16 — primera vez con celular ya en PCGerente
  const c16 = await get(184528);
  const p16 = await post(184528, { ...simple(184528), comoNosConocio: { opcion: "otro", otro: "Un letrero" } });
  const r16 = await SurveyRespondent.findOne({ identificacion: "0912345679" }).lean();
  verificar("16 no pide celular", c16.body.pedirCelular === false && p16.status === 201 && r16?.celular === null && clientes[9013].numeroCelular === "0987654321" && r16?.comoNosConocio.otro === "Un letrero", { c16, r16 });

  // 18 — clave ajena o ausente
  const c18a = await get(184528, clave(184529));
  const c18b = await fetch(`${base}/184529`).then((r) => r.json());
  const c18c = await get(184529, clave(184528));
  verificar("18 clave que no es la suya → noEncontrada", c18a.body.estado === "noEncontrada" && c18b.estado === "noEncontrada" && c18c.body.estado === "noEncontrada", [c18a, c18b, c18c]);

  // 19 / 21 / 22 / 24
  const c19 = await get(184524);
  const c21 = await get(184525);
  const c22a = await get(184527);
  const c22b = await get(184526);
  const c24 = await get(999999);
  const c10 = await get(184534, clave(184534));
  verificar("19 anulada", c19.body.estado === "anulada", c19);
  verificar("21 consumidor final → noDisponible", c21.body.estado === "noDisponible", c21);
  verificar("22 30 días abre, 31 cerrada", c22a.body.estado === "disponible" && c22b.body.estado === "vencida" && c22b.body.diasParaResponder === 30, [c22a.body, c22b.body]);
  // El plazo lo decide PCGerente: con 31 días, la de hace 31 días vuelve a abrir.
  estado.diasParaResponder = 31;
  const c22c = await get(184526);
  estado.diasParaResponder = 30;
  verificar("22b el plazo configurado manda", c22c.body.estado === "disponible", c22c.body);
  verificar("24 id inexistente → noEncontrada", c24.body.estado === "noEncontrada", c24);
  verificar("factura sin clave de acceso → noEncontrada", c10.body.estado === "noEncontrada", c10);

  // 20 — anulada después de responder
  facturas[184522].estadoValor = "I";
  const c20 = await get(184522);
  facturas[184522].estadoValor = "A";
  verificar("20 anulada después de responder → respondida", c20.body.estado === "respondida", c20);

  // 23 — venció entre el GET y el POST
  facturas[184527].fecha = haceDias(31);
  const c23 = await post(184527, simple(184527));
  verificar("23 POST vencida → 410", c23.status === 410, c23);

  // 29 — dos POST simultáneos de la misma factura
  const datos29 = { ...simple(184531), comoNosConocio: { opcion: "facebook" } };
  const [a29, b29] = await Promise.all([post(184531, datos29), post(184531, datos29)]);
  verificar("29 uno 201, otro 409", [a29.status, b29.status].sort().join() === "201,409" && (await Survey.countDocuments({ "factura.idPcgerente": 184531 })) === 1, [a29, b29]);

  // 30 — el mismo cliente nuevo, dos facturas a la vez
  const datos30 = (id: number) => ({ ...simple(id), celular: "0992222222", comoNosConocio: { opcion: "tiktok" } });
  const [a30, b30] = await Promise.all([post(184529, datos30(184529)), post(184530, datos30(184530))]);
  const s30 = await Survey.find({ identificacion: "0912345680" }).lean();
  verificar("30 los dos 201, un respondente", a30.status === 201 && b30.status === 201 && (await SurveyRespondent.countDocuments({ identificacion: "0912345680" })) === 1 &&
    s30.length === 2 && s30.filter((s) => s.primeraVez).length === 1, { a30, b30, primeras: s30.map((s) => s.primeraVez) });

  // 31 — el PATCH falla y el cron lo reintenta
  estado.patchCaido = true;
  const p31 = await post(184532, { ...simple(184532), celular: "0993333333", comoNosConocio: { opcion: "google" } });
  const r31a = await SurveyRespondent.findOne({ identificacion: "0912345682" }).lean();
  const panel41a = await panel("/", admin);
  estado.patchCaido = false;
  const cronSinSecreto = await fetch(`${base}/cron/sync-celulares`);
  const cron = await fetch(`${base}/cron/sync-celulares`, { headers: { Authorization: "Bearer cron-de-prueba" } }).then((r) => r.json());
  const r31b = await SurveyRespondent.findOne({ identificacion: "0912345682" }).lean();
  const panel41b = await panel("/", admin);
  verificar("31 PATCH caído queda pendiente y el cron lo escribe", p31.status === 201 && r31a?.celularEscritoEnPcgerenteEn === null && cronSinSecreto.status === 401 &&
    cron.escritos === 1 && !!r31b?.celularEscritoEnPcgerenteEn && clientes[9016].numeroCelular === "0993333333", { p31, cron });
  verificar("41 contador de celulares pendientes 1 → 0", panel41a.body.summary.celularesPendientes === 1 && panel41b.body.summary.celularesPendientes === 0, [panel41a.body.summary, panel41b.body.summary]);

  // 33 — token vencido
  estado.tokenValido = "otro-token";
  const loginsAntes = estado.logins;
  const c33 = await get(184535);
  verificar("33 token vencido: vuelve a iniciar sesión", c33.body.estado === "disponible" && estado.logins === loginsAntes + 1, { c33: c33.body.estado, logins: estado.logins - loginsAntes });

  // 33b — bodega que ya no está en PCGerente
  const c33b = await get(184533);
  const p33b = await post(184533, { ...simple(184533), comoNosConocio: { opcion: "rappi" } });
  verificar("33b bodega deshabilitada → nuestro local", c33b.body.sucursal === "nuestro local" && p33b.status === 201, [c33b.body.sucursal, p33b]);
  await post(184535, simple(184535));

  // 34 / 35 / 36 / 37 / 38 / 42
  const l34 = await panel("/", admin);
  const total = await Survey.countDocuments();
  const [manual] = await Survey.aggregate([{ $group: { _id: null, e: { $avg: "$experienciaGeneral" } } }]);
  verificar("34 admin ve todas con promedios", l34.status === 200 && l34.body.total === total && Math.abs(l34.body.summary.promedioExperiencia - Math.round(manual.e * 100) / 100) < 0.001, l34.body.summary);
  const l35 = await panel("/", adminKennedy);
  const l35b = await panel("/", adminKennedy, { "X-Branch-Id": String(centro._id) });
  const deKennedy = await Survey.countDocuments({ "factura.idBodega": 3 });
  verificar("35 branch_admin solo Kennedy, aunque pida Centro", l35.body.total === deKennedy && l35b.body.total === deKennedy && l35.body.items.every((i: any) => i.factura.idBodega === 3), [l35.body.total, l35b.body.total, deKennedy]);
  const l36 = await panel("/", adminSinSucursal);
  verificar("36 branch_admin sin sucursales no ve nada", l36.body.total === 0, l36.body.total);
  const sinEnlace = l34.body.items.find((i: any) => i.factura.idBodega === 99);
  await Branch.updateOne({ _id: garzota._id }, { pcgerente: { idBodega: 99 } });
  const l37 = await panel("/", admin);
  verificar("37 bodega sin enlazar, después enlazada", sinEnlace?.sucursal === null && l37.body.items.find((i: any) => i.factura.idBodega === 99)?.sucursal?.name === "Boloncity Garzota", sinEnlace);
  await Branch.updateOne({ _id: kennedy._id }, { pcgerente: { idBodega: null } });
  await Branch.updateOne({ _id: centro._id }, { pcgerente: { idBodega: 3 } });
  const l38 = await panel("/", admin);
  verificar("38 re-enlace mueve también las viejas", l38.body.items.filter((i: any) => i.factura.idBodega === 3).every((i: any) => i.sucursal?.name === "Boloncity Centro"), l38.body.items.map((i: any) => i.sucursal?.name));
  await Branch.updateOne({ _id: centro._id }, { pcgerente: { idBodega: 5 } });
  await Branch.updateOne({ _id: kennedy._id }, { pcgerente: { idBodega: 3 } });
  const l42a = await panel("/", cliente);
  const l42b = await fetch(`${base}/export.csv`);
  verificar("42 customer y anónimo → 403/401", l42a.status === 403 && l42b.status === 401, [l42a.status, l42b.status]);

  // 39 — detalle
  const s39 = await Survey.findOne({ "factura.idPcgerente": 184522 }).lean();
  const d39 = await panel(`/${s39!._id}/detalle`, admin);
  verificar("39 detalle con ítems, importes y canal", d39.status === 200 && d39.body.productos.length === 2 && d39.body.productos[0].total !== undefined &&
    d39.body.respondente?.comoNosConocio?.etiqueta === "Instagram" && (!conFoto || d39.body.fotos.length === 1), d39.body);
  const d39b = await panel(`/${s39!._id}/detalle`, adminSinSucursal);
  verificar("39 detalle fuera del alcance → 404", d39b.status === 404, d39b.status);

  // 40 — solo notas bajas
  await post(184527, simple(184527)).catch(() => undefined);
  const s40 = await Survey.findOne({ "factura.idPcgerente": 184528 });
  await Survey.updateOne({ _id: s40!._id }, { atencion: 2 });
  const l40 = await panel("/?soloNotasBajas=true", admin);
  const bajas = await Survey.countDocuments({ $or: [{ experienciaGeneral: { $lte: 3 } }, { atencion: { $lte: 3 } }, { "productos.calidad": { $lte: 3 } }] });
  verificar("40 filtro notas ≤ 3", bajas >= 1 && l40.body.total === bajas, [l40.body.total, bajas]);

  // 43 / 44 — CSV
  const csv = await panel("/export.csv?soloNotasBajas=true", admin);
  const lineas = String(csv.body).replace(/^﻿/, "").trim().split(/\r\n/);
  const productosBajos = (await Survey.find({ $or: [{ experienciaGeneral: { $lte: 3 } }, { atencion: { $lte: 3 } }, { "productos.calidad": { $lte: 3 } }] }).lean()).reduce((n, s) => n + s.productos.length, 0);
  const bytes = new Uint8Array(await (await fetch(`${base}/export.csv?soloNotasBajas=true`, { headers: { Authorization: admin } })).arrayBuffer());
  const conBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  verificar("43 CSV con BOM, una fila por producto filtrado", conBom && csv.headers.get("content-type")?.includes("text/csv") === true && lineas.length - 1 === productosBajos, { filas: lineas.length - 1, productosBajos, cabecera: lineas[0] });
  const csvK = await panel("/export.csv", adminKennedy, { "X-Branch-Id": String(centro._id) });
  const filasK = String(csvK.body).replace(/^﻿/, "").trim().split(/\r\n/).slice(1);
  verificar("44 CSV del branch_admin solo Kennedy", filasK.length > 0 && filasK.every((f) => f.includes("Boloncity Kennedy")), filasK.slice(0, 2));

  // bodegas para el combo
  const bod = await panel("/bodegas-pcgerente", admin);
  const bodK = await panel("/bodegas-pcgerente", adminKennedy);
  verificar("bodegas-pcgerente solo admin general", bod.status === 200 && bod.body.length === 2 && bodK.status === 403, [bod.status, bodK.status]);

  // Limpieza de Cloudinary
  for (const s of await Survey.find({ "fotos.0": { $exists: true } }).lean()) {
    for (const f of s.fotos) await deleteFromCloudinary(f.publicId).catch(() => undefined);
  }

  const fallidos = resultados.filter((r) => !r.ok);
  for (const r of resultados) console.log(`${r.ok ? "PASA " : "FALLA"}  ${r.caso}${r.ok ? "" : `\n        ${r.detalle}`}`);
  console.log(`\n${resultados.length - fallidos.length}/${resultados.length} verificaciones pasan`);

  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  server.close();
  mock.close();
  process.exit(fallidos.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
