import { useEffect, type KeyboardEvent, type RefObject } from 'react';

const focusableSelector = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'details > summary:first-of-type',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function isInsideClosedDetails(element: HTMLElement): boolean {
  for (let details = element.closest('details'); details; details = details.parentElement?.closest('details') ?? null) {
    if (!details.open && !details.querySelector(':scope > summary')?.contains(element)) return true;
  }
  return false;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(focusableSelector))
    .filter((element) => !element.hasAttribute('disabled') && element.getAttribute('tabindex') !== '-1'
      && element.getAttribute('aria-hidden') !== 'true' && !isInsideClosedDetails(element))
    .sort((left, right) => {
      // Match sequential keyboard navigation even if the selector engine groups matches by selector.
      const leftPriority = left.tabIndex > 0 ? left.tabIndex : Infinity;
      const rightPriority = right.tabIndex > 0 ? right.tabIndex : Infinity;
      if (leftPriority !== rightPriority) return leftPriority - rightPriority;
      const position = left.compareDocumentPosition(right);
      if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      return position & Node.DOCUMENT_POSITION_PRECEDING ? 1 : 0;
    });
}

export function useModalFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  open: boolean,
  onEscape: () => void,
  initialFocusRef?: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;

    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = containerRef.current;
    if (!container) return;

    const firstTarget = initialFocusRef?.current ?? getFocusableElements(container)[0] ?? container;
    firstTarget.focus();

    return () => {
      previousFocus?.focus();
    };
  }, [containerRef, initialFocusRef, open]);

  return (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onEscape();
      return;
    }

    if (event.key !== 'Tab') return;

    const container = containerRef.current;
    if (!container) return;

    const focusableElements = getFocusableElements(container);
    if (focusableElements.length === 0) {
      event.preventDefault();
      container.focus();
      return;
    }

    const firstElement = focusableElements[0];
    const lastElement = focusableElements[focusableElements.length - 1];
    const activeElement = document.activeElement;

    if (event.shiftKey && activeElement === firstElement) {
      event.preventDefault();
      lastElement.focus();
      return;
    }

    if (!event.shiftKey && activeElement === lastElement) {
      event.preventDefault();
      firstElement.focus();
      return;
    }

    if (!container.contains(activeElement)) {
      event.preventDefault();
      firstElement.focus();
    }
  };
}
