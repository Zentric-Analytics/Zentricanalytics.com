import { z } from "zod";

export const optionalSalary = z.preprocess(
  value => {
    if (typeof value === "number") return String(value);
    if (typeof value === "string") {
      const amount = value.trim();
      return amount.startsWith(".") ? "0" + amount : amount || undefined;
    }
    return value;
  },
  z.string().regex(/^\d{1,16}(\.\d{1,2})?$/, "Enter a nonnegative amount with up to 16 whole digits and two decimal places.").optional(),
);

function cents(value: string) {
  const [whole, fractional = ""] = value.split(".");
  return BigInt(whole + fractional.padEnd(2, "0"));
}

export function invertedSalaryFields<Field extends string>(input: Partial<Record<Field, string>>, fields: Field[]) {
  let previous: bigint | undefined;
  return fields.filter(field => {
    const value = input[field];
    if (value === undefined) return false;
    const current = cents(value);
    const inverted = previous !== undefined && current < previous;
    previous = current;
    return inverted;
  });
}
