import React, { useEffect, useRef } from 'react';
import { X, Moon, Sun, Monitor, FlaskConical, Palette, Database, Download, Upload } from 'lucide-react';
import { AppSettings } from '../types';
import { ENABLE_RESTAURANTS, ENABLE_RECIPE_SWIPE, ENABLE_VOICE_EXPERIMENTAL } from '../constants';

interface SettingsModalProps {
    onClose: () => void;
    settings: AppSettings;
    onUpdateSettings: (settings: AppSettings) => void;
    onExport: () => void;
    onImport: () => void;
}

const SettingsModal: React.FC<SettingsModalProps> = ({ onClose, settings, onUpdateSettings, onExport, onImport }) => {
    const modalRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                onClose();
            }
        };

        const handleClickOutside = (e: MouseEvent) => {
            if (modalRef.current && !modalRef.current.contains(e.target as Node)) {
                onClose();
            }
        };

        document.addEventListener('keydown', handleKeyDown);
        document.addEventListener('mousedown', handleClickOutside);
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [onClose]);

    return (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
            <div ref={modalRef} className="bg-white dark:bg-bg-dark rounded-xl w-full max-w-md max-h-[90vh] overflow-hidden flex flex-col shadow-2xl relative">
                
                {/* Header */}
                <div className="p-4 border-b border-border-thin dark:border-border-dark flex justify-between items-center bg-bg-subtle dark:bg-card-dark">
                    <h2 className="text-lg font-bold text-text-main dark:text-white flex items-center gap-2">
                        <Palette size={20} className="text-forest-green dark:text-accent-herb" />
                        Settings
                    </h2>
                    <button onClick={onClose} className="p-2 text-text-secondary hover:text-text-main dark:hover:text-white transition-colors rounded-full hover:bg-black/5 dark:hover:bg-white/10">
                        <X size={20} />
                    </button>
                </div>

                <div className="p-6 overflow-y-auto space-y-6">
                    {/* Theme Section */}
                    <div>
                        <h3 className="text-sm font-bold text-text-main dark:text-white uppercase mb-3 flex items-center gap-2">
                            <Palette size={16} /> Theme Appearance
                        </h3>
                        <div className="grid grid-cols-3 gap-3">
                            <button 
                                onClick={() => onUpdateSettings({ ...settings, theme: 'light' })}
                                className={`flex flex-col items-center justify-center p-4 rounded-xl border-2 transition-all ${settings.theme === 'light' ? 'border-forest-green bg-forest-green/5 dark:border-accent-herb dark:bg-accent-herb/10 text-forest-green dark:text-accent-herb' : 'border-border-thin dark:border-border-dark text-text-secondary hover:bg-black/5 dark:hover:bg-white/5'}`}
                            >
                                <Sun size={24} className="mb-2" />
                                <span className="text-xs font-bold">Light</span>
                            </button>
                            <button 
                                onClick={() => onUpdateSettings({ ...settings, theme: 'dark' })}
                                className={`flex flex-col items-center justify-center p-4 rounded-xl border-2 transition-all ${settings.theme === 'dark' ? 'border-forest-green bg-forest-green/5 dark:border-accent-herb dark:bg-accent-herb/10 text-forest-green dark:text-accent-herb' : 'border-border-thin dark:border-border-dark text-text-secondary hover:bg-black/5 dark:hover:bg-white/5'}`}
                            >
                                <Moon size={24} className="mb-2" />
                                <span className="text-xs font-bold">Dark</span>
                            </button>
                            <button 
                                onClick={() => onUpdateSettings({ ...settings, theme: 'system' })}
                                className={`flex flex-col items-center justify-center p-4 rounded-xl border-2 transition-all ${settings.theme === 'system' ? 'border-forest-green bg-forest-green/5 dark:border-accent-herb dark:bg-accent-herb/10 text-forest-green dark:text-accent-herb' : 'border-border-thin dark:border-border-dark text-text-secondary hover:bg-black/5 dark:hover:bg-white/5'}`}
                            >
                                <Monitor size={24} className="mb-2" />
                                <span className="text-xs font-bold">System</span>
                                {settings.theme === 'system' && (
                                    <span className="text-[8px] uppercase mt-1 opacity-60">
                                        Currently: {window.matchMedia('(prefers-color-scheme: dark)').matches ? 'Dark' : 'Light'}
                                    </span>
                                )}
                            </button>
                        </div>
                    </div>

                    {/* UI Preferences */}
                    <div>
                        <h3 className="text-sm font-bold text-text-main dark:text-white uppercase mb-3 flex items-center gap-2">
                            <Monitor size={16} /> UI Preferences
                        </h3>
                        <div className="bg-bg-subtle dark:bg-card-dark rounded-xl p-4 border border-border-thin dark:border-border-dark flex items-center justify-between">
                            <div>
                                <h4 className="text-sm font-bold text-text-main dark:text-white mb-1">Compact Mobile View</h4>
                                <p className="text-xs text-text-secondary pr-4">Display two recipes per row on mobile devices for a more compact layout.</p>
                            </div>
                            <label className="relative inline-flex items-center cursor-pointer shrink-0">
                                <input type="checkbox" className="sr-only peer" checked={!!settings.compactMobileView} onChange={(e) => onUpdateSettings({ ...settings, compactMobileView: e.target.checked })} />
                                <div className="w-11 h-6 bg-gray-300 peer-focus:outline-none dark:bg-gray-700 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-forest-green dark:peer-checked:bg-accent-herb"></div>
                            </label>
                        </div>
                    </div>

                    {/* Backup */}
                    <div>
                        <h3 className="text-sm font-bold text-text-main dark:text-white uppercase mb-3 flex items-center gap-2">
                            <Database size={16} /> Your Data
                        </h3>
                        <div className="bg-bg-subtle dark:bg-card-dark rounded-xl p-4 border border-border-thin dark:border-border-dark">
                            <p className="text-xs text-text-secondary">A backup holds your recipes, ratings, planner, shopping list, places and settings. Photos stay online and are linked from it. Importing adds what's missing and leaves the rest as it is.</p>
                            <div className="grid grid-cols-2 gap-3 mt-4">
                                <button onClick={onExport} className="py-2.5 rounded-lg bg-forest-green dark:bg-accent-herb text-white dark:text-black text-sm font-bold flex items-center justify-center gap-2"><Download size={16} /> Export</button>
                                <button onClick={onImport} className="py-2.5 rounded-lg border border-border-thin dark:border-border-dark text-text-main dark:text-white text-sm font-bold flex items-center justify-center gap-2 hover:bg-black/5 dark:hover:bg-white/5"><Upload size={16} /> Import</button>
                            </div>
                        </div>
                    </div>

                    {/* Experimental Features Placeholder */}
                    <div>
                        <h3 className="text-sm font-bold text-text-main dark:text-white uppercase mb-3 flex items-center gap-2">
                            <FlaskConical size={16} /> Beta & Future Features
                        </h3>
                        <div className="grid grid-cols-1 gap-3 mb-3">
                            <div className="bg-bg-subtle dark:bg-card-dark rounded-xl p-4 border border-border-thin dark:border-border-dark flex items-center justify-between">
                                <div>
                                    <h4 className="text-sm font-bold text-text-main dark:text-white mb-1">Recipe Swipe Mode</h4>
                                    <p className="text-xs text-text-secondary pr-4">Play a "Tinder-esque" game to quickly decide what to cook from your recipes.</p>
                                </div>
                                <label className="relative inline-flex items-center cursor-pointer shrink-0">
                                    <input type="checkbox" className="sr-only peer" checked={settings.enableRecipeSwipe ?? ENABLE_RECIPE_SWIPE} onChange={(e) => onUpdateSettings({ ...settings, enableRecipeSwipe: e.target.checked })} />
                                    <div className="w-11 h-6 bg-gray-300 peer-focus:outline-none dark:bg-gray-700 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-forest-green dark:peer-checked:bg-accent-herb"></div>
                                </label>
                            </div>
                            <div className="bg-bg-subtle dark:bg-card-dark rounded-xl p-4 border border-border-thin dark:border-border-dark flex items-center justify-between">
                                <div>
                                    <h4 className="text-sm font-bold text-text-main dark:text-white mb-1">Eat Out (Restaurants)</h4>
                                    <p className="text-xs text-text-secondary pr-4">Track your favorite restaurants, orders, and decide where to eat with friends.</p>
                                </div>
                                <label className="relative inline-flex items-center cursor-pointer shrink-0">
                                    <input type="checkbox" className="sr-only peer" checked={settings.enableRestaurants ?? ENABLE_RESTAURANTS} onChange={(e) => onUpdateSettings({ ...settings, enableRestaurants: e.target.checked })} />
                                    <div className="w-11 h-6 bg-gray-300 peer-focus:outline-none dark:bg-gray-700 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-forest-green dark:peer-checked:bg-accent-herb"></div>
                                </label>
                            </div>
                            <div className="bg-bg-subtle dark:bg-card-dark rounded-xl p-4 border border-border-thin dark:border-border-dark flex items-center justify-between">
                                <div>
                                    <h4 className="text-sm font-bold text-text-main dark:text-white mb-1">Experimental Voice Commands</h4>
                                    <p className="text-xs text-text-secondary pr-4">Control Cook Mode with your voice (Next, Back, Read Step, Start/Stop Timer).</p>
                                </div>
                                <label className="relative inline-flex items-center cursor-pointer shrink-0">
                                    <input type="checkbox" className="sr-only peer" checked={settings.enableExperimentalVoice ?? ENABLE_VOICE_EXPERIMENTAL} onChange={(e) => onUpdateSettings({ ...settings, enableExperimentalVoice: e.target.checked })} />
                                    <div className="w-11 h-6 bg-gray-300 peer-focus:outline-none dark:bg-gray-700 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-forest-green dark:peer-checked:bg-accent-herb"></div>
                                </label>
                            </div>
                        </div>
                        <div className="bg-blue-50 dark:bg-blue-900/10 rounded-xl p-4 border border-blue-200 dark:border-blue-900/30 text-center">
                            <FlaskConical size={24} className="mx-auto mb-2 text-blue-500 dark:text-blue-400" />
                            <p className="text-sm text-blue-800 dark:text-blue-300">More experimental features will be available here soon.</p>
                        </div>
                    </div>
                </div>

                {/* Footer */}
                <div className="p-4 border-t border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark flex justify-end">
                    <button onClick={onClose} className="px-6 py-2 bg-forest-green dark:bg-active-green text-white dark:text-white border border-transparent dark:border-border-sage font-bold rounded-lg hover:bg-forest-green/90 dark:hover:bg-active-green/80 transition-colors">
                        Done
                    </button>
                </div>
            </div>
        </div>
    );
};


export default SettingsModal;
