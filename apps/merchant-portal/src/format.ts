export function formatMinorUnits(value: string): string {
  if (!/^-?\d+$/.test(value)) return "Unavailable";
  return BigInt(value).toLocaleString();
}
