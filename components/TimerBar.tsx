import React from 'react';
import { Bell, Timer, X } from 'lucide-react';
import { removeTimer, useTimers } from '../services/timers';
import { formatTimer, getShownSeconds, isDone, KitchenTimer } from '../utils/timers';

interface TimerBarProps {
    onOpen: (timer: KitchenTimer) => void;
    hiddenTimerId?: string; // The one that's already on screen
}

// Running timers, wherever you are in the app
const TimerBar: React.FC<TimerBarProps> = ({ onOpen, hiddenTimerId }) => {
    const { timers, now } = useTimers();
    const shown = timers.filter(timer => timer.startedAt !== null && timer.id !== hiddenTimerId);
    if (shown.length === 0) return null;

    return (
        <ul aria-label="Running timers" className="flex-none flex gap-2 overflow-x-auto no-scrollbar px-4 py-2 bg-bg-subtle dark:bg-bg-dark border-t border-border-thin dark:border-border-dark">
            {shown.map(timer => {
                const isRinging = isDone(timer, now);
                return (
                    <li key={timer.id} className={`flex items-center rounded-full shrink-0 border text-sm font-bold ${isRinging ? 'bg-red-600 border-red-600 text-white' : 'bg-white dark:bg-card-dark border-border-thin dark:border-border-dark text-text-main dark:text-white'}`}>
                        <button onClick={() => onOpen(timer)} className="flex items-center gap-2 pl-3 py-2 min-h-11">
                            {isRinging ? <Bell size={16} className="animate-pulse" /> : <Timer size={16} className="text-forest-green dark:text-accent-herb" />}
                            <span className="max-w-[45vw] truncate font-medium">{timer.label}</span>
                            <span className="font-mono">{isRinging ? 'Done' : formatTimer(getShownSeconds(timer, now))}</span>
                        </button>
                        <button onClick={() => removeTimer(timer.id)} aria-label={`Stop timer: ${timer.label}`} className="px-3 py-2 min-h-11 opacity-70 hover:opacity-100">
                            <X size={16} />
                        </button>
                    </li>
                );
            })}
        </ul>
    );
};

export default TimerBar;
