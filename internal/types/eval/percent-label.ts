/**
 * A score or a rate (0 to 1) as a percentage people read. Whole percents, except where rounding would
 * claim a result that did not happen: anything short of 1 never reads 100% (0.997 is "99.7%") and
 * anything above 0 never reads 0% (0.002 is "0.2%"); the tenth is rounded toward the true value.
 */
export function percentLabel(fraction: number): string {
  const pct = fraction * 100;
  const whole = Math.round(pct);
  // A weighted mean of ones can add up to 0.9999999999999999.
  if (whole >= 100 && fraction < 1 - 1e-9) return `${(Math.floor(pct * 10) / 10).toFixed(1)}%`;
  if (whole <= 0 && fraction > 0) return `${(Math.ceil(pct * 10) / 10).toFixed(1)}%`;
  return `${whole}%`;
}
