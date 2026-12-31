import React, { useEffect, useState, useRef, useLayoutEffect } from 'react';

type TooltipPlacement = 'top' | 'bottom' | 'left' | 'right';

interface ActiveTooltip {
  text: string;
  targetRect: DOMRect;
  preferredPosition?: TooltipPlacement;
  shortcut?: string;
}

interface Coords {
  left: number;
  top: number;
  position: TooltipPlacement;
  arrowOffset: number;
  ready: boolean;
}

export const GlobalTooltip: React.FC = () => {
  const [active, setActive] = useState<ActiveTooltip | null>(null);
  const [coords, setCoords] = useState<Coords | null>(null);

  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const currentTargetRef = useRef<HTMLElement | null>(null);
  const showTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchHoldTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTouchTimeRef = useRef<number>(0);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const activeRef = useRef<ActiveTooltip | null>(null);
  activeRef.current = active;

  // Measure exact rendered tooltip bubble
  useLayoutEffect(() => {
    if (!active || !tooltipRef.current) return;

    const el = tooltipRef.current;
    const tooltipRect = el.getBoundingClientRect();
    const targetRect = active.targetRect;
    const padding = 10;
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;

    const tooltipW = tooltipRect.width || 100;
    const tooltipH = tooltipRect.height || 28;

    const targetCenterX = targetRect.left + targetRect.width / 2;
    const targetCenterY = targetRect.top + targetRect.height / 2;

    let position: TooltipPlacement = active.preferredPosition || 'top';

    // Auto-detect if no preferred position
    if (!active.preferredPosition) {
      if (targetRect.top < tooltipH + 16) {
        position = 'bottom';
      } else {
        position = 'top';
      }
    }

    // Auto-flip if not enough room in viewport
    if (position === 'top' && targetRect.top - tooltipH - 8 < padding) {
      position = 'bottom';
    } else if (position === 'bottom' && targetRect.bottom + tooltipH + 8 > viewportH - padding) {
      position = 'top';
    } else if (position === 'right' && targetRect.right + tooltipW + 8 > viewportW - padding) {
      position = targetRect.left - tooltipW - 8 > padding ? 'left' : 'top';
    } else if (position === 'left' && targetRect.left - tooltipW - 8 < padding) {
      position = targetRect.right + tooltipW + 8 < viewportW - padding ? 'right' : 'top';
    }

    let left = 0;
    let top = 0;
    let arrowOffset = 0;

    if (position === 'top' || position === 'bottom') {
      const idealLeft = targetCenterX - tooltipW / 2;
      left = Math.max(padding, Math.min(viewportW - tooltipW - padding, idealLeft));

      if (position === 'top') {
        top = Math.max(padding, targetRect.top - tooltipH - 7);
      } else {
        top = Math.min(viewportH - tooltipH - padding, targetRect.bottom + 7);
      }

      // Arrow position relative to the tooltip bubble, clamped safely within bubble bounds
      const minArrow = Math.min(14, tooltipW / 2);
      const maxArrow = Math.max(minArrow, tooltipW - 14);
      arrowOffset = Math.max(minArrow, Math.min(maxArrow, targetCenterX - left));
    } else {
      if (position === 'right') {
        left = Math.min(viewportW - tooltipW - padding, targetRect.right + 7);
      } else {
        left = Math.max(padding, targetRect.left - tooltipW - 7);
      }

      const idealTop = targetCenterY - tooltipH / 2;
      top = Math.max(padding, Math.min(viewportH - tooltipH - padding, idealTop));

      const minArrow = Math.min(10, tooltipH / 2);
      const maxArrow = Math.max(minArrow, tooltipH - 10);
      arrowOffset = Math.max(minArrow, Math.min(maxArrow, targetCenterY - top));
    }

    setCoords({ left, top, position, arrowOffset, ready: true });
  }, [active]);

  useEffect(() => {
    // 1. Convert native 'title' to 'data-tooltip' so Firefox never displays its native browser tooltip
    const sanitizeTitles = (root: Node = document.body) => {
      if (!root) return;
      const elementsWithTitle: Element[] = [];
      if (root instanceof Element && root.hasAttribute('title')) {
        elementsWithTitle.push(root);
      }
      if (root instanceof Element || root instanceof Document) {
        try {
          const matching = root.querySelectorAll('[title]');
          for (let i = 0; i < matching.length; i++) {
            elementsWithTitle.push(matching[i]);
          }
        } catch {
          // ignore querySelector error
        }
      }

      elementsWithTitle.forEach((el) => {
        const titleText = el.getAttribute('title');
        if (titleText && titleText.trim()) {
          el.setAttribute('data-tooltip', titleText.trim());
          el.removeAttribute('title');
        }
      });
    };

    sanitizeTitles();

    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'attributes' && m.attributeName === 'title') {
          const el = m.target as HTMLElement;
          const t = el.getAttribute('title');
          if (t && t.trim()) {
            el.setAttribute('data-tooltip', t.trim());
            el.removeAttribute('title');
          }
        } else if (m.type === 'childList') {
          m.addedNodes.forEach((node) => sanitizeTitles(node));
        }
      }
    });

    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['title'] });

    const getTooltipTarget = (node: EventTarget | null): HTMLElement | null => {
      if (!node || !(node instanceof Element)) return null;
      return node.closest('[data-tooltip]') as HTMLElement | null;
    };

    const showForTarget = (target: HTMLElement, immediate = false) => {
      const text = target.getAttribute('data-tooltip');
      if (!text || !text.trim()) {
        hideImmediately();
        return;
      }

      currentTargetRef.current = target;
      if (hideTimeoutRef.current) {
        clearTimeout(hideTimeoutRef.current);
        hideTimeoutRef.current = null;
      }
      if (showTimeoutRef.current) {
        clearTimeout(showTimeoutRef.current);
        showTimeoutRef.current = null;
      }

      const apply = () => {
        if (!currentTargetRef.current) return;
        const rect = currentTargetRef.current.getBoundingClientRect();
        const preferredPos = currentTargetRef.current.getAttribute('data-tooltip-position') as TooltipPlacement | null;
        const shortcut = currentTargetRef.current.getAttribute('data-tooltip-shortcut') || undefined;

        setCoords(null);
        setActive({
          text: text.trim(),
          targetRect: rect,
          preferredPosition: preferredPos || undefined,
          shortcut,
        });
      };

      if (immediate) {
        apply();
      } else {
        const delay = activeRef.current ? 40 : 120;
        showTimeoutRef.current = setTimeout(apply, delay);
      }
    };

    const hideImmediately = () => {
      if (showTimeoutRef.current) {
        clearTimeout(showTimeoutRef.current);
        showTimeoutRef.current = null;
      }
      if (hideTimeoutRef.current) {
        clearTimeout(hideTimeoutRef.current);
        hideTimeoutRef.current = null;
      }
      if (touchHoldTimeoutRef.current) {
        clearTimeout(touchHoldTimeoutRef.current);
        touchHoldTimeoutRef.current = null;
      }
      currentTargetRef.current = null;
      setActive(null);
      setCoords(null);
    };

    const triggerHideDebounced = () => {
      if (showTimeoutRef.current) {
        clearTimeout(showTimeoutRef.current);
        showTimeoutRef.current = null;
      }
      if (hideTimeoutRef.current) {
        clearTimeout(hideTimeoutRef.current);
      }
      hideTimeoutRef.current = setTimeout(() => {
        hideImmediately();
      }, 70);
    };

    // --- Desktop Mouse Handlers ---
    const handleMouseOver = (e: MouseEvent) => {
      // Ignore if user recently touched the screen (prevents mobile tap from triggering desktop hover)
      if (Date.now() - lastTouchTimeRef.current < 800) return;

      const target = getTooltipTarget(e.target);
      if (!target) return;

      if (currentTargetRef.current === target && activeRef.current) {
        if (hideTimeoutRef.current) {
          clearTimeout(hideTimeoutRef.current);
          hideTimeoutRef.current = null;
        }
        return;
      }

      showForTarget(target, false);
    };

    const handleMouseOut = (e: MouseEvent) => {
      if (Date.now() - lastTouchTimeRef.current < 800) return;

      const related = e.relatedTarget;
      // If moving into another node inside the SAME tooltip target, ignore
      if (currentTargetRef.current && related && currentTargetRef.current.contains(related as Node)) {
        return;
      }
      triggerHideDebounced();
    };

    // --- Mobile Touch-and-Hold Handlers ---
    // User request: "On mobile clicking every button brings up the tooltip and it just stays there.
    // It should appear on touch and hold on mobile, and it should go away as soon as the user lets go."
    const handleTouchStart = (e: TouchEvent) => {
      lastTouchTimeRef.current = Date.now();
      if (e.touches.length !== 1) {
        hideImmediately();
        return;
      }

      const touch = e.touches[0];
      touchStartPosRef.current = { x: touch.clientX, y: touch.clientY };

      const target = getTooltipTarget(e.target);
      if (!target) {
        hideImmediately();
        return;
      }

      // Do NOT show tooltip immediately on touch/tap!
      // Require touch and hold (380ms)
      if (touchHoldTimeoutRef.current) {
        clearTimeout(touchHoldTimeoutRef.current);
      }

      touchHoldTimeoutRef.current = setTimeout(() => {
        touchHoldTimeoutRef.current = null;
        showForTarget(target, true);
      }, 380);
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length > 0 && touchStartPosRef.current) {
        const dx = Math.abs(e.touches[0].clientX - touchStartPosRef.current.x);
        const dy = Math.abs(e.touches[0].clientY - touchStartPosRef.current.y);
        // If user scrolled or moved their finger, cancel hold and dismiss
        if (dx > 8 || dy > 8) {
          hideImmediately();
        }
      }
    };

    const handleTouchEnd = () => {
      lastTouchTimeRef.current = Date.now();
      // Dismiss as soon as user lets go of touch
      hideImmediately();
    };

    // Keyboard focus support for accessibility
    const handleFocusIn = (e: FocusEvent) => {
      if (Date.now() - lastTouchTimeRef.current < 800) return;
      const target = getTooltipTarget(e.target);
      if (target) showForTarget(target, false);
    };

    const handleFocusOut = () => {
      triggerHideDebounced();
    };

    // Attach listeners with passive touch support
    document.addEventListener('mouseover', handleMouseOver, true);
    document.addEventListener('mouseout', handleMouseOut, true);
    document.addEventListener('touchstart', handleTouchStart, { capture: true, passive: true });
    document.addEventListener('touchmove', handleTouchMove, { capture: true, passive: true });
    document.addEventListener('touchend', handleTouchEnd, { capture: true, passive: true });
    document.addEventListener('touchcancel', handleTouchEnd, { capture: true, passive: true });
    document.addEventListener('focusin', handleFocusIn, true);
    document.addEventListener('focusout', handleFocusOut, true);
    document.addEventListener('mousedown', hideImmediately, true);
    window.addEventListener('scroll', hideImmediately, { capture: true, passive: true });

    return () => {
      observer.disconnect();
      document.removeEventListener('mouseover', handleMouseOver, true);
      document.removeEventListener('mouseout', handleMouseOut, true);
      document.removeEventListener('touchstart', handleTouchStart, true);
      document.removeEventListener('touchmove', handleTouchMove, true);
      document.removeEventListener('touchend', handleTouchEnd, true);
      document.removeEventListener('touchcancel', handleTouchEnd, true);
      document.removeEventListener('focusin', handleFocusIn, true);
      document.removeEventListener('focusout', handleFocusOut, true);
      document.removeEventListener('mousedown', hideImmediately, true);
      window.removeEventListener('scroll', hideImmediately, true);
      hideImmediately();
    };
  }, []);

  if (!active) return null;

  return (
    <div
      ref={tooltipRef}
      role="tooltip"
      aria-hidden={!coords?.ready}
      className={`fixed z-[99999] pointer-events-none select-none transition-opacity duration-150 ease-out w-max max-w-xs ${
        coords?.ready ? 'opacity-100' : 'opacity-0 pointer-events-none'
      }`}
      style={{
        left: coords?.ready ? `${coords.left}px` : '-9999px',
        top: coords?.ready ? `${coords.top}px` : '-9999px',
        visibility: coords?.ready ? 'visible' : 'hidden',
      }}
    >
      <div className="relative inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold tracking-wide shadow-2xl bg-neutral-900/95 dark:bg-neutral-950/95 text-white border border-white/15 dark:border-white/10 backdrop-blur-md whitespace-normal break-words text-left">
        <span className="leading-snug">{active.text}</span>
        {active.shortcut && (
          <kbd className="shrink-0 ml-1 px-1.5 py-0.5 text-[10px] font-mono bg-white/10 text-neutral-300 rounded border border-white/10">
            {active.shortcut}
          </kbd>
        )}

        {/* Dynamic Arrow Pointer securely aligned with target center */}
        {coords?.ready && coords.position === 'top' && (
          <div
            className="absolute bottom-[-5px] -translate-x-1/2 w-0 h-0 border-solid border-t-neutral-900/95 dark:border-t-neutral-950/95 border-x-transparent border-b-transparent border-t-[5px] border-x-[5px] border-b-0"
            style={{ left: `${coords.arrowOffset}px` }}
          />
        )}
        {coords?.ready && coords.position === 'bottom' && (
          <div
            className="absolute top-[-5px] -translate-x-1/2 w-0 h-0 border-solid border-b-neutral-900/95 dark:border-b-neutral-950/95 border-x-transparent border-t-transparent border-b-[5px] border-x-[5px] border-t-0"
            style={{ left: `${coords.arrowOffset}px` }}
          />
        )}
        {coords?.ready && coords.position === 'right' && (
          <div
            className="absolute left-[-5px] -translate-y-1/2 w-0 h-0 border-solid border-r-neutral-900/95 dark:border-r-neutral-950/95 border-y-transparent border-l-transparent border-r-[5px] border-y-[5px] border-l-0"
            style={{ top: `${coords.arrowOffset}px` }}
          />
        )}
        {coords?.ready && coords.position === 'left' && (
          <div
            className="absolute right-[-5px] -translate-y-1/2 w-0 h-0 border-solid border-l-neutral-900/95 dark:border-l-neutral-950/95 border-y-transparent border-r-transparent border-l-[5px] border-y-[5px] border-r-0"
            style={{ top: `${coords.arrowOffset}px` }}
          />
        )}
      </div>
    </div>
  );
};

export interface TooltipProps {
  content: string;
  position?: TooltipPlacement;
  shortcut?: string;
  children: React.ReactElement;
}

export const Tooltip: React.FC<TooltipProps> = ({ content, position = 'top', shortcut, children }) => {
  return React.cloneElement(children, {
    'data-tooltip': content,
    'data-tooltip-position': position,
    ...(shortcut ? { 'data-tooltip-shortcut': shortcut } : {}),
  });
};

export default GlobalTooltip;
