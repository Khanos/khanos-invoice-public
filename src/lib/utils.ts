/**
 * Format a number as currency with European format (dot for thousands, comma for decimals)
 */
export function formatEUR(amount: number): string {
  return (
    amount.toLocaleString("de-DE", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }) + " €"
  );
}

/**
 * Format a number as USD
 */
export function formatUSD(amount: number): string {
  return amount.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }) + " $";
}

/**
 * Format a date string (YYYY-MM-DD) to DD/MM/YYYY
 */
export function formatDate(dateString: string): string {
  if (!dateString) return "";
  const [year, month, day] = dateString.split("-");
  return `${day}/${month}/${year}`;
}

export function cents(value: number): number {
  return Math.round(value * 100) / 100;
}

export function previewTax(subtotalEUR: number, taxRate: number) {
  const taxAmountEUR = subtotalEUR * (taxRate / 100);
  return { taxAmountEUR, totalEUR: subtotalEUR + taxAmountEUR };
}

export function calculateTotals(
  items: readonly { amountEUR: number }[],
  taxRate: number,
  mode: "preview" | "persisted"
) {
  const sum = items.reduce((total, item) => total + item.amountEUR, 0);
  if (mode === "preview") {
    return { subtotalEUR: sum, ...previewTax(sum, taxRate) };
  }

  const subtotalEUR = cents(sum);
  const taxAmountEUR = cents(subtotalEUR * taxRate / 100);
  return { subtotalEUR, taxAmountEUR, totalEUR: cents(subtotalEUR + taxAmountEUR) };
}

/**
 * Generate a unique ID for line items
 */
export function generateId(): string {
  return Math.random().toString(36).substring(2, 9);
}

/**
 * Convert USD to EUR using a given exchange rate
 */
export function convertUSDToEUR(
  amountUSD: number,
  exchangeRate: number = 0.8511
): number {
  return cents(amountUSD * exchangeRate);
}
