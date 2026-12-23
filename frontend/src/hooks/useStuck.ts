import { useEffect, useRef, useState, type RefObject } from "react";

/** Whether a `sticky` element under the site's top bar is stuck to it. The ref goes on an empty element right above it. */
export function useStuck(): [RefObject<HTMLDivElement | null>, boolean] {
  const ref = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) =>
        setStuck(!entry.isIntersecting && entry.boundingClientRect.top < window.innerHeight / 2),
      { rootMargin: "-57px 0px 0px 0px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, stuck];
}
