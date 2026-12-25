import { useMemo } from "react";
import { useTranslations } from "next-intl";

import { castTextValues, fillCastText, hasCastDigits, hasCastTimer } from "@/lib/cast/placeholders";
import type { CastTextLayer } from "@/types/cast.types";

import { FitText, LiveText } from "./FitText";
import { LayerFrame } from "./LayerFrame";
import { textStyle, useCastRender, useNow } from "./render-context";

export function TextLayer({ layer }: Readonly<{ layer: CastTextLayer }>) {
  const t = useTranslations("cast.render");
  const { data, palette } = useCastRender();
  const clock = hasCastTimer(layer.text);
  const now = useNow(clock);
  const text = fillCastText(layer.text, data && castTextValues(data, t, now));
  const digits = hasCastDigits(layer.text);
  const style = useMemo(
    () => ({ ...textStyle(layer.style, palette), fontVariantNumeric: digits ? "tabular-nums" : undefined }),
    [layer.style, palette, digits]
  );
  if (text === null) return null;
  const Text = clock ? FitText : LiveText;
  return (
    <LayerFrame layer={layer}>
      <Text
        text={text}
        size={layer.style.size}
        style={style}
        align={layer.style.align}
        wrap={layer.wrap}
        cut={layer.style.fit === "cut"}
      />
    </LayerFrame>
  );
}
