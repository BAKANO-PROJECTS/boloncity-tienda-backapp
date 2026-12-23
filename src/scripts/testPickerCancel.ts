// Solo dobles locales. Nunca se solicita ni se cancela una reserva real.
process.env.DB_URI = "mongodb://test-sin-conexion";
process.env.JWT_SECRET = "test";
process.env.PICKER_ENV = "development";
process.env.RESEND_API_KEY = "";

import assert from "node:assert/strict";
import { mock } from "node:test";
import axios from "axios";
import { Order } from "../models/Order";
import { Branch } from "../models/Branch";
import { updateOrderStatus } from "../controllers/order.controller";
import { handlePickerWebhook } from "../controllers/webhook.controller";
import * as mail from "../services/resend.service";

async function main() {
  const bookingId = "507f1f77bcf86cd799439011";
  const note = "Motivo interno del administrador";
  const calls: { url: string; body: unknown }[] = [];
  let emails = 0;
  let result = "SUCCESS";
  let remoteStatus = "ACCEPTED";
  let order: any;
  function reset() {
    order = {
      status: "awaiting_pickup", deliveryType: "delivery", branch: "test", paymentMethod: "cash",
      orderNumber: "ORD-TEST", picker: { bookingId, currentStatus: "ACCEPTED" }, audit: [],
      set(path: string, value: unknown) {
        if (path.startsWith("picker.")) this.picker[path.split(".")[1]] = value;
        else this[path] = value;
      },
      save: async () => {}, toObject: () => ({ status: order.status }), total: 500, items: [],
    };
  }
  mock.method(Order, "findOne", async () => order);
  mock.method(Branch, "findById", () => ({ select: async () => ({ pickerStore: { storeApiKey: "test" } }) }));
  mock.method(mail, "sendEmail", async () => { emails++; return { ok: true }; });
  mock.method(axios, "post", async (url: string, body: any) => {
    calls.push({ url, body });
    if (result === "rejected" || body.cancelReason === note || (result === "catalogChanged" && body.cancelReason)) {
      throw new axios.AxiosError("Invalid cancel reason", "ERR_BAD_REQUEST", undefined, undefined,
        { status: 409, data: { message: "Invalid cancel reason" } } as any);
    }
    return { status: 200, data: { messageKey: result === "catalogChanged" ? "SUCCESS" : result } };
  });
  mock.method(axios, "get", async () => ({ data: { data: { _id: bookingId, statusText: remoteStatus } } }));
  let response: any;
  const res: any = { status: () => res, json: (x: any) => { response = x; } };
  const cancel = () => updateOrderStatus({ params: { id: "test" }, user: { accountType: "admin" }, body: { status: "cancelled", note } } as any, res);
  reset();
  await cancel();
  assert.equal(order.picker.currentStatus, "CANCELLED");
  assert.equal(order.cancellation.reason, note);
  assert.equal(response.pickerCancelWarning, undefined);
  assert.equal(calls[0].url, "https://dev-external-api.pickerexpress.com/bookings/" + bookingId + "/cancel");
  assert.deepEqual(calls[0].body, { cancelReason: "NOT_NEEDED" });
  await cancel();
  assert.equal(calls.length, 1);
  for (const event of ["DRIVER_ASSIGNED", "UPDATE_BOOKING_STATUS"]) {
    await handlePickerWebhook({ params: { event }, body: { bookingID: bookingId, statusText: "ARRIVED_AT_PICKUP" } } as any, res);
    assert.equal(order.picker.currentStatus, "CANCELLED");
    assert.equal(order.status, "cancelled");
  }
  assert.equal(emails, 1);
  for (result of ["rejected", "ERROR"]) {
    reset();
    await cancel();
    assert.equal(order.status, "cancelled");
    assert.equal(order.picker.currentStatus, "ACCEPTED");
    assert.ok(response.pickerCancelWarning);
  }
  reset();
  result = "catalogChanged";
  await cancel();
  assert.equal(order.picker.currentStatus, "CANCELLED");
  assert.deepEqual(calls.at(-1)?.body, {});
  result = "rejected";
  remoteStatus = "WAY_TO_DELIVER";
  reset();
  const sent = calls.length;
  await cancel();
  assert.equal(calls.length, sent + 1, "no reintentar tras la recogida");
  assert.ok(response.pickerCancelWarning);
  remoteStatus = "CANCELLED_BY_BUSINESS";
  reset();
  await cancel();
  assert.equal(order.picker.currentStatus, "CANCELLED");
  assert.equal(response.pickerCancelWarning, undefined);
  const before = calls.length;
  reset();
  order.picker = undefined;
  await cancel();
  assert.equal(calls.length, before);
  console.log("OK: motivo, confirmación, duplicados, avisos tardíos, rechazo y pedido sin reserva");
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => mock.restoreAll());
