"use client";

import { useEffect, useId, useRef } from "react";
import { startupWordmark } from "./startup-wordmark";

const SCALE = 0.73;
const LOOP_SPACING = 870;
const REPEAT_COUNT = 4;

export function CurvedLoop({ curveAmount = 420, speed = 1.35 }: {
  curveAmount?: number;
  speed?: number;
}) {
  const markId = useId();
  const trackRef = useRef<SVGPathElement>(null);
  const artworkRef = useRef<SVGGElement>(null);

  useEffect(() => {
    const track = trackRef.current;
    const artwork = artworkRef.current;
    if (!track || !artwork) return;

    const copies = Array.from(artwork.children);
    const trackLength = track.getTotalLength();
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let offset = -LOOP_SPACING / 2;
    let previousTime: number | undefined;
    let frame = 0;

    function positionCopies() {
      if (!track) return;
      copies.forEach((copy, copyIndex) => {
        Array.from(copy.children).forEach((letter, letterIndex) => {
          const { position } = startupWordmark[letterIndex];
          const distance = offset + copyIndex * LOOP_SPACING + position * SCALE;
          if (distance < 0 || distance > trackLength) {
            letter.setAttribute("visibility", "hidden");
            return;
          }
          const point = track.getPointAtLength(distance);
          const before = track.getPointAtLength(Math.max(0, distance - 1));
          const after = track.getPointAtLength(Math.min(trackLength, distance + 1));
          const angle = Math.atan2(after.y - before.y, after.x - before.x) * 180 / Math.PI;
          letter.removeAttribute("visibility");
          letter.setAttribute("transform", `translate(${point.x} ${point.y}) rotate(${angle}) scale(${SCALE})`);
        });
      });
    }

    function animate(time: number) {
      if (!reducedMotion.matches) {
        const elapsed = previousTime === undefined ? 0 : Math.min(time - previousTime, 50);
        offset -= speed * elapsed / (1000 / 60);
        if (offset <= -LOOP_SPACING) offset += LOOP_SPACING;
        positionCopies();
      }
      previousTime = time;
      frame = requestAnimationFrame(animate);
    }

    positionCopies();
    frame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frame);
  }, [curveAmount, speed]);

  return (
    <div className="curved-loop-jacket">
      <svg className="curved-loop-svg" viewBox="0 0 1440 120" aria-hidden="true">
        <defs>
          <path ref={trackRef} d={`M-100,40 Q500,${40 + curveAmount} 1540,40`} />
          {startupWordmark.map(({ outline, center, baseline }, index) => (
            <path key={index} id={`${markId}-${index}`} d={outline} transform={`translate(${-center} ${-baseline})`} />
          ))}
        </defs>
        <g ref={artworkRef}>
          {Array.from({ length: REPEAT_COUNT }, (_, copyIndex) => (
            <g key={copyIndex}>
              {startupWordmark.map((_, index) => (
                <use key={index} href={`#${markId}-${index}`} visibility="hidden" />
              ))}
            </g>
          ))}
        </g>
      </svg>
    </div>
  );
}
