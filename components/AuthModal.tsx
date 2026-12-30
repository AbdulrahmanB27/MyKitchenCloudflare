
import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Lock, Loader, UserPlus, Users, X, ShieldAlert, LogOut, CheckCircle, Plus, Eye, EyeOff, Link as LinkIcon, Settings, Share2, ChevronDown, KeyRound, Globe, Link2 } from 'lucide-react';
import * as db from '../services/db';
import { describeDeviceOnlyData } from '../services/backup';
import { sanitize, isNotEmpty } from '../utils/validation';
import Dialog from './Dialog';

interface AuthModalProps {
    onClose: () => void;
    onSuccess: () => void;
    initialView?: 'login' | 'register' | 'switch' | 'admin' | 'invite';
    initialFamilyName?: string;
    showToast?: (message: string, type?: 'success' | 'error') => void;
    showAlert?: (title: string, message: string, onConfirm?: () => void) => void;
    showConfirm?: (title: string, message: string, onConfirm: () => void, onCancel?: () => void) => void;
    onBackup?: () => void;
}

const AuthModal: React.FC<AuthModalProps> = ({ onClose, onSuccess, initialView = 'login', initialFamilyName = '', showToast, showAlert, showConfirm, onBackup }) => {
    const INPUT_CLASS = "w-full p-3 rounded-xl border border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark/50 text-text-main dark:text-text-main-dark font-sans outline-none focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb transition-all placeholder:text-text-secondary/50";
    const LABEL_CLASS = "block text-xs font-bold text-text-secondary uppercase mb-1";

    const [mode, setMode] = useState<'login' | 'register' | 'admin' | 'switch' | 'invite'>(initialView);
    const [familyName, setFamilyName] = useState(initialFamilyName);
    const [password, setPassword] = useState('');
    const [adminPassword, setAdminPassword] = useState('');
    const [inviteCodeInput, setInviteCodeInput] = useState('');
    
    // Admin Actions State
    const [adminAction, setAdminAction] = useState<'update'|'delete'|'rename'|'images'>('update');
    const [isAdminActionOpen, setIsAdminActionOpen] = useState(false);
    const adminActionDropdownRef = React.useRef<HTMLDivElement>(null);
    const submitTypeRef = React.useRef<'scan_images'|'clean_images'|null>(null);
    const [imageStats, setImageStats] = useState<{ total: number; totalSizeBytes: number; unused: { key: string; size: number }[] } | null>(null);
    const [imagesToKeep, setImagesToKeep] = useState<Set<string>>(new Set());
    const [imageCleanupResult, setImageCleanupResult] = useState<string | null>(null);

    const [newFamilyPassword, setNewFamilyPassword] = useState('');
    const [newAdminPassword, setNewAdminPassword] = useState('');
    const [newFamilyName, setNewFamilyName] = useState('');
    
    // UI State for Passwords
    const [showPassword, setShowPassword] = useState(false);
    const [showAdminPassword, setShowAdminPassword] = useState(false);
    const [showNewFamilyPassword, setShowNewFamilyPassword] = useState(false);
    const [showNewAdminPassword, setShowNewAdminPassword] = useState(false);

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    
    
    // UI Drawer State (Mutually Exclusive)
    const [activeDrawer, setActiveDrawer] = useState<'share' | 'admin' | null>(null);
    const [drawerFamilyId, setDrawerFamilyId] = useState<string | null>(null);
    
    const [refreshTrigger, setRefreshTrigger] = useState(0);
    const [dataToErase, setDataToErase] = useState<string[] | null>(null); // Set while asking about Log Out All
    const [confirmLeaveFamily, setConfirmLeaveFamily] = useState<{ id: string, name: string } | null>(null);

    const sessions = db.getSavedSessions();
    function getDrawerSession() {
        if (!drawerFamilyId) return null;
        return sessions.find(s => s.id === drawerFamilyId) || null;
    };

    const quickShareFamily = activeDrawer === 'share' ? getDrawerSession() : null;

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (adminActionDropdownRef.current && !adminActionDropdownRef.current.contains(event.target as Node)) {
                setIsAdminActionOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    // Reads only the code out of an invite. The server's address never comes from what someone pastes.
    function parsePotentialInvite(input: string): { token: string; type: 'join' | 'view' | 'name' } | null {
        const trimmed = input.trim();
        if (!trimmed) return null;
        
        const match = trimmed.match(/(temp_join|join_family|view_family)=([^&#\s]+)/);
        if (match) {
            let token = match[2].replace(/\+/g, ' ');
            try { token = decodeURIComponent(token); } catch { /* keep it as pasted */ }
            return { token, type: match[1] === 'view_family' ? 'view' : match[1] === 'join_family' ? 'name' : 'join' };
        } else if (/^[a-zA-Z0-9_-]{16,64}$/.test(trimmed)) {
            // Direct token code
            return { token: trimmed, type: 'join' };
        }
        return null;
    }

    async function handleJoinInvite(e?: React.FormEvent) {
        if (e) e.preventDefault();
        const trimmed = inviteCodeInput.trim();
        if (!trimmed) {
            setError('Please enter an invite link or code');
            return;
        }

        setLoading(true);
        setError('');
        try {
            const parsed = parsePotentialInvite(trimmed);
            const token = parsed?.token || trimmed;

            // A link that only carries the family's name opens the password screen for it
            if (parsed?.type === 'name') {
                setLoading(false);
                setFamilyName(token);
                setMode('login');
                return;
            }

            if (parsed?.type === 'view') {
                const data = await db.fetchPublicFamily(token);
                setLoading(false);
                if (data) {
                    onSuccess();
                    onClose();
                    window.history.replaceState({}, '', `${window.location.pathname}?view_family=${token}`);
                } else {
                    setError('Public view link is invalid or expired');
                }
                return;
            }

            const res = await db.useFamilyJoinLink(token);
            setLoading(false);
            if (res.success) {
                if (showToast) showToast('Joined family kitchen successfully!', 'success');
                onSuccess();
                onClose();
            } else if (res.needsPassword) {
                setFamilyName(res.familyName || '');
                setPassword('');
                setMode('login');
            } else {
                setError(res.error || 'Failed to join family. Please check the code.');
            }
        } catch (err: any) {
            setLoading(false);
            setError(err.message || 'An error occurred while joining');
        }
    }

    async function handleLogin(e: React.FormEvent) {
        e.preventDefault();
        
        const cleanFamilyName = sanitize(familyName);
        
        // Check if either field contains an invite link or token
        const inviteInfo = parsePotentialInvite(cleanFamilyName) || parsePotentialInvite(password);
        if (inviteInfo) {
            setLoading(true);
            setError('');
            try {
                if (inviteInfo.type === 'name') {
                    setLoading(false);
                    setFamilyName(inviteInfo.token);
                    return;
                }

                if (inviteInfo.type === 'view') {
                    const data = await db.fetchPublicFamily(inviteInfo.token);
                    setLoading(false);
                    if (data) {
                        onSuccess();
                        onClose();
                        window.history.replaceState({}, '', `${window.location.pathname}?view_family=${inviteInfo.token}`);
                    } else {
                        setError('Public view link is invalid or expired');
                    }
                    return;
                }

                const res = await db.useFamilyJoinLink(inviteInfo.token);
                setLoading(false);
                if (res.success) {
                    if (showToast) showToast('Joined family successfully!', 'success');
                    onSuccess();
                    onClose();
                } else if (res.needsPassword) {
                    setFamilyName(res.familyName || '');
                    setPassword('');
                } else {
                    setError(res.error || 'Failed to join family link');
                }
            } catch (err: any) {
                setLoading(false);
                setError(err.message || 'An error occurred while joining');
            }
            return;
        }

        if (!isNotEmpty(cleanFamilyName)) {
            setError('Family name is required');
            return;
        }

        setLoading(true);
        setError('');
        try {
            const res = await db.authenticate(cleanFamilyName, password); // db.authenticate handles token storage safely
            setLoading(false);
            if (res.success) {
                onSuccess();
                onClose();
            } else {
                setError(res.error || 'Login failed');
            }
        } catch (err: any) {
            setLoading(false);
            setError(err.message || 'Login failed. Could not connect to database.');
        }
    }

    async function handleRegister(e: React.FormEvent) {
        e.preventDefault();

        const cleanFamilyName = sanitize(familyName);
        if (!isNotEmpty(cleanFamilyName)) {
            setError('Family name is required');
            return;
        }

        setLoading(true);
        setError('');
        try {
            const res = await db.registerFamily(cleanFamilyName, password, adminPassword);
            setLoading(false);
            if (res.success) {
                onSuccess();
                onClose();
            } else {
                setError(res.error || 'Registration failed');
            }
        } catch (err: any) {
            setLoading(false);
            setError(err.message || 'Registration failed');
        }
    };

    // Links State
    const [familyLinks, setFamilyLinks] = useState<db.FamilyLink[] | null>(null);
    const [linkAdminPassword, setLinkAdminPassword] = useState<string | null>(null); // null: not asking for it

    async function loadFamilyLinks(sessionToken: string) {
        try {
            setFamilyLinks(await db.listFamilyLinks(sessionToken));
        } catch (e) {
            setFamilyLinks(null);
        }
    }

    const shareSessionToken = quickShareFamily?.token;
    useEffect(() => {
        setFamilyLinks(null);
        setLinkAdminPassword(null);
        if (shareSessionToken) loadFamilyLinks(shareSessionToken);
    }, [shareSessionToken]);

    async function handleGenerateLink(type: db.FamilyLink['type'], adminPasswordForLink?: string) {
        const targetSession = getDrawerSession();
        if (!targetSession) return;

        setLoading(true);
        setError('');
        const res = await db.generateFamilyLink(type, targetSession.token, adminPasswordForLink);
        setLoading(false);
        if (res.success && res.url) {
            setLinkAdminPassword(null);
            copyToClipboard(res.url);
            loadFamilyLinks(targetSession.token);
        } else {
            if (res.needsAdminPassword) setLinkAdminPassword(prev => prev ?? '');
            // The first ask isn't an error, so it only shows the password box
            if (!res.needsAdminPassword || adminPasswordForLink) setError(res.error || `Failed to generate ${type} link`);
        }
    };

    async function handleCancelLink(link: db.FamilyLink) {
        const targetSession = getDrawerSession();
        if (!targetSession) return;
        try {
            await db.cancelFamilyLink(link.token, targetSession.token);
            setFamilyLinks(links => links?.filter(l => l.token !== link.token) ?? null);
            showToast?.('Link cancelled. It no longer works.');
        } catch (e: any) {
            setError(e.message || 'Could not cancel the link');
        }
    }

    const LINK_NAMES: Record<db.FamilyLink['type'], string> = { permanent: 'Permanent link', temporary: 'Temporary link', view: 'Read-only link' };
    const describeLink = (link: db.FamilyLink) => {
        const made = new Date(link.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        if (!link.expiresAt) return `Made ${made}. Needs the family password.`;
        const ends = new Date(link.expiresAt).toLocaleString(undefined, link.type === 'temporary' ? { weekday: 'short', hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', year: 'numeric' });
        return `Made ${made}. Works until ${ends}.`;
    };

    async function copyToClipboard(text: string) {
        try {
            await navigator.clipboard.writeText(text);
        } catch (e) {
            // Some phones only allow copying straight from a tap
            showToast?.('Your link is ready. Tap Copy next to it below.');
            return;
        }
        if (showToast) {
            showToast('Link copied to clipboard!');
        } else if (showAlert) {
            showAlert('Success', 'Link copied to clipboard!');
        }
    };

    const imagesToDelete = (imageStats?.unused || []).filter(image => !imagesToKeep.has(image.key));
    const formatPhotoCount = (count: number) => `${count} ${count === 1 ? 'photo' : 'photos'}`;
    const formatSize = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;

    async function handleAdminSubmit(e: React.FormEvent) {
        e.preventDefault();
        
        const targetSession = getDrawerSession();
        if (!targetSession) return;

        setLoading(true);
        setError('');

        let actionType: any = 'update_passwords';
        const payload: any = { adminPassword };

        if (adminAction === 'update') {
            actionType = 'update_passwords';
            payload.newFamilyPassword = newFamilyPassword;
            payload.newAdminPassword = newAdminPassword;
        } else if (adminAction === 'delete') {
            actionType = 'delete_family';
        } else if (adminAction === 'rename') {
            actionType = 'rename_family';
            payload.newFamilyName = newFamilyName;
        } else if (adminAction === 'images') {
            actionType = submitTypeRef.current === 'clean_images' ? 'cleanup_images' : 'image_stats';
            if (actionType === 'cleanup_images') payload.keys = imagesToDelete.map(image => image.key);
        }

        const res = await db.adminAction(actionType, payload, targetSession.token);
        
        setLoading(false);
        if (res.success) {
            if (adminAction === 'images') {
                if (actionType === 'cleanup_images') {
                    const deleted = new Set(payload.keys);
                    setImageCleanupResult(`Deleted ${formatPhotoCount(res.deletedCount || 0)} and freed ${formatSize(res.freedBytes || 0)}.`);
                    setImageStats(stats => stats && { total: stats.total - (res.deletedCount || 0), totalSizeBytes: stats.totalSizeBytes - (res.freedBytes || 0), unused: stats.unused.filter(image => !deleted.has(image.key)) });
                } else {
                    // The server can't see recipes that are only on this device, so photos used here come off the list
                    const usedHere = await db.getImageKeysOnDevice();
                    setImageStats({ total: res.totalImages || 0, totalSizeBytes: res.totalSizeBytes || 0, unused: (res.unusedImages || []).filter((image: { key: string }) => !usedHere.has(image.key)) });
                    setImagesToKeep(new Set());
                    setImageCleanupResult(null);
                }
            } else if (adminAction === 'delete') {
                if (showToast) showToast('Family deleted.');
                db.logout(targetSession.id); // Log out specifically this one
                onClose();
            } else if (adminAction === 'rename') {
                if (showToast) showToast('Family renamed.');
                onSuccess(); // Trigger refresh
                onClose();
            } else {
                if (showToast) showToast('Updated successfully.');
                onClose();
            }
        } else {
            setError(res.error || 'Action failed');
        }
    };

    

    return (
        <div className="fixed inset-0 z-[160] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={onClose}>
            <Dialog label="Family account" onClose={onClose} className="relative w-full max-w-md bg-white dark:bg-card-dark rounded-2xl shadow-2xl border border-border-thin dark:border-border-dark overflow-hidden flex flex-col max-h-[90vh]" onClick={e => e.stopPropagation()}>
                
                {/* Header with Tabs */}
                <div className="bg-white dark:bg-card-dark border-b border-border-thin dark:border-border-dark flex flex-col">
                    <div className="p-6 flex justify-between items-center pb-2">
                        <h2 className="text-xl font-bold text-text-main dark:text-white flex items-center gap-2">
                            {mode === 'login' && <Lock size={20} className="text-forest-green dark:text-accent-herb"/>}
                            {mode === 'invite' && <Link2 size={20} className="text-forest-green dark:text-accent-herb"/>}
                            {mode === 'register' && <UserPlus size={20} className="text-forest-green dark:text-accent-herb"/>}
                            {mode === 'admin' && <ShieldAlert size={20} className="text-red-500"/>}
                            {mode === 'switch' && <Users size={20} className="text-blue-500"/>}
                            
                            {mode === 'login' && 'Enter Kitchen'}
                            {mode === 'invite' && 'Join with Invite'}
                            {mode === 'register' && 'New Family'}
                            {mode === 'admin' && 'Family Management'}
                            {mode === 'switch' && 'Family Accounts'}
                        </h2>
                        <button onClick={onClose} aria-label="Close modal"><X size={20} className="text-text-secondary hover:text-text-main dark:hover:text-white"/></button>
                    </div>

                    {/* Quick Mode Switcher for Join/Login */}
                    {(mode === 'login' || mode === 'invite') && (
                        <div className="flex border-t border-border-thin dark:border-border-dark px-6 pt-2 pb-3 gap-2">
                            <button
                                type="button"
                                onClick={() => { setMode('login'); setError(''); }}
                                className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 ${mode === 'login' ? 'bg-forest-green dark:bg-accent-herb text-white dark:text-black shadow-sm' : 'text-text-secondary hover:text-text-main dark:hover:text-white bg-black/5 dark:bg-white/5'}`}
                            >
                                <Lock size={14} /> Password Login
                            </button>
                            <button
                                type="button"
                                onClick={() => { setMode('invite'); setError(''); }}
                                className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 ${mode === 'invite' ? 'bg-forest-green dark:bg-accent-herb text-white dark:text-black shadow-sm' : 'text-text-secondary hover:text-text-main dark:hover:text-white bg-black/5 dark:bg-white/5'}`}
                            >
                                <Link2 size={14} /> Invite Link / Code
                            </button>
                        </div>
                    )}
                </div>

                {/* Content */}
                <div className="p-6 overflow-y-auto custom-scrollbar bg-bg-subtle dark:bg-bg-dark">
                    {error && (
                        <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 text-sm rounded-lg flex items-center gap-2 border border-red-100 dark:border-red-900/30">
                            <ShieldAlert size={16} className="shrink-0" /> 
                            <div className="flex-1 text-xs leading-relaxed">{error}</div>
                        </div>
                    )}

                    {mode === 'switch' && (
                        <div className="space-y-3">
                            <div className="mb-4">
                                <p className="text-sm text-text-secondary">Manage your family collections.</p>
                                <p className="text-[11px] text-text-secondary/70 mt-1 italic">Note: Recipes from all joined kitchens are already combined in your view.</p>
                            </div>
                            {sessions.map(s => (
                                <React.Fragment key={s.id}>
                                    <div 
                                        className={`w-full rounded-xl border flex items-stretch group transition-all mb-2 overflow-hidden ${drawerFamilyId === s.id ? 'border-forest-green dark:border-accent-herb bg-white dark:bg-card-dark shadow-sm' : 'border-border-thin dark:border-border-dark bg-white dark:bg-card-dark'}`}
                                    >
                                        <div className="flex-1 p-4 flex flex-col items-start text-left">
                                            <div className="flex items-center gap-2">
                                                <span className="font-bold text-text-main dark:text-white">{s.name}</span>
                                            </div>
                                            {s.expired && <span className="text-xs text-amber-700 dark:text-amber-400 mt-1">Signed out. Join again with the family password.</span>}
                                        </div>
                                        
                                        <div className="flex items-stretch">
                                            <button 
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    if (activeDrawer === 'share' && drawerFamilyId === s.id) {
                                                        setActiveDrawer(null);
                                                        setDrawerFamilyId(null);
                                                    } else {
                                                        setActiveDrawer('share');
                                                        setDrawerFamilyId(s.id);
                                                        setConfirmLeaveFamily(null);
                                                    }
                                                }}
                                                className={`px-3 flex items-center justify-center transition-colors ${activeDrawer === 'share' && drawerFamilyId === s.id ? 'text-forest-green dark:text-accent-herb' : 'text-text-secondary hover:text-forest-green dark:hover:text-accent-herb'}`}
                                                title="Share Links"
                                            >
                                                <Share2 size={18} />
                                            </button>
                                            
                                            {s.isAdmin && (
                                                <>
                                                    <div className="flex items-center">
                                                        <div className="w-px h-6 bg-border-thin dark:bg-border-dark opacity-30"></div>
                                                    </div>
                                                    <button 
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            if (activeDrawer === 'admin' && drawerFamilyId === s.id) {
                                                                setActiveDrawer(null);
                                                                setDrawerFamilyId(null);
                                                            } else {
                                                                setActiveDrawer('admin');
                                                                setDrawerFamilyId(s.id);
                                                                setConfirmLeaveFamily(null);
                                                            }
                                                        }}
                                                        className={`px-3 flex items-center justify-center transition-colors ${activeDrawer === 'admin' && drawerFamilyId === s.id ? 'text-forest-green dark:text-accent-herb' : 'text-text-secondary hover:text-forest-green dark:hover:text-accent-herb'}`}
                                                        title="Admin Settings"
                                                    >
                                                        <Settings size={18} />
                                                    </button>
                                                </>
                                            )}
                                            <div className="flex items-center">
                                                <div className="w-px h-6 bg-border-thin dark:bg-border-dark opacity-30"></div>
                                            </div>
                                            <div className="w-px h-full bg-border-thin dark:bg-border-dark opacity-30"></div>
                                            <button 
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setConfirmLeaveFamily({ id: s.id, name: s.name });
                                                    setActiveDrawer(null);
                                                    setDrawerFamilyId(null);
                                                }}
                                                className="px-5 text-red-500 bg-red-500/[0.06] dark:bg-red-500/[0.12] hover:bg-red-500 hover:text-white flex items-center justify-center transition-all relative border-l border-border-thin dark:border-white/5"
                                                title="Leave Family"
                                            >
                                                <LogOut size={20} />
                                            </button>
                                        </div>
                                    </div>

                                    {/* Inline Detail Drawers */}
                                    {quickShareFamily?.id === s.id && (
                                        <motion.div 
                                            initial={{ opacity: 0, height: 0 }}
                                            animate={{ opacity: 1, height: 'auto' }}
                                            exit={{ opacity: 0, height: 0 }}
                                            className="p-4 bg-forest-green/5 dark:bg-accent-herb/5 border border-forest-green/20 dark:border-accent-herb/20 rounded-xl space-y-4 mb-3 overflow-hidden"
                                        >
                                            <div className="flex justify-between items-center">
                                                <h4 className="text-sm font-bold text-text-main dark:text-white">Share "{quickShareFamily.name}"</h4>
                                                <button onClick={() => { setActiveDrawer(null); setDrawerFamilyId(null); }} aria-label="Close" className="text-text-secondary hover:text-text-main dark:hover:text-white"><X size={16} /></button>
                                            </div>
                                            <div className="grid grid-cols-1 gap-2">
                                                {s.isAdmin && (
                                                    <div className="flex flex-col gap-1">
                                                        <button 
                                                            onClick={() => handleGenerateLink('permanent')}
                                                            className="w-full p-3 rounded-lg border border-border-thin dark:border-border-dark hover:border-forest-green dark:hover:border-accent-herb hover:bg-white dark:hover:bg-white/5 transition-all text-left"
                                                        >
                                                            <div className="font-bold text-xs text-text-main dark:text-white">Permanent Link</div>
                                                            <div className="text-[10px] text-text-secondary">Requires family password to join.</div>
                                                        </button>
                                                        {linkAdminPassword !== null && (
                                                            <form className="flex gap-2 mt-1" onSubmit={e => { e.preventDefault(); handleGenerateLink('permanent', linkAdminPassword); }}>
                                                                <input
                                                                    autoFocus required type="password" aria-label="Admin password" placeholder="Admin password"
                                                                    value={linkAdminPassword} onChange={e => setLinkAdminPassword(e.target.value)}
                                                                    className="flex-1 min-w-0 p-2 text-sm rounded-lg bg-white dark:bg-card-dark border border-border-thin dark:border-border-dark outline-none focus:border-forest-green dark:focus:border-accent-herb text-text-main dark:text-white"
                                                                />
                                                                <button type="submit" disabled={loading} className="px-3 rounded-lg bg-forest-green dark:bg-accent-herb text-white dark:text-black text-xs font-bold">Make link</button>
                                                            </form>
                                                        )}
                                                    </div>
                                                )}
                                                <div className="flex flex-col gap-1">
                                                    <button 
                                                        onClick={() => handleGenerateLink('temporary')}
                                                        className="w-full p-3 rounded-lg border border-border-thin dark:border-border-dark hover:border-forest-green dark:hover:border-accent-herb hover:bg-white dark:hover:bg-white/5 transition-all text-left"
                                                    >
                                                        <div className="font-bold text-xs text-text-main dark:text-white">Temporary VIP Link</div>
                                                        <div className="text-[10px] text-text-secondary">Skips password. Expires in 24h.</div>
                                                    </button>
                                                </div>
                                                <div className="flex flex-col gap-1">
                                                    <button 
                                                        onClick={() => handleGenerateLink('view')}
                                                        className="w-full p-3 rounded-lg border border-border-thin dark:border-border-dark hover:border-forest-green dark:hover:border-accent-herb hover:bg-white dark:hover:bg-white/5 transition-all text-left"
                                                    >
                                                        <div className="font-bold text-xs text-text-main dark:text-white">Read-Only Link</div>
                                                        <div className="text-[10px] text-text-secondary">Public view of family recipes.</div>
                                                    </button>
                                                </div>
                                            </div>
                                            {familyLinks && familyLinks.length > 0 && (
                                                <div>
                                                    <h5 className="text-xs font-bold text-text-main dark:text-white mb-2">Links that work now</h5>
                                                    <ul className="space-y-2">
                                                        {familyLinks.map(link => (
                                                            <li key={link.token} className="flex items-center gap-2 p-2 pl-3 rounded-lg bg-white dark:bg-white/5 border border-border-thin dark:border-border-dark">
                                                                <div className="flex-1 min-w-0">
                                                                    <div className="font-bold text-xs text-text-main dark:text-white">{LINK_NAMES[link.type]}</div>
                                                                    <div className="text-[11px] text-text-secondary">{describeLink(link)}</div>
                                                                </div>
                                                                <button type="button" onClick={() => copyToClipboard(db.getFamilyLinkUrl(link))} className="px-2 py-2 text-xs font-bold text-forest-green dark:text-accent-herb">Copy</button>
                                                                <button type="button" onClick={() => handleCancelLink(link)} className="px-2 py-2 text-xs font-bold text-red-600 dark:text-red-400">Cancel</button>
                                                            </li>
                                                        ))}
                                                    </ul>
                                                </div>
                                            )}
                                        </motion.div>
                                    )}

                                    {activeDrawer === 'admin' && s.id === drawerFamilyId && (
                                        <motion.div 
                                            initial={{ opacity: 0, height: 0 }}
                                            animate={{ opacity: 1, height: 'auto' }}
                                            exit={{ opacity: 0, height: 0 }}
                                            className="p-4 bg-gray-50 dark:bg-white/5 border border-border-thin dark:border-border-dark rounded-xl mb-3 overflow-hidden"
                                        >
                                            <div className="flex justify-between items-center mb-4">
                                                <h4 className="text-sm font-bold text-text-main dark:text-white">Admin Settings</h4>
                                                <button onClick={() => { setActiveDrawer(null); setDrawerFamilyId(null); }} aria-label="Close" className="text-text-secondary hover:text-text-main dark:hover:text-white"><X size={16} /></button>
                                            </div>
                                            
                                            <div className="flex gap-2 border-b border-border-thin dark:border-border-dark mb-4 overflow-x-auto no-scrollbar">
                                                <button type="button" onClick={() => setAdminAction('update')} className={`pb-2 px-2 text-xs font-bold whitespace-nowrap transition-colors ${adminAction === 'update' ? 'text-forest-green dark:text-accent-herb border-b-2 border-forest-green dark:border-accent-herb' : 'text-text-secondary hover:text-text-main dark:hover:text-white'}`}>Update Passwords</button>
                                                <button type="button" onClick={() => setAdminAction('rename')} className={`pb-2 px-2 text-xs font-bold whitespace-nowrap transition-colors ${adminAction === 'rename' ? 'text-forest-green dark:text-accent-herb border-b-2 border-forest-green dark:border-accent-herb' : 'text-text-secondary hover:text-text-main dark:hover:text-white'}`}>Rename Family</button>
                                                <button type="button" onClick={() => setAdminAction('images')} className={`pb-2 px-2 text-xs font-bold whitespace-nowrap transition-colors ${adminAction === 'images' ? 'text-forest-green dark:text-accent-herb border-b-2 border-forest-green dark:border-accent-herb' : 'text-text-secondary hover:text-text-main dark:hover:text-white'}`}>Image Clean-up</button>
                                                <button type="button" onClick={() => setAdminAction('delete')} className={`pb-2 px-2 text-xs font-bold whitespace-nowrap transition-colors ${adminAction === 'delete' ? 'text-red-500 border-b-2 border-red-500' : 'text-text-secondary hover:text-red-500'}`}>Delete Family</button>
                                            </div>

                                            <form onSubmit={handleAdminSubmit} className="space-y-4">
                                                {adminAction === 'update' && (
                                                    <>
                                                        <div>
                                                            <label htmlFor="family-new-access-password" className="block text-[10px] font-bold text-text-secondary uppercase mb-1">New Access Password (Optional)</label>
                                                            <input id="family-new-access-password" type="password" value={newFamilyPassword} onChange={e => setNewFamilyPassword(e.target.value)} className="w-full p-2 text-sm rounded bg-white dark:bg-card-dark border border-border-thin dark:border-border-dark outline-none focus:border-forest-green dark:focus:border-accent-herb text-text-main dark:text-white" placeholder="Leave blank to keep current" />
                                                        </div>
                                                        <div>
                                                            <label htmlFor="family-new-admin-password" className="block text-[10px] font-bold text-text-secondary uppercase mb-1">New Admin Password (Optional)</label>
                                                            <input id="family-new-admin-password" type="password" value={newAdminPassword} onChange={e => setNewAdminPassword(e.target.value)} className="w-full p-2 text-sm rounded bg-white dark:bg-card-dark border border-border-thin dark:border-border-dark outline-none focus:border-forest-green dark:focus:border-accent-herb text-text-main dark:text-white" placeholder="Leave blank to keep current" />
                                                        </div>
                                                    </>
                                                )}
                                                {adminAction === 'update' && newFamilyPassword && (
                                                    <p className="p-3 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 text-xs rounded-lg border border-amber-200 dark:border-amber-800/40">
                                                        Everyone else in the family will need to sign in again with the new password, and links you've already shared for joining or viewing the kitchen will stop working.
                                                    </p>
                                                )}
                                                {adminAction === 'rename' && (
                                                    <div>
                                                        <label htmlFor="family-new-family-name" className="block text-[10px] font-bold text-text-secondary uppercase mb-1">New Family Name</label>
                                                        <input id="family-new-family-name" required type="text" value={newFamilyName} onChange={e => setNewFamilyName(e.target.value)} className="w-full p-2 text-sm rounded bg-white dark:bg-card-dark border border-border-thin dark:border-border-dark outline-none focus:border-forest-green dark:focus:border-accent-herb text-text-main dark:text-white" placeholder="Enter new name" />
                                                    </div>
                                                )}
                                                {adminAction === 'delete' && (
                                                    <div className="p-3 bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-200 text-xs rounded-lg border border-red-200 dark:border-red-900/50">
                                                        <strong>Warning:</strong> Deleting this family will permanently remove all associated recipes, reviews, and meal plans. This cannot be undone.
                                                    </div>
                                                )}

                                                {adminAction === 'images' && (
                                                    <div className="space-y-3">
                                                        <div className="p-3 bg-bg-subtle dark:bg-card-dark text-text-secondary text-xs rounded-lg border border-border-thin dark:border-border-dark">
                                                            Find photos your family added that no recipe, step or place uses any more. You see them before anything is deleted. Photos from the last 30 days, and older ones with no record of who added them, are always kept.
                                                        </div>

                                                        {imageStats && (
                                                            <p className="text-xs text-text-main dark:text-white">
                                                                {formatPhotoCount(imageStats.total)} on record, {formatSize(imageStats.totalSizeBytes)}. {imageStats.unused.length === 0 ? 'None are unused.' : `${imageStats.unused.length} not used any more. Tap one to keep it.`}
                                                            </p>
                                                        )}
                                                        {imageStats && imageStats.unused.length > 0 && (
                                                            <div className="grid grid-cols-4 gap-2 max-h-64 overflow-y-auto">
                                                                {imageStats.unused.map((image, idx) => {
                                                                    const isKept = imagesToKeep.has(image.key);
                                                                    return (
                                                                        <button
                                                                            key={image.key} type="button" aria-pressed={!isKept} aria-label={`Photo ${idx + 1}: ${isKept ? 'keep' : 'delete'}`}
                                                                            onClick={() => setImagesToKeep(prev => { const next = new Set(prev); if (!next.delete(image.key)) next.add(image.key); return next; })}
                                                                            className={`relative aspect-square rounded-lg overflow-hidden border-2 ${isKept ? 'border-border-thin dark:border-border-dark' : 'border-red-500'}`}
                                                                        >
                                                                            <img src={db.resolveImageUrl(image.key)} alt="" loading="lazy" className={`w-full h-full object-cover ${isKept ? '' : 'opacity-60'}`} />
                                                                            <span className={`absolute inset-x-0 bottom-0 py-0.5 text-[10px] font-bold text-white ${isKept ? 'bg-black/60' : 'bg-red-600'}`}>{isKept ? 'Keep' : 'Delete'}</span>
                                                                        </button>
                                                                    );
                                                                })}
                                                            </div>
                                                        )}

                                                        {imageCleanupResult && (
                                                            <div className="p-2 text-xs text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 rounded border border-emerald-200 dark:border-emerald-800">
                                                                {imageCleanupResult}
                                                            </div>
                                                        )}
                                                    </div>
                                                )}

                                                <div className="pt-2 border-t border-border-thin dark:border-border-dark">
                                                    <label htmlFor="family-current-admin-password" className="block text-[10px] font-bold text-text-secondary uppercase mb-1">Current Admin Password</label>
                                                    <input id="family-current-admin-password" required type="password" value={adminPassword} onChange={e => setAdminPassword(e.target.value)} className="w-full p-2 text-sm rounded bg-white dark:bg-card-dark border border-red-300 dark:border-red-900 focus:border-red-500 outline-none mb-3 text-text-main dark:text-white" placeholder={adminAction === 'images' ? "Required to check photos" : "Required to save changes"} />
                                                    
                                                    {adminAction === 'images' ? (
                                                        <div className="grid grid-cols-2 gap-2">
                                                            <button type="submit" disabled={loading} onClick={() => submitTypeRef.current = 'scan_images'} className="w-full py-2 bg-text-main text-white dark:bg-white dark:text-black font-bold rounded-lg text-xs flex items-center justify-center gap-1.5 hover:bg-black dark:hover:bg-gray-200">
                                                                {loading && submitTypeRef.current === 'scan_images' && <Loader size={14} className="animate-spin" />}
                                                                Find unused photos
                                                            </button>
                                                            {imagesToDelete.length > 0 && (
                                                                <button type="submit" disabled={loading} onClick={() => submitTypeRef.current = 'clean_images'} className="w-full py-2 bg-red-600 hover:bg-red-700 text-white font-bold rounded-lg text-xs flex items-center justify-center gap-1.5">
                                                                    {loading && submitTypeRef.current === 'clean_images' && <Loader size={14} className="animate-spin" />}
                                                                    Delete {formatPhotoCount(imagesToDelete.length)}
                                                                </button>
                                                            )}
                                                        </div>
                                                    ) : (
                                                        <button type="submit" disabled={loading} className={`w-full py-2 text-white font-bold rounded-lg text-sm flex items-center justify-center gap-2 ${adminAction === 'delete' ? 'bg-red-600 hover:bg-red-700' : 'bg-forest-green dark:bg-accent-herb hover:bg-gray-800 dark:hover:bg-herb-hover dark:text-black'}`}>
                                                            {loading && <Loader size={14} className="animate-spin" />}
                                                            {adminAction === 'delete' ? 'Permanently Delete' : 'Save Changes'}
                                                        </button>
                                                    )}
                                                </div>
                                            </form>
                                        </motion.div>
                                    )}
                                </React.Fragment>
                            ))}
                            
                            <AnimatePresence>
                                {confirmLeaveFamily && (
                                    <div className="fixed inset-0 z-[170] flex items-center justify-center p-4 bg-black/40 backdrop-blur-[2px]" onClick={() => setConfirmLeaveFamily(null)}>
                                        <motion.div 
                                            initial={{ opacity: 0, scale: 0.95, y: 10 }}
                                            animate={{ opacity: 1, scale: 1, y: 0 }}
                                            exit={{ opacity: 0, scale: 0.95, y: 10 }}
                                            className="w-full max-w-[280px] bg-white dark:bg-card-dark p-6 rounded-2xl shadow-2xl border border-border-thin dark:border-border-dark flex flex-col items-center text-center space-y-4"
                                            onClick={e => e.stopPropagation()}
                                        >
                                            <Dialog isAlert label={`Leave "${confirmLeaveFamily.name}"?`} onClose={() => setConfirmLeaveFamily(null)} className="w-full flex flex-col items-center space-y-4">
                                            <div className="p-3 bg-red-100 dark:bg-red-500/20 rounded-full text-red-500 dark:text-red-400">
                                                <ShieldAlert size={28} />
                                            </div>
                                            <div>
                                                <h4 className="text-base font-bold text-text-main dark:text-white">Leave "{confirmLeaveFamily.name}"?</h4>
                                                <p className="text-xs text-text-secondary mt-2">
                                                    You will need the password to join this family again.
                                                </p>
                                            </div>
                                            <div className="flex flex-col w-full gap-2 pt-2">
                                                <button 
                                                    onClick={() => {
                                                        db.logout(confirmLeaveFamily.id);
                                                        setConfirmLeaveFamily(null);
                                                        setRefreshTrigger(prev => prev + 1);
                                                    }}
                                                    className="w-full py-3 bg-red-600 hover:bg-red-700 text-white rounded-xl text-sm font-bold shadow-lg shadow-red-500/20 transition-all active:scale-95"
                                                >
                                                    Leave Family
                                                </button>
                                                <button 
                                                    onClick={() => setConfirmLeaveFamily(null)}
                                                    className="w-full py-2 text-text-secondary hover:text-text-main dark:hover:text-white text-xs font-bold transition-colors"
                                                >
                                                    Cancel
                                                </button>
                                            </div>
                                            </Dialog>
                                        </motion.div>
                                    </div>
                                )}
                            </AnimatePresence>
                            
                            {dataToErase && (
                                <div className="fixed inset-0 z-[170] flex items-center justify-center p-4 bg-black/40 backdrop-blur-[2px]" onClick={() => setDataToErase(null)}>
                                    <Dialog isAlert label="Log out and erase this device?" onClose={() => setDataToErase(null)} className="w-full max-w-sm bg-white dark:bg-card-dark p-6 rounded-2xl shadow-2xl border border-border-thin dark:border-border-dark" onClick={e => e.stopPropagation()}>
                                        <h4 className="text-base font-bold text-text-main dark:text-white">Log out and erase this device?</h4>
                                        {dataToErase.length > 0 ? (
                                            <>
                                                <p className="text-sm text-text-secondary dark:text-text-secondary-dark mt-2">This erases for good:</p>
                                                <ul className="list-disc pl-5 mt-1 text-sm text-text-main dark:text-white space-y-1">
                                                    {dataToErase.map(line => <li key={line}>{line}</li>)}
                                                </ul>
                                            </>
                                        ) : (
                                            <p className="text-sm text-text-secondary dark:text-text-secondary-dark mt-2">Nothing here is only on this device.</p>
                                        )}
                                        {sessions.length > 0 && <p className="text-sm text-text-secondary dark:text-text-secondary-dark mt-2">Family recipes stay with your family and come back when you sign in again.</p>}
                                        <div className="flex flex-col gap-2 mt-5">
                                            {dataToErase.length > 0 && onBackup && <button onClick={onBackup} className="w-full py-3 rounded-xl bg-forest-green dark:bg-accent-herb text-white dark:text-black text-sm font-bold">Save a backup first</button>}
                                            <button onClick={() => db.logout()} className="w-full py-3 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold">Log out and erase</button>
                                            <button onClick={() => setDataToErase(null)} className="w-full py-2 text-sm font-bold text-text-secondary hover:text-text-main dark:hover:text-white">Cancel</button>
                                        </div>
                                    </Dialog>
                                </div>
                            )}

                            <div className="pt-4 border-t border-border-thin dark:border-border-dark flex flex-col gap-2">
                                <button onClick={() => setMode('login')} className="w-full py-3 rounded-xl border border-dashed border-border-thin dark:border-border-dark text-text-secondary hover:text-forest-green dark:hover:text-accent-herb hover:border-forest-green/50 dark:hover:border-accent-herb/50 transition-colors flex items-center justify-center gap-2 font-medium hover:bg-white dark:hover:bg-white/5">
                                    <Lock size={18} /> Join with Family Password
                                </button>
                                <button onClick={() => setMode('invite')} className="w-full py-3 rounded-xl border border-dashed border-border-thin dark:border-border-dark text-text-secondary hover:text-forest-green dark:hover:text-accent-herb hover:border-forest-green/50 dark:hover:border-accent-herb/50 transition-colors flex items-center justify-center gap-2 font-medium hover:bg-white dark:hover:bg-white/5">
                                    <Link2 size={18} /> Join with Invite Link / Code
                                </button>
                                <button onClick={() => setMode('register')} className="w-full py-3 rounded-xl border border-dashed border-border-thin dark:border-border-dark text-text-secondary hover:text-forest-green dark:hover:text-accent-herb hover:border-forest-green/50 dark:hover:border-accent-herb/50 transition-colors flex items-center justify-center gap-2 font-medium hover:bg-white dark:hover:bg-white/5">
                                    <UserPlus size={18} /> Create New Family
                                </button>
                                <button onClick={async () => setDataToErase(await describeDeviceOnlyData())} className="w-full py-3 rounded-xl bg-red-50 dark:bg-red-500/10 text-red-500 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-500/20 transition-colors flex items-center justify-center gap-2 font-bold mt-2 border border-red-100 dark:border-red-500/20">
                                    <LogOut size={18} /> Log Out All
                                </button>
                            </div>
                        </div>
                    )}

                    {mode === 'invite' && (
                        <form onSubmit={handleJoinInvite} className="space-y-4">
                            <div>
                                <label htmlFor="family-invite-link-or-code" className="block text-xs font-bold text-text-secondary uppercase mb-1">Invite Link or Code</label>
                                <textarea id="family-invite-link-or-code"
                                    required
                                    rows={3}
                                    value={inviteCodeInput}
                                    onChange={e => setInviteCodeInput(e.target.value)}
                                    className="w-full p-3 rounded-xl bg-bg-subtle dark:bg-white/5 border border-border-thin dark:border-border-dark focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb outline-none text-text-main dark:text-white placeholder:text-gray-400 transition-all font-mono text-xs"
                                    placeholder="Paste full invite link or 32-character code (e.g. https://mykitchen.workers.dev/?temp_join=...)"
                                />
                                <p className="text-[11px] text-text-secondary mt-1.5">
                                    An invite link connects you to the family's kitchen.
                                </p>
                            </div>

                            <button type="submit" disabled={loading} className="w-full py-3 bg-forest-green dark:bg-accent-herb hover:bg-gray-800 dark:hover:bg-herb-hover text-white dark:text-black rounded-xl font-bold shadow-lg shadow-forest-green/20 dark:shadow-accent-herb/20 transition-transform hover:scale-[1.02] flex items-center justify-center gap-2">
                                {loading && <Loader size={18} className="animate-spin" />}
                                <Link2 size={18} /> Join Kitchen with Invite
                            </button>

                            <div className="text-center pt-2">
                                <button type="button" onClick={() => setMode('login')} className="text-sm text-text-secondary hover:text-forest-green dark:hover:text-accent-herb hover:underline transition-colors">
                                    Or log in with Family Name & Password
                                </button>
                            </div>
                        </form>
                    )}

                    {(mode === 'login' || mode === 'register') && (
                        <form onSubmit={mode === 'login' ? handleLogin : handleRegister} className="space-y-4">
                            {mode === 'login' && familyName && !password && (
                                <p className="text-sm text-text-secondary dark:text-text-secondary-dark">Enter the family password to open <strong className="text-text-main dark:text-white">{familyName}</strong>.</p>
                            )}
                            <div>
                                <label htmlFor="family-family-name" className="block text-xs font-bold text-text-secondary uppercase mb-1">Family Name</label>
                                <input id="family-family-name" required type="text" value={familyName} onChange={e => setFamilyName(e.target.value)} className="w-full p-3 rounded-xl bg-bg-subtle dark:bg-white/5 border border-border-thin dark:border-border-dark focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb outline-none text-text-main dark:text-white placeholder:text-gray-400 transition-all" placeholder="The Smiths" />
                            </div>
                            <div>
                                <label htmlFor="family-access-password" className="block text-xs font-bold text-text-secondary uppercase mb-1">Access Password</label>
                                <div className="relative">
                                    <input id="family-access-password" required type={showPassword ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} className="w-full p-3 pr-10 rounded-xl bg-bg-subtle dark:bg-white/5 border border-border-thin dark:border-border-dark focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb outline-none text-text-main dark:text-white placeholder:text-gray-400 transition-all" placeholder="Enter family password" />
                                    <button type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} className="absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary hover:text-text-main dark:hover:text-white transition-colors" onClick={() => setShowPassword(!showPassword)}>
                                        {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                    </button>
                                </div>
                            </div>
                            
                            {mode === 'register' && (
                                <div>
                                    <label htmlFor="family-admin-password" className="block text-xs font-bold text-text-secondary uppercase mb-1">Admin Password</label>
                                    <div className="relative">
                                        <input id="family-admin-password" required type={showAdminPassword ? 'text' : 'password'} value={adminPassword} onChange={e => setAdminPassword(e.target.value)} className="w-full p-3 pr-10 rounded-xl bg-bg-subtle dark:bg-white/5 border border-border-thin dark:border-border-dark focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb outline-none text-text-main dark:text-white placeholder:text-gray-400 transition-all" placeholder="For managing settings" />
                                        <button type="button" aria-label={showAdminPassword ? 'Hide password' : 'Show password'} className="absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary hover:text-text-main dark:hover:text-white transition-colors" onClick={() => setShowAdminPassword(!showAdminPassword)}>
                                            {showAdminPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                        </button>
                                    </div>
                                    <p className="text-[10px] text-text-secondary mt-1">Keep this safe! Needed for renaming or deleting the family.</p>
                                </div>
                            )}

                            <button type="submit" disabled={loading} className="w-full py-3 bg-forest-green dark:bg-accent-herb hover:bg-gray-800 dark:hover:bg-herb-hover text-white dark:text-black rounded-xl font-bold shadow-lg shadow-forest-green/20 dark:shadow-accent-herb/20 transition-transform hover:scale-[1.02] flex items-center justify-center gap-2">
                                {loading && <Loader size={18} className="animate-spin" />}
                                {mode === 'login' ? 'Enter Kitchen' : 'Create Family'}
                            </button>

                            <div className="text-center pt-2 flex flex-col gap-2">
                                {mode === 'login' ? (
                                    <>
                                        <button type="button" onClick={() => setMode('register')} className="text-sm text-text-secondary hover:text-forest-green dark:hover:text-accent-herb hover:underline transition-colors">Need a new family account?</button>
                                        <button type="button" onClick={() => setMode('invite')} className="text-xs font-semibold text-forest-green dark:text-accent-herb hover:underline transition-colors flex items-center justify-center gap-1.5 py-1">
                                            <Link2 size={13} /> Have an invite link or code? Join here
                                        </button>
                                    </>
                                ) : (
                                    <button type="button" onClick={() => setMode('login')} className="text-sm text-text-secondary hover:text-forest-green dark:hover:text-accent-herb hover:underline transition-colors">Already have an account?</button>
                                )}
                            </div>
                        </form>
                    )}

                    {mode === 'admin' && (
                        <div className="p-4 text-center text-text-secondary">
                            Admin settings have been moved to the active family session item.
                        </div>
                    )}

                </div>
            </Dialog>
        </div>
    );
};

export default AuthModal;
