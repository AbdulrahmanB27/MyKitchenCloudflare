import React from 'react';

interface ToggleProps {
    title: string;
    description: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
}

// A setting with a switch. The whole row can be pressed.
const Toggle: React.FC<ToggleProps> = ({ title, description, checked, onChange }) => (
    <label className="relative bg-bg-subtle dark:bg-card-dark rounded-xl p-4 border border-border-thin dark:border-border-dark flex items-center justify-between gap-4 cursor-pointer">
        <span>
            <span className="block text-sm font-bold text-text-main dark:text-white mb-1">{title}</span>
            <span className="block text-xs text-text-secondary">{description}</span>
        </span>
        <input type="checkbox" role="switch" aria-label={title} checked={checked} onChange={(e) => onChange(e.target.checked)} className="peer absolute opacity-0 right-4 w-11 h-6 cursor-pointer" />
        <span className="shrink-0 w-11 h-6 rounded-full p-0.5 transition-colors bg-gray-400 dark:bg-gray-600 peer-checked:bg-forest-green dark:peer-checked:bg-accent-herb peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-forest-green dark:peer-focus-visible:ring-accent-herb dark:ring-offset-bg-dark">
            <span className={`block size-5 rounded-full bg-white transition-transform ${checked ? 'translate-x-5' : ''}`}></span>
        </span>
    </label>
);

export default Toggle;
