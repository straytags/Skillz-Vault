import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { IndexedSkill } from "@/src/lib/catalog/view-model";

const DEFAULT_VIEWPORT_HEIGHT = 900;

type VirtualSkillItem<T> = {
  indexedSkill: T;
  index: number;
};

type VirtualSkillWindow<T> = {
  getMeasureRef: (skillId: string) => (element: HTMLElement | null) => void;
  items: VirtualSkillItem<T>[];
  paddingBottom: number;
  paddingTop: number;
};

export function findVirtualOffsetIndex(offsets: number[], targetOffset: number) {
  let low = 0;
  let high = offsets.length - 1;

  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (offsets[middle] < targetOffset) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  return low;
}

export function useVirtualSkillWindow<T extends { skill: { id: string } } = IndexedSkill>({
  containerRef,
  estimateSize,
  itemGap,
  overscan,
  scrollParentRef,
  skills,
}: {
  containerRef?: RefObject<HTMLDivElement | null>;
  estimateSize: number;
  itemGap: number;
  overscan: number;
  scrollParentRef: RefObject<HTMLDivElement | null>;
  skills: T[];
}): VirtualSkillWindow<T> {
  const frameRequestRef = useRef<number | null>(null);
  const itemResizeObserversRef = useRef(new Map<string, ResizeObserver>());
  const measureRefCallbacksRef = useRef(new Map<string, (element: HTMLElement | null) => void>());
  const [measuredSizes, setMeasuredSizes] = useState<Record<string, number>>({});
  const [viewport, setViewport] = useState({
    height: DEFAULT_VIEWPORT_HEIGHT,
    scrollTop: 0,
  });

  const updateViewport = useCallback(() => {
    const scrollParent = scrollParentRef.current;
    if (!scrollParent) {
      return;
    }

    const nextHeight = scrollParent.clientHeight || DEFAULT_VIEWPORT_HEIGHT;
    // A second list (for skills already in the agent folder) can follow the library.
    // Its window must be relative to that list, not the shared parent's scroll offset.
    const nextScrollTop = containerRef?.current
      ? scrollParent.getBoundingClientRect().top + scrollParent.clientTop - containerRef.current.getBoundingClientRect().top
      : scrollParent.scrollTop;

    setViewport((current) =>
      current.height === nextHeight && current.scrollTop === nextScrollTop
        ? current
        : {
            height: nextHeight,
            scrollTop: nextScrollTop,
          },
    );
  }, [containerRef, scrollParentRef]);

  const scheduleViewportUpdate = useCallback(() => {
    if (frameRequestRef.current !== null) {
      return;
    }

    frameRequestRef.current = window.requestAnimationFrame(() => {
      frameRequestRef.current = null;
      updateViewport();
    });
  }, [updateViewport]);

  useLayoutEffect(() => {
    const scrollParent = scrollParentRef.current;
    if (!scrollParent) {
      return undefined;
    }

    const handleScroll = () => scheduleViewportUpdate();
    scrollParent.addEventListener("scroll", handleScroll, { passive: true });

    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleViewportUpdate);
    resizeObserver?.observe(scrollParent);
    if (scrollParent.firstElementChild) resizeObserver?.observe(scrollParent.firstElementChild);

    scheduleViewportUpdate();

    return () => {
      if (frameRequestRef.current !== null) {
        window.cancelAnimationFrame(frameRequestRef.current);
        frameRequestRef.current = null;
      }
      scrollParent.removeEventListener("scroll", handleScroll);
      resizeObserver?.disconnect();
    };
  }, [scheduleViewportUpdate, scrollParentRef]);

  const updateMeasuredSize = useCallback((skillId: string, element: HTMLElement) => {
    const nextSize = Math.ceil(element.getBoundingClientRect().height);
    if (!Number.isFinite(nextSize) || nextSize <= 0) {
      return;
    }

    setMeasuredSizes((current) => {
      const currentSize = current[skillId];
      if (currentSize !== undefined && Math.abs(currentSize - nextSize) <= 1) {
        return current;
      }

      return {
        ...current,
        [skillId]: nextSize,
      };
    });
  }, []);

  const measureElement = useCallback(
    (skillId: string, element: HTMLElement | null) => {
      const existingObserver = itemResizeObserversRef.current.get(skillId);
      if (existingObserver) {
        existingObserver.disconnect();
        itemResizeObserversRef.current.delete(skillId);
      }

      if (!element) {
        return;
      }

      updateMeasuredSize(skillId, element);

      if (typeof ResizeObserver === "undefined") {
        return;
      }

      const resizeObserver = new ResizeObserver(() => updateMeasuredSize(skillId, element));
      resizeObserver.observe(element);
      itemResizeObserversRef.current.set(skillId, resizeObserver);
    },
    [updateMeasuredSize],
  );

  const getMeasureRef = useCallback(
    (skillId: string) => {
      const existingCallback = measureRefCallbacksRef.current.get(skillId);
      if (existingCallback) {
        return existingCallback;
      }

      const nextCallback = (element: HTMLElement | null) => measureElement(skillId, element);
      measureRefCallbacksRef.current.set(skillId, nextCallback);
      return nextCallback;
    },
    [measureElement],
  );

  useEffect(() => {
    const itemResizeObservers = itemResizeObserversRef.current;
    const measureRefCallbacks = measureRefCallbacksRef.current;
    return () => {
      if (frameRequestRef.current !== null) {
        window.cancelAnimationFrame(frameRequestRef.current);
        frameRequestRef.current = null;
      }
      for (const resizeObserver of itemResizeObservers.values()) {
        resizeObserver.disconnect();
      }
      itemResizeObservers.clear();
      measureRefCallbacks.clear();
    };
  }, []);

  const virtualLayout = useMemo(() => {
    const offsets = new Array<number>(skills.length + 1);
    offsets[0] = 0;

    for (let index = 0; index < skills.length; index += 1) {
      const skillId = skills[index]?.skill.id;
      const measuredSize = skillId ? measuredSizes[skillId] : undefined;
      const nextSize = measuredSize ?? estimateSize;
      const gapAfterItem = index < skills.length - 1 ? itemGap : 0;
      offsets[index + 1] = offsets[index] + nextSize + gapAfterItem;
    }

    const totalSize = offsets[skills.length] ?? 0;
    const viewportStart = Math.max(0, viewport.scrollTop);
    const viewportEnd = viewportStart + Math.max(viewport.height, DEFAULT_VIEWPORT_HEIGHT);
    const startIndex = Math.max(0, findVirtualOffsetIndex(offsets, viewportStart) - overscan - 1);
    const endIndex = Math.min(
      skills.length,
      findVirtualOffsetIndex(offsets, viewportEnd) + overscan + 1,
    );
    const items = skills.slice(startIndex, endIndex).map((indexedSkill, relativeIndex) => ({
      indexedSkill,
      index: startIndex + relativeIndex,
    }));

    return {
      items,
      paddingBottom: Math.max(0, totalSize - (offsets[endIndex] ?? 0)),
      paddingTop: offsets[startIndex] ?? 0,
    };
  }, [estimateSize, itemGap, measuredSizes, overscan, skills, viewport.height, viewport.scrollTop]);

  return {
    ...virtualLayout,
    getMeasureRef,
  };
}
