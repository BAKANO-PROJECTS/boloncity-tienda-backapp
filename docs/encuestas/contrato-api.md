# Encuesta de satisfacción — contrato entre el back y el front

Rutas montadas en `/api/surveys`. Todo error responde `{ "message": string, "campo"?: string }`, donde
`campo` nombra la pregunta que falló (`experienciaGeneral`, `atencion`, `productos`, `comentario`,
`fotos`, `celular`, `comoNosConocio`), para que el front muestre el error junto a ella.

## `GET /api/surveys/:idFactura?clave=<claveAcceso>` — público

Siempre responde `200` con un `estado`, salvo un fallo de PCGerente (`503`, `message` amable) o la
encuesta apagada en ese entorno (`503`).

```json
{
  "estado": "disponible",
  "nombreCliente": "María",
  "sucursal": "Kennedy",
  "numeroFactura": "003-002-000045871",
  "productos": [ { "idDetalle": 551001, "descripcion": "BOLÓN MIXTO", "cantidad": 2 } ],
  "primeraVez": true,
  "pedirCelular": true,
  "catalogos": {
    "comoNosConocio": [ { "valor": "instagram", "etiqueta": "Instagram" } ],
    "escalaExperiencia": [ { "valor": 1, "etiqueta": "Muy malo" } ],
    "escalaAtencion":    [ { "valor": 1, "etiqueta": "Muy insatisfecho" } ],
    "escalaCalidad":     [ { "valor": 1, "etiqueta": "Muy por debajo de mis expectativas" } ]
  },
  "reglas": { "notaMaximaQueExigeComentario": 3, "maxFotos": 3, "maxBytesFoto": 10485760 }
}
```

- `estado` ∈ `disponible`, `respondida`, `vencida`, `anulada`, `noDisponible`, `noEncontrada`.
  Fuera de `disponible` solo viaja `estado`, salvo en `vencida`, que trae también `diasParaResponder`:
  los días desde la emisión que había para responder. El plazo y la decisión de si sigue abierta
  son de PCGerente (`GET api/v1/ventas/facturas/{id}/encuesta-satisfaccion`, configuración 864 de la
  empresa): el sitio no cuenta días.
- `sucursal` es el nombre de la sucursal del sitio enlazada a la bodega de la factura; si ninguna
  está enlazada, el nombre de la bodega en PCGerente; y `"nuestro local"` si la bodega tampoco está
  en `GET api/v1/bodegas`.
- `nombreCliente` es solo el primer nombre (con cédula, la tercera palabra de la razón social, porque
  el SRI pone los apellidos primero).
- Fuera de la primera vez no viajan `pedirCelular` ni `catalogos.comoNosConocio`.
- La respuesta nunca trae correo, celular ni importes.

## `POST /api/surveys/:idFactura?clave=<claveAcceso>` — público, `multipart/form-data`

- Campo `datos`: un JSON en texto.
- Campo `fotos`: de 0 a `reglas.maxFotos` archivos `image/*`, cada uno de hasta `reglas.maxBytesFoto`.

```json
{
  "experienciaGeneral": 5,
  "atencion": 4,
  "productos": [ { "idDetalle": 551001, "calidad": 4 } ],
  "comentario": "",
  "celular": "0991234567",
  "comoNosConocio": { "opcion": "otro", "otro": "Un letrero" }
}
```

`celular` y `comoNosConocio` solo se envían en la primera vez (`celular`, además, solo si
`pedirCelular`).

| Respuesta | Cuándo |
|---|---|
| `201 { "estado": "respondida" }` | Se guardó |
| `409` | La factura ya tiene encuesta |
| `410` | La encuesta venció |
| `404` | La factura no existe, la clave no coincide, está anulada o es a consumidor final |
| `422` | Falla una validación; `campo` dice cuál |
| `503` | PCGerente no responde, o la encuesta está apagada en este entorno |

## Panel — `authMiddleware` + `adminMiddleware` + `branchScope`

Filtros por query, comunes a la lista y a la descarga: `desde` y `hasta` (`YYYY-MM-DD`, días de
Ecuador), `soloNotasBajas` (`true`), `soloPrimeraVez` (`true`), `q` (busca en cliente,
identificación y número de factura), y la sucursal por el header `X-Branch-Id`.

### `GET /api/surveys?page=1&limit=20&…filtros`

```json
{
  "items": [ {
    "_id": "…", "createdAt": "2026-11-19T15:04:00.000Z",
    "factura": { "idPcgerente": 184522, "numeroCompleto": "003-002-000045871", "fecha": "2026-11-19T00:00:00.000Z", "idBodega": 3 },
    "sucursal": { "_id": "…", "name": "Boloncity Kennedy" },
    "nombreCliente": "María Pérez", "identificacion": "0912345678",
    "experienciaGeneral": 5, "atencion": 4, "promedioCalidad": 4.5,
    "tieneComentario": true, "cantidadFotos": 1, "primeraVez": true
  } ],
  "total": 1, "page": 1, "limit": 20,
  "summary": { "total": 1, "promedioExperiencia": 5, "promedioAtencion": 4, "promedioCalidad": 4.5, "celularesPendientes": 0 }
}
```

`sucursal` es `null` si la bodega no está enlazada a ninguna sucursal.

### `GET /api/surveys/:id/detalle`

La encuesta completa: los campos de la lista más `productos` (con `descripcion`, `cantidad`,
`precioUnitario`, `subtotal`, `iva`, `total` y `calidad`), `comentario`, `fotos` (`[{ url }]`) y
`respondente` (`{ comoNosConocio: { opcion, etiqueta, otro } }`, o `null` si no fue la primera vez).

### `GET /api/surveys/export.csv?…filtros`

CSV en UTF-8 con BOM, una fila por producto calificado.

### `GET /api/surveys/bodegas-pcgerente` — solo `admin`

`[{ "id": 3, "nombre": "KENNEDY" }]`, para el combo «Bodega en PCGerente» de la sucursal; `503` si
la conexión con PCGerente no está configurada en ese entorno. La sucursal se guarda con el
`PUT /api/branches/:id` existente, que acepta `pcgerente: { idBodega: number | null }` (`null` quita el
enlace). Responde `400` si el id no es un entero positivo y `409` si esa bodega ya está enlazada con
otra sucursal (el `message` dice con cuál).
