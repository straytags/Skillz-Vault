export const MAX_VISIBLE_TOASTS = 3;

export type ToastQueueState<TToast extends { id: string }> = {
  visible: TToast[];
  queued: TToast[];
};

export function enqueueToast<TToast extends { id: string }>(
  state: ToastQueueState<TToast>,
  toast: TToast,
): ToastQueueState<TToast> {
  if (state.visible.length < MAX_VISIBLE_TOASTS) {
    return {
      visible: [...state.visible, toast],
      queued: state.queued,
    };
  }

  return {
    visible: [...state.visible.slice(1), toast],
    queued: state.queued,
  };
}

export function upsertToast<TToast extends { dedupeKey?: string; id: string }>(
  state: ToastQueueState<TToast>,
  toast: TToast,
): ToastQueueState<TToast> {
  if (!toast.dedupeKey) {
    return enqueueToast(state, toast);
  }

  const withoutDuplicate = {
    visible: state.visible.filter((item) => item.dedupeKey !== toast.dedupeKey),
    queued: state.queued.filter((item) => item.dedupeKey !== toast.dedupeKey),
  };

  return enqueueToast(withoutDuplicate, toast);
}

export function settleDismissedToast<TToast extends { id: string }>(
  state: ToastQueueState<TToast>,
  toastId: string,
): ToastQueueState<TToast> {
  const wasVisible = state.visible.some((toast) => toast.id === toastId);
  const visible = state.visible.filter((toast) => toast.id !== toastId);

  if (!wasVisible) {
    return {
      visible,
      queued: state.queued.filter((toast) => toast.id !== toastId),
    };
  }

  if (state.queued.length === 0 || visible.length >= MAX_VISIBLE_TOASTS) {
    return {
      visible,
      queued: state.queued,
    };
  }

  const [nextQueuedToast, ...remainingQueue] = state.queued;
  return {
    visible: [...visible, nextQueuedToast],
    queued: remainingQueue,
  };
}

export function getBottomToast<TToast extends { id: string }>(
  toasts: TToast[],
  exitingIds: ReadonlySet<string> = new Set(),
): TToast | undefined {
  for (let index = 0; index < toasts.length; index += 1) {
    const toast = toasts[index];
    if (!exitingIds.has(toast.id)) {
      return toast;
    }
  }

  return undefined;
}
