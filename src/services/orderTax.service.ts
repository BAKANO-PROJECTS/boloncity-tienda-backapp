import { extractIva } from "../models/Setting";

interface TaxLine {
  price: number;
  quantity: number;
  ivaRate: number;
}

function lineTax(item: TaxLine) {
  return extractIva(Math.round(item.price * item.quantity * 100), item.ivaRate).tax;
}

/** Redondear el IVA acumulado conserva el total del pedido incluso al canjear puntos. */
export function calculateOrderTax<T extends TaxLine>(items: T[], totalCents: number, discountCents: number) {
  const factor = discountCents > 0 && totalCents > 0 ? (totalCents - discountCents) / totalCents : 1;
  let accumulated = 0;
  let tax = 0;
  const lines = items.map((item) => {
    accumulated += lineTax(item);
    const next = Math.round(accumulated * factor);
    const line = { ...item, tax: next - tax };
    tax = next;
    return line;
  });
  return { lines, tax };
}
