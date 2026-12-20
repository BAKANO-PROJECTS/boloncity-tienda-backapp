import "dotenv/config";

function required(key: string): string {
  const value = process.env[key]?.trim();
  if (!value) {
    throw new Error(`Missing required env var: ${key}`);
  }
  return value;
}

function optional(key: string, fallback: string): string {
  return process.env[key]?.trim() || fallback;
}

const PCGERENTE_VARIABLES = [
  "PCGERENTE_API_BASE_URL",
  "PCGERENTE_TENANT_ID",
  "PCGERENTE_USUARIO",
  "PCGERENTE_CONTRASENA",
] as const;

export interface PcgerenteConfig {
  baseUrl: string;
  tenantId: string;
  usuario: string;
  contrasena: string;
}

/**
 * Conexión con la API de PCGerente, de donde la encuesta de satisfacción lee la factura, el cliente
 * y las bodegas. Las cuatro variables van juntas o ninguna:
 * - ninguna: la encuesta queda apagada en este entorno (develop, a propósito, para que un deploy de
 *   preview nunca escriba celulares en la base real) y sus rutas públicas responden 503;
 * - todas: la encuesta funciona;
 * - solo algunas: el back no arranca, porque una configuración a medias es un error de quien la cargó.
 */
function pcgerenteConfig(): PcgerenteConfig | null {
  const faltantes = PCGERENTE_VARIABLES.filter((key) => !process.env[key]?.trim());
  if (faltantes.length === PCGERENTE_VARIABLES.length) return null;
  if (faltantes.length > 0) {
    throw new Error(
      `Falta la variable de entorno ${faltantes.join(", ")}. Las variables ${PCGERENTE_VARIABLES.join(", ")} ` +
        "van las cuatro juntas: cárgalas todas para encender la encuesta de satisfacción, o bórralas todas para apagarla."
    );
  }
  return {
    baseUrl: required("PCGERENTE_API_BASE_URL"),
    tenantId: required("PCGERENTE_TENANT_ID"),
    usuario: required("PCGERENTE_USUARIO"),
    contrasena: required("PCGERENTE_CONTRASENA"),
  };
}

export const env = {
  PORT: Number(optional("PORT", "8101")),
  NODE_ENV: optional("NODE_ENV", "development"),
  APP_ENV: optional("APP_ENV", "local"),
  DB_URI: required("DB_URI"),
  JWT_SECRET: required("JWT_SECRET"),
  PAYPHONE_TOKEN: optional("PAYPHONE_TOKEN", ""),
  PAYPHONE_STORE_ID: optional("PAYPHONE_STORE_ID", ""),
  /**
   * MODO PRUEBAS SOLO PARA EL BOT DE WHATSAPP. Con BOT_PAYPHONE_TEST=1 los pedidos del bot se cobran con la
   * aplicación de PRUEBAS de PayPhone (aprueba sin cobrar de verdad); la WEB sigue con las credenciales de
   * producción. Si falta el token de prueba, el interruptor se ignora y todo sigue como siempre.
   */
  PAYPHONE_TEST_TOKEN: optional("PAYPHONE_TEST_TOKEN", ""),
  PAYPHONE_TEST_STORE_ID: optional("PAYPHONE_TEST_STORE_ID", ""),
  BOT_PAYPHONE_TEST: optional("BOT_PAYPHONE_TEST", ""),
  RESEND_API_KEY: optional("RESEND_API_KEY", ""),
  RESEND_FROM_EMAIL: optional("RESEND_FROM_EMAIL", "Boloncity <team@boloncity.com>"),
  PICKER_MASTER_KEY: optional("PICKER_MASTER_KEY", ""),
  GOOGLE_MAPS_API_KEY: optional("GOOGLE_MAPS_API_KEY", ""),
  GEMINI_API_KEY: optional("GEMINI_API_KEY", ""),
  GEMINI_MODEL: optional("GEMINI_MODEL", "gemini-2.5-flash"),
  CLOUDINARY_URL: optional("CLOUDINARY_URL", ""),
  CLOUDINARY_CLOUD_NAME: optional("CLOUDINARY_CLOUD_NAME", ""),
  CLOUDINARY_API_KEY: optional("CLOUDINARY_API_KEY", ""),
  CLOUDINARY_API_SECRET: optional("CLOUDINARY_API_SECRET", ""),
  PICKER_ENV: optional("PICKER_ENV", "development"),
  PICKER_API_BASE_URL: optional("PICKER_API_BASE_URL", "https://dev-api.pickerexpress.com/api"),
  SLACK_ERROR_WEBHOOK: optional("SLACK_ERROR_WEBHOOK", ""),
  // Meta (Facebook) Pixel + Conversions API. El pixel id no es secreto (viaja en el
  // navegador); el access token SI: solo vive aqui y en las env vars de Vercel.
  META_PIXEL_ID: optional("META_PIXEL_ID", ""),
  META_CAPI_ACCESS_TOKEN: optional("META_CAPI_ACCESS_TOKEN", ""),
  // Se llena solo mientras se usa "Probar eventos" en el Events Manager. En
  // produccion debe quedar vacio, si no los eventos no cuentan como reales.
  META_TEST_EVENT_CODE: optional("META_TEST_EVENT_CODE", ""),
  // TikTok Pixel + Events API. Mismo trato que Meta: el id es publico, el token no.
  TIKTOK_PIXEL_ID: optional("TIKTOK_PIXEL_ID", ""),
  TIKTOK_ACCESS_TOKEN: optional("TIKTOK_ACCESS_TOKEN", ""),
  // Solo para "Test events" del Events Manager de TikTok. VACIO en produccion.
  TIKTOK_TEST_EVENT_CODE: optional("TIKTOK_TEST_EVENT_CODE", ""),
  /** `null` cuando la encuesta de satisfacción está apagada en este entorno. */
  PCGERENTE: pcgerenteConfig(),
  FRONTEND_URLS: {
    local: "http://localhost:5173",
    tunnel: "https://testing-storybrand-frontend.bakano.ec",
    develop: "https://dev.boloncity.com",
    production: "https://boloncity.com",
  } as const,
} as const;

export function getFrontendUrl(appEnv = env.APP_ENV) {
  return env.FRONTEND_URLS[appEnv as keyof typeof env.FRONTEND_URLS] || env.FRONTEND_URLS.local;
}

export function getPayphoneResponseUrl(appEnv = env.APP_ENV) {
  return `${getFrontendUrl(appEnv)}/checkout/response`;
}
