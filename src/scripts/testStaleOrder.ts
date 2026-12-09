/** Pruebas de la regla «la orden ya no está en curso» (staleOrder). Corre: npm run test:bot:stale */
import assert from "node:assert/strict";
import { isOrderFinished, releaseOrderFromState } from "../services/whatsappBot/staleOrder";
import { createInitialState } from "../services/whatsappBot/router";

const now = Date.now();
const DAY = 86_400_000;

assert.equal(isOrderFinished({ status: "cancelled", paymentMethod: "card" }), true, "cancelada");
assert.equal(isOrderFinished({ status: "delivered", paymentMethod: "cash" }), true, "entregada");
assert.equal(isOrderFinished({ status: "paid", paymentMethod: "card" }), false, "pagada sigue en curso");
assert.equal(isOrderFinished({ status: "preparing", paymentMethod: "cash" }), false, "en cocina sigue en curso");
assert.equal(isOrderFinished({ status: "pending", paymentMethod: "cash", createdAt: new Date(now - 3 * DAY) }), false, "efectivo no vence");
assert.equal(isOrderFinished({ status: "pending", paymentMethod: "card", createdAt: new Date(now - 2 * DAY) }), true, "tarjeta sin pagar > 24 h");
assert.equal(isOrderFinished({ status: "pending", paymentMethod: "card", createdAt: new Date(now - 60_000) }), false, "tarjeta recién creada");
assert.equal(isOrderFinished({ status: "pending", paymentMethod: "card", scheduledFor: new Date(now - 60_000) }), true, "programada ya pasada");
assert.equal(isOrderFinished({ status: "pending", paymentMethod: "card", scheduledFor: new Date(now + DAY), createdAt: new Date(now - 2 * DAY) }), false, "programada a futuro");

const ordered = {
  ...createInitialState("+593900000001"),
  stage: "ordered",
  customerName: "Prueba",
  customerEmail: "prueba@example.com",
  lastOrderNumber: "ORD-1",
  lastPaymentLink: "https://boloncity.com/pago/ORD-1",
  paymentMethod: "card",
  deliveryType: "pickup",
} as any;
const released = releaseOrderFromState(ordered);
assert.equal(released.stage, "idle");
assert.equal(released.lastOrderNumber, undefined);
assert.equal(released.lastPaymentLink, undefined);
assert.equal(released.deliveryType, undefined);
assert.equal(released.customerName, "Prueba", "conserva el nombre");
assert.equal(released.customerEmail, "prueba@example.com", "conserva el correo");

console.log("staleOrder: 15 pruebas OK");
