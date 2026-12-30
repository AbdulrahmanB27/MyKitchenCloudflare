import React, { useEffect, useRef, useState } from 'react';

// Open dialogs, the newest last. Only the newest one listens to the keyboard.
const openDialogs: symbol[] = [];
export const isDialogOpen = () => openDialogs.length > 0;

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

type DialogProps = Omit<React.HTMLAttributes<HTMLElement>, 'onSubmit'> & {
    label: string; // What a screen reader announces
    onClose: () => void; // For the Escape key
    as?: 'div' | 'form';
    onSubmit?: React.FormEventHandler<HTMLElement>;
    isAlert?: boolean; // Asks a question that has to be answered
};

// The box of a dialog. It takes the focus when it opens, keeps the Tab key inside, closes with Escape,
// and gives the focus back to the button that opened it.
const Dialog: React.FC<DialogProps> = ({ label, onClose, as: Box = 'div', isAlert, className = '', children, ...rest }) => {
    const box = useRef<HTMLElement>(null);
    const [opener] = useState(() => document.activeElement as HTMLElement | null);
    const close = useRef(onClose);
    close.current = onClose;

    useEffect(() => {
        const id = Symbol(label);
        openDialogs.push(id);
        if (!box.current?.contains(document.activeElement)) box.current?.focus({ preventScroll: true });

        const handleKeyDown = (e: KeyboardEvent) => {
            if (openDialogs[openDialogs.length - 1] !== id || e.defaultPrevented) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                close.current();
            } else if (e.key === 'Tab' && box.current) {
                const targets = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(el => el.getClientRects().length > 0);
                if (targets.length === 0) return;
                const [first, last] = [targets[0], targets[targets.length - 1]];
                const current = document.activeElement;
                if (!box.current.contains(current) || (e.shiftKey ? current === first || current === box.current : current === last)) {
                    e.preventDefault();
                    (e.shiftKey ? last : first).focus();
                }
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            openDialogs.splice(openDialogs.indexOf(id), 1);
            if (opener?.isConnected) opener.focus({ preventScroll: true });
        };
    }, []);

    return (
        <Box
            ref={box as React.RefObject<any>}
            role={isAlert ? 'alertdialog' : 'dialog'}
            aria-modal="true"
            aria-label={label}
            tabIndex={-1}
            className={`outline-none ${className}`}
            {...rest}
        >
            {children}
        </Box>
    );
};

export default Dialog;
