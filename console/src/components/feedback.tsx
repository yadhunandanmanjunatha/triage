import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { Spinner } from "./ui";

// --------------------------------------------------------------------- toasts
type ToastKind = "success" | "error" | "info" | "warn";
type Toast = { id: number; kind: ToastKind; title: string; detail?: string };
type ToastApi = (kind: ToastKind, title: string, detail?: string) => void;

const ToastCtx = createContext<ToastApi>(() => undefined);
export const useToast = () => useContext(ToastCtx);

const TOAST_ICON = { success: CheckCircle2, error: XCircle, info: Info, warn: AlertTriangle };

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    setToasts((t) => t.filter((x) => x.id !== id));
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
  }, []);

  const push = useCallback<ToastApi>(
    (kind, title, detail) => {
      const id = nextId.current++;
      setToasts((t) => [...t.slice(-4), { id, kind, title, detail }]);
      timers.current.set(id, window.setTimeout(() => dismiss(id), kind === "error" ? 8000 : 5000));
    },
    [dismiss],
  );

  useEffect(() => {
    const map = timers.current;
    return () => map.forEach((t) => window.clearTimeout(t));
  }, []);

  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="region" aria-label="Notifications" aria-live="polite">
        {toasts.map((t) => {
          const Icon = TOAST_ICON[t.kind];
          return (
            <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>
              <Icon size={18} className="toast-icon" aria-hidden="true" />
              <div className="toast-body">
                <p className="toast-title">{t.title}</p>
                {t.detail && <p className="toast-detail">{t.detail}</p>}
              </div>
              <button className="icon-btn" onClick={() => dismiss(t.id)} aria-label="Dismiss notification">
                <X size={14} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------------------------------------------------------------------- modal
export function Modal({ open, onClose, title, children, footer, size = "md", icon }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
  icon?: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const focusables = () =>
      Array.from(
        panel.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea, [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
    // Focus the first action (or the panel) so keyboard users land inside the dialog.
    window.setTimeout(() => (panel.current?.querySelector<HTMLElement>("[data-autofocus]") ?? focusables()[0] ?? panel.current)?.focus(), 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
      } else if (e.key === "Tab") {
        const f = focusables();
        if (!f.length) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panel} className={`modal modal-${size}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <header className="modal-head">
          <div className="modal-title-wrap">
            {icon && <span className="modal-icon" aria-hidden="true">{icon}</span>}
            <h2 id={titleId}>{title}</h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close dialog">
            <X size={16} />
          </button>
        </header>
        <div className="modal-content">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

// -------------------------------------------------------------------- confirm
type ConfirmOpts = {
  title: string;
  body: ReactNode;
  confirm?: string;
  cancel?: string;
  tone?: "danger" | "primary" | "warn";
};
type ConfirmApi = (opts: ConfirmOpts) => Promise<boolean>;
const ConfirmCtx = createContext<ConfirmApi>(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);

  const ask = useCallback<ConfirmApi>((opts) => new Promise<boolean>((resolve) => setState({ ...opts, resolve })), []);
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };

  const tone = state?.tone ?? "primary";
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      <Modal
        open={state !== null}
        onClose={() => close(false)}
        title={state?.title ?? ""}
        size="sm"
        icon={tone === "danger" ? <AlertTriangle size={18} /> : tone === "warn" ? <AlertTriangle size={18} /> : <Info size={18} />}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => close(false)}>
              {state?.cancel ?? "Cancel"}
            </button>
            <button className={`btn ${tone === "danger" ? "btn-danger" : tone === "warn" ? "btn-warn" : "btn-primary"}`} onClick={() => close(true)} data-autofocus>
              {state?.confirm ?? "Confirm"}
            </button>
          </>
        }
      >
        <div className="confirm-body">{state?.body}</div>
      </Modal>
    </ConfirmCtx.Provider>
  );
}

/** Button that shows a spinner and blocks re-clicks while its async action runs. */
export function AsyncButton({ onClick, children, className = "btn", disabled, busyLabel, title, ariaLabel }: {
  onClick: () => Promise<unknown>;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  busyLabel?: ReactNode;
  title?: string;
  ariaLabel?: string;
}) {
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return (
    <button
      className={className}
      disabled={disabled || busy}
      aria-busy={busy}
      title={title}
      aria-label={ariaLabel}
      onClick={async () => {
        setBusy(true);
        try {
          await onClick();
        } finally {
          if (alive.current) setBusy(false);
        }
      }}
    >
      {busy && <Spinner />}
      {busy && busyLabel ? busyLabel : children}
    </button>
  );
}
