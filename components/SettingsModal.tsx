import React, { useEffect, useState, useMemo } from 'react';
import {
    X, Moon, Sun, Monitor, Sparkles, Eye, EyeOff, HardDrive, FolderOpen,
    ChevronDown, ChevronRight, RefreshCw, CheckCircle2, AlertCircle,
    Trash2, Users, Sliders, Download, Upload
} from 'lucide-react';
import Dialog from './Dialog';
import { SettingSwitch, Switch } from './Toggle';
import Checkbox from './Checkbox';
import { AppSettings, AISettings, AIProvider, Recipe, DirectoryBackupSettings, BackupFrequency } from '../types';
import { ENABLE_RESTAURANTS, ENABLE_RECIPE_SWIPE, ENABLE_VOICE_EXPERIMENTAL } from '../constants';
import { 
    isNativeFileSystemSupported, 
    requestDirectoryPicker, 
    writeBackupToDirectory, 
    clearDirectoryHandle,
    filterRecipesByScope
} from '../services/localDirectoryBackup';
import { getSavedSessions, getCurrentFamilyId } from '../services/db';
import { AIStatus, getAIStatus } from '../services/ai';

interface SettingsModalProps {
    onClose: () => void;
    settings: AppSettings;
    onUpdateSettings: (settings: AppSettings) => void;
    onExport: () => void;
    onImport: () => void;
    recipes?: Recipe[];
}

const defaultAISettings: AISettings = {
    enabled: false,
    provider: 'gemini',
    apiKey: '',
    openaiApiKey: '',
    claudeApiKey: '',
    features: {
        videoExtraction: true,
        fridgeScanning: true,
        ingredientNormalization: true,
        recipeSuggestions: true,
        voiceAssistant: true,
    },
};

