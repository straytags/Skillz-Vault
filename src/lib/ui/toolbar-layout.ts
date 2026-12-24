import { useLayoutEffect, useRef } from 'react';

// Filters and translated labels can change toolbar height independently of the viewport.
export function useToolbarLayout(visible: boolean) {
  const ref = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const toolbar = ref.current;
    const shell = toolbar?.closest<HTMLElement>('.vault-shell');
    if (!visible || !toolbar || !shell) return;
    const update = () => {
      shell.style.setProperty('--toolbar-bottom', `${Math.ceil(toolbar.getBoundingClientRect().bottom) + 8}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(toolbar);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      shell.style.removeProperty('--toolbar-bottom');
    };
  }, [visible]);
  return ref;
}
