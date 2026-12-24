import { serveCard } from "@/lib/og/base";
import { renderBrandOg } from "@/lib/og/landing";

// `/`'s share card. A route, not an `opengraph-image` file: the file would put
// the platform's card on every community host's `/` too, while this URL is
// named only by the apex branch of `page.tsx`'s metadata. The covers take half
// of the card, so it says the hero's offer in fewer words.
export const GET = () => serveCard("home", renderBrandOg);
