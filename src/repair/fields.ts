/** The only values a repair may change. Everything else in the workflow is fixed. */
export const FIELDS = {
  "normalise.sku": { kind: "expression", input: "one order line", original: "$json.sku" },
  "normalise.quantity": { kind: "expression", input: "one order line", original: "$json.quantity" },
  "price.path": { kind: "path", service: "price", original: "/price/v1" },
  "price.unit_cents": { kind: "expression", input: "price response", original: "$json.unit_cents" },
  "discount.path": { kind: "path", service: "discount", original: "/discount/v1" },
  "discount.fraction": { kind: "expression", input: "discount response", original: "$json.value" },
  "total.unrounded_cents": {
    kind: "expression",
    input: "subtotal_cents and discount_fraction",
    original: "$json.subtotal_cents * (1 - $json.discount_fraction) * 1.12",
  },
} as const;

export type FieldName = keyof typeof FIELDS;
export type Fields = Record<FieldName, string>;

export const isFieldName = (name: string): name is FieldName => Object.hasOwn(FIELDS, name);
export const fieldNames = Object.keys(FIELDS).filter(isFieldName);

export function originalFields(): Fields {
  return Object.fromEntries(fieldNames.map((n) => [n, FIELDS[n].original])) as Fields;
}
