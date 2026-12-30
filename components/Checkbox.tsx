import React from 'react';

interface CheckboxProps {
    checked: boolean;
    onChange: (checked: boolean) => void;
    label?: string;
    ariaLabel?: string; // When the text next to it isn't part of it
    size?: 'sm' | 'md';
    className?: string;
}

const Checkbox: React.FC<CheckboxProps> = ({ checked, onChange, label, ariaLabel, size = 'md', className = '' }) => {
    const boxSize = size === 'sm' ? 'w-4 h-4' : 'w-5 h-5';
    const innerSize = size === 'sm' ? 'w-2 h-2' : 'w-3 h-3';
    const roundedClass = size === 'sm' ? 'rounded' : 'rounded-[6px]';
    const innerRoundedClass = size === 'sm' ? 'rounded-[2px]' : 'rounded-sm';

    return (
        <label onClick={(e) => e.stopPropagation()} className={`relative flex items-center gap-3 cursor-pointer select-none group ${className}`}>
            <input
                type="checkbox"
                checked={checked}
                onChange={(e) => onChange(e.target.checked)}
                aria-label={ariaLabel}
                className="peer absolute opacity-0 w-5 h-5 cursor-pointer"
            />
            <span className={`
                ${boxSize} ${roundedClass} border-[2px] flex items-center justify-center transition-colors shrink-0
                bg-bg-white dark:bg-card-dark
                peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-forest-green dark:peer-focus-visible:ring-accent-herb dark:ring-offset-bg-dark
                ${checked 
                    ? 'border-forest-green dark:border-accent-herb' 
                    : 'border-gray-500 dark:border-text-secondary-dark group-hover:border-forest-green dark:group-hover:border-accent-herb'
                }
            `}>
                <span className={`
                    ${innerSize} bg-forest-green dark:bg-accent-herb ${innerRoundedClass} transition-all duration-200
                    ${checked ? 'opacity-100 scale-100' : 'opacity-0 scale-0 group-hover:opacity-40 group-hover:scale-75'}
                `}></span>
            </span>
            {label && <span className="font-medium text-sm text-text-secondary dark:text-text-secondary-dark group-hover:text-forest-green dark:group-hover:text-white transition-colors">{label}</span>}
        </label>
    );
};

export default Checkbox;
