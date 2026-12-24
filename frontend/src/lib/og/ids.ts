/** Player ids out of a card's query (`1,2,3`): at most ten, and nothing that is not a positive integer. */
export function playerIds(value: string | null): number[] {
  const ids = (value ?? "").split(",").map(Number).filter((id) => Number.isSafeInteger(id) && id > 0);
  return [...new Set(ids)].slice(0, 10);
}