const SettingsModal: React.FC<SettingsModalProps> = ({ onClose, settings, onUpdateSettings, onExport, onImport, recipes = [] }) => {
    const [aiStatus, setAIStatus] = useState<AIStatus | null>(null);
    const [showKey, setShowKey] = useState(false);
    const [showAIConfig, setShowAIConfig] = useState(false);
    const [showAdvanced, setShowAdvanced] = useState(false);
    const [isConnectingDir, setIsConnectingDir] = useState(false);
    const [isBackingUpNow, setIsBackingUpNow] = useState(false);
    const [backupStatusMessage, setBackupStatusMessage] = useState<string | null>(null);

    const isFSSupported = isNativeFileSystemSupported();
    const currentAI: AISettings = settings.ai || defaultAISettings;
    const backupConfig = settings.directoryBackup;

    // Available family options for backup
    const savedSessions = useMemo(() => getSavedSessions(), []);
    const activeFamilyId = getCurrentFamilyId();

    const currentScope = backupConfig?.familyScope || 'all';
    const inScopeCount = useMemo(() => {
        return filterRecipesByScope(recipes, currentScope).length;
    }, [recipes, currentScope]);

    // Whether this site has a key of its own, so people know if they need one
    useEffect(() => {
        if (currentAI.enabled) getAIStatus().then(setAIStatus);
    }, [currentAI.enabled]);

    // AI handlers
    const handleToggleAI = (enabled: boolean) => {
        onUpdateSettings({
            ...settings,
            ai: { ...currentAI, enabled },
        });
    };

    const handleSelectProvider = (provider: AIProvider) => {
        onUpdateSettings({
            ...settings,
            ai: { ...currentAI, provider },
        });
    };

    const handleUpdateAPIKey = (apiKey: string) => {
        onUpdateSettings({
            ...settings,
            ai: { ...currentAI, apiKey },
        });
    };

    const handleUpdateOpenAIKey = (openaiApiKey: string) => {
        onUpdateSettings({
            ...settings,
            ai: { ...currentAI, openaiApiKey },
        });
    };

    const handleUpdateClaudeKey = (claudeApiKey: string) => {
        onUpdateSettings({
            ...settings,
            ai: { ...currentAI, claudeApiKey },
        });
    };

    const handleUpdateInstagramCookie = (instagramCookie: string) => {
        onUpdateSettings({
            ...settings,
            ai: { ...currentAI, instagramCookie },
        });
    };

    const handleToggleFeature = (feature: keyof AISettings['features'], value: boolean) => {
        onUpdateSettings({
            ...settings,
            ai: {
                ...currentAI,
                features: { ...currentAI.features, [feature]: value },
            },
        });
    };

    // Directory Backup Handlers
    const handleSelectFolder = async () => {
        try {
            setIsConnectingDir(true);
            setBackupStatusMessage(null);
            const { folderName } = await requestDirectoryPicker();
            
            const updatedBackup: DirectoryBackupSettings = {
                enabled: true,
                folderName,
                frequency: backupConfig?.frequency || 'daily',
                familyScope: backupConfig?.familyScope || 'all',
                includeReviews: backupConfig?.includeReviews ?? true,
                includePlansAndShopping: backupConfig?.includePlansAndShopping ?? true,
                limitEnabled: backupConfig?.limitEnabled ?? true,
                limitCount: backupConfig?.limitCount ?? 10,
                lastBackupTime: Date.now(),
                lastBackupStatus: 'success',
                lastBackupType: 'auto',
            };

            const updatedSettings: AppSettings = {
                ...settings,
                directoryBackup: updatedBackup,
            };

            onUpdateSettings(updatedSettings);

            if (recipes.length > 0) {
                // Initial backup is marked as auto
                const res = await writeBackupToDirectory(recipes, updatedSettings, false);
                if (res.success) {
                    setBackupStatusMessage(`Connected! Initial backup saved (${res.count} recipes).`);
                } else {
                    setBackupStatusMessage(`Connected to ${folderName}.`);
                }
            } else {
                setBackupStatusMessage(`Connected to ${folderName}.`);
            }
        } catch (e: any) {
            if (e.name !== 'AbortError') {
                setBackupStatusMessage('Could not connect folder: ' + (e.message || 'Cancelled'));
            }
        } finally {
            setIsConnectingDir(false);
        }
    };

    // Manual backup stays forever unless manually deleted by user
    const handleManualBackupNow = async () => {
        setIsBackingUpNow(true);
        setBackupStatusMessage(null);
        try {
            const res = await writeBackupToDirectory(recipes, settings, true);
            if (res.success) {
                setBackupStatusMessage(`Manual backup saved! (Permanent: ${res.filename})`);
                onUpdateSettings({
                    ...settings,
                    directoryBackup: {
                        ...(settings.directoryBackup || { enabled: true, frequency: 'daily', familyScope: 'all' }),
                        lastBackupTime: Date.now(),
                        lastBackupStatus: 'success',
                        lastErrorMessage: undefined,
                        lastBackupCount: res.count,
                        lastBackupType: 'manual',
                    },
                });
            } else {
                setBackupStatusMessage(res.error || 'Backup failed');
            }
        } catch (e: any) {
            setBackupStatusMessage(e?.message || 'Backup failed');
        } finally {
            setIsBackingUpNow(false);
        }
    };

    const handleDisconnectFolder = async () => {
        await clearDirectoryHandle();
        onUpdateSettings({
            ...settings,
            directoryBackup: undefined,
        });
        setBackupStatusMessage('Folder disconnected.');
    };

    const updateBackupConfig = (patch: Partial<DirectoryBackupSettings>) => {
        if (!settings.directoryBackup) return;
        onUpdateSettings({
            ...settings,
            directoryBackup: {
                ...settings.directoryBackup,
                ...patch,
            },
        });
    };

    return (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4" onClick={onClose}>
            <Dialog label="Settings" onClose={onClose} onClick={e => e.stopPropagation()} className="bg-white dark:bg-bg-dark rounded-2xl w-full max-w-lg max-h-[90vh] overflow-hidden flex flex-col shadow-2xl relative border border-border-thin dark:border-border-dark animate-in fade-in zoom-in-95 duration-150">
                
                {/* Header */}
                <div className="p-4 border-b border-border-thin dark:border-border-dark flex justify-between items-center bg-bg-subtle dark:bg-card-dark">
                    <h2 className="text-base font-bold text-text-main dark:text-white flex items-center gap-2">
                        <Sliders size={18} className="text-forest-green dark:text-accent-herb" />
                        Settings
                    </h2>
                    <button 
                        onClick={onClose} 
                        className="p-1.5 text-text-secondary hover:text-text-main dark:hover:text-white rounded-lg hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                        aria-label="Close"
                    >
                        <X size={18} />
                    </button>
                </div>

                <div className="p-5 overflow-y-auto space-y-6 custom-scrollbar text-sm">
                    
                    {/* 1. Theme Appearance */}
                    <div>
                        <h3 className="text-xs font-bold text-text-secondary uppercase tracking-wider mb-2">
                            Appearance
                        </h3>
                        <div className="grid grid-cols-3 gap-2 p-1 bg-bg-subtle dark:bg-card-dark rounded-xl border border-border-thin dark:border-border-dark">
                            <button 
                                type="button"
                                aria-pressed={settings.theme === 'light'}
                                onClick={() => onUpdateSettings({ ...settings, theme: 'light' })}
                                className={`py-2 px-3 rounded-lg font-bold text-xs flex items-center justify-center gap-1.5 transition-all ${
                                    settings.theme === 'light'
                                        ? 'bg-white dark:bg-bg-dark text-forest-green dark:text-accent-herb shadow-xs border border-border-thin dark:border-border-dark'
                                        : 'text-text-secondary hover:text-text-main dark:hover:text-white'
                                }`}
                            >
                                <Sun size={15} />
                                <span>Light</span>
                            </button>
                            <button 
                                type="button"
                                aria-pressed={settings.theme === 'dark'}
                                onClick={() => onUpdateSettings({ ...settings, theme: 'dark' })}
                                className={`py-2 px-3 rounded-lg font-bold text-xs flex items-center justify-center gap-1.5 transition-all ${
                                    settings.theme === 'dark'
                                        ? 'bg-white dark:bg-bg-dark text-forest-green dark:text-accent-herb shadow-xs border border-border-thin dark:border-border-dark'
                                        : 'text-text-secondary hover:text-text-main dark:hover:text-white'
                                }`}
                            >
                                <Moon size={15} />
                                <span>Dark</span>
                            </button>
                            <button 
                                type="button"
                                aria-pressed={settings.theme === 'system'}
                                onClick={() => onUpdateSettings({ ...settings, theme: 'system' })}
                                className={`py-2 px-3 rounded-lg font-bold text-xs flex items-center justify-center gap-1.5 transition-all ${
                                    settings.theme === 'system'
                                        ? 'bg-white dark:bg-bg-dark text-forest-green dark:text-accent-herb shadow-xs border border-border-thin dark:border-border-dark'
                                        : 'text-text-secondary hover:text-text-main dark:hover:text-white'
                                }`}
                            >
                                <Monitor size={15} />
                                <span>System</span>
                            </button>
                        </div>
                    </div>

                    {/* 2. Preferences & Features (Above AI section) */}
                    <div>
                        <h3 className="text-xs font-bold text-text-secondary uppercase tracking-wider mb-2">
                            Preferences & Features
                        </h3>
                        <div className="bg-bg-subtle dark:bg-card-dark rounded-xl border border-border-thin dark:border-border-dark divide-y divide-border-thin dark:divide-border-dark">
                            <SettingSwitch title="Compact Mobile Grid" description="Two recipe columns on mobile screens" checked={!!settings.compactMobileView} onChange={(checked) => onUpdateSettings({ ...settings, compactMobileView: checked })} />
                            <SettingSwitch title="Recipe Swipe Mode" description="Card deck to quickly pick meals. Opens from the play button on the recipes page." checked={settings.enableRecipeSwipe ?? ENABLE_RECIPE_SWIPE} onChange={(checked) => onUpdateSettings({ ...settings, enableRecipeSwipe: checked })} />
                            <SettingSwitch title="Eat Out (Restaurants)" description="Track favorite spots and dining votes" checked={settings.enableRestaurants ?? ENABLE_RESTAURANTS} onChange={(checked) => onUpdateSettings({ ...settings, enableRestaurants: checked })} />
                            <SettingSwitch title="Voice Commands" description="Hands-free navigation during Cook Mode" checked={settings.enableExperimentalVoice ?? ENABLE_VOICE_EXPERIMENTAL} onChange={(checked) => onUpdateSettings({ ...settings, enableExperimentalVoice: checked })} />
                        </div>
                    </div>

                    {/* 3. AI Culinary Assistant (Now below Preferences & Features, with dropdown for details) */}
                    <div>
                        <div className="flex items-center justify-between mb-2">
                            <h3 className="text-xs font-bold text-text-secondary uppercase tracking-wider flex items-center gap-1.5">
                                <Sparkles size={14} className="text-forest-green dark:text-accent-herb" />
                                AI Assistant
                            </h3>
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-forest-green/10 text-forest-green dark:bg-accent-herb/20 dark:text-accent-herb">
                                Optional
                            </span>
                        </div>

                        {/* Master AI Card */}
                        <div className="p-3.5 bg-bg-subtle dark:bg-card-dark rounded-xl border border-border-thin dark:border-border-dark space-y-3">
                            <SettingSwitch padded={false} title="Enable AI Assistant" description="Smart video imports, fridge scanner & suggestions" checked={!!currentAI.enabled} onChange={handleToggleAI} />

                            {/* Dropdown to reveal other AI info (collapsed by default, doesn't always take over) */}
                            {currentAI.enabled && (
                                <div className="pt-2 border-t border-border-thin dark:border-border-dark">
                                    <button
                                        type="button"
                                        onClick={() => setShowAIConfig(!showAIConfig)}
                                        className="w-full flex items-center justify-between text-xs font-semibold text-text-secondary hover:text-text-main dark:hover:text-white transition-colors cursor-pointer py-1"
                                    >
                                        <span className="flex items-center gap-1.5">
                                            <span>Configure Provider & Capabilities</span>
                                            <span className="text-[10px] text-forest-green dark:text-accent-herb font-bold uppercase tracking-wider">
                                                ({currentAI.provider || 'gemini'})
                                            </span>
                                        </span>
                                        {showAIConfig ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                    </button>

                                    {showAIConfig && (
                                        <div className="mt-3 space-y-3.5 animate-in fade-in duration-150">
                                            {/* Provider Tabs */}
                                            <div className="flex items-center justify-between text-xs">
                                                <span className="text-text-secondary font-medium">Provider:</span>
                                                <div className="flex p-0.5 bg-white dark:bg-bg-dark rounded-lg border border-border-thin dark:border-border-dark text-[11px]">
                                                    <button
                                                        type="button"
                                                        onClick={() => handleSelectProvider('gemini')}
                                                        className={`px-2.5 py-1 rounded-md font-bold transition-all ${
                                                            (!currentAI.provider || currentAI.provider === 'gemini')
                                                                ? 'bg-forest-green dark:bg-accent-herb text-white dark:text-black shadow-xs'
                                                                : 'text-text-secondary hover:text-text-main dark:hover:text-white'
                                                        }`}
                                                    >
                                                        Gemini (Default)
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleSelectProvider('openai')}
                                                        className={`px-2.5 py-1 rounded-md font-bold transition-all ${
                                                            currentAI.provider === 'openai'
                                                                ? 'bg-forest-green dark:bg-accent-herb text-white dark:text-black shadow-xs'
                                                                : 'text-text-secondary hover:text-text-main dark:hover:text-white'
                                                        }`}
                                                    >
                                                        OpenAI
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleSelectProvider('claude')}
                                                        className={`px-2.5 py-1 rounded-md font-bold transition-all ${
                                                            currentAI.provider === 'claude'
                                                                ? 'bg-forest-green dark:bg-accent-herb text-white dark:text-black shadow-xs'
                                                                : 'text-text-secondary hover:text-text-main dark:hover:text-white'
                                                        }`}
                                                    >
                                                        Claude
                                                    </button>
                                                </div>
                                            </div>

                                            {/* Provider API Key */}
                                            <div className="space-y-1">
                                                <div className="flex justify-between items-center text-[10px] uppercase font-bold text-text-secondary">
                                                    <span>
                                                        {currentAI.provider === 'openai' ? 'OpenAI API Key' : currentAI.provider === 'claude' ? 'Claude API Key' : aiStatus?.hasPreinstalledKey ? 'Gemini API Key (optional)' : 'Gemini API Key'}
                                                    </span>
                                                    {(!currentAI.provider || currentAI.provider === 'gemini') && aiStatus?.hasPreinstalledKey && (
                                                        <span className="text-forest-green dark:text-accent-herb normal-case font-medium">Works without your own key</span>
                                                    )}
                                                </div>
                                                <div className="relative">
                                                    <input 
                                                        type={showKey ? "text" : "password"}
                                                        value={
                                                            currentAI.provider === 'openai' 
                                                                ? (currentAI.openaiApiKey || '') 
                                                                : currentAI.provider === 'claude' 
                                                                    ? (currentAI.claudeApiKey || '') 
                                                                    : (currentAI.apiKey || '')
                                                        }
                                                        aria-label={currentAI.provider === 'openai' ? 'OpenAI API key' : currentAI.provider === 'claude' ? 'Claude API key' : 'Gemini API key'}
                                                        autoComplete="off"
                                                        onChange={(e) => {
                                                            if (currentAI.provider === 'openai') handleUpdateOpenAIKey(e.target.value);
                                                            else if (currentAI.provider === 'claude') handleUpdateClaudeKey(e.target.value);
                                                            else handleUpdateAPIKey(e.target.value);
                                                        }}
                                                        placeholder={
                                                            currentAI.provider === 'openai' 
                                                                ? 'sk-proj-...' 
                                                                : currentAI.provider === 'claude' 
                                                                    ? 'sk-ant-api03-...' 
                                                                    : aiStatus?.hasPreinstalledKey ? 'Leave blank to use the site\'s key' : 'Paste your Gemini key'
                                                        }
                                                        className="w-full px-2.5 py-1.5 pr-8 rounded-lg border border-border-thin dark:border-border-dark bg-white dark:bg-bg-dark text-xs font-mono focus:outline-none focus:ring-1 focus:ring-forest-green dark:focus:ring-accent-herb"
                                                    />
                                                    <button 
                                                        type="button"
                                                        onClick={() => setShowKey(!showKey)}
                                                        aria-label={showKey ? 'Hide key' : 'Show key'}
                                                        className="absolute right-2 top-1/2 -translate-y-1/2 text-text-secondary hover:text-text-main dark:hover:text-white"
                                                    >
                                                        {showKey ? <EyeOff size={13} /> : <Eye size={13} />}
                                                    </button>
                                                </div>
                                                {aiStatus && !aiStatus.hasPreinstalledKey && !(currentAI.openaiApiKey || currentAI.claudeApiKey || currentAI.apiKey) && (
                                                    <p className="text-[10px] text-text-secondary leading-tight">
                                                        This site has no key of its own yet, so the AI features need yours. Links to most recipe websites work without one.
                                                    </p>
                                                )}
                                            </div>

                                            {/* Optional Instagram Auto-Download Session, only where the server can download videos */}
                                            {aiStatus?.canDownloadVideos && <div className="space-y-1 pt-1">
                                                <div className="flex justify-between items-center text-[10px] uppercase font-bold text-text-secondary">
                                                    <span>Instagram Auto-Download (Optional)</span>
                                                    <span className="text-[10px] lowercase text-forest-green dark:text-accent-herb font-medium">Bypasses login wall</span>
                                                </div>
                                                <input 
                                                    type="password"
                                                    aria-label="Instagram session cookie"
                                                    value={currentAI.instagramCookie || ''}
                                                    onChange={(e) => handleUpdateInstagramCookie(e.target.value)}
                                                    placeholder="sessionid cookie (for automatic reel downloading via link)"
                                                    className="w-full px-2.5 py-1.5 rounded-lg border border-border-thin dark:border-border-dark bg-white dark:bg-bg-dark text-xs font-mono focus:outline-none focus:ring-1 focus:ring-forest-green dark:focus:ring-accent-herb"
                                                />
                                                <p className="text-[10px] text-text-secondary leading-tight opacity-80">
                                                    Optional: Allows the server to download Instagram video streams directly from links. If blank, you can upload the video or screen recording directly in the import modal.
                                                </p>
                                            </div>}

                                            {/* Capabilities (Using the custom Checkbox component) */}
                                            <div className="pt-2 border-t border-border-thin dark:border-border-dark space-y-2">
                                                <div className="text-[10px] font-bold uppercase tracking-wider text-text-secondary">
                                                    Enabled Capabilities
                                                </div>

                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                                                    <div className="p-2 rounded-lg bg-white dark:bg-bg-dark border border-border-thin dark:border-border-dark">
                                                        <Checkbox 
                                                            checked={currentAI.features.videoExtraction}
                                                            onChange={(val) => handleToggleFeature('videoExtraction', val)}
                                                            label="Video Recipe Import"
                                                            size="sm"
                                                        />
                                                    </div>

                                                    <div className="p-2 rounded-lg bg-white dark:bg-bg-dark border border-border-thin dark:border-border-dark">
                                                        <Checkbox 
                                                            checked={currentAI.features.fridgeScanning}
                                                            onChange={(val) => handleToggleFeature('fridgeScanning', val)}
                                                            label="Fridge Scanner"
                                                            size="sm"
                                                        />
                                                    </div>

                                                    <div className="p-2 rounded-lg bg-white dark:bg-bg-dark border border-border-thin dark:border-border-dark">
                                                        <Checkbox 
                                                            checked={currentAI.features.ingredientNormalization}
                                                            onChange={(val) => handleToggleFeature('ingredientNormalization', val)}
                                                            label="Shopping Normalizer"
                                                            size="sm"
                                                        />
                                                    </div>

                                                    <div className="p-2 rounded-lg bg-white dark:bg-bg-dark border border-border-thin dark:border-border-dark">
                                                        <Checkbox 
                                                            checked={currentAI.features.recipeSuggestions}
                                                            onChange={(val) => handleToggleFeature('recipeSuggestions', val)}
                                                            label="Meal Suggestions"
                                                            size="sm"
                                                        />
                                                    </div>
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* 4. Export and import */}
                    <div>
                        <h3 className="text-xs font-bold text-text-secondary uppercase tracking-wider mb-2">Your Data</h3>
                        <div className="p-3.5 bg-bg-subtle dark:bg-card-dark rounded-xl border border-border-thin dark:border-border-dark">
                            <p className="text-[11px] text-text-secondary">A backup holds your recipes, ratings, planner, shopping list, places and settings. Photos stay online and are linked from it. Importing adds what's missing and leaves the rest as it is.</p>
                            <div className="grid grid-cols-2 gap-2 mt-3">
                                <button type="button" onClick={onExport} className="py-2 rounded-lg bg-forest-green dark:bg-accent-herb text-white dark:text-black text-xs font-bold flex items-center justify-center gap-2 hover:opacity-90 transition-opacity"><Download size={15} /> Export</button>
                                <button type="button" onClick={onImport} className="py-2 rounded-lg border border-border-thin dark:border-border-dark text-text-main dark:text-white text-xs font-bold flex items-center justify-center gap-2 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"><Upload size={15} /> Import</button>
                            </div>
                        </div>
                    </div>

                    {/* 5. Advanced: Local Directory Auto-Backup (Collapsed by default, hidden away for technical users) */}
                    <div className="pt-2 border-t border-border-thin dark:border-border-dark">
                        <button
                            type="button"
                            onClick={() => setShowAdvanced(!showAdvanced)}
                            className="w-full flex items-center justify-between text-left py-2 px-1 text-xs font-semibold text-text-secondary hover:text-text-main dark:hover:text-white transition-colors cursor-pointer group"
                        >
                            <span className="flex items-center gap-2">
                                <HardDrive size={15} className="text-text-secondary group-hover:text-forest-green dark:group-hover:text-accent-herb transition-colors" />
                                <span>Advanced: Local Directory Auto-Backup</span>
                            </span>
                            {showAdvanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        </button>

                        {showAdvanced && (
                            <div className="mt-2.5 p-3.5 bg-bg-subtle dark:bg-card-dark rounded-xl border border-border-thin dark:border-border-dark space-y-3.5 animate-in fade-in duration-150">
                                <div>
                                    <div className="text-xs font-bold text-text-main dark:text-white flex items-center gap-1.5">
                                        <FolderOpen size={15} className="text-forest-green dark:text-accent-herb" />
                                        Native File System Sync
                                    </div>
                                    <div className="text-[11px] text-text-secondary mt-0.5">
                                        Saves offline JSON backups directly to a local directory or mounted network share (Samba, NFS, SSHFS) on your desktop.
                                    </div>
                                </div>

                                {!isFSSupported ? (
                                    <div className="p-2.5 rounded-lg bg-black/5 dark:bg-white/5 text-[11px] text-text-secondary flex items-start gap-2">
                                        <AlertCircle size={14} className="shrink-0 mt-0.5" />
                                        <span>Available on desktop Chromium browsers (Chrome, Edge, Brave). Not supported on mobile.</span>
                                    </div>
                                ) : (
                                    <div className="space-y-3">
                                        {/* Connected Folder Bar */}
                                        {backupConfig?.folderName ? (
                                            <div className="p-2.5 bg-white dark:bg-bg-dark rounded-lg border border-border-thin dark:border-border-dark flex items-center justify-between">
                                                <div className="flex items-center gap-2 overflow-hidden">
                                                    <div className="w-7 h-7 rounded-md bg-forest-green/10 text-forest-green dark:bg-accent-herb/20 dark:text-accent-herb flex items-center justify-center shrink-0">
                                                        <FolderOpen size={14} />
                                                    </div>
                                                    <div className="truncate">
                                                        <div className="text-xs font-bold text-text-main dark:text-white truncate">
                                                            {backupConfig.folderName}
                                                        </div>
                                                        <div className="text-[10px] text-text-secondary flex items-center gap-1">
                                                            <span className="w-1.5 h-1.5 rounded-full bg-forest-green dark:bg-accent-herb"></span>
                                                            Connected & Active
                                                        </div>
                                                    </div>
                                                </div>

                                                <button
                                                    type="button"
                                                    onClick={handleDisconnectFolder}
                                                    className="p-1 text-text-secondary hover:text-red-500 rounded hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                                                    title="Disconnect folder"
                                                    aria-label="Disconnect folder"
                                                >
                                                    <Trash2 size={14} />
                                                </button>
                                            </div>
                                        ) : (
                                            <button
                                                type="button"
                                                onClick={handleSelectFolder}
                                                disabled={isConnectingDir}
                                                className="w-full py-2 px-3 bg-white dark:bg-bg-dark hover:bg-black/5 dark:hover:bg-white/5 border border-border-thin dark:border-border-dark rounded-lg text-xs font-bold text-text-main dark:text-white transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                                            >
                                                <FolderOpen size={15} className="text-forest-green dark:text-accent-herb" />
                                                <span>{isConnectingDir ? 'Opening picker...' : 'Choose Backup Directory'}</span>
                                            </button>
                                        )}

                                        {/* Detailed Backup Controls (Shown when folder is connected) */}
                                        {backupConfig?.folderName && (
                                            <div className="space-y-3 pt-1">
                                                {/* What Family to Backup (Scope) */}
                                                <div className="space-y-1">
                                                    <div className="flex justify-between items-center text-[11px] font-semibold text-text-secondary">
                                                        <span className="flex items-center gap-1">
                                                            <Users size={12} /> Family Scope
                                                        </span>
                                                        <span className="text-[10px] text-forest-green dark:text-accent-herb font-bold">
                                                            {inScopeCount} {inScopeCount === 1 ? 'recipe' : 'recipes'}
                                                        </span>
                                                    </div>
                                                    <select
                                                        aria-label="Family scope"
                                                        value={currentScope}
                                                        onChange={(e) => {
                                                            const scope = e.target.value;
                                                            let scopeName = 'All Recipes';
                                                            if (scope === 'private') scopeName = 'Personal Vault';
                                                            else {
                                                                const match = savedSessions.find(s => s.id === scope);
                                                                if (match) scopeName = match.name;
                                                            }
                                                            updateBackupConfig({ 
                                                                familyScope: scope, 
                                                                familyScopeName: scopeName 
                                                            });
                                                        }}
                                                        className="w-full bg-white dark:bg-bg-dark border border-border-thin dark:border-border-dark rounded-lg px-2.5 py-1.5 text-xs text-text-main dark:text-white focus:outline-none focus:border-forest-green dark:focus:border-accent-herb"
                                                    >
                                                        <option value="all">All Recipes & Families (Complete Vault)</option>
                                                        <option value="private">Personal Vault Only (Private)</option>
                                                        {savedSessions.map((session) => (
                                                            <option key={session.id} value={session.id}>
                                                                Family: {session.name} {session.id === activeFamilyId ? '(Active)' : ''}
                                                            </option>
                                                        ))}
                                                    </select>
                                                </div>

                                                {/* Frequency / Interval Selector */}
                                                <div className="space-y-1">
                                                    <span className="block text-[11px] font-semibold text-text-secondary">
                                                        Auto-Backup Interval
                                                    </span>
                                                    <select
                                                        aria-label="Auto-backup interval"
                                                        value={backupConfig.frequency || 'daily'}
                                                        onChange={(e) => updateBackupConfig({ frequency: e.target.value as BackupFrequency })}
                                                        className="w-full bg-white dark:bg-bg-dark border border-border-thin dark:border-border-dark rounded-lg px-2.5 py-1.5 text-xs text-text-main dark:text-white focus:outline-none focus:border-forest-green dark:focus:border-accent-herb"
                                                    >
                                                        <option value="daily">Once Daily (Recommended)</option>
                                                        <option value="12hours">Every 12 Hours</option>
                                                        <option value="6hours">Every 6 Hours</option>
                                                        <option value="hourly">Hourly</option>
                                                        <option value="weekly">Once Weekly</option>
                                                        <option value="monthly">Once Monthly</option>
                                                        <option value="onChange">On Every Recipe Change</option>
                                                        <option value="manual">Manual Only (No Auto-Backups)</option>
                                                    </select>
                                                </div>

                                                {/* Auto-Backup Limit (Rolling retention with earliest deletion) */}
                                                <div className="p-3 bg-white dark:bg-bg-dark rounded-xl border border-border-thin dark:border-border-dark space-y-2">
                                                    <div className="flex items-center justify-between">
                                                        <div>
                                                            <div className="text-xs font-bold text-text-main dark:text-white flex items-center gap-1.5">
                                                                <span>Limit Automatic Backups</span>
                                                            </div>
                                                            <div className="text-[10px] text-text-secondary leading-tight mt-0.5">
                                                                When reached, earliest automatic backup is deleted. Manual backups stay forever.
                                                            </div>
                                                        </div>
                                                        <Switch
                                                            label="Limit automatic backups"
                                                            checked={backupConfig.limitEnabled ?? true}
                                                            onChange={(checked) => updateBackupConfig({ limitEnabled: checked })}
                                                        />
                                                    </div>

                                                    {(backupConfig.limitEnabled ?? true) && (
                                                        <div className="pt-2 border-t border-border-thin dark:border-border-dark flex items-center justify-between text-xs">
                                                            <span className="text-[11px] text-text-secondary font-medium">Keep Latest Automatic Backups:</span>
                                                            <select
                                                                aria-label="Automatic backups to keep"
                                                                value={backupConfig.limitCount ?? 10}
                                                                onChange={(e) => updateBackupConfig({ limitCount: Number(e.target.value) })}
                                                                className="bg-bg-subtle dark:bg-card-dark border border-border-thin dark:border-border-dark rounded-lg px-2.5 py-1 text-xs text-text-main dark:text-white focus:outline-none font-bold"
                                                            >
                                                                <option value={5}>5 Backups</option>
                                                                <option value={10}>10 Backups</option>
                                                                <option value={20}>20 Backups</option>
                                                                <option value={30}>30 Backups</option>
                                                                <option value={50}>50 Backups</option>
                                                            </select>
                                                        </div>
                                                    )}
                                                </div>

                                                {/* Inclusions (Using Checkbox component) */}
                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-0.5">
                                                    <div className="p-2 rounded-lg bg-white dark:bg-bg-dark border border-border-thin dark:border-border-dark">
                                                        <Checkbox 
                                                            checked={backupConfig.includeReviews ?? true}
                                                            onChange={(val) => updateBackupConfig({ includeReviews: val })}
                                                            label="Include Reviews"
                                                            size="sm"
                                                        />
                                                    </div>
                                                    <div className="p-2 rounded-lg bg-white dark:bg-bg-dark border border-border-thin dark:border-border-dark">
                                                        <Checkbox 
                                                            checked={backupConfig.includePlansAndShopping ?? true}
                                                            onChange={(val) => updateBackupConfig({ includePlansAndShopping: val })}
                                                            label="Include Meal Plans"
                                                            size="sm"
                                                        />
                                                    </div>
                                                </div>

                                                {/* Status & Immediate Manual Action */}
                                                <div className="pt-2 border-t border-border-thin dark:border-border-dark flex items-center justify-between text-[11px] text-text-secondary">
                                                    <div className="truncate pr-2">
                                                        {backupConfig.lastBackupTime ? (
                                                            <span>
                                                                Last: {new Date(backupConfig.lastBackupTime).toLocaleDateString()} {new Date(backupConfig.lastBackupTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                                <span className="ml-1 text-[10px] text-text-secondary opacity-75">
                                                                    ({backupConfig.lastBackupType === 'manual' ? 'Permanent Manual' : 'Auto'})
                                                                </span>
                                                            </span>
                                                        ) : (
                                                            'No backup run yet'
                                                        )}
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={handleManualBackupNow}
                                                        disabled={isBackingUpNow}
                                                        className="px-2.5 py-1 bg-forest-green/10 hover:bg-forest-green/20 text-forest-green dark:bg-accent-herb/20 dark:hover:bg-accent-herb/30 dark:text-accent-herb font-bold rounded-lg transition-colors flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
                                                        title="Creates a manual backup that stays forever unless manually deleted"
                                                    >
                                                        <RefreshCw size={11} className={isBackingUpNow ? 'animate-spin' : ''} />
                                                        <span>{isBackingUpNow ? 'Saving...' : 'Manual Backup (Permanent)'}</span>
                                                    </button>
                                                </div>
                                            </div>
                                        )}

                                        {/* Status Message */}
                                        {backupStatusMessage && (
                                            <div className="p-2 rounded-lg bg-forest-green/10 text-forest-green dark:bg-accent-herb/20 dark:text-accent-herb text-[11px] flex items-center gap-1.5 animate-in fade-in duration-150">
                                                <CheckCircle2 size={13} className="shrink-0" />
                                                <span>{backupStatusMessage}</span>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>

                {/* Footer */}
                <div className="p-3.5 border-t border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark flex justify-end">
                    <button 
                        onClick={onClose} 
                        className="px-5 py-2 bg-forest-green dark:bg-accent-herb text-white dark:text-black font-bold text-xs rounded-xl hover:opacity-90 transition-opacity cursor-pointer shadow-xs"
                    >
                        Done
                    </button>
                </div>
            </Dialog>
        </div>
    );
};

export default SettingsModal;
