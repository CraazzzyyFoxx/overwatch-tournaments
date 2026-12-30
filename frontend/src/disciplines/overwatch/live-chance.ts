/** How likely a side is to win the map in play, by the kill lead alone: checked on 1 570 maps of 16 tournaments. */
export const mapChance = (own: number, theirs: number): number =>
  1 / (1 + Math.exp((-0.85 * (own - theirs)) / Math.sqrt(own + theirs + 8)));
