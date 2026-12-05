/**
 * Scrolls `element` into view, smoothly unless the user asked for reduced motion.
 *
 * Why shared: picking a report image and jumping to a video track both bring the viewer back on screen the same way.
 */
export function scrollIntoViewGently(element: Element | null | undefined, block: ScrollLogicalPosition = "start") {
  const prefersReducedMotion =
    typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  element?.scrollIntoView?.({ behavior: prefersReducedMotion ? "auto" : "smooth", block });
}
