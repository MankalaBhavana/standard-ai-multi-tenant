import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

const A4_WIDTH_PX = 794; // the width the PDF export is drawn at

/** Lays its content out at A4 width, then scales the whole page to the space available, so a narrow preview
 *  wraps and aligns exactly like the PDF. Printing ignores the scaling (see .rx-fit-page in styles.css). */
export default function FitA4Page({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth) setScale(Math.min(1, el.clientWidth / A4_WIDTH_PX));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={box} style={{ width: "100%", minWidth: 0 }}>
      <div className="rx-fit-page" style={{ width: A4_WIDTH_PX, zoom: scale }}>{children}</div>
    </div>
  );
}
