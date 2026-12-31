import { AppSettings } from '../types';

export interface AIQuotaUsage {
  date: string; // YYYY-MM-DD
  videoImportsToday: number;
  fridgeScansToday: number;
  normalizationsToday: number;
  suggestionsToday: number;
  totalCalls: number;
}

const STORAGE_KEY = 'mykitchen_ai_quota_v1';

export const FREE_TIER_LIMITS = {
  videoImportsPerDay: 5,
  fridgeScansPerDay: 10,
  normalizationsPerDay: 25,
  suggestionsPerDay: 20,
};

// Set to false for now so users have unlimited AI extractions without hitting daily limits.
// We keep the entire quota data structures, tracking, and tier limits intact to reactivate later.
export const ENABLE_DAILY_QUOTA_ENFORCEMENT = false;

function getTodayString(): string {
  return new Date().toISOString().split('T')[0];
}

export function getAIQuotaUsage(): AIQuotaUsage {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const today = getTodayString();
    if (raw) {
      const parsed: AIQuotaUsage = JSON.parse(raw);
      if (parsed.date === today) {
        return parsed;
      }
    }
    // New day or first run: initialize fresh quota
    const fresh: AIQuotaUsage = {
      date: today,
      videoImportsToday: 0,
      fridgeScansToday: 0,
      normalizationsToday: 0,
      suggestionsToday: 0,
      totalCalls: 0,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
    return fresh;
  } catch (e) {
    return {
      date: getTodayString(),
      videoImportsToday: 0,
      fridgeScansToday: 0,
      normalizationsToday: 0,
      suggestionsToday: 0,
      totalCalls: 0,
    };
  }
}

export function recordAIAction(action: 'video' | 'fridge' | 'normalize' | 'suggest'): void {
  try {
    const usage = getAIQuotaUsage();
    if (action === 'video') usage.videoImportsToday += 1;
    if (action === 'fridge') usage.fridgeScansToday += 1;
    if (action === 'normalize') usage.normalizationsToday += 1;
    if (action === 'suggest') usage.suggestionsToday += 1;
    usage.totalCalls += 1;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(usage));
  } catch (e) {
    console.error('Failed to record AI action quota:', e);
  }
}

export function checkAIQuota(
  action: 'video' | 'fridge' | 'normalize' | 'suggest',
  settings?: AppSettings
): { allowed: boolean; remaining: number; max: number; isBYOK: boolean; reason?: string } {
  const hasBYOK = Boolean(
    (settings?.ai?.apiKey && settings.ai.apiKey.trim().length > 5) ||
    (settings?.ai?.openaiApiKey && settings.ai.openaiApiKey.trim().length > 5) ||
    (settings?.ai?.claudeApiKey && settings.ai.claudeApiKey.trim().length > 5)
  );

  // If daily quota enforcement is paused for now, grant unlimited usage with the master key
  if (!ENABLE_DAILY_QUOTA_ENFORCEMENT || hasBYOK) {
    return { allowed: true, remaining: Infinity, max: Infinity, isBYOK: true };
  }

  const usage = getAIQuotaUsage();

  if (action === 'video') {
    const remaining = Math.max(0, FREE_TIER_LIMITS.videoImportsPerDay - usage.videoImportsToday);
    const allowed = remaining > 0;
    return {
      allowed,
      remaining,
      max: FREE_TIER_LIMITS.videoImportsPerDay,
      isBYOK: false,
      reason: allowed ? undefined : 'Daily free video extraction limit reached (5/day). Add your own API key in Settings for unlimited extractions.',
    };
  }

  if (action === 'fridge') {
    const remaining = Math.max(0, FREE_TIER_LIMITS.fridgeScansPerDay - usage.fridgeScansToday);
    const allowed = remaining > 0;
    return {
      allowed,
      remaining,
      max: FREE_TIER_LIMITS.fridgeScansPerDay,
      isBYOK: false,
      reason: allowed ? undefined : 'Daily free fridge scan limit reached (10/day). Add your own API key in Settings for unlimited scans.',
    };
  }

  if (action === 'normalize') {
    const remaining = Math.max(0, FREE_TIER_LIMITS.normalizationsPerDay - usage.normalizationsToday);
    const allowed = remaining > 0;
    return {
      allowed,
      remaining,
      max: FREE_TIER_LIMITS.normalizationsPerDay,
      isBYOK: false,
      reason: allowed ? undefined : 'Daily free ingredient cleanup limit reached.',
    };
  }

  const remaining = Math.max(0, FREE_TIER_LIMITS.suggestionsPerDay - usage.suggestionsToday);
  const allowed = remaining > 0;
  return {
    allowed,
    remaining,
    max: FREE_TIER_LIMITS.suggestionsPerDay,
    isBYOK: false,
    reason: allowed ? undefined : 'Daily free suggestions limit reached.',
  };
}
