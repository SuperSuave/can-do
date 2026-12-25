import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

interface ModalDialogProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}

/**
 * Native <dialog> modal wrapper following modern-web-guidance (dialog):
 * - Opens via showModal() (never open attribute or show())
 * - Omits redundant role="dialog" / aria-modal
 * - Resets dialog.returnValue on close
 * - Pointer-bounds backdrop light-dismiss fallback when closedBy is unsupported
 */
export function ModalDialog({ open, title, subtitle, onClose, children }: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const titleId = useId();
  const pressedOutsideRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      titleRef.current?.focus({ preventScroll: true });
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const isPointerOutside = (e: React.PointerEvent<HTMLDialogElement>): boolean => {
    const dialog = dialogRef.current;
    if (!dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    );
  };

  return (
    <dialog
      ref={dialogRef}
      className="cando-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={(e) => {
        const dialog = e.currentTarget;
        dialog.returnValue = '';
        onClose();
      }}
      onPointerDown={(e) => {
        if (!('closedBy' in HTMLDialogElement.prototype)) {
          pressedOutsideRef.current = isPointerOutside(e);
        }
      }}
      onPointerUp={(e) => {
        if (!('closedBy' in HTMLDialogElement.prototype)) {
          if (pressedOutsideRef.current && isPointerOutside(e)) {
            e.currentTarget.close();
          }
          pressedOutsideRef.current = false;
        }
      }}
    >
      <div
        className="sticky top-0 z-10 flex items-start justify-between gap-3 px-5 pt-5 pb-3.5"
        style={{
          backgroundColor: 'var(--tactile-card-bg)',
          borderBottom: '1px solid color-mix(in oklab, var(--separator) 75%, transparent)',
        }}
      >
        <div className="min-w-0">
          <h1
            ref={titleRef}
            id={titleId}
            tabIndex={-1}
            className="text-lg font-semibold leading-tight outline-none"
          >
            {title}
          </h1>
          {subtitle && (
            <p className="text-xs mt-1 leading-snug" style={{ color: 'var(--muted)' }}>
              {subtitle}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close dialog"
          className="dash-tactile-icon-btn flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <div
        className="px-5 pt-4"
        style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}
      >
        {children}
      </div>
    </dialog>
  );
}
