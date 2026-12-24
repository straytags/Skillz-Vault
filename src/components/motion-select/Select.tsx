'use client';

import { Children, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface SelectOption {
  value: string;
  label: string;
  content?: ReactNode;
  searchText?: string;
  disabled?: boolean;
}

interface DropdownBaseProps {
  id?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  options: readonly SelectOption[];
  disabled?: boolean;
  name?: string;
  searchable?: boolean;
  placeholder?: string;
  wrapOptions?: boolean;
  minPanelWidth?: number;
  fitPanelHeight?: boolean;
}

type SingleSelection = {
  multiple?: false;
  selectionLabel?: string;
  /** Pass null to keep the placeholder visible between selections. */
  value?: string | number | null;
  defaultValue?: string | number;
  onChange?: (value: string) => void;
};

export type MultipleSelection = {
  multiple: true;
  value: readonly string[];
  onChange: (values: string[]) => void;
  selectionLabel?: string;
};

type DropdownProps = DropdownBaseProps & (SingleSelection | MultipleSelection);

function optionText(children: ReactNode): string {
  return Children.toArray(children).map(part => typeof part === "string" || typeof part === "number" ? String(part) : "").join("");
}

function lastEnabledIndex(options: readonly SelectOption[]) {
  for (let index = options.length - 1; index >= 0; index--) {
    if (!options[index].disabled) return index;
  }
  return -1;
}

export function Select({ children, ...props }: Omit<DropdownBaseProps, "options" | "searchable"> & SingleSelection & { children: ReactNode }) {
  const options = Children.toArray(children).flatMap(node => {
    if (!isValidElement<{ value?: string | number; disabled?: boolean; children?: ReactNode }>(node) || node.type !== "option") return [];
    const label = optionText(node.props.children);
    return [{ value: String(node.props.value ?? label), label, disabled: node.props.disabled }];
  });
  return <Dropdown {...props} options={options} />;
}

export function Dropdown(props: DropdownProps) {
  const { id: suppliedId, "aria-label": label, options, disabled, name, searchable = false, placeholder = "Select an option" } = props;
  const autoId = useId();
  const id = suppliedId ?? autoId;
  const listId = `${id}-list`;
  const root = useRef<HTMLSpanElement>(null);
  const control = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const typeAhead = useRef({ text: "", time: 0 });
  const [localValue, setLocalValue] = useState(props.multiple ? undefined : props.defaultValue);
  const [present, setPresent] = useState(false);
  const [portalTarget, setPortalTarget] = useState<Element | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const selected = props.multiple || props.value === null ? undefined : options.find(option => option.value === String(props.value ?? localValue))
    ?? (searchable ? undefined : options.find(option => !option.disabled));
  const selectedValues = props.multiple ? new Set(props.value) : null;
  const selectedLabels = selectedValues && options.filter(option => selectedValues.has(option.value)).map(option => option.label).join(", ");
  const selectedLabel = props.selectionLabel ?? (props.multiple ? selectedLabels || undefined : selected?.label);
  const displayLabel = selected?.content && !props.selectionLabel ? selected.content : selectedLabel;
  const term = searchable ? query.trim().toLocaleLowerCase("ru-RU") : "";
  const matches = term ? options.filter(option => `${option.label} ${option.searchText ?? ""}`.toLocaleLowerCase("ru-RU").includes(term)) : options;
  const searchResults = searchable ? matches.slice(0, 50) : null;
  if (searchResults && !term && selected && !searchResults.includes(selected)) searchResults.unshift(selected);
  const visible = searchResults ?? matches;
  const activeIndex = visible[active] && !visible[active].disabled ? active : -1;
  const expanded = open && !disabled;

  useLayoutEffect(() => {
    if (!present || !panel.current) return;
    const popup = panel.current;
    if (popup.hasAttribute("popover")) popup.showPopover();
    return () => {
      if (popup.hasAttribute("popover")) popup.hidePopover();
    };
  }, [present]);

  useEffect(() => {
    if (!present || expanded) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setPresent(false);
      return;
    }
    // Also unmount if the exit animation is cancelled by a layout or theme change.
    const timeout = window.setTimeout(() => setPresent(false), 140);
    return () => window.clearTimeout(timeout);
  }, [present, expanded]);

  useLayoutEffect(() => {
    if (!present || !control.current || !panel.current || !list.current) return;
    const anchor = control.current, popup = panel.current, optionsList = list.current;
    function position() {
      const rect = anchor.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) { setOpen(false); return; }
      const gap = 8, edge = 8;
      const below = window.innerHeight - rect.bottom - gap - edge;
      const above = rect.top - gap - edge;
      const desired = props.fitPanelHeight ? optionsList.scrollHeight + 2 : Math.min(320, window.innerHeight * .45);
      const upward = below < Math.min(desired, optionsList.scrollHeight + 2) && above > below;
      const maxHeight = Math.max(0, Math.min(desired, upward ? above : below));
      const viewportWidth = document.documentElement.clientWidth;
      const width = Math.min(Math.max(rect.width, props.minPanelWidth ?? 0), viewportWidth - edge * 2);
      popup.style.left = `${Math.max(edge, Math.min(rect.left, viewportWidth - edge - width))}px`;
      popup.style.width = `${width}px`;
      popup.style.top = upward ? "auto" : `${rect.bottom + gap}px`;
      popup.style.bottom = upward ? `${window.innerHeight - rect.top + gap}px` : "auto";
      popup.dataset.side = upward ? "above" : "below";
      optionsList.style.maxHeight = `${Math.max(0, maxHeight - 2)}px`;
    }
    position();
    const resize = new ResizeObserver(position);
    resize.observe(anchor);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [present, expanded, activeIndex, query, props.value, props.minPanelWidth, props.fitPanelHeight, selected?.value, options, visible.length]);

  useLayoutEffect(() => {
    const optionsList = list.current;
    if (!expanded || !optionsList || activeIndex < 0) return;
    const row = optionsList.querySelector<HTMLElement>("[data-active]");
    if (!row) return;
    if (row.offsetTop < optionsList.scrollTop) optionsList.scrollTop = row.offsetTop;
    const bottom = row.offsetTop + row.offsetHeight;
    if (bottom > optionsList.scrollTop + optionsList.clientHeight) {
      optionsList.scrollTop = bottom - optionsList.clientHeight;
    }
  }, [expanded, activeIndex, term, visible.length]);

  useEffect(() => {
    if (!expanded) return;
    function outside(event: PointerEvent) {
      const path = event.composedPath();
      if (!path.includes(root.current!) && !path.includes(panel.current!)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [expanded]);


  function show(last = false) {
    if (disabled) return;
    const selectedIndex = options.findIndex(option => !option.disabled && (selectedValues?.has(option.value) || option === selected));
    const fallback = last ? lastEnabledIndex(options) : options.findIndex(option => !option.disabled);
    setQuery("");
    setActive(searchable ? options.findIndex(option => !option.disabled) : selectedIndex >= 0 ? selectedIndex : fallback);
    setPortalTarget(root.current?.closest('dialog[open], [role="dialog"]') ?? document.body);
    setPresent(true);
    setOpen(true);
  }

  function choose(option: SelectOption) {
    if (disabled || option.disabled) return;
    if (props.multiple) {
      props.onChange(selectedValues?.has(option.value) ? props.value.filter(value => value !== option.value) : [...props.value, option.value]);
      return;
    }
    if (props.value !== null && option.value !== selected?.value) {
      setLocalValue(option.value);
    }
    setOpen(false);
    if (searchable || option.value !== selected?.value) props.onChange?.(option.value);
  }

  function step(direction: number) {
    for (let index = activeIndex < 0 && direction < 0 ? visible.length - 1 : activeIndex + direction;
      index >= 0 && index < visible.length; index += direction) {
      if (!visible[index].disabled) { setActive(index); return; }
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && expanded) {
      event.preventDefault(); event.stopPropagation(); setOpen(false);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!expanded) show(event.key === "ArrowUp");
      else step(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter" || (!searchable && event.key === " ")) {
      event.preventDefault();
      if (!expanded) show();
      else if (activeIndex >= 0) choose(visible[activeIndex]);
    } else if (event.key === "Tab") {
      setOpen(false);
    } else if (expanded && !searchable && (event.key === "Home" || event.key === "End")) {
      event.preventDefault();
      setActive(event.key === "Home" ? visible.findIndex(option => !option.disabled) : lastEnabledIndex(visible));
    } else if (!searchable && event.key.length === 1 && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const now = event.timeStamp, key = event.key.toLocaleLowerCase("ru-RU");
      const prefix = now - typeAhead.current.time < 700 ? typeAhead.current.text + key : key;
      typeAhead.current = { text: prefix, time: now };
      const index = visible.findIndex(option => !option.disabled && option.label.toLocaleLowerCase("ru-RU").startsWith(prefix));
      if (index >= 0) {
        event.preventDefault();
        if (expanded) setActive(index);
        else choose(visible[index]);
      }
    }
  }

  const combobox = {
    id, role: "combobox", "aria-label": label, "aria-expanded": expanded, "aria-controls": present ? listId : undefined,
    "aria-describedby": props["aria-describedby"],
    "aria-activedescendant": expanded && activeIndex >= 0 ? `${id}-option-${activeIndex}` : undefined,
    disabled, onKeyDown,
  } as const;
  const selection = <span className="ds-dropdown-value" aria-hidden={searchable || undefined}>
    <span className="ds-dropdown-ellipsis">{displayLabel ?? placeholder}</span>
  </span>;
  const arrow = <img src="/icons/arrow-down-2.svg" width={16} height={16} className="ds-dropdown-chevron" alt="" />;
  const topLayer = typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";
  const portal = present && portalTarget;

  return <span ref={root} className="ds-dropdown" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    {name && (props.multiple ? props.value.map(value => <input key={value} type="hidden" name={name} value={value} disabled={disabled} />)
      : <input type="hidden" name={name} value={selected?.value ?? ""} disabled={disabled} />)}
    <span ref={control} className="ds-dropdown-control ds-field-surface" data-searchable={searchable || undefined}
      data-open={expanded || undefined} data-disabled={disabled || undefined}>
      {searchable ? <>
        <input {...combobox} ref={searchInput} className="ds-dropdown-input" aria-autocomplete="list"
          autoComplete="off" spellCheck={false} title={expanded || props["aria-describedby"] ? undefined : selectedLabel}
          value={expanded ? query : selectedLabel ?? ""} placeholder={placeholder}
          onFocus={event => { if (!expanded) event.currentTarget.select(); }}
          onClick={() => { if (!expanded) show(); }}
          onChange={event => { setPortalTarget(root.current?.closest('dialog[open], [role="dialog"]') ?? document.body); setQuery(event.target.value); setActive(0); setPresent(true); setOpen(true); }} />
        {selection}
        <button type="button" className="ds-dropdown-toggle" tabIndex={-1} disabled={disabled}
          aria-label={expanded ? "Close options" : "Show options"} onMouseDown={event => event.preventDefault()}
          onClick={() => { searchInput.current?.focus(); if (expanded) setOpen(false); else show(); }}>{arrow}</button>
      </> : <button {...combobox} type="button" className="ds-dropdown-button" title={props["aria-describedby"] ? undefined : selectedLabel}
        onClick={() => { if (expanded) setOpen(false); else show(); }}>{selection}{arrow}</button>}
    </span>
    {portal && createPortal(<div ref={panel} className="ds-dropdown-panel" data-wrap-options={props.wrapOptions || undefined} popover={topLayer ? "manual" : undefined}
      onAnimationEnd={event => {
        if (event.target === event.currentTarget && event.animationName === "select-menu-exit" && !expanded) setPresent(false);
      }}
      inert={!expanded} aria-hidden={!expanded}>
      <div ref={list} id={listId} role="listbox" aria-label={label} aria-labelledby={label ? undefined : id}
        aria-multiselectable={props.multiple || undefined} className="ds-dropdown-list">
        {visible.map((option, index) => <div key={option.value} id={`${id}-option-${index}`} role="option" className="ds-dropdown-option"
          data-active={activeIndex === index || undefined}
          aria-selected={selectedValues?.has(option.value) ?? option.value === selected?.value} aria-disabled={option.disabled || undefined}
          onMouseDown={event => event.preventDefault()}
          onPointerMove={event => { if (!option.disabled && event.pointerType === "mouse") setActive(index); }}
          onClick={() => choose(option)}>
          <span title={props["aria-describedby"] ? undefined : option.label} className="ds-dropdown-ellipsis">{option.content ?? option.label}</span>
          <svg className="ds-dropdown-tick" width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M5 12.5l4.5 4.5L19 7.5" pathLength="1" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>)}
        {!visible.length && <p className="ds-dropdown-hint" role="status">{term ? "No matching options" : "No options"}</p>}
        {searchable && matches.length > 50 && <p className="ds-dropdown-hint" role="status">First 50 matches · refine your search</p>}
      </div>
    </div>, portal)}
  </span>;
}
