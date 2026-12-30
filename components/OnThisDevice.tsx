import React from 'react';
import { Smartphone } from 'lucide-react';
import * as db from '../services/db';

// For screens that don't sync, so nobody expects their family to see them
const OnThisDevice: React.FC = () => (
    <p className="flex items-center gap-1.5 text-sm text-text-secondary dark:text-text-secondary-dark">
        <Smartphone size={14} className="shrink-0" />
        {db.hasAuthToken() ? "On this device. Your family doesn't see it." : 'On this device'}
    </p>
);

export default OnThisDevice;
