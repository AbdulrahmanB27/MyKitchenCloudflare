export interface Schedule {
    days: string[]; // DAY ids, in week order
    start: string; // "11:00 AM"
    end: string;
}

export const DAYS = [
    { id: 'Su', label: 'S', full: 'Sun' },
    { id: 'Mo', label: 'M', full: 'Mon' },
    { id: 'Tu', label: 'T', full: 'Tue' },
    { id: 'We', label: 'W', full: 'Wed' },
    { id: 'Th', label: 'T', full: 'Thu' },
    { id: 'Fr', label: 'F', full: 'Fri' },
    { id: 'Sa', label: 'S', full: 'Sat' },
];

const NAMED: Record<string, string[]> = {
    Daily: DAYS.map(d => d.id),
    Weekdays: ['Mo', 'Tu', 'We', 'Th', 'Fr'],
    Weekends: ['Su', 'Sa'],
};

export const DEFAULT_SCHEDULE: Schedule = { days: NAMED.Weekdays, start: '11:00 AM', end: '9:00 PM' };

export const toggleDay = (days: string[], id: string): string[] =>
    DAYS.map(d => d.id).filter(day => day === id ? !days.includes(day) : days.includes(day));

// "Wed, Thu, Fri, Sat 5:00 PM - 10:00 PM"
export const formatOpenHours = ({ days, start, end }: Schedule): string => {
    if (days.length === 0) return '';
    const name = Object.keys(NAMED).find(key => NAMED[key].length === days.length && NAMED[key].every(day => days.includes(day)));
    return `${name || DAYS.filter(d => days.includes(d.id)).map(d => d.full).join(', ')} ${start} - ${end}`;
};

// The other way around. Returns null for hours written in some other way.
export const parseOpenHours = (text: string | undefined): Schedule | null => {
    const match = (text || '').trim().match(/^([A-Za-z, ]+?)\s+(\d{1,2}:\d{2} [AP]M)\s*-\s*(\d{1,2}:\d{2} [AP]M)$/);
    if (!match) return null;
    const names = match[1].split(/\s*,\s*/);
    const days = NAMED[match[1]] || DAYS.filter(d => names.includes(d.full)).map(d => d.id);
    if (!NAMED[match[1]] && days.length !== names.length) return null;
    return { days, start: match[2], end: match[3] };
};
