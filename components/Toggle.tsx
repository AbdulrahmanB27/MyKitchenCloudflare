import React from 'react';

interface SwitchProps {
    label: string; // For screen readers
    checked: boolean;
    onChange: (checked: boolean) => void;
}

// The switch itself. The text next to it goes in SettingSwitch.
export const Switch: React.FC<SwitchProps> = ({ label, checked, onChange }) => (
    <span className="relative shrink-0 inline-flex">
        <input type="checkbox" role="switch" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} className="peer absolute inset-0 opacity-0 w-11 h-6 cursor-pointer" />
        <span className="pointer-events-none w-11 h-6 rounded-full p-0.5 transition-colors bg-gray-400 dark:bg-gray-600 peer-checked:bg-forest-green dark:peer-checked:bg-accent-herb peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-forest-green dark:peer-focus-visible:ring-accent-herb dark:ring-offset-bg-dark">
            <span className={`block size-5 rounded-full bg-white transition-transform ${checked ? 'translate-x-5' : ''}`}></span>
        </span>
    </span>
);

interface SettingSwitchProps {
    title: string;
    description: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
    padded?: boolean;
}

// A setting with a switch. The whole row can be pressed.
export const SettingSwitch: React.FC<SettingSwitchProps> = ({ title, description, checked, onChange, padded = true }) => (
    <label className={`${padded ? 'p-3' : ''} flex items-center justify-between gap-4 cursor-pointer`}>
        <span>
            <span className="block font-bold text-text-main dark:text-white text-xs">{title}</span>
            <span className="block text-[11px] text-text-secondary">{description}</span>
        </span>
        <Switch label={title} checked={checked} onChange={onChange} />
    </label>
);
